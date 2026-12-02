import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RedisConnection,
  createIORedisClient,
  type RedisOptions as BullRedisOptions,
} from 'bullmq';
import { Redis, type RedisOptions as IoRedisOptions } from 'ioredis';

/**
 * 为 BullMQ 6 注入原生 ESM 兼容的 ioredis 连接工厂。
 * BullMQ 默认未提供 clientFactory 时会通过 require('ioredis') 加载驱动，在 "type": "module" 下会失败。
 */
export function registerBullEsmClientFactory(): void {
  if (RedisConnection.clientFactory) {
    return;
  }

  RedisConnection.clientFactory = (opts) =>
    createIORedisClient(new Redis(opts as IoRedisOptions));
}

/**
 * 将 REDIS_URL 解析为显式 host/port 对象，避免被 BullMQ 默认的 localhost:6379 覆盖，并强制设置 maxRetriesPerRequest: null。
 */
export function parseRedisConnectionOptions(redisUrl: string): BullRedisOptions {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch (err) {
    throw new Error(`REDIS_URL 格式无效: ${redisUrl}`, { cause: err });
  }

  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL 协议无效，必须以 redis:// 或 rediss:// 开头');
  }
  if (!parsed.hostname) {
    throw new Error('REDIS_URL 缺少主机名');
  }

  const port = parsed.port ? Number(parsed.port) : 6379;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`REDIS_URL 端口号无效: ${parsed.port}`);
  }

  const options: BullRedisOptions = {
    host: parsed.hostname,
    port,
    maxRetriesPerRequest: null,
  };

  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (parsed.pathname.length > 1) {
    const dbSegment = parsed.pathname.slice(1);
    if (!/^\d+$/.test(dbSegment)) {
      throw new Error(`REDIS_URL 数据库编号无效: ${dbSegment}`);
    }
    options.db = Number(dbSegment);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }

  return options;
}

/**
 * 构造 API 与独立 Worker 共用的 BullModule 根配置模块。
 */
export function createBullRootModule(): DynamicModule {
  return BullModule.forRootAsync({
    inject: [ConfigService],
    useFactory: (config: ConfigService) => {
      registerBullEsmClientFactory();
      const redisUrl = config.getOrThrow<string>('REDIS_URL');
      return {
        connection: parseRedisConnectionOptions(redisUrl),
      };
    },
  });
}
