---
status: accepted
date: 2026-12-05
---

# Orbyt 融合底座与 Phase 1 实施方案

> **方案状态说明**：本方案已获用户授权执行（2026-12-05），基于已确认决策 [ADR 0002](../decisions/0002-采用状态机中枢替代多Agent点对点互聊.md)–[ADR 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) 与 [PRD R-01–R-06](../product/prd.md) 推进。当前 **Phase 1 Step 1–4（`R-01`–`R-06`）已全部完成全栈实现、自动化实库安全回归、双端独立只读异构复审（P0 清零）与公网真仓/真 `codex-acp` 全闭环手测并关闭**；下一步仅需完成 [backlog `V-04`](../backlog.md#待验证已落地但缺完整验证证据) 的 1 个真实内部小项目端到端交付复盘，即可通过 Phase 1 出口门禁准入 Phase 2（在此之前继续禁止开放无人值守自动重试或改派）。

---

## 一、核心实施策略与上线否决门禁

1. **一步到位，不写过渡架构**：首期直接落地「服务端托管 + 成员个人电脑出站 WSS 反连」同一套协议闭环（[runtime-and-protocol.md](../architecture/runtime-and-protocol.md)），不先写本地直连硬编码版本再推翻重来。
2. **先验 Codeg 无头可控性，再接对话与看板**：Phase 1 首要技术风险是控制面与本机 Agent 之间的“脑裂双跑”。因此**第一步必须先在 Linux 托管机与个人 Mac 上实测 Codeg 无头内核（`codeg-server`）能否可靠按 `runId` 创建、查询、取消并彻底终止子进程树**。
   - **上线否决条件**：若选定版本的 Codeg 无头入口无法可靠关联本地执行实例或无法保证进程树退出，必须先在 `packages/runtime-daemon` 补齐薄适配与进程监督，在此之前严禁开放自动接单重试或自动改派。
3. **Phase 1 角色与工作流范围边界**：Phase 1 在仓库 `skills/` 冻结 `architect`、`developer`、`reviewer`、`qa` 四份静态产物与权限契约（对应 `R-01` / `R-06`），在共享写入口校验显式前置阻塞依赖，先跑通研发单闭环；四角色界面可覆盖版本化模板、可配置多阶段工作流引擎与独立审阅自动触发/打回熔断按 `R-07`–`R-09` 归入 Phase 2，避免首期范围膨胀。

---

## 二、前置决策闭环与开发就绪度判断

| 原事项编号 | 状态 | 已拍板结论（[ADR 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)） | 对应步骤 |
| --- | --- | --- | --- |
| 原 `D-01` | **已拍板** | 远端主仓 `https://github.com/ReturnMars/Orbyt.git`，主分支 `main`，锁定 Kaneo 与 Codeg 明确 commit 子目录导入并记录上游 SHA 与最小补丁清单 | Step 1 |
| 原 `D-02` | **已拍板** | 首期优先打通 **GitHub**（受控推送、PR 查重/创建与状态关联），保留受控 Git 适配器接口以兼容后续扩展 | Step 4 |
| 原 `D-03` | **已拍板** | 首期内置 **OpenAI-Compatible + Anthropic 原生**双通道模型适配器；成员/项目级每日 Token 限额维持归属 Phase 3（`R-10`） | Step 3 |

**就绪度判定**：
- **Step 1（`R-01`）已全量闭环**：Git 主仓、双底座锁定导入、`packages/*` 与 `skills/` 静态契约、`packages/runtime-daemon` 进程组监督与持久化账本、`apps/runtime-core` 控制环境变量剥离安全补丁、`verify:kaneo` 以及 **macOS + Linux 容器双平台 `probe:runtime-core`** 均已通过实测与独立审阅（详情见 [UPSTREAM.md](../../UPSTREAM.md)）。
- **Step 2（`R-02`、`R-06` 底座）已完成全量验收并关闭 `R-02`**：6 张 Drizzle 增量表迁移（`0079_orbyt_step2_tables.sql`）、`@orbyt/protocol` v1 帧与 `RESUME_ACK`、`@orbyt/runtime-scheduler` 与 `/api/runtime/v1/ws` + `/api/orbyt/*` 网关/守卫、`@orbyt/runtime-daemon` 出站 WSS 反连/事件缓冲/`realpath` 白名单，以及 `apps/web`「Runtimes」管理视图均已落地，先后通过 `verify:step2-db`、`verify:step2-runtime`、全量 TS/Rust 门禁、双端独立只读异构复审（P0 清零）及真实浏览器经 `https://orbyt.sneezio.com` 公网 HTTPS/WSS/SSE 5 步手测。
- **Step 3（`R-03`、`R-04`、`R-05`）已完成实现与自动化实库验收**：落地 `0080_orbyt_step3_chat_sessions.sql`、`@orbyt/chat-orchestrator` AES-256-GCM + AAD 凭据加密（单变量 `ORBYT_CHAT_MASTER_KEY`）与 OpenAI-Compatible + Anthropic 原生双通道适配器、固定解析 IP 且禁重定向 SSRF 出站防护、三侧 RBAC 上下文装配与裁剪、共享 `tx` 写命令与并发幂等提案确认事务、`/api/orbyt/workspaces/:workspaceId/chat/*` REST/SSE 路由，以及 `apps/web` 右侧可折叠对话面板、结构化提案确认卡片与双层 AI 模型设置页（21 份 i18n）；全部 14 阶段 516 项 `verify:step3-chat` 实库安全断言、5,200 项 TS 单测与双端独立只读异构复审 P0 清零均已通过。
- **Step 4（`R-06`）已完成全栈实现、自动化实库回归、双端独立复审与公网真仓/真 Codex 全闭环手测（2026-12-07）**：落地 `0081_orbyt_step4_execution_delivery.sql`（`run_deliveries`、`ticket_runs_task_created_idx`、`project_orbyt_bindings` AES-256-GCM + AAD 凭据列）、`@orbyt/git-adapter`（禁 `force push`/禁推基准与保护分支/禁自动合入、bundle 祖先校验与 SSRF 固定 IP 防护）、`skills/` 四角色不可变快照装配（统一默认 1200 秒超时、`reviewer` 双重禁 `testCommand`）、`packages/runtime-daemon` 真实 `git worktree` 并发采集、受控 `agentHome` 与受控 Bundle 上传、控制面三段式短事务 `DeliveryService`（`pushedAt` 里程碑断链重试、归档工作空间/项目 fail-closed、Run REST/SSE 游标续传、原生 GitHub Webhook `push`/`pr` 防二次移列守卫），以及 `apps/web` 共用任务执行与交付面板（独立页 + `?taskId=` 抽屉）与项目设置「Runtime 执行」绑定表单（Callback Ref 卸载清空 PAT、零缓存驻留、全部 21 份 i18n 227 项新键）；全部纯 TS/Rust 门禁、`verify:step4-execution`、30 秒探针、双端 P0 清零复审，以及 `https://orbyt.sneezio.com` 真实 `codex-acp` + 真实 GitHub 测试仓单任务建 PR/移列、双任务并发 Worktree 与 30 秒超时转 `Blocked` 均实测通过。待完成 [backlog `V-04`](../backlog.md#待验证已落地但缺完整验证证据) 的 1 个真实内部小项目复盘后进入 Phase 2。

---

## 三、Phase 1 分步实施顺序（不虚构精确人天，按里程碑与客观门禁推进）

按照 [Antigravity 三方协作规范](../engineering/collaboration-and-workflow.md)，每一步由主代理统筹拆解，**Codex CLI（`gpt-6.2-sol` / `xhigh`）先落地逻辑、Schema、协议与自动化测试 → 主代理核验契约 → UI 子代理实现对应界面与 UX**。

### Step 1：Monorepo 建库与双底座无头验证（对应 `R-01`，**已完成全量验收**）
- **实施内容**：
  1. 在仓库根目录初始化 Git（主分支 `main`、关联远端 `https://github.com/ReturnMars/Orbyt.git`）并创建 `pnpm-workspace.yaml` / `turbo.json`；
  2. 锁定上游 commit 引入 Kaneo（`apps/api`、`apps/web`、原生 `packages/*`）与 Codeg 无头 Rust 源码（`apps/runtime-core`，剥离 Tauri 与 Codeg Next.js 前端），完整保留原始 `LICENSE` 与 `NOTICE`；
  3. 建立增量包骨架与 `skills/` 下 `architect`、`developer`、`reviewer`、`qa` 四份静态契约文件：`packages/protocol`、`packages/runtime-daemon`、`packages/runtime-scheduler`、`packages/chat-orchestrator`、`skills/`；
  4. 编写最小探针测试，在个人 Mac 与 Linux 容器中实测 `runtime-core` 创建会话、查询状态、取消与杀子进程树（含模拟 daemon 在调用前后崩溃的对账恢复）。
- **完成标准（客观验收）**：
  - 干净环境启动 `apps/api`、`apps/web`、PostgreSQL 与 1 个无头 `runtime-core` 均健康就绪；
  - 原生 Kaneo 建项目、建单、拖列、API/MCP 回归通过；
  - 纯 TS 校验与单元测试在不依赖 Rust 工具链的环境下独立通过；
  - Mac 与 Linux 均通过 `runtime-core` 启动/查询/取消/进程树彻底退出的实测验证。

### Step 2：多机出站 WSS 协议、增量表与断连恢复（对应 `R-02`、`R-06` 底座，**已完成全量验收并关闭 `R-02`**）
- **实施内容**：
  1. 在 `apps/api` 增加 5 张 Drizzle 增量表迁移（`runtime_nodes` 仅存 `token_id` 与不可逆哈希 `token_hash`、`ticket_runs`、`run_events`、`chat_proposals`、`chat_model_configs`，及 `project_orbyt_bindings` 绑定真实列 ID）与全部关键部分唯一索引；
  2. 在 `packages/protocol` 落地 v1 帧 Schema 与校验测试；
  3. 在 `packages/runtime-scheduler` 实现 `/api/runtime/v1/ws` 网关、节点 Token 签发与不可逆哈希校验、`sessionEpoch` 递增、15s 心跳 / 45s 离线检测、共享写入口显式前置依赖校验、两阶段 `RUN_OFFER → RUN_ACCEPT → 事务锁与 fence → RUN_START` 与 `EVENT_ACK`；
  4. 在 `packages/runtime-daemon` 实现出站 WSS 重连（指数退避+抖动）、本地持久化事件缓冲、`RESUME` 对账、仓库白名单 `realpath` 校验与薄 Codeg 适配器；
  5. UI 子代理基于后端契约落地「Runtimes」管理视图（在线/离线/槽位/暂停接单/吊销 Token）。
- **完成标准（客观验收）**：
  - 1 台托管节点 + 1 台 NAT 后个人 Mac 同时接入，界面 **3 秒内**展示在线状态与可用 Agent；
  - 断网 **45 秒**判 `offline`，恢复网络后 **10 秒内**自动重连对账；吊销 Token 后 **5 秒内**断开且拒连；
  - 故障注入测试（双认领竞态、旧会话帧、丢 ACK、控制面/daemon 重启）证明：同一工单绝无第二个 Agent 进程、已提交事件不丢不重、未获退出确认前拒绝改派。

### Step 3：双层模型配置、三侧上下文与对话提案闭环（对应 `R-03`、`R-04`、`R-05`，**已完成实现与自动化实库验收**）
- **实施内容**（按 [ADR 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) 内置 **OpenAI-Compatible + Anthropic 原生**双通道模型适配器）：
  1. 实现 `chat_model_configs` 加密存储（AES-256-GCM + AAD 绑定）、团队默认与个人自配解析（个人失败显式报错，**不静默扣团队额度**）及出站 SSRF 校验；
  2. 实现 `packages/chat-orchestrator` 三侧上下文装配器（按用户 RBAC 过滤、Token 预算裁剪）与只读查询工具集；
  3. 实现 `chat_proposals` 提案确认事务（幂等锁、乐观版本与依赖校验、提交后触发派单，确保看板点击与对话确认走同一业务命令）；
  4. UI 子代理落地统一界面右侧可折叠对话面板、提案确认卡片（含确认/取消/过期/冲突态）及「工作空间/个人 AI 模型设置页」。
- **完成标准（客观验收）**：
  - 对话请求拆 3 个带串行依赖的子任务时，确认前数据库新增工单为 **0 条**；并发双点确认后恰好生成 **3 条子单 + 2 条依赖** 且返回同一回执；
  - 提案生成后若有人在看板改了目标工单，确认旧提案返回 `409`；
  - 权限越权测试证明无权项目上下文不进入模型请求、引用他人个人模型返回 `403`、个人端点故障时团队端点调用 **0 次**、库表与日志无明文 Key。

### Step 4：真实仓库 Worktree 并发闭环与超时熔断（对应 `R-06`，**已完成全栈验收与公网真仓/真 Codex 全闭环手测，出口复盘见 `V-04`**）
- **实施内容**（按 [ADR 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) 首期优先打通 **GitHub** 适配器）：
  1. 将 Step 1 落盘的 `skills/` 四角色静态契约接入派发快照装配；
  2. 跑通任务派发 → 独立 `git worktree` & 独立分支 → 调用 Codeg ACP Agent（Codex / Claude Code）→ 实时流式回传阶段日志/Diff/自测输出/Token 用量 → 受控推送与创建 PR（禁强推、禁自动合入）→ 按 `project_orbyt_bindings` 真实列 ID 推进至待人工确认列；
  3. 跑通硬超时终止进程树、保留现场分支并自动转 `Blocked`；
  4. UI 子代理在任务详情页集成执行进度、实时日志、Diff 摘要与 PR 入口。
- **完成标准（客观验收）**：
  - 托管节点与个人 Mac 节点各完成至少 1 次获批派发，同仓库并行 2 个任务各自生成独立 Worktree 与分支且互不干扰；
  - 统一界面可完整查看执行进度、Diff 摘要、自测退出码与 PR 链接；
  - 将超时设为 **30 秒**跑长任务，核验子进程树彻底退出、分支现场保留且任务状态自动转 `Blocked`。

---

## 四、后续阶段衔接（Phase 2 / Phase 3 概要）

Phase 1 跑通并拿 1 个真实内部小项目完成端到端交付复盘后，再进入：
- **Phase 2（`R-07`–`R-09`）**：落地 `packages/workflow-engine`（自定义工作流、0→1 架构依赖硬拦截、独立只读异构审阅自动触发与 2 轮打回熔断、界面完整审阅验收闭环）及对话配置工作流；
- **Phase 3（`R-10`–`R-11`）**：落地 Token/成本统计与预算熔断、仅 `Human Acceptance`/`Blocked` 推送的 IM 通知，以及复用 Codeg 端口桥接与 `browser-agent` 的测试环境预览与浏览器反向挑刺验收。
