# 上游源码溯源与 Step 1A 整合

| 上游 | 仓库 | 固定提交 | 许可 |
| --- | --- | --- | --- |
| Kaneo | `https://github.com/usekaneo/kaneo.git` | `654267a92fd7559ee57e17b6fce80415f7323bb1`（2026-12-01） | MIT，原件 `apps/api/LICENSE` |
| Codeg | `https://github.com/spacering-net/codeg.git` | `8afe994b55c801db72c8d33a6bf6b510cd3952c6`（2026-12-05） | Apache-2.0，原件 `apps/runtime-core/LICENSE` |

从固定提交导入所列路径，不复制上游工作区或 Git 元数据。完整许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## Kaneo

以下补丁路径和调用标识使用 [ADR 0021](docs/decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) 确定的现名。历史实测和改名对照保留原名。

- **2026-12-17 项目类型名称**。[创建项目弹窗](apps/web/src/components/shared/modals/create-project-modal.tsx)和 `i18n/*.json` 统一使用「AI-Native 项目」和「传统项目」。[项目导航](apps/web/src/components/v2/v2-project-nav-strip.tsx)、[交付列表](apps/web/src/components/v2/v2-deliveries-page.tsx)和[发起交付弹窗](apps/web/src/components/v2/v2-start-delivery-modal.tsx)同步显示新名称。沿用已有翻译键、项目模式和默认流程。
- **2026-12-17 M1 控制面基础**。[API 入口](apps/api/src/index.ts)注册独立的存活、就绪探针，启动前调用[配置校验](apps/api/src/enoia-modules/platform/config.ts)。[API 清单](apps/api/package.json)增加 `@enoia/contracts` 与 `uuid`。原 `/api/health`、鉴权及业务路由继续沿用原有实现。根工作区脚本补齐契约构建和架构检查，Kaneo 原生包与 Codeg 内核未改动。
- **2026-12-17 对话提示**。在 21 份 `i18n/*.json` 中更新已有的 `workspace.chat.redacted.assistantContentHidden`，同时适用于来源不全和已撤权的回复。未新增翻译键。读取规则和后端配置变更位于一念增量模块。
- **2026-12-17 工作流维护**。Web 通过 [工作流引擎的浏览器入口](packages/workflow-engine/src/shared.ts)复用预设、阶段、类型和 Direct API 能力范围。`apps/web/package.json` 与 `pnpm-lock.yaml` 增加已有工作区包的引用。API、[Drizzle 角色能力类型](apps/api/src/database/enoia-v2-schema.ts)、工作流引擎与 Runtime 复用 [协议能力定义](packages/protocol/src/capabilities.ts)。该子路径只导出常量，不改变线上帧格式、数据库约束和已有迁移。
- **工作区权限复核**。[权限查询](apps/api/src/utils/require-workspace-permission.ts)支持在现有事务内对角色定义加共享锁，供 [v2 命令鉴权](apps/api/src/enoia/v2-command-common.ts)复核。其余调用保留原查询行为。候选派发、后端执行与交付校验修改位于 `apps/api/src/enoia/`。

- AI-Native Phase B（`R-14`，Slice 1 无仓 PRD 交付闭环；B1–B4 与 Pass 1–2 检查点，待关闭项见 [docs/backlog.md](docs/backlog.md)）：
  - **数据库与 Rust 内核零侵入**：`apps/api/drizzle/0000`–`0088`（89 份迁移及快照）与 `apps/runtime-core/` 均保持 **0 改动、0 新迁移**；无仓 PRD 与三库正文直接同步写入既有 `artifact_revisions.content_text`（记录 `sha256`、`bytes` 与同步文本提取字段）。
  - **后端、大管家与 Runtime v2**：`apps/api/src/index.ts` 仅新增挂载 `/api/runtime/v2/ws` 与受控按端口产物上传端点 `POST /api/runtime/v2/attempts/:attemptId/artifacts`（8 MiB JSON 信封限额，正文 UTF-8 仍受 `<= 4 MiB` 约束；冻结 `/api/runtime/v1/ws` 与 bundle 上传不变）；全部 v2 领域底座、固定版本工作流运行器、Direct LLM API / ACP `RoleExecutionBackend`、`afterCommit` 启动屏障、不可变人工验收、服务端强填「交付报告」与 `/inbox` / `/deliveries` / `/projects` 读模型收敛于 `apps/api/src/enoia/v2-*.ts`（并在 `chat-{context,messages,models,routes}.ts` 与 `packages/chat-orchestrator/src/` 做最小无破坏接线以支持可注入工具运行时、Direct completion、可选 `usage` 事件与撤权回放脱敏）；`packages/{protocol,runtime-scheduler,runtime-daemon}/src/` 仅增量追加 v2 严格协商帧、`non_repo_task` 独占私有 `.task`（`reads` 模式严格 `enoia-artifact-json` 解析）与 `RuntimeV2DaemonClient`（保留 v1 严格契约与 `legacy` 行为不变）。根 `package.json` 新增 `verify:phase-b`，新增 `scripts/verify-phase-b.mjs` 与 `scripts/fixtures/phase-b-non-repo-acp.mjs`。
  - **Web 界面与国际化**：全部增量类型、HTTP 幂等封装、Query/Mutation 钩子与组件收敛于 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/v2/`；最小接线修改 `apps/web/src/components/{nav-main,app-sidebar,shared/modals/create-project-modal,common/project-layout,task/task-details-content}.tsx`、`apps/web/src/{types/chat/index,fetchers/chat/stream-chat-message}.ts`、`apps/web/src/components/chat/{tool-result-card,chat-message-item,enoia-chat-panel,enoia-chat-dock}.tsx` 与工作区首页路由 `apps/web/src/routes/_layout/_authenticated/dashboard/workspace/$workspaceId/index.tsx`；新增 11 条 TanStack Router 路由（含 `/inbox/actions/$actionId` 深链解析、我的交付、动作详情、三库、角色与后端治理、项目交付/工作流/角色绑定）并重新生成 `apps/web/src/routeTree.gen.ts`；同步更新 `i18n/schema.json` 及全部 21 份 `i18n/*.json`（相对 `2a358e6` 新增 **624** 项叶子键，覆盖全部 149 项 `v2-*.ts` 错误码，`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位以保持 Schema 一致）。

- AI-Native Phase A（`R-13` 统一命令策略网关、`WorkflowGraphV2` 校验、`0085`–`0088` 增量模型与单写主守卫）：
  - 数据库与迁移：`apps/api/drizzle/meta/_journal.json` 仅追加 `0085`–`0088`，新增 `0085_enoia_phase_a_roles_and_profiles.sql`、`0086_enoia_phase_a_artifacts_and_libraries.sql`、`0087_enoia_phase_a_workflows_and_acceptance.sql`、`0088_enoia_phase_a_commands_and_dependencies.sql` 及对应 4 份快照（共新增 22 张 Enoia v2 增量表及 `I`/`M`/`H` 不可变与权限上限触发器，并在 `ticket_runs` 增加 `reported_last_seq`、在 `run_deliveries` 增加 `push_attempted_at` 含升级前回填）；`apps/api/src/database/schema.ts` 仅导出 `enoia-v2-schema.ts` 并在原生 `column`/`task` 表追加 `(project_id, id)` 复合唯一索引（`column_project_id_id_unique`、`task_project_id_id_unique`，未修改原生列定义或 `0000`–`0084` 既有迁移）。
  - 认证、命令网关与工作流引擎：`apps/api/src/utils/interactive-auth.ts` 拦截 Better Auth 管理员代登（`impersonatedBy`）并仅保留受校验的 `/admin/stop-impersonating` 退出路径；`apps/api/src/index.ts` 与 `apps/api/src/authenticated-routes.ts` 挂载 `/api/enoia/v2`（全响应保留 `Cache-Control: no-store`）；全部 v2 命令网关、四级策略（`ALLOW`/`DRAFT`/`ASK`/`HUMAN_ONLY`）、`actorChain`、后端契约与单写主切主原语收敛在 `apps/api/src/enoia/v2-*.ts` 与 `packages/workflow-engine/src/v2-{graph,reducers}.ts`（使用纯 TS 同步 SHA-256，无静态 `node:crypto`）。
  - 原生写路径单写主守卫与锁序收敛：原生任务、任务关系、项目（删/移）、列、标签、活动与评论、工时、自定义字段、外链、原生工作流规则、附件上传与清理（`storage/cleanup-assets.ts` 事务内复查引用并入队 `cleanup-queue.ts`）、项目访问撤销（按用户 ID 排序锁成员）、9 类集成删除（`integration-sync/delete-project-integration.ts` 透传授权 `workspaceId`）、同步规则与恢复同步、Tangled 调度/Webhook（分支读取移出 DB 事务）及 GitHub/Gitea/GitLab 出站建单（远端 `createIssue` 移出 DB 事务、按派发配置核验外链写入、`sync-echo` 保留全部 `pending`/`uncertain` 条目）均在写事务内接入项目写入模式守卫与一致锁序；完整入口映射见 `apps/api/src/enoia/v2-project-writer.ts`。
  - 验证入口与隔离回归：根 `package.json` 新增 `verify:phase-a-db` 与 `verify:phase-a`；`scripts/verify-step2-runtime.mjs` 统一接入 `scripts/isolated-verification-db.mjs` 隔离库，`scripts/verify-step{4,5,6}*.mjs` 迁移计数断言由 `85` 同步至 `89`；零修改 `apps/web/` 与 `apps/runtime-core/`。详见 [Phase A 单写主与切换演练](docs/development.md#phase-a-单写主与切换演练)。

- Phase 2 Step 7（`R-09` 结构化交付审阅、人工验收闭环与全栈 UI）：
  - 后端与迁移：`apps/api/drizzle/meta/_journal.json` 仅追加 `0084`，新增 `0084_enoia_step7_human_acceptance.sql`、`0084_snapshot.json` 与不可变决定表 `candidate_acceptance_decisions`。`apps/api/src/utils/authenticated-api-middleware.ts` 仅在两条验收写路径上拒绝 Runtime 凭据。原生任务控制器复用 Enoia 守卫保护移列、归档及跨项目移动，复制时不把源任务候选当作新任务候选。根 `package.json` 新增 `verify:step7-acceptance`，Step 4–7 共享隔离数据库工具。未改 Kaneo 原生表、`0000`–`0083` 迁移、Codeg ACP 或 Git adapter（无合并能力）。完整 REST/DTO 及文件清单见 [Step 7 契约](docs/architecture/workflow-and-orchestration.md#6-step-7-结构化交付与人工验收r-09)。
  - Web 界面与国际化：全部增量代码收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/runtime/` 与 `lib/task-workflow-error.ts`（在共用 `TaskExecutionPanel` 内集成「交付验收台」与「运行与实时日志」双视图、按候选轮次聚合 Diff/自测/审阅单/QA/不可变人工决定、打开弹窗即冻结目标并防漂移的通过/打回确认框、手动 GitHub 合并引导、全链路可追溯时间线、`expectedCandidateId` 校验、`repoMismatch` 告警、低频轮询与超首屏历史 Run 固定展示），未改 Kaneo 原生路由或生成树；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 同步补齐 120 项新增叶子键（`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位）。
- Phase 2 Step 6（多阶段写审分离自动路由、跨节点受控候选检出、双熔断与全栈 UI）：`apps/api/drizzle/meta/_journal.json` 仅追加 `0083`；根 `package.json` 增加隔离验证入口。候选数据、工作流路由与跨节点只读 Bundle 下载留在 Enoia 增量模块；未改 Kaneo 原生表、既有迁移 `0000`–`0082` 或 Codeg ACP wire。
  - 第一轮安全复审及 P1 收口仅调整 `0083` 的候选审阅任务外键与 Bundle 约束以及 Enoia 增量模块；未新增上游补丁。
  - Web 界面与国际化：全部增量代码收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/runtime/`（`workflow-state` 类型/请求/查询、冻结变量 mutation、`DispatchRunDialog` 多阶段与异构节点优先级、`CandidateReviewsSection` 会话隔离与结构化 P0/P1/P2 及 QA 面板、`TaskExecutionPanel` 熔断/等待状态与 Run 溯源），未改 Kaneo 原生路由或生成树；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 同步补齐 92 项新增叶子键（`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位）。
- Phase 2 Step 5（工作流引擎底座、审批门控、三层版本化角色模板与全栈 UI）：`apps/api/package.json` 增加 `@enoia/workflow-engine`；`apps/api/drizzle/meta/_journal.json` 仅附加 `0082`。未改原生表定义、既有迁移 `0000`–`0081` 或 Codeg ACP。
  - API 挂载与服务端 MCP 来源识别：`apps/api/src/index.ts`、`apps/api/src/mcp/{index,legacy-server,modern,oauth,tools}.ts`。
  - 第一轮安全复审：`apps/api/src/auth.ts` 在服务端标记设备会话并拦截非交互认证敏感操作；`apps/api/src/utils/forward-auth-request.ts` 和 `apps/api/src/index.ts` 在转发/重定向前复用 `apps/api/src/utils/interactive-auth.ts`。`packages/mcp/src/tools/register.ts` 将工作区列表切到 `/api/workspace`，配套更新 `packages/mcp/src/tools/register.test.ts`、`tests/api-integration/device-authorization.test.ts`；GitLab/Gitea 的 `issue-opened.ts` 守卫先于编号分配。
  - 第二轮安全复审：`apps/api/src/auth.ts`、`apps/api/src/utils/{authenticate-api-request,forward-auth-request,get-user-session}.ts`、`apps/api/src/mcp/index.ts` 和 `apps/api/src/ws/security.ts` 统一 Bearer ASCII 解析，禁止显式凭据回落到 Cookie；`apps/api/src/mcp/controllers/oauth-consent.ts` 和 `apps/api/src/utils/require-user-session.ts` 要求交互会话。未修改 Better Auth 插件或 MCP 客户端协议。
  - 原生任务写入仅接入 Enoia 事务守卫，兼容未绑定项目：`apps/api/src/task/index.ts`、`apps/api/src/task/controllers/{bulk-update-tasks,create-task,duplicate-task,import-tasks,move-task,patch-task,reorder-tasks,resolve-task-status-column,update-task-status,update-task}.ts`。
  - 集成移列/导入只在事务校验允许时写状态：`apps/api/src/{gitea-integration/controllers/import-gitea-issues,github-integration/controllers/import-issues,gitlab-integration/controllers/import-gitlab-issues,import/writer/write-import-tasks,integration-sync/controllers/apply-resume}.ts`；`apps/api/src/plugins/{gitea/webhooks/issue-opened,github/services/integration-task-scope,github/services/task-service,github/webhooks/issue-opened,gitlab/webhooks/issue-opened,tangled/apply-workflow}.ts`。
  - 新表、策略、配置、提案与快照实现留在 Enoia 模块与 `packages/workflow-engine/`。
  - Web 界面与国际化：`apps/web/src/components/settings/nav/build-settings-nav.ts` 在项目设置新增 `enoia-workflow`、在工作空间设置新增 `role-templates` 入口，新增路由 `apps/web/src/routes/_layout/_authenticated/dashboard/settings/{projects/$projectId/enoia-workflow,workspace/role-templates}.tsx` 并重新生成 `apps/web/src/routeTree.gen.ts`；扩展项目设置「Runtime 执行」为 5–7 列映射（含保存与连通测试双路径 PAT DOM 即时清空）；新增工作流规则与门控、三层角色模板管理、对话 `propose_update_workflow` 全量披露与确认卡片、`TaskExecutionPanel` 模板版本溯源展示及 `403 APPROVAL_REQUIRED` / `409 DEPENDENCY_BLOCKED` 统一错误提示（增量代码收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/runtime/`、`components/settings/enoia-workflow/`、`components/chat/` 与 `lib/task-workflow-error.ts`）；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 同步补齐 199 项新增叶子键（`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位）。
- Phase 1 Step 4（真实仓库 Codeg Worktree 执行、受控 GitHub 交付与任务执行交付 UI）：
  - 后端、迁移与上游最小补丁：新增 `0081_enoia_step4_execution_delivery.sql`（`run_deliveries` 表、`ticket_runs_task_created_idx` 复合倒序索引、`project_enoia_bindings` 加密凭据列）及 `@enoia/git-adapter` 工作区依赖；共享出站 SSRF 地址校验抽至工作区包。`apps/api/src/index.ts` 挂载独立节点鉴权 Bundle 上传路由（`/api/runtime/v1/runs/:runId/bundle`）；`apps/api/src/plugins/github/webhooks/{pull-request-opened,pull-request-closed,push}.ts` 对已有 Enoia 交付记录或项目绑定的 `enoia/` 受控分支仅保留外链元数据同步、跳过原生自动移列（非 Enoia 分支行为不变）。全部交付状态机、快照装配、项目绑定与 Run REST/SSE 收敛在 `apps/api/src/enoia/` 与 `packages/{git-adapter,protocol,runtime-daemon,runtime-scheduler}/`，未修改 Kaneo 原生表、既有迁移 `0000`–`0080` 或 Codeg ACP wire。
  - Web 界面与国际化：`apps/web/src/components/task/task-details-content.tsx` 集成共用 `<TaskExecutionPanel />`（覆盖独立任务页与看板 `?taskId=` 抽屉）；`apps/web/src/components/settings/nav/build-settings-nav.ts` 在项目设置 `PROJECT_SECTIONS` 新增 `runtime` 入口，新增路由 `apps/web/src/routes/_layout/_authenticated/dashboard/settings/projects/$projectId/runtime.tsx` 并重新生成 `apps/web/src/routeTree.gen.ts`；增量类型、Hono RPC 请求与认证 SSE 流式客户端、TanStack Query 钩子与组件全部收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/runtime/` 与 `components/settings/project-runtime/`；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 同步补齐 `tasks.execution.*` 与 `settings.projectRuntime.*`（227 项新增叶子键，`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位）。
- 公网试跑：`apps/api/src/index.ts` 入口支持可选 `KANEO_PORT`（默认 `1337`），仅影响监听端口，不改协议、调度或路由。
- Phase 1 Step 2 Batch 1：在 `apps/api/src/database/schema.ts` 接入 Enoia 独立 Schema（`apps/api/src/database/enoia-schema.ts`）并抽出共享 UTC 默认值（`apps/api/src/database/utc-now.ts`）；新增 `apps/api/drizzle/0079_enoia_step2_tables.sql` 迁移，不变更 Kaneo 既有表或迁移。Drizzle CLI 接收现有进程连接串时不再加载本地环境文件。
- Phase 1 Step 2 Batch 2B（控制面与守卫）：`apps/api/package.json` 增加 `@enoia/protocol` 与 `@enoia/runtime-scheduler` 工作区依赖；`apps/api/src/index.ts` 与 `apps/api/src/authenticated-routes.ts` 挂载节点出站 WSS（`/api/runtime/v1/ws`）、带 Better Auth 用户会话认证的 `/api/enoia` REST/SSE 路由及其 `AppType` RPC 类型，接入服务启停；`apps/api/src/utils/client-ip.ts` 导出可信代理/客户端 IP 解析供跨机明文 HTTP 签发拦截（`403 HTTPS_REQUIRED`）复用。Kaneo 原有 `/api/ws/*` 仍保留 64 字节上限。`apps/api/src/task/controllers/` 的状态更新、编辑、批量、排序与跨项目移动事务复用同一个 Enoia 依赖守卫，仅在已配置 `project_enoia_bindings` 且移入 `ready`/`in_progress` 列时校验 `task_relation.blocks` 前置任务必须到达绑定的 `done_column_id`；`delete-task.ts`、`bulk-update-tasks.ts`、`move-task.ts` 及 `apps/api/src/project/controllers/delete-project.ts` 在事务内拒绝删除或跨项目移动持有未释放 `ticket_runs` 的任务/项目（返回 `409`）。全部新增后端逻辑隔离在 `apps/api/src/enoia/`，未改原生表与 MCP 实现。
- Phase 1 Step 2 Batch 3（Web 界面与国际化）：在 `apps/web/src/components/nav-main.tsx` 新增工作区侧栏「Runtimes」入口，新增路由 `apps/web/src/routes/_layout/_authenticated/dashboard/workspace/$workspaceId/runtimes.tsx` 并重新生成 `apps/web/src/routeTree.gen.ts`；增量类型、Hono RPC 请求函数、React Query/SSE 钩子与组件全部收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/runtime/`；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 补齐 `navigation.sidebar.runtimes` 与 `workspace.runtimes.*` 词条（`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位以保持 Schema 一致）。
- Phase 1 Step 2 残余后端 P1 收口：`apps/api/src/utils/client-ip.ts` 新增严格全跳校验的 `inspectForwardedFor` 与有界 RFC 7239 `parseForwarded`（保持原 `clientIpMiddleware` 向后兼容）；`apps/api/src/enoia/routes.ts` 的 `canIssueRuntimeToken` 对可信回环代理明文 HTTP 收紧为 fail-closed（逐跳校验 `X-Forwarded-For` / `X-Forwarded-Host` / `Forwarded`，仅接受可信代理单值 `X-Forwarded-Proto: https` 证明 HTTPS，并拦截 `socket` 存在但 `remoteAddress` 为空的情形）。
- Phase 1 Step 3（双层加密模型配置、三侧上下文与对话提案闭环）：
  - 后端与迁移：`apps/api/package.json`（及 `pnpm-lock.yaml`）增加 `@enoia/chat-orchestrator` 工作区依赖；`apps/api/src/database/enoia-schema.ts` 新增 `chat_sessions` 与 `chat_messages` 表定义及 `chat_proposals(session_id, message_id)` 可空关联，对应增量迁移 `apps/api/drizzle/0080_enoia_step3_chat_sessions.sql` 与快照 `0080_snapshot.json`（不变更 Kaneo 既有表或迁移）。在 `apps/api/src/task/controllers/{create-task,patch-task,resolve-task-status-column,update-task-status}.ts` 与 `apps/api/src/task-relation/controllers/create-task-relation.ts` 抽取最小 `tx` 级内部写命令函数，与 `apps/api/src/enoia/commands.ts` 共用同一事务与 `task_relation.blocks` 依赖守卫（保持原有 HTTP CRUD 行为与 Step 2 看板手动移列语义兼容）；新增 `apps/api/src/enoia/chat-*.ts` 挂载 `/api/enoia/workspaces/:workspaceId/chat/*` REST/SSE 路由并纳入 `AppType`。全部对话核心、AES-256-GCM 加密与双通道适配器沉淀在 `packages/chat-orchestrator/`。
  - Web 界面与国际化：`apps/web/src/components/common/layout.tsx` 增加可选 `rightPanel` 插槽；`apps/web/src/routes/_layout/_authenticated/dashboard/workspace/$workspaceId.tsx` 挂载右侧可折叠 `EnoiaChatDock`；`apps/web/src/components/settings/nav/build-settings-nav.ts` 在工作空间与个人设置导航各增加 `ai-models` 入口，新增 `dashboard/settings/{workspace,account}/ai-models.tsx` 路由并重新生成 `apps/web/src/routeTree.gen.ts`；全部增量类型、fetch SSE 流式客户端、React Query/Mutation 钩子与组件收敛在 `apps/web/src/{types,fetchers,hooks/queries,hooks/mutations,components}/chat/` 与 `components/settings/ai-models/`；在 `i18n/schema.json` 及全部 21 份 `i18n/*.json` 同步补齐 `workspace.chat.*` 与 `settings.aiModels.*`（229 项新增键，`en-US`、`zh-CN`、`zh-TW` 为原生译文，其余 18 份为英文占位）。
- 导入 `apps/api`、`apps/web`，含 Drizzle 迁移、Web 公共资源和各自构建配置；导入 `i18n`、`plugins/gantt`、有效的依赖补丁、根 `vite.config.ts`，以及测试配置引用的 `tests/api`、`tests/api-integration`、`tests/storage-integration`。
- `@kaneo/api` 直接依赖 `email`、`gantt`、`importers`、`mcp`、`permissions`、`plugin-loader`、`plugin-sdk`；Web 依赖 `plugin-sdk`、`editor`、`libs`、`permissions`。`libs` 再引用 API 类型，`plugin-loader` 和 Gantt 引用 `plugin-sdk`，共享 TS 配置在 `packages/typescript-config`。导入这些工作区包，不导入 `packages/cli`、`packages/config`、`packages/planka-import`、`apps/docs`、`apps/site`、`apps/mobile`、E2E 工具、示例、营销和发布素材、Helm、Coolify、上游根 `skills/`。
- 根 `package.json` 保留 `name: kaneo` 和 `version: 2.50.0`，供 `plugin-loader` 查找安装版本及 Web 注入版本；以 Enoia 脚本替换发布与 Git hook 脚本。工作区缩小至实际目录，沿用上游 catalog、覆盖项及构建脚本授权；按导入范围重解 `pnpm-lock.yaml`。保留 `better-auth` 和 `deepmerge` 补丁；`zod@3.25.76` 在保留闭包中无消费者，移除其补丁和配置。根 `vite.config.ts` 仅删移动端的测试项目引用。
- Web 的 `@babel/core` 从 8 改为 7.29 兼容区间，匹配 `@rolldown/plugin-babel` 等依赖在现有覆盖规则下的 peer 要求。未复制 API 测试环境示例、Web 的 `.env.development` / `.env.production`；本地浏览器使用上游默认 `http://localhost:1337`／`http://localhost:5173`。未导入独立 API/Web Dockerfile：其安装或打包步骤依赖上游布局，不是本阶段的交付入口。原生 CRUD、权限和 MCP 实现未改。根忽略规则仅对 Drizzle 迁移、API 存储模块及单测作定点放行，不开放本地实例存储。

## Codeg

- `src-tauri` 中的 Rust 库、无头二进制、适用测试、`resources` 模型快照、`genui` 模板、`experts`、`science` 导入 `apps/runtime-core`，保留 `experts/NOTICE.md`、`science/NOTICE.md`。保留 `browser-agent` 源码、内嵌 bundle 与 Playwright 许可；剔除依赖被移除桌面注入脚本的手工 Chrome 探针。仅转放 `src/browser-injected/eval-render.js` 到 `resources/browser/`，供 `src/browser/eval.rs` 内嵌；它不是 Next.js 页面。
- 不导入 Next.js 路由、公共资源及配置，不导入 `tauri*.conf.json`、capabilities、图标、平台打包文件、桌面发布脚本、`src/main.rs`、菜单、偏好、重启、窗口、桌面 updater 命令。移除桌面浏览器内嵌 webview/shim、窗口附属命令、computer overlay/热键模块与桌面 SpaceRing 账户模块。`lib.rs` 移除 `tauri_app`，`browser/mod.rs`、`commands/mod.rs`、`computer/mod.rs`、`srn/mod.rs` 移除相应声明；共享文件保留原有的桌面条件分支，但没有可启用的 Cargo feature。
- `Cargo.toml` 禁止自动识别二进制，默认启用 `codeg-server`、`codeg-mcp` 和 `codeg-cli`。不声明 Tauri、Wry 或桌面插件依赖，原有条件名只供 Cargo lint 识别。独立 `codeg-computer-helper` 为可选本机辅助程序，不纳入默认构建；`build.rs` 只保留该辅助程序的源码指纹，移除 Tauri 构建与 sidecar 占位逻辑。`Cargo.lock` 随依赖裁剪重算。Codeg 的服务端自更新与桌面 updater 是两回事：前者源码保留，Enoia 不应把上游更新直接用于受管节点。
- 不复制 `desktop_bundle_bins`、`macos_icon_geometry`、`office_watch_quit` 测试；移除 `browser/mod.rs`、`computer/local.rs` 的打包文件断言，`update/install.rs`、`update/verify.rs` 的上游发布工作流断言，以及 `acp/registry.rs`、`commands/create_directory.rs`、`cli_run/shim.rs` 对未导入的 Next.js 设置页面、翻译字典和发行安装器的跨目录断言。这些检查对应不再交付的资产；未放宽保留的无头测试。源码示例、测试和快照中的上游用户目录统一替换为虚构路径，同步更新输入和期望值；`acp/` 内没有修改 wire 格式、握手、会话管理或进程实现。

## 本地验证入口

- Node `^24.15.0 || >=26.0.0` 与 pnpm `12.18.0`：`pnpm install --frozen-lockfile`，再执行 `pnpm typecheck:ts`、`pnpm build:ts`、`pnpm test:ts`。测试不要求 Docker、PostgreSQL 或 Cargo；带数据库和对象存储的集成测试不在这条路径内。
- 本地依赖：用 `.env.example` 创建忽略的 `.env`，填入独立随机数据库密码和 `AUTH_SECRET`（后者至少 32 字符），更新同一密码对应的 `DATABASE_URL` 后执行 `pnpm dev:deps`。仅启动 `enoia-dev-postgres`，映射 `127.0.0.1:15432`，不占用本机评估环境端口。
- Rust 独立执行 `pnpm runtime:check`、`pnpm runtime:build`、`pnpm runtime:test`。Rust 构建不依赖 pnpm 安装，也不生成或读取 Next.js 站点。

## Step 1B：Codeg 无头调用与探针边界

**入口与鉴权。** `apps/runtime-core/src/bin/codeg_server.rs` 直接启动 Tokio/Axum，使用 `CODEG_DATA_DIR` 下的 SQLite，缺少静态页面不阻塞 API。原生默认监听所有 IPv4 接口的 `3080`；Enoia 探针须显式设 `CODEG_HOST=127.0.0.1`、独立端口、隔离数据目录并注入随机 `CODEG_TOKEN`。先设 `CODEG_BRIDGE_PORTS=off`，避免浏览器桥额外监听。如果未设置 token，Codeg 会复用或生成持久化 token；无论 token 从何而来，上游启动都会把它写到 stderr，不应将原始 stderr 转发给控制面。`POST /api/health` 和 CLI API 使用 `Authorization: Bearer <token>`；`/ws/events` 可使用 `codeg-token.<base64url>` 子协议。可选 `CODEG_AUTH=proxy-jwt` 与自动开设的 CLI loopback 监听凭据不是 Enoia 节点鉴权，不应暴露或混用。保持 `codeg-mcp` 与 server 同目录供 ACP 会话寻找。

**按 Run 调用首选 CLI HTTP 路由。** `cli_run/http.rs` 下的接口均为 `POST /api/cli_run_*`。`reserve` 返回 Codeg 生成的 `runId` 和到期毫秒数（当前 10 分钟）；将它与 Enoia 的 `(runId, fence)` 一起持久化，再向 `start` 提交该 ID、已隔离的绝对 `workspace`、Agent 或 Assistant、prompt 与权限策略。`get` 按完整 ID 查询状态和结果，`events` 用游标长轮询，`find` 按 ID 前缀查找；`cancel` 接收完整 ID 和 `reason`（`user`、`timeout`、`interrupt`），终态需再查。用 Enoia 建立的独立 Worktree 作为 `workspace`，不要再向 Codeg 传 `worktree` 参数来套建分支。

**底层会话接口。** `POST /api/acp_connect`（`agentType`、`workingDir`，可带 `sessionId` 或 `conversationId`）返回 `connectionId`，随后 `acp_prompt` 启动一轮；`acp_list_connections`、`acp_get_session_snapshot`（`connectionId`）和 `acp_get_session_snapshot_by_conversation`（`conversationId`）可查询；`acp_cancel` 取消当前轮，`acp_disconnect` 关闭连接。它们不接受 Enoia `runId`，不能替代 Run 映射或进程退出证据。

**恢复和停止是上线门禁。** `cli_run/service.rs` 的 Run 注册表只在 Codeg 进程内；相同 Codeg ID 的 `start` 在注册表存续期间复用结果，不保证跨进程重启幂等。取消可以对未知 ID 返回成功，且服务可能先写 Run 终态，再调用 ACP cancel/disconnect；两次调用的错误都不作为 CLI 取消响应返回。`404`、`cancel` 成功或逻辑终态均不能直接释放任务锁。查不清先保留锁并标为 `reconcile_required`，不要自动再次启动。

## Step 1B：验证入口与监督边界

- 配置好忽略的根 `.env` 后，`pnpm dev:bootstrap` 安装依赖、启动独立开发数据库、迁移并启动 Kaneo API/Web 与无头 Codeg；数据库已启动时可直接运行 `pnpm dev:local`。`pnpm db:migrate` 只迁移。`pnpm verify:kaneo` 使用同一数据库和临时 Codeg 实例，验证注册登录、Workspace/Project/Task、看板实际调用的 `task/reorder` 与回读，以及 MCP 的鉴权、初始化和工具列表；不模拟浏览器拖拽手势。唯一 Kaneo 上游改动：`apps/api/src/index.ts` 增加可选 `KANEO_HOST`，本地脚本显式绑定回环，不改变未设该变量时的行为；CRUD 和 MCP 未改。
- Codeg 最小安全补丁（`apps/runtime-core`）：`src/bin/codeg_server.rs` 在日志线程、stdin 监听及 Tokio 启动前，通过 `src/server_env.rs` 将 `CODEG_TOKEN`、`CODEG_PORT`、`CODEG_HOST`、`CODEG_DATA_DIR`、`CODEG_AUTH`、四项 `CODEG_PROXY_AUTH_*`、三项 `CODEG_BRIDGE_*`、`CODEG_SUPERVISED` 和 `CODEG_ENOIA_MANAGED` 从进程环境转入仅服务器使用的配置。内置/自定义 Agent、工具、终端和后代都不会继承这些值；ACP wire 与握手未改。`src/lib.rs` 注册该模块；`src/paths.rs`、`src/acp/binary_cache.rs` 和 `src/keyring_store.rs` 从统一入口解析数据目录，Git credential helper 仍使用既有 `--data-dir`；`src/update/{mod,runtime}.rs` 保留监督模式，且仅向可信的服务器自身重启进程传回启动配置。Enoia 托管模式不启用上游可独立发起 Run 的 CLI 本机监听和发现入口；普通启动保留上游行为。`package.json` 新增环境剥离单测和 `tests/credential_helper_subprocess.rs` 的参数路径回归。此补丁阻断环境继承，不把同一系统用户下的 Agent 当作 OS 沙箱隔离。
- `pnpm probe:runtime-core` 用现有 `/api/acp_save_custom_agent` 注册临时自定义 npx Agent，从隔离的 `PATH` 解析本地 Node，不走 npm 下载、不需要模型凭据。探针验证两级 PID 位于同一 PGID；孙进程安装忽略 `SIGTERM` 的处理器后才写 marker。`scripts/run-linux-runtime-probe.sh` 构建相同源码，使用独立 PID 命名空间、`--init` 回收孤儿、`--network none` 和 `--rm`，运行同一探针；只给容器只读挂载脚本和监督源码。
- `ManagedCodegAdapter` 为每个 Run 建一个独立 guardian 进程组和 Codeg 数据目录，丢弃子进程标准输出与错误输出。启动前持久化 `(enoiaRunId, fence, codegRunId, sessionPgid, serverPid, state)`；本地账本须位于受信的私有持久目录。guardian 保有独立硬超时；取消、daemon IPC 断开或 Codeg 退出时向本组发 `SIGTERM`，再发 `SIGKILL`。若 guardian 挂起，daemon 仅在它尚未回收时升级信号；若 guardian 被杀，同组 watchdog 通过私有管道 EOF 触发清理，不从旧账本向可能复用的 PGID 发送终止信号。只有 IPC 排空、进程组消失且终止原因明确时才写停止证明；更高 `fence` 先锁存 `.reconcile` 再中止旧组，低 `fence` 不干预。启动不确定、进程异常退出或进程组无法核实时保留 `reconcile_required`；控制面仍须持有任务租约，这里不接入自动重试或改派。
- 进程组监督仅支持显式配置为 `groupBoundAgent` 且 Agent、工具及后代均保留原进程组的组合，不是针对 `setsid` / `setpgid` / 独立服务的隔离机制。真实 Agent 或工具未经同等探针验证，不得借本次 Mock 的停止证据开放自动接单重试或自动改派。

### 2026-12-05 初次实测（macOS arm64，审阅修复前）

PID 顺序为 Agent／孙进程。是否退出以 `kill(pid, 0)` 返回 `ESRCH` 为准；原始基线测量完后仅由探针清理自身进程组。

| 场景 | 原始 Codeg | 加监督层 |
| --- | --- | --- |
| 启动 / 查询 | `running`，返回 2 条事件，两个 PID 存活 | `running`，返回 2 条事件，两个 PID 存活；结束后均退出 |
| 取消 / 超时 | 两者均为 `settled`，但孙进程 `30833` / `30855` 仍存活 | 两个场景的 Agent、孙进程和 PGID 均退出；超时验证期间暂停 daemon 事件循环 |
| daemon 崩溃 | reserve 后仍为 `reserved`；start 后 `30882` / `30887` 均存活，无持久对账 | reserve 前、start 前、start 响应未落账、start 落账后均保留 `reconcile_required`；已启动的 PID 均退出，同 fence 或更高 fence 重发均不启动 |
| Codeg 崩溃 / 重启 | `get` 返回 `404`，`30892` / `30897` 仍存活 | `get` 同样返回 `404`，`31019` / `31025` 均退出；账本保持 `reconcile_required` |

原始 Codeg stderr 检测到 token（未输出 token）；经监督层转发的 stdout/stderr 均为 0 字节。Kaneo HTTP/MCP 回归、无 Rust 的四项 TS 命令及 Rust 检查与 22 项测试均通过。Linux arm64 Docker 可访问，但在约 8 GiB 的 VM 内 `rustc` 被 `SIGKILL`，构建报 `ResourceExhausted`（退出 `102`）；尚未运行 Linux 场景，须在内存充足的 Linux 宿主机复跑，不能据此关闭跨平台上线门禁。

### 2026-12-05 审阅修复复验（macOS arm64）

四项无 Rust 的 TS 命令、`runtime:check` / `runtime:build` / `runtime:test`（25 项测试）、`verify:kaneo` 与 `probe:runtime-core` 均退出 `0`。探针 14 次采样中 Agent 和孙进程均未继承任何被检查的控制环境变量；全部 50 个已记录 PID 与 15 个 PGID 在结束后均不存在。正常取消和 daemon 暂停期间触发的硬超时正确结算为 `stopped`；guardian 暂停或被外部 `SIGKILL` 时实际回收进程组并保留 `reconcile_required`。

### 2026-12-05 Linux 容器复验（`linux/arm64`，16 GiB Docker VM）

将本机 Docker Desktop VM 内存调至 16 GiB（`MemoryMiB: 16384`）后，直接运行 `./scripts/run-linux-runtime-probe.sh`（独立 PID 命名空间、`--init`、`--network none`、`--rm`）编译并执行全量 17 项场景，纯退出码为 `0`（已移除临时镜像 `orbyt-runtime-probe:local`）：

| 场景 | 原始 Codeg（Linux） | 加监督层（Linux `ManagedCodegAdapter`） |
| --- | --- | --- |
| 启动 / 查询 | `running`，2 条事件，`47/56` 存活，raw stderr 检出 token | `running`，2 条事件，`380/389` 存活，清理后 `stopped` 且 `groupPresent=false` |
| 取消 / 超时 | 均 `settled`，但孙进程 `102` / `148` 仍存活 | 取消（`452/461`）与超时（`524/533`）均 `stopped`，Agent/孙进程/PGID 全部退出 |
| daemon 崩溃 | `before-start` 仍 `reserved`；`after-start` 残留 `236/245` | `before-reserve` / `before-start` / `during-start`（`702/711`）/ `after-start`（`775/784`）均 `reconcile_required` 且进程组退出 |
| Codeg 崩溃 / 重启 | `get` 返 `404`，残留 `282/291` | `get` 返 `404`，`846/855` 与进程组退出，保持 `reconcile_required` |
| guardian 暂停 / 被杀 | — | `guardian-paused`（`944/953`）与 `guardian-crash`（`1016/1025`）均回收进程组并保持 `reconcile_required` |

全部托管采样中 `forwardedOutputBytes=0`、`agentControlKeys=[]`、`descendantControlKeys=[]`、`agentInheritedDiscovery=false`、`descendantInheritedDiscovery=false`。Step 1 的 Mock Agent 跨平台（macOS + Linux）进程树与崩溃对账门禁已闭环；真实编码 Agent（Codex/Claude Code/OpenCode）在 Step 4 接入前仍须经同等探针验证后方可开放无人值守自动重试/改派。

## 2026-12-11 工程代号改名

- 控制面补丁目录从 `apps/api/src/orbyt/` 迁至 `apps/api/src/enoia/`。`apps/api/src/database/orbyt-schema.ts` 与 `orbyt-v2-schema.ts` 分别迁至同目录的 `enoia-schema.ts` 与 `enoia-v2-schema.ts`。
- 迁移文件从 `apps/api/drizzle/0079_orbyt_*.sql`–`0088_orbyt_*.sql` 改为同编号的 `*_enoia_*.sql`。`apps/api/drizzle/meta/` 中的 journal 与快照随迁移同步。
- Web 补丁路径中的 `apps/web/src/components/chat/orbyt-chat-{panel,dock}.tsx`、`apps/web/src/components/settings/orbyt-workflow/` 以及 `apps/web/src/routes/_layout/_authenticated/dashboard/settings/projects/$projectId/orbyt-workflow.tsx`，对应路径段分别变为 `enoia-chat-{panel,dock}.tsx`、`enoia-workflow/` 与 `enoia-workflow.tsx`。
- 上游 Codeg 的包与二进制仍使用 `codeg` / `codeg-server` 等原生名称。集成层传入 `codeg-server` 的 `CODEG_ORBYT_MANAGED` 改为 `CODEG_ENOIA_MANAGED`。
