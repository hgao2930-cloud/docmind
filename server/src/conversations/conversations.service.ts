import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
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
export class ConversationsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async listConversations(): Promise<ConversationRecord[]> {
    const result = await this.pool.query<ConversationRecord>(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations
       ORDER BY updated_at DESC, created_at DESC`,
    );
    return result.rows;
  }

  async getConversationById(id: string): Promise<ConversationRecord | null> {
    const result = await this.pool.query<ConversationRecord>(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations
       WHERE id = $1`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async createConversation(
    input?: CreateConversationInput,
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
      `INSERT INTO conversations (title, document_id)
       VALUES ($1, $2)
       RETURNING ${CONVERSATION_SELECT_COLUMNS}`,
      [title, documentId],
    );
    return result.rows[0];
  }

  async listMessages(conversationId: string): Promise<MessageRecord[]> {
    const existing = await this.pool.query<{ id: string }>(
      'SELECT id FROM conversations WHERE id = $1',
      [conversationId],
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
  ): Promise<{ deleted: true; id: string }> {
    const result = await this.pool.query<{ id: string }>(
      'DELETE FROM conversations WHERE id = $1 RETURNING id',
      [conversationId],
    );
    if (result.rows.length === 0) {
      throw new NotFoundException('会话不存在');
    }
    return { deleted: true, id: conversationId };
  }
}
