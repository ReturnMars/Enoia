---
verified: 2026-12-11
---

# Orbyt 架构工程与实施规范（v2 · C4 L3 编码防跑偏硬契约）

> **文档性质与口径声明（2026-12-11 总审定稿 · [ADR 0016](../decisions/0016-采用P0前置架构任务锁定P1业务任务及快捷直入通道分层调度.md) · [ADR 0018](../decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) · [ADR 0020](../decisions/0020-将仓库更名为Enia且M1起新工程底座全面启用Enia标识.md)）**
> - 本文为 **一念（Enia）现行 C4 L3 架构工程与实施规范（v2）**，在 [2026-12-10 L3 工程规范（draft-v1）](../records/261210/Orbyt-架构工程与实施规范.md) 之上，完整对齐 [目标总体技术架构设计方案（v3）](../architecture/orbyt-target-architecture-v3.md) 与 [Orbyt研发全流程与任务池全景图.html](../records/261211/Orbyt研发全流程与任务池全景图.html)。
> - 按 [ADR 0020](../decisions/0020-将仓库更名为Enia且M1起新工程底座全面启用Enia标识.md) 实行“新老划断”：**M1 起新建共享包（`@enia/contracts`、`@enia/workspace-adapter`）、控制面新模块根目录（`apps/api/src/enia-modules/`）与 `0089+` 新迁移统一启用 `Enia` 标识**；既有冻结兼容区（`apps/api/src/orbyt/` 与既有 7 个 `@orbyt/*` 复用底座包）暂保持原名零破坏。本文同时作为公司现行通用规范 [S2-03 工程包目录与脚手架设计规范](standards/S2-03-ta-scaffold-spec.md) 与 [四大技术栈附表（Profile A：TS/React）](standards/tech-stack-profiles.md) 的**一号实战样板**。

---

## v1 → v2 核心工程升级速览

| 编号 | 12-10 v1 原口径 | 12-11 v2 升级（对齐产品新图与 `S2-03`） | 工程落地落点 |
| --- | --- | --- | --- |
| `E2-01` | `tasks` 无显式 P0/P1 分层与子任务门禁表 | 新增 **`task_tier`**（`P0_ARCH / P1_BIZ / SHORTCUT / GATE`）、`task_dependencies`（P0 锁 P1）与 `task_subitems`（子任务闭环）；`TaskBrief` 装配器支持 P0 底座简报与 P1 L5 简报 | `task-flow/repo.ts` + `task-flow/internal/brief-builder.ts` |
| `E2-02` | Gate 1 后仅单路拆研发任务 | **Gate 1 双驱动（测试左移）**：`review` 写 `gate1.approved` Outbox 瘦事件，由 `task-flow`（拆 P0/P1）与 `quality-release`（触发 `S4-01` 用例初稿）双消费者幂等消费，零反向依赖 | `review` → Outbox `gate1.approved` → `task-flow` & `quality-release` |
| `E2-03` | 保留独立人工 Gate 2 关口 | **按新图收口**：取消独立人工 Gate 2；`review` 对齐 **代码审查 Agent（`S3-03`）** 自动核验规范/安全/子任务闭环 → 全绿自动合并 → 发 `task.merged` 解锁 `Test` 环境（高风险 L5 保留 `requires_human_check=true`） | `review/service.ts` + `@enia/workspace-adapter` |
| `E2-04` | 仅有自动派发与 `Failed` | 补齐 **AI 自动路由 + 人工指派/接管**（`dispatch_mode`）与 **`task_alerts`（`TaskAlert`）**；将 `task_alerts` 写主设在 L1 `task-flow`，L2 `dispatch` 与 `review` 均单向往下调用，**严格保持 0 环** | `task-flow/index.ts` (`raiseTaskAlert`) + `dispatch/service.ts` |
| `E2-05` | 技能表无 16 份标准编码，执行端无扩展岗位标签 | `knowledge` 结构化 **`spec_skills`**（`spec_code` / `skill_id` / `mount_scope`）；`dispatch` 在 `runtime_nodes` 扩展 `role_capabilities[]` 支持 `dev/cr/qa/ops` 及未来安全/压测/文档 Agent | `knowledge/repo.ts` + `dispatch/repo.ts` |
| `E2-06` | 缺机读 `workspace_layout`、L5 格子表与 P0 清单 | 按 `S2-03` 标准补全 Orbyt 自身机读工程布局、M1–M3 工程格子映射表、P0 脚手架任务清单（`SCAF-01`/`SCAF-02`）并将核心不变量回归红线从 6 条扩至 **8 条** | 本文 §3、§5、§7 |

---

## 1. Monorepo 顶层分层与机读工程布局（对齐 `S2-03` §2–§3）

### 1.1 两条拆包铁律（Google YAGNI + 单版本演进）
1. **`apps/` 只放独立运行进程（运行体）**，**严禁 `apps/*` 之间互相直接 `import` 源码**。
2. **`packages/` 只放满足「跨进程共享 / 独立端侧分发 / 跨端复用外部适配槽」之一的零部件**。仅被控制面单一业务域使用的纯逻辑（如大文档 `.md/.docx/.pdf` 拆章解析），放在 `enia-modules/knowledge/internal/chunker/`（保持零 DB 依赖），不提前支付额外拆包税。

### 1.2 仓库完整包清单与职责边界（结合 [pnpm-workspace.yaml](../../pnpm-workspace.yaml)）

```text
Enia/
├── apps/                                # 【L4：3 个独立运行体，互不直接 import】
│   ├── web/                             # 浏览器前端 (React + TanStack Router/Query + shadcn)
│   ├── api/                             # 公网控制面模块化单体 (Hono + Better Auth + Drizzle)
│   └── runtime-core/                    # 无头 Rust Codeg 内核 (仅回环 IPC，上游 acp/ 防侵入)
│
├── packages/                            # 【L1–L3：可复用零部件】
│   ├── (Kaneo 原生 9 包 — 冻结不动)      # editor / email / importers / libs / mcp / permissions / plugin-loader / plugin-sdk / typescript-config
│   │
│   ├── contracts/        【v3 新增 · @enia/contracts】          # 【L1 契约底座】唯一真相源：Zod Schema / DTO / task_tier / spec_code / AIP 错误码 / Outbox 瘦事件
│   ├── protocol/         【既有复用 · @orbyt/protocol】          # 【L1 协议底座】控制面↔端侧 WSS 版本化帧 (REGISTER/HEARTBEAT/START/STOP/STOP_ACK/EVENT/RESULT)
│   │
│   ├── workflow-engine/  【既有复用 · @orbyt/workflow-engine】   # 【L2 纯图内核】零 DB 依赖的工作流图校验、P0→P1 依赖解锁与状态归约纯函数
│   ├── workspace-adapter/【v3 新增 · @enia/workspace-adapter】  # 【L2 交付适配槽】统一 LocalGitWorktreeAdapter (本地 git init + worktree + 自动合并) 与 GitHubAdapter
│   ├── git-adapter/      【既有复用 · @orbyt/git-adapter】       # 【L2 远程 Git】现有 GitHub 适配与 Bundle 能力，由 @enia/workspace-adapter 统一收敛调用
│   │
│   ├── runtime-scheduler/【既有复用 · @orbyt/runtime-scheduler】 # 【L3 调度内核】P0>SHORTCUT>P1 优先级公平队列、能力标签匹配、租约/fence 校验纯逻辑
│   ├── runtime-daemon/   【既有复用 · @orbyt/runtime-daemon】    # 【L3 端侧守护】出站 WSS、30s 心跳、指数退避重连、STOP 强杀进程组、确定性校验执行与受控上传 MinIO
│   └── chat-orchestrator/【既有复用 · @orbyt/chat-orchestrator】 # 【L3 对话编排】双层模型路由、SSRF 防护、流式输出与 ASK 提案编排
│
└── .dependency-cruiser.cjs 【M1 P0 落地】# 自动化架构依赖门禁规则 (pnpm run check:arch)
```

### 1.3 Enia 机读 `workspace_layout` 声明（`S2-03` §3.3 示范）

```yaml
workspace_layout:
  project_code: "ENIA"
  repo_mode: "monorepo"
  repos:
    - repo_id: "ENIA-API"
      role: "backend"
      stack_profile: "ts-node"
      root_path: "apps/api"
      arch_gate_tool: "dependency-cruiser"
      module_root: "src/enia-modules"
      frozen_legacy_paths: ["src/orbyt"]
    - repo_id: "ENIA-WEB"
      role: "frontend"
      stack_profile: "ts-react"
      root_path: "apps/web"
      arch_gate_tool: "dependency-cruiser"
      feature_root: "src/features"
      frozen_legacy_paths: ["src/components/kanban-board", "src/components/v2"]
    - repo_id: "ENIA-PACKAGES"
      role: "shared"
      stack_profile: "ts-node"
      root_path: "packages"
      arch_gate_tool: "dependency-cruiser"
  module_layers:
    L0: ["platform"]
    L0_5: ["catalog", "knowledge"]
    L1: ["task-flow"]
    L2: ["dispatch", "review"]
    L3: ["chat", "quality-release"]
```

---

## 2. 控制面模块化单体目录与表写入归属（`apps/api`）

### 2.1 新旧隔离：绞杀者模式（Strangler Fig）
- **【已确认事实】** 现有 [apps/api/src/orbyt/](../../apps/api/src/orbyt) 已平铺 58 个 `.ts` 文件，承载 Phase 1–2 / Phase A / Phase B 历史代码与既有回归套件。
- **【已确认目标】** 严禁继续往旧 `apps/api/src/orbyt/` 堆新业务，也不在 M1 第一天暴力重写老文件：
  - 原 `apps/api/src/orbyt/` 冻结为兼容与基础设施复用区；
  - 新建干净的 **`apps/api/src/enia-modules/`**，仅经 `platform/` 有边界地封装复用已有 Better Auth、四级策略网关、WSS 连接管理与加解密底座；
  - **按 M1–M3 按需建目录**，严禁提前创建僵尸空壳目录。

### 2.2 控制面 8 模块蓝图与内部 6 单元骨架

```text
apps/api/src/enia-modules/
├── platform/        [M1]  # L0 横切底座：RBAC、四级策略网关、actorChain、事务、MinIO 客户端、Outbox + DLQ、trace_id 脱敏日志、Zod 环境校验
├── catalog/         [M1]  # L0.5 目录与工程：L1-L5 能力矩阵 (catalog_nodes)、CSV 导入、requires_human_check、ProjectWorkspace 分包/前端路径
├── knowledge/       [M1]  # L0.5 知识与规范：Doc/DocVersion/DocChunk、internal/chunker/ (.md/.docx/.pdf 纯拆章)、16 份 SpecSkill 三层挂载
├── task-flow/       [M1]  # L1 任务与预警：WorkflowRev、DeliveryBatch、P0/P1/SHORTCUT Task、TaskDependency、TaskSubitem、TaskAlert、TaskBrief 装配器、Outdated 标脏
├── dispatch/        [M2]  # L2 注册与调度：AgentRegistry (含 role_capabilities[])、TaskDispatch 独占锁/fence、AI自动路由+人工接管、30s心跳/2m超时(含宽限期)、STOP、WSS 桥接
├── review/          [M2]  # L2 审查与门禁：确定性校验核验、S3-03 独立只读代码审查 Agent (返工≤2次 + 子任务闭环 + 自动合并)、HUMAN_ONLY 签批 (Gate 1 / 高风险 L5)
├── chat/            [M1]  # L3 对话编排：右侧停靠「问 Agent」流式 SSE、上下文装配、ASK 提案卡片
├── quality-release/ [M3]  # L3 质量与发布：Gate 1 左移 S4-01 用例初稿、自动回归与人工走查、缺陷一键转 SHORTCUT Task、Test→Staging→Prod 发布与回滚台账
└── read-models/     [M1]  # 【专用只读聚合】跨表分页 SELECT JOIN（我的任务 / 分层任务池监控 / 预警看板），严禁任何写库语句！
```

每个业务域内部遵循 Profile A 标准 6 单元：`index.ts`（唯一对外出口）、`routes.ts`（Hono + `@enia/contracts` 校验 + 策略网关 + `trace_id`）、`service.ts`（业务规则 + 状态机 + 事务协调 + Outbox 写入）、`repo.ts`（唯一写表归属，支持透传 `tx`）、`internal/`（按需拆分私有纯算法，对外不可见）、`__tests__/`（就近测试）。

### 2.3 核心数据库表唯一写入归属总表（1 表仅 1 主人）

| 数据库表（`0089+` 增量与既有复用表，物理 DDL 见 Step 3） | 唯一写入归属 (`Owner`) | 其他模块变更路径 |
| --- | --- | --- |
| `command_outbox` / `command_outbox_dlq` / `command_receipts` / `audit_logs` | `platform/repo.ts` | 调用 `platform/index.ts`（`enqueueOutboxEvent(tx, ...)` 等） |
| `project_workspaces` / `catalog_nodes` | `catalog/repo.ts` | 调用 `catalog/index.ts` |
| `library_documents` / `doc_versions` / `doc_chunks` / `spec_skills` | `knowledge/repo.ts` | 调用 `knowledge/index.ts` |
| `workflow_revisions` / `delivery_batches` / `tasks` / `task_dependencies` / `task_subitems` / `task_alerts` | `task-flow/repo.ts` | 调用 `task-flow/index.ts`（如 `createP0P1Tasks`、`completeTask`、`requeueForRework`、`raiseTaskAlert`） |
| `runtime_nodes`（即 `AgentRegistry`）/ `task_dispatches` / `task_dispatch_events`（按月分区） | `dispatch/repo.ts` | 调用 `dispatch/index.ts` 或消费 `task.queued` Outbox 事件 |
| `review_evidence`（即 `CodeReviewRecord`）/ `acceptance_decisions` | `review/repo.ts` | 调用 `review/index.ts` 或消费 `dispatch.completed` Outbox 事件 |
| `test_cases` / `test_runs` / `release_records` | `quality-release/repo.ts` | 调用 `quality-release/index.ts` 或消费 `gate1.approved` / `task.merged` 事件 |
| `chat_threads` / `chat_messages` / `pending_actions` | `chat/repo.ts` | 调用 `chat/index.ts` |

> **关键解环说明（为何 `task_alerts` 写主归 L1 `task-flow` 而非 L2 `dispatch`）**：遇歧义提问/心跳超时由 L2 `dispatch` 触发，CR 返工超限由 L2 `review` 触发。将 `task_alerts` 写主下沉至 L1 `task-flow` 后，L2 的 `dispatch` 与 `review` 均可在更新 `Task` 状态的同一事务内单向往下调用 `task-flow/index.ts` 的 `raiseTaskAlert(tx, ...)`，既保 ACID 原子性，又彻底杜绝 L2 平级互引。

---

## 3. 单向依赖 DAG、4 大解环铁律与通信规范

### 3.1 包级与控制面模块单向 DAG

```text
L3 入口与外围协同 ：  chat                         |   quality-release (M3)
                        │                                    │
L2 执行与审查平级 ：  dispatch (注册/派发/STOP)     │   review (确定性校验核验 + S3-03 自动合并 + HUMAN_ONLY)   [严禁互引！]
                        │                                    │
L1 核心任务与预警 ：  task-flow (P0/P1/SHORTCUT Task / TaskDependency / TaskSubitem / TaskAlert / TaskBrief)
                        │                                    │
L0.5 基础主数据   ：  knowledge (文档/DocChunk/16份SpecSkill) ──▶ catalog (L1-L5 能力矩阵 / ProjectWorkspace)
                        │                                    │
L0 横切公共底座   ：  platform (RBAC / 四级策略网关 / 事务 / MinIO / Outbox+DLQ / trace_id 脱敏日志)
```

### 3.2 四大 Outbox 解环铁律（0 循环依赖证明）
1. **解环铁律 ①（`task-flow` L1 → `dispatch` L2）**：任务进入 `Queued` 时 `task-flow` 绝不 `import dispatch`，仅同事务写 Outbox 事件 `task.queued`；由 `dispatch` 消费并查 `AgentRegistry` 空闲槽位与 `role_capabilities` 抢锁派发。
2. **解环铁律 ②（`dispatch` L2 ↔ `review` L2）**：平级严禁互引！`dispatch` 完成施工并跑通端侧确定性校验后，发 `dispatch.completed`（带 `taskId`、`dispatchId`、`diffSha256`、`deterministicCheckPassed`）；`review` 消费启动全新只读隔离 **代码审查 Agent（`S3-03`）**，评完单向往下调 `task-flow/index.ts`（`completeTask` / `requeueForRework` / `escalateToAlertHuman`），自动合并成功后发 `task.merged`。
3. **解环铁律 ③（`review` L2 → `task-flow` L1 & `quality-release` L3 双驱动）**：Gate 1 真人签批通过时，`review` 同事务写 `acceptance_decisions` 与 **`gate1.approved`** 瘦事件；`task-flow` 与 `quality-release` 各自幂等订阅——前者按 `G1-01` 拆 P0/P1 任务，后者并行触发测试左移 `S4-01` 生成测试用例初稿，完全消除跨层互引。
4. **解环铁律 ④（`knowledge` L0.5 → `task-flow` L1）**：文档升版时 `knowledge` 仅发 `doc.version_published` 瘦事件，由 `task-flow` 订阅并精准标脏关联旧 `DocChunk` 的未完成任务（`Outdated`）。

### 3.3 五种通信通道与 Google AIP 约束（完整 API 与事件契约见 Step 4）
- **① 进程内同步调用**：仅允许上层调下层 `index.ts`，支持透传 Drizzle `tx` 保证同事务提交。
- **② 事务 Outbox 瘦事件**：与写库同事务落 `command_outbox`；载荷仅带主键 + 版本/`fence` + SHA-256 + `traceId`；消费按 `event_id` 幂等；失败走指数退避带随机抖动，超过 `max_attempts=5` 移入 `command_outbox_dlq` 并告警。
- **③ REST JSON + SSE（Google AIP）**：复数名词路径 + `:verb` 动作（如 `:approve`/`:retry`/`:cancel`/`:takeover`/`:rechunk`）；游标分页（`pageSize` 默认 20/上限 100 + `pageToken`）；耗时动作返回 `202 Accepted`（LRO）；写操作支持 `Idempotency-Key` 落 `command_receipts`；统一错误信封含 `code/message/retryable/traceId`。
- **④ 主动出站 WSS 帧**：仅传轻量控制帧（`REGISTER`、`HEARTBEAT` 30s、`START`、`STOP`/`STOP_ACK`、`EVENT`、`RESULT`）；大 Diff 与产物走受控 HTTPS 直落 MinIO；控制面重启预留 **2–3 分钟启动宽限期**，端侧采用指数退避带抖动重连。
- **⑤ 本机回环 IPC**：Daemon ↔ 无头 `apps/runtime-core` 仅监听 `127.0.0.1`，剥离控制面 Token 与敏感环境变量，独立 PGID 进程组便于 `STOP` 彻底清理。

---

## 4. 前端 `apps/web` 极简壳工程结构与人机零冲突分层

### 4.1 Feature-First 目录骨架（与老业务目录物理断耦）

```text
apps/web/src/
├── routes/                   # 【薄路由壳】TanStack Router 仅做鉴权守卫与页面挂载
├── components/ui/            # 【原子设计系统】复用既有 shadcn/ui 无业务组件
├── (原有 50+ Kaneo/v1 目录)   # 【兼容冻结区】新壳严禁 import，仅保留老项目兼容入口
├── shared/                   # 【新壳共享内核】api-client (鉴权/Idempotency-Key/traceId) / sse-client / 极简三栏壳布局
└── features/                 # 【7 大功能切片 — 对齐产品新全景图，按 M1–M3 按需创建】
    ├── my-tasks/        [M1] # 我的任务 / 待我处理 / AI 异常预警处置（默认首页）
    ├── catalog-matrix/  [M1] # L1-L5 能力矩阵、CSV 导入、requires_human_check 与 ProjectWorkspace 分包配置
    ├── knowledge-docs/  [M1] # 知识库、大 PRD 上传、DocChunk 分块浏览与 16 份 SpecSkill 三层挂载管理
    ├── task-delivery/   [M1] # P0/P1/快捷分层任务池、快捷通道建单、TaskBrief、子任务闭环、1:N 派发、自动 CR 与人工接管
    ├── runtime-agents/  [M2] # AgentRegistry 注册状态、能力标签、在线槽位、30s 心跳与本机接入
    ├── agent-chat/      [M1] # 右侧停靠「问 Agent」流式对话与 ASK 提案卡片
    └── quality-release/ [M3] # 测试左移场景库、自动回归与人工走查、缺陷回流、Test→Staging→Prod 发布与回滚台账
```

### 4.2 切片内部分层（天然适配 [AGENTS.md](../../AGENTS.md) 三方串行协作）
- `api.ts` + `hooks.ts`：**Codex CLI 负责**（严格使用 `@enia/contracts` + TanStack Query + SSE invalidate）。
- `components/` + `<Page>.tsx`：**UI 子代理负责**（纯展示与交互，严禁直接调用 `fetch` 或引入 `shared/api-client`，严禁抄录服务端列表数据进全局 UI Store）。

---

## 5. Enia 自身工程格子映射与 P0 脚手架清单（`S2-03` §5–§6 实战示范）

### 5.1 核心模块工程格子落点表（M1–M3 分期）

| 语义 ID | 对应阶段与能力项 | 后端落点（路径白名单） | 前端落点（路由与切片） | 写表归属域 | 依赖 P0 |
| --- | --- | --- | --- | --- | --- |
| `SLOT-01` | `[M1]` 能力矩阵与工程分包配置 | `apps/api/src/enia-modules/catalog/**`, `packages/contracts/**` | `/projects/:id/catalog` (`features/catalog-matrix/`) | `catalog` | `SCAF-01`, `SCAF-02` |
| `SLOT-02` | `[M1]` 知识库 MinIO 拆章与 16 份规范管理 | `apps/api/src/enia-modules/knowledge/**`, `packages/contracts/**` | `/projects/:id/knowledge` (`features/knowledge-docs/`) | `knowledge` | `SCAF-01`, `SCAF-02`, `INFRA-02` |
| `SLOT-03` | `[M1]` Gate 1 评审、分层任务池（P0/P1/快捷）与 `TaskBrief` | `apps/api/src/enia-modules/task-flow/**`, `read-models/**` | `/projects/:id/tasks`, `/my-tasks` (`features/task-delivery/`, `features/my-tasks/`) | `task-flow` | `SCAF-01`, `SCAF-02`, `INFRA-03` |
| `SLOT-04` | `[M1]` 右侧停靠「问 Agent」与 `ASK` 提案 | `apps/api/src/enia-modules/chat/**`, `packages/chat-orchestrator/**` | 右侧折叠抽屉 (`features/agent-chat/`) | `chat` | `SCAF-01`, `SCAF-02` |
| `SLOT-05` | `[M2]` `AgentRegistry` 能力调度、人工接管与本地 `worktree` | `apps/api/src/enia-modules/dispatch/**`, `packages/workspace-adapter/**`, `packages/runtime-daemon/**` | `/projects/:id/agents` (`features/runtime-agents/`) | `dispatch` | `SCAF-01`, `SLOT-03` |
| `SLOT-06` | `[M2]` 确定性校验前置、代码审查 Agent（`S3-03`）自动合并与预警 | `apps/api/src/enia-modules/review/**`, `packages/workspace-adapter/**` | 任务详情审查证据面板 (`features/task-delivery/`) | `review` | `SLOT-03`, `SLOT-05` |
| `SLOT-07` | `[M3]` 测试左移（`S4-01`）、缺陷回流与三环境发布台账 | `apps/api/src/enia-modules/quality-release/**` | `/projects/:id/quality`, `/projects/:id/releases` (`features/quality-release/`) | `quality-release` | `SLOT-03`, `SLOT-06` |

### 5.2 M1 启动 P0 脚手架与基础设施准备任务（未全部 `Done` 禁止开工业务切片）

| 语义 ID | P0 任务名称 | 核心产出 | 确定性解锁验收命令 | 阻塞项 |
| --- | --- | --- | --- | --- |
| `SCAF-01` | 控制面模块化骨架、`@enia/contracts` 与架构门禁初始化 | 建 `packages/contracts/`、`apps/api/src/enia-modules/platform/`、`.dependency-cruiser.cjs`、`pnpm run check:arch`、Zod 启动校验与 `/healthz` + 脱敏 `trace_id` 日志 | `pnpm run check:arch && pnpm run typecheck:ts && pnpm run test:ts` 全绿 | 全部后端 `SLOT-*` |
| `SCAF-02` | 前端极简壳骨架、共享 API/SSE 客户端与前端门禁初始化 | 建 `apps/web/src/shared/{api-client,sse-client,shell-layout}`、扩展 `.dependency-cruiser.cjs` 覆盖前端切片隔离与禁裸 `fetch` | `pnpm run check:arch && pnpm --filter @kaneo/web typecheck && pnpm --filter @kaneo/web test` 全绿 | 全部前端 `SLOT-*` |
| `INFRA-01` | `0089+` 增量迁移框架与 PG 冷备脚本准备 | 落实 `0089_enia_v3_*` 迁移基线（冻结 `0000`–`0088`）、`pg_dump --format=custom` 定时冷备与演练脚本 | 隔离库执行全量迁移退出 `0`，备份与恢复演练通过 | 全部落库 `SLOT-*` |
| `INFRA-02` | 自建 MinIO 接入与 `ObjectStore` 内存 Fake 封装 | `platform/object-store.ts`（S3 客户端 + `InMemoryObjectStore` + SHA-256 校验）+ `mc mirror` 冷备脚本 | 上传/校验/分块读写集成测试全绿 | `SLOT-02`, `SLOT-05` |
| `INFRA-03` | 事务 Outbox Worker 与 DLQ 机制封装 | 扩展 `command_outbox` + `command_outbox_dlq`、指数退避带抖动重试、按 `event_id` 幂等消费模板 | 故障注入重试 5 次必入 DLQ 且不阻塞健康事件 | `SLOT-03`, `SLOT-06`, `SLOT-07` |

---

## 6. SRE 护栏、测试金字塔与备份底线（对齐 `S2-04` §6–§7）

1. **全链路 `trace_id`（UUIDv7）与脱敏结构化 JSON 日志**：沿 `Web → API → DB Outbox → WSS → Daemon → Rust Core → 代码审查 Agent` 7 跳透传；日志序列化层强制脱敏 `authorization / apiKey / token / secret / cookie / password`。
2. **启动配置 Fail-Fast 与优雅停机**：`apps/api` 与 `@orbyt/runtime-daemon` 启动第一行 Zod 校验全部环境变量，缺项立即非零退出；收到 `SIGTERM` 停接新流量并等待在途事务（上限 15s），端侧上报 `draining`。
3. **80 / 15 / 5 测试金字塔 + 内存 Fake 优于脆 Mock**：80% 毫秒级纯单测（`contracts`、`workflow-engine`、`workspace-adapter`、`chunker`、`brief-builder`）、15% 隔离实库集成测（并发抢锁、`fence`、Outbox DLQ、`HUMAN_ONLY`，外设用 `InMemoryObjectStore`/`FakeLlmClient`）、5% 端到端实机/浏览器闭环。
4. **本地代码任务统一 `git init` + `git worktree`**：不要求提前连 GitHub，但本地代码目录统一要求本地 `git init`，复用标准 `git diff` 与 `worktree` 隔离（无仓 PRD 走私有 `.task` 目录）。
5. **个人主机 PG + 自建 MinIO 定时异地冷备**：每日 `pg_dump --format=custom` + `mc mirror` 同步至异地冷备（保留 ≥14 天），每月抽检一次临时库恢复演练。

---

## 7. 自动化防跑偏架构护栏、8 条不变量红线与派发契约卡

### 7.1 `.dependency-cruiser.cjs` 必配门禁（`pnpm run check:arch`）

| 规则 ID | 机器强制拦截内容（对应 [tech-stack-profiles.md](standards/tech-stack-profiles.md) Profile A） |
| --- | --- |
| `no-circular` | 全仓 `packages/`、`enia-modules/`、`apps/web/src/features/` 零循环依赖 |
| `apps-no-cross-import` | `apps/web` 与 `apps/api` 严禁互相直接 `import` 源码 |
| `pure-packages-no-infra` | `contracts` / `protocol` / `workflow-engine` / `workspace-adapter` 严禁引入 `drizzle-orm`、`pg`、`hono`、`react` |
| `module-facade-only` | `enia-modules/<A>` 严禁引入 `enia-modules/<B>/(routes\|service\|repo\|internal)/*`，仅可经 `index.ts` |
| `module-layer-direction` | 严禁下层引入上层及平级互引（`dispatch ↔ review`、`chat ↔ quality-release` 等） |
| `read-models-readonly` | 写域严禁反向依赖 `read-models/`；`read-models/` 仅允许被 `routes.ts` / `chat` 只读消费 |
| `web-feature-isolation` | `features/<A>` 严禁引入冻结老目录（`components/kanban-board`、`components/v2`），严禁跨入 `features/<B>` 内部文件 |
| `web-components-no-fetch` | `features/*/components/**` 严禁调用全局 `fetch` 或引入 `shared/api-client`，必须经本切片 `hooks.ts` |

### 7.2 永久不删的 8 条核心不变量回归红线（v1 6 条 → v2 8 条）

1. **并发抢锁不双派**：两路调度同时抢同一条 `Queued` 任务，数据库部分唯一索引确保仅 1 路拿租约与 `fence=1`。
2. **过期 `fence` 必拒写**：旧 `fence=1` 在重派 `fence=2` 后迟到上报，接口必返 `409 STALE_FENCE` 且不改任务状态。
3. **复活旧端必发 `STOP`**：超时重派或人工接管后旧 Worker 重连握手，控制面第一时间下发 `STOP(dispatch_id, fence=1)`。
4. **P0 锁 P1 绝不偷跑**：存在任一关联 `P0_ARCH` 任务未 `Done` 时，其阻塞的 `P1_BIZ` 任务严禁入池或被派发；所有关联 `P0_ARCH` 置 `Done` 后自动解锁入 `Queued`。
5. **Gate 1 放行双驱动幂等**：Gate 1 通过发出的 `gate1.approved` 重放多次时，`task-flow` 与 `quality-release` 各自严格幂等，不重复建 P0/P1 任务也不重复建 `S4-01` 测试用例初稿。
6. **确定性门禁前置 + CR 子任务拦截 + 返工熔断转预警**：确定性校验未通过绝不调 `S3-03` 代码审查 Agent；存在未完成 `task_subitems` 时严禁自动合并；校验或 CR 连续返工超过 **2 次**（第 3 轮仍不过）必停止自动重试并写入 `task_alerts`（`AlertHuman`），绝不死循环烧 Token。
7. **分层 `HUMAN_ONLY` 权限拦截**：Gate 1 评审、高风险 `requires_human_check=true` L5 签批、测试准出与 Staging/Prod 发布/回滚严格拒绝 Agent、API Key 与伪冒会话（必返 `403 HUMAN_ONLY_REQUIRED`）。
8. **版本不可变与局部升版标脏**：文档升版后仅改动章节旧 `DocChunk` 标 `stale`，仅精准标脏引用该旧块的未完成任务（`Outdated`），打回换版后旧 `CodeReviewRecord` / `AcceptanceDecision` 必失效。

### 7.3 开工前 5 栏派发契约卡模板（绑定 [AGENTS.md](../../AGENTS.md)）

```markdown
### 任务派发契约卡（Task Dispatch Card）
1. **任务分层与路径白名单**：`task_tier=<P0_ARCH|P1_BIZ|SHORTCUT>`；仅允许修改 `<如 packages/contracts/**, apps/api/src/enia-modules/catalog/**>`
2. **先定契约（`@enia/contracts`）**：新增/变更的 Zod Schema、AIP 路径（复数资源 / `:verb`）、状态枚举与错误码
3. **数据归属与事件**：仅写本域归属表 `<table_name>`；同事务发布 Outbox 瘦事件 `<domain.action>`；新增只读聚合（若有）
4. **串行协作顺序**：① Codex CLI 落契约 → 后端域模块 → 前端 `api.ts + hooks.ts` → 过后端与架构门禁；② UI 子代理落 `components/ + <Page>.tsx`（严禁改 `api.ts/hooks.ts`）
5. **必过确定性验收命令**：`pnpm run check:arch && pnpm run typecheck:ts && pnpm run test:ts && python3 docs/_tools/check_docs.py`
```

---

## 8. 配套文档与视图索引

- **上位总体架构（v3）**：[Orbyt 目标总体技术架构设计方案（v3）](../architecture/orbyt-target-architecture-v3.md)
- **配套物理数据模型（`0089+`）**：[Orbyt `0089+` 物理数据模型 DDL 与状态机设计](../architecture/orbyt-0089-data-model-and-fsm.md)
- **配套全量接口与事件契约**：[Orbyt v2 全量接口与事件契约设计](../architecture/orbyt-v2-api-and-event-contracts.md)
- **配套 M1 实战任务池包**：[Orbyt M1 实战任务池包与简报样例](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)
- **公司通用工程目录与脚手架规范**：[S2-03 工程包目录与脚手架设计规范](standards/S2-03-ta-scaffold-spec.md)
- **公司四大技术栈附表**：[tech-stack-profiles.md](standards/tech-stack-profiles.md)
- **对齐全景图**：[Orbyt研发全流程与任务池全景图.html](../records/261211/Orbyt研发全流程与任务池全景图.html) · [Orbyt技术架构设计深度全景图.html](../records/261211/Orbyt技术架构设计深度全景图.html)
