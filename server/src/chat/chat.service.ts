import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { AiService, type ChatMessage } from '../ai/ai.service.js';
import type {
  ConversationRecord,
  MessageRecord,
  MessageSource,
} from '../conversations/conversations.constants.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { PG_POOL } from '../database/database.constants.js';
import { ChatCacheService } from './chat-cache.service.js';
import { ChatQuotaService } from './chat-quota.service.js';
import {
  MAX_HISTORY_MESSAGES,
  MAX_QUESTION_LENGTH,
  NO_HIT_REPLY,
  type ChatStreamRequest,
  type RetrievedChunk,
  type SseEmitter,
} from './chat.constants.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface PreparedChatContext {
  clientId: string;
  question: string;
  existingConversation: ConversationRecord | null;
  documentId: string | null;
  documentTitle: string | null;
  scopeExplicitlyChanged: boolean;
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly topK: number;
  private readonly similarityThreshold: number;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly aiService: AiService,
    private readonly conversationsService: ConversationsService,
    private readonly chatCacheService: ChatCacheService,
    private readonly chatQuotaService: ChatQuotaService,
    private readonly config: ConfigService,
  ) {
    const rawTopK = Number(this.config.get('RAG_TOP_K'));
    this.topK =
      Number.isInteger(rawTopK) && rawTopK >= 1 && rawTopK <= 20 ? rawTopK : 5;

    const rawThreshold = Number(
      this.config.get('RAG_SIMILARITY_THRESHOLD') ?? 0.35,
    );
    this.similarityThreshold =
      Number.isFinite(rawThreshold) && rawThreshold >= 0 && rawThreshold <= 1
        ? rawThreshold
        : 0.35;
  }

  /**
   * 在进入 SSE 流之前校验参数与实体存在性，保证非法请求返回标准 400 / 404 JSON
   */
  async prepareContext(
    body: ChatStreamRequest | undefined,
    clientId = '',
  ): Promise<PreparedChatContext> {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('请求体不能为空');
    }

    const question =
      typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) {
      throw new BadRequestException('问题内容不能为空');
    }
    if (question.length > MAX_QUESTION_LENGTH) {
      throw new BadRequestException(
        `问题长度不能超过 ${MAX_QUESTION_LENGTH} 个字符`,
      );
    }

    let existingConversation: ConversationRecord | null = null;
    if (body.conversationId !== undefined && body.conversationId !== null) {
      if (
        typeof body.conversationId !== 'string' ||
        !UUID_PATTERN.test(body.conversationId)
      ) {
        throw new BadRequestException('conversationId 必须为合法的 UUID');
      }
      existingConversation =
        await this.conversationsService.getConversationById(
          body.conversationId,
          clientId,
        );
      if (!existingConversation) {
        throw new NotFoundException('会话不存在');
      }
    }

    let documentId: string | null;
    let documentTitle: string | null = null;
    if (body.documentId !== undefined) {
      if (body.documentId === null) {
        documentId = null;
      } else if (
        typeof body.documentId === 'string' &&
        UUID_PATTERN.test(body.documentId)
      ) {
        const docCheck = await this.pool.query<{
          id: string;
          title: string;
          status: string;
        }>('SELECT id, title, status FROM documents WHERE id = $1', [
          body.documentId,
        ]);
        if (docCheck.rows.length === 0) {
          throw new NotFoundException('指定的文档不存在');
        }
        if (docCheck.rows[0].status !== 'ready') {
          throw new BadRequestException(
            '该文档尚未解析就绪，暂时无法限定单篇检索',
          );
        }
        documentId = body.documentId;
        documentTitle = docCheck.rows[0].title;
      } else {
        throw new BadRequestException('documentId 必须为合法的 UUID 或 null');
      }
    } else {
      documentId = existingConversation?.documentId ?? null;
      if (documentId) {
        const docCheck = await this.pool.query<{
          title: string;
          status: string;
        }>('SELECT title, status FROM documents WHERE id = $1', [documentId]);
        if (docCheck.rows[0]?.status === 'ready') {
          documentTitle = docCheck.rows[0].title;
        } else {
          documentId = null;
        }
      }
    }

    const scopeExplicitlyChanged =
      body.documentId !== undefined &&
      existingConversation !== null &&
      existingConversation.documentId !== documentId;

    return {
      clientId,
      question,
      existingConversation,
      documentId,
      documentTitle,
      scopeExplicitlyChanged,
    };
  }

  async executeStream(
    ctx: PreparedChatContext,
    clientIp: string,
    emit: SseEmitter,
    signal: AbortSignal,
  ): Promise<void> {
    const conversation =
      ctx.existingConversation ??
      (await this.conversationsService.createConversation(
        {
          title: ctx.question.slice(0, 30),
          documentId: ctx.documentId,
        },
        ctx.clientId,
      ));

    if (ctx.scopeExplicitlyChanged) {
      await this.pool.query(
        'UPDATE conversations SET document_id = $2, updated_at = NOW() WHERE id = $1',
        [conversation.id, ctx.documentId],
      );
    }

    emit('conversation', { conversationId: conversation.id });

    // 先拉取历史消息，再写入本轮 user 消息，避免把当前问题重复放进历史
    const priorMessages = ctx.existingConversation
      ? await this.conversationsService.listMessages(
          conversation.id,
          ctx.clientId,
        )
      : [];

    await this.conversationsService.addMessage({
      conversationId: conversation.id,
      role: 'user',
      content: ctx.question,
    });

    if (signal.aborted) {
      return;
    }

    // 仅对无历史上下文的独立首轮提问走版本化缓存，命中缓存不消耗大模型与每日配额
    const cacheEligible = priorMessages.length === 0;
    if (cacheEligible) {
      const cached = await this.chatCacheService.get(
        ctx.question,
        ctx.documentId,
      );
      if (signal.aborted) {
        return;
      }
      if (cached) {
        this.logger.log(`问答命中版本化缓存 conversation=${conversation.id}`);
        emit('sources', cached.sources);
        emit('delta', { text: cached.answer });
        const saved = await this.conversationsService.addMessage({
          conversationId: conversation.id,
          role: 'assistant',
          content: cached.answer,
          sources: cached.sources,
        });
        emit('done', { messageId: saved.id, cached: true });
        return;
      }
    }

    // 真正需要调用模型前再扣减当日配额，确保 400/404 与缓存命中都不白扣额度
    const quotaResult = await this.chatQuotaService.consumeDailyQuota(clientIp);
    if (!quotaResult.allowed) {
      const quotaMsg =
        quotaResult.blockedBy === 'global'
          ? `全站今日演示额度已用完（上限 ${quotaResult.globalLimit} 次），请明天再试`
          : `今日单 IP 体验次数已达上限（${quotaResult.ipLimit} 次），请明天再试`;
      emit('error', { message: quotaMsg });
      return;
    }

    // 多轮追问时执行 Query Rewrite，补全省略主语/代词（如“它有啥缺点？”）提升 pgvector 召回率
    const retrievalQuery =
      priorMessages.length > 0
        ? await this.rewriteQuestionForRetrieval(
            ctx.question,
            priorMessages,
            signal,
          )
        : ctx.question;
    if (signal.aborted) {
      return;
    }

    const queryVector = await this.aiService.embedQuery(retrievalQuery);
    if (signal.aborted) {
      return;
    }

    const matchedChunks = await this.retrieveChunks(
      queryVector,
      ctx.documentId,
    );
    if (signal.aborted) {
      return;
    }

    if (matchedChunks.length === 0) {
      const noHitMessage = ctx.documentTitle
        ? `当前仅在单篇文档《${ctx.documentTitle}》中检索，未找到与该问题足够相关的内容。建议在顶部切回「全部就绪文档」后再试。`
        : NO_HIT_REPLY;
      emit('sources', []);
      emit('delta', { text: noHitMessage });
      const saved = await this.conversationsService.addMessage({
        conversationId: conversation.id,
        role: 'assistant',
        content: noHitMessage,
        sources: [],
      });
      emit('done', { messageId: saved.id, cached: false });
      return;
    }

    const sources = this.toMessageSources(matchedChunks);
    emit('sources', sources);

    const promptMessages = this.buildRagMessages(
      ctx.question,
      matchedChunks,
      priorMessages,
    );

    let fullAnswer = '';
    for await (const delta of this.aiService.streamChat({
      messages: promptMessages,
      signal,
    })) {
      if (signal.aborted) {
        break;
      }
      fullAnswer += delta;
      emit('delta', { text: delta });
    }

    if (signal.aborted) {
      this.logger.log(
        `会话 ${conversation.id} 前端主动中断生成（已输出 ${fullAnswer.length} 字）`,
      );
      if (fullAnswer.trim()) {
        await this.conversationsService
          .addMessage({
            conversationId: conversation.id,
            role: 'assistant',
            content: fullAnswer,
            sources,
          })
          .catch(() => undefined);
      }
      return;
    }

    const finalContent = fullAnswer.trim() || NO_HIT_REPLY;
    const saved = await this.conversationsService.addMessage({
      conversationId: conversation.id,
      role: 'assistant',
      content: finalContent,
      sources,
    });

    // 仅当正常命中且完整生成（非空、未被中断）时写入版本化缓存
    if (cacheEligible && fullAnswer.trim().length > 0) {
      await this.chatCacheService.set(ctx.question, ctx.documentId, {
        answer: finalContent,
        sources,
        cachedAt: new Date().toISOString(),
      });
    }

    emit('done', { messageId: saved.id, cached: false });
  }

  private async rewriteQuestionForRetrieval(
    question: string,
    priorMessages: MessageRecord[],
    signal: AbortSignal,
  ): Promise<string> {
    const recentHistory = priorMessages
      .slice(-4)
      .map(
        (m) =>
          `${m.role === 'user' ? '用户' : '助手'}：${m.content.slice(0, 220)}`,
      )
      .join('\n');

    try {
      const rewritten = await this.aiService.completeShortText(
        [
          {
            role: 'system',
            content:
              '你是检索查询改写器。根据对话历史，把用户的最新追问改写成一句独立、完整、适合向量检索的中文问题（补全省略的主语或代词）。如果最新问题本身已经完全独立清晰，直接原样输出。只输出改写后的问题本身，不要任何解释或前缀。',
          },
          {
            role: 'user',
            content: `【最近对话历史】\n${recentHistory}\n\n【最新追问】\n${question}`,
          },
        ],
        signal,
        96,
      );

      if (rewritten && rewritten.length <= 300) {
        if (rewritten !== question) {
          this.logger.log(`多轮检索改写: "${question}" → "${rewritten}"`);
        }
        return rewritten;
      }
    } catch (err) {
      if (signal.aborted) {
        return question;
      }
      this.logger.warn(
        `Query Rewrite 失败，回退使用原始提问: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return question;
  }

  async retrieveChunks(
    queryVector: number[],
    documentId: string | null,
  ): Promise<RetrievedChunk[]> {
    const result = await this.pool.query<RetrievedChunk>(
      `SELECT
         c.document_id AS "documentId",
         d.title AS "documentTitle",
         c.chunk_index AS "chunkIndex",
         c.content,
         (1 - (c.embedding <=> $1::vector))::float8 AS score
       FROM document_chunks c
       INNER JOIN documents d ON d.id = c.document_id
       WHERE d.status = 'ready'
         AND ($2::uuid IS NULL OR c.document_id = $2::uuid)
       ORDER BY c.embedding <=> $1::vector ASC
       LIMIT $3`,
      [JSON.stringify(queryVector), documentId, this.topK],
    );

    return result.rows.filter((row) => row.score >= this.similarityThreshold);
  }

  private toMessageSources(chunks: RetrievedChunk[]): MessageSource[] {
    return chunks.map((chunk, idx) => ({
      index: idx + 1,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      chunkIndex: chunk.chunkIndex,
      score: Number(chunk.score.toFixed(4)),
      excerpt:
        chunk.content.length > 260
          ? `${chunk.content.slice(0, 260)}...`
          : chunk.content,
    }));
  }

  private buildRagMessages(
    question: string,
    chunks: RetrievedChunk[],
    priorMessages: MessageRecord[],
  ): ChatMessage[] {
    const systemPrompt = [
      '你是 DocMind 文档知识库问答助手。请严格遵循以下规则：',
      '1. 仅依据下方提供的「知识库参考片段」作答，严禁编造参考片段中未提及的事实。',
      '2. 必须先消化并提炼核心信息，用你自己的语言清晰归纳回答，严禁大段照抄或堆砌原文。',
      '3. 回答结构：先用 1 句话给出直接结论，再按需要分 2~4 条精炼要点展开（每条控制在 1~2 句话），并在对应观点后用 [1]、[2] 标注引用编号。',
      '4. 如果参考片段仅覆盖部分问题，请如实说明已有结论并指出文档未提及的部分。',
      '5. 使用简洁的中文 Markdown 格式输出。',
    ].join('\n');

    const contextText = chunks
      .map(
        (chunk, idx) =>
          `[${idx + 1}] 文档《${chunk.documentTitle}》（切片 #${chunk.chunkIndex + 1}，相似度 ${chunk.score.toFixed(2)}）：\n${chunk.content}`,
      )
      .join('\n\n---\n\n');

    const historyMessages: ChatMessage[] = priorMessages
      .slice(-MAX_HISTORY_MESSAGES)
      .map((msg) => ({
        role: msg.role,
        content: msg.content,
      }));

    return [
      { role: 'system', content: systemPrompt },
      ...historyMessages,
      {
        role: 'user',
        content: `【知识库参考片段】\n${contextText}\n\n【用户问题】\n${question}`,
      },
    ];
  }
}
