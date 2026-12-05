export interface ChatStreamRequest {
  conversationId?: string;
  documentId?: string | null;
  question: string;
}

export interface RetrievedChunk {
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  content: string;
  score: number;
}

export type SseEventName =
  | 'conversation'
  | 'sources'
  | 'delta'
  | 'done'
  | 'error';

export type SseEmitter = (event: SseEventName, data: unknown) => void;

export const MAX_QUESTION_LENGTH = 2000;
export const MAX_HISTORY_MESSAGES = 6;
export const NO_HIT_REPLY =
  '当前知识库中未检索到与该问题足够相关的内容，请尝试换一种问法，或在左侧上传相关文档后再试。';
