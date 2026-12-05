import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { access, readdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Pool } from 'pg';
import { sha256 } from './common/utils/hash.util.js';
import { SUPPORTED_EXTENSIONS } from './common/utils/text-extractor.util.js';
import {
  resolveUploadDir,
  saveUploadedBuffer,
} from './common/utils/upload-storage.util.js';
import { PG_POOL } from './database/database.constants.js';
import { DatabaseModule } from './database/database.module.js';
import {
  DOCUMENT_INGESTION_JOB,
  DOCUMENT_INGESTION_QUEUE,
  DOCUMENT_JOB_DEFAULT_OPTIONS,
  type DocumentIngestionJobData,
} from './documents/documents.constants.js';
import { createBullRootModule } from './queue/bull-config.util.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env', '.env'],
      validate: (config: Record<string, unknown>) => {
        const requiredKeys = ['DATABASE_URL', 'REDIS_URL'];
        for (const key of requiredKeys) {
          if (typeof config[key] !== 'string' || !config[key].trim()) {
            throw new Error(`Missing required environment variable: ${key}`);
          }
        }
        return config;
      },
    }),
    DatabaseModule,
    createBullRootModule(),
    BullModule.registerQueue({ name: DOCUMENT_INGESTION_QUEUE }),
  ],
})
class SeedModule {}

async function resolvePresetDocsDir(
  config: ConfigService,
): Promise<string> {
  const configured = config.get<string>('PRESET_DOCS_DIR')?.trim();
  const candidates = configured
    ? [resolve(process.cwd(), configured)]
    : [resolve(process.cwd(), 'docs'), resolve(process.cwd(), '../docs')];

  for (const dir of candidates) {
    try {
      await access(dir);
      return dir;
    } catch {
      // 尝试下一个候选路径
    }
  }

  throw new Error(`未找到预置文档目录，已检查: ${candidates.join(', ')}`);
}

function inferMimeType(ext: string): string {
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.md':
      return 'text/markdown';
    default:
      return 'text/plain';
  }
}

function extractTitle(filename: string, ext: string, buffer: Buffer): string {
  if (ext === '.md') {
    const firstHeading = buffer
      .toString('utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('# '));
    if (firstHeading) {
      return firstHeading.slice(2).trim().slice(0, 120);
    }
  }
  return filename.slice(0, -ext.length) || filename;
}

async function runSeed(): Promise<void> {
  const logger = new Logger('PresetSeed');
  const app = await NestFactory.createApplicationContext(SeedModule);

  try {
    const config = app.get(ConfigService);
    const pool = app.get<Pool>(PG_POOL);
    const queue = app.get<Queue<DocumentIngestionJobData>>(
      getQueueToken(DOCUMENT_INGESTION_QUEUE),
    );

    const docsDir = await resolvePresetDocsDir(config);
    const uploadDir = resolveUploadDir(config.get<string>('UPLOAD_DIR'));
    const entries = (await readdir(docsDir)).sort();

    let createdCount = 0;
    let skippedCount = 0;

    for (const filename of entries) {
      const ext = extname(filename).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        continue;
      }

      const fullPath = join(docsDir, filename);
      const buffer = await readFile(fullPath);
      if (buffer.length === 0) {
        continue;
      }

      const fileHash = sha256(buffer);
      const existing = await pool.query<{
        id: string;
        status: string;
        isPreset: boolean;
      }>(
        `SELECT id, status, is_preset AS "isPreset"
         FROM documents
         WHERE sha256 = $1`,
        [fileHash],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (!row.isPreset) {
          await pool.query(
            'UPDATE documents SET is_preset = TRUE, updated_at = NOW() WHERE id = $1',
            [row.id],
          );
        }
        skippedCount++;
        logger.log(
          `跳过已存在预置文档: ${filename} (id=${row.id}, status=${row.status})`,
        );
        continue;
      }

      const title = extractTitle(filename, ext, buffer);
      const storagePath = await saveUploadedBuffer(uploadDir, filename, buffer);
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO documents (title, filename, mime_type, file_size, storage_path, sha256, status, is_preset)
         VALUES ($1, $2, $3, $4, $5, $6, 'queued', TRUE)
         RETURNING id`,
        [
          title,
          filename,
          inferMimeType(ext),
          buffer.length,
          storagePath,
          fileHash,
        ],
      );

      const documentId = inserted.rows[0].id;
      await queue.add(
        DOCUMENT_INGESTION_JOB,
        { documentId },
        DOCUMENT_JOB_DEFAULT_OPTIONS,
      );

      createdCount++;
      logger.log(`已投递预置文档入库任务: ${filename} → id=${documentId}`);
    }

    logger.log(
      `预置文档导入完成：新增入队 ${createdCount} 篇，幂等跳过 ${skippedCount} 篇（请确保 Worker 进程正在运行以完成向量化）。`,
    );
  } finally {
    await app.close();
  }
}

await runSeed();
