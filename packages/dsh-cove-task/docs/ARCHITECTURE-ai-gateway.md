# AI 生成统一网关 `askDsh` 与统一显示方案

## 落地状态（2026-12-20）

- 第一步已完成：`askDsh` 网关、统一 AI job 状态/胶囊/来源行，AI 优化与需求澄清已接入。
- 第二步已完成：洞察/早会、整理建议、关系建议、OKR、起名、任务文档、逾期归因全部迁到 `askDsh`；删除 `askModelLong` / `askModelForTitle` / `askModelForInsight` / `askInsightViaSession` / `organizeViaSession` 与 `llm.stream` 回退；`test/aiChainGuard.mjs` 守卫单链路。
- 第三步已完成：同步流水线清理过期 AI 会话（feature 跨日、run 失败保留 24h）；`askDsh.metrics()` + `GET /api/ai/metrics` 指标；AI 会话统一 `permissionMode: readonly`；CONTRACT/README 已更新。

## 0. 已确认决策

1. 网关命名：`askDsh`。
2. 取消后台 `llm.stream` 回退，保证单链路；DSH 会话失败直接报错。
3. `run` 会话成功即归档、失败保留排查；`feature` 会话按日/范围轮换。
4. 任务文档生成首期用 `run` 会话。
5. 需要统一 AI 状态胶囊。

## 1. 架构原则（减法版）

- 一个网关 `askDsh`；所有插件 AI 生成只走 DSH 会话能力。
- 只分两类会话：`feature`（功能/范围复用）与 `run`（每次执行一条，结束归档）。
- 不再保留：三个 `askModel*` 包装、`askInsightViaSession` / `organizeViaSession` 重复实现、后台 `llm.stream` 回退。
- 不建后端任务中心：前端共享一份内存 job store 即可驱动状态与显示；网关同步返回结果。
- 不建通用 JSON schema 引擎：网关只负责提取/解析 JSON，具体校验函数由功能提供；失败直接返回错误，由用户点重试，不做自动重试。
- 不建全局调度器/并发限制器：只保证同一条会话内串行；`run` 会话天然并行。
- 不建按能力的权限矩阵：所有 AI 生成材料都由插件直接注入 Prompt，会话统一使用无工具/只读模式（实现前核对 `agents.create` 是否支持预设；不支持则用隔离 cove 工作区 + Prompt 约束，不在插件内另造权限系统）。

## 2. 会话分类

| 能力 | 会话类型 | 会话键 / 命名 | 说明 |
| --- | --- | --- | --- |
| 洞察 / 早会 | `feature` | `insight`，`Cove · 洞察 <日期>` | 同日按钮/重生成复用上下文；次日轮换归档 |
| AI 优化 | `run` | `Cove · Prompt 优化` | 每次独立；结束归档 |
| 需求澄清 | `run` | `Cove · 需求澄清` | 同一次澄清的出题与最终 Prompt 合成复用一条会话；完成/取消归档 |
| 会话标题 / 任务起名 | `run` | `Cove · 起名` | 每次独立；结束归档 |
| 整理建议 / 关系 / OKR | `run` | `Cove · 整理建议` | 每轮证据包独立；用户追加要求只进本轮；结束归档 |
| 任务文档生成/更新 | `run` | `Cove · 文档生成` | 首期每次独立；后续需要连续改同一文档再按 taskId 升 `feature` |
| 逾期归因 | `run` | `Cove · 逾期归因` | 后台批处理；结束归档 |

原则：默认 `run`；只有明确需要跨次上下文才用 `feature`。

## 3. 网关 `askDsh`

### 3.1 契约

```js
askDsh({
  jobId,                                   // 调用方生成，兼作 prompt requestId；前端用它关联显示
  capability: "task.prompt.optimize",
  input: { title, prompt, clarifications },
  output: { type: "text" } | { type: "json", validate(data) },
  session: { policy: "run" } | { policy: "feature", key: "insight" },
  timeoutMs, signal
})
// 成功: { ok: true, jobId, data|text, sessionId, durationMs }
// 失败: { ok: false, jobId, code, error, sessionId? }
```

错误码收敛为 5 个：`NO_MODEL`、`SESSION_FAILED`（创建/挂载/投递失败）、`TIMEOUT`、`INVALID_OUTPUT`、`CANCELLED`。

### 3.2 内部只有四件事

1. **会话管理**：按 `feature` / `run` 创建、命名、挂载 cove 工作区、归档；`feature` 按日/范围复用。
2. **请求执行**：同会话内串行等待空闲；投递 prompt；按本次助手轮次/消息 ID 取结果；支持取消与超时。
3. **结果适配**：text 直接返回；json 提取并调用功能提供的 `validate`，不合法返回 `INVALID_OUTPUT`。
4. **结果回执**：返回 `sessionId` / 耗时 / 错误码，供前端显示“查看会话”。

模型选择只在网关内读 `agentDefaultModel.currentSelection()`；功能层不读模型服务。

## 4. 统一 AI 生成显示方案

### 4.1 前端状态

共享一份内存 `aiJobs` store，每个任务：

```ts
{ id, capability, label, status: "queued" | "running" | "done" | "error" | "cancelled",
  startedAt, durationMs?, sessionId?, error? }
```

- 不做后端 job 服务/轮询 API；调用方生成 `jobId`，发请求前写入 `running`，返回后更新 `done/error`。
- 同一会话排队只在网关内部处理；前端只需展示 `queued`。
- 最近生成记录只保留当前页面内存（刷新清空）；不先做持久化。

### 4.2 展示规则

1. **入口**：保留各功能原场景按钮（AI 优化、需求澄清、更新洞察、生成建议等），统一图标/文案/禁用规则。
2. **运行中**：按钮原地显示“AI 生成中…”；排队显示“排队中”；长任务可取消。
3. **结果**：回填原位置；统一来源行 `由 DSH AI 生成 · 查看会话`，点击打开对应 DSH 会话。
4. **失败**：显示可读错误 + 重试 + 查看会话；保留用户输入，不静默降级。
5. **全局状态胶囊**：顶栏/rail 一个胶囊显示运行中数量/失败提示，点开列出当前/最近任务（功能、状态、耗时、会话链接）；不新增独立页面。
6. **人工确认边界**：AI 只生成内容/建议，不自动落库或写远端。

### 4.3 共享前端件

一个 `aiGeneration` 前端模块内提供：job store + `AiStatus`（按钮/行内状态）+ `AiResultMeta`（来源/会话链接/耗时）+ `AiError`（错误与重试）。不拆多个包/服务。

## 5. 迁移路线（三步）

### 第一步：统一显示 + 网关最小闭环

- 实现 `askDsh` 核心（会话策略、投递/取结果、取消/超时、text/json 校验）。
- 实现前端 `aiGeneration` 模块 + 统一显示 Demo。
- 先迁 AI 优化、需求澄清；删除它们的 `llm.stream` 调用。
- 验收：两条功能走 DSH 会话；失败无后台回退；会话按 `run` 归档；显示与错误统一。

### 第二步：全量迁移

- 整理建议/关系/OKR → `run`；洞察/早会 → `feature`；起名、任务文档、逾期归因 → `run`。
- 删除 `askModelLong` / `askModelForTitle` / `askModelForInsight` / `askInsightViaSession` / `organizeViaSession` 重复实现。
- 加守卫测试：网关外不得出现 `llm.stream` / 直接 `sessionController.prompt` 的 AI 调用。

### 第三步：治理

- 会话轮换/归档清理；指标（成功率、耗时、超时率、调用量）；权限边界复核；更新 CONTRACT/README。

## 6. 已砍掉的冗余项

- 后端 job registry / `/api/ai/jobs` / 独立任务中心：改为前端内存 store。
- 自动 JSON 修复重试：改为校验失败直接报错 + 用户重试。
- `QUEUE_TIMEOUT` / `RUN_TIMEOUT` 等多错误码：合并为 5 个。
- 独立 `requestId` + `turnId` + `jobId`：统一为一个 `jobId`。
- 全局并发调度器/限流器：只保留同会话串行。
- 按能力权限矩阵：统一无工具/只读，材料直接进 Prompt。
- 五阶段路线：合并为三步；阶段 0 设计已完成。