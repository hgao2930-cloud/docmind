export const DOCUMENT_INGESTION_QUEUE = 'document-ingestion';
export const DOCUMENT_INGESTION_JOB = 'ingest-document';
export const KB_VERSION_KEY = 'kb:version';

export type DocumentStatus =
  | 'queued'
  | 'parsing'
  | 'embedding'
  | 'ready'
  | 'failed';

export interface DocumentIngestionJobData {
  documentId: string;
}

export interface DocumentRecord {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  status: DocumentStatus;
  chunkCount: number;
  errorMsg: string | null;
  isPreset: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentChunkRecord {
  id: number;
  documentId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  createdAt: string;
}

export const DOCUMENT_JOB_DEFAULT_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 2000,
  },
  removeOnComplete: 100,
  removeOnFail: 200,
};