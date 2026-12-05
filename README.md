# Orbyt

**AI-Native 任务状态机协同与多机 Agent 研发交付平台**（定位为个人负责人及精干小团队带领多职能 AI Coding Agent 从 0→1 到 1→100 可控交付软件的统一工作台）。

融合路线已拍板为：**Kaneo 控制面（MIT · 全栈 TypeScript）+ Codeg 无头 AI Runtime（Apache-2.0 · Rust ACP 执行内核）**，以统一 `pnpm` Monorepo 管理源码、以单一 Web 界面提供「对话 AI + 界面点击」双驱动体验（见[决定 0003](docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)、[决定 0004](docs/decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)）。

---

## 当前状态（2026-12-05 实况）

- **代码阶段（已确认事实）**：仓库尚未初始化 Git，尚无自研 Orbyt 融合业务源码；当前已完成前期调研、底座实测选型、核心架构决策、PRD 与文档治理体系搭建。
- **运行中的验证环境（已确认事实）**：
  - [kaneo/](kaneo/README.md)：Kaneo 控制面验证实例（本机 `127.0.0.1:14000`，经团队中转主机穿透至 `https://kaneo.sneezio.com`），用于体验看板与 MCP/Webhook 能力；
  - [nocobase/](nocobase/README.md)：NocoBase 3 Studio CE 参考实例（本机 `127.0.0.1:13000`，经团队中转主机穿透至 `https://orbyt.sneezio.com/main/`），**仅作 AI Runtime 与验收交互参考样板，不作技术底座**。
- **已知限制**：两套验证环境运行在个人 MacBook Pro 本机，非 7×24 生产环境；Phase 1 前置决策已于 [ADR 0007](docs/decisions/0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md) 全部拍板清零，待正式授权开工（剩余待办见 [docs/backlog.md](docs/backlog.md)）。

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
| 了解文档分类、防腐与自动校验规则 | [文档维护规则](docs/maintenance.md) |

---

## 文档校验

```bash
python3 docs/_tools/check_docs.py --self-test
python3 docs/_tools/check_docs.py
```
