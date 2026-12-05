-- 启用 pgvector 扩展，让 PostgreSQL 原生支持向量存储与相似度检索
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. 文档表：记录上传文件元信息与异步处理状态机
CREATE TABLE IF NOT EXISTS documents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title        VARCHAR(255) NOT NULL,
  filename     VARCHAR(255) NOT NULL,
  mime_type    VARCHAR(100) NOT NULL,
  file_size    INTEGER NOT NULL,
  storage_path TEXT,                                   -- 临时文件存储路径（用于失败重试与删除清理）
  sha256       CHAR(64) NOT NULL UNIQUE,               -- 文件内容指纹，用于秒级去重
  status       VARCHAR(20) NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'parsing', 'embedding', 'ready', 'failed')),
  chunk_count  INTEGER NOT NULL DEFAULT 0,
  error_msg    TEXT,
  is_preset    BOOLEAN NOT NULL DEFAULT FALSE,         -- 预置演示文档标记（防止访客误删）
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 文档切片表：存储切分后的原文片段及 1024 维向量（对应 BAAI/bge-m3）
CREATE TABLE IF NOT EXISTS document_chunks (
  id           BIGSERIAL PRIMARY KEY,
  document_id  UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index  INTEGER NOT NULL,
  content      TEXT NOT NULL,
  token_count  INTEGER NOT NULL DEFAULT 0,
  embedding    vector(1024) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_chunks_document
  ON document_chunks (document_id);

-- HNSW 向量近似最近邻索引（余弦距离，供 pgvector `<=>` 检索加速）
CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw
  ON document_chunks USING hnsw (embedding vector_cosine_ops);

-- 3. 会话表：管理多轮对话，可选限定检索单篇文档（NULL 表示检索全知识库）
CREATE TABLE IF NOT EXISTS conversations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    VARCHAR(64) NOT NULL DEFAULT '',
  title        VARCHAR(255) NOT NULL DEFAULT '新对话',
  document_id  UUID REFERENCES documents(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_client
  ON conversations (client_id, updated_at DESC);

-- 4. 消息表：保存用户提问、AI 回答及 JSONB 引用溯源卡片
CREATE TABLE IF NOT EXISTS messages (
  id               BIGSERIAL PRIMARY KEY,
  conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role             VARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant')),
  content          TEXT NOT NULL,
  sources          JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ index, documentId, documentTitle, chunkIndex, score, excerpt }]
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation
  ON messages (conversation_id, id);
