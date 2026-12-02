import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { access } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  DOCUMENT_INGESTION_JOB,
  DOCUMENT_INGESTION_QUEUE,
  DOCUMENT_JOB_DEFAULT_OPTIONS,
  KB_VERSION_KEY,
  type DocumentChunkRecord,
  type DocumentIngestionJobData,
  type DocumentRecord,
} from './documents.constants.js';
import { PG_POOL, REDIS_CLIENT } from '../database/database.constants.js';
import { SUPPORTED_EXTENSIONS } from '../common/utils/text-extractor.util.js';
import {
  decodeUploadFilename,
  resolveUploadDir,
  safeRemoveFile,
  saveUploadedBuffer,
} from '../common/utils/upload-storage.util.js';
import { sha256 } from '../common/utils/hash.util.js';

const INSERT_MAX_ATTEMPTS = 3;
const INSERT_RETRY_BASE_DELAY_MS = 200;

const DOCUMENT_SELECT_COLUMNS = `
  id,
  title,
  filename,
  mime_type AS "mimeType",
  file_size AS "fileSize",
  status,
  chunk_count AS "chunkCount",
  error_msg AS "errorMsg",
  is_preset AS "isPreset",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

type DocumentRowWithPath = DocumentRecord & { storagePath: string | null };

interface InsertDocumentParams {
  title: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  filePath: string;
  fileHash: string;
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === '23505';
}

function isTransientPgError(err: unknown): boolean {
  if (err instanceof AggregateError) {
    return err.errors.some((item) => isTransientPgError(item));
  }

  const code = (err as { code?: string })?.code;
  const message = err instanceof Error ? err.message : '';

  if (
    code?.startsWith('08') ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE'
  ) {
    return true;
  }

  return /connection terminated|timeout expired/i.test(message);
}

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  private readonly uploadDir: string;
  private readonly maxFileSize: number;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @InjectQueue(DOCUMENT_INGESTION_QUEUE)
    private readonly ingestionQueue: Queue<DocumentIngestionJobData>,
    private readonly config: ConfigService,
  ) {
    this.uploadDir = resolveUploadDir(this.config.get<string>('UPLOAD_DIR'));
    this.maxFileSize = Number(this.config.get('MAX_FILE_SIZE_MB')) || 10;
  }

  async uploadDocument(file: Express.Multer.File | undefined): Promise<{
    document: DocumentRecord;
    duplicated: boolean;
  }> {
    if (!file) {
      throw new BadRequestException('请上传文件');
    }
    if (!file.buffer || file.size === 0) {
      throw new BadRequestException('上传文件不能为空');
    }

    const filename = basename(decodeUploadFilename(file.originalname));
    const ext = extname(filename).toLowerCase();

    if (file.size > this.maxFileSize * 1024 * 1024) {
      throw new BadRequestException(`文件体积过大，上限 ${this.maxFileSize} MB`);
    }
    if (!SUPPORTED_EXTENSIONS.has(ext)) {
      throw new BadRequestException('仅支持上传 PDF / MD / TXT 文件');
    }

    const title = filename.slice(0, -ext.length) || filename;
    const fileHash = sha256(file.buffer);

    const existing = await this.pool.query<DocumentRecord>(
      `SELECT ${DOCUMENT_SELECT_COLUMNS}
       FROM documents
       WHERE sha256 = $1`,
      [fileHash],
    );
    if (existing.rows.length > 0) {
      return {
        document: existing.rows[0],
        duplicated: true,
      };
    }

    const filePath = await saveUploadedBuffer(
      this.uploadDir,
      filename,
      file.buffer,
    );

    const { document, duplicated } = await this.insertDocumentWithRetry({
      title,
      filename,
      mimeType: file.mimetype,
      fileSize: file.size,
      filePath,
      fileHash,
    });

    if (duplicated) {
      return { document, duplicated: true };
    }

    try {
      await this.ingestionQueue.add(
        DOCUMENT_INGESTION_JOB,
        { documentId: document.id },
        DOCUMENT_JOB_DEFAULT_OPTIONS,
      );
    } catch (err) {
      this.logger.error(`文档 ${document.id} 投递队列失败，执行回滚`, err);
      await Promise.allSettled([
        this.pool.query('DELETE FROM documents WHERE id = $1', [document.id]),
        safeRemoveFile(filePath),
      ]);
      throw new ServiceUnavailableException('任务队列暂时不可用，请稍后重试');
    }

    return {
      document,
      duplicated: false,
    };
  }

  private async insertDocumentWithRetry(params: InsertDocumentParams): Promise<{
    document: DocumentRecord;
    duplicated: boolean;
  }> {
    for (let attempt = 1; attempt <= INSERT_MAX_ATTEMPTS; attempt++) {
      try {
        const inserted = await this.pool.query<DocumentRecord>(
          `INSERT INTO documents (title, filename, mime_type, file_size, storage_path, sha256, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'queued')
           RETURNING ${DOCUMENT_SELECT_COLUMNS}`,
          [
            params.title,
            params.filename,
            params.mimeType,
            params.fileSize,
            params.filePath,
            params.fileHash,
          ],
        );
        return {
          document: inserted.rows[0],
          duplicated: false,
        };
      } catch (err) {
        if (isUniqueViolation(err)) {
          let conflictRows: DocumentRowWithPath[];
          try {
            const res = await this.pool.query<DocumentRowWithPath>(
              `SELECT ${DOCUMENT_SELECT_COLUMNS}, storage_path AS "storagePath"
               FROM documents
               WHERE sha256 = $1`,
              [params.fileHash],
            );
            conflictRows = res.rows;
          } catch (queryErr) {
            await safeRemoveFile(params.filePath).catch(() => undefined);
            throw queryErr;
          }

          if (conflictRows.length > 0) {
            const { storagePath, ...doc } = conflictRows[0];
            if (storagePath === params.filePath) {
              return { document: doc, duplicated: false };
            }
            await safeRemoveFile(params.filePath).catch(() => undefined);
            return { document: doc, duplicated: true };
          }

          await safeRemoveFile(params.filePath).catch(() => undefined);
          throw err;
        }

        if (isTransientPgError(err)) {
          if (attempt < INSERT_MAX_ATTEMPTS) {
            this.logger.warn(
              `第 ${attempt}/${INSERT_MAX_ATTEMPTS} 次写入 documents 失败（通信异常），保留磁盘文件并重试`,
            );
            await sleep(INSERT_RETRY_BASE_DELAY_MS * attempt);
            continue;
          }

          this.logger.error(
            `连续 ${INSERT_MAX_ATTEMPTS} 次写入 documents 失败，清理磁盘文件`,
            err,
          );
          await safeRemoveFile(params.filePath).catch(() => undefined);
          throw new ServiceUnavailableException('数据库暂时不可用，请稍后重试');
        }

        await safeRemoveFile(params.filePath).catch(() => undefined);
        throw err;
      }
    }

    await safeRemoveFile(params.filePath).catch(() => undefined);
    throw new ServiceUnavailableException('数据库暂时不可用，请稍后重试');
  }

  async listDocuments(): Promise<DocumentRecord[]> {
    const result = await this.pool.query<DocumentRecord>(
      `SELECT ${DOCUMENT_SELECT_COLUMNS}
       FROM documents
       ORDER BY is_preset DESC, created_at DESC`,
    );
    return result.rows;
  }

  async findChunks(
    documentId: string,
    limit = 50,
  ): Promise<DocumentChunkRecord[]> {
    const existing = await this.pool.query<{ id: string }>(
      'SELECT id FROM documents WHERE id = $1',
      [documentId],
    );
    if (existing.rows.length === 0) {
      throw new NotFoundException('文档不存在');
    }

    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), 100);
    const result = await this.pool.query<DocumentChunkRecord>(
      `SELECT
         id::int AS id,
         document_id AS "documentId",
         chunk_index AS "chunkIndex",
         content,
         token_count AS "tokenCount",
         created_at AS "createdAt"
       FROM document_chunks
       WHERE document_id = $1
       ORDER BY chunk_index ASC
       LIMIT $2`,
      [documentId, safeLimit],
    );
    return result.rows;
  }

  async retryDocument(documentId: string): Promise<DocumentRecord> {
    const current = await this.pool.query<DocumentRowWithPath>(
      `SELECT ${DOCUMENT_SELECT_COLUMNS}, storage_path AS "storagePath"
       FROM documents
       WHERE id = $1`,
      [documentId],
    );
    if (current.rows.length === 0) {
      throw new NotFoundException('文档不存在');
    }

    const currentDoc = current.rows[0];
    if (currentDoc.status !== 'failed') {
      throw new BadRequestException(
        `仅失败状态的文档允许重试（当前状态: ${currentDoc.status}）`,
      );
    }

    if (!currentDoc.storagePath) {
      throw new BadRequestException('原始文件已不存在，请删除后重新上传');
    }
    try {
      await access(currentDoc.storagePath);
    } catch {
      throw new BadRequestException('原始文件已不存在，请删除后重新上传');
    }

    const updated = await this.pool.query<DocumentRecord>(
      `UPDATE documents
       SET status = 'queued', error_msg = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'failed'
       RETURNING ${DOCUMENT_SELECT_COLUMNS}`,
      [documentId],
    );
    if (updated.rows.length === 0) {
      throw new BadRequestException('文档状态已变更，请刷新后重试');
    }

    try {
      await this.ingestionQueue.add(
        DOCUMENT_INGESTION_JOB,
        { documentId },
        DOCUMENT_JOB_DEFAULT_OPTIONS,
      );
    } catch (err) {
      this.logger.error(
        `文档 ${documentId} 重试投递队列失败，回滚状态为 failed`,
        err,
      );
      await this.pool
        .query(
          `UPDATE documents
           SET status = 'failed', error_msg = $2, updated_at = NOW()
           WHERE id = $1 AND status = 'queued'`,
          [documentId, currentDoc.errorMsg ?? '任务队列投递失败'],
        )
        .catch(() => undefined);
      throw new ServiceUnavailableException('任务队列暂时不可用，请稍后重试');
    }

    return updated.rows[0];
  }

  async deleteDocument(
    documentId: string,
  ): Promise<{ deleted: true; id: string }> {
    const existing = await this.pool.query<{
      id: string;
      isPreset: boolean;
      storagePath: string | null;
    }>(
      `SELECT id, is_preset AS "isPreset", storage_path AS "storagePath"
       FROM documents
       WHERE id = $1`,
      [documentId],
    );
    if (existing.rows.length === 0) {
      throw new NotFoundException('文档不存在');
    }

    if (existing.rows[0].isPreset) {
      throw new ForbiddenException('预置演示文档不允许删除');
    }

    const deleted = await this.pool.query<{ storagePath: string | null }>(
      `DELETE FROM documents
       WHERE id = $1 AND is_preset = FALSE
       RETURNING storage_path AS "storagePath"`,
      [documentId],
    );
    if (deleted.rows.length === 0) {
      throw new NotFoundException('文档不存在或不允许删除');
    }

    const deletedStoragePath = deleted.rows[0].storagePath;
    try {
      await safeRemoveFile(deletedStoragePath);
    } catch (err) {
      this.logger.warn(
        `文档 ${documentId} 已从数据库删除，但清理磁盘文件失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      const nextVersion = await this.redis.incr(KB_VERSION_KEY);
      this.logger.log(
        `删除文档 ${documentId}，知识库版本递增至 v${nextVersion}`,
      );
    } catch (err) {
      this.logger.warn(
        `删除文档 ${documentId} 后递增 ${KB_VERSION_KEY} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { deleted: true, id: documentId };
  }
}
