# Redis 生产工程实战：限流、熔断、版本化缓存与队列

在调用真实计费大模型 API 的公网演示应用中，Redis 承担了四项不可替代的核心职责。

## 1. 滑动窗口限流（ZSET + 原子 Lua 脚本）

固定窗口计数器在跨分钟边界容易出现 2 倍瞬时突发流量。DocMind 采用 Redis `ZSET` 实现精确滑动窗口限流：

- **Key 设计**：`rl:chat:{ip}`，member 为 `${timestampMs}-${uuid}`，score 为请求毫秒时间戳。
- **原子执行**：通过单条 Lua 脚本在 Redis 单线程内依次执行 `ZREMRANGEBYSCORE`（剔除 60 秒窗口外记录）→ `ZCARD`（统计窗口内请求数）→ 若未超限才 `ZADD` 并刷新 `PEXPIRE`。
- **精确 `Retry-After`**：超限拒绝时不写入新记录，并通过 `ZRANGE key 0 0 WITHSCORES` 读取窗口内最早一条记录的时间戳，精确计算剩余等待秒数写入 HTTP `Retry-After` 响应头，返回 `429 Too Many Requests`。

## 2. 单 IP + 全站双维度每日额度熔断

为防止恶意脚本刷空 API 余额，系统在限流守卫中串联了每日额度熔断检查：

- **Key 设计**：`quota:ip:{YYYY-MM-DD}:{ip}`（单 IP 默认 30 次/日）与 `quota:global:{YYYY-MM-DD}`（全站默认 200 次/日）。
- **防半扣原子脚本**：Lua 脚本先同时校验全局与单 IP 两个阈值，只有均未超限时才同步执行 `INCR`，并在计数为 `1` 时设置距离次日零点的 `EXPIRE`。
- **检查顺序与 Fail-Closed**：先过滑动窗口限流、再扣每日额度（被限流挡掉的高频请求不消耗每日次数）；当 Redis 不可用时守卫返回 `503` 拒绝放行，避免无保护透传消耗余额。

## 3. 基于 `kb:version` 的版本化问答缓存一致性

当知识库新增或删除文档后，旧问题的缓存答案必须立刻失效。传统的 `KEYS chat:cache:*` 扫描删除会阻塞 Redis 主线程，存在删键风暴风险。

DocMind 采用轻量的**版本号逻辑失效**策略：

1. Redis 中维护一个全局整数键 `kb:version`（初始为 `1`）。
2. 缓存 Key 嵌入版本号、检索范围与归一化问题哈希：`chat:cache:v{version}:{all|doc:<id>}:{sha256(normalizedQuestion)}`。
3. 仅对无历史上下文的独立首轮提问，且明确命中知识库并完整生成（未被中途停止）的回答写入带 TTL（3600 秒）的缓存。
4. 每当 Worker 将新文档写入 `ready` 或用户删除文档时，执行 `INCR kb:version`；旧版本 Key 自然不再被命中，并由 TTL 后台回收，实现零删键开销的强一致性。

## 4. BullMQ 异步队列与可靠性保障

- **阻塞连接参数**：BullMQ Worker 依赖 Redis 阻塞弹出命令长挂等任务，因此专用连接必须配置 `maxRetriesPerRequest: null`，与 HTTP 接口使用的快速失败连接（`maxRetriesPerRequest: 2`）隔离。
- **区分可重试与不可恢复错误**：网络超时或模型限流按 `attempts: 3` + 指数退避自动重试；扫描件 PDF 等确定性失败抛出 `UnrecoverableError` 立即终止。
