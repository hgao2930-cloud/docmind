import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.constants.js';
import type {
  ConversationRecord,
  MessageRecord,
  MessageRole,
  MessageSource,
} from './conversations.constants.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CONVERSATION_SELECT_COLUMNS = `
  id,
  title,
  document_id AS "documentId",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

export interface CreateConversationInput {
  title?: string;
  documentId?: string | null;
}

export interface AddMessageInput {
  conversationId: string;
  role: MessageRole;
  content: string;
  sources?: MessageSource[];
}

@Injectable()
export class ConversationsService implements OnModuleInit {
  private readonly logger = new Logger(ConversationsService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * 兼容已有本地数据库卷，启动时幂等补齐 client_id 列与索引
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.pool.query(
        `ALTER TABLE conversations
         ADD COLUMN IF NOT EXISTS client_id VARCHAR(64) NOT NULL DEFAULT ''`,
      );
      await this.pool.query(
        `CREATE INDEX IF NOT EXISTS idx_conversations_client
         ON conversations (client_id, updated_at DESC)`,
      );
    } catch (err) {
      this.logger.warn(
        `初始化 conversations.client_id 兼容列失败（若数据库尚未就绪可稍后重启）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async listConversations(clientId = ''): Promise<ConversationRecord[]> {
    const result = await this.pool.query<ConversationRecord>(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations
       WHERE client_id = $1
       ORDER BY updated_at DESC, created_at DESC`,
      [clientId],
    );
    return result.rows;
  }

  async getConversationById(
    id: string,
    clientId = '',
  ): Promise<ConversationRecord | null> {
    const result = await this.pool.query<ConversationRecord>(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations
       WHERE id = $1 AND client_id = $2`,
      [id, clientId],
    );
    return result.rows[0] ?? null;
  }

  async createConversation(
    input?: CreateConversationInput,
    clientId = '',
  ): Promise<ConversationRecord> {
    const rawTitle = typeof input?.title === 'string' ? input.title.trim() : '';
    const title = rawTitle ? rawTitle.slice(0, 80) : '新对话';

    let documentId: string | null = null;
    if (input?.documentId !== undefined && input.documentId !== null) {
      if (
        typeof input.documentId !== 'string' ||
        !UUID_PATTERN.test(input.documentId)
      ) {
        throw new BadRequestException('documentId 必须为合法的 UUID');
      }
      const docCheck = await this.pool.query<{ id: string }>(
        'SELECT id FROM documents WHERE id = $1',
        [input.documentId],
      );
      if (docCheck.rows.length === 0) {
        throw new NotFoundException('指定的文档不存在');
      }
      documentId = input.documentId;
    }

    const result = await this.pool.query<ConversationRecord>(
      `INSERT INTO conversations (client_id, title, document_id)
       VALUES ($1, $2, $3)
       RETURNING ${CONVERSATION_SELECT_COLUMNS}`,
      [clientId, title, documentId],
    );
    return result.rows[0];
  }

  async listMessages(
    conversationId: string,
    clientId = '',
  ): Promise<MessageRecord[]> {
    const existing = await this.pool.query<{ id: string }>(
      'SELECT id FROM conversations WHERE id = $1 AND client_id = $2',
      [conversationId, clientId],
    );
    if (existing.rows.length === 0) {
      throw new NotFoundException('会话不存在');
    }

    const result = await this.pool.query<MessageRecord>(
      `SELECT
         id::int AS id,
         conversation_id AS "conversationId",
         role,
         content,
         sources,
         created_at AS "createdAt"
       FROM messages
       WHERE conversation_id = $1
       ORDER BY id ASC`,
      [conversationId],
    );
    return result.rows;
  }

  async addMessage(input: AddMessageInput): Promise<MessageRecord> {
    const result = await this.pool.query<MessageRecord>(
      `INSERT INTO messages (conversation_id, role, content, sources)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING
         id::int AS id,
         conversation_id AS "conversationId",
         role,
         content,
         sources,
         created_at AS "createdAt"`,
      [
        input.conversationId,
        input.role,
        input.content,
        JSON.stringify(input.sources ?? []),
      ],
    );

    await this.pool.query(
      'UPDATE conversations SET updated_at = NOW() WHERE id = $1',
      [input.conversationId],
    );

    return result.rows[0];
  }

  async deleteConversation(
    conversationId: string,
    clientId = '',
  ): Promise<{ deleted: true; id: string }> {
    const result = await this.pool.query<{ id: string }>(
      'DELETE FROM conversations WHERE id = $1 AND client_id = $2 RETURNING id',
      [conversationId, clientId],
    );
    if (result.rows.length === 0) {
      throw new NotFoundException('会话不存在');
    }
    return { deleted: true, id: conversationId };
  }
}
