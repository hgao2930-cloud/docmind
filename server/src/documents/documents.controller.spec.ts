import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { PG_POOL, REDIS_CLIENT } from '../database/database.constants.js';
import { DOCUMENT_INGESTION_QUEUE } from './documents.constants.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';

interface StoredDoc {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  storagePath: string;
  sha256: string;
  status: string;
  chunkCount: number;
  errorMsg: string | null;
  isPreset: boolean;
  createdAt: string;
  updatedAt: string;
}

describe('DocumentsController (Supertest 接口测试)', () => {
  let app: INestApplication;
  let uploadDir: string;
  let docsStore: StoredDoc[];
  let queueAddMock: ReturnType<typeof vi.fn>;
  let redisIncrMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'docmind-upload-spec-'));
    docsStore = [];
    queueAddMock = vi.fn().mockResolvedValue({ id: 'job-1' });
    redisIncrMock = vi.fn().mockResolvedValue(2);

    const mockPool = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM documents') && sql.includes('WHERE sha256 = $1')) {
          const found = docsStore.find((d) => d.sha256 === params[0]);
          return { rows: found ? [found] : [] };
        }
        if (sql.includes('INSERT INTO documents')) {
          const now = new Date().toISOString();
          const created: StoredDoc = {
            id: '11111111-1111-4111-8111-111111111111',
            title: String(params[0]),
            filename: String(params[1]),
            mimeType: String(params[2]),
            fileSize: Number(params[3]),
            storagePath: String(params[4]),
            sha256: String(params[5]),
            status: 'queued',
            chunkCount: 0,
            errorMsg: null,
            isPreset: false,
            createdAt: now,
            updatedAt: now,
          };
          docsStore.push(created);
          return { rows: [created] };
        }
        if (sql.includes('SELECT id, is_preset AS "isPreset"')) {
          const found = docsStore.find((d) => d.id === params[0]);
          return { rows: found ? [found] : [] };
        }
        if (sql.includes('DELETE FROM documents')) {
          const idx = docsStore.findIndex(
            (d) => d.id === params[0] && !d.isPreset,
          );
          if (idx === -1) return { rows: [] };
          const [removed] = docsStore.splice(idx, 1);
          return { rows: [{ storagePath: removed.storagePath }] };
        }
        return { rows: [] };
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [DocumentsController],
      providers: [
        DocumentsService,
        { provide: PG_POOL, useValue: mockPool },
        { provide: REDIS_CLIENT, useValue: { incr: redisIncrMock } },
        {
          provide: getQueueToken(DOCUMENT_INGESTION_QUEUE),
          useValue: { add: queueAddMock },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            UPLOAD_DIR: uploadDir,
            MAX_FILE_SIZE_MB: '10',
          }),
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    await rm(uploadDir, { recursive: true, force: true });
  });

  it('拒绝空请求、空文件与不支持的 .docx 扩展名', async () => {
    await request(app.getHttpServer()).post('/api/documents').expect(400);

    await request(app.getHttpServer())
      .post('/api/documents')
      .attach('file', Buffer.alloc(0), 'empty.txt')
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/documents')
      .attach('file', Buffer.from('hello world'), 'report.docx')
      .expect(400);
  });

  it('首次上传返回 202 并投递 BullMQ 任务，重复上传相同内容秒级去重且不重复入队', async () => {
    const content = Buffer.from('# DocMind\n测试上传与 SHA-256 去重', 'utf8');

    const first = await request(app.getHttpServer())
      .post('/api/documents')
      .attach('file', content, 'demo.md')
      .expect(202);

    expect(first.body.duplicated).toBe(false);
    expect(first.body.document.status).toBe('queued');
    expect(queueAddMock).toHaveBeenCalledTimes(1);

    const second = await request(app.getHttpServer())
      .post('/api/documents')
      .attach('file', content, 'demo-copy.md')
      .expect(202);

    expect(second.body.duplicated).toBe(true);
    expect(second.body.document.id).toBe(first.body.document.id);
    expect(queueAddMock).toHaveBeenCalledTimes(1);
  });

  it('校验非法 UUID 并禁止删除预置演示文档', async () => {
    await request(app.getHttpServer())
      .get('/api/documents/not-a-uuid/chunks')
      .expect(400);

    docsStore.push({
      id: '22222222-2222-4222-8222-222222222222',
      title: '预置文档',
      filename: 'preset.md',
      mimeType: 'text/markdown',
      fileSize: 100,
      storagePath: join(uploadDir, 'preset.md'),
      sha256: 'a'.repeat(64),
      status: 'ready',
      chunkCount: 3,
      errorMsg: null,
      isPreset: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await request(app.getHttpServer())
      .delete('/api/documents/22222222-2222-4222-8222-222222222222')
      .expect(403);
  });
});
