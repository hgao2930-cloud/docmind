# Docker Compose 多容器编排与 Nginx SSE 流式避坑手册

## 1. 生产多容器拓扑与同镜像复用

DocMind 生产编排（`docker-compose.prod.yml`）包含 5 个核心服务：

- `postgres`（`pgvector/pgvector:pg16`）：挂载持久化卷与 `init.sql`，通过 `pg_isready` 健康检查。
- `redis`（`redis:7-alpine`）：开启 `--appendonly yes` AOF 持久化与 `redis-cli ping` 健康检查。
- `api`（NestJS HTTP 服务）：监听内部 3001 端口，暴露 `/api/health` 健康检查。
- `worker`（BullMQ 独立消费者）：与 `api` **复用同一个多阶段构建的后端镜像**，仅将启动命令覆盖为 `node dist/worker.js`，并挂载同一个 `docmind_uploads` 共享数据卷读取上传文件。
- `web`（Nginx + Vue 3 静态产物）：统一对外暴露 80 端口，负责前端 SPA 路由回退与 `/api/` 反向代理。

## 2. 后端多阶段 Dockerfile 选型要点

- 构建阶段编译 TypeScript，运行阶段仅执行 `npm ci --omit=dev` 并复制 `dist/` 产物，显著减小最终镜像体积。
- 选用 `node:24-slim`（Debian glibc）而非 Alpine（musl），因为 `pdf-parse` v2 依赖的原生 Canvas 绑定与完整 ICU 字符集（如 `GB18030` 解码）在 glibc 环境下零编译开箱即用。
- 入口进程（`main.ts` 与 `worker.ts`）均启用了 `app.enableShutdownHooks()`，在容器滚动更新收到 `SIGTERM` 时优雅关闭 HTTP 服务、等待当前 BullMQ 任务完成并释放 PG/Redis 连接。

## 3. Nginx 反向代理 SSE 的核心避坑配置

Server-Sent Events（SSE）在本地开发直连 Node 时逐字流畅，但上线经过 Nginx 反向代理后常出现「卡顿数秒后整段突然蹦出」的问题，根因是 Nginx 默认开启了 `proxy_buffering on`，会攒满缓冲区才转发给浏览器。

生产 `nginx.conf` 中需要针对 `/api/chat/stream` 做专项配置：

```nginx
location /api/chat/stream {
  proxy_pass http://api:3001;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 180s;
  chunked_transfer_encoding on;
}
```

同时后端也在响应头中显式返回 `X-Accel-Buffering: no` 与 `Cache-Control: no-cache, no-transform`，双重保险确保流式输出零攒包延迟；此外设置 `client_max_body_size 15M;` 避免上传 10MB PDF 时触发 Nginx 默认 1MB 限制（`413` 错误）。

## 4. 前端停止生成与服务端断连止损

前端通过 `fetch` 传入 `AbortController.signal` 读取 SSE 流，点击「停止生成」时主动取消连接；后端 `ChatController` 监听 `res.on('close')` 并检查 `!res.writableEnded`，一旦感知到客户端提前断开，立刻调用上游 `AbortController.abort()` 终止对大模型的请求，避免白烧 Token。
