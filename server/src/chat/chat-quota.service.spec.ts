import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { ChatQuotaService } from './chat-quota.service.js';

/**
 * 内存级 Redis Lua 模拟器，精确验证滑动窗口 ZSET 与双维度日额度熔断行为
 */
function createInMemoryQuotaRedis() {
  const zsets = new Map<string, Array<{ score: number; member: string }>>();
  const counters = new Map<string, number>();

  const evalFn = vi.fn(
    async (
      script: string,
      numKeys: number,
      ...args: Array<string | number>
    ) => {
      if (script.includes('ZREMRANGEBYSCORE')) {
        const key = String(args[0]);
        const now = Number(args[1]);
        const windowMs = Number(args[2]);
        const limit = Number(args[3]);
        const member = String(args[4]);

        const list = (zsets.get(key) ?? []).filter(
          (item) => item.score > now - windowMs,
        );
        if (list.length >= limit) {
          zsets.set(key, list);
          const oldestScore = list[0]?.score ?? now;
          const retryAfterMs = Math.max(1000, windowMs - (now - oldestScore));
          return [0, list.length, retryAfterMs];
        }

        list.push({ score: now, member });
        list.sort((a, b) => a.score - b.score);
        zsets.set(key, list);
        return [1, list.length, 0];
      }

      if (script.includes('globalUsed') && numKeys === 2) {
        const ipKey = String(args[0]);
        const globalKey = String(args[1]);
        const ipLimit = Number(args[2]);
        const globalLimit = Number(args[3]);

        const ipUsed = counters.get(ipKey) ?? 0;
        const globalUsed = counters.get(globalKey) ?? 0;

        if (globalUsed >= globalLimit) {
          return [0, 'global', ipUsed, globalUsed];
        }
        if (ipUsed >= ipLimit) {
          return [0, 'ip', ipUsed, globalUsed];
        }

        const nextIp = ipUsed + 1;
        const nextGlobal = globalUsed + 1;
        counters.set(ipKey, nextIp);
        counters.set(globalKey, nextGlobal);
        return [1, 'ok', nextIp, nextGlobal];
      }

      throw new Error('Unexpected Lua script in test');
    },
  );

  const mgetFn = vi.fn(async (...keys: string[]) =>
    keys.map((key) => {
      const val = counters.get(key);
      return val === undefined ? null : String(val);
    }),
  );

  return {
    eval: evalFn,
    mget: mgetFn,
  } as unknown as Redis;
}

describe('ChatQuotaService', () => {
  let service: ChatQuotaService;

  beforeEach(() => {
    const redis = createInMemoryQuotaRedis();
    const config = new ConfigService({
      RATE_LIMIT_WINDOW_SEC: '60',
      RATE_LIMIT_MAX_REQUESTS: '3',
      DAILY_QUOTA_PER_IP: '2',
      DAILY_QUOTA_GLOBAL: '3',
    });
    service = new ChatQuotaService(redis, config);
  });

  it('滑动窗口在窗口内超限时拒绝，窗口滑过后自动恢复放行', async () => {
    const baseTime = 1_700_000_000_000;

    const r1 = await service.checkSlidingWindowRateLimit('127.0.0.1', baseTime);
    const r2 = await service.checkSlidingWindowRateLimit(
      '127.0.0.1',
      baseTime + 10_000,
    );
    const r3 = await service.checkSlidingWindowRateLimit(
      '127.0.0.1',
      baseTime + 20_000,
    );
    expect([r1.allowed, r2.allowed, r3.allowed]).toEqual([true, true, true]);

    // 第 4 次在同一 60s 窗口内应被拦截，且返回精确的 retryAfterSec
    const blocked = await service.checkSlidingWindowRateLimit(
      '127.0.0.1',
      baseTime + 25_000,
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.current).toBe(3);
    expect(blocked.retryAfterSec).toBe(35);

    // 61 秒后最早那条记录滑出窗口，再次放行
    const recovered = await service.checkSlidingWindowRateLimit(
      '127.0.0.1',
      baseTime + 61_000,
    );
    expect(recovered.allowed).toBe(true);
    expect(recovered.current).toBe(3);
  });

  it('单 IP 与全站每日配额互不半扣，并正确返回剩余额度', async () => {
    const today = new Date('2026-12-05T10:00:00');

    // IP A 消耗 2 次（达到单 IP 上限 2）
    expect((await service.consumeDailyQuota('10.0.0.1', today)).allowed).toBe(
      true,
    );
    expect((await service.consumeDailyQuota('10.0.0.1', today)).allowed).toBe(
      true,
    );

    const ipBlocked = await service.consumeDailyQuota('10.0.0.1', today);
    expect(ipBlocked.allowed).toBe(false);
    expect(ipBlocked.blockedBy).toBe('ip');
    expect(ipBlocked.globalUsed).toBe(2); // 被拒后不误扣全站额度

    // IP B 还能消耗第 3 次（达到全站上限 3）
    expect((await service.consumeDailyQuota('10.0.0.2', today)).allowed).toBe(
      true,
    );

    // IP C 请求时触发全站熔断
    const globalBlocked = await service.consumeDailyQuota('10.0.0.3', today);
    expect(globalBlocked.allowed).toBe(false);
    expect(globalBlocked.blockedBy).toBe('global');

    const status = await service.getQuotaStatus('10.0.0.1', today);
    expect(status.ip.remaining).toBe(0);
    expect(status.global.remaining).toBe(0);
    expect(status.global.used).toBe(3);
  });
});
