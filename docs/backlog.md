---
verified: 2026-12-07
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
| V-02 | `https://nocobase.sneezio.com/main/`（NocoBase Studio CE 参考环境）接入本机 Runtime 体验观察 | 2026-12-07 已迁至本机 `127.0.0.1:15000` 并完成公网 `https://nocobase.sneezio.com/main/api/healthz` 与 `/main/` `HTTP/2 200` 实测（已开 `STUDIO_MY_AGENT_ENABLED=true`）；尚未完成强口令加固及挂载本机 Claude Code / Codex 体验 | [development.md](development.md#二当前验证环境已部署并实测) |
| V-04 | Phase 1 出口门禁：1 个真实内部小项目端到端交付复盘（及 `claude-agent-acp` 可选探针） | **2026-12-07 已完成公网真实全闭环手测**：经 `https://orbyt.sneezio.com` 接入本机专用隔离 `agentHome` 的真实 `@agentclientprotocol/codex-acp` 与真实 GitHub 测试仓（`ReturnMars/orbyt-step4-sandbox`，单仓 Fine-grained PAT），依次通过单任务自动按 `skills/developer/SKILL.md` 改代码/自测 `exit 0`/自动创建真实 PR `#1` 并推进至 `In Review`、同仓库 2 任务并发生成独立 `git worktree` 与独立分支互不干扰，以及 30 秒硬超时彻底清理进程组 + 保留本地现场分支 + 自动转 `Blocked`；尚余 1 个真实内部小项目端到端交付复盘（达成 Phase 1 出口门禁准入 Phase 2）及可选的 `claude-agent-acp` 本机探针（此前继续禁止无人值守自动重试/改派；另非 Orbyt 入站 Webhook 依赖守卫留待后续完善）。 | [PRD](product/prd.md#r-06-多机-runtime-任务下发与-worktree-隔离执行) · [development.md](development.md#step-4-执行与交付实库回归) |

---

## 待办（已确认方向，待进入实施）

| 编号 | 事项 | 阶段与说明 | 依据 |
| --- | --- | --- | --- |
| R-07 | 自定义工作流引擎（0→1 串行依赖锁、审批门控、写审分离、打回熔断） | Step 5 交付列映射、依赖锁和人工门控；Step 6 后端接入自动审阅/QA、P0 返工与独立熔断。待 Step 6 UI 接入、人工验收联调与上线复审；部署前仍需撤销未标记的旧设备会话 | [PRD](product/prd.md#r-07-自定义工作流引擎与-01-串行依赖锁) |
| R-08 | 首批 4 类虚拟角色可覆盖版本化模板（架构师 / 研发 / 独立审阅 / 测试验收）、自动角色路由与对话配流程 | Step 5 交付模板版本与对话配置；Step 6 后端接入异构优先、显式同 Agent 降级、独立 ACP 会话、固定候选跨节点读取与结构化判定。第二轮只读复审确认 P0 清零，已补齐推送失败重试后的候选登记与审阅对账释放；待 Step 6 UI 接入和真实模型及外部 GitHub 实测 | [PRD](product/prd.md#r-08-首批-4-类核心虚拟角色模板与规范注入) |
| R-09 | 统一界面内嵌实时 Diff 审阅、结构化验收清单与一键通过/打回 | Step 7 后端交付验收读模型、人工通过/打回、不可变决定审计及返工；首轮复审问题已修，待第二轮只读复审、Web 界面接入 Diff 和验收清单及端到端界面验收 | [后端契约](architecture/workflow-and-orchestration.md#6-step-7-结构化交付与人工验收r-09-后端)、[PRD](product/prd.md#r-09-结构化交付审阅与人工验收闭环) |
| R-10 | 成本/Token 统计面板、多机并发配额与 IM 通知（仅验收/阻塞推送） | Phase 3；降噪与预算防爆 | [PRD](product/prd.md#r-10-可观测性token-统计与低噪通知) |
| R-11 | 浏览器自动验收与测试环境预览集成（复用 Codeg 端口桥接与 `browser-agent`） | Phase 3；补齐反向挑刺验收最后一公里 | [PRD](product/prd.md#r-11-测试环境预览与浏览器自动验收) |
| R-12 | 产品级 Runtime 一键接入 CLI、预编译二进制分发与团队托管 Docker 镜像 | 独立产品化专题（排期位于 Phase 2 之后）；涵盖 `orbyt-runtime` CLI 全生命周期管理、分平台预编译 `codeg-server`/`codeg-mcp` 校验分发、安全存储与 Web 一键引导命令、以及非 root 团队托管 Docker 镜像与优雅排空编排（Phase 2 仅保持契约与注册 UI 预留扩展槽位，不做临时脚本） | [PRD](product/prd.md#r-12-产品级-runtime-一键接入-cli预编译二进制分发与团队托管-docker-镜像) |

---

## 已知问题与现实约束

| 编号 | 问题 / 约束 | 影响与当前状态 | 依据 |
| --- | --- | --- | --- |
| Q-02 | 两套当前验证环境运行于个人开发机，通过 `frpc` 穿透到公网中转云机 | 开发机合盖休眠、关机或断网时 `orbyt.sneezio.com` 与 `kaneo.sneezio.com` 会短暂返回 `502`，联网后自动重连；仅适合前期验证，非 7×24 生产环境 | [development.md](development.md#二当前验证环境已部署并实测) |
| Q-03 | NocoBase Studio CE 参考实例公网加固（修改初始管理员口令 / 或停用公网暴露） | 参考实例若需继续对外暴露，须确保已完成强口令修改与访问控制加固（文档严禁记录明文口令） | [nocobase/README.md](../nocobase/README.md) |
| Q-04 | Kaneo 与 Codeg 上游仍在高频迭代（TS + Rust 双语言栈） | 若直接魔改上游核心文件，未来合并上游新 Agent 适配或安全修复成本高；须严格执行薄封装与 `packages/` 隔离规范 | [决定 0004](decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md) |
