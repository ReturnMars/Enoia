---
verified: 2026-12-05
---

# Orbyt 架构概览

> **现状与目标区分（重要）**：
> - **当前实况（已确认事实，2026-12-05 核验）**：已完成 Phase 1 Step 1 与 Step 2 核心落地——统一 `pnpm` Monorepo 已包含 `apps/api`、`apps/web`、`apps/runtime-core`、`skills/` 四角色静态契约、6 张 Drizzle 增量表（`0079_orbyt_step2_tables.sql`）、`@orbyt/protocol` v1 帧与载荷哈希、`@orbyt/runtime-scheduler` 调度引擎与 Token 不可逆哈希、`@orbyt/runtime-daemon` 出站 WSS 反连/持久化事件缓冲/`realpath` 白名单/进程组监督、`apps/api/src/orbyt/`（`/api/runtime/v1/ws` 网关、`/api/orbyt/*` REST/SSE 与共享阻塞依赖/活动锁守卫），以及 `apps/web`「Runtimes」管理视图，详情见 [UPSTREAM.md](../../UPSTREAM.md)；独立本地评估容器（`kaneo/` 与 `nocobase/`）仍保留供参考（详见 [development.md](../development.md)）。
> - **目标架构（已确认目标 + 建议实施设计）**：下方三侧上下文装配、对话提案确认、双层加密模型配置（Step 3）、真实仓库 Codeg ACP Worktree + GitHub PR 闭环（Step 4）及 Phase 2–3 工作流引擎与可观测性**尚未编码上线**。

---

## 一、总体分层架构（目标）

Orbyt 采用**「控制面与执行面分离、单一界面统一交互」**的双开源融合架构：

```mermaid
flowchart TB
    subgraph UI["Orbyt 统一 Web 界面 (基于 Kaneo Web 演进)"]
        U1["项目看板 / 依赖图 / 交付审阅 / 审批操作"]
        U2["内嵌对话 AI 面板 (全局/项目/任务上下文 + 提案确认卡片)"]
        U3["Runtime 管理视图 (在线节点 / 并发槽位 / 实时日志与 Diff)"]
    end

    subgraph CP["控制面 Control Plane (pnpm TS: Hono + Drizzle + PostgreSQL)"]
        C1["Kaneo 核心域 (项目 / 任务 / 自定义列与字段 / 依赖 / 权限 / Git 集成 / MCP)"]
        C2["Runtime 调度器 (队列 / 租约与 Fence 防重 / 事件落库 / WSS 网关)"]
        C3["对话编排层 (三侧上下文装配 / 提案幂等锁 / 双层模型加密解析)"]
        C4["工作流引擎 (Phase 2: 0→1 串行锁 / 审批门控 / 写审分离 / 打回熔断)"]
    end

    subgraph EP["执行面 Execution Plane (剥离自 Codeg Rust 无头内核)"]
        R1["服务端托管节点 (runtime-daemon + 无头 runtime-core)"]
        R2["成员本机节点 (runtime-daemon 主动出站 WSS 反连 + 本地 runtime-core)"]
    end

    UI <--> CP
    C3 <--> C1
    C3 <--> C2
    C3 <--> C4
    C2 <-- "出站 WSS 长连接 (/api/runtime/v1/ws)" --> R1
    C2 <-- "出站 WSS 长连接 (/api/runtime/v1/ws)" --> R2
```

---

## 二、pnpm Monorepo 目录边界与上游防侵入原则（目标）

按[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)，Kaneo（MIT）与 Codeg 无头执行内核（Apache-2.0）源码均纳入统一 `pnpm` Monorepo，同时严格隔离上游代码与 Orbyt 增量业务：

| 目录 | 来源与技术栈 | 职责与防侵入边界 |
| --- | --- | --- |
| `apps/api` | 源自 Kaneo API（TS · Hono + Drizzle + PG） | 保留原生工单、看板、权限、依赖、Git 集成与 MCP；仅增加 Orbyt 路由挂载、鉴权接线、增量迁移与共享写入口最小守卫补丁（不侵入改写原生 CRUD） |
| `apps/web` | 源自 Kaneo Web（TS · React + TanStack） | 统一产品外壳；新增右侧对话面板、提案确认卡片、Runtime 监控与 Diff/验收视图；**彻底弃用 Codeg Next.js 前端与 Tauri 桌面壳** |
| `apps/runtime-core` | 源自 Codeg Rust 无头核心（Cargo） | 仅保留 `codeg-server` / `acp/` / `work_task/` / 浏览器与端口桥接能力；通过外层 `package.json` 纳入 `pnpm` 统一脚本，**不改写 `acp/` 内部协议实现** |
| `packages/protocol` | Orbyt 自研（TS） | 版本化 WSS 协议帧定义、运行时 Schema 校验与一致性测试夹具 |
| `packages/runtime-daemon` | Orbyt 自研（TS） | 运行在托管机或成员个人电脑上：管理本机 `runtime-core` 生命周期（薄适配层隔离 Codeg 专有 API）、出站 WSS 反连、事件缓冲与进程树监督 |
| `packages/runtime-scheduler` | Orbyt 自研（TS） | 控制面侧任务队列、数据库租约（`run_lease`）、`fence` 代号分配、事件落库与断连对账 |
| `packages/chat-orchestrator` | Orbyt 自研（TS） | 三侧上下文装配器、只读工具集、类型化写操作提案（`chat_proposals`）与双层模型解析 |
| `packages/workflow-engine` | Orbyt 自研（TS，Phase 2） | 自定义工作流状态机、0→1 串行依赖锁、审批门控、写审分离与双熔断（Phase 1 先不提前实现通用引擎） |
| `skills/` | Orbyt 内置（Markdown） | 版本化的首批 4 类核心角色规范模板（`architect`、`developer`、`reviewer`、`qa`） |

### 上游治理硬约束
- 引入源码时必须**锁定上游 commit**、保留原始 `LICENSE` 与 `NOTICE`，并维护极简补丁清单。
- **构建解耦**：纯 TypeScript 控制面（`apps/api`、`apps/web`、`packages/*`）的构建与单元测试必须在**未安装 Rust 工具链**的环境中独立通过。
- **门禁落点约束**：Kaneo 的 `@kaneo/plugin-sdk` 事件钩子属于提交后异步通知，**不能**替代事务前的状态机门禁；涉及依赖拦截或派发锁的强校验必须落在共享写入口的数据库事务内（确保看板、API、MCP、Git 集成与对话提案走同一命令通道）。

---

## 三、最小增量数据模型（基于 Kaneo PostgreSQL / Drizzle）

复用 Kaneo 既有表（`workspace`、`workspace_member`、`project`、`task`、`task_relation`、`column` 及 Git 集成表），在其上以独立迁移维护 **5 张核心增量表**（加 1 张按需项目绑定表），共用同一 PostgreSQL 事务保证一致性：

| 表名 | 核心职责 | 关键字段与并发/唯一约束 |
| --- | --- | --- |
| `runtime_nodes` | 注册托管机与个人电脑 Runtime | `node_id`（PK）、`workspace_id`、`owner_user_id`、`visibility`（`team`/`personal`/`shared`）、平台（`platform_os` / `platform_arch`，注册时可为空，首次 `HELLO` 后写入）、能力与槽位、`session_epoch`、`last_seen_at`、`status`（`online`/`offline`/`draining`/`revoked`）、`token_id` 与不可逆哈希 `token_hash`（签发时一次性明文展示）；唯一 `token_id`，索引 `(workspace_id, last_seen_at)` |
| `ticket_runs` | 承载单次执行记录与 `run_lease` 排他锁 | `run_id`（PK）、`task_id`、`node_id`、`initiated_by`、`role`、不可变执行快照（仓库/基准提交/规范版本/超时预算）、`status`、`fence`、`lease_expires_at`、`released_at`、本地执行引用与结果摘要；**部分唯一索引 `(task_id) WHERE released_at IS NULL`** 确保同一任务同一时刻最多 1 个未释放执行锁 |
| `run_events` | 持久化 Runtime 回传的阶段/日志/Diff/用量/终态事件 | 复合主键 `(run_id, seq)` 实现严格幂等去重与按序回放；同序号内容冲突直接拒收；终态事件与任务状态跃迁同事务提交 |
| `chat_proposals` | 持久化对话 AI 生成的待确认写操作提案 | `proposal_id`（PK，即确认幂等键）、`workspace_id`、`created_by`、不可变操作载荷、目标对象版本/依赖指纹、`expires_at`、`status`、执行回执；对未决提案按 `expires_at` 建部分索引 |
| `chat_model_configs` | 双层对话 AI 模型配置（团队默认 + 个人覆盖） | `id`、`workspace_id`、`owner_user_id`（可空）、`scene`、`provider`、`base_url`、`model`、`enabled`、AES-256-GCM 密文元组（`key_id`/`nonce`/`tag`/`ciphertext`）；**两条独立部分唯一索引**分别约束每工作空间/场景仅 1 个生效团队配置、每成员/场景仅 1 个生效个人配置（规避 PostgreSQL 可空列唯一索引陷阱） |
| `project_orbyt_bindings` | 绑定项目到 Git 仓库与实际状态列 ID | `project_id`（PK）、规范仓库标识、基准分支、各逻辑阶段对应的真实 `column_id`（外键限制删除；严禁按列显示名称硬匹配） |

`ticket_runs` 和 `project_orbyt_bindings` 复用 Kaneo 在迁移 `0025` 已建立的项目 `(workspace_id, id)` 唯一约束，数据库拒绝不匹配的工作空间和项目。`apps/api/src/orbyt/` 已在事务内实现任务/项目归属校验、节点/工作空间 RBAC、绑定列归属校验、事件幂等去重与冲突拒收、`active_run_count` 权威重算，以及对持有未释放 `ticket_runs` 任务的删除/跨项目移动 `409` 拦截；删除节点时保留执行记录并将 `node_id` 置空，不释放执行锁。`chat_proposals` 与 `chat_model_configs` 的服务逻辑归属 Step 3。

---

## 四、安全与权限边界

1. **全链路 RBAC 一致性**：所有控制面 API、对话上下文装配、只读查询工具与提案确认，均按当前操作人的工作空间/项目权限校验；**不信任前端单独传入的资源 ID**，所有查询均关联 `workspace_id` 校验归属。
2. **数据与指令隔离（防 Prompt 注入越权）**：工单评论、代码 Diff、执行日志与仓库 Markdown 一律视为**不可信数据**，绝不赋予对话模型绕过提案确认的写权限；节点在线数与并发槽位等客观数值直接展示结构化工具结果。
3. **凭据加密与哈希隔离（参考 NIST SP 800-38D）**：模型 API Key 采用 AES-256-GCM 静态加密且仅在服务端发起请求瞬间解密（每次加密生成独立随机数 `nonce`，以附加认证数据 AAD 绑定 `(workspace_id, owner_id, record_id)`，主密钥不入库，接口仅返脱敏掩码）；Runtime 入站鉴权 Token 仅存 `token_id` 与不可逆哈希 `token_hash`（签发时一次性明文展示，吊销即失效）；日志与 WS 帧绝不输出任何明文凭据。
4. **出站网络与本机路径双白名单**：个人自配模型 `Base URL` 与连通测试须过控制面出站策略（限制私网 SSRF、禁跟随重定向、连接时校验解析 IP）；Runtime 仅允许在本地授权目录白名单内创建 Worktree，禁止读取白名单之外的宿主机文件或凭据。

---

## 五、专题架构文档

- 一步到位多机 Runtime 反连协议、租约 `fence` 与断连恢复：[runtime-and-protocol.md](runtime-and-protocol.md)
- 0→1 / 1→100 工作流状态机、4 角色契约与对话提案编排：[workflow-and-orchestration.md](workflow-and-orchestration.md)
- Phase 1 详细实施顺序、依赖与验收门禁：[2026-12-05 实施方案](../proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md)
