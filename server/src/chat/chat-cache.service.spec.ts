import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { KB_VERSION_KEY } from '../documents/documents.constants.js';
import { ChatCacheService } from './chat-cache.service.js';

function createInMemoryKvRedis() {
  const store = new Map<string, string>();

  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    incr: vi.fn(async (key: string) => {
      const next = Number(store.get(key) ?? '0') + 1;
      store.set(key, String(next));
      return next;
    }),
  } as unknown as Redis;
}

describe('ChatCacheService', () => {
  it('命中版本化缓存、按作用域隔离，且递增 kb:version 后旧缓存自动失效', async () => {
    const redis = createInMemoryKvRedis();
    const config = new ConfigService({ CHAT_CACHE_TTL_SEC: '3600' });
    const cacheService = new ChatCacheService(redis, config);

    const samplePayload = {
      answer: 'DocMind 使用 BullMQ 处理异步文档入库 [1]。',
      sources: [
        {
          index: 1,
          documentId: '11111111-1111-4111-8111-111111111111',
          documentTitle: '架构设计',
          chunkIndex: 0,
          score: 0.88,
          excerpt: 'DocMind 采用 BullMQ 独立 Worker...',
        },
      ],
      cachedAt: '2026-12-05T12:00:00.000Z',
    };

    // 写入全库作用域缓存
    await cacheService.set('  DocMind 为什么用   BullMQ？ ', null, samplePayload);

    // 空格和大小写归一化后应命中
    const hit = await cacheService.get('docmind 为什么用 bullmq？', null);
    expect(hit).toEqual(samplePayload);

    // 切换到单篇文档作用域不应串用全库缓存
    const differentScope = await cacheService.get(
      'docmind 为什么用 bullmq？',
      '11111111-1111-4111-8111-111111111111',
    );
    expect(differentScope).toBeNull();

    // 模拟新增或删除文档触发 INCR kb:version（从默认 1 变为 2）
    await redis.incr(KB_VERSION_KEY);
    await redis.incr(KB_VERSION_KEY);

    // 旧缓存自然逻辑失效，无需扫描删除旧 Key
    const afterBump = await cacheService.get('docmind 为什么用 bullmq？', null);
    expect(afterBump).toBeNull();
  });
});
