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
| D-08 | 标准研发流程的评审与变更细则 | 待明确 BRD 必填项、材料分批到达时的评审范围、联合评审是否需要需求方参加及具体签批人、交付范围防重、已放行未开工时的撤销条件与交叉迭代规则。用采购新增 L5 的例子核对工程归属、重评范围及各节点关联资料。 | 影响评审授权和变更处理，不影响按已确认主线走查 | [工作流规范](product/requirements-to-dispatch.md) · [ADR 0022](decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) · [L5 工程归属案例](records/2026-12-15-EnoiaL5工程归属与变更评审讨论纪要.md) |
| D-09 | 需求回写与调度授权细则 | 技术架构 Agent 负责工程与任务规划，任务调度 Agent 在联合评审通过后调用平台工具。待明确需求变更获准后由谁回写与复核、哪些计划变更需再次人工决定，以及调度工具和状态机在重派、暂停与恢复时的职责。 | 影响调度权限和异常处理 | [工作流规范](product/requirements-to-dispatch.md) · [ADR 0010](decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md) |
| D-10 | 工作区付费配置的数据目的地 | [员工使用自购模型处理公司项目资料和代码](decisions/0026-允许员工使用自购AI模型处理公司项目资料和代码.md)已获允许。仅剩工作区付费配置能否选用 `personal_cloud` 这一组合待定。[配置页](../apps/web/src/components/v2/v2-backends-governance-page.tsx)不提供该选项，[服务端](../apps/api/src/enoia/v2-backend-directory.ts)未统一禁止。 | 影响 R-14 前后端规则一致性 | [ADR 0009](decisions/0009-实行岗位契约双执行后端与数据付费边界三层解耦.md) · [ADR 0026](decisions/0026-允许员工使用自购AI模型处理公司项目资料和代码.md) |
| D-04 | 正式生产域名 | 试跑入口随部署配置，生产域名待确定。 | 不阻塞内部开发 | [ADR 0019](decisions/0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) · [ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) |
| D-05 | 生产部署目标拓扑（本机 + 公网穿透仅限内测，正式版部署在独立云主机还是内网机房） | 现有 2C 2G 公网中转云机仅作反向入口，另一台 2C 8G 云机混跑其他生产业务；纯控制面基准需 2C 4G，含数据库与托管节点的正式部署建议独立 4C 8G 干净节点 | 不阻塞 Phase 1 本地开发 | [开发与环境](development.md#四已知环境约束) |
| D-06 | Kaneo 公网验证实例在完成管理员注册后是否开启 `DISABLE_REGISTRATION=true` | 团队初期体验后建议及时关闭公开注册（防止未授权账号注册） | 安全项，不阻塞开发 | [kaneo/README.md](../kaneo/README.md) |

---

## 待验证（已落地但缺完整验证证据）

| 编号 | 事项 | 现状与验证方法 | 依据 |
| --- | --- | --- | --- |
| V-01 | `https://kaneo.sneezio.com` 业务注册、建项目、Webhook 与 `/api/mcp` 端到端手测 | 已实测容器健康检查与 HTTPS `200`（2026-12-04）；尚未完成登录注册、看板流转、本机 Codex 连 `/api/mcp` 的完整实测 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-02 | `https://nocobase.sneezio.com/main/`（NocoBase Studio CE 参考环境）接入本机 Runtime 体验观察 | 2026-12-07 已迁至本机 `127.0.0.1:15000` 并完成公网 `https://nocobase.sneezio.com/main/api/healthz` 与 `/main/` `HTTP/2 200` 实测（已开 `STUDIO_MY_AGENT_ENABLED=true`）；尚未完成强口令加固及挂载本机 Claude Code / Codex 体验 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-04 | 有仓项目交付复盘 | 测试仓已验证 PR、并发隔离和超时回收。待用一个真实内部项目复盘，可选验证 `claude-agent-acp`。保留进程崩溃后禁止无人值守改派的限制，非一念入站 Webhook 的依赖守卫待完善。 | [PRD](product/prd.md#r-06-多机-runtime-任务下发与-worktree-隔离执行) · [development.md](development.md#step-4-执行与交付实库回归) |
| V-05 | Phase 2 公网端到端手测与升级前会话清理 | 用真实浏览器、编码模型和 GitHub 仓库验证工作流门控、自动审阅与熔断、打回重派、再次验收和人工合入 PR。正式升级前撤销此前签发的未标记设备流会话。 | [PRD](product/prd.md#phase-2p1--自定义工作流与-4-角色治理闭环) · [工作流与编排](architecture/workflow-and-orchestration.md) |
| V-06 | 对话输出截断与模型诊断的浏览器验收 | 前后端（`4b2304e`）已落地正文截断标记、`outputTruncated` 续写、提案截断错误、脱敏错误分类及失败轮次历史净化；待用真实个人模型在浏览器复测长回复与续写、仅提案回复后的追问、分批提案与故障提示，确认个人失败不扣团队额度（可并入 AI-Native Phase B `R-14` 出口门禁一并闭环）。 | [工作流与编排](architecture/workflow-and-orchestration.md#四双层模型解析与安全隔离chat_model_configs) |

`V-05` 的浏览器回归另需检查：未绑定 `backlogColumnId` 的项目在 `Ready` 批量建单并保留阻塞关系；已绑定 `backlogColumnId` 的项目，新生成的建单提案确认卡片正确显示默认 `Backlog`，不重复显示同一列；前置任务完成前不能派发。

---

## 待办（已确认方向，待进入实施）

| 编号 | 事项 | 阶段与说明 | 依据 |
| --- | --- | --- | --- |
| R-10 | 成本/Token 统计面板、多机并发配额与 IM 通知（仅验收/阻塞推送） | Phase 3；降噪与预算防爆 | [PRD](product/prd.md#r-10-可观测性token-统计与低噪通知) |
| R-11 | 浏览器自动验收与测试环境预览集成（复用 Codeg 端口桥接与 `browser-agent`） | Phase 3；补齐反向挑刺验收最后一公里 | [PRD](product/prd.md#r-11-测试环境预览与浏览器自动验收) |
| R-12 | 产品级 Runtime 一键接入 CLI、预编译二进制分发与团队托管 Docker 镜像 | 独立产品化专题（与 AI-Native Phase C `R-15` 协同推进）；涵盖 `enoia-runtime` CLI 全生命周期管理（与平台命令 CLI `enoia` 严格分离身份）、分平台预编译 `codeg-server`/`codeg-mcp` 校验分发、安全存储与 Web 一键引导命令、以及非 root 团队托管 Docker 镜像与优雅排空编排 | [PRD](product/prd.md#r-12-产品级-runtime-一键接入-cli预编译二进制分发与团队托管-docker-镜像) · [ADR 0013](decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) |
| R-14 | Phase B 无仓 PRD 交付与验收 | B1–B4 已实现。按 [ADR 0025](decisions/0025-隐藏来源不可追溯的旧全局回复并保留原始记录.md) 落实旧全局回复的隐藏、回放过滤、整轮排除与原文保留，验证有明确来源的消息不受误伤。待确认 D-10 的团队付费与个人云规则，评估此前复审中尚未关闭的 P1，并以真实浏览器与真实模型完成 Direct API 和 Runner 两条路径的验收，联测 V-06。 | [交付接口](architecture/run-execution-api.md#phase-b-无仓交付接口r-14-后端) · [回归范围](development.md#phase-b-无仓-prd-交付双后端隔离回归) · [分阶段方案](proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md#五分阶段路线图包边界与验收门禁) |
| R-15 | AI-Native Phase C：Runtime v2 遥测上报、Runner 大管家会话与 `enoia` 平台命令 CLI | 与 `R-12`、`R-10` 协同交付：落 `0092+`（`delegations`/`delegation_nonces`/`steward_session_leases`，`runtime_nodes` 遥测与排空已整合入 `0090`）、v2 握手协商模型目录/订阅额度暂停阈值/磁盘余量、Runner 托管可恢复大管家会话、短期委托票据 + nonce 防重放及 `enoia` CLI `pending_approval` 提案流 | [ADR 0010](decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md) · [ADR 0013](decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) · [ADR 0018](decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) |
| R-16 | AI-Native Phase D：有仓代码流单写主切换、`pr_merged` 真实合并取证与旧写分支退役 | 先补齐或复验 `V-05`；落 `0092+`（`project_repo_connections`/`code_deliveries`/`merge_evidence`/`legacy_provenance`，合并取证基础已整合入 `0090`）与 merge/squash/rebase 真实合并祖先校验，补齐存量任务与第三方同步集成迁移后按六步受控切换退役 v1 业务写主（严禁伪造历史归因） | [ADR 0011](decisions/0011-采用固定版本工作流单任务串行与双语义依赖解锁.md) · [ADR 0014](decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) · [ADR 0018](decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) |
| R-17 | v3 标准研发流程与 M1–M3 工程实施（`0089`–`0091`，待启动） | 先按 `T-M1-00` 关闭 R-14 前置问题。M1 规划极简壳、能力矩阵、MinIO 分块、契约与分层任务池。实施前须解决[模型复用限制](architecture/enoia-0089-data-model-and-fsm.md)，明确拆单前批次签批如何留痕、Outbox 重试如何对应已有状态，以及失败测试如何在只追加约束下关联缺陷。另按 [ADR 0023](decisions/0023-按独立注册的执行单元串行派发任务.md) 明确执行单元的注册、识别和串行派发。标准研发流程接收已评审成果，预留平台内调研，经人工联合评审后按依赖派发。M2 涵盖本地工作区、代码审查与自动合并。M3 涵盖测试左移、缺陷回流和三环境发布台账。按 [ADR 0027](decisions/0027-允许员工按项目授权个人Runtime参与自动调度.md) 落实个人 Runtime 按项目授权自动接单、个人订阅额度使用和暂停接单。 | [工作流规范](product/requirements-to-dispatch.md) · [ADR 0022](decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) · [M1 任务池包](proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) · [总体架构 v3](architecture/enoia-target-architecture-v3.md) · [工程规范 v2](engineering/enoia-engineering-implementation-v2.md) |

---

## 已知问题与现实约束

| 编号 | 问题 / 约束 | 影响与当前状态 | 依据 |
| --- | --- | --- | --- |
| Q-02 | 评估与试跑环境依赖个人开发机，通过 `frpc` 穿透到公网中转云机 | 开发机合盖休眠、关机或断网时 Enoia 试跑入口与 `kaneo.sneezio.com` 会短暂返回 `502`，联网后自动重连；仅适合前期验证，非 7×24 生产环境 | [development.md](development.md#二当前验证环境已部署并实测) |
| Q-03 | NocoBase Studio CE 参考实例公网加固（修改初始管理员口令 / 或停用公网暴露） | 2026-12-17 本机 Studio 容器已停止。再次对外提供参考实例前，须核实服务健康、强口令与访问控制加固（文档严禁记录明文口令） | [nocobase/README.md](../nocobase/README.md) |
| Q-04 | Kaneo 与 Codeg 上游仍在高频迭代（TS + Rust 双语言栈） | 若直接魔改上游核心文件，未来合并上游新 Agent 适配或安全修复成本高；须严格执行薄封装与 `packages/` 隔离规范 | [决定 0004](decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md) |
