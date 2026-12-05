import { ApiError } from '@/api/documents';

export type MessageRole = 'user' | 'assistant';

export interface MessageSource {
  index: number;
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  score: number;
  excerpt: string;
}

export interface ConversationRecord {
  id: string;
  title: string;
  documentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: number;
  conversationId: string;
  role: MessageRole;
  content: string;
  sources: MessageSource[];
  createdAt: string;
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

export interface StreamChatParams {
  conversationId?: string;
  documentId?: string | null;
  question: string;
}

export interface ChatStreamHandlers {
  onConversation?: (payload: { conversationId: string }) => void;
  onSources?: (sources: MessageSource[]) => void;
  onDelta?: (payload: { text: string }) => void;
  onDone?: (payload: { messageId: number; cached: boolean }) => void;
  onError?: (payload: { message: string }) => void;
}

interface ErrorPayload {
  message?: string | string[];
}

async function parseErrorResponse(res: Response): Promise<string> {
  const raw = await res.text();
  if (!raw) {
    return `请求失败 (${res.status})`;
  }
  try {
    const parsed = JSON.parse(raw) as ErrorPayload;
    if (Array.isArray(parsed.message) && parsed.message.length > 0) {
      return parsed.message.join('；');
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    // 非 JSON 错误体直接回退到状态码文案
  }
  return `请求失败 (${res.status})`;
}

const SESSION_STORAGE_KEY = 'docmind_session_id';

function getOrCreateClientSessionId(): string {
  try {
    const existing = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(SESSION_STORAGE_KEY, generated);
    return generated;
  } catch {
    return '';
  }
}

function buildSessionHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const sessionId = getOrCreateClientSessionId();
  if (sessionId) {
    headers.set('X-Session-Id', sessionId);
  }
  return headers;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: buildSessionHeaders(init?.headers),
  });
  if (!res.ok) {
    throw new ApiError(await parseErrorResponse(res), res.status);
  }
  return (await res.json()) as T;
}

export async function fetchConversations(): Promise<ConversationRecord[]> {
  return requestJson<ConversationRecord[]>('/api/conversations');
}

export async function fetchConversationMessages(
  conversationId: string,
): Promise<MessageRecord[]> {
  return requestJson<MessageRecord[]>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
  );
}

export async function deleteConversation(
  conversationId: string,
): Promise<{ deleted: true; id: string }> {
  return requestJson<{ deleted: true; id: string }>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  );
}

export async function fetchQuota(): Promise<QuotaStatus> {
  return requestJson<QuotaStatus>('/api/quota');
}

function dispatchSseBlock(block: string, handlers: ChatStreamHandlers): void {
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(dataLines.join('\n')) as unknown;
  } catch {
    return;
  }

  switch (eventName) {
    case 'conversation':
      handlers.onConversation?.(parsed as { conversationId: string });
      break;
    case 'sources':
      handlers.onSources?.(parsed as MessageSource[]);
      break;
    case 'delta':
      handlers.onDelta?.(parsed as { text: string });
      break;
    case 'done':
      handlers.onDone?.(parsed as { messageId: number; cached: boolean });
      break;
    case 'error':
      handlers.onError?.(parsed as { message: string });
      break;
  }
}

/**
 * 原生 fetch + ReadableStream SSE 读取器，支持 AbortController 随时中断生成
 */
export async function streamChatRequest(
  params: StreamChatParams,
  handlers: ChatStreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: buildSessionHeaders({
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    throw new ApiError(await parseErrorResponse(res), res.status);
  }

  if (!res.body) {
    throw new ApiError('流式响应体为空', 500);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        if (block.trim()) {
          dispatchSseBlock(block, handlers);
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      dispatchSseBlock(buffer, handlers);
    }
  } finally {
    reader.releaseLock();
  }
}
