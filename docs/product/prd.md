---
verified: 2026-12-11
---

# 产品需求文档（PRD）：一念（Enia）首期至三期开发范围

> **品牌与工程代号说明（[决定 0019](../decisions/0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) · [决定 0020](../decisions/0020-将仓库更名为Enia且M1起新工程底座全面启用Enia标识.md)）**：本产品正式命名为 **一念（Enia）**，Slogan 为「**心念起，万物成**」；主仓已更名为 `ReturnMars/Enia`，M1 起新工程底座全面启用 `Enia` 标识，下文历史基线中的 `Orbyt` 为 Phase 1–2 早期兼容代号。

> **范围与状态说明**：本文档覆盖 Orbyt 融合架构（Kaneo 控制面 + Codeg 无头执行面）的 Phase 1–3 与 `R-12` 范围。当前 **Phase 1（`R-01`–`R-06`，Step 1–4）与 Phase 2（`R-07`–`R-09`，Step 5–7）均已完成全栈实现、自动化隔离实库 + 真实无头 Codeg 安全回归及双端独立只读异构复审（全部 P0 清零）并关闭**（剩余手测与复盘见 [backlog `V-04`–`V-06`](../backlog.md#待验证已落地但缺完整验证证据)）；Phase 3（`R-10`–`R-11`）与独立产品化专题（`R-12`）尚未实现。
>
> **AI-Native 演进范围（`ADR 0008`–`0014`）**：2026-12-09 已通过 [ADR 0008](../decisions/0008-升维为通用可验证交付平台并以待我决定为首页.md)–[ADR 0014](../decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) 确立 AI-Native 演进底座，其中 **Phase A（`R-13`）已完成实现、16 项自动化隔离实库回归与双端独立复审（P0=0）并关闭**；**Phase B（`R-14`，Slice 1 无仓 PRD 交付闭环）**已于 2026-12-10 完成 B1–B4 全栈实现与检查点提交，待收口第 3 轮只读复审 6 项后端边界 `P0` 与真实浏览器手测（含 `V-06`）；Phase C–D（`R-15`–`R-16`）尚未编码实现，详见 [2026-12-09 实施方案](../proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md)。
>
> **v3 极简 4A 研发协同与公司级技术架构规范升级（`ADR 0015`–`0018`，`R-17`，2026-12-11 总审定稿）**：在保留上述已实现底座的前提下，上层产品流程与架构体验已全面升级对齐至 2026-12-11 [Orbyt研发全流程与任务池全景图.html](../records/261211/Orbyt研发全流程与任务池全景图.html) 与 [Orbyt系统交互原型.html](../records/261210/Orbyt系统交互原型.html)（核心变更：L1–L5 能力矩阵、50 万字大 PRD MinIO H2 `DocChunk` 分块、16 份人机共用规范库、Gate 1 放行双驱动 P0 锁 P1 与 `S4-01` 测试左移、T1/缺陷快捷直入通道、取消独立人工 Gate 2 改由确定性校验 + `S3-03` 独立只读代码审查自动合并与 `TaskAlert` 异常预警、以及 `Test → Staging → Prod` 精准发布）。下方 `R-01`–`R-12` 保留作为 Phase 1–3 历史基线与验收记录；v3 / M1–M3 目标架构与实施任务包见 [总体技术架构 v3](../architecture/orbyt-target-architecture-v3.md)、[工程实施规范 v2](../engineering/orbyt-engineering-implementation-v2.md) 与 [M1 实战任务池包](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)（待产品侧汇总完整新版 4A PRD 后再全量刷新本页正文）。

---

## 一、背景、目标与范围边界

### 目标（已确认目标）
将 **Kaneo（MIT）** 与 **Codeg 无头执行内核（Apache-2.0）** 融合至统一 `pnpm` Monorepo，交付一套单一界面的 AI 团队协作与研发交付平台，实现：
1. **统一界面双驱动**：既能通过看板/表单点击操作，也能通过持有全链路上下文的对话 AI 完成需求梳理、拆单、工作流配置与任务派发；
2. **多机一步到位执行**：同一套协议同时支持服务端托管 Runtime 与成员本机出站 WebSocket 反连接入 Codex / Claude Code / OpenCode；
3. **可控的研发治理闭环**：落地 0→1 串行架构依赖锁、人工审批门控、首批 4 类核心虚拟角色、独立写审分离与熔断机制。

### 明确不在 Phase 1 范围内的事项（防止范围蔓延）
- 复杂的拖拽式图形化工作流画布编辑器（Phase 2 先以结构化规则表单 + 对话配置为主）；
- 企业级 SAML/LDAP/企微/钉钉 SSO 与多租户计费系统；
- 内置独立 Wiki/在线协同文档系统（文档资产统一放 Git，平台存路径与摘要）；
- 自动向生产环境静默发布（生产发布必须保留独立人工闸门）。

---

## 二、用户角色与核心流程

### 人类角色
| 角色 | 核心操作 | 权限边界 |
| --- | --- | --- |
| **工作空间管理员 / 团队负责人（Leader）** | 建项目、配团队默认对话 AI 模型、管成员权限、配自定义工作流与审批门控、拍板需求与验收合入 | 拥有工作空间全局配置与审批放行权；不可查看其他成员的个人私有 API Key 明文 |
| **研发成员（Developer）** | 通过 `runtime-daemon` 将个人电脑注册为个人/共享 Runtime；在统一界面认领/派发任务、配置个人对话 AI 模型、审阅 Diff 与 PR | 仅能操作有权限的项目；个人 Runtime 默认仅本人可派单，显式开启“团队共享”后才对项目成员开放 |
| **产品 / 业务协作者（Requester）** | Phase 1 在统一界面通过对话 AI 提需求、确认范围卡片、查看进展；Phase 2（`R-09`）上线完整交付验收报告查看与一键通过/打回 | 只读代码 Diff 与预览报告，无权修改工作流规则、Runtime 配置或直接合入主分支 |

### 首批 4 类核心虚拟角色（已确认目标，见[决定 0006](../decisions/0006-首批内置架构研发审阅测试四类核心虚拟角色.md)）
1. **架构师（`architect`）**：0→1 业务蓝图、技术选型说明（须给场景依据，禁止无依据堆中间件）、架构/部署图与工程包目录命名规范。
2. **研发（`developer`）**：在锁定契约与划定目录边界下，于独立 `git worktree` 编码、补单测、产出 1 屏完工交接单。
3. **独立审阅（`reviewer`）**：强制全新空白只读上下文（优先异构模型），按 P0（必改）/ P1（评估）/ P2（记录）输出只报不改审阅单。
4. **测试验收（`qa`）**：执行自动化检查与正/反向挑刺场景验证，生成带实测输出/截图的验收报告供人工确认。

### 核心端到端流程（0→1 衔接 1→100）
```text
[需求输入(对话/表单)]
   → (提案卡片确认) → [Backlog / 拆单]
   → 【人工卡点 1: 批准进入 Ready】
   → 若 0→1 新项目: [架构师单(串行高优)] → 产出蓝图/工程骨架并合入基线 → 解锁下游开发依赖
   → [研发单(多模块独立 Worktree 并行)] → 提交 PR 与完工交接单
   → [独立审阅单(全新只读上下文)] ──(有 P0)──→ 自动打回研发(≤2 轮，超限转 Blocked 叫人)
   → (无 P0) → [测试验收单(正/反向实测)]
   → 【人工卡点 2: 人类查验收报告/Diff → 批准合入或打回】
   → [Done / 沉淀项目记忆]
```

---

## 三、功能需求清单与可验证验收标准

> 需求编号 `R-01`–`R-12` 与 [backlog.md](../backlog.md) 一一对应，稳定不复用。

### Phase 1（P0 · 最小闭环底座）

#### R-01 统一 pnpm Monorepo 与双底座源码整合
- **来源与价值**：[决定 0003](../decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)、[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)；掌控全量开源源码并消除双系统割裂。
- **状态与实现度**：`已确认目标`｜`已实现并完成双平台验收（2026-12-05：Monorepo 整合、skills/ 契约、无 Rust TS 门禁、Kaneo 端到端回归、macOS 与 Linux arm64 容器进程树监督及环境隔离探针均实测通过并经独立只读审阅 Approve，详见 UPSTREAM.md）`。
- **前置条件**：遵循[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)（主仓 `https://github.com/ReturnMars/Orbyt.git`、主分支 `main`、锁定上游 commit 子目录导入）；开发机具备 Node 24+、pnpm、PostgreSQL、Rust/Cargo。
- **需求要求**：
  - 建立单一 `pnpm` Monorepo，包含 `apps/api`（Kaneo 控制面）、`apps/web`（统一 Web 界面）、`apps/runtime-core`（Codeg Rust 无头内核，剥离 Tauri 桌面壳与 Codeg Next.js 前端）、独立 `packages/` 增量模块及 `skills/` 首批 4 类核心角色静态契约文件；
  - 保留上游 MIT 与 Apache-2.0 原始版权与许可声明文件（`LICENSE` / `NOTICE`）。
- **异常与边界**：控制面（TS）开发与测试必须能在不重新编译 Rust 内核的前提下独立运行；缺少 Rust 工具链时仅影响 `apps/runtime-core` 本地编译，不破坏控制面构建。
- **验收标准**：
  1. 在干净环境执行一键安装与启动脚本后，`apps/api`、`apps/web`、PostgreSQL 与至少 1 个 `runtime-core` 实例均正常启动并通过健康检查；
  2. 原生 Kaneo 看板创建项目、创建任务、拖拽状态列、API/MCP 健康检查均通过回归验证；
  3. 仓库中不包含 Codeg 前端页面与 Tauri 打包目标，且已锁定上游 commit 与保留 `LICENSE` / `NOTICE`；
  4. 未安装 Rust 工具链的环境下，纯 TypeScript 控制面与 `packages/*` 构建及单元测试可独立通过；
  5. 在 Linux 托管环境与个人 macOS 开发机上完成 `apps/runtime-core` 探针实测，验证可按 `runId` 创建会话、查询状态、取消并彻底终止子进程树（Phase 1 上线否决门禁）。

#### R-02 一步到位多机 Runtime 出站反连与状态管理
- **来源与价值**：[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)；兼容服务端托管算力与个人笔记本（NAT 后随时上下线）。
- **状态与实现度**：`已确认目标`｜`已完成全量实现与验收（2026-12-05：自动化实库/WSS 故障注入回归 verify:step2-runtime、双端独立只读异构复审 P0 清零、以及真实浏览器经 https://orbyt.sneezio.com 公网 HTTPS/WSS/SSE 完成双节点 3 秒内上线、暂停/恢复接单、45 秒离线与 10 秒内重连递增 sessionEpoch、5 秒内吊销断开与 401 拒连全部 5 项实测通过，并已修复手测截图发现的心跳相对时间符号与窄屏筛选条裁切问题）`。
- **前置条件**：控制面已启动并提供 WebSocket 注册端点；节点持有有效注册 Token（绑定归属人或工作空间）。
- **触发与预期结果**：
  - 服务端托管节点与成员本机 `runtime-daemon` 均通过**出站 WSS 长连接**主动连向控制面；节点的归属人（`owner_user_id`）与可见范围（`visibility`：`team`/`personal`/`shared`）在签发节点 Token 时由控制面权威绑定（**不轻信客户端自报**），节点在 `HELLO` 帧仅上报系统平台、已检测到的可用 Agent 列表（`codex`/`claude`/`opencode` 等）、最大并发数 `maxConcurrency` 与已映射的逻辑仓库标识列表 `repoIds`（真实宿主机目录路径白名单仅保存在节点本地配置，控制面不接收也不信任对端直传绝对路径）；
  - 每 15 秒发送心跳并上报当前运行槽位；控制面 45 秒未收心跳自动标记节点 `offline`；
  - 节点断网/休眠恢复后自动指数退避重连，重连后向控制面同步本机残留运行任务状态；
  - 统一界面提供「Runtimes」视图，实时展示全部在线/离线节点、并发占用与可用 Agent，并允许管理员或本人暂停接单（`draining`）或吊销节点 Token。
- **异常与边界**：
  - 无效或已吊销 Token 握手返回 `401` 并立即断开；
  - 同一 `nodeId` 重复连接时分配递增 `sessionEpoch`、采用最新会话并优雅关闭旧连接，防止双写；
  - 个人笔记本合盖断连时，已在排队的未领用任务保留在队列中不丢失；已下发运行中的任务超过心跳宽限后标记 `interrupted`，**但严禁仅凭离线或租约过期自动释放执行锁**——须收到节点进程树退出确认或经人工在界面核实隔离后才允许重试或改派。
- **验收标准**：
  1. 同时接入至少 1 个服务端托管 Runtime 与 1 个位于 NAT 后的个人 Mac Runtime，界面 3 秒内实时反映两台节点在线状态与 Agent 列表；
  2. 人为断开个人机网络超过 45 秒，界面状态转为 `offline`；恢复网络后 10 秒内自动重连恢复 `online`；
  3. 吊销某节点 Token 后，该节点连接在 5 秒内被服务端主动断开且重连被拒。

#### R-03 内嵌对话 AI 面板与三侧上下文装配
- **来源与价值**：用户 2026-12-04 融合愿景；提供类 NocoBase Studio 的自然语言交互体验，同时不脱离统一看板。
- **状态与实现度**：`已确认目标`｜`已完成全量实现与验收（2026-12-06：0080 对话持久化表、packages/chat-orchestrator 三侧上下文装配与 Token 裁剪、4 项只读工具与 SSE 流式编排、apps/web 右侧可折叠对话面板及看板 ?taskId= 抽屉作用域自动切换均通过 5,200 项 TS 单测、verify:step3-chat 516 项实库安全回归、双端独立只读异构复审 P0 清零，以及 https://orbyt.sneezio.com 真实浏览器外部模型端到端手测）`。
- **前置条件**：当前工作空间或当前用户已配置至少一个可用对话 AI 模型（`R-04`）。
- **触发与预期结果**：
  - 在统一 Web 界面右侧提供可折叠的「Orbyt 对话面板」，支持按**全局 / 当前项目 / 当前任务**三级上下文自动切换；
  - 每次发消息时，后端 `chat-orchestrator` 按当前用户权限动态装配三侧上下文（控制面项目/列/任务/工作流/依赖；执行面在线 Runtime/并发/关联任务 Diff 与日志摘要；仓库规范索引 `AGENTS.md`/角色模板摘要）并执行 Token 预算截断；
  - 对话支持只读查询工具（查项目进度、查阻塞单、查在线 Runtime、查任务执行日志与 Diff 摘要）并流式输出回答。
- **异常与边界**：
  - 上下文装配必须严格受限于当前登录用户的 RBAC 权限，**严禁把无权访问的项目任务或他人私有 Runtime 注入 Prompt**；
  - 上下文超长时按优先级裁剪（保留当前任务与工作流规则 > 摘要化历史评论 > 截断长日志），并在界面提示已折叠过长内容；
  - 上游 LLM 超时或报错时返回清晰错误提示与重试按钮，不卡死对话会话。
- **验收标准**：
  1. 在某项目页内打开对话面板询问“当前有哪些在线 Runtime、分别空闲几个槽位、有哪些未完成阻塞单”，AI 回答与数据库及实时 Runtime 状态 100% 一致；
  2. 使用无权访问项目 B 的账号在全局对话中询问项目 B 信息，工具调用被权限层拦截，回答中不泄露项目 B 任何数据；
  3. 切换「全局 / 指定项目 / 指定任务」三级视图时，装配的上下文范围随之切换；当历史评论或日志超出 Token 预算时，后端按优先级裁剪并在界面明确提示已折叠过长内容。

#### R-04 双层模型配置（团队统一与成员自配）
- **来源与价值**：[决定 0005](../decisions/0005-对话AI模型支持团队统一配置与成员个人自配.md)、[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)；兼顾开箱即用与成员自备模型自由。
- **状态与实现度**：`已确认目标`｜`已完成实现与自动化实库验收（2026-12-06：ORBYT_CHAT_MASTER_KEY 单主密钥 AES-256-GCM + AAD 绑定加密、OpenAI-Compatible + Anthropic 原生双通道适配器、固定解析 IP 且禁重定向 SSRF 防护与可选 ORBYT_MODEL_SSRF_ALLOWLIST、个人故障不回退团队额度、改 baseUrl/provider 强制重填 apiKey、非受控零 DOM 明文密码框及工作空间/个人 AI 模型设置页均通过 verify:step3-chat 与双端独立只读异构复审 P0 清零）`。
- **前置条件**：工作空间存在管理员与普通成员；后端已配置主加密密钥（AES-256-GCM）；首期内置 **OpenAI-Compatible + Anthropic 原生**双通道模型适配器（成员/项目级每日 Token 限额归属 Phase 3 `R-10`）。
- **触发与预期结果**：
  - 管理员可在「工作空间设置 › AI 模型」添加/编辑/测试连通/停用团队默认模型配置；
  - 成员可在「个人设置 › 我的 AI 模型」添加/测试/启用个人模型覆盖；
  - 调用解析优先级严格为：`成员个人已启用配置` > `工作空间默认配置`；若两者均未配置，对话面板明确引导至设置页。
- **异常与边界**：
  - API Key 落库前使用主密钥加密，API 响应仅返回脱敏掩码（如 `sk-****1234`），禁止返回明文或写入应用日志；
  - 个人模型连通失败、鉴权失败或模型不可用时**必须显式报错提醒用户排查或手动切换，严禁静默回退扣减团队额度**。
- **验收标准**：
  1. 管理员配置团队默认 Key 后，未自配的成员可直接对话成功；
  2. 成员启用个人配置后，实测请求路由至个人配置端点且后台日志/数据库无明文 Key；
  3. 另一成员尝试通过 API 读取或引用他人个人模型 ID 时返回 `403`。

#### R-05 对话写操作提案确认机制（ASK / ALLOW）
- **来源与价值**：保障“人类守门”原则，避免自然语言误解导致批量脏建单或意外消耗算力。
- **状态与实现度**：`已确认目标`｜`已完成实现与自动化实库验收（2026-12-06：chat_proposals 行锁并发幂等确认、target_fingerprint 乐观锁 409 PROPOSAL_STALE、15 分钟过期 410 PROPOSAL_EXPIRED、共享 tx 写命令与 DEPENDENCY_BLOCKED/活动运行锁守卫、结构化提案确认卡片与全量知情披露/回执直达链接均通过 verify:step3-chat 与双端独立只读异构复审 P0 清零）`。
- **触发与预期结果**：
  - 对话 AI 发起任何**写操作或派单动作**（Phase 1 涵盖批量创建任务/子任务与依赖、修改任务状态、正式下发任务至 Runtime；Phase 2 起进一步涵盖调整工作流规则与角色模板）时，**不直接落库**，而是创建一条带 `proposalId` 和过期时间的待确认提案，在对话流中渲染结构化「提案确认卡片」（展示操作明细、受影响对象、目标 Runtime/角色）；
  - 用户点击「确认执行」后，后端校验操作人权限、提案未过期且未被重复执行（幂等锁），再真正落库或下发，并在卡片上回显执行结果与新生成的任务链接；用户点击「取消」或修改参数后重新确认。
- **异常与边界**：
  - 重复点击「确认执行」保证幂等，绝不重复建单或重复派发两次 Agent；
  - 提案创建后若底层目标任务/状态已变化（乐观锁版本冲突），拒绝执行并提示重新生成提案。
- **验收标准**：
  1. 在对话中指令“根据以上需求拆成 3 个子任务并建立串行依赖”，界面先出确认卡片，此时数据库任务数为 0；点击确认后一次性生成 3 条任务及正确依赖关系；
  2. 连点两次确认按钮或重放确认请求，仅执行一次；
  3. 提案生成后若有人在看板提前修改了目标任务状态或字段，再确认旧提案返回 `409` 版本冲突并提示重新生成；
  4. 超过默认 15 分钟有效期的提案点击确认时被后端拒绝，不执行写操作。

#### R-06 多机 Runtime 任务下发与 Worktree 隔离执行
- **来源与价值**：[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)、[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)；打通控制面到 Codeg 无头内核的端到端代码执行闭环。
- **状态与实现度**：`已确认目标`｜`已完成全栈实现、自动化实库回归、双端独立只读异构复审与公网真仓/真 Codex 全闭环手测并关闭（2026-12-07：0081 迁移与 run_deliveries、@orbyt/git-adapter、skills/ 四角色契约装配、双真实 Codeg Worktree 并发与 30 秒硬超时清理、Run REST/SSE 续传、执行交付面板与「Runtime 执行」绑定页及 21 份 i18n 均已通过门禁与 P0 清零复审，并于 https://orbyt.sneezio.com 实测通过真实 codex-acp + 真实 GitHub 测试仓单任务自动建 PR/移列、双任务并发 Worktree 与 30 秒超时转 Blocked；内部小项目复盘出口门禁见 backlog V-04）`。
- **前置条件**：目标项目已绑定 Git 仓库地址；存在至少 1 台在线且具备目标 Agent 能力的 Runtime 节点；任务已被批准进入可执行状态（`Ready`）。
- **触发与预期结果**：
  - 控制面通过界面点击或对话提案确认，将任务打包为标准 `TaskDispatchPayload`（含 `runId`、`fence`、逻辑 `repoId`、基准提交 `baseCommit`、目标角色对应的 `skills/` 静态规范提示词、任务描述/验收清单、允许修改路径提示 `allowedPathsHint` 与单次硬超时 `timeoutSec`；成本预算上限属 Phase 3 `R-10` 可选扩展）经 WS 下发给目标 Runtime；
  - 控制面在共享写入口的同一数据库事务内校验任务处于 `Ready`、若存在显式前置阻塞关系（Kaneo 原生 `task_relation`）须均已到达 `Done`（Phase 2 `R-07` 再扩展为可配置多阶段工作流引擎），原子将任务置为 `In Progress` 并写入执行锁（`run_lease` + `fence`，防同一任务重复下发）；
  - Runtime 节点按本地白名单映射 `repoId` 并在目标仓库下创建独立 `git worktree`（分支如 `orbyt/<task-key>-<run-short-id>`），调用本地 `runtime-core`（Codeg ACP 引擎）启动指定 Agent（如 Codex / Claude Code）；
  - 执行过程中实时流式回传关键事件（阶段日志、文件改动列表、最终 `git diff` 摘要、自测命令输出、Token 用量与受控创建的分支/PR 链接）写入控制面，结束后按项目绑定的真实列 ID（`project_orbyt_bindings`，严禁按列显示名称硬匹配）推进至待人工确认列（Phase 2 `R-07`/`R-08` 接入自动独立审阅与多阶段流转）。
- **异常与边界**：
  - 节点严格校验目标仓库路径经 `realpath` 规范化后位于其本地允许目录白名单内，防止符号链接与路径穿越读写无关目录；
  - 单次运行超过硬超时（默认 20 分钟，可配）由 Runtime 终止子进程树、保留现场分支并上报 `timeout`，控制面自动将任务置为 `Blocked`；
  - 若任务执行失败，保留完整错误日志与分支，不自动强制覆盖或强推主分支。
- **验收标准**：
  1. 从统一界面将 2 个属于同一仓库不同目录的任务同时下发至 Runtime，实测生成 2 个互不干扰的 `git worktree` 与独立分支，互不覆盖工作区；
  2. 在统一界面任务详情页可直接看到实时执行进度、最终 `git diff` 摘要与自测退出码；
  3. 模拟超时场景（如设超时 30 秒跑长任务），子进程树被彻底清理、分支保留且任务状态自动转 `Blocked`；
  4. 研发执行完成后能通过受控 Git 适配器推送独立分支并在首期目标平台 **GitHub**（[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)）创建/关联 PR，严禁 `force push` 或自动合入主分支；
  5. 传入指向本地允许目录白名单之外或含符号链接穿越的仓库映射路径时，节点拒绝执行并返回明确安全错误码。

> **Phase 1 出口门禁（准入 Phase 2 条件）**：`R-01`–`R-06` 全部通过验收，并以 **1 个真实内部小项目**完成端到端交付复盘后，再进入 Phase 2 开发。

---

### Phase 2（P1 · 自定义工作流与 4 角色治理闭环）

#### R-07 自定义工作流引擎与 0→1 串行依赖锁
- **状态与实现度**：`已确认目标`｜`已完成全栈实现、自动化隔离实库/Codeg 回归与双端独立只读异构复审（2026-12-07，Step 5–6 全量落地、P0 清零；公网真实模型/真仓浏览器手测见 backlog V-05）`。
- **核心要求**：
  - 支持项目级配置多套工作流模板（默认内置：`Fast 快速流` 适用于 1→100 小修改，`Standard 0→1 架构优先流` 适用于新项目/大模块）；
  - **依赖锁硬门禁**：在 Phase 1 显式前置依赖校验的基础上，全面升级为可配置工作流规则：当任务存在未到达 `Done` 的前置阻塞任务（如 0→1 架构任务未完成）时，后端拒绝将该子任务流转至 `Ready` / 派发执行，并返回明确阻塞原因；
  - **人工审批门控**：支持在任意状态跃迁配置“需指定角色人类批准”（默认锁定 `Backlog → Ready` 与 `Human Acceptance → Done`），无审批权限账号或 AI 代理不可绕过；
  - **双熔断**：自动独立审阅打回累计超过阈值（默认 2 轮，即第 3 次自动审阅仍发现 P0 缺陷）或单次执行硬超时，自动转 `Blocked` 并禁止继续自动派发（人工验收打回独立记录，不与自动审阅轮次混淆）。
- **验收标准**：前置架构单处于 `In Progress` 时，尝试通过 UI 或 API 将其下游研发子单拖入 `Ready` 被后端 `409` 拦截，架构单 `Done` 后自动解除拦截；无审批权限成员或 AI 尝试触发受保护跃迁返回 `403`；同一任务自动独立审阅第 3 次返回 P0 缺陷时自动进入 `Blocked` 停止派发。

#### R-08 首批 4 类核心虚拟角色模板与规范注入
- **状态与实现度**：`已确认目标`｜`已完成全栈实现、自动化隔离实库/Codeg 回归与双端独立只读异构复审（2026-12-07，Step 5–6 落地三层版本化覆盖、对话提案配置、跨节点只读候选检出、ACP 会话隔离与异构优先/同构降级标注、P0 清零；公网手测见 backlog V-05）`（[决定 0006](../decisions/0006-首批内置架构研发审阅测试四类核心虚拟角色.md)）。
- **核心要求**：
  - 在 Phase 1 静态 `skills/` 四角色契约基础上，开放工作空间级与项目级可版本化编辑覆盖（`architect`、`developer`、`reviewer`、`qa`）；
  - 接入工作流自动按角色路由：执行 `reviewer` 角色时，系统**强制新建空白只读会话**（禁止复用 `developer` 会话 ID、优先路由异构模型），输出结构化三级审阅清单（P0/P1/P2）；
  - 支持在对话 AI 面板中查看并通过提案卡片修改项目工作流步骤与角色规范。
- **验收标准**：研发任务流转至 `In Review` 后自动派发独立审阅 Run，日志可核验其 `sessionId` 与研发 Run 不同且工具权限为只读；审阅输出含 P0 时自动打回研发并递增自动审阅打回计数；项目级修改角色模板后，后续派发 Run 使用新版本模板并记录模板版本号。

#### R-09 结构化交付审阅与人工验收闭环
- **状态与实现度**：`已确认目标`｜`已完成全栈实现、自动化隔离实库/Codeg 端到端回归与双端独立只读异构复审（2026-12-07，Step 7 落地不可变验收决策、专用 approve/reject 命令、原生移列防绕过、全链路时间线、统一界面交付验收台与 21 份 i18n，严禁自动合入 PR、P0 清零；公网手测见 backlog V-05）`。
- **核心要求**：在统一界面任务详情页集成交付视图（改动摘要、实时 Diff、自测输出、审阅单、PR 链接、一键「验收通过」与「填写原因打回」），无需人工跳转终端即可完成拍板。
- **验收标准**：Leader 在浏览器内完成查看 Diff → 填写原因打回 → 自动重新派发修复 → 二次验收通过全流程，全链路时间线完整可追溯。

---

### Phase 3（P2 · 成本可观测性与浏览器自动验收）

#### R-10 可观测性、Token 统计与低噪通知
- **状态与实现度**：`已确认目标`｜`未实现`。
- **核心要求**：按项目、任务、角色、Runtime 节点维度汇总 Token 消耗与估算成本；支持配置单任务/项目预算预警与暂停；通过 Webhook/飞书/企微/站内信**默认仅在 `Human Acceptance` 与 `Blocked` 两个状态推送通知**。
- **验收标准**：正常流转过程不产生冗余群消息；进入 `Human Acceptance` 或 `Blocked` 后 10 秒内送达带直达链接的通知。

#### R-11 测试环境预览与浏览器自动验收
- **状态与实现度**：`已确认目标`｜`未实现`。
- **核心要求**：复用 Codeg 的端口桥接与 `browser-agent`（或标准 Playwright MCP），在 `qa` 角色执行阶段支持按正向与反向挑刺清单运行页面级验证，并将截图与 Console/Network 异常证据自动回传至任务验收报告。
- **验收标准**：通过端口桥接验证测试环境预览 URL 可达；`qa` 角色对测试 Web 页面跑通至少 1 条正向与 2 条反向挑刺用例，并将可点击查看的截图与 Console/Network 异常证据自动回传至统一界面验收卡片。

---

### 独立产品化专题（位于 Phase 2 之后 · Runtime 产品级接入与托管部署）

#### R-12 产品级 Runtime 一键接入 CLI、预编译二进制分发与团队托管 Docker 镜像
- **来源与价值**：消除开发者裸跑接入摩擦（手建目录、手拼 JSON/环境变量、前台挂终端），面向团队成员提供正式、长期可维护的个人端一键接入与团队共享托管池能力。
- **状态与实现度**：`已确认目标`｜`未实现（定位为独立产品化专题，安排在 Phase 2 R-07–R-09 之后按同等架构审阅与验收标准实施；严禁在 Phase 2 中以简陋临时脚本凑数，Phase 2 仅保持节点元信息与 Runtimes 注册弹窗结构干净可扩展）`。
- **核心要求**：
  - **成员个人端正式 CLI（`orbyt-runtime`）**：
    - 完整生命周期子命令：`init`（交互式向导）、`start` / `stop` / `status`、`doctor`（一键体检 `git`/Agent/ACP/网络/权限）、`repo add|list|remove`（仓库白名单管理）、`service install|uninstall`（原生注册 macOS `launchd` / Linux `systemd` 后台常驻，支持开机自启与合盖唤醒自动重连）、`upgrade`（版本与签名/SHA-256 校验升级）；
    - 自动获取并校验预编译分平台（macOS arm64 / Linux x64/arm64）`codeg-server` / `codeg-mcp` 二进制，成员无需安装 Rust 工具链或拉取源码编译；
    - 自动探测本机 `git`、编码 Agent 与 ACP 组件路径，自动初始化受控隔离 `agentHome` 并引导登录；Node Token 使用系统安全存储（macOS Keychain / Linux secret-service / 严格 `0600` 托管文件，不暴露进 shell 历史）；
    - 统一 Web 端「+ 注册运行时」弹窗直接生成分平台一键接入引导命令（类 GitHub Self-hosted Runner / Tailscale 体验，安全传递一次性注册码/引导连接）。
  - **团队托管节点正式 Docker 镜像与编排**：
    - 生产级多阶段镜像（非 root 最小权限运行、内置 `codeg-server`/`codeg-mcp`/`git` 与主流 ACP 组件、标准 `HEALTHCHECK`、收到 `SIGTERM` 自动进入 `draining` 排空在途任务后优雅停机）；
    - 标准 Docker Compose / 生产编排模板，管理员一次部署即可建立团队共享托管池（`visibility: team`），支持大多数团队成员打开网页零配置直接派单。
- **验收标准**：
  1. 在未安装 Rust 工具链且未拉取 Orbyt 源码的 macOS arm64 / Linux 机器上，按 Web 端「+ 注册运行时」引导命令完成 `orbyt-runtime init`、`doctor` 与 `service install`，节点 10 秒内自动上线，Token 落入系统安全存储且不出现在 shell 历史中；
  2. 团队托管 Docker 镜像以非 root 用户运行并通过 `HEALTHCHECK`，收到 `SIGTERM` 后自动转 `draining`、等待在途 Run 排空后优雅退出；未配置本机 Runtime 的普通成员可直接在 Web 界面向团队托管池派单。

---

## 四、非功能性需求（NFR）

| 类别 | 具体要求 | 验证方法 |
| --- | --- | --- |
| **安全与凭据隔离** | 模型 API Key 静态 AES-256-GCM 加密存储（附 AAD 绑定），接口仅脱敏返回；Runtime 入站鉴权 Token 仅存 `token_id` 与不可逆哈希（签发时一次性明文展示）；所有跨机通信强制 WSS/HTTPS；Runtime 严格限制可操作目录白名单；个人模型 `base_url` 与 Webhook 默认开启 SSRF 防护（内网地址仅在显式配置白名单时放行） | 单元测试（加密/哈希校验/越权 `403`/SSRF 与路径穿越拒绝）+ 安全代码审阅清单 |
| **幂等与并发安全** | 提案确认、任务认领（`run_lease`）、状态跃迁均采用数据库事务 + 乐观锁，杜绝同一任务重复拉起两路 Agent | 并发竞态自动化测试（双请求同时认领仅 1 个成功） |
| **断线恢复与容错** | Runtime 节点断连重连后能准确对账未完成 Run；控制面重启不丢失已落库的任务状态、工作流定义与历史记录 | 模拟断网与容器重启集成测试 |
| **性能与体验基线（候选，待 Phase 1 实测标定）** | 采集并标定看板常规读写 API P95 延迟、对话流式首字输出（TTFT）P95 延迟，并通过 ≥30 分钟稳态压测（零事件丢失且内存无持续增长）；纯控制面单机基准（2C 4G）稳定承载 ≥5 台在线 Runtime 与 10 路并发事件流（含数据库与托管节点的正式生产部署建议独立 4C 8G 节点） | Phase 1 完成后以实测压测报告补齐具体 P95 目标值 |

---

## 五、需求追踪矩阵

| 需求编号 | 阶段 | 优先级 | 确认状态 | 当前实现度 | 主要目标模块 | 对应架构/方案文档 |
| --- | --- | --- | --- | --- | --- | --- |
| R-01 | Phase 1 | P0 | 已确认目标 | 已完成验收（2026-12-05） | `apps/api`、`apps/web`、`apps/runtime-core`、`skills/` | [架构概览](../architecture/README.md)、[UPSTREAM.md](../../UPSTREAM.md)、[Phase 1 方案](../proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md) |
| R-02 | Phase 1 | P0 | 已确认目标 | 已完成全量验收（2026-12-05） | `packages/protocol`、`packages/runtime-daemon`、`packages/runtime-scheduler`、`apps/api`、`apps/web` | [Runtime 协议](../architecture/runtime-and-protocol.md) |
| R-03 | Phase 1 | P0 | 已确认目标 | 已完成实现与自动化实库验收（2026-12-06） | `packages/chat-orchestrator`、`apps/api`、`apps/web` | [架构概览](../architecture/README.md)、[工作流与编排](../architecture/workflow-and-orchestration.md) |
| R-04 | Phase 1 | P0 | 已确认目标 | 已完成实现与自动化实库验收（2026-12-06） | `packages/chat-orchestrator`、`apps/api`、`apps/web` | [决定 0005](../decisions/0005-对话AI模型支持团队统一配置与成员个人自配.md)、[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) |
| R-05 | Phase 1 | P0 | 已确认目标 | 已完成实现与自动化实库验收（2026-12-06） | `packages/chat-orchestrator`、`apps/api`、`apps/web` | [工作流与编排](../architecture/workflow-and-orchestration.md) |
| R-06 | Phase 1 | P0 | 已确认目标 | 已完成全栈验收与公网真仓/真 Codex 全闭环手测（2026-12-07，出口复盘见 `V-04`） | `apps/runtime-core`、`packages/git-adapter`、`packages/runtime-daemon`、`packages/runtime-scheduler`、`skills/`、`apps/api`、`apps/web` | [Runtime 协议](../architecture/runtime-and-protocol.md)、[Run 执行接口](../architecture/run-execution-api.md)、[决定 0007](../decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) |
| R-07 | Phase 2 | P1 | 已确认目标 | 已完成全栈验收（2026-12-07，双端复审 P0 清零；公网手测见 `V-05`） | `packages/workflow-engine`、`apps/api`、`apps/web` | [工作流与编排](../architecture/workflow-and-orchestration.md) |
| R-08 | Phase 2 | P1 | 已确认目标 | 已完成全栈验收（2026-12-07，双端复审 P0 清零；公网手测见 `V-05`） | `skills/`、`packages/workflow-engine`、`packages/chat-orchestrator`、`packages/runtime-daemon`、`apps/api`、`apps/web` | [决定 0006](../decisions/0006-首批内置架构研发审阅测试四类核心虚拟角色.md)、[工作流与编排](../architecture/workflow-and-orchestration.md) |
| R-09 | Phase 2 | P1 | 已确认目标 | 已完成全栈验收（2026-12-07，双端复审 P0 清零；公网手测见 `V-05`） | `apps/api`、`apps/web` | [工作流与编排](../architecture/workflow-and-orchestration.md) |
| R-10 | Phase 3 | P2 | 已确认目标 | 未实现 | `apps/api`、`apps/web` | [架构概览](../architecture/README.md) |
| R-11 | Phase 3 | P2 | 已确认目标 | 未实现 | `apps/runtime-core`、`packages/runtime-daemon` | [Runtime 协议](../architecture/runtime-and-protocol.md) |
| R-12 | 独立专题（Phase 2 后） | P1 | 已确认目标 | 未实现 | `packages/runtime-daemon`、`apps/runtime-core`、`apps/api`、`apps/web`、部署镜像与编排 | [Runtime 协议](../architecture/runtime-and-protocol.md) |
| R-13 | AI-Native Phase A | P0 | 已确认目标 | 已完成验收（2026-12-09，16 项回归全绿、双端异构复审 P0=0） | `apps/api/drizzle`（`0085`–`0088`）、`apps/api/src/orbyt`、`packages/workflow-engine` | [ADR 0008–0014](../decisions/README.md)、[2026-12-09 实施方案](../proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md) |
| R-14 | AI-Native Phase B（Slice 1） | P0 | 已确认目标 | 未实现 | `apps/api`、`apps/web`、`packages/{workflow-engine,chat-orchestrator,protocol,runtime-daemon}` | [2026-12-09 实施方案](../proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md#五分阶段路线图包边界与验收门禁) |
| R-15 | AI-Native Phase C | P1 | 已确认目标 | 未实现 | `apps/api/drizzle`（`0089`）、`packages/{protocol,runtime-scheduler,runtime-daemon}`、`apps/api`、`apps/web`、`orbyt` CLI | [ADR 0010](../decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md)、[ADR 0013](../decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) |
| R-16 | AI-Native Phase D | P1 | 已确认目标 | 未实现 | `apps/api/drizzle`（`0090`）、`packages/git-adapter`、`apps/api/src/orbyt` | [ADR 0011](../decisions/0011-采用固定版本工作流单任务串行与双语义依赖解锁.md)、[ADR 0014](../decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) |
