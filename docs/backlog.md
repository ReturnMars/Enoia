---
verified: 2026-12-17
---

# 未关闭事项（Backlog）

本文件是本仓库**唯一的未关闭事项总表**。关闭即直接删除对应条目，并将结果写入现行文档或新增一篇[决定](decisions/README.md)。规则见[维护规则](maintenance.md#5-backlogmd)。

编号前缀：`D` 待决定、`V` 待验证、`R` 需求/开发待办、`Q` 结构与环境问题、`B` 缺陷。编号关闭后不复用。

---

## 待决定（阻塞或影响后续范围/设计）

| 编号 | 事项 | 现状与影响 | 阻塞性 | 依据 |
| --- | --- | --- | --- | --- |
| D-04 | 正式生产域名确认（品牌与工程代号已定稿） | 品牌为 **一念（Enoia）**，标语为「**心念起，万物成**」。主仓和全仓工程代号已统一为 `Enoia`。公网试跑以部署时配置的入口为准，正式生产域名仍待拍板 | 不阻塞内部开发 | [ADR 0019](decisions/0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) · [ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) |
| D-05 | 生产部署目标拓扑（本机 + 公网穿透仅限内测，正式版部署在独立云主机还是内网机房） | 现有 2C 2G 公网中转云机仅作反向入口，另一台 2C 8G 云机混跑其他生产业务；纯控制面基准需 2C 4G，含数据库与托管节点的正式部署建议独立 4C 8G 干净节点 | 不阻塞 Phase 1 本地开发 | [开发与环境](development.md#四已知环境约束) |
| D-06 | Kaneo 公网验证实例在完成管理员注册后是否开启 `DISABLE_REGISTRATION=true` | 团队初期体验后建议及时关闭公开注册（防止未授权账号注册） | 安全项，不阻塞开发 | [kaneo/README.md](../kaneo/README.md) |

---

## 待验证（已落地但缺完整验证证据）

| 编号 | 事项 | 现状与验证方法 | 依据 |
| --- | --- | --- | --- |
| V-01 | `https://kaneo.sneezio.com` 业务注册、建项目、Webhook 与 `/api/mcp` 端到端手测 | 已实测容器健康检查与 HTTPS `200`（2026-12-04）；尚未完成登录注册、看板流转、本机 Codex 连 `/api/mcp` 的完整实测 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-02 | `https://nocobase.sneezio.com/main/`（NocoBase Studio CE 参考环境）接入本机 Runtime 体验观察 | 2026-12-07 已迁至本机 `127.0.0.1:15000` 并完成公网 `https://nocobase.sneezio.com/main/api/healthz` 与 `/main/` `HTTP/2 200` 实测（已开 `STUDIO_MY_AGENT_ENABLED=true`）；尚未完成强口令加固及挂载本机 Claude Code / Codex 体验 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-04 | Phase 1 出口门禁：1 个真实内部小项目端到端交付复盘（及 `claude-agent-acp` 可选探针） | **2026-12-07 已完成公网真实全闭环手测**：经当时的公网试跑入口接入本机专用隔离 `agentHome` 的真实 `@agentclientprotocol/codex-acp` 与真实 GitHub 测试仓（单仓 Fine-grained PAT），依次通过单任务自动按 `skills/developer/SKILL.md` 改代码/自测 `exit 0`/自动创建真实 PR `#1` 并推进至 `In Review`、同仓库 2 任务并发生成独立 `git worktree` 与独立分支互不干扰，以及 30 秒硬超时彻底清理进程组 + 保留本地现场分支 + 自动转 `Blocked`；尚余 1 个真实内部小项目端到端交付复盘及可选的 `claude-agent-acp` 本机探针（此前继续禁止进程崩溃后的无人值守自动改派；另非 Enoia 入站 Webhook 依赖守卫留待后续完善）。 | [PRD](product/prd.md#r-06-多机-runtime-任务下发与-worktree-隔离执行) · [development.md](development.md#step-4-执行与交付实库回归) |
| V-05 | Phase 2（`R-07`–`R-09`）公网真实浏览器、真实外部编码模型与真实 GitHub 仓库端到端手测（及上线前撤销历史未标记设备会话） | **2026-12-07 已完成 Step 5–7 全栈实现、自动化隔离实库 + 真实无头 Codeg 回归（`verify:step5-workflow`、`verify:step6-review-routing`、`verify:step7-acceptance`）及双端独立只读异构复审（全部 P0 清零）**；尚待在公网环境以真实浏览器、真实编码模型与真实 GitHub 仓库完成一次全流程手测（含工作流门控、自动审阅/打回/熔断、交付验收台打回重派与二次通过后人工在 GitHub 合入 PR），且**正式部署升级前须撤销升级前签发的未标记历史设备流会话**。 | [PRD](product/prd.md#phase-2p1--自定义工作流与-4-角色治理闭环) · [工作流与编排](architecture/workflow-and-orchestration.md) |
| V-06 | 对话输出截断与模型诊断的浏览器验收 | 前后端（`4b2304e`）已落地正文截断标记、`outputTruncated` 续写、提案截断错误、脱敏错误分类及失败轮次历史净化；待用真实个人模型在浏览器复测长回复与续写、仅提案回复后的追问、分批提案与故障提示，确认个人失败不扣团队额度（可并入 AI-Native Phase B `R-14` 出口门禁一并闭环）。 | [工作流与编排](architecture/workflow-and-orchestration.md#四双层模型解析与安全隔离chat_model_configs) |

`V-05` 的浏览器回归另需检查：未绑定 `backlogColumnId` 的项目在 `Ready` 批量建单并保留阻塞关系；已绑定 `backlogColumnId` 的项目，新生成的建单提案确认卡片正确显示默认 `Backlog`，不重复显示同一列；前置任务完成前不能派发。

---

## 待办（已确认方向，待进入实施）

| 编号 | 事项 | 阶段与说明 | 依据 |
| --- | --- | --- | --- |
| R-10 | 成本/Token 统计面板、多机并发配额与 IM 通知（仅验收/阻塞推送） | Phase 3；降噪与预算防爆 | [PRD](product/prd.md#r-10-可观测性token-统计与低噪通知) |
| R-11 | 浏览器自动验收与测试环境预览集成（复用 Codeg 端口桥接与 `browser-agent`） | Phase 3；补齐反向挑刺验收最后一公里 | [PRD](product/prd.md#r-11-测试环境预览与浏览器自动验收) |
| R-12 | 产品级 Runtime 一键接入 CLI、预编译二进制分发与团队托管 Docker 镜像 | 独立产品化专题（与 AI-Native Phase C `R-15` 协同推进）；涵盖 `enoia-runtime` CLI 全生命周期管理（与平台命令 CLI `enoia` 严格分离身份）、分平台预编译 `codeg-server`/`codeg-mcp` 校验分发、安全存储与 Web 一键引导命令、以及非 root 团队托管 Docker 镜像与优雅排空编排 | [PRD](product/prd.md#r-12-产品级-runtime-一键接入-cli预编译二进制分发与团队托管-docker-镜像) · [ADR 0013](decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) |
| R-14 | AI-Native Phase B（Slice 1）：大管家起草 + 无仓 PRD 交付闭环与「待我决定」首页 | **2026-12-10 已完成 B1–B4 全栈实现（0 新迁移，`apps/api/drizzle/0000`–`0088` 与 `apps/runtime-core/` 零改动）、两轮独立复审修复（Pass 1 / Pass 2）及全量自动化回归**（`verify:phase-b` 覆盖 Direct LLM API 与真实无头 Codeg ACP 无仓 `.task` 双闭环、Pass 2A 后 15 项回归均退出 `0` 且隔离库残留 `0\|0`，Pass 2B 后 Web `2,335` 项单测与 21 份 i18n 新增 624 键全通；接口见[交付接口](architecture/run-execution-api.md#phase-b-无仓交付接口r-14-后端)）。**第 3 轮独立空白只读复审**结果：Gemini `P0=0 / P1=2 / P2=3`、GPT 前端界面本身 `P0=0`（报出的 1 项 P0 与后端 #1 重复，另 `P1=6 / P2=2`）、GPT 后端 `P0=6 / P1=4 / P2=1`（按双熔断规则先本地提交检查点并交付手测）。**关闭前待收口**：① 6 项去重后端 P0：`chat-messages.ts` 为无工具调用全局会话持久化并复核 `contextScopes`、`v2-command-gateway.ts` `invokePhaseACommand`/`prepareDecisionTx` 对交付 `ASK` 命令补 `{ project: ["read"], task: ["read", "update"] }`、`v2-workflow-runner.ts` `beforeStart` 对自定义角色权限定义加 `FOR SHARE` 锁、`v2-backend-acp.ts`/`v2-workflow-runner.ts` 拒绝 `OFFER` 阶段（`executionRef IS NULL`）失序终态、`v2-delivery-plan.ts`/`v2-workflow-runner.ts` 强制 PRD `produce` 输出端口必填并判空、`v2-runtime-artifacts.ts` 服务端补调 `containsArtifactCredential`；② 策略拍板 `verifyIsolation` 未知 `acpSessionId` 兜底范围（全工作区 vs `(workspaceId, runtimeNodeId)`）与 `workspace + personal_cloud` 边界一致性，及视需合并清理第 3 轮 P1（后端 4 项 / 前端 6 项）；③ 完成真实浏览器与真实模型/Runner 的双供给无仓 PRD 验收手测并同步闭环 `V-06`；实库回归按切换后的 `enoia` 标识执行，应用过旧迁移的本地与测试库先重建 | [2026-12-09 实施方案](proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md#五分阶段路线图包边界与验收门禁) · [ADR 0008](decisions/0008-升维为通用可验证交付平台并以待我决定为首页.md) · [ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) |
| R-15 | AI-Native Phase C：Runtime v2 遥测上报、Runner 大管家会话与 `enoia` 平台命令 CLI | 与 `R-12`、`R-10` 协同交付：落 `0092+`（`delegations`/`delegation_nonces`/`steward_session_leases`，`runtime_nodes` 遥测与排空已整合入 `0090`）、v2 握手协商模型目录/订阅额度暂停阈值/磁盘余量、Runner 托管可恢复大管家会话、短期委托票据 + nonce 防重放及 `enoia` CLI `pending_approval` 提案流 | [ADR 0010](decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md) · [ADR 0013](decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) · [ADR 0018](decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) |
| R-16 | AI-Native Phase D：有仓代码流单写主切换、`pr_merged` 真实合并取证与旧写分支退役 | 先补齐或复验 `V-05`；落 `0092+`（`project_repo_connections`/`code_deliveries`/`merge_evidence`/`legacy_provenance`，合并取证基础已整合入 `0090`）与 merge/squash/rebase 真实合并祖先校验，补齐存量任务与第三方同步集成迁移后按六步受控切换退役 v1 业务写主（严禁伪造历史归因） | [ADR 0011](decisions/0011-采用固定版本工作流单任务串行与双语义依赖解锁.md) · [ADR 0014](decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) · [ADR 0018](decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) |
| R-17 | Enoia v3 极简壳、MinIO 分块、分层任务池与 M1–M3 工程实施（`0089`–`0091`） | 2026-12-11 已完成全仓改名（[ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)）。`0079`–`0088` 已同步改名，已有本地与测试库需重建。旧控制面底座 `apps/api/src/enoia/` 继续作为复用区。按已批准的 v3 架构与规范，先以 `T-M1-00` 收口 `R-14` 剩余 6 项后端边界 P0，再按 `P0-SCAF/INFRA → P1` 顺序依次交付 M1（`@enoia/contracts`、`apps/api/src/enoia-modules/`、`.dependency-cruiser.cjs`、一念极简壳、能力矩阵、自建 MinIO H2 `DocChunk`、16 份规范、Gate 1 双驱动与分层任务池）、M2（`@enoia/workspace-adapter` 本地 `worktree`、`S3-03` 自动合并与 `TaskAlert`）与 M3（`S4-01` 测试左移、缺陷回流与三环境发布台账）。按 [ADR 0027](decisions/0027-允许员工按项目授权个人Runtime参与自动调度.md) 落实个人 Runtime 按项目授权自动接单、个人订阅额度使用和暂停接单。 | [M1 任务池包](proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) · [总体架构 v3](architecture/enoia-target-architecture-v3.md) · [工程规范 v2](engineering/enoia-engineering-implementation-v2.md) |

---

## 已知问题与现实约束

| 编号 | 问题 / 约束 | 影响与当前状态 | 依据 |
| --- | --- | --- | --- |
| Q-02 | 两套当前验证环境运行于个人开发机，通过 `frpc` 穿透到公网中转云机 | 开发机合盖休眠、关机或断网时 Enoia 试跑入口与 `kaneo.sneezio.com` 会短暂返回 `502`，联网后自动重连；仅适合前期验证，非 7×24 生产环境 | [development.md](development.md#二当前验证环境已部署并实测) |
| Q-03 | NocoBase Studio CE 参考实例公网加固（修改初始管理员口令 / 或停用公网暴露） | 参考实例若需继续对外暴露，须确保已完成强口令修改与访问控制加固（文档严禁记录明文口令） | [nocobase/README.md](../nocobase/README.md) |
| Q-04 | Kaneo 与 Codeg 上游仍在高频迭代（TS + Rust 双语言栈） | 若直接魔改上游核心文件，未来合并上游新 Agent 适配或安全修复成本高；须严格执行薄封装与 `packages/` 隔离规范 | [决定 0004](decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md) |
