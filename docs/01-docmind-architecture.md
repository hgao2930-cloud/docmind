# DocMind 系统架构与 RAG 全链路设计

## 1. 项目定位与技术栈

DocMind 是一个面向真实工程场景的通用文档知识库 AI 问答工作台，采用 TypeScript 全栈 Monorepo 结构：

- **前端**：Vue 3（Composition API + `<script setup>`）+ TypeScript + Vite，原生 `fetch + ReadableStream` 解析 SSE 事件流，零依赖安全 Markdown 渲染。
- **后端**：Node.js 24 + TypeScript（`strict: true`、ESM）+ NestJS 12（Express 适配），拆分为 **HTTP API 进程（`main.ts`）** 与 **独立队列消费 Worker 进程（`worker.ts`）**。
- **数据库**：PostgreSQL 16 + `pgvector` 扩展，同时承载结构化元信息（文档、会话、消息）与 1024 维切片向量及 HNSW 索引。
- **队列与缓存**：Redis 7 + `ioredis` + BullMQ，负责异步文档入库调度、滑动窗口限流、每日配额熔断与版本化问答缓存。
- **大模型接入**：统一 OpenAI 兼容 HTTP 协议（默认硅基流动），Embedding 采用 `BAAI/bge-m3`（1024 维），Chat 支持 `Qwen/Qwen2.5-7B-Instruct` 或 `DeepSeek-V3`。

## 2. 为什么将文档入库拆分为独立 Worker 进程

上传一份 20 页以上的 PDF 后，需要依次完成文本提取、分块、批量调用 Embedding 模型与事务写库，整体耗时数秒到十余秒。如果在 HTTP 上传接口中直接同步等待，会导致请求超时、阻塞事件循环，且网络闪断时难以重试。

DocMind 采用「前台收件 + 后台分拣」的异步解耦架构：

1. **HTTP API（`POST /api/documents`）**：校验文件类型与大小 → 计算 `SHA-256` 内容指纹去重 → 原始文件以随机 UUID 写入 `uploads/` → 在 PostgreSQL `documents` 表插入 `status = 'queued'` 记录 → 仅向 Redis BullMQ 队列投递 `{ documentId }` 轻量载荷，50ms 内返回 `202 Accepted`。
2. **独立 Worker（`worker.ts`）**：通过 `NestFactory.createApplicationContext(WorkerModule)` 启动无 HTTP 端口进程，订阅 `document-ingestion` 队列，依次流转状态机 `queued → parsing → embedding → ready / failed`。

## 3. 文本提取与分块策略

- **多格式提取**：支持 `.pdf`（`pdf-parse` v2，显式置空 `pageJoiner` 避免页码标记污染）、`.md`、`.txt`（UTF-8 严格解码失败自动回退 GB18030 防中文乱码），并清洗 PostgreSQL 不兼容的 `\u0000` 控制字符。
- **扫描件 PDF 拦截**：不做重型 OCR，提取后有效非空白字符少于 20 字即判定为扫描件/空白 PDF，抛出 `UnrecoverableError` 立即终止重试并向前端展示明确提示。
- **句末回溯滑动窗口分块**：默认单块上限 500 字、重叠窗口 `overlap = 80` 字；切分时优先在句号、问号、感叹号、分号或换行处回溯断句，其次回溯逗号，避免语义在边界被硬截断。
