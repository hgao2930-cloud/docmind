import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { AiService } from '../ai/ai.service.js';
import { chunkText } from '../common/utils/chunker.util.js';
import {
  TextExtractionError,
  extractTextFromFile,
} from '../common/utils/text-extractor.util.js';
import { PG_POOL, REDIS_CLIENT } from '../database/database.constants.js';
import {
  DOCUMENT_INGESTION_QUEUE,
  KB_VERSION_KEY,
  type DocumentIngestionJobData,
} from './documents.constants.js';

const CHUNK_INSERT_BATCH_SIZE = 200;

@Processor(DOCUMENT_INGESTION_QUEUE, { concurrency: 2 })
export class DocumentProcessor extends WorkerHost {
  private readonly logger = new Logger(DocumentProcessor.name);
  private readonly maxFileBytes: number;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly aiService: AiService,
    private readonly config: ConfigService,
  ) {
    super();
    const maxMb = Number(this.config.get('MAX_FILE_SIZE_MB')) || 10;
    this.maxFileBytes = maxMb * 1024 * 1024;
  }

  async process(
    job: Job<DocumentIngestionJobData>,
  ): Promise<{ documentId: string; chunkCount: number }> {
    const { documentId } = job.data;
    const attempt = job.attemptsMade + 1;
    this.logger.log(
      `开始处理文档任务 jobId=${job.id}, documentId=${documentId}, attempt=${attempt}`,
    );

    const docRes = await this.pool.query<{
      id: string;
      filename: string;
      storagePath: string | null;
    }>(
      `SELECT id, filename, storage_path AS "storagePath"
       FROM documents
       WHERE id = $1`,
      [documentId],
    );

    if (docRes.rows.length === 0) {
      this.logger.warn(`文档 ${documentId} 已被删除，跳过队列任务 jobId=${job.id}`);
      return { documentId, chunkCount: 0 };
    }

    const doc = docRes.rows[0];
    if (!doc.storagePath) {
      throw new UnrecoverableError('缺少原始文件存储路径，无法解析');
    }

    await this.pool.query(
      `UPDATE documents
       SET status = 'parsing', error_msg = NULL, updated_at = NOW()
       WHERE id = $1`,
      [documentId],
    );

    let text: string;
    try {
      text = await extractTextFromFile(doc.storagePath, doc.filename, {
        maxFileBytes: this.maxFileBytes,
      });
    } catch (err) {
      if (err instanceof TextExtractionError) {
        // 扫描件、空文档或格式损坏等属于不可恢复错误，直接终止重试
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }

    const chunks = chunkText(text);
    if (chunks.length === 0) {
      throw new UnrecoverableError('文档切片结果为空，无法建立向量索引');
    }

    await this.pool.query(
      `UPDATE documents
       SET status = 'embedding', updated_at = NOW()
       WHERE id = $1`,
      [documentId],
    );

    const embeddings = await this.aiService.embedTexts(
      chunks.map((chunk) => chunk.content),
    );
    if (embeddings.length !== chunks.length) {
      throw new Error(
        `向量数量与切片数不一致：chunks=${chunks.length}, embeddings=${embeddings.length}`,
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{ id: string }>(
        'SELECT id FROM documents WHERE id = $1 FOR UPDATE',
        [documentId],
      );
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        this.logger.warn(`文档 ${documentId} 在向量化期间已被删除，回滚写库`);
        return { documentId, chunkCount: 0 };
      }

      // 重试或重建索引前先清空旧切片，保证写入幂等
      await client.query('DELETE FROM document_chunks WHERE document_id = $1', [
        documentId,
      ]);

      for (
        let offset = 0;
        offset < chunks.length;
        offset += CHUNK_INSERT_BATCH_SIZE
      ) {
        const end = Math.min(offset + CHUNK_INSERT_BATCH_SIZE, chunks.length);
        const values: unknown[] = [];
        const placeholders: string[] = [];

        for (let i = offset; i < end; i++) {
          const chunk = chunks[i];
          const vector = embeddings[i];
          const base = values.length;
          placeholders.push(
            `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::vector)`,
          );
          values.push(
            documentId,
            chunk.index,
            chunk.content,
            chunk.tokenCount,
            JSON.stringify(vector),
          );
        }

        await client.query(
          `INSERT INTO document_chunks (document_id, chunk_index, content, token_count, embedding)
           VALUES ${placeholders.join(', ')}`,
          values,
        );
      }

      await client.query(
        `UPDATE documents
         SET status = 'ready', chunk_count = $2, error_msg = NULL, updated_at = NOW()
         WHERE id = $1`,
        [documentId, chunks.length],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    try {
      const nextVersion = await this.redis.incr(KB_VERSION_KEY);
      this.logger.log(
        `文档 ${documentId} 入库就绪（${chunks.length} 个切片），知识库版本递增至 v${nextVersion}`,
      );
    } catch (err) {
      this.logger.warn(
        `文档 ${documentId} 已就绪，但递增 ${KB_VERSION_KEY} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { documentId, chunkCount: chunks.length };
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<DocumentIngestionJobData> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job?.data?.documentId) {
      this.logger.error('收到未知文档 ID 的失败任务事件', err);
      return;
    }

    const { documentId } = job.data;
    const maxAttempts = job.opts.attempts ?? 1;
    const isFinalFailure =
      err instanceof UnrecoverableError ||
      err.name === 'UnrecoverableError' ||
      job.attemptsMade >= maxAttempts;

    if (!isFinalFailure) {
      this.logger.warn(
        `文档 ${documentId} 第 ${job.attemptsMade}/${maxAttempts} 次处理失败（${err.message}），等待 BullMQ 自动重试`,
      );
      return;
    }

    const errorMessage = (err.message || '文档处理失败').slice(0, 1000);
    this.logger.error(
      `文档 ${documentId} 最终处理失败（attemptsMade=${job.attemptsMade}）: ${errorMessage}`,
    );

    try {
      await this.pool.query(
        `UPDATE documents
         SET status = 'failed', error_msg = $2, updated_at = NOW()
         WHERE id = $1`,
        [documentId, errorMessage],
      );
    } catch (dbErr) {
      this.logger.error(`更新文档 ${documentId} 失败状态到 PG 时出错`, dbErr);
    }
  }
}
