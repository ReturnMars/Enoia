---
verified: 2026-12-11
---

# Orbyt v2 全量 REST / SSE / Outbox / WSS 接口与事件契约设计（`S2-02` 一号实战样板）

> **文档性质与口径声明（2026-12-11 总审定稿 · [ADR 0017](../decisions/0017-取消独立人工Gate2收口为确定性门禁加代码审查自动合并与测试左移.md) · [ADR 0018](../decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md)）**
> - 本文为 **Orbyt 已确认目标 v2 全量 REST / SSE / Outbox / WSS 接口与事件契约规范**，严格遵循 [S2-02 应用边界与 API 契约规范（AA）](../engineering/standards/S2-02-aa-api-contract-spec.md) 编写，与 [Orbyt 目标总体技术架构设计方案（v3）](orbyt-target-architecture-v3.md)、[Orbyt 架构工程与实施规范（v2）](../engineering/orbyt-engineering-implementation-v2.md) 及 [Orbyt `0089+` 物理数据模型与状态机](orbyt-0089-data-model-and-fsm.md) 1:1 闭合。
> - **【已确认事实与新老划断】** 既有 Phase A/B 兼容端点挂载于 `/api/orbyt/v2/workspaces/:workspaceId/...` 并经过统一四级策略网关（见 [run-execution-api.md](run-execution-api.md)），端侧通信复用 `@orbyt/protocol` 主动出站 WSS（见 [runtime-and-protocol.md](runtime-and-protocol.md)）。按 [ADR 0020](../decisions/0020-将仓库更名为Enia且M1起新工程底座全面启用Enia标识.md)，**M1 起新建的 v3 控制面接口统一启用 `/api/enia/v2/workspaces/{workspaceId}/...` 前缀**，所有新增契约沉淀为 **`packages/contracts/`（`@enia/contracts`）** 的唯一 Zod 真相源（旧 `/api/orbyt/v2` 在冻结兼容区保持可用，零破坏既有回归）。

---

## 1. 契约锁定头、统一信封与专用错误码

### 1.1 Orbyt 契约锁定头

```yaml
api_contract_lock:
  version_prefix: "/api/enia/v2/workspaces/{workspaceId}" # M1 新端点前缀（旧兼容区沿用 /api/orbyt/v2）
  action_style: "colon_verb"            # 全面采用 Google AIP 复数资源 + :verb
  pagination_default: "cursor"          # 全列表统一游标分页 (pageSize 默认 20，硬上限 100)
  idempotency_header: "Idempotency-Key" # 落 0088 command_receipts
  trace_header: "X-Trace-Id"            # UUIDv7，全链路 7 跳透传
  contract_source_of_truth: "packages/contracts (@enia/contracts)"
```

### 1.2 统一响应信封与 Orbyt 核心业务错误码

- **成功信封**：`{ ok: true, data, meta: { traceId, nextPageToken? } }`（LRO 异步任务返 `202 Accepted`，`data` 为 `{ operationId, status: "accepted", resourceId? }`）。
- **失败信封**：`{ ok: false, error: { code, message, retryable, traceId, details? } }`。

| HTTP | 错误码（`error.code`） | 触发条件（对应 `0089+` 硬约束与 `FSM-01`–`FSM-03`） | `retryable` |
| --- | --- | --- | --- |
| `400` | `VALIDATION_ERROR` | `@enia/contracts` Zod 校验不通过 | `false` |
| `401` | `UNAUTHENTICATED` | 未登录或会话/节点 Token 无效 | `false` |
| `403` | `FORBIDDEN` | 非本项目成员、越工作区访问或无对应角色权限 | `false` |
| `403` | `HUMAN_ONLY_REQUIRED` | 非真人交互浏览器会话（如 Agent / API Key / 委托票据）调用 Gate 1、高风险 L5、Staging/Prod 发布或回滚 | `false` |
| `404` | `NOT_FOUND` | 资源不存在或跨工作区隔离隐藏 | `false` |
| `409` | `STALE_FENCE` | 端侧上报的 `fence < task_delivery_profiles.current_fence` | `false` |
| `409` | `VERSION_CONFLICT` | 乐观锁 `version` 不匹配（并发修改） | `true` |
| `409` | `INVALID_STATE_TRANSITION` | 不在 `FSM-01`–`FSM-03` 合法跃迁表内的状态跳转 | `false` |
| `409` | `P0_DEPENDENCY_BLOCKED` | 尝试派发存在未 `done` `p0_arch_lock` 依赖的 `P1_BIZ` 任务 | `false` |
| `409` | `SUBITEMS_INCOMPLETE` | 代码审查 Agent 或人工尝试合并存在未完成 `task_subitems` 的任务 | `false` |
| `409` | `RELEASE_GATE_NOT_MET` | Staging 质量验证未达 100% / P0P1 缺陷未清零，或 Prod 缺少 `uat_confirmation_ref` | `false` |
| `409` | `IDEMPOTENCY_CONFLICT` | 同一 `Idempotency-Key` 携带不同请求载荷哈希 | `false` |
| `429` | `QUOTA_EXCEEDED` | 个人/团队模型配额耗尽或限流（绝不静默切团队额度） | `true` |

---

## 2. M1 核心域 REST 接口契约（以下路径均省略前缀 `/api/enia/v2/workspaces/{workspaceId}`）

### 2.1 目录矩阵与工程工作区（归属：`catalog`）

| 语义 ID | 方法与路径 | 用途 | 幂等 / LRO / 分页 | 权限 ID |
| --- | --- | --- | --- | --- |
| `API-CAT-01` | `GET /projects/{projectId}/workspaces` | 查询项目所有代码仓/工程分包配置（`project_workspaces`） | 游标分页 | `PERM-01` |
| `API-CAT-02` | `POST /projects/{projectId}/workspaces` | 新增/注册仓库与 `verify_commands`（含 `stack_profile`） | `Idempotency-Key` | `PERM-02` |
| `API-CAT-03` | `PATCH /projects/{projectId}/workspaces/{wsId}` | 更新路径白名单、冻结旧目录与校验命令（带乐观锁 `version`） | `version` 必传 | `PERM-02` |
| `API-CAT-04` | `GET /projects/{projectId}/catalog-nodes` | 拉取 L1–L5 能力矩阵树（含 `requires_human_check` 与 `slot_mapping`） | 树/游标分页 | `PERM-01` |
| `API-CAT-05` | `POST /projects/{projectId}/catalog-nodes:import-csv` | 批量导入 L1–L5 能力矩阵 CSV 与工程格子映射 | **`202` LRO** + `Idempotency-Key` | `PERM-02` |
| `API-CAT-06` | `PATCH /projects/{projectId}/catalog-nodes/{nodeId}` | 调整节点属性、`requires_human_check` 或 `slot_mapping` | `version` 必传 | `PERM-02` |

### 2.2 知识库、MinIO 分块与 16 份规范（归属：`knowledge`）

| 语义 ID | 方法与路径 | 用途 | 幂等 / LRO / 分页 | 权限 ID |
| --- | --- | --- | --- | --- |
| `API-KB-01` | `GET /projects/{projectId}/documents` | 检索项目知识库文档与 16 份 `SpecSkill`（支持按 `spec_code`/`mount_scope` 筛选） | 游标分页 | `PERM-01` |
| `API-KB-02` | `POST /projects/{projectId}/documents:upload` | 流式上传 `.md`/`.docx`/`.pdf` 写入不可变 `artifact_revisions` + MinIO 原文，异步触发拆章 | **`202` LRO** + `Idempotency-Key` | `PERM-02` |
| `API-KB-03` | `POST /projects/{projectId}/documents/{docId}:publish-version` | 发布文档新正式版本（写 `doc.version_published` Outbox，精准标脏旧块依赖任务） | `Idempotency-Key` + `ASK` 确认 | `PERM-03` |
| `API-KB-04` | `POST /projects/{projectId}/documents/{docId}:rechunk` | 对指定不可变修订手动重跑 H2 拆章分块 | **`202` LRO** + `Idempotency-Key` | `PERM-02` |
| `API-KB-05` | `GET /projects/{projectId}/documents/{docId}/chunks` | 分页浏览 `doc_chunks` 目录索引（含 `chunk_key`/`is_stale`/`catalog_node_id`） | 游标分页 | `PERM-01` |
| `API-KB-06` | `GET /projects/{projectId}/doc-chunks/{chunkId}/content` | 按需读取单个 MinIO 章节块原文（防前端/Agent 拉全量 50 万字原文） | 支持 ETag / SHA-256 | `PERM-01` |

### 2.3 批次、Gate 1 签批、分层任务池、子项与预警（归属：`task-flow` / `review` / `read-models`）

| 语义 ID | 方法与路径 | 用途 | 幂等 / LRO / 分页 | 权限 ID |
| --- | --- | --- | --- | --- |
| `API-TF-01` | `POST /projects/{projectId}/batches` | 创建交付批次（声明 `T1/T2/T3` 级别与绑定 `workflow_revision_id`） | `Idempotency-Key` | `PERM-02` |
| `API-TF-02` | `POST /projects/{projectId}/batches/{batchId}:approve-gate1` | **Gate 1 人工评审放行**：冻结 PRD/IA/AA/TA 基线，同事务写 `gate1.approved` 双驱动拆 P0/P1 + 测试左移 `S4-01` | **`202` LRO** + `Idempotency-Key` | **`PERM-99 (HUMAN_ONLY)`** |
| `API-TF-03` | `POST /projects/{projectId}/tasks:shortcut` | **快捷直入通道建单**：T1 技术任务/缺陷跳过 Stage 1–2 直接建 `SHORTCUT` 任务入 `queued` 池 | `Idempotency-Key` | `PERM-02` |
| `API-TF-04` | `GET /projects/{projectId}/tasks` | 经 `read-models/` 查询分层任务池（支持按 `task_tier`/`state`/`is_outdated`/`batch_id` 过滤） | 游标分页（`≤100`） | `PERM-01` |
| `API-TF-05` | `GET /tasks/{taskId}` | 查询任务完整详情（`task_delivery_profiles` + 冻结 `task_brief` + 依赖状态 + `task_subitems` + 开放预警） | 单实体读取 | `PERM-01` |
| `API-TF-06` | `POST /tasks/{taskId}:cancel` | 取消任务（若有活跃派发同步记 `DISPATCH_STOP` 并释放槽位） | `Idempotency-Key` + `version` | `PERM-02` |
| `API-TF-07` | `POST /tasks/{taskId}/subitems` & `PATCH /tasks/{taskId}/subitems/{subId}` | 维护子任务检查项完成状态（`S3-03` 自动合并硬校验） | `Idempotency-Key` | `PERM-02` |
| `API-TF-08` | `GET /my-inbox` | 经 `read-models/` 聚合「待我决定（Gate 1 / 高风险 L5 / 发布）+ 我的任务 + 未处置 `task_alerts`」 | 游标分页 | `PERM-01` |
| `API-TF-09` | `POST /task-alerts/{alertId}:resolve` | 处置 AI 异常预警（澄清歧义提问 / 确认人工修复），将关联 `paused` 或 `alert_human` 任务重新推入 `queued` | `Idempotency-Key` | `PERM-02` |

### 2.4 右侧「问 Agent」对话与 `ASK` 提案（归属：`chat`）

| 语义 ID | 方法与路径 | 用途 | 幂等 / LRO | 权限 ID |
| --- | --- | --- | --- | --- |
| `API-CH-01` | `POST /chat-sessions` & `POST /chat-sessions/{sessionId}/messages` | 创建对话并发送消息（关联上下文 Scope，流式回答见 §6 `SSE-03`） | `client_message_id` 幂等 | `PERM-01` |
| `API-CH-02` | `POST /pending-actions/{actionId}:confirm` / `:reject` | 确认或拒绝大管家生成的 `ASK` 提案卡片（如批量建任务、文档升版） | `Idempotency-Key` | `PERM-03` |

---

## 3. M2 调度监控、人工接管与代码审查（`S3-03`）REST 接口契约

| 语义 ID | 归属域 | 方法与路径 | 用途 | 幂等 / 守卫 | 权限 ID |
| --- | --- | --- | --- | --- | --- |
| `API-DP-01` | `dispatch` | `GET /agents` | 查询 `AgentRegistry`（在线状态、`role_capabilities[]`、槽位占用、30s 心跳时间、`draining_at`） | 游标分页 | `PERM-01` |
| `API-DP-02` | `dispatch` | `POST /agents/{nodeId}:drain` | 标记执行端进入优雅排空态（停接新派发，等在途完成） | `Idempotency-Key` | `PERM-02` |
| `API-DP-03` | `dispatch` | `POST /tasks/{taskId}:assign` | **人工指派**：将 `queued` 任务强制指定给某在线端或某真人 | `Idempotency-Key` + 检 P0 解锁 | `PERM-02` |
| `API-DP-04` | `dispatch` | `POST /tasks/{taskId}:takeover` | **人工接管（`human_takeover`）**：切管任务、对原活跃派发下发 `DISPATCH_STOP` 并记审计 | `Idempotency-Key` + `version` | `PERM-02` |
| `API-DP-05` | `dispatch` | `POST /tasks/{taskId}:retry` | 对 `need_check` / `alert_human` 任务确认隔离后重派（生成新 `fence`） | `Idempotency-Key` + `version` | `PERM-02` |
| `API-DP-06` | `dispatch` | `POST /dispatches/{dispatchId}/artifacts:upload` | **端侧受控大包上传**（带 `fence` 与 `X-Content-SHA256`）：Diff 包/日志/产物直落 MinIO，不挤占 WSS | `fence` 强校验（过期返 `409 STALE_FENCE`） | `PERM-NODE` |
| `API-RV-01` | `review` | `GET /tasks/{taskId}/reviews` | 查询 `review_evidence`（确定性校验摘要、`S3-03` 检查项、子项闭环证明与自动合并 Commit） | 游标分页 | `PERM-01` |
| `API-RV-02` | `review` | `POST /tasks/{taskId}:approve` | **高风险 L5 真人签批通过**（`waiting_human → done`，触发合并与 `task.merged`） | `Idempotency-Key` + `version` | **`PERM-99 (HUMAN_ONLY)`** |
| `API-RV-03` | `review` | `POST /tasks/{taskId}:reject` | **高风险 L5 真人打回**（`waiting_human → queued`，旧评审证据失效，必附非空理由） | `Idempotency-Key` + `version` | **`PERM-99 (HUMAN_ONLY)`** |

---

## 4. M3 测试左移、缺陷回流与三环境精准发布 REST 接口契约（归属：`quality-release`）

| 语义 ID | 方法与路径 | 用途 | 幂等 / LRO / 守卫 | 权限 ID |
| --- | --- | --- | --- | --- |
| `API-QR-01` | `GET /projects/{projectId}/test-cases` | 按 `catalog_node_id`/`exec_mode`/`status` 查询测试场景（含 Gate 1 左移 `S4-01` 初稿与 `retest_required`） | 游标分页 | `PERM-01` |
| `API-QR-02` | `POST /projects/{projectId}/test-cases:trigger-regression` | 触发指定模块范围的自动化接口/权限/幂等/性能回归（`S4-02`） | **`202` LRO** + `Idempotency-Key` | `PERM-02` |
| `API-QR-03` | `POST /test-cases/{caseId}/runs` | 写入自动化回归结果或登记人工页面走查结果（`manual_walkthrough` 仅真人提交） | `Idempotency-Key` | `PERM-02` |
| `API-QR-04` | `POST /test-runs/{runId}:spawn-bug` | **失败场景一键转缺陷**：同事务调用 `task-flow/index.ts` 创建高优 `SHORTCUT` 缺陷任务并回填 `linked_bug_task_id` | `Idempotency-Key` | `PERM-02` |
| `API-QR-05` | `POST /projects/{projectId}/releases:preflight` | 按勾选的 `scope_catalog_node_ids` + 目标 `environment` 精准预检准入条件（返回缺项明细，无写副作用） | 只读预检 | `PERM-01` |
| `API-QR-06` | `POST /projects/{projectId}/releases` | 登记/触发环境发布（`test` 允许自动；`staging` 强检质量 100%+P0P1 清零；`prod` 强检质量 + `uat_confirmation_ref`） | `Idempotency-Key` + `FSM-03` | `test`: `PERM-02`<br>`staging/prod`: **`PERM-99`** |
| `API-QR-07` | `POST /projects/{projectId}/releases/{releaseId}:rollback` | 触发/登记一键回滚至指定同环境历史稳定版本（追加写入 `release_records`） | `Idempotency-Key` | **`PERM-99 (HUMAN_ONLY)`** |

---

## 5. 事务 Outbox 瘦事件契约全表（`EVT-01`–`EVT-07` · 4 大解环驱动）

> **统一公共信封**（存入 `command_outbox.payload_json`）：`{ eventId, topic, occurredAt, traceId, workspaceId, projectId, aggregateId, versionOrFence, digestSha256, data }`。所有消费者按 `eventId` 幂等去重；失败按指数退避带随机抖动重试（`1s → 4s → 16s → 60s → 180s`），满 5 次自动转入 **`command_outbox_dlq`** 并告警。

| 语义 ID | `topic` 事件名 | 发布方 | 订阅消费方 | 瘦载荷 `data` 核心字段（禁塞大正文） |
| --- | --- | --- | --- | --- |
| **`EVT-01`** | `doc.version_uploaded` | `knowledge` | `knowledge` 异步拆章 Worker | `{ documentId, artifactRevisionId, objectKey, mimeType, sha256 }` |
| **`EVT-02`** | `doc.version_published` | `knowledge` | `task-flow`（解环 ④） | `{ documentId, prevRevisionId, newRevisionId, staleChunkIds[] }` → 精准标脏引用旧块的未完成任务 |
| **`EVT-03`** | **`gate1.approved`** | `review` | **双消费（解环 ③）**：① `task-flow`；② `quality-release` | `{ batchId, decisionId, tierLevel, frozenBaselineRefs, catalogNodeIds[] }` → ① 按 `G1-01` 拆 P0/P1；② 并行触发 `S4-01` 生用例初稿 |
| **`EVT-04`** | `task.queued` | `task-flow` | `dispatch`（解环 ①） | `{ taskId, taskTier, tierPriority, requiredCapability, dispatchMode, assignedNodeId? }` |
| **`EVT-05`** | `dispatch.completed` | `dispatch` | `review`（解环 ②） | `{ taskId, dispatchId, fence, deterministicCheckPassed, diffSha256, diffObjectKey }` → 仅 `passed=true` 启动只读 `S3-03` |
| **`EVT-06`** | `task.merged` | `review` | ① `task-flow`；② `quality-release` | `{ taskId, taskTier, catalogNodeId, mergedCommitSha, reviewEvidenceId }` → ① 解锁下游 P1；② 解锁 `Test` / 触发 `S4-02` / 缺陷对应场景置 `retest_required` |
| **`EVT-07`** | `alert.raised` | `task-flow` | `platform` SSE 广播器 & 通知槽位 | `{ alertId, taskId, alertType, severity, summary }` |

---

## 6. 浏览器 SSE 瘦事件推送契约（`SSE-01`–`SSE-03`）

- **连接护栏**：服务端每 **20 秒** 发送 `: keepalive\n\n` 注释心跳防止 `frps`/Nginx 断开空闲连接；支持标准 `Last-Event-ID` 断点补推（默认回溯最近 5 分钟同项目事件，超时则发 `sync.full_refresh` 指示前端全量刷新）。
- **瘦事件原则**：除大管家流式回答外，全部状态推送均为轻量索引通知，前端 `shared/sse-client.ts` 按下表触发对应 TanStack Query 精准失效重拉：

| 语义 ID | SSE 订阅端点 | 推送事件类型（`event:`） | 前端精准刷新目标（TanStack Query Key） |
| --- | --- | --- | --- |
| `SSE-01` | `GET .../projects/{projectId}/events` | `task.state_changed` / `doc.chunked` / `dispatch.progress` / `review.finished` / `release.updated` | `['tasks', projectId]` / `['task', taskId]` / `['chunks', docId]` / `['releases', projectId]` |
| `SSE-02` | `GET .../my-events` | `alert.raised` / `inbox.gate_pending` / `action.proposed` | `['my-inbox']` / `['alerts', 'open']` |
| `SSE-03` | `GET .../chat-sessions/{sessionId}/stream` | `token.delta` / `tool.status` / `pending_action.created` / `message.done` / `message.error` | 右侧「问 Agent」流式渲染与 `ASK` 提案卡片挂载 |

---

## 7. 端侧主动出站 WSS 控制帧协议扩展（`@orbyt/protocol` v2+）

> **兼容与安全铁律**：继续冻结 v1 协议帧兼容历史路径；所有 v3 执行均走独立版本化 v2+ 协商帧。保留既有两条安全底线：① **先落库提交租约与 `fence` 再下发 `DISPATCH_START`**；② **离线不等于停机**（失联后先转 `need_check` 并在复活重连第一时间下发 `DISPATCH_STOP` 强杀进程组，绝不裸释锁导致双跑）。

| 方向 | 帧类型 | 关键载荷字段 | 大小 / 频率 / 防冲突约束 |
| --- | --- | --- | --- |
| 节点 → 控制面 | `NODE_REGISTER` | `{ nodeId, protocolVersion, os, arch, maxConcurrency, roleCapabilities[], draining, telemetrySnapshot }` | 握手认证通过后发送；服务端校验并响应 `REGISTER_ACK`（若存在过期活跃派发立即附带 `pendingStops[]`） |
| 节点 → 控制面 | `HEARTBEAT` | `{ nodeId, activeDispatches: [{ dispatchId, fence }], activeSlots, draining, ts }` | 每 **30 秒** 一次；控制面连续 **2 分钟** 无心跳判 `need_check`（控制面重启后享 **2–3 分钟启动宽限期**）；端侧断连按指数退避带抖动（1s→30s）重连 |
| 控制面 → 节点 | `DISPATCH_START` | `{ dispatchId, taskId, fence, taskTier, roleCapability, traceId, taskBriefRef, allowedPaths[], verifyCommands[], permissionMode, timeoutSec }` | `permissionMode`: 审查岗位强制 `reads`（双端禁跑写命令）；端侧先持久化 `(dispatchId, fence)` 到本地状态再启进程组 |
| 控制面 → 节点 | **`DISPATCH_STOP`** | `{ dispatchId, fence, reason: "timeout" \| "takeover" \| "cancelled" }` | 节点立即向对应 PGID 发送 `SIGTERM`（5s 后升级 `SIGKILL`），彻底清理子进程后回传 `DISPATCH_STOP_ACK` |
| 节点 → 控制面 | **`DISPATCH_STOP_ACK`** | `{ dispatchId, fence, killedPgid, worktreePreserved: true, stoppedAt }` | 控制面收到回执后确认旧进程彻底死亡，安全解锁重派 |
| 节点 → 控制面 | `DISPATCH_EVENT` | `{ dispatchId, fence, seq, kind, data, traceId }` | 整帧上限 **256 KiB**；端侧先脱敏再按 UTF-8 截断；只报仓库相对路径 |
| 节点 → 控制面 | `DISPATCH_RESULT` | `{ dispatchId, fence, outcome, deterministicCheckPassed, deterministicSummary, diffSha256, diffObjectKey, headCommitSha, ambiguityQuestion? }` | **大 Diff/产物先经 `API-DP-06` HTTPS 上传 MinIO**，本帧仅带 `diffSha256` 与 `diffObjectKey`；`outcome='ambiguity'` 立即释放槽位并写 `task_alerts` |

---

## 8. Orbyt 权限分级矩阵（`PERM-xx`）与契约自检清单

| 权限 ID | 策略等级（对接四级策略网关） | 允许调用身份 | 强制行级守卫 |
| --- | --- | --- | --- |
| `PERM-01` | `ALLOW` | 已登录项目成员 | 必验 `(workspaceId, projectId)` 成员资格 |
| `PERM-02` | `ALLOW` / `AUTO_GATE` | 项目管理员 / 研发 / 质量负责人（按角色矩阵） | 必验项目写权限 + 审计日志 + `Idempotency-Key` |
| `PERM-03` | `ASK` | 经待确认卡片用户点击确认 | 校验 `pending_actions` 有效期、指纹与发起人一致 |
| **`PERM-99`** | **`HUMAN_ONLY`** | **仅限真人交互浏览器会话**（严禁 Agent / API Key / 委托票据） | 必校验交互会话标志 + 落 Append-Only `acceptance_decisions` + `actor_snapshot` |
| `PERM-NODE` | 节点专用签名 Token | 已注册在线 `runtime_nodes`（Token 仅存不可逆哈希） | 必校验 `nodeId` 归属当前活跃 `dispatchId` 且 `fence == current_fence` |

- [x] 全量 M1–M3 接口覆盖内部 CRUD、快捷建单、Gate 1、预警接管、自动 CR、测试左移与三环境发布，100% 映射 `0089`–`0091` 物理表与 `FSM-01`–`FSM-03`。
- [x] 四大 Outbox 解环事件（`EVT-02`/`03`/`04`/`05`）零循环依赖且全链路透传 `traceId`。
- [x] SSE 与 WSS 均坚持瘦控制帧，大文档与大 Diff 独立走受控 HTTPS 直落 MinIO，不挤占心跳与代理通道。
