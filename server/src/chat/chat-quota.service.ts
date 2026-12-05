import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../database/database.constants.js';

export interface RateLimitResult {
  allowed: boolean;
  current: number;
  limit: number;
  retryAfterSec: number;
}

export interface DailyQuotaCheckResult {
  allowed: boolean;
  blockedBy: 'ip' | 'global' | null;
  ipUsed: number;
  ipLimit: number;
  globalUsed: number;
  globalLimit: number;
}

export interface QuotaStatus {
  date: string;
  ip: {
    used: number;
    limit: number;
    remaining: number;
  };
  global: {
    used: number;
    limit: number;
    remaining: number;
  };
  rateLimit: {
    windowSec: number;
    maxRequests: number;
  };
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = redis.call('ZCARD', key)

if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterMs = windowMs
  if oldest[2] then
    retryAfterMs = math.max(1000, windowMs - (now - tonumber(oldest[2])))
  end
  return {0, count, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs + 10000)
return {1, count + 1, 0}
`;

const DAILY_QUOTA_LUA = `
local ipKey = KEYS[1]
local globalKey = KEYS[2]
local ipLimit = tonumber(ARGV[1])
local globalLimit = tonumber(ARGV[2])
local ttlSec = tonumber(ARGV[3])

local ipUsed = tonumber(redis.call('GET', ipKey) or '0')
local globalUsed = tonumber(redis.call('GET', globalKey) or '0')

if globalUsed >= globalLimit then
  return {0, 'global', ipUsed, globalUsed}
end
if ipUsed >= ipLimit then
  return {0, 'ip', ipUsed, globalUsed}
end

local nextIp = redis.call('INCR', ipKey)
if nextIp == 1 then
  redis.call('EXPIRE', ipKey, ttlSec)
end

local nextGlobal = redis.call('INCR', globalKey)
if nextGlobal == 1 then
  redis.call('EXPIRE', globalKey, ttlSec)
end

return {1, 'ok', nextIp, nextGlobal}
`;

function formatLocalDate(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function secondsUntilNextMidnight(now: Date): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    5,
  );
  return Math.max(60, Math.ceil((nextMidnight.getTime() - now.getTime()) / 1000));
}

@Injectable()
export class ChatQuotaService {
  private readonly rateLimitWindowSec: number;
  private readonly rateLimitMaxRequests: number;
  private readonly dailyQuotaPerIp: number;
  private readonly dailyQuotaGlobal: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {
    this.rateLimitWindowSec = this.parsePositiveInt('RATE_LIMIT_WINDOW_SEC', 60);
    this.rateLimitMaxRequests = this.parsePositiveInt(
      'RATE_LIMIT_MAX_REQUESTS',
      10,
    );
    this.dailyQuotaPerIp = this.parsePositiveInt('DAILY_QUOTA_PER_IP', 30);
    this.dailyQuotaGlobal = this.parsePositiveInt('DAILY_QUOTA_GLOBAL', 200);
  }

  private parsePositiveInt(key: string, fallback: number): number {
    const value = Number(this.config.get(key));
    return Number.isInteger(value) && value > 0 ? value : fallback;
  }

  private buildRateLimitKey(ip: string): string {
    return `rl:chat:${ip}`;
  }

  private buildDailyQuotaKeys(ip: string, date: string): {
    ipKey: string;
    globalKey: string;
  } {
    return {
      ipKey: `quota:ip:${date}:${ip}`,
      globalKey: `quota:global:${date}`,
    };
  }

  async checkSlidingWindowRateLimit(
    ip: string,
    nowMs = Date.now(),
  ): Promise<RateLimitResult> {
    const key = this.buildRateLimitKey(ip);
    const windowMs = this.rateLimitWindowSec * 1000;
    const member = `${nowMs}-${randomUUID()}`;

    const raw = (await this.redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      key,
      nowMs,
      windowMs,
      this.rateLimitMaxRequests,
      member,
    )) as [number, number, number];

    const allowed = Number(raw[0]) === 1;
    const current = Number(raw[1]);
    const retryAfterMs = Number(raw[2]);

    return {
      allowed,
      current,
      limit: this.rateLimitMaxRequests,
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  }

  async checkDailyQuotaAvailable(
    ip: string,
    now = new Date(),
  ): Promise<DailyQuotaCheckResult> {
    const status = await this.getQuotaStatus(ip, now);
    if (status.global.remaining <= 0) {
      return {
        allowed: false,
        blockedBy: 'global',
        ipUsed: status.ip.used,
        ipLimit: status.ip.limit,
        globalUsed: status.global.used,
        globalLimit: status.global.limit,
      };
    }
    if (status.ip.remaining <= 0) {
      return {
        allowed: false,
        blockedBy: 'ip',
        ipUsed: status.ip.used,
        ipLimit: status.ip.limit,
        globalUsed: status.global.used,
        globalLimit: status.global.limit,
      };
    }
    return {
      allowed: true,
      blockedBy: null,
      ipUsed: status.ip.used,
      ipLimit: status.ip.limit,
      globalUsed: status.global.used,
      globalLimit: status.global.limit,
    };
  }

  async consumeDailyQuota(
    ip: string,
    now = new Date(),
  ): Promise<DailyQuotaCheckResult> {
    const date = formatLocalDate(now);
    const { ipKey, globalKey } = this.buildDailyQuotaKeys(ip, date);
    const ttlSec = secondsUntilNextMidnight(now);

    const raw = (await this.redis.eval(
      DAILY_QUOTA_LUA,
      2,
      ipKey,
      globalKey,
      this.dailyQuotaPerIp,
      this.dailyQuotaGlobal,
      ttlSec,
    )) as [number, string, number, number];

    const allowed = Number(raw[0]) === 1;
    const reason = raw[1];

    return {
      allowed,
      blockedBy: allowed ? null : reason === 'global' ? 'global' : 'ip',
      ipUsed: Number(raw[2]),
      ipLimit: this.dailyQuotaPerIp,
      globalUsed: Number(raw[3]),
      globalLimit: this.dailyQuotaGlobal,
    };
  }

  async getQuotaStatus(ip: string, now = new Date()): Promise<QuotaStatus> {
    const date = formatLocalDate(now);
    const { ipKey, globalKey } = this.buildDailyQuotaKeys(ip, date);
    const [ipRaw, globalRaw] = await this.redis.mget(ipKey, globalKey);

    const ipUsed = Number(ipRaw || 0);
    const globalUsed = Number(globalRaw || 0);

    return {
      date,
      ip: {
        used: ipUsed,
        limit: this.dailyQuotaPerIp,
        remaining: Math.max(0, this.dailyQuotaPerIp - ipUsed),
      },
      global: {
        used: globalUsed,
        limit: this.dailyQuotaGlobal,
        remaining: Math.max(0, this.dailyQuotaGlobal - globalUsed),
      },
      rateLimit: {
        windowSec: this.rateLimitWindowSec,
        maxRequests: this.rateLimitMaxRequests,
      },
    };
  }
}
