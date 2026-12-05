# DocMind · 通用文档知识库 AI 问答工作台

> TypeScript 全栈 RAG 知识库问答系统：基于 **NestJS 12 + Vue 3 + PostgreSQL (`pgvector`) + Redis (`BullMQ` / Lua) + SSE + Docker Compose** 构建。

## 核心能力一览

- **异步文档入库管道（BullMQ + 独立 Worker）**：支持文本型 PDF / Markdown / TXT 上传、`SHA-256` 秒级去重、句末回溯滑动窗口分块、批量 1024 维向量化与状态机实时追踪（`queued → parsing → embedding → ready / failed`），支持切片预览、失败重试与级联清理。
- **语义召回与防幻觉问答（`pgvector` + SSE）**：支持全库或限定单篇文档的 HNSW 余弦相似度 Top-K 召回、相似度阈值兜底、带 `[1][2]` 引用编号约束的流式回答、`AbortController` 断连即时止损 Token，以及可折叠原文引用溯源卡片。
- **Redis 生产级防护与缓存一致性**：
  - `ZSET + Lua` 原子滑动窗口限流（返回精确 `Retry-After` 与 `429`）；
  - 单 IP + 全站双维度每日额度熔断（原子防半扣 + `GET /api/quota` 实时展示）；
  - 基于 `kb:version` 的版本化问答缓存，文档入库就绪或删除时自动 `INCR kb:version` 逻辑失效，零 `KEYS` 扫库开销。
- **开箱即用与容器化交付**：内置 4 篇预置技术文档与幂等导入脚本 `seed.ts`，提供多阶段构建 Dockerfile、含 SSE 关闭缓冲的 Nginx 配置与一键 `docker-compose.prod.yml`。

---

## 系统架构

```text
                          ┌──────────────────────────┐
                          │   Browser (Vue 3 + TS)   │
                          │  文档栏 / 切片抽屉 / SSE   │
                          └────────────┬─────────────┘
                                       │ HTTP / SSE
                          ┌────────────▼─────────────┐
                          │    Nginx (web :80)       │
                          │  /api/chat/stream        │
                          │  proxy_buffering off     │
                          └────────────┬─────────────┘
                                       │
           ┌───────────────────────────┴───────────────────────────┐
           │                                                       │
┌──────────▼──────────┐                                 ┌──────────▼──────────┐
│  NestJS API (:3001) │                                 │  BullMQ Worker      │
│  main.ts            │                                 │  worker.ts (无端口)  │
│  • 上传去重 & 投递   │                                 │  • PDF/MD/TXT 提取   │
│  • 限流/配额/缓存    │                                 │  • 句末回溯分块       │
│  • pgvector 检索     │                                 │  • 批量 Embedding    │
│  • SSE + Abort      │                                 │  • 事务幂等写向量     │
└────┬───────────┬────┘                                 └────┬───────────┬────┘
     │           │                                           │           │
     ▼           ▼                                           ▼           ▼
┌─────────────────────┐                                 ┌─────────────────────┐
│ PostgreSQL 16       │                                 │ Redis 7 (AOF)       │
│ + pgvector (HNSW)   │                                 │ • BullMQ 异步队列    │
│ • documents         │                                 │ • rl:chat:{ip} ZSET │
│ • document_chunks   │                                 │ • quota:ip/global   │
│ • conversations     │                                 │ • kb:version + 缓存  │
│ • messages (JSONB)  │                                 └─────────────────────┘
└─────────────────────┘
```

---

## 目录结构

```text
docmind/
├── docker-compose.yml          # 本地开发底座（PostgreSQL pgvector + Redis）
├── docker-compose.prod.yml     # 生产全栈编排（Nginx + API + Worker + PG + Redis）
├── .env.example                # 环境变量模板
├── docs/                       # 4 篇冷启动预置演示文档
├── frontend/                   # Vue 3 + TypeScript + Vite 前端
│   ├── Dockerfile
│   ├── nginx.conf              # SPA 回退 + /api/chat/stream 关闭代理缓冲
│   └── src/
│       ├── api/                # REST 与原生 fetch SSE 流式读取器
│       ├── components/         # DocumentSidebar / ChunkPreviewDrawer / ChatPanel
│       ├── composables/        # useDocuments（按需轮询）/ useChat（AbortController）
│       ├── utils/              # 零依赖 XSS 安全 Markdown 渲染器
│       └── views/              # WorkspaceView 工作台
└── server/                     # NestJS 12 严格 TS 后端（API / Worker / Seed 共用模块）
    ├── Dockerfile              # 多阶段构建（API 与 Worker 复用同一镜像）
    ├── sql/init.sql            # pgvector 扩展、4 张核心表与 HNSW 索引
    └── src/
        ├── main.ts             # HTTP API 入口
        ├── worker.ts           # 独立 BullMQ Worker 进程入口
        ├── seed.ts             # 预置文档幂等导入脚本
        ├── ai/                 # OpenAI 兼容批量 Embedding + 流式 Chat 客户端
        ├── documents/          # 文档上传去重、队列投递、Worker 消费者、重试与删除
        ├── conversations/      # 会话与历史消息 CRUD
        ├── chat/               # RAG 检索、SSE 流式问答、Lua 限流/配额 Guard、版本化缓存
        ├── database/           # PG 连接池与 Redis 全局模块
        ├── queue/              # BullMQ 6 原生 ESM 连接工厂配置
        └── health/             # GET /api/health
```

---

## 本地开发启动

### 1. 准备环境变量与基础服务

```bash
cp .env.example .env
# 编辑 .env，填入可用的 LLM_API_KEY（默认硅基流动，支持 Chat 与 BAAI/bge-m3 Embedding）

docker compose up -d
docker compose ps
```

### 2. 安装依赖并启动后端、Worker 与前端

```bash
# 终端 1：启动 HTTP API (http://localhost:3001)
cd server
npm install
npm run start:dev

# 终端 2：启动独立 BullMQ Worker
cd server
npm run start:worker:dev

# 终端 3：导入 4 篇预置演示文档（幂等，重复运行不会重复调 Embedding）
cd server
npm run seed

# 终端 4：启动前端工作台 (http://localhost:5173)
cd frontend
npm install
npm run dev
```

---

## 自动化测试

```bash
cd server
npm run lint          # oxlint --type-aware 静态检查
npx tsc --noEmit      # TypeScript 严格类型检查
npm test              # Vitest 单元测试与 Supertest 接口测试
```

覆盖核心测试套件：
- `chunker.util.spec.ts`：句末回溯分块、重叠窗口、换行归一化与非法参数校验
- `text-extractor.util.spec.ts`：PDF/MD/TXT 提取、GB18030/UTF-16 解码、控制符清洗、扫描件拦截与大小守卫
- `chat-quota.service.spec.ts`：Redis 滑动窗口限流与单 IP/全站双日额度熔断
- `chat-cache.service.spec.ts`：问题归一化、作用域隔离与 `kb:version` 版本化失效
- `documents.controller.spec.ts`：Supertest 上传校验、SHA-256 去重、非法 UUID 拦截与预置文档删除保护（`403`）

---

## Docker Compose 生产部署

```bash
# 1. 准备生产 .env（配置强密码与 LLM_API_KEY，可选 WEB_PORT=80）
cp .env.example .env

# 2. 构建并一键拉起全部 5 个容器（postgres / redis / api / worker / web）
docker compose -f docker-compose.prod.yml up -d --build

# 3. 导入预置演示文档（幂等）
docker compose -f docker-compose.prod.yml exec api node dist/seed.js

# 4. 查看服务健康状态
docker compose -f docker-compose.prod.yml ps
```

访问 `http://<服务器IP>` 即可打开完整工作台。
