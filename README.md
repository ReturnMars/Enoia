---
verified: 2026-12-11
---

# 一念（Enoia）

> **心念起，万物成** ｜ 仓库与工程代号：`Enoia`（[决定 0019](docs/decisions/0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) · [ADR 0021](docs/decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)）

**面向企业 4A 研发全流程的可验证 AI-Native 交付与人机透明协同平台**（支持个人负责人与多角色企业研发团队带领多职能 AI Agent 集群与真人开发者协同，从 0→1 架构搭架到 1→100 持续迭代与分环境发布）。

融合路线已拍板为：**Kaneo 控制面（MIT · 全栈 TypeScript）+ Codeg 无头 AI Runtime（Apache-2.0 · Rust ACP 执行内核）**，以统一 `pnpm` Monorepo 管理源码、以单一 Web 界面提供「对话 AI + 界面点击」双驱动体验（见[决定 0003](docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)、[决定 0004](docs/decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)）。

---

## 当前状态

- **工程代号切换（2026-12-11）**：已应用改名前 `0079`–`0088` 迁移的本地和测试库需重建。环境变量与 REST/SSE 路由切换见 [开发与运行环境说明](docs/development.md#enoia-monorepo-本地开发与验证phase-1-step-1-已实测)。
- **代码阶段（已确认事实）**：Git 主仓已更名为 `https://github.com/ReturnMars/Enoia.git`（`main`，全量工程代号及工作区包已统一为 `Enoia` / `@enoia/*`），已完成 **Phase 1 Step 1–4（`R-01`–`R-06`）与 Phase 2 Step 5–7（`R-07`–`R-09`）全量全栈实现、自动化隔离实库 + 真实无头 Codeg 安全回归与双端独立只读异构复审（全部 P0 清零）**：
  - 数据库：**15 张 Drizzle 增量表**（`0079`–`0084`），涵盖 Runtime 节点/执行锁/事件/受控交付记录（`run_deliveries`）、5–7 列项目绑定与静态加密 GitHub 凭据、双层加密模型配置（`chat_model_configs`）、对话会话/消息/提案幂等回执（`chat_sessions`/`chat_messages`/`chat_proposals`）、项目工作流配置（`project_workflows`）、不可变三层角色模板修订（`role_template_revisions`）、一等候选交付与结构化审阅/QA 记录（`task_candidates`/`candidate_reviews`/`task_workflow_states`）及不可变人工验收决定账本（`candidate_acceptance_decisions`）；
  - 控制面、工作流、执行面与适配器：`@enoia/protocol` v1 帧与候选/ACP 会话扩展、`@enoia/workflow-engine`（`Standard` 0→1 / `Fast` 1→100 / 自定义工作流、全写入口审批门控与依赖锁、三层模板解析、Fail-Closed 审阅/QA JSON 解析、异构路由与 2 轮自动 P0 熔断）、`@enoia/runtime-scheduler`、`@enoia/runtime-daemon`（出站 WSS 反连、真实 `git worktree`、跨节点 SHA-256 只读候选检出、真实 ACP `session_id` 采集与进程组监督）、`@enoia/git-adapter`（AES-256-GCM + AAD 凭据隔离、禁 `force push`/禁推主分支/禁自动合入与 SSRF 防护）、`@enoia/chat-orchestrator`（含 `get_project_workflow` 与 `propose_update_workflow`），以及 `apps/api/src/enoia/` 全量 REST/SSE/WSS 与不可变人工验收服务；
  - 统一 Web 界面：`apps/web`「Runtimes」工作区视图、右侧可折叠「一念对话面板」与全量披露提案确认卡片、双层「AI 模型设置页」、工作空间与项目「角色模板」版本管理页、项目「Runtime 执行」5–7 列绑定页与「一念工作流与审批门控」配置页、以及共用「任务执行与结构化交付验收台」（覆盖独立任务页与看板 `?taskId=` 抽屉，聚合 Diff/自测报告/P0-P1-P2 审阅单与 QA 证据/会话隔离与同构降级标识/PR 入口/锁目标一键通过与填写原因打回/全链路时间线，全量 21 份 i18n 同步），以及 [deploy/](deploy/README.md) 公网穿透试跑模板与 `pnpm run dev:public`。溯源与最小补丁见 [UPSTREAM.md](UPSTREAM.md)，许可原文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- **已通过的实测（2026-12-07）**：无 Rust 工具链下纯 TS 校验/构建/单测（全工作区 18 项目，含 `@kaneo/web` 2,272 项、`apps/api` 2,105 项与全部增量包单测及 MCP 边界检查）、Rust 无头编译与 25 项测试、独立隔离 PG（85 迁移 `0000`–`0084`）上的全量回归（`verify:step2-db`、`verify:step2-runtime`、`verify:step3-chat` 518 项断言、`verify:step4-execution`、`verify:step5-workflow`、`verify:step6-review-routing` 与 `verify:step7-acceptance` 真实无头 Codeg 端到端回归，确认 GitHub 合并 API 调用为 **0**）、`probe:runtime-core`（17 项场景）、30 秒 `probe:real-agent --skip-llm-check --timeout-sec 30`、**在当时的公网试跑环境完成 Phase 1 Step 2/3/4 真实浏览器手测（含真实 `codex-acp` + 真实 GitHub 测试仓单任务自动建 PR 与移列、双任务并发 Worktree 及 30 秒硬超时转 `Blocked` 全闭环）**，以及 **macOS arm64 + Linux arm64 容器双平台进程树与环境变量隔离探针**均退出 `0`；Phase 1–2 全部里程碑均通过双端独立只读异构复审并达成 P0 清零。
- **运行中的独立评估容器（已确认事实）**：
  - [kaneo/](kaneo/README.md)：Kaneo 控制面评估实例（本机 `127.0.0.1:14000`，经团队中转主机穿透至 `https://kaneo.sneezio.com`），用于体验看板与 MCP/Webhook 能力；
  - [nocobase/](nocobase/README.md)：NocoBase 3 Studio CE 参考实例（本机 `127.0.0.1:15000`，经团队中转主机穿透至 `https://nocobase.sneezio.com/main/`），**仅作 AI Runtime 与验收交互参考样板，不作技术底座**。
- **已知限制**：公网试跑穿透运行在个人开发机，非 7×24 生产环境；Phase 1–2 需求 `R-01`–`R-09` 已全栈落地并完成自动化实库/Codeg 验收，待完成 [docs/backlog.md](docs/backlog.md) 中 `V-04`（1 个真实内部小项目复盘）与 `V-05`（Phase 2 公网真实模型/真仓浏览器手测及升级前清理未标记旧设备会话），后续规划为 Phase 3（`R-10`–`R-11`）及独立产品化专题 `R-12`（`enoia-runtime` CLI、预编译二进制分发与团队托管 Docker 镜像）。

---

## 阅读入口

| 目的 | 入口 |
| --- | --- |
| AI 代理启动必读与三方协作分工规范 | [AGENTS.md](AGENTS.md) |
| 找到现行文档，判断哪份文档能当现状 | [文档地图](docs/README.md) |
| 理解目标用户、定位、非目标与成功口径 | [产品愿景](docs/product/vision.md) |
| 查看近期 Phase 1–3 需求、边界与验收标准 | [产品需求文档（PRD）](docs/product/prd.md) |
| 查看还没决定、还没验证或还没做的事 | [未关闭事项（Backlog）](docs/backlog.md) |
| 查看所有已拍板决策及原因（ADR） | [决定索引](docs/decisions/README.md) |
| 理解融合架构、v3 目标架构与 `0089+` 契约 | [架构概览](docs/architecture/README.md) · [v3 总体架构](docs/architecture/enoia-target-architecture-v3.md) |
| 查看公司级通用技术架构规范（`S2-01`–`04`、`G1-01`） | [通用技术架构规范](docs/engineering/standards/README.md) |
| 查看 Phase 1 / AI-Native / M1 实施方案与任务包 | [M1 实战任务池包](docs/proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) · [Phase 1 实施方案](docs/proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md) |
| 遵循工程约束、L3 规范与多代理协作细则 | [工程规范](docs/engineering/README.md) · [L3 工程实施规范](docs/engineering/enoia-engineering-implementation-v2.md) |
| 查看本地/穿透环境、工具链与启停命令 | [开发与环境说明](docs/development.md) |
| 查看上游锁定提交、裁剪边界与最小补丁账本 | [UPSTREAM.md](UPSTREAM.md) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) |
| 查看首批 4 类核心虚拟角色静态契约 | [skills/README.md](skills/README.md) |
| 了解文档分类、防腐与自动校验规则 | [文档维护规则](docs/maintenance.md) |

---

## 常用校验命令

```bash
# 文档校验
python3 docs/_tools/check_docs.py --self-test
python3 docs/_tools/check_docs.py

# 纯 TS 校验与测试（无 Rust 环境可独立运行）
pnpm install --frozen-lockfile
pnpm run typecheck:ts && pnpm run build:ts && pnpm run test:ts

# 无头 Rust 内核编译与单测
pnpm run runtime:check && pnpm run runtime:test

# 本地开发数据库 + Kaneo / Step 2–7 实库回归 + 本机 Runtime 进程树探针（先按 .env.example 创建 .env）
pnpm run dev:deps
pnpm run verify:kaneo
pnpm run verify:step2-db
pnpm run verify:step2-runtime
pnpm run verify:step3-chat
pnpm run verify:step4-execution
pnpm run verify:step5-workflow
pnpm run verify:step6-review-routing
pnpm run verify:step7-acceptance
pnpm run probe:runtime-core
pnpm run probe:real-agent --skip-llm-check --timeout-sec 30
```
