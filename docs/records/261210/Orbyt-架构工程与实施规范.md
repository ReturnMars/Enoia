---
status: draft-v1
date: 2026-12-10
layer: C4-L3 (Engineering & Implementation Architecture)
aligned_with: Orbyt-目标总体技术架构设计方案.md (v2)
suggested_repo_path: docs/engineering/orbyt-engineering-architecture.md
---

# Orbyt 架构工程与实施规范（C4 L3 · 编码防跑偏硬契约）

> [!NOTE]
> **文档定位与适用范围**
> - [Orbyt-目标总体技术架构设计方案.md](Orbyt-目标总体技术架构设计方案.md)（v2）定义了 **L1 系统上下文 + L2 容器与部署架构**（画大地图、定数据模型与核心机制）；本文是配套的 **L3 架构工程与实施规范**，专门管 **目录结构、Monorepo 包边界、模块切分、依赖红线、5 种通信方式、前端分层、可观测性/测试/备份及自动化防跑偏门禁**。
> - 本文同时对标 **Google 公开工程标准**（*Software Engineering at Google*、Google AIP `google.aip.dev`、Google SRE 生产就绪评审 PRR、Google Design Doc），并结合 Orbyt 50 人以内 / 20 项目起步规模做了务实裁剪，**既不偷工减料，也拒绝过度设计**。
> - 本阶段仍属 **M0 架构定稿（0 业务代码变更）**；待正式启动 M1 时，本规范将直接落地为 `.dependency-cruiser.cjs` 门禁与 AI/团队派发硬标准。

---

## 0. 一页速览（6 步共创 + Google 体检收口总表）

| 工程维度 | 拍板规范（已确认目标） | 对标行业/Google 原则与防跑偏作用 |
| --- | --- | --- |
| **Monorepo 拆包** | 保持 3 个 `apps/` 进程；冻结 Kaneo 原生包、复用 Orbyt 6 大底座包；**克制只新增 2 个跨进程包**：`@orbyt/contracts`、`@orbyt/workspace-adapter`（文档拆章先放控制面纯函数子目录，YAGNI 不提前拆包） | Google Head-First 单版本演进 + YAGNI，根治前后端字段错位与过度拆包税 |
| **控制面模块结构** | **绞杀者隔离**：冻结旧 `apps/api/src/orbyt/`（58 文件兼容区）；新建 `apps/api/src/orbyt-modules/` 8 域蓝图（按 M1–M3 按需建目录，绝不建空壳）；对外唯一出口 `index.ts`，写表归属唯一 `repo.ts` | Modular Monolith + Google Visibility Rules，彻底消灭大泥球 |
| **单向依赖与解环** | 包级 4 层单向 DAG + 控制面 8 模块单向分层 DAG；`dispatch` 与 `review` 严禁互引；所有下层/平级往上传导统一走 **同事务 Outbox 瘦事件**；写表严禁跨模块，列表聚合允许专门只读 `read-models/` `SELECT JOIN` | 无环依赖原则（ADP）+ 轻量 CQRS，0 循环依赖、不牺牲列表分页性能 |
| **通信与 AIP 规范** | 5 种通道严格分界：进程内直调（可透传 `tx`）、Outbox 瘦事件（含 DLQ + 指数退避带抖动）、REST+SSE（对标 Google AIP 复数资源/`:verb`/游标分页/`202 LRO`）、主动出站 WSS（控制帧与大包分离 + 重启宽限期）、本机回环 IPC | 企业集成模式 EIP + Google AIP-136/151/158，防大包堵死 30s 心跳与重启误杀风暴 |
| **确定性校验与隔离** | 代码类任务**先跑项目确定性校验（`typecheck`/`lint`/`test`）全绿再交只读 AI 评审**；本地代码仓统一要求本地 `git init`（无需连 GitHub）全部走 **`git worktree`** 隔离 | 杜绝 LLM 漏看编译/单测错误；砍掉脆弱的无 Git 代码目录自研 Diff |
| **前端极简壳** | 新建 `apps/web/src/features/` 7 大功能切片 + `shared/`，仅复用 `components/ui/`，与老业务目录断耦；每个切片物理拆分 `api.ts + hooks.ts`（Codex CLI）与 `components/ + Page`（UI 子代理）；新壳为默认主入口 | Feature-Sliced Design + 服务端/UI 状态分家，人机协作 0 文件冲突 |
| **SRE 护栏与可观测** | 全链路 `trace_id` 7 跳透传 + 脱敏 JSON 日志；启动配置 Zod Fail-Fast；优雅停机（`SIGTERM`/`draining`）；个人主机 PG + MinIO 定时异地冷备；**80/15/5 测试金字塔 + Fake 优于 Mock**；`dependency-cruiser` 自动化门禁（`pnpm run check:arch`） | Google SRE PRR + SWE@Google + Fitness Functions，写错引用直接编不过 |

---

## 1. Monorepo 顶层分层与包职责边界（`apps/` vs `packages/`）

### 1.1 两条拆包铁律
1. **`apps/` 只放独立运行的进程（运行体）**，**严禁 `apps/*` 之间互相直接 `import` 源码**。
2. **`packages/` 只放满足「跨进程共享 / 独立端侧分发 / 跨端复用的外部适配槽」之一的零部件**。仅被控制面单一业务模块使用的纯逻辑（如大文档拆章解析），按 **YAGNI 原则**先作为零 DB 依赖的内部纯函数子目录存放，待真正需要独立拆进程或跨进程复用时再一键抽包。

### 1.2 仓库完整包清单与职责边界（结合 [pnpm-workspace.yaml](../../../pnpm-workspace.yaml)）

```text
Orbyt/
├── apps/                                # 【第 4 层：3 个独立运行体，互不直接 import】
│   ├── web/                             # 浏览器前端 (React + TanStack Router/Query + shadcn)
│   ├── api/                             # 公网控制面模块化单体 (Hono + Better Auth + Drizzle)
│   └── runtime-core/                    # 无头 Rust Codeg 内核 (仅回环 IPC，上游 acp/ 防侵入)
│
├── packages/                            # 【第 1–3 层：可复用零部件】
│   ├── (Kaneo 原生 9 包 — 冻结不动)      # editor / email / importers / libs / mcp / permissions / plugin-loader / plugin-sdk / typescript-config
│   │
│   ├── contracts/        【v2 新增】    # 【L1 契约底座】前后端与 AI 唯一真相源：Zod Schema / DTO / 状态枚举 / AIP 错误码 / Outbox 事件类型
│   ├── protocol/         【既有复用】    # 【L1 协议底座】控制面↔端侧 WSS 版本化帧 (REGISTER/HEARTBEAT/START/STOP/STOP_ACK/EVENT/RESULT)
│   │
│   ├── workflow-engine/  【既有复用】    # 【L2 纯图内核】零 DB 依赖的工作流图校验、依赖解锁与状态归约纯函数
│   ├── workspace-adapter/【v2 新增】    # 【L2 交付适配槽】控制面与端侧共用接口：LocalGitWorktreeAdapter (本地 git init + worktree) + 统一封装 GitHubAdapter
│   ├── git-adapter/      【既有复用】    # 【L2 远程 Git】现有 GitHub 适配与 Bundle 能力，由 workspace-adapter 统一收敛调用
│   │
│   ├── runtime-scheduler/【既有复用】    # 【L3 调度内核】公平队列算法、租约/`fence` 校验纯逻辑
│   ├── runtime-daemon/   【既有复用】    # 【L3 端侧守护】装在员工电脑/二期 Docker 池：出站 WSS、30s 心跳、指数退避重连、STOP 强杀进程组、HTTPS 上传 MinIO
│   └── chat-orchestrator/【既有复用】    # 【L3 对话编排】双层模型路由、SSRF 防护、流式输出与 ASK 提案编排
│
└── .dependency-cruiser.cjs 【M1 落地】  # 自动化架构依赖门禁规则 (pnpm run check:arch)
```

> **为什么最终只新增 2 个包（砍掉了独立 `@orbyt/doc-chunker` 包）？**
> 经 Google YAGNI 复审：`.md/.docx/.pdf` 拆章切块目前**只有控制面 `knowledge` 模块调用**，前端和端侧 Daemon 都不需要它。把它放在 `orbyt-modules/knowledge/internal/chunker/`（保持零 DB 依赖、独立纯函数单测），既省掉一套独立 workspace 构建配置，又保留了未来 CPU 吃紧时 5 分钟拎出独立进程的干净接缝。

---

## 2. 控制面模块化单体内部目录规范（`apps/api`）

### 2.1 新旧隔离：绞杀者模式（Strangler Fig）
- **【已确认事实】** 现有 [apps/api/src/orbyt/](../../../apps/api/src/orbyt) 已平铺 58 个 `.ts` 文件，承载 Phase 1–2 / Phase A / Phase B 历史代码与既有回归套件。
- **【已确认目标】** **绝不往旧 `apps/api/src/orbyt/` 继续堆新代码，也不在 M1 第一天暴力重构 58 个老文件**。
  - 原 `apps/api/src/orbyt/` 冻结为兼容与底座复用区；
  - 新建干净的 **`apps/api/src/orbyt-modules/`**，通过 `platform/` 有边界地封装复用已有鉴权、策略网关、WSS 基础设施与加密工具；
  - **按分期按需建目录（杜绝僵尸空壳）**：M1 只建当期用到的 5–6 个目录，`quality-release/` 等 M3 再建。

### 2.2 控制面 8 模块蓝图与分期落位

```text
apps/api/src/
├── (Kaneo 原生业务目录 — 冻结不动)
├── orbyt/                        # 【兼容冻结区】老 58 文件与既有回归保留不动
└── orbyt-modules/                # 【v2 模块化单体区 — 与 v2 架构图 1:1 同名】
    ├── platform/        [M1]     # L0 横切底座：RBAC、四级策略网关、actorChain、DB 事务、MinIO 客户端、Outbox 读写与 DLQ、trace_id 脱敏日志、Zod 环境校验
    ├── catalog/         [M1]     # L0.5 目录与工程：L1-L5 能力矩阵 (catalog_node)、CSV 导入、requires_human_check、ProjectWorkspace 分包/前端路径
    ├── knowledge/       [M1]     # L0.5 知识与分块：Doc/DocVersion/DocChunk、internal/chunker/ (.md/.docx/.pdf 零 DB 纯拆章)、三层技能、升版 Outbox 事件
    ├── task-flow/       [M1]     # L1 任务与流程：WorkflowRev、可选 DeliveryBatch、L5 Task、internal/brief-builder.ts (TaskBrief 装配快照)、Outdated 标脏
    ├── dispatch/        [M2]     # L2 注册与调度：AgentRegistry (复用 runtime_nodes)、TaskDispatch 独占锁/fence、公平调度、30s 心跳 / 2m 超时(含启动宽限期)、显式 STOP、WSS 桥接
    ├── review/          [M2]     # L2 评审与签批：确定性门禁结果核验、AIReviewRecord (隔离只读新会话 + 最多自动返工 2 次)、AcceptanceDecision (HUMAN_ONLY)
    ├── chat/            [M1]     # L3 对话编排：右侧停靠「问 Agent」流式 SSE、上下文装配、ASK 提案卡片
    ├── quality-release/ [M3]     # L3 质量与发布：测试场景↔缺陷任务自动回流、分环境发布门禁与手工回滚台账
    └── read-models/     [M1]     # 【专门只读聚合视图】仅承载跨表 SELECT JOIN 的列表/汇总查询（如「我的任务 / 等你处理」），严禁任何写库语句！
```

### 2.3 模块内部目录规范（务实清晰，不搞形式主义）

```text
orbyt-modules/<domain>/
├── index.ts          # 【强制 · 唯一对外出口】只导出允许其他模块调用的服务方法与事件常量
├── routes.ts         # 【强制 · 接口层】Hono 路由 + @orbyt/contracts 入参校验 + 四级策略网关 + trace_id 注入（绝不写复杂业务与 SQL）
├── service.ts        # 【强制 · 编排层】业务规则、状态跃迁校验、ACID 事务协调、写 Outbox 瘦事件
├── repo.ts           # 【强制 · 写表归属层】仅读写本模块归属的 Drizzle 表，支持透传事务句柄 tx
├── internal/         # 【按需创建】仅当单文件 > ~300 行或存在独立纯算法（如 chunker/、brief-builder.ts）时才拆分，对外不可见
└── __tests__/        # 【就近测试】80% Small 纯逻辑单测 + 15% Medium 实库集成测试
```

### 2.4 核心数据库表写入归属权总表（1 表仅 1 主人，防跨模块乱写）

| 数据库表（`0089+` 增量与既有复用表） | 唯一写入归属模块 (`Owner`) | 其他模块如需修改怎么办？ |
| --- | --- | --- |
| `command_outbox` / `command_outbox_dlq` / `command_receipts` / `audit_logs` | `platform/repo.ts` | 调用 `platform/index.ts` 的 `enqueueOutboxEvent(tx, ...)` / `recordReceipt(tx, ...)` |
| `project_workspaces` / `catalog_nodes` | `catalog/repo.ts` | 调用 `catalog/index.ts` |
| `library_documents` / `doc_versions` / `doc_chunks` / `skills` | `knowledge/repo.ts` | 调用 `knowledge/index.ts` |
| `workflow_revisions` / `delivery_batches` / `tasks` | `task-flow/repo.ts` | 调用 `task-flow/index.ts`（如 `createTask`、`completeTask`、`requeueForRework`、`markFailed`） |
| `runtime_nodes`（即 `AgentRegistry`）/ `task_dispatches` / `task_dispatch_events`（按月分区） | `dispatch/repo.ts` | 调用 `dispatch/index.ts` 或发 `task.queued` 事件由 `dispatch` 消费 |
| `review_evidence`（即 `AIReviewRecord`）/ `acceptance_decisions` | `review/repo.ts` | 调用 `review/index.ts` 或发 `dispatch.completed` 事件由 `review` 消费 |
| `test_cases` / `test_runs` / `release_records` | `quality-release/repo.ts` | 调用 `quality-release/index.ts`（M3 启用） |
| `chat_threads` / `chat_messages` / `pending_actions` | `chat/repo.ts` | 调用 `chat/index.ts` |

*(注：继续冻结保护历史迁移 `0000`–`0088`；所有 `0089+` 新增业务表强制携带 `(workspace_id, project_id)` 复合索引。)*

---

## 3. 单向依赖方向与引用红线（Google Visibility + ADP）

### 3.1 包级 4 层单向 DAG（严禁向上指、严禁画圈）
1. **`apps/web`** → 仅允许依赖 `@orbyt/contracts`（严禁依赖 `apps/api` 或任何后端/调度/数据库包）。
2. **`apps/api`** → 可依赖 `@orbyt/contracts`、`@orbyt/protocol`、`@orbyt/workflow-engine`、`@orbyt/workspace-adapter`、`@orbyt/git-adapter`、`@orbyt/runtime-scheduler`、`@orbyt/chat-orchestrator`（严禁直接引用 `apps/web` 或 `apps/runtime-core` 源码）。
3. **`@orbyt/runtime-daemon`** → 可依赖 `@orbyt/protocol`、`@orbyt/workspace-adapter`（严禁依赖 `apps/api`、PostgreSQL 或 Drizzle）。
4. **底层纯包（`contracts`、`protocol`、`workflow-engine`、`workspace-adapter`）** → 严禁引入 `drizzle-orm`、`pg`、`hono`、`react`，保证秒级纯函数单测。

### 3.2 控制面 8 模块单向分层与 3 大解环铁律

```text
L3 入口与外围协同 ：  chat                         |   quality-release (M3)
                        │                                    │
L2 执行与评审平级 ：  dispatch (注册/派发/STOP)     │   review (确定性检查核验 + AI评审 + 真人门禁)   [严禁互引！]
                        │                                    │
L1 核心任务编排   ：  task-flow (L5 Task / TaskBrief 装配 / 工作流版本 / 可选批次)
                        │                                    │
L0.5 基础主数据   ：  knowledge (文档/DocChunk/技能) ──▶ catalog (L1-L5 能力矩阵 / 工程分包)
                        │                                    │
L0 横切公共底座   ：  platform (RBAC / 策略网关 / 事务 / MinIO / Outbox / 追踪脱敏日志)
```

- **解环铁律 ①（`task-flow` L1 → `dispatch` L2）**：`task-flow` 将任务设为 `Queued` 时**绝不** `import dispatch`，只在同事务写 Outbox 事件 `task.queued`；由 `dispatch` 消费并查 `AgentRegistry` 空闲槽位抢锁。
- **解环铁律 ②（`dispatch` L2 ↔ `review` L2）**：两者平级**严禁互相 `import`**！`dispatch` 执行并跑完端侧确定性校验后，发 Outbox 事件 `dispatch.completed`（带 `taskId`、`dispatchId`、`diffSha256`、`deterministicCheckPassed`）；`review` 订阅事件启动只读 AI 评审，评完后**单向往下调用** `task-flow/index.ts` 的 `completeTask` / `requeueForRework` / `markFailed`。
- **解环铁律 ③（`knowledge` L0.5 → `task-flow` L1）**：文档升版时 `knowledge` **绝不**向上 `import task-flow`，只发 `doc.version_published` 事件，由 `task-flow` 订阅并给关联的未完成任务打 `Outdated` 警示。
- **读写分治（轻量 CQRS）**：任何业务写操作必须走目标模块 `index.ts`；仅 `orbyt-modules/read-models/` 允许为了列表分页与工作台汇总做跨表只读 `SELECT JOIN`（严禁夹带任何写操作）。

---

## 4. 5 种通信方式、Google AIP 规范与防坑机制

### 4.1 五种通道适用边界

| 通道 | 适用边界 | 强制规范 |
| --- | --- | --- |
| **① 进程内同步调用** | `orbyt-modules/` 内部**上层调下层**且需强一致/即时返回 | 仅通过对方 `index.ts` 调用；支持透传 Drizzle 事务 `tx` 保证多模块动作原子提交 |
| **② 事务 Outbox 瘦事件** | 下层/平级解环 + 异步拆章等耗时旁路 | 与写库**同事务写 `command_outbox`**；载荷**只带主键 + 版本/`fence` + SHA-256**（禁塞大正文）；事件名统一 `域.过去式动作`；消费必须按 `event_id` 幂等；失败走 **指数退避带随机抖动（Exponential Backoff + Jitter）**，超过 `max_attempts`（默认 5 次）自动移入 **`command_outbox_dlq`（死信表）**并告警，绝不阻塞健康事件 |
| **③ REST JSON + SSE** | 浏览器 `apps/web` ↔ 公网 `apps/api` | 所有增删改查走 REST `/api/orbyt/v2/...`；大管家流式回答与状态刷新走 **SSE**（天然穿透 `frps/frpc` 与代理并自动重连）；全部入参出参由 `@orbyt/contracts` Zod 强校验 |
| **④ 主动出站 WSS 帧** | 公网 `apps/api` ↔ 端侧 `@orbyt/runtime-daemon` | 复用 `@orbyt/protocol` v2：`REGISTER`、`HEARTBEAT`(30s)、`START`、**`STOP`/`STOP_ACK`**、`EVENT(dispatch_id, seq)`、`RESULT`；**WSS 只传轻量控制帧**，大 Diff 包与文件产物走独立受控 HTTPS 接口（校验 SHA-256）直落自建 MinIO，绝不挤占心跳通道 |
| **⑤ 本机回环 IPC** | 端侧 Daemon ↔ 无头 `apps/runtime-core` | 仅监听 `127.0.0.1`；启动前剥离控制面 Token 与宿主敏感环境变量；按独立进程组（PGID）运行以支持 `STOP` 与硬超时干净强杀 |

### 4.2 REST 接口遵循 Google AIP 关键规范（防 AI 乱造风格各异的接口）
1. **资源命名与自定义动作（AIP-136）**：
   - 标准 CRUD 一律使用**复数名词资源路径**：`GET/POST /api/orbyt/v2/projects/{projectId}/tasks`、`GET/PATCH /api/orbyt/v2/tasks/{taskId}`；
   - 状态跃迁与非 CRUD 业务动作统一使用 **`:verb` 冒号后缀**：
     - `POST /api/orbyt/v2/tasks/{taskId}:retry`（失败重派）
     - `POST /api/orbyt/v2/tasks/{taskId}:approve` / `:reject`（`HUMAN_ONLY` 签批/打回）
     - `POST /api/orbyt/v2/tasks/{taskId}:cancel`（取消并下发 `STOP`）
     - `POST /api/orbyt/v2/docs/{docId}:rechunk`（重新触发拆章）
2. **游标分页（AIP-158）**：所有列表接口统一接收 `pageSize`（默认 20，上限 100）与 `pageToken`（不透明游标），返回 `{ items, nextPageToken }`，禁止在流水表与任务池使用大 `OFFSET`。
3. **长耗时操作 LRO（AIP-151）**：大 PRD 上传触发拆章、发起任务派发、批量 CSV 导入等耗时动作，HTTP 接口**立刻返回 `202 Accepted` + 操作状态句柄（`operationId` / `status`）**，通过 SSE 推送进度或按 ID 查询，绝不让 HTTP 连接傻等数分钟超时。
4. **统一响应/错误信封与写幂等**：
   - 失败统一返回 `{ ok: false, error: { code, message, retryable, traceId, details? } }`，明确区分 `400 VALIDATION_ERROR`、`403 HUMAN_ONLY_REQUIRED`、`409 STALE_FENCE`、`429 QUOTA_EXCEEDED`；
   - 所有创建/动作类 `POST` 支持 `Idempotency-Key` 请求头落 `command_receipts`，防前端连点或弱网重试建双单。

### 4.3 三项 Google 审计补强的核心运行时防坑规则
1. **确定性校验门禁先于 AI 独立评审（防 LLM 漏看编译/单测错误）**：
   - 端侧代码类 L5 任务完成后，**先执行项目配置的确定性检验命令**（如 `typecheck` / `lint` / 单元测试，可按 `ProjectWorkspace` 配置）；
   - 只要确定性检查未通过，直接带报错日志退回返工（计入返工次数），**绝不浪费 Token 调 AI 评审**；只有确定性门禁全绿，才把「Diff + 门禁通过摘要」交给全新只读隔离 AI 会话做逻辑与安全审查。
2. **本地代码任务统一要求本地 `git init` + `git worktree` 隔离**：
   - 前期无需连 GitHub，但明确要求本地代码目录已执行本地 `git init`（0.1 秒、零成本）；所有代码执行与重派统一运行在隔离 `git worktree` / 独立分支下，直接复用标准 `git diff` 并彻底根治复活旧进程写脏代码，**砍掉脆弱的无 Git 普通目录自研 Diff 代码**；无仓 PRD 文档任务继续走私有隔离 `.task` 目录。
3. **控制面重启恢复宽限期（防个人主机 `frpc` 重启引发全员误杀风暴）**：
   - 控制面启动后对 `2 分钟无心跳超时巡检` 设 **2–3 分钟恢复宽限期（Startup Grace Period）**；
   - 端侧 Daemon 发现 WSS 断连采用 **指数退避带抖动（1s → 2s → 4s … 上限 30s + 随机抖动）** 自动重连并重新握手报活，绝不会因为个人主机重启 1 次把正在干活的全员 Worker 全判失联并误发 `STOP`。

---

## 5. 前端 `apps/web` 极简壳工程结构与人机零冲突分层

### 5.1 目录结构（Feature-First + 与老业务完全断耦）

```text
apps/web/src/
├── routes/                   # 【薄路由壳】TanStack Router 仅做登录鉴权守卫与页面挂载，不写复杂业务逻辑
├── components/ui/            # 【原子设计系统】直接复用既有 shadcn/ui (Button/Dialog/Table/Tabs 等无业务组件)
├── (原有 50+ Kaneo/v1 目录)   # 【兼容冻结区】老业务组件全部冻结，新壳严禁 import；仅对旧 legacy 项目留兼容入口，M2 后下线
├── shared/                   # 【新壳共享内核】
│   ├── api-client.ts         # 统一 REST 客户端（自动带鉴权、Idempotency-Key、traceId 提取与统一错误提示）
│   ├── sse-client.ts         # 统一 SSE 实时推送与断线重连（按事件触发对应 TanStack Query invalidate）
│   └── shell-layout/         # 极简三栏框架（顶栏 / 左常驻 L1-L5 目录树 / 主区 / 右可折叠「问 Agent」栏）
└── features/                 # 【7 大功能切片 — 与新 PRD 1:1 对应，按 M1–M3 按需创建】
    ├── my-tasks/        [M1] # 我的任务 / 等你处理（登录后默认首页）
    ├── catalog-matrix/  [M1] # L1-L5 能力矩阵、CSV 导入、requires_human_check 与工程分包配置
    ├── knowledge-docs/  [M1] # 知识库、大 PRD 上传、DocChunk 章节分块浏览与三层技能
    ├── task-delivery/   [M1] # L5 任务详情、TaskBrief、1:N 派发记录、确定性门禁与 AI 评审证据、门禁签批
    ├── runtime-agents/  [M2] # AgentRegistry 注册状态、在线槽位、30s 心跳与本地端接入状态
    ├── agent-chat/      [M1] # 右侧停靠「问 Agent」流式对话与 ASK 提案卡片
    └── quality-release/ [M3] # 测试场景↔缺陷回流与分环境发布门禁台账
```

### 5.2 功能切片内部分层（天然映射「Codex CLI + UI 子代理」分工）

```text
features/<feature>/
├── index.ts          # 唯一对外出口（严禁跨入其他 feature 内部文件！）
├── api.ts            # 【Codex CLI 负责】调用 shared/api-client + 严格使用 @orbyt/contracts 类型与 Schema
├── hooks.ts          # 【Codex CLI 负责】TanStack Query (Server State) + 与 SSE 事件联动刷新
├── components/       # 【UI 子代理负责】纯展示与交互组件：只收 props / 调 hooks，严禁直接写 fetch() 或硬编码状态字符串！
└── <Page>.tsx        # 【UI 子代理负责】页面布局、视觉层次、交互细节与动效
```

- **状态分家铁律**：所有来自后端的数据一律归 **TanStack Query** 托管（严禁抄进全局 Zustand/Redux Store）；只有纯界面态（侧栏展开、右侧对话折叠、选中节点 ID）放轻量 UI Store 或 URL Query 参数。

---

## 6. Google SRE 可观测性、配置安全、测试金字塔与备份（PRR 清单）

1. **全链路追踪号（`trace_id`）与脱敏结构化日志**：
   - 每个浏览器请求在入口生成或透传 `X-Trace-Id`（UUIDv7），沿 **`API → DB Outbox (payload.traceId) → WSS 帧 → Daemon → Rust Core → AI 评审`** 全程透传；
   - 后端与端侧统一输出 **结构化 JSON 日志**（必含 `ts / level / traceId / module / projectId / taskId / dispatchId / fence`）；
   - 日志序列化层内置强制脱敏规则，自动屏蔽 `authorization / apiKey / token / secret / cookie / password` 字段，杜绝明文凭据落盘。
2. **启动配置 Fail-Fast 强校验与优雅停机（Graceful Shutdown）**：
   - `apps/api` 与 `@orbyt/runtime-daemon` 启动第一行即用 Zod 校验全部必需环境变量（DB URL、MinIO 端点与桶、加密主密钥、心跳/宽限期参数），缺失或格式错误**立即退出并打印缺项**；
   - 收到 `SIGTERM` / `SIGINT` 时：控制面先停接新请求、等待在途 HTTP/事务（上限 15 秒）提交完毕再退出；端侧 Daemon 主动向控制面上报 `draining` 状态并等待当前安全检查点或上报挂起，减少发版误伤。
3. **测试金字塔与「内存 Fake 优于脆 Mock」（*Software Engineering at Google*）**：
   - **80% Small Tests（毫秒级单测）**：覆盖 `@orbyt/contracts`、`@orbyt/workflow-engine`、`@orbyt/workspace-adapter`、`knowledge/internal/chunker`、状态流转与 `TaskBrief` 装配纯逻辑；
   - **15% Medium Tests（本地实库集成测）**：连真实隔离 PostgreSQL 验证并发抢锁、`fence` 拒写、Outbox 幂等与 DLQ、四级策略网关与 `HUMAN_ONLY`；对外依赖（MinIO、外部 LLM API）优先编写可复用 **内存 Fake 实现（`InMemoryObjectStore`、`FakeLlmClient`）**，严禁滥用满屏 `vi.mock()` 制造虚假绿灯；
   - **5% Large Tests（端到端闭环验证）**：覆盖真实无头 Codeg + 本地 `git worktree` + 浏览器核心路径。
4. **个人主机 PG + 自建 MinIO 备份与恢复底线（SRE PRR）**：
   - M1 上线公网内测前必须落盘备份脚本：每日定时执行 **`pg_dump --format=custom`** 与 **MinIO `mc mirror`** 同步至独立异地云盘/对象存储冷备（至少保留 14 天滚动快照），并每月至少抽检演练一次恢复到临时库验证可用，防止个人主机硬盘损坏导致全部 PRD 与账本归零。

---

## 7. 防开发跑偏的自动化“架构护栏”与派发契约卡

### 7.1 自动化依赖门禁（`pnpm run check:arch` · 基于 `dependency-cruiser`）

M1 启动代码阶段首周即在仓库根目录落地 `.dependency-cruiser.cjs`，作为提交与合入必跑门禁（任何一条违规直接非零退出）：

| 规则 ID | 拦截内容（机器强制执行，不靠自觉） |
| --- | --- |
| `no-circular` | 全仓 `packages/`、`orbyt-modules/`、`apps/web/src/features/` **零循环依赖** |
| `apps-no-cross-import` | `apps/web` 与 `apps/api` 严禁互相直接 `import` 源码 |
| `pure-packages-no-infra` | `contracts` / `protocol` / `workflow-engine` / `workspace-adapter` 严禁引入 `drizzle-orm`、`pg`、`hono`、`react` |
| `module-facade-only` | `orbyt-modules/<A>` 严禁引入 `orbyt-modules/<B>/(routes\|service\|repo\|internal)/*`，必须且只能经 `orbyt-modules/<B>/index.ts` |
| `module-layer-direction` | 严格禁止下层引入上层（`platform → *`、`catalog → knowledge/task-flow/*`、`knowledge → task-flow/*`、`task-flow → dispatch/review/chat/*`、`dispatch ↔ review` 互引） |
| `read-models-readonly` | 业务模块严禁从 `read-models/` 导入写函数；`read-models/` 仅允许被 `routes.ts` 或 `chat` 只读消费 |
| `web-feature-isolation` | `apps/web/src/features/<A>` 严禁引入旧老业务目录（如 `components/kanban-board`、`components/v2`），严禁跨入其他 `features/<B>` 内部文件 |
| `web-components-no-fetch` | `apps/web/src/features/*/components/**` 严禁直接调用全局 `fetch` 或引入 `shared/api-client`，必须经本 feature 的 `hooks.ts` 消费数据 |

### 7.2 永久不删的 6 条核心不变量回归红线
1. **并发抢锁不双派**：两路调度同时抢同一条 `Queued` 任务，数据库部分唯一索引确保仅 1 路拿到租约与 `fence=1`。
2. **过期 `fence` 必拒写**：旧 `fence=1` 在重派 `fence=2` 后迟到上报，接口必返回 `409 STALE_FENCE` 且不改任务状态。
3. **复活旧端必发 `STOP`**：超时重派后旧 Worker 重连握手，控制面第一时间下发 `STOP(dispatch_id, fence=1)`。
4. **分层权限拦截**：`requires_human_check=true` 的 L5 任务及宏观 Gate 1 / Gate 2 / 发布拒绝 Agent、API Key 与伪冒会话（必返 `403 HUMAN_ONLY_REQUIRED`）。
5. **确定性门禁 + AI 返工熔断**：确定性检查未通过绝不调 AI 评审；AI 评审连续打回达上限 **2 次**（第 3 轮仍未通过）必自动转 `Failed`。
6. **版本不可变与升版警示**：文档升版后旧 `DocChunk` 必标 `stale`、引用旧版的未完成任务必标 `Outdated`，打回换版后旧 `AIReviewRecord` / `AcceptanceDecision` 必失效。

### 7.3 开工前 5 栏派发契约卡模板（绑定 [AGENTS.md](../../../AGENTS.md) 协作纪律）

> 每次启动需求开发前（无论是人写还是派发 Codex CLI / UI 子代理），必须先填齐下表再动代码：
>
> ```markdown
> ### 任务派发契约卡
> 1. **归属模块与修改路径白名单**：仅允许修改 `<如 packages/contracts/**, apps/api/src/orbyt-modules/catalog/**>`
> 2. **先定契约（`@orbyt/contracts`）**：新增/变更的 Zod Schema、AIP 路径（复数资源 / `:verb`）、状态枚举与错误码
> 3. **数据归属与事件**：仅写本模块归属表 `<table_name>`；需发布的 Outbox 瘦事件 `<domain.action>`；需新增的只读聚合（若有）
> 4. **串行协作顺序**：① Codex CLI 落契约 → 后端模块 → 前端 `api.ts + hooks.ts` → 过门禁；② UI 子代理落前端 `components/ + Page`（严禁改 `api.ts/hooks.ts`）
> 5. **必过验收命令**：`pnpm run check:arch && pnpm run typecheck:ts && pnpm run test:ts && python3 docs/_tools/check_docs.py`
> ```

---

## 8. 配套可视化图表与文档链接

- **架构工程包与模块依赖图（Archify 3.3.5 交互图）**：[Orbyt架构工程包与模块依赖图.html](Orbyt架构工程包与模块依赖图.html)
- **上位 L1–L2 总体架构方案（v2）**：[Orbyt-目标总体技术架构设计方案.md](Orbyt-目标总体技术架构设计方案.md)
- **2026-12-10 全日对齐与评审纪要（v2）**：[2026-12-10-架构重构与新流程对齐讨论纪要.md](2026-12-10-架构重构与新流程对齐讨论纪要.md)
