import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { sha256 } from '../common/utils/hash.util.js';
import type { MessageSource } from '../conversations/conversations.constants.js';
import { REDIS_CLIENT } from '../database/database.constants.js';
import { KB_VERSION_KEY } from '../documents/documents.constants.js';

export interface CachedChatAnswer {
  answer: string;
  sources: MessageSource[];
  cachedAt: string;
}

@Injectable()
export class ChatCacheService {
  private readonly logger = new Logger(ChatCacheService.name);
  private readonly ttlSec: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {
    const rawTtl = Number(this.config.get('CHAT_CACHE_TTL_SEC'));
    this.ttlSec = Number.isInteger(rawTtl) && rawTtl > 0 ? rawTtl : 3600;
  }

  private normalizeQuestion(question: string): string {
    return question.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  async getCurrentKbVersion(): Promise<string> {
    const version = await this.redis.get(KB_VERSION_KEY);
    return version && /^\d+$/.test(version) ? version : '1';
  }

  private buildCacheKey(
    version: string,
    documentId: string | null,
    question: string,
  ): string {
    const scope = documentId ? `doc:${documentId}` : 'all';
    const questionHash = sha256(this.normalizeQuestion(question));
    return `chat:cache:v${version}:${scope}:${questionHash}`;
  }

  async get(
    question: string,
    documentId: string | null,
  ): Promise<CachedChatAnswer | null> {
    try {
      const version = await this.getCurrentKbVersion();
      const key = this.buildCacheKey(version, documentId, question);
      const raw = await this.redis.get(key);
      if (!raw) {
        return null;
      }

      const parsed = JSON.parse(raw) as Partial<CachedChatAnswer>;
      if (
        typeof parsed.answer !== 'string' ||
        !Array.isArray(parsed.sources) ||
        typeof parsed.cachedAt !== 'string'
      ) {
        return null;
      }
      return parsed as CachedChatAnswer;
    } catch (err) {
      this.logger.warn(
        `读取版本化问答缓存失败，自动降级为走实时检索: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async set(
    question: string,
    documentId: string | null,
    payload: CachedChatAnswer,
  ): Promise<void> {
    try {
      const version = await this.getCurrentKbVersion();
      const key = this.buildCacheKey(version, documentId, question);
      await this.redis.set(key, JSON.stringify(payload), 'EX', this.ttlSec);
    } catch (err) {
      this.logger.warn(
        `写入版本化问答缓存失败（不影响主流程）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
