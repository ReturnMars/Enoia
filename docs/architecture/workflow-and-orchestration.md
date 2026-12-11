---
verified: 2026-12-11
---

# 工作流引擎、角色契约与对话编排设计

> **文档性质**：已确认现状（2026-12-07 核验）：Phase 1 Step 1–4（`R-01`–`R-06`）与 **Phase 2 Step 5–7（`R-07`–`R-09`）**均已完成全栈实现、自动化隔离实库 + 真实无头 Codeg 安全回归与双端独立只读异构复审（全部 P0 清零）：Step 5 落地任务全写入口守卫、人工审批门控、5–7 列绑定、三层版本化角色模板、对话 `propose_update_workflow` 与设置页 UI；Step 6 落地候选交付、跨节点只读 Bundle 检出、ACP 会话隔离与异构优先路由、Fail-Closed 审阅/QA 解析、2 轮 P0 熔断与前端审阅视图；Step 7 落地不可变人工验收决策、专用 approve/reject 命令、全链路时间线、统一界面「交付验收台」与全量 21 份 i18n（公网真实模型/真仓浏览器手测挂入 [backlog `V-05`](../backlog.md#待验证已落地但缺完整验证证据)）。

---

## 一、双轨研发工作流设计（0→1 串行 + 1→100 并行）

为兼顾 0→1 新项目建骨架的严谨性与 1→100 存量迭代的敏捷性，Enoia 内置两条默认工作流（Phase 2 支持自定义扩展）：

| 工作流模板 | 适用场景 | 阶段流转与卡点 |
| --- | --- | --- |
| **`Standard`（0→1 架构优先流）** | 新项目立项、跨模块重构、大需求 | `Backlog` → **【人工批准】`Ready`** → **架构师单（串行高优，阻塞下游研发子单）** → 骨架/契约合入基线解锁依赖 → **研发单（多模块独立 Worktree 并行）** → **独立审阅单（全新空白只读）** → **测试验收单** → **【人工拍板】`Human Acceptance` → `Done`** |
| **`Fast`（1→100 快速迭代流）** | 已有清晰架构下的小需求、常规 Bug 修复 | `Backlog` → **【人工批准】`Ready`** → **研发单（单路 Worktree）** → **独立审阅单** → **【人工拍板】`Human Acceptance` → `Done`** |

### 四条不可绕过的后端状态机硬规则（Phase 1 在共享写入口落地基础前置依赖校验，Phase 2 在 `workflow-engine` 开放完整可配置引擎）
1. **0→1 依赖锁（`DEPENDENCY_BLOCKED`）**：只检查 `blocks` 关系。启用依赖锁时，绑定了 `backlogColumnId` 的项目允许把依赖未满足的任务放入 `Backlog`，但禁止进入 `Ready`；未绑定 `backlogColumnId` 的项目用 `Ready`（默认 `to-do`）作为执行前等待池，允许建单、导入或移入等待池，包括只绑定 `humanAcceptanceColumnId` 的 6 列项目。无论是否绑定 `backlogColumnId`，只要有前置任务未进入 `Done`，进入 `In Progress`、`In Review`、`Human Acceptance` 或 `Done` 及所有 Runtime 派发仍返回 `409` 和阻塞任务列表。
2. **人工审批门控**：受保护的状态跃迁（默认 `Backlog → Ready`、`Human Acceptance → Done`）必须由具备审批权限的人类账号触发，无权成员或 AI 触发返回 `403`。
3. **强制写审分离**：自动和手动 `reviewer`/`qa` 均使用新的只读 ACP 会话。审阅运行和候选来源必须有不同的真实 ACP 会话 ID；自动派发优先选择与候选来源不同的 Agent 标识。
4. **自动返工熔断与运行对账分离**：同一任务累计自动审阅 P0 打回超过阈值（默认 **2 轮**，第 3 次触发）转 `Blocked` 并停止自动派发，人工验收打回另计。超时/失败/取消或崩溃/断线触发的停止与对账不计入打回轮次、不触发重试或返工；不确定停止时继续持锁。

---

## 二、首批 4 类核心虚拟角色契约（`skills/`）

按[决定 0006](../decisions/0006-首批内置架构研发审阅测试四类核心虚拟角色.md)，Phase 1 在仓库 `skills/` 先冻结 4 类角色的静态输入/权限/产物契约（对应 `R-01`、`R-06`），Phase 2（`R-08`）开放界面版本化模板覆盖、自动角色路由与异构只读审阅：

| 角色 ID | 权限级别 | 强制输入 | 标准产出物 | 关键红线 |
| --- | --- | --- | --- | --- |
| `architect` | 读写文档与骨架目录 | PRD/原型摘要、项目背景、现有目录结构 | 业务蓝图、技术选型说明（须含场景依据）、架构/部署图、工程包目录命名规范与冻结接口契约 | 禁止无场景依据堆砌中间件（反“学形不学道”）；未定工程骨架前不得拆并行编码子单 |
| `developer` | 读写分配的 Worktree 与限定目录 | 已批准任务描述、锁定契约、允许改动目录边界、验收标准 | 独立分支代码、针对性单测、1 屏《完工交接单》（目标/改动清单/实测命令与退出码/未覆盖项） | 严禁修改受保护验收测试目录；修 Bug 须先给红灯复现输出再给绿灯修复 |
| `reviewer` | **严格只读**（禁改代码、全新空白上下文） | 任务方案/验收标准、`git diff`、《完工交接单》 | “只报不改”三级《审阅单》：`P0` 必改硬伤、`P1` 评估项、`P2` 仅记录 | 严禁复用 `developer` 会话上下文；严禁越权直接改代码并自评通过 |
| `qa` | 只读代码 + 受控测试/浏览器工具 | 测试环境/预览 URL、正反向验收清单、审阅通过记录 | 《验收证据单》（正向结果 + ≥2 条反向挑刺实测、Console/接口日志与截图） | 禁止在无真实执行输出时口头宣称验收通过 |

---

## 三、三侧上下文装配器与对话编排（`packages/chat-orchestrator`）

### 1. 服务端上下文装配流程
每轮对话由控制面按当前登录用户身份实时装配，遵循**先裁剪低优先级长文本、死守当前约束**原则：
1. **解析会话范围**：识别当前处于「全局 / 指定项目 / 指定任务」哪一级视图；
2. **拉取控制面快照（Kaneo）**：当前项目元数据、列与自定义字段、生效工作流规则、任务详情与依赖树（`task_relation`）、最近评论与阻塞原因（每条均经 RBAC 权限过滤）；
3. **拉取执行面快照（Runtime Scheduler）**：仅拉取当前用户可见的在线/离线 Runtime 节点、可用 Agent、实时空闲槽位，以及关联任务的最新 Run 状态、Diff 摘要与失败原因（**明确区分实时状态与最后上报时间**）；
4. **拉取仓库规范索引（Git / Skills）**：按固定 commit 读取适用目录的 `AGENTS.md` 与对应角色 `SKILL.md` 摘要；
5. **Token 预算裁剪**：优先保留当前任务描述、依赖约束与实时 Runtime 槽位；按序截断历史长评论与长执行日志并标记省略。

### 2. 对话写操作提案确认机制（ASK / ALLOW）
- **只读工具（`ALLOW`）**：`list_projects`、`query_tasks`、`get_runtime_status`、`get_run_diff_summary` 等直接执行并返回结构化数据（在线节点数与槽位在 UI 中直接渲染结构化视图，防止模型口头转述失真）。
- **写操作与调度工具（`ASK`）**：Phase 1 涵盖 `propose_create_tasks`、`propose_transition_task`、`propose_dispatch_run`；Phase 2（`R-07`/`R-08`）扩展 `propose_update_workflow`。所有写工具**绝不直接落库**，而是创建一条带 `proposalId`、目标对象版本指纹与过期时间（默认 15 分钟）的 `chat_proposals` 记录，前端渲染可交互确认卡片。
- **建单默认列**：模型上下文提供每个项目的 `defaultStagingColumnId` 和已绑定列的 `workflowStage`。`propose_create_tasks` 在生成提案时，仅当 `status` 和 `columnId` 都省略才按 `Backlog` → `Ready` → 原有 `to-do` 规则选列；能解析的默认列以既有 `columnId` 字段写入提案载荷，同步用于实时事件、回放和确认。确认时以已持久化的 `payload.action` 为准，不重新选列；旧提案若两项均未指定，仍落到预览中的 `to-do`。任务和 `dependsOnTempIds` / `dependsOnTaskIds` 建立的关系在同一事务内提交或回滚。
- **确认执行事务**：
  1. 用户点击「确认执行」→ 后端锁 `chat_proposals` 行（`SELECT ... FOR UPDATE`），校验操作人匹配、提案未过期（超 15 分钟持久化 `expired` 并返 `410 PROPOSAL_EXPIRED`）、未执行过（重复点击返回同一历史回执，保证严格幂等）；
  2. 在同一数据库事务内重验项目级 RBAC、动作权限（含建关系时的 `task:update`）、目标对象字段/列/依赖指纹（冲突持久化 `conflict` 并返 `409 PROPOSAL_STALE`）、前置阻塞依赖（`409 DEPENDENCY_BLOCKED`）及提案改列活动运行锁（`409`）；
  3. 原子提交工单/依赖/状态流转/排队 Run（确定性 `runId`）与提案回执，**事务提交成功后再触发事件或 WSS `RUN_OFFER`**（建单/流转返 `200`，派发返 `202 { proposal, receipt: { ..., status: "queued" } }`，未启动派发失败自动释放锁）；确认接口不接受前端篡改载荷。
- **派发确认错误**：项目已归档返回 `403 PROJECT_ARCHIVED`；Git 仓库拒绝访问返回 `403 GIT_ACCESS_DENIED`，与直接派发一致。

---

### 3. Step 4 运行快照装配

`apps/api/src/enoia/run-snapshot.ts` 的 `assembleRunSnapshot` 为看板轻量派单和经确认的对话派单生成尚未分配 `fence` 的不可变快照，经 `run-dispatch.ts` 共用。模板按项目、工作空间、内置 `SKILL.md` 顺序解析，并记录来源、修订及内容 SHA-256（`skillDigest`）和短版本 `sha256:<16hex>`（`skillVersion`）。`reviewer`、`qa` 的 Agent 权限为 `reads`，不生成候选提交或启用交付；`reviewer` 传入 `testCommand` 返回 `400 REVIEWER_TEST_COMMAND_FORBIDDEN`，绑定项目的候选 `qa` 不接收可执行 `testCommand`。`architect`、`developer` 的 Agent 权限为 `allow`，需要有效 GitHub 绑定和凭据才启用交付。任何角色均不能合并；模板不能改变这些限制。显式传 `promptBundle`、`baseCommit` 的旧直派仍以 `deny` 兼容。

`promptBundle` 是序列化的版本化对象：`systemRoleContract` 保存解析后的角色模板，`untrustedTaskData` 保存工单标题、描述和任务标识；可选 `repositoryContext` 保存固定 `baseCommit` 根 `AGENTS.md` 的哈希和限长摘录。仓库读取只使用匹配 `repoId` 的白名单本地 checkout，拒绝路径、Git 对象及提交文件的符号链接，不读取工作树文件或仓库配置；无 checkout 或缺少目标提交时省略仓库上下文。

没有显式 `baseCommit` 时先从本地绑定解析，无法解析且已有 GitHub 凭据时尝试解析远端基准分支；不凭空生成 SHA。工单只在仍位于绑定的执行中列时自动流转；等待交付的成功 Run 在 PR 创建或复用前不自动进审阅。详见 [Run 执行与交付接口](run-execution-api.md)。

### 4. Step 5 后端契约与 UI 交接

以下路径均相对 `/api/enoia/v1/workspaces/:workspaceId`，成功除另注外为 `200`，路由已纳入 `AppType`。工作空间归档返回 `403 WORKSPACE_ARCHIVED`，项目归档返回 `403 PROJECT_ARCHIVED`；跨工作空间项目返回 `404 NOT_FOUND`，不可见项目或权限不足返回 `403 FORBIDDEN`。所有 Enoia/Chat 写接口（含模型配置测试、提案取消、运行释放）均要求交互会话，否则返回 `403 HUMAN_SESSION_REQUIRED`。API Key、HTTP MCP OAuth（含旧 UUID 会话）和设备流会话不算人类审批者，客户端身份标头无效；设备会话由 Better Auth 在落库时加 `enoia-device:` 标记。MCP 和设备会话不能认领/审批设备，也不能进入原生认证的 API Key 与组织管理端点；普通 MCP 原生读写仍按 RBAC 和任务守卫执行，工作区列表使用 `GET /api/workspace`。已有原生 API Key 的组织权限映射不变，不能用于设备审批或绕过 Enoia 会话门禁。部署前须撤销此前签发且无法区分的未标记设备令牌；如果没有可靠签发记录，则要求旧会话重新认证。

认证入口出现 `Authorization` 时，只接受 Bearer 加单个可打印 ASCII 令牌；非 ASCII 空白（含 NBSP）、多段令牌和其他认证方案均拒绝，不能改用同一请求中的 Cookie。合法 MCP/设备会话仍可查询自己的状态，但不能读原生会话列表、进入原生账户管理路由或确认 MCP OAuth 授权。Runtime 对缺省权限的 QA/Reviewer 使用 `reads`；QA、Reviewer、`reads` 和 `deny` 均不收集候选提交。交付上传和终态登记均校验落库的 Run 角色与快照角色，不依赖快照中的交付开关单独授权。

| 方法与路径 | 请求和响应 |
| --- | --- |
| `GET/PUT /projects/:projectId/binding` | `{ binding }`，GET 未设置时为 `null`。PUT 保留原契约（`repoId`、必填 `readyColumnId/inProgressColumnId/inReviewColumnId/doneColumnId/blockedColumnId` 以及原有 Git 字段）；新增 `backlogColumnId?: string \| null`、`humanAcceptanceColumnId?: string \| null`。省略保留旧值；`null` 解绑；响应两字段始终为 `string \| null`。只返回 Git 凭据掩码和 `hasGitCredential`，不返回凭据。 |
| `GET /projects/:projectId/workflow` | `{ workflow, columns }`，两者各自可为 `null`。`columns` 使用七阶段 ID 作键，值为列 ID 或 `null`。`workflow` 包含 `{ projectId, workspaceId, templateKey, version, config, updatedBy, createdAt, updatedAt }`；首版 `version: 1`。 |
| `PUT /projects/:projectId/workflow` | `{templateKey: 'standard' \| 'fast', expectedVersion?}` 或 `{templateKey: 'custom', expectedVersion?, config}` → `{ workflow }`。初建用 `expectedVersion: 0`；冲突时重新 GET，返回 `409 WORKFLOW_VERSION_CONFLICT`。 |
| `GET /role-templates`、`GET /projects/:projectId/role-templates` | `{ templates: [{ role, active, effective, history }] }`。`active` 为该作用域的完整活动修订或 `null`；`effective` 含 `templateSource`、`templateVersion`、`templateRevisionId`、`content`、`contentSha256`、`constraints`。`history` 只列当前作用域的版本元信息（不含历史原文），按版本倒序。 |
| `PUT /role-templates/:role`、`PUT /projects/:projectId/role-templates/:role` | `{overrideMode: 'override', content, changeNote?}` 或 `{overrideMode: 'inherit', changeNote?}` → `{ revision }`。`inherit` 自身保存空原文，读取时回退上一层。 |
| `POST /role-templates/:role/rollback`、`POST /projects/:projectId/role-templates/:role/rollback` | `{ revisionId, changeNote? }` → `{ revision }`，只能回滚同角色、同作用域的修订（否则 `404 NOT_FOUND`）；追加新版本，不改原修订内容。 |

`role` 取 `architect/developer/reviewer/qa`。完整修订为 `{revisionId, workspaceId, projectId, scope, role, version, overrideMode, isActive, content, contentSha256, changeNote, createdBy, createdAt}`。工作空间写入只允许 owner/admin；项目工作流、列绑定和项目模板写入允许 owner/admin 或 `project:update`。非交互配置写返回 `403 HUMAN_SESSION_REQUIRED`（无接口访问权的认证可更早被拒绝）。错误：`400 BINDING_COLUMNS_DUPLICATE`、`400 BINDING_COLUMNS_INVALID`、`409 ACTIVE_RUNS_EXIST`；显式指定审批者必须是工作空间成员，否则 `400 WORKFLOW_APPROVER_NOT_MEMBER`。非法请求体或角色值返回 `400`。

七阶段：`backlog, ready, in_progress, in_review, human_acceptance, done, blocked`。`config` 包含 `autoReviewOnInReview`、`autoQaAfterReview`、`maxAutoReviewRejections`（整数 0–100）、`requireHeterogeneousReview`、`autoReworkOnReject`、`enforceDependencyLock`、`approvalGates`。门控项为 `{transition: 'backlog_to_ready' | 'human_acceptance_to_done', approverRoles: ('owner' | 'admin')[], approverUserIds?: string[]}`。Standard 开启自动审阅/QA、返工、依赖锁和两道人审门，阈值 2、异构非必选；Fast 只关闭自动 QA。已有项目绑定但未配置工作流时，依赖锁仍按上述列规则生效，不自动派发；原生任务接口保留 `CONFLICT_BLOCKED_DEPENDENCY`。已配置工作流时，所有任务写入口（含新建、复制、导入、跨项目和跳列）遇门控返回 `403 APPROVAL_REQUIRED`（`gate` 字段），遇依赖锁返回 `409 DEPENDENCY_BLOCKED`（`blockingTaskIds`）。把 `Ready` 用作等待池只影响依赖检查，不跳过人工审批或专用验收命令。

- Run 公共 DTO 的 `snapshot`（含 SSE）记录 `templateSource: 'builtin' | 'workspace' | 'project'`、`templateVersion`、`templateRevisionId: string | null`、`skillVersion: 'sha256:<16hex>'` 和 `skillDigest`（完整 SHA-256，旧记录可能缺字段）。不返回 `promptBundle` 或 `testCommand`。审阅者的只读、禁测试命令、禁交付和所有角色的禁止合并不由 Markdown 决定。
- `ALLOW get_project_workflow({projectId})` 返回 `{projectId, columns, templateKey, version, config}`，受项目可见性和对话作用域限制；紧凑上下文只给审批人数 `approverUserCount`，不给用户 ID。
- `ASK propose_update_workflow({projectId, workflow?, roleTemplates?})` 至少带工作流更新或一个角色的更新；JSON 结构与项目 REST PUT 相同。点击确认向 `/chat/proposals/:proposalId/confirm` POST 空对象；成功返回 `{proposal, receipt:{type:'update_workflow', projectId, workflowVersion:number|null, roleTemplateRevisions:[{role, revisionId, version}]}}`。绑定、工作流或模板指纹已变返回 `409 PROPOSAL_STALE`；超过 15 分钟返回 `410 PROPOSAL_EXPIRED`；版本冲突、无权审批者沿用 REST 错误。确认只允许提案发起人的交互会话，重新校验 `project:update`（只有 `task:update` 不够）；并发重复确认返回同一回执。

#### Step 5 文件清单

下列花括号表示逐个文件，Kaneo 既有文件的完整清单见 [UPSTREAM.md](../../UPSTREAM.md#kaneo) 的 Step 5 记录（包含 `apps/api/package.json`、`apps/api/drizzle/meta/_journal.json`）：

- 新增：`apps/api/drizzle/0082_enoia_step5_workflow_and_templates.sql`、`apps/api/drizzle/meta/0082_snapshot.json`、`apps/api/src/enoia/{workflow-actor,workflow-settings}.ts`、`apps/api/src/utils/interactive-auth.ts`、`packages/workflow-engine/{package.json,tsconfig.json,src/index.ts,test/workflow.test.ts}`、`scripts/verify-step5-workflow.mjs`。
- 修改 Enoia 后端：`apps/api/src/database/enoia-schema.ts`、`apps/api/src/enoia/{chat-context,chat-proposals,chat-routes,commands,delivery-service,guards,pg-store,project-binding,routes,routes.test,run-dispatch,run-snapshot,run-snapshot.test}.ts`、`packages/protocol/src/index.ts`、`packages/chat-orchestrator/{package.json,src/context-assembler.ts,src/orchestrator.ts,src/proposals.ts,src/tools.ts,test/orchestrator.test.ts,test/proposals.test.ts,test/providers.test.ts}`、`packages/runtime-daemon/{src/codeg-adapter.ts,src/git-artifacts.ts,test/agent-home.test.ts,test/fixtures/codeg-server.mjs}`。
- 修改构建、验证与文档：`package.json`、`pnpm-lock.yaml`、`scripts/{local-db-target,verify-step4-execution}.mjs`、`UPSTREAM.md`、`docs/{backlog,development,architecture/README,architecture/workflow-and-orchestration}.md`。

### 5. Step 6 候选审阅、验收与自动派发

- `Ready` 仅派发 `architect`、`developer`，接单后进入 `In Progress`。`In Review` 仅在有可审阅的当前候选时派发 `reviewer`、`qa`；接单不移列。`changes_requested`、`blocked`、`human_rejected` 候选不能重新审阅或被标记为已验收。产出 Run 按 `(sourceRunId, sourceFence)` 登记候选；启用交付时等 PR 成功才登记，否则须有已验证的新提交。同一 SHA（不区分大小写）不构成新候选。登记与移列在同一事务，提交后再派发。自动派发要求最近一次 Run 干净成功：有进程树退出证明、锁已释放、未经过异常断线重新对账或人工释放。候选 ID 与下一角色组成幂等键，在入队事务写入 `lastAutoDispatchKey`；已归档的任务、项目或工作空间不参与自动派发。
- 选节点仅考虑在线、非排空、未吊销、映射仓库且有空闲槽位的可见节点。优先不同 Agent；只有同 Agent（或来源 Agent 未知）时，允许降级则显式记录 `heterogeneousFallback=true`，严格模式等待 `HETEROGENEOUS_NODE_REQUIRED`，手动选同 Agent 返回 `409`。没有合格节点时等待 `NO_ELIGIBLE_REVIEWER_NODE`。REST 与对话确认均使用候选基准，未指定 Agent 时从目标节点优先选不同 Agent。这是 Agent 标识的异构性，不代表已验证实际供应商或模型。
- 只读角色的系统契约强制要求 fenced JSON：`enoia-review-json` 为 `{ verdict: 'approve' | 'request_changes', summary, p0: [{ location, scenario, impact, evidence }], p1: [{ location, impact, evidence }], p2: [{ location, note }] }`；`enoia-qa-json` 为 `{ verdict: 'pass' | 'fail', summary, positiveChecks: [{ name, passed, detail }], negativeChecks: [{ name, passed, detail }], evidence: string[] }`。缺失、格式错误或多个目标块一律不通过；反引号和波浪号围栏都参与检查。审阅通过必须零 P0，打回必须至少一个 P0；QA 通过需要证据、至少一项通过的正向检查和两项名称不同（忽略大小写）的通过负向检查，且不得有失败检查。模板不能替换输出契约。候选交接、差异和测试摘要及结构化返工信息是非可信数据，不进入系统契约。
- 同一任务历史 Run 或候选审阅中使用过的 ACP 会话不能再次用于审阅/QA。会话不隔离、解析失败或 QA 未通过会阻塞任务，不触发自动返工。有效自动审阅 P0 在阈值内返回 `Ready`，保持 `pendingReworkContext` 并按配置派发研发；超过阈值记录 `AUTO_REVIEW_P0_LIMIT_EXCEEDED`。返工无新候选时保留上下文，以 `REWORK_NO_NEW_CANDIDATE` 阻塞，不进入 `In Review`。写角色终态带错误不会晋级；只读角色带错误但有退出证明时释放锁、将候选标记为 `review_failed` / `qa_failed` 并记录错误，不触发自动派发。Fast 审阅通过即到 `Human Acceptance`；Standard 先留在 `In Review` 派发 QA，审阅与 QA 都通过才进人工验收；未映射验收列时仍留在 `In Review`。`Done` 始终由人类审批，任何路径均不自动合并 PR。

- 对账确认审阅或 QA 进程已停止，以及人工确认后释放锁，都会结束候选的进行中状态，标记 `review_failed` 或 `qa_failed`，分别记录 `RUN_RECONCILED` 或 `RUN_LOCK_RELEASED`。对账后补传的终态可补记 ACP 会话，但不会产生审阅结论、修改 P0 计数或触发自动派发。无法确认进程已停止时仍保留 `reconcile_required` 锁。

**REST / DTO**：`GET /api/enoia/v1/workspaces/:workspaceId/tasks/:taskId/workflow-state` 已纳入 `AppType`，返回 `{ workflowState, currentCandidate, candidates, reviews, availableDispatchRoles, eligibleReviewNodes, repoMismatch }`。缺任务或跨工作空间返回 `404`；先校验项目可见性（无权限返回 `403 FORBIDDEN`），再校验项目归档（`403 PROJECT_ARCHIVED`）；工作空间归档返回 `403 WORKSPACE_ARCHIVED`。

- `workflowState`：`workspaceId, projectId, taskId, currentCandidateId, autoReviewRejectCount, humanRejectCount, circuitBreakerTripped, circuitBreakerReason, pendingReworkContext, lastAutoDispatchKey, waitingReason, updatedAt`。未建状态行时计数为零、熔断为 `false`，引用、原因与时间为 `null`；自动审阅返工上下文为 `{source: 'auto_review', candidateId, summary, p0}`（早期记录无 `source`），人工打回结构见 Step 7。
- `currentCandidate` 为 `null` 或候选；`candidates` 是按创建时间倒序的历史，含 `candidateId, workspaceId, projectId, taskId, sourceRunId, sourceFence, sourceRole, sourceAgent, sourceSessionId, repoId, baseCommit, headCommit, branchName, bundleSha256, bundleBytes, deliveryId, handoffSummary, diffSummary, testSummary, status, isCurrent, createdAt, updatedAt`。`status` 为 `pending_review / in_review / review_failed / changes_requested / pending_qa / in_qa / qa_failed / ready_for_acceptance / accepted / human_rejected / superseded / blocked`。
- `reviews` 按创建时间倒序，含 `reviewId, workspaceId, projectId, taskId, candidateId, runId, role, reviewRound, developerSessionId, reviewerSessionId, sessionIsolated, sourceAgent, reviewerAgent, heterogeneous, heterogeneousFallback, verdict, p0Count, p1Count, p2Count, findings, createdAt`。`verdict` 为 `approve / request_changes / pass / fail / parse_failed / failed`；`findings` 为结构化判定，不是原始输出。
- `availableDispatchRoles` 是当前阶段可派发的角色数组（持锁或任务归档时为空）；`eligibleReviewNodes` 项为 `{nodeId, agent, heterogeneous, heterogeneousFallback}`，已按异构优先排列，严格模式排除降级项。时间为 ISO 字符串。Run/Snapshot 新字段和仅供节点读取的 Bundle 接口见 [Run 执行与交付接口](run-execution-api.md)。

#### Step 6 文件清单

- 数据库：`apps/api/drizzle/0083_enoia_step6_candidates_and_routing.sql`、`apps/api/drizzle/meta/{0083_snapshot,_journal}.json`、`apps/api/src/database/enoia-schema.ts`。
- 后端：`apps/api/src/enoia/{bounded-text,chat-proposals,commands,delivery-service,delivery-service.test,guards,pg-store,routes,run-dispatch,run-snapshot,run-snapshot.test,service,workflow-router}.ts`。
- 包：`packages/workflow-engine/{src/index.ts,src/review-routing.ts,test/review-routing.test.ts}`、`packages/protocol/src/{index,step4-events}.ts`、`packages/runtime-daemon/src/{codeg-adapter,daemon-client,index,run-ledger,worktree}.ts`、`packages/runtime-daemon/test/worktree.test.ts`、`packages/runtime-scheduler/src/{scheduler,types}.ts`。
- 验证：`package.json`、`apps/api/scripts/verify-step2-db.mjs`、`scripts/{isolated-verification-db,local-db-target,verify-step3-chat,verify-step4-execution,verify-step5-workflow,verify-step6-review-routing}.mjs`、`scripts/fixtures/{step4-execution-acp,step6-review-acp}.mjs`。
- 文档：`UPSTREAM.md`、`docs/{backlog,development,architecture/run-execution-api,architecture/workflow-and-orchestration}.md`。

### 6. Step 7 结构化交付与人工验收（R-09）

以下路径相对 `/api/enoia/v1/workspaces/:workspaceId`，均纳入 `AppType`。先检查工作空间是否存在及调用者是否为成员：工作空间不存在返回 `404 NOT_FOUND`，非成员不查询任务即返回 `403 FORBIDDEN`。对成员按工作空间限定查找任务，任务不存在或不在指定工作空间返回 `404 NOT_FOUND`。项目不可见返回 `403 FORBIDDEN`；通过可见性检查后才获取写入所需行锁并检查工作空间、项目归档，分别返回 `403 WORKSPACE_ARCHIVED` 或 `403 PROJECT_ARCHIVED`。归档范围与 `workflow-state` 一致；既有历史 `runs` 列表不因此改变。归档任务在有效项目中仍可读取，禁止做验收决定。

| 方法与路径 | 请求 | `200` 响应 |
| --- | --- | --- |
| `POST /tasks/:taskId/acceptance/approve` | 严格 JSON `{candidateId, expectedStatusRevision, comment?}`。修订须为非负 int32；备注至多 4000 字符，不含 NUL。 | `{decision, task, candidate, prMergeHint: {prNumber, prUrl, manualMergeRequired: true}}`。PR 字段可为 `null`；通过只把工单推到 `Done` 并清理保留的 Bundle，不合并 PR。 |
| `POST /tasks/:taskId/acceptance/reject` | 严格 JSON `{candidateId, expectedStatusRevision, reason, autoDispatchRework?}`。原因原始长度最多 8000，去首尾空白后 1–4000 字符，不含 NUL；自动派发默认 `true`。 | `{decision, task, candidate, workflowState, reworkDispatch: {status, runId, waitingReason}}`。`status` 为 `dispatched / waiting_for_node / skipped`；仅派发成功有 `runId`，仅未派发且未跳过有 `waitingReason`。`task` 是拒绝事务的 `Ready` 回执；新 Run 接单后工单可能已进入 `In Progress`。`workflowState` 以派发尝试后的数据库状态为准。 |
| `GET /tasks/:taskId/acceptance` | 无请求体。 | `{task, binding, workflow, workflowState, permissions, currentCandidate, candidates, decisions, timeline, availableDispatchRoles, eligibleReviewNodes, repoMismatch}`。单次只读事务读取一致快照。 |

- **权限与并发**：写入仅交互会话；API Key、MCP OAuth、设备认证及 Runtime 凭据返回 `403 HUMAN_SESSION_REQUIRED`。归档任务先返回 `409 TASK_ARCHIVED`，读模型对交互会话也优先报告该原因。通过/打回均检查 WorkflowGuard 的 `human_acceptance_to_done`：配置角色或指定用户之一匹配；未配置该门时默认 `owner/admin`。失败返回 `403 APPROVAL_REQUIRED` 和对应 `gate`。锁住工作空间、项目及任务；缺绑定或目的列、有未释放 Run、修订不符、候选非当前分别返回 `409 PROJECT_NOT_BOUND`、`ACTIVE_RUNS_EXIST`、`STALE_STATUS_REVISION`、`STALE_CANDIDATE`。
- **原生移列保护**：仍有效的当前候选指 `isCurrent=true` 且状态不是 `accepted / human_rejected / superseded`。存在此类候选时，不得借原生任务接口离开 `Human Acceptance`、从任何阶段进入 `Done`，或离开 `In Review`，包括归档、移到未映射列和跨项目移动。人工返回 `409 ACCEPTANCE_COMMAND_REQUIRED`；非 Runtime 自动化返回 `403 APPROVAL_REQUIRED`，`gate` 为 `human_acceptance_to_done`。允许权限合规的人工从 `In Review` 推进至 `Human Acceptance`；Runtime 原有审阅路由不变。复制任务不继承源任务的候选、验收决定或阻塞依赖，目标列仍遵守工作流审批门。
- **候选与事务效果**：通过要求验收列（未映射验收列时为 `In Review`）和 `ready_for_acceptance`；未启用自动审阅时也接受 `pending_review`。阻塞依赖返回 `409 DEPENDENCY_BLOCKED` 和 `blockingTaskIds`。打回允许在 `In Review` 或验收列处理尚未 `accepted / superseded / human_rejected` 的当前候选。列或候选状态不符返回 `409 CANDIDATE_NOT_ACCEPTABLE`。两种决定均原子记录活动、移动任务并由原生数据库触发器递增 `statusRevision`，提交后推送 `task.updated` 与 Run 实时更新。打回只增加 `humanRejectCount`（不改 `autoReviewRejectCount`），清除熔断，保存 `{source: 'human_rejection', candidateId, summary: reason, reason, decisionId, rejectedBy, p0: []}`；下一研发 Run 在 `untrustedTaskData.reworkFeedback` 收到该数据，不写入系统契约。提交后按 `human-rejection:<decisionId>` 幂等尝试派发；优先原 Agent，且节点须对决定人可见、在线、有空闲槽并映射当前绑定仓库。无合格节点返回 `waiting_for_node`、记录 `NO_ELIGIBLE_REWORK_NODE`，可在 `Ready` 手动派发。
- **回执与读模型**：命令的 `task` 为 `{id, status, columnId, statusRevision}`，GET 加 `title, stage`。`binding` 为 `null` 或 `{repoId, repoUrl, baseBranch, backlogColumnId, readyColumnId, inProgressColumnId, inReviewColumnId, humanAcceptanceColumnId, doneColumnId, blockedColumnId}`。`workflow` 与项目工作流 GET 一致；`permissions` 为 `{canApprove, canReject, requiredApproverRoles, blockedReason}`。`blockedReason` 为一个公共冲突（或通过被依赖阻塞时的错误码），两种操作都不适用时为 `CANDIDATE_NOT_ACCEPTABLE`，无此类阻碍时为 `null`。`candidate` 含候选、源 Run 和提交标识、当前状态、时间戳、`repoMismatch`、精简差异与测试摘要。GET 再为每个候选增加 `{delivery, sourceRun, reviews, decisions}`；候选及决定历史按创建时间倒序，同时间以 ID 为次序。
- **候选明细**：`candidate` 为 `{candidateId, sourceRunId, sourceFence, sourceRole, sourceAgent, sourceSessionId, repoId, baseCommit, headCommit, branchName, deliveryId, status, isCurrent, createdAt, updatedAt, repoMismatch, diffSummary, testSummary}`。`diffSummary` 保留提交、分支、文件及计数和裁剪标志；`testSummary` 保留 `exitCode, passed, durationMs?, outputTruncated?`。`sourceRun` 为 `null` 或 `{runId, nodeId, initiatedBy, role, status, fence, candidateId, resolvedAgent, acpSessionId, heterogeneousFallback, releaseReason, releasedAt, createdAt, updatedAt, rework}`；`rework` 为 `null` 或 `{source, candidateId, decisionId?}`。`delivery` 为 `null` 或 `{deliveryId, runId, fence, provider, repoOwner, repoName, baseBranch, headBranch, baseCommit, headCommit, status, prNumber, prUrl, pushedAt, errorCode, createdAt, updatedAt}`。`reviews` 沿用 Step 6 审阅字段，新增的 `findings.routing` 记录当时的候选状态、等待原因、返工请求、自动派发意图和熔断原因。
- **审计**：`decision` 为 `{decisionId, workspaceId, projectId, taskId, candidateId, decision: 'approved' | 'rejected', actorUserId, actorName, comment, statusRevision, fromColumnId, toColumnId, triggeredRework, prNumber, prUrl, createdAt}`，其中修订是移列后的修订；`triggeredRework` 表示请求派发，不表示成功。审计表阻止直接 UPDATE/DELETE；父任务、候选、项目、工作空间删除时级联清理，用户或列删除仅清空对应引用，保留姓名快照和决定内容。
- **时间线与脱敏**：`timeline` 按 `at` 正序；每项有 `kind, at, id`。`run / run_released` 追踪执行与释放；`delivery / candidate / review` 通过 Run、交付、候选及审阅 ID 串起 PR、提交、P0/P1/P2、ACP 会话隔离与异构或降级；`auto_rework_requested / circuit_breaker` 保存审阅时的路由结论；`rework_run` 链接返工 Run、来源候选及人工决定；`human_decision` 包含操作者和备注。早期审阅没有持久化路由结论，不追补推测事件。验收 DTO 不含 `promptBundle`、`testCommand`、Bundle 哈希、原始 `finalOutput`、原始补丁或测试输出、Git 或模型凭据。
- **派发保护**：`POST /runs/dispatch` 的 `reviewer / qa` 支持 `expectedCandidateId`，准备和事务入队时均校验；不匹配返回 `409 STALE_CANDIDATE`。验收详情和工作流状态均在仓库换绑后标记 `repoMismatch: true`，不再给出 `reviewer / qa` 或审阅节点。

#### Step 7 文件清单

- 数据库：`apps/api/drizzle/0084_enoia_step7_human_acceptance.sql`、`apps/api/drizzle/meta/{0084_snapshot,_journal}.json`、`apps/api/src/database/enoia-schema.ts`。
- 后端：`apps/api/src/enoia/{acceptance-service,acceptance-view,guards,pg-store,routes,run-dispatch,run-snapshot,service,workflow-router}.ts`、`apps/api/src/task/controllers/{duplicate-task,move-task,reorder-tasks,resolve-task-status-column,update-task}.ts`、`apps/api/src/utils/authenticated-api-middleware.ts`、`packages/{runtime-scheduler/src/types,workflow-engine/src/review-routing}.ts`。
- 回归：`package.json`、`scripts/{verify-step4-execution,verify-step5-workflow,verify-step6-review-routing,verify-step7-acceptance}.mjs`、`scripts/fixtures/step6-review-acp.mjs`。`pnpm run verify:step7-acceptance` 在 `enoia-dev-postgres` 隔离数据库、真实无头 Codeg 和回环 GitHub PR 模拟服务下运行，由 `scripts/isolated-verification-db.mjs` 清理数据库和角色。
- 前端与国际化：`apps/web/src/types/runtime/{acceptance,execution,workflow-state}.ts`、`apps/web/src/fetchers/runtime/{get,approve,reject}-task-acceptance.ts`、`apps/web/src/hooks/queries/runtime/{use-get-task-acceptance,run-cache,use-run-stream}.ts`、`apps/web/src/hooks/mutations/runtime/{use-acceptance-mutations,runtime-error}.ts`、`apps/web/src/lib/task-workflow-error.ts`、`apps/web/src/components/runtime/execution/{task-acceptance-console,acceptance-decision-dialogs,acceptance-timeline,task-execution-panel,dispatch-run-dialog,candidate-reviews-section,step7-acceptance-console.test}.tsx` 及 `i18n/schema.json` + 21 份 `i18n/*.json`（新增 120 项叶子键）。

## 四、双层模型解析与安全隔离（`chat_model_configs`）

```text
发起对话请求 (workspaceId, userId, scene)
  ├─ 1. 查当前用户在该 scene 下 enabled=true 的个人配置
  │     ├─ 命中 → 解密个人 API Key 发起请求
  │     │         └─ 若连接失败/鉴权失败/模型不可用 → 显式报错，绝不静默回退扣团队额度！
  │     └─ 未命中 → 进入步骤 2
  └─ 2. 查该工作空间在 scene 下 enabled=true 的团队默认配置
        ├─ 命中 → 解密团队 API Key 发起请求
        └─ 未命中 → 返回明确引导，提示前往设置页配置模型
```

- **凭据隔离**：仅在控制面服务端发请求的瞬间按 `ENOIA_CHAT_MASTER_KEY` 解密，响应接口仅返回脱敏掩码；更改 `baseUrl` 或 `provider` 时强制重填 `apiKey` 防止旧密钥发往新端点；任意成员（含工作空间 owner/admin）读取或引用他人 `chat_model_configs.id` 均返回 `403`。
- **出站安全**：`base_url` 保存、连通性测试与对话请求统一经过出站 SSRF 校验（禁止访问未授权内网/回环/元数据地址、禁跟随 `3xx` 重定向、连接阶段复核固定解析 IP、可选 `ENOIA_MODEL_SSRF_ALLOWLIST` 放行受信任内网端点）。
- **输出与时限**：OpenAI-compatible 流式请求默认不发送 `max_tokens`，显式指定时才发送；Anthropic 默认 `8192`。每次流式请求总时限 180 秒，等待响应头或下一块响应体的空闲时限 60 秒，整轮（含多次模型请求和工具调用）总时限 240 秒；两种提供方的连通性测试只申请 1 token，总时限 15 秒。每次上游响应最多 4 MiB、100,000 行 SSE，每轮累计助手正文最多 128 KiB（容纳 43,690 个三字节汉字），每个工具调用标识及参数合计最多 128 KiB。OpenAI-compatible 工具调用增量的可选字段可为 `null`，`type` 也可为空串；无效字段类型或非空的未知 `type` 仍按 `malformed_sse` 拒绝。
- **结束与失败契约**：上游报告 token 用尽且没有工具调用时，保留正文，成功发送 `done { type, source, outputTruncated: true }`；正常完成不发送该字段。若该次上游响应含工具调用，丢弃整批调用，不执行或创建该批中的任何提案。助手正文或工具参数超过 Enoia 上限也返回 `MODEL_OUTPUT_TRUNCATED`，提示拆分请求。HTTP `401/403` 为 `MODEL_AUTH_FAILED`，`429` 为 `MODEL_RATE_LIMITED`，其余上游 HTTP 错误、网络错误及无效 SSE 为 `MODEL_PROVIDER_ERROR`。个人模型在聊天中仍返回 `PERSONAL_MODEL_ERROR`，`reasonCode` 携带分类（含既有超时等），不调用团队模型。
- **存储、回放与诊断**：SSE `error` 保持 `code`、`message`，可带 `reasonCode`、`httpStatus`（上游状态，整数 100–599）和 `detailCode`（`upstream_http_error` / `malformed_sse` / `tool_call_truncated` / `network_error`）。现有 `chat_messages.tool_results` JSON 保存这些可选字段及 `outputTruncated`；消息列表在消息顶层返回它们，`toolResults` 仍为工具结果数组或 `null`；同一 `clientMessageId` 回放保留这些信号。连通性测试 HTTP 错误也返回脱敏分类与状态。新发生的模型故障仅记录一次结构化警告，字段为工作空间、会话、提供方、脱敏模型标识、来源、错误码及可选的 `reasonCode`、`httpStatus`、四值枚举 `detailCode`；不记录 URL、提示词、原始上游响应或凭据。聊天出站地址或重定向被拒绝时，个人模型返回 `PERSONAL_MODEL_ERROR` 和 `reasonCode: MODEL_DESTINATION_FORBIDDEN`，团队模型直接返回 `MODEL_DESTINATION_FORBIDDEN`；已断开的请求保持 `CHAT_ABORTED`。
- **模型历史**：保留最近六组已完成的用户/助手消息，条件是助手正文非空白、至少有一个工具结果或关联了提案。仅有工具结果或提案的空白回复在发给模型时写作 `[Assistant completed tool calls or created proposals.]`；不写回消息或回放。单条历史仍限制在 4,000 个 UTF-16 代码单元，过长的助手正文保留开头约 1,500 和结尾约 2,400，中间用换行和 `...` 标记省略。失败或无正文、无工具结果且无提案的回复及与之配对的用户消息不进入模型上下文，消息列表仍保留原始会话记录。
