import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface EmbeddingApiResponse {
  data: Array<{
    index: number;
    embedding: number[];
  }>;
}

interface ChatCompletionStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
  }>;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamChatOptions {
  messages: ChatMessage[];
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
}

const EMBEDDING_BATCH_SIZE = 16;
const EMBEDDING_TIMEOUT_MS = 30_000;
const CHAT_STREAM_TIMEOUT_MS = 120_000;
const REWRITE_TIMEOUT_MS = 15_000;

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly embeddingBaseUrl: string;
  private readonly embeddingApiKey: string;
  private readonly embeddingModel: string;
  private readonly dimensions: number;
  private readonly chatBaseUrl: string;
  private readonly chatApiKey: string;
  private readonly chatModel: string;

  constructor(private readonly config: ConfigService) {
    const llmBaseUrl = this.config
      .getOrThrow<string>('LLM_BASE_URL')
      .replace(/\/+$/, '');
    const llmApiKey = this.config.getOrThrow<string>('LLM_API_KEY');

    this.chatBaseUrl = llmBaseUrl;
    this.chatApiKey = llmApiKey;
    this.chatModel =
      this.config.get<string>('CHAT_MODEL')?.trim() ||
      'deepseek-ai/DeepSeek-V3';

    // 优先读 EMBEDDING_*，没配则回退到 LLM_*，支持 Chat 与 Embedding 分平台配置
    const rawEmbeddingBase =
      this.config.get<string>('EMBEDDING_BASE_URL')?.trim() || llmBaseUrl;
    this.embeddingBaseUrl = rawEmbeddingBase.replace(/\/+$/, '');
    this.embeddingApiKey =
      this.config.get<string>('EMBEDDING_API_KEY')?.trim() || llmApiKey;
    this.embeddingModel =
      this.config.get<string>('EMBEDDING_MODEL')?.trim() || 'BAAI/bge-m3';
    this.dimensions = Number(
      this.config.get<string>('EMBEDDING_DIMENSIONS') || 1024,
    );
    if (!Number.isInteger(this.dimensions) || this.dimensions <= 0) {
      throw new Error('EMBEDDING_DIMENSIONS 配置必须为正整数');
    }
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    const results: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
      const batchVector = await this.embedBatch(batch);
      results.push(...batchVector);
    }
    return results;
  }

  async embedQuery(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error('embedQuery: 查询文本不能为空');
    }
    const [vector] = await this.embedTexts([trimmed]);
    return vector;
  }

  /**
   * 轻量非流式短文本补全（用于多轮对话的 Query Rewrite 查询改写）
   */
  async completeShortText(
    messages: ChatMessage[],
    signal?: AbortSignal,
    maxTokens = 96,
  ): Promise<string> {
    const timeoutSignal = AbortSignal.timeout(REWRITE_TIMEOUT_MS);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;

    const res = await fetch(`${this.chatBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.chatApiKey}`,
      },
      body: JSON.stringify({
        model: this.chatModel,
        messages,
        stream: false,
        temperature: 0,
        max_tokens: maxTokens,
      }),
      signal: combinedSignal,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`短文本补全失败 (${res.status}): ${text.slice(0, 200)}`);
    }

    const json = (await res.json()) as ChatCompletionResponse;
    return json.choices?.[0]?.message?.content?.trim() || '';
  }

  /**
   * 调用 OpenAI 兼容 /chat/completions 流式接口，逐块产出文本 delta；
   * 通过 AbortSignal 联动前端停止生成/断连，实时中断上游请求避免白烧 Token。
   */
  async *streamChat(options: StreamChatOptions): AsyncGenerator<string> {
    const timeoutSignal = AbortSignal.timeout(CHAT_STREAM_TIMEOUT_MS);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const res = await fetch(`${this.chatBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.chatApiKey}`,
      },
      body: JSON.stringify({
        model: this.chatModel,
        messages: options.messages,
        stream: true,
        temperature: options.temperature ?? 0.2,
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      }),
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const msg = `Chat 流式请求失败 (${res.status}): ${text.slice(0, 300)}`;
      this.logger.error(msg);
      throw new Error(msg);
    }

    if (!res.body) {
      throw new Error('Chat 响应体为空，无法建立流式读取');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finished = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const parsed = this.parseSseDataLine(rawLine);
          if (parsed?.type === 'done') {
            finished = true;
            return;
          }
          if (parsed?.type === 'delta') {
            yield parsed.text;
          }
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const rawLine of buffer.split('\n')) {
          const parsed = this.parseSseDataLine(rawLine);
          if (parsed?.type === 'delta') {
            yield parsed.text;
          }
        }
      }
    } finally {
      if (!finished) {
        await reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }
  }

  private parseSseDataLine(
    rawLine: string,
  ): { type: 'done' } | { type: 'delta'; text: string } | null {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) {
      return null;
    }

    const data = line.slice(5).trim();
    if (!data) {
      return null;
    }
    if (data === '[DONE]') {
      return { type: 'done' };
    }

    let parsed: ChatCompletionStreamChunk;
    try {
      parsed = JSON.parse(data) as ChatCompletionStreamChunk;
    } catch {
      this.logger.warn(`忽略无法解析的上游 SSE 数据块: ${data.slice(0, 120)}`);
      return null;
    }

    const content = parsed.choices?.[0]?.delta?.content;
    return typeof content === 'string' && content.length > 0
      ? { type: 'delta', text: content }
      : null;
  }

  private async embedBatch(batch: string[]): Promise<number[][]> {
    const res = await fetch(`${this.embeddingBaseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.embeddingApiKey}`,
      },
      body: JSON.stringify({
        model: this.embeddingModel,
        input: batch,
      }),
      signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text();
      const msg = `Embedding 请求失败 (${res.status}): ${text.slice(0, 300)}`;
      this.logger.error(msg);
      throw new Error(msg);
    }

    const json = (await res.json()) as Partial<EmbeddingApiResponse>;
    if (!Array.isArray(json?.data)) {
      throw new Error('Embedding 响应格式异常：缺少 data 数组');
    }

    const vectors = [...json.data]
      .sort((a, b) => a.index - b.index)
      .map((item) => item.embedding);

    if (vectors.length !== batch.length) {
      throw new Error(
        `Embedding 返回数量不匹配：期望 ${batch.length}，实际 ${vectors.length}`,
      );
    }

    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length !== this.dimensions) {
        throw new Error(
          `向量维度不匹配：期望 ${this.dimensions}，实际 ${Array.isArray(vector) ? vector.length : '非数组'}`,
        );
      }
    }

    return vectors;
  }
}
