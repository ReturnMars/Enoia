---
verified: 2026-12-17
---

# 一念（Enoia）

> **心念起，万物成** ｜ 仓库与工程代号：`Enoia`（[决定 0019](docs/decisions/0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) · [ADR 0021](docs/decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)）

一念帮助团队把需求转为可核验的交付。控制面基于 Kaneo（MIT），执行面使用 Codeg 无头 Runtime（Apache-2.0）。两者在同一 [pnpm 工作区](pnpm-workspace.yaml)维护，选型依据见 [ADR 0003](docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md) 与 [ADR 0004](docs/decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)。

## 当前状态

| 范围 | 可以核对的内容 |
| --- | --- |
| 已实现的有仓流程 | v1 支持项目与仓库绑定、工作流模板、独立工作区执行、审阅、QA 与人工验收。真实项目复盘和公网验收见 [V-04、V-05](docs/backlog.md)。 |
| 已实现的无仓流程 | v2 以固定版本工作流交付 PRD，支持 Direct API 和 Runtime 两种后端。剩余边界及验收见 [R-14、V-06](docs/backlog.md)。 |
| M1 控制面基础 | 已提供共享契约、启动配置校验、健康探针与架构依赖检查。见[开发说明](docs/development.md#m1-控制面基础)。 |
| 已确认的标准研发流程 | [ADR 0022](docs/decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) 和[工作流规范](docs/product/requirements-to-dispatch.md)规定成果接入、产品和技术并行设计、人工联合评审与派发。平台支持仍待实施，见 [R-17](docs/backlog.md)。 |
| 数据与环境 | [迁移](apps/api/drizzle/)截至 `0088`。用过改名前 `0079`–`0088` 的本地和测试库需按[开发说明](docs/development.md#enoia-monorepo-本地开发与验证phase-1-step-1-已实测)重建。独立评估环境见 [Kaneo](kaneo/README.md) 和 [NocoBase](nocobase/README.md)。 |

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
| 查看分阶段实施计划与 M1 任务样例 | [方案索引](docs/proposals/README.md) |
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
```

数据库、Runtime 与端到端回归的前置条件和命令见[开发与运行环境](docs/development.md#三常用运维与校验命令从仓库根目录执行)。
