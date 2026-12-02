export type DocumentStatus =
  | 'queued'
  | 'parsing'
  | 'embedding'
  | 'ready'
  | 'failed';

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

export interface UploadDocumentResponse {
  document: DocumentRecord;
  duplicated: boolean;
}

export interface HealthResponse {
  status: 'ok' | 'error';
  services: {
    postgres: 'up' | 'down';
    redis: 'up' | 'down';
  };
  timestamp: string;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface ErrorPayload {
  message?: string | string[];
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const raw = await res.text();
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function extractErrorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object' && 'message' in payload) {
    const msg = (payload as ErrorPayload).message;
    if (Array.isArray(msg) && msg.length > 0) {
      return msg.join('；');
    }
    if (typeof msg === 'string' && msg.trim()) {
      return msg;
    }
  }
  return `请求失败 (${status})`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const payload = await parseJsonSafe(res);

  if (!res.ok) {
    throw new ApiError(extractErrorMessage(payload, res.status), res.status);
  }

  return payload as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health');
  const payload = await parseJsonSafe(res);

  if (
    payload &&
    typeof payload === 'object' &&
    'services' in payload &&
    'status' in payload
  ) {
    return payload as HealthResponse;
  }

  throw new ApiError(extractErrorMessage(payload, res.status), res.status);
}

export async function fetchDocuments(): Promise<DocumentRecord[]> {
  return requestJson<DocumentRecord[]>('/api/documents');
}

export async function uploadDocument(
  file: File,
): Promise<UploadDocumentResponse> {
  const formData = new FormData();
  formData.append('file', file);

  return requestJson<UploadDocumentResponse>('/api/documents', {
    method: 'POST',
    body: formData,
  });
}

export async function fetchDocumentChunks(
  id: string,
  limit = 50,
): Promise<DocumentChunkRecord[]> {
  return requestJson<DocumentChunkRecord[]>(
    `/api/documents/${encodeURIComponent(id)}/chunks?limit=${limit}`,
  );
}

export async function retryDocument(id: string): Promise<DocumentRecord> {
  return requestJson<DocumentRecord>(
    `/api/documents/${encodeURIComponent(id)}/retry`,
    {
      method: 'POST',
    },
  );
}

export async function deleteDocument(
  id: string,
): Promise<{ deleted: true; id: string }> {
  return requestJson<{ deleted: true; id: string }>(
    `/api/documents/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}
