# Orbyt

**AI-Native 任务状态机协同与多机 Agent 研发交付平台**（定位为个人负责人及精干小团队带领多职能 AI Coding Agent 从 0→1 到 1→100 可控交付软件的统一工作台）。

融合路线已拍板为：**Kaneo 控制面（MIT · 全栈 TypeScript）+ Codeg 无头 AI Runtime（Apache-2.0 · Rust ACP 执行内核）**，以统一 `pnpm` Monorepo 管理源码、以单一 Web 界面提供「对话 AI + 界面点击」双驱动体验（见[决定 0003](docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)、[决定 0004](docs/decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)）。

---

## 当前状态（2026-12-06 实况）

- **代码阶段（已确认事实）**：已初始化 Git 主仓（`main`，`https://github.com/ReturnMars/Orbyt.git`），完成 **Phase 1 Step 1（`R-01`）**、**Step 2（`R-02` 及 `R-06` 底座，含跨机代理头 fail-closed 收口）** 与 **Step 3（`R-03`、`R-04`、`R-05`）**：
  - 数据库：8 张 Drizzle 增量表（`0079_orbyt_step2_tables.sql` 与 `0080_orbyt_step3_chat_sessions.sql`），涵盖 Runtime 节点/执行锁/事件、双层加密模型配置（`chat_model_configs`）、对话会话/消息（`chat_sessions` / `chat_messages`）与提案幂等回执（`chat_proposals`）；
  - 控制面与编排：`@orbyt/protocol` v1 帧、`@orbyt/runtime-scheduler` 调度引擎、`@orbyt/runtime-daemon` 出站 WSS 反连与监督、`@orbyt/chat-orchestrator`（AES-256-GCM + AAD 凭据加密、OpenAI-Compatible + Anthropic 原生双通道流式适配器、三侧 RBAC 上下文与 Token 预算裁剪），以及 `apps/api/src/orbyt/` 全量 Runtime 与对话/模型/提案 REST+SSE 路由、SSRF 固定 IP 出站防护、共享 `tx` 写命令与并发幂等事务；
  - 统一 Web 界面：`apps/web`「Runtimes」工作区视图、右侧可折叠「Orbyt 对话面板」（全局/项目/任务三级作用域自动切换，含看板 `?taskId=` 抽屉）、结构化「提案确认卡片」与「工作空间 / 个人 AI 模型设置页」（全量 21 份 i18n 同步），以及 [deploy/](deploy/README.md) 公网穿透试跑模板与 `pnpm run dev:public`。溯源与最小补丁见 [UPSTREAM.md](UPSTREAM.md)，许可原文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- **已通过的实测（2026-12-06）**：无 Rust 工具链下纯 TS 校验/构建/单测（5,200 项 + 8 项 MCP 边界检查）、Rust 无头编译与 25 项测试、独立 dev PG（`127.0.0.1:15432`）上的 `verify:kaneo` / `verify:step2-db` / `verify:step2-runtime`（隔离库复验）/ `verify:step3-chat`（14 阶段 516 项实库安全回归断言）、`dev-public.test.mjs`、**真实浏览器经 `https://orbyt.sneezio.com` 公网 Step 2 HTTPS/WSS/SSE 5 步手测**，以及 **macOS arm64 + Linux arm64 容器双平台进程树与环境变量隔离探针**均退出 `0`。
- **运行中的独立评估容器（已确认事实）**：
  - [kaneo/](kaneo/README.md)：Kaneo 控制面评估实例（本机 `127.0.0.1:14000`，经团队中转主机穿透至 `https://kaneo.sneezio.com`），用于体验看板与 MCP/Webhook 能力；
  - [nocobase/](nocobase/README.md)：NocoBase 3 Studio CE 参考实例（本机 `127.0.0.1:13000`，经团队中转主机穿透至 `https://orbyt.sneezio.com/main/`），**仅作 AI Runtime 与验收交互参考样板，不作技术底座**。
- **已知限制**：公网试跑穿透运行在个人开发机，非 7×24 生产环境；`R-01`–`R-05` 均已关闭（Step 3 真实浏览器接入付费真实模型手测登记在 [backlog V-03](docs/backlog.md)），下一开发阶段进入 **Phase 1 Step 4**（真实仓库 Codeg ACP Worktree 与 GitHub PR 闭环，详见 [docs/backlog.md](docs/backlog.md)）。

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
| 理解融合架构、Runtime 协议与工作流引擎 | [架构概览](docs/architecture/README.md) |
| 查看 Phase 1 详细实施方案与开发准备 | [Phase 1 实施方案](docs/proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md) |
| 遵循工程约束与多代理协作细则 | [工程规范](docs/engineering/README.md) |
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

# 本地开发数据库 + Kaneo / Step 2 / Step 3 实库回归 + 本机 Runtime 进程树探针（先按 .env.example 创建 .env）
pnpm run dev:deps
pnpm run verify:kaneo
pnpm run verify:step2-db
pnpm run verify:step2-runtime
pnpm run verify:step3-chat
pnpm run probe:runtime-core
```
