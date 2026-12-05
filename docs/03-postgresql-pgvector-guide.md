# PostgreSQL + pgvector 向量检索与防幻觉实践

## 1. 单库统一承载业务数据与向量索引

相比额外维护一套独立向量数据库（容易产生元信息与向量数据双写不一致），DocMind 基于 PostgreSQL 16 + `pgvector` 扩展在同一个事务内完成业务状态与向量落库：

- `documents` 表保存文件元信息、`storage_path`、`sha256` 唯一索引及状态机字段。
- `document_chunks` 表通过外键 `document_id REFERENCES documents(id) ON DELETE CASCADE` 关联文档，存储原文片段 `content` 与 `vector(1024)` 向量列。删除文档时，所有切片与向量自动级联清理。
- 向量列上建立 HNSW 近似最近邻索引：`CREATE INDEX idx_chunks_embedding_hnsw ON document_chunks USING hnsw (embedding vector_cosine_ops);`。

## 2. 重试幂等与事务一致性

Worker 在将向量写入 PostgreSQL 时，使用单条数据库连接开启显式事务：

1. `SELECT id FROM documents WHERE id = $1 FOR UPDATE` 加行锁，防止向量化耗时期间文档被并发删除导致外键报错。
2. `DELETE FROM document_chunks WHERE document_id = $1` 清空该文档残留的半成品切片，确保失败重试不会触发 `(document_id, chunk_index)` 唯一约束冲突。
3. 按每批 200 条参数化批量 `INSERT` 写入切片与 `$n::vector` 向量。
4. 同一事务内更新 `documents` 为 `status = 'ready'` 与 `chunk_count`，最后 `COMMIT`。

## 3. 余弦相似度 Top-K 召回与防幻觉控制

用户提问时，后端使用与入库完全一致的 `BAAI/bge-m3` 模型将问题转为 1024 维向量，然后执行参数化 SQL 检索：

```sql
SELECT c.document_id, d.title, c.chunk_index, c.content,
       (1 - (c.embedding <=> $1::vector))::float8 AS score
FROM document_chunks c
INNER JOIN documents d ON d.id = c.document_id
WHERE d.status = 'ready'
  AND ($2::uuid IS NULL OR c.document_id = $2::uuid)
ORDER BY c.embedding <=> $1::vector ASC
LIMIT $3;
```

为了降低大模型幻觉并保证回答可核验，系统引入了三层约束：

1. **相似度阈值过滤**：默认 `RAG_SIMILARITY_THRESHOLD = 0.35`，过滤掉低分噪声切片；若无任何切片达标，直接返回「知识库未命中相关内容」，不把无关上下文喂给模型编造答案。
2. **严格引用 Prompt**：在系统提示词中要求模型仅依据编号参考片段作答，并在结论处使用 `[1]`、`[2]` 标注来源。
3. **结构化溯源持久化**：SSE 响应先推送 `event: sources`，生成结束后将原文摘录、所属文档、切片序号与相似度分数持久化到 `messages.sources`（`JSONB`）列，前端可随时展开核对。
