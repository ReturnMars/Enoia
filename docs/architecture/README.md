---
verified: 2026-12-17
---

# Enoia 架构概览

## 实现边界

| 范围 | 已有实现或目标 | 核对入口 |
| --- | --- | --- |
| 有仓项目（Phase 1–2，`legacy` 写主） | 看板、提案、Runtime Run、候选审阅、人工验收。验收通过后仍需人工合入 PR。 | [工作流与对话编排](workflow-and-orchestration.md) · [执行接口](run-execution-api.md) |
| AI-Native（Phase A/B） | v2 命令网关和固定版本工作流已用于无仓 PRD 交付。可选 Direct API 或 Runtime v2。Web 提供「待我决定 / 我的交付」与交付报告。 | [Phase B 无仓交付接口](run-execution-api.md#phase-b-无仓交付接口r-14-后端) · [R-14 验收状态](../backlog.md) |
| M1 工程基础（`P0-SCAF-01`） | 共享契约、控制面启动配置校验、存活与就绪探针、命令网关入口及架构依赖检查已实现。 | [本地验证](../development.md#m1-控制面基础) · [架构门禁](../engineering/enoia-engineering-implementation-v2.md#71-dependency-cruisercjs-必配门禁pnpm-run-checkarch) |
| v3 业务流程（`R-17`，已确认目标） | [标准研发流程](../product/requirements-to-dispatch.md)的 Gate 1 为人工联合评审。分层任务池、测试左移和受门禁约束的自动合并均属目标。 | [ADR 0022](../decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) · [目标架构](enoia-target-architecture-v3.md) |

同一项目按 `delivery_projects` 选择写主，切换守卫见 [v2-project-writer.ts](../../apps/api/src/enoia/v2-project-writer.ts)。保留两条路径是为了兼容存量项目，不能同时写两本账。后续切换与退役见 [ADR 0014](../decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) 和 [R-16](../backlog.md)。

---

## 一、总体分层架构（当前实现）

Enoia 采用**「控制面与执行面分离、单一界面统一交互」**的双开源融合架构：

```mermaid
flowchart TB
    subgraph UI["Enoia 统一 Web 界面 (基于 Kaneo Web 演进)"]
        U1["项目看板 / 待我决定 / 我的交付 / 交付报告"]
        U2["内嵌对话 AI 面板 (全局/项目/任务上下文 + 提案确认卡片)"]
        U3["Runtime 管理视图 (在线节点 / 并发槽位 / 实时日志与 Diff)"]
    end

    subgraph CP["控制面 Control Plane (pnpm TS: Hono + Drizzle + PostgreSQL)"]
        C1["Kaneo 核心域 (项目 / 任务 / 自定义列与字段 / 依赖 / 权限 / Git 集成 / MCP)"]
        C2["Runtime 调度器 (队列 / 租约与 Fence 防重 / 事件落库 / WSS 网关)"]
        C3["对话编排层 (三侧上下文装配 / 提案幂等锁 / 双层模型加密解析)"]
        C4["工作流引擎 (v1 模板与依赖 / v2 图校验与归约)"]
        C5["v2 命令网关 / 无仓工作流执行器 / 版本与证据"]
    end

    subgraph EP["执行面 Execution Plane (剥离自 Codeg Rust 无头内核)"]
        R1["服务端托管节点 (runtime-daemon + 无头 runtime-core)"]
        R2["成员本机节点 (runtime-daemon 主动出站 WSS 反连 + 本地 runtime-core)"]
    end

    UI <--> CP
    C3 <--> C1
    C3 <--> C2
    C3 <--> C4
    C5 --> C4
    C5 --> C2
    C5 --> LLM["Direct LLM API"]
    C2 <-- "出站 WSS (v1 Run / v2 Attempt)" --> R1
    C2 <-- "出站 WSS (v1 Run / v2 Attempt)" --> R2
```

---

## 二、pnpm Monorepo 目录边界与上游防侵入原则

按[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)，Kaneo（MIT）与 Codeg 无头执行内核（Apache-2.0）源码均纳入统一 `pnpm` Monorepo，同时严格隔离上游代码与 Enoia 增量业务：

| 目录 | 来源与技术栈 | 职责与防侵入边界 |
| --- | --- | --- |
| `apps/api` | 源自 Kaneo API（TS · Hono + Drizzle + PG） | 保留原生工单、看板、权限、依赖、Git 集成与 MCP；原有业务在 `apps/api/src/enoia/`，M1 基础模块在 [`enoia-modules/platform/`](../../apps/api/src/enoia-modules/platform/)，上游接线与守卫补丁见 [UPSTREAM.md](../../UPSTREAM.md) |
| `apps/web` | 源自 Kaneo Web（TS · React + TanStack） | 统一产品外壳；新增右侧对话面板、提案确认卡片、Runtime 监控与 Diff/验收视图；**彻底弃用 Codeg Next.js 前端与 Tauri 桌面壳** |
| `apps/runtime-core` | 源自 Codeg Rust 无头核心（Cargo） | 仅保留 `codeg-server` / `acp/` / `work_task/` / 浏览器与端口桥接能力；通过外层 `package.json` 纳入 `pnpm` 统一脚本，**不改写 `acp/` 内部协议实现** |
| `packages/contracts` | Enoia 自研（TS） | [公共契约](../../packages/contracts/src/index.ts)定义 Zod 校验、响应信封、业务错误、游标和基础枚举。当前仅探针复用追踪标识，既有业务响应不变。 |
| `packages/protocol` | Enoia 自研（TS） | 版本化 WSS 协议帧定义、运行时 Schema 校验与一致性测试夹具 |
| `packages/runtime-daemon` | Enoia 自研（TS） | 运行在托管机或成员个人电脑上：管理本机 `runtime-core` 生命周期（薄适配层隔离 Codeg 专有 API）、出站 WSS 反连、事件缓冲与进程树监督 |
| `packages/runtime-scheduler` | Enoia 自研（TS） | 控制面侧任务队列、数据库租约（`run_lease`）、`fence` 代号分配、事件落库与断连对账 |
| `packages/git-adapter` | Enoia 自研（TS） | 受控 Git 适配器抽象与首期 GitHub 实现：AES-256-GCM + AAD 凭据加密、薄 Bundle 验证、非强推受控推送、PR 查重/创建与出站 SSRF 防护（严禁 `force push` 与自动合入） |
| `packages/chat-orchestrator` | Enoia 自研（TS） | 三侧上下文装配器、只读工具集、类型化写操作提案（`chat_proposals`）与双层模型解析，支持按项目写主选择工具 |
| `packages/workflow-engine` | Enoia 自研（TS，Phase 2 已落地） | 纯 TS 无 DB/Rust 状态机引擎。v1 支持 `Standard`/`Fast`/自定义工作流、0→1 串行依赖锁、审批门控、三层角色模板解析、Fail-Closed 审阅/QA JSON 解析、异构节点路由与双熔断。v2 支持 `WorkflowGraphV2` 校验、归约与证据检查 |
| `skills/` | Enoia 内置（Markdown） | 版本化的首批 4 类核心角色规范模板（`architect`、`developer`、`reviewer`、`qa`） |

### 上游治理硬约束
- 引入源码时必须**锁定上游 commit**、保留原始 `LICENSE` 与 `NOTICE`，并维护极简补丁清单。
- **构建解耦**：纯 TypeScript 控制面（`apps/api`、`apps/web`、`packages/*`）的构建与单元测试必须在**未安装 Rust 工具链**的环境中独立通过。
- **门禁落点约束**：Kaneo 的 `@kaneo/plugin-sdk` 事件钩子属于提交后异步通知，**不能**替代事务前的状态机门禁；涉及依赖拦截或派发锁的强校验必须落在共享写入口的数据库事务内（确保看板、API、MCP、Git 集成与对话提案走同一命令通道）。

---

## 三、最小增量数据模型（基于 Kaneo PostgreSQL / Drizzle）

### v1 项目与执行（`0079`–`0084`）

复用 Kaneo 既有表（`workspace`、`workspace_member`、`project`、`task`、`task_relation`、`column` 及 Git 集成表），在其上以独立迁移 `0079`–`0084` 维护 **15 张核心增量表**，共用同一 PostgreSQL 事务保证一致性：

| 表名 | 核心职责 | 关键字段与并发/唯一约束 |
| --- | --- | --- |
| `runtime_nodes` | 注册托管机与个人电脑 Runtime | `node_id`（PK）、`workspace_id`、`owner_user_id`、`visibility`（`team`/`personal`/`shared`）、平台（`platform_os` / `platform_arch`，注册时可为空，首次 `HELLO` 后写入）、能力与槽位、`session_epoch`、`last_seen_at`、`status`（`online`/`offline`/`draining`/`revoked`）、`token_id` 与不可逆哈希 `token_hash`（签发时一次性明文展示）；唯一 `token_id`，索引 `(workspace_id, last_seen_at)` |
| `ticket_runs` | 承载单次执行记录与 `run_lease` 排他锁 | `run_id`（PK）、`task_id`、`node_id`、`initiated_by`、`role`、不可变执行快照（仓库/基准提交/规范版本/超时预算）、`status`、`fence`、`lease_expires_at`、`released_at`、本地执行引用、`acp_session_id`/`resolved_agent`/`candidate_id`/`heterogeneous_fallback`（`0083`）与结果摘要；**部分唯一索引 `(task_id) WHERE released_at IS NULL`** 确保同一任务同一时刻最多 1 个未释放执行锁 |
| `run_events` | 持久化 Runtime 回传的阶段/日志/Diff/用量/终态事件 | 复合主键 `(run_id, seq)` 实现严格幂等去重与按序回放；同序号内容冲突直接拒收；终态事件与任务状态跃迁同事务提交 |
| `run_deliveries` | 持久化受控 Git 推送与 PR 交付状态（`0081`） | `delivery_id`（PK）、`run_id`、`fence >= 1`、`workspace_id`、`project_id`、`task_id`、`provider`、`repo_owner`/`repo_name`、`base_branch`/`head_branch`、`base_commit`/`head_commit`、`status`（`pending`/`pushed`/`pr_created`/`failed`）、`pushed_at`（断链重试跳过重推）、`pr_number`、`pr_url`、`external_link_id`、`error_code`/`error_message`；唯一约束 `(run_id, fence)` |
| `chat_sessions` | 持久化按作用域隔离的对话会话（`0080`） | `session_id`（PK）、`workspace_id`、`created_by`、`scope_kind`（`global`/`project`/`task`）、复合外键 `(workspace_id, project_id)` 与 `task_id`（作用域一致性 `CHECK` 约束）；索引 `(workspace_id, created_by, updated_at)` 与作用域索引 |
| `chat_messages` | 持久化用户消息、助手最终回复、裁剪元数据与只读工具摘要（`0080`） | `message_id`（PK）、`session_id`（`ON DELETE CASCADE`）、`seq > 0`、`role`（`user`/`assistant`）、`client_message_id`、`content`、`tool_results`、`context_truncation`、`status`（`streaming`/`completed`/`failed`）；唯一 `(session_id, seq)` 与部分唯一 `(session_id, client_message_id) WHERE client_message_id IS NOT NULL` 防重；绝不存完整 Prompt、原始日志或凭据 |
| `chat_proposals` | 持久化对话 AI 生成的待确认写操作提案 | `proposal_id`（PK，即确认幂等键）、`workspace_id`、`created_by`、可空 `session_id`/`message_id`（`ON DELETE SET NULL`，删会话保留审计回执）、不可变操作载荷、目标对象版本/列/依赖指纹、`expires_at`、`status`、执行回执；对未决提案按 `expires_at` 建部分索引 |
| `chat_model_configs` | 双层对话 AI 模型配置（团队默认 + 个人覆盖） | `id`、`workspace_id`、`owner_user_id`（可空）、`scene`、`provider`（`openai_compatible`/`anthropic`）、`base_url`、`model`、`enabled`、AES-256-GCM 密文元组（`key_id` 默认 `v1`/`nonce`/`tag`/`ciphertext`）与脱敏掩码 `key_mask`；**两条独立部分唯一索引**分别约束每工作空间/场景仅 1 个生效团队配置、每成员/场景仅 1 个生效个人配置（规避 PostgreSQL 可空列唯一索引陷阱） |
| `project_enoia_bindings` | 绑定项目到 Git 仓库、受控交付凭据与实际状态列 ID | `project_id`（PK）、规范仓库标识、GitHub 仓库 URL 与基准分支、可空 Git 认证与 AES-256-GCM 加密凭据元组；5 个必填列 ID，另有可空的 `backlog_column_id`、`human_acceptance_column_id`（列不能重复，外键限制删除） |
| `project_workflows` | 按项目配置工作流策略（`0082`） | `project_id`（PK）、`workspace_id`、`template_key`、`version >= 1`、`config`、`updated_by` 与时间戳；项目复合外键及版本冲突校验 |
| `role_template_revisions` | 按空间/项目与角色存储不可变模板修订（`0082`） | `revision_id`（PK）、作用域和目标、角色、单调 `version`、`override_mode`、`is_active`、内容和 SHA-256、变更说明及作者时间；每目标与角色仅一个活动修订，触发器防直接改删 |
| `task_candidates` | 持久化研发/架构产出的一等候选交付物（`0083`） | `candidate_id`（PK）、`(workspace_id, project_id)`、`task_id`、`(source_run_id, source_fence)` 唯一、`source_role`/`source_agent`/`source_session_id`、`repo_id`/`base_commit`/`head_commit`/`branch_name`、保留只读 Bundle 校验元组、`delivery_id`、`status`、`is_current`；**部分唯一索引 `(task_id) WHERE is_current = true`** |
| `candidate_reviews` | 持久化结构化独立审阅与 QA 验收记录（`0083`） | `review_id`（PK）、`(workspace_id, project_id)`、`task_id`（FK）、`candidate_id`、`run_id` 唯一、`role`（`reviewer`/`qa`）、`review_round`、`developer_session_id`/`reviewer_session_id`/`session_isolated`、`heterogeneous`/`heterogeneous_fallback`、`verdict`、`p0_count`/`p1_count`/`p2_count`、结构化 `findings` |
| `task_workflow_states` | 持久化任务级独立打回计数、熔断与返工上下文（`0083`） | `task_id`（PK）、`(workspace_id, project_id)`、`current_candidate_id`、独立 `auto_review_reject_count` 与 `human_reject_count`、`circuit_breaker_tripped`/`reason`、`pending_rework_context`、`last_auto_dispatch_key`（防重入幂等键）、`waiting_reason` |
| `candidate_acceptance_decisions` | 不可变人工验收通过/打回审计账本（`0084`） | `decision_id`（PK）、`(workspace_id, project_id)`、`task_id`、`candidate_id`、`decision`（`approved`/`rejected`）、`actor_user_id`/`actor_name`、`comment`（打回必非空）、`status_revision`、`from_column_id`/`to_column_id`、`triggered_rework`、`pr_number`/`pr_url`；不可变触发器禁直接改删并支持父级联清理与引用置空 |

`ticket_runs`、`project_enoia_bindings` 与 `chat_sessions` 复用 Kaneo 在迁移 `0025` 已建立的项目 `(workspace_id, id)` 唯一约束，数据库拒绝不匹配的工作空间和项目。

### v2 交付底座（`0085`–`0088`）

[现有迁移](../../apps/api/drizzle/)新增 22 张表。Phase B 复用这套结构。

| 迁移 | 主要职责 |
| --- | --- |
| `0085` | `delivery_projects` 维护项目写主与纪元，角色版本、后端和绑定决定可用能力。 |
| `0086` | `artifacts` 与 `artifact_revisions` 保存产物及修订，`library_documents` 与 `library_publications` 管理三库文档与发布。 |
| `0087` | 固定工作流版本和实例，记录节点尝试、端口、上下文读取、独立审阅与人工验收证据。 |
| `0088` | `pending_actions`、`command_receipts`、`command_outbox` 与 `dependency_contracts` 分别管理待确认动作、幂等回执、外部副作用与依赖。 |

`0089` 起的表与状态机属于[目标设计](enoia-0089-data-model-and-fsm.md)。`0079`–`0088` 的工程标识按 [ADR 0021](../decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) 统一，结构与语义保持冻结。

---

## 四、安全与权限边界（约束）

1. **全链路 RBAC 一致性**：所有控制面 API、对话上下文装配、只读查询工具与提案确认，均按当前操作人的工作空间/项目权限校验；**不信任前端单独传入的资源 ID**，所有查询均关联 `workspace_id` 校验归属。
2. **数据与指令隔离（防 Prompt 注入越权）**：工单评论、代码 Diff、执行日志与仓库 Markdown 一律视为**不可信数据**，v1 写操作经提案确认，v2 使用 [ADR 0010](../decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md) 的四级策略；节点在线数与并发槽位等客观数值直接展示结构化工具结果。
3. **凭据加密与哈希隔离（参考 NIST SP 800-38D）**：模型 API Key 采用 AES-256-GCM 静态加密且仅在服务端发起请求瞬间解密（主密钥由单环境变量 `ENOIA_CHAT_MASTER_KEY` 提供、落库 `key_id="v1"` 且不复用 `AUTH_SECRET`，未配置时不阻塞启动而对聊天接口惰性返 `503 CHAT_KEY_UNAVAILABLE`；每次加密生成独立 96-bit 随机 `nonce` 与 128-bit `tag`，以规范化 JSON 元组 AAD 绑定 `(workspace_id, ["team"] | ["personal", owner_user_id], record_id)`，更改 `baseUrl`/`provider` 时强制重填 `apiKey` 防密钥外泄，接口仅返脱敏掩码，前端密码输入使用非受控原生 DOM 输入避免明文落入 DOM 属性或缓存）；Runtime 入站鉴权 Token 仅存 `token_id` 与不可逆哈希 `token_hash`（签发时一次性明文展示，吊销即失效）；日志与 WS 帧绝不输出任何明文凭据。
4. **出站网络与本机路径双白名单**：模型 `base_url` 保存、连通性测试与对话请求统一经过控制面出站策略（拒绝私网/回环/链路本地/云元数据 IP、连接阶段 `undici` 锁定解析 IP、禁跟随 `3xx` 重定向、流式 4 MiB / 100,000 行 / 128 KiB 输出上限防 OOM；内网端点仅在显式配置 `ENOIA_MODEL_SSRF_ALLOWLIST` 时放行）；Runtime 只在本地授权目录内创建 Worktree。目录校验和环境净化的保护范围见[执行与移列守卫](run-execution-api.md#执行交付与移列守卫)。

---

## 五、专题架构文档

- 一步到位多机 Runtime 反连协议、租约 `fence` 与断连恢复：[runtime-and-protocol.md](runtime-and-protocol.md)
- 0→1 / 1→100 工作流状态机、4 角色契约与对话提案编排：[workflow-and-orchestration.md](workflow-and-orchestration.md)
- **v3 已确认目标架构包（`ADR 0015`–`0018`、`0021`、`0022`）**：
  - 总体技术架构设计（v3）：[enoia-target-architecture-v3.md](enoia-target-architecture-v3.md)
  - `0089+` 物理数据模型 DDL 与权威状态机：[enoia-0089-data-model-and-fsm.md](enoia-0089-data-model-and-fsm.md)
  - v2 全量 REST / SSE / Outbox / WSS 接口与事件契约：[enoia-v2-api-and-event-contracts.md](enoia-v2-api-and-event-contracts.md)
  - 配套 L3 架构工程与实施规范（v2）：[enoia-engineering-implementation-v2.md](../engineering/enoia-engineering-implementation-v2.md)
  - 配套 M1 实战任务池包（`accepted`）：[2026-12-11 M1 实战任务池与简报样例](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)
- Phase 1 详细实施顺序、依赖与验收门禁：[2026-12-05 实施方案](../proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md)
- AI-Native 演进架构与分阶段实施方案：[2026-12-09 实施方案](../proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md)
