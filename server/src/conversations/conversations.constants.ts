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
