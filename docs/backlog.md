---
verified: 2026-12-08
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
| V-04 | Phase 1 出口门禁：1 个真实内部小项目端到端交付复盘（及 `claude-agent-acp` 可选探针） | **2026-12-07 已完成公网真实全闭环手测**：经 `https://orbyt.sneezio.com` 接入本机专用隔离 `agentHome` 的真实 `@agentclientprotocol/codex-acp` 与真实 GitHub 测试仓（`ReturnMars/orbyt-step4-sandbox`，单仓 Fine-grained PAT），依次通过单任务自动按 `skills/developer/SKILL.md` 改代码/自测 `exit 0`/自动创建真实 PR `#1` 并推进至 `In Review`、同仓库 2 任务并发生成独立 `git worktree` 与独立分支互不干扰，以及 30 秒硬超时彻底清理进程组 + 保留本地现场分支 + 自动转 `Blocked`；尚余 1 个真实内部小项目端到端交付复盘及可选的 `claude-agent-acp` 本机探针（此前继续禁止进程崩溃后的无人值守自动改派；另非 Orbyt 入站 Webhook 依赖守卫留待后续完善）。 | [PRD](product/prd.md#r-06-多机-runtime-任务下发与-worktree-隔离执行) · [development.md](development.md#step-4-执行与交付实库回归) |
| V-05 | Phase 2（`R-07`–`R-09`）公网真实浏览器、真实外部编码模型与真实 GitHub 仓库端到端手测（及上线前撤销历史未标记设备会话） | **2026-12-07 已完成 Step 5–7 全栈实现、自动化隔离实库 + 真实无头 Codeg 回归（`verify:step5-workflow`、`verify:step6-review-routing`、`verify:step7-acceptance`）及双端独立只读异构复审（全部 P0 清零）**；尚待在公网环境以真实浏览器、真实编码模型与真实 GitHub 仓库完成一次全流程手测（含工作流门控、自动审阅/打回/熔断、交付验收台打回重派与二次通过后人工在 GitHub 合入 PR），且**正式部署升级前须撤销升级前签发的未标记历史设备流会话**。 | [PRD](product/prd.md#phase-2p1--自定义工作流与-4-角色治理闭环) · [工作流与编排](architecture/workflow-and-orchestration.md) |
| V-06 | 对话输出截断与模型诊断的浏览器验收 | 后端已提供正文截断标记、提案截断错误及脱敏分类；待前端串行接入后，用真实个人模型复测长回复与续写、仅提案回复后的追问、分批提案和故障提示，确认个人失败不扣团队额度。 | [工作流与编排](architecture/workflow-and-orchestration.md#四双层模型解析与安全隔离chat_model_configs) |

`V-05` 的浏览器回归另需检查：未绑定 `backlogColumnId` 的项目在 `Ready` 批量建单并保留阻塞关系；已绑定 `backlogColumnId` 的项目，新生成的建单提案确认卡片正确显示默认 `Backlog`，不重复显示同一列；前置任务完成前不能派发。

---

## 待办（已确认方向，待进入实施）

| 编号 | 事项 | 阶段与说明 | 依据 |
| --- | --- | --- | --- |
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
