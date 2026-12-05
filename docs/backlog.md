---
verified: 2026-12-05
---

# 未关闭事项（Backlog）

本文件是本仓库**唯一的未关闭事项总表**。关闭即直接删除对应条目，并将结果写入现行文档或新增一篇[决定](decisions/README.md)。规则见[维护规则](maintenance.md#5-backlogmd)。

编号前缀：`D` 待决定、`V` 待验证、`R` 需求/开发待办、`Q` 结构与环境问题、`B` 缺陷。编号关闭后不复用。

---

## 待决定（阻塞或影响后续范围/设计）

| 编号 | 事项 | 现状与影响 | 阻塞性 | 依据 |
| --- | --- | --- | --- | --- |
| D-04 | 品牌命名与正式域名确认 | 当前暂用 `Orbyt`，验证环境使用 `kaneo.sneezio.com` 与 `orbyt.sneezio.com`；对外产品化前需拍板最终品牌名与域名 | 不阻塞内部开发 | [2026-12-04 首次讨论纪要](records/2026-12-04-Orbyt首次讨论纪要.md) |
| D-05 | 生产部署目标拓扑（本机 + 公网穿透仅限内测，正式版部署在独立云主机还是内网机房） | 现有 2C 2G 公网中转云机仅作反向入口，另一台 2C 8G 云机混跑其他生产业务；纯控制面基准需 2C 4G，含数据库与托管节点的正式部署建议独立 4C 8G 干净节点 | 不阻塞 Phase 1 本地开发 | [开发与环境](development.md#四已知环境约束) |
| D-06 | Kaneo 公网验证实例在完成管理员注册后是否开启 `DISABLE_REGISTRATION=true` | 团队初期体验后建议及时关闭公开注册（防止未授权账号注册） | 安全项，不阻塞开发 | [kaneo/README.md](../kaneo/README.md) |

---

## 待验证（已落地但缺完整验证证据）

| 编号 | 事项 | 现状与验证方法 | 依据 |
| --- | --- | --- | --- |
| V-01 | `https://kaneo.sneezio.com` 业务注册、建项目、Webhook 与 `/api/mcp` 端到端手测 | 已实测容器健康检查与 HTTPS `200`（2026-12-04）；尚未完成登录注册、看板流转、本机 Codex 连 `/api/mcp` 的完整实测 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-02 | `https://orbyt.sneezio.com/main/`（NocoBase Studio CE 参考环境）接入本机 Runtime 体验观察 | 已实测 `/main/api/healthz` 返回 `200` 且已开启 `STUDIO_MY_AGENT_ENABLED=true`；尚未完成修改初始密码及挂载本机 Claude Code / Codex 体验 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-03 | Linux 环境下运行 `./scripts/run-linux-runtime-probe.sh` 完成跨平台无头内核进程树与崩溃对账门禁实测 | macOS arm64 全部 4 组基线/监督场景、guardian 故障与 14 次环境变量隔离采样均已实测通过；本地 8 GiB Docker VM 编译 `codeg_lib` 时触发 `rustc` OOM（exit `102`），尚未实跑 Linux 容器场景。须在 ≥12–16 GiB 内存的 Docker VM 或 Linux 宿主机/CI 补跑通过，**通过前严禁开放自动接单重试或自动改派** | [UPSTREAM.md](../UPSTREAM.md)、[PRD R-01](product/prd.md#r-01-统一-pnpm-monorepo-与双底座源码整合) |

---

## 待办（已确认方向，待进入实施）

| 编号 | 事项 | 阶段与说明 | 依据 |
| --- | --- | --- | --- |
| R-01 | 初始化 Orbyt `pnpm` Monorepo（引入 Kaneo 控制面源码 + 剥离后的 Codeg Rust 无头内核 + `skills/` 4 角色静态契约） | Phase 1 起点；**主体已落地并通过本机验收**（Monorepo、双底座源码整合、4 个 `@orbyt/*` 包与 `runtime-daemon` 监督账本、`skills/` 契约、无 Rust TS 门禁、Kaneo 端到端回归与 macOS 进程树探针均通过），仅余 Linux 端探针 `V-03` 待在内存充足 Linux 环境闭环 | [PRD](product/prd.md#r-01-统一-pnpm-monorepo-与双底座源码整合)、[UPSTREAM.md](../UPSTREAM.md) |
| R-02 | Runtime 节点出站 WebSocket 反连协议、心跳注册与在线状态监控 | Phase 1 核心；一步到位支持服务端托管与成员本机接入 | [PRD](product/prd.md#r-02-一步到位多机-runtime-出站反连与状态管理)、[runtime-and-protocol.md](architecture/runtime-and-protocol.md) |
| R-03 | 三侧上下文装配器（控制面 + 执行面 + 仓库规范）与统一界面内嵌对话 AI 面板 | Phase 1 核心；支持自然语言查进展、拆单与提案卡片确认 | [PRD](product/prd.md#r-03-内嵌对话-ai-面板与三侧上下文装配) |
| R-04 | 对话 AI 双层模型配置（团队默认 + 个人自配加密存储） | Phase 1 核心；首期内置 OpenAI-Compatible + Anthropic 原生双适配器（[ADR 0007](decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)） | [PRD](product/prd.md#r-04-双层模型配置团队统一与成员自配) |
| R-05 | 对话写操作「提案 → 人工确认 → 落库/下发」安全门控机制 | Phase 1 核心；防止对话 AI 未经授权批量改单或触发花钱执行 | [PRD](product/prd.md#r-05-对话写操作提案确认机制ask--allow) |
| R-06 | 任务派发至指定 Runtime（独立 `git worktree` 执行、静态角色契约注入、日志/Diff 流回传、GitHub PR 关联） | Phase 1 核心；首期打通 GitHub（[ADR 0007](decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)），跑通从建单到代码产出的最小交付闭环 | [PRD](product/prd.md#r-06-多机-runtime-任务下发与-worktree-隔离执行) |
| R-07 | 自定义工作流引擎（0→1 串行依赖锁、审批门控、写审分离、打回熔断） | Phase 2 核心；沉淀于 `packages/workflow-engine` | [PRD](product/prd.md#r-07-自定义工作流引擎与-01-串行依赖锁) |
| R-08 | 首批 4 类虚拟角色可覆盖版本化模板（架构师 / 研发 / 独立审阅 / 测试验收）、自动角色路由与对话配流程 | Phase 2 核心；在 Phase 1 静态 `skills/` 契约基础上开放界面覆盖、自动异构只读审阅与对话编排 | [PRD](product/prd.md#r-08-首批-4-类核心虚拟角色模板与规范注入) |
| R-09 | 统一界面内嵌实时 Diff 审阅、结构化验收清单与一键通过/打回 | Phase 2 核心；取代人工跳终端查看 | [PRD](product/prd.md#r-09-结构化交付审阅与人工验收闭环) |
| R-10 | 成本/Token 统计面板、多机并发配额与 IM 通知（仅验收/阻塞推送） | Phase 3；降噪与预算防爆 | [PRD](product/prd.md#r-10-可观测性token-统计与低噪通知) |
| R-11 | 浏览器自动验收与测试环境预览集成（复用 Codeg 端口桥接与 `browser-agent`） | Phase 3；补齐反向挑刺验收最后一公里 | [PRD](product/prd.md#r-11-测试环境预览与浏览器自动验收) |

---

## 已知问题与现实约束

| 编号 | 问题 / 约束 | 影响与当前状态 | 依据 |
| --- | --- | --- | --- |
| Q-02 | 两套当前验证环境运行于个人开发机，通过 `frpc` 穿透到公网中转云机 | 开发机合盖休眠、关机或断网时 `orbyt.sneezio.com` 与 `kaneo.sneezio.com` 会短暂返回 `502`，联网后自动重连；仅适合前期验证，非 7×24 生产环境 | [development.md](development.md#二当前验证环境已部署并实测) |
| Q-03 | NocoBase Studio CE 参考实例公网加固（修改初始管理员口令 / 或停用公网暴露） | 参考实例若需继续对外暴露，须确保已完成强口令修改与访问控制加固（文档严禁记录明文口令） | [nocobase/README.md](../nocobase/README.md) |
| Q-04 | Kaneo 与 Codeg 上游仍在高频迭代（TS + Rust 双语言栈） | 若直接魔改上游核心文件，未来合并上游新 Agent 适配或安全修复成本高；须严格执行薄封装与 `packages/` 隔离规范 | [决定 0004](decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md) |
