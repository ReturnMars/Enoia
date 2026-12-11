---
status: superseded
superseded_by: 0021
date: 2026-12-11
---

# 0020 将仓库更名为Enia且M1起新工程底座全面启用Enia标识

## 背景

[决定 0019](0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) 确立了正式品牌名称 **一念（Enia）** 与标语「**心念起，万物成**」。进一步评估后确认：在进入 M1 新工程骨架搭建前，将 GitHub 仓库与本地项目目录统一更名为 **`Enia`**，并采用**“新老划断（方案 1）”**策略让所有 M1–M3 新建工程标识直接启用 `Enia`，既能保证品牌与新架构高度一致，又能避免对已冻结的历史代码与 89 份既有迁移造成破坏性重构。

## 决定

1. **仓库与项目目录统一更名为 `Enia`**：
   - GitHub 主仓由 `https://github.com/ReturnMars/Orbyt.git` 正式更名为 **`https://github.com/ReturnMars/Enia.git`**（GitHub 自动保留旧地址重定向）；
   - 本地项目目录由 `Orbyt` 更名为 `Enia`，工程代号正式更新为 **`Enia`**（补充并替代 [决定 0019](0019-确定产品品牌名称为一念Enia及品牌标语心念起万物成.md) 中“工程代号暂沿用 `Orbyt`”的过渡条款）。
2. **实行“新老划断”工程命名边界（方案 1）**：
   - **M1–M3 全部新建工程资产全面启用 `Enia` 标识**：
     - 新增共享包：**`@enia/contracts`**、**`@enia/workspace-adapter`**；
     - 控制面新模块化单体根目录：**`apps/api/src/enia-modules/`**；
     - 新增增量迁移脚本：**`0089_enia_v3_*.sql`**、**`0090_enia_v3_*.sql`**、**`0091_enia_v3_*.sql`**；
     - 新建 v3 控制面 REST/SSE 路由前缀：**`/api/enia/v2/workspaces/{workspaceId}/...`**；
     - 新建项目编码、批次编号与工作区标识前缀统一采用 **`ENIA`**（如 `BAT-ENIA-M1`、`ENIA-API`、`ENIA-WEB`）。
   - **既有冻结底座与历史兼容区保持原标识不动（零破坏底线）**：
     - 冻结迁移 `apps/api/drizzle/0000`–`0088`（含 `0079_orbyt_*.sql`–`0088_orbyt_*.sql` 与 Drizzle 元数据）**严禁改名**；
     - 既有 7 个复用底座包（`@orbyt/protocol`、`@orbyt/workflow-engine`、`@orbyt/git-adapter`、`@orbyt/runtime-scheduler`、`@orbyt/runtime-daemon`、`@orbyt/chat-orchestrator`、`@orbyt/runtime-core`）、兼容冻结目录 `apps/api/src/orbyt/`、既有 `/api/orbyt/v2` 回归路径及本机 `.env` 中已生效的 `ORBYT_*` 环境变量**暂保持不变**，随绞杀者模式自然过渡；
     - 既有历史文档与 `docs/records/` 冻结记录保持原貌，不篡改历史事实。

## 影响

- 更新 [README.md](../../README.md)、[AGENTS.md](../../AGENTS.md)、[产品愿景](../product/vision.md)、[PRD](../product/prd.md)、[backlog.md](../backlog.md)（`D-04` 与 `R-17`）的工程代号与仓库地址。
- 更新已转正的 M1–M3 蓝图文档（[v3 总体架构](../architecture/enoia-target-architecture-v3.md)、[L3 工程实施规范](../engineering/enoia-engineering-implementation-v2.md)、[`0089+` 物理 DDL](../architecture/enoia-0089-data-model-and-fsm.md)、[v2 接口契约](../architecture/enoia-v2-api-and-event-contracts.md) 与 [M1 任务池包](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)）中的新包、新目录、新迁移与新路由标识为 `Enia`。
- 既有 100% 自动化单测与隔离实库回归（`verify:phase-a/b` 等）零改动即可持续通过。

## 依据

- 2026-12-11 用户明确拍板：“仓库改名、本地项目改名 + 方案 1”。
- 2026-12-11 `gh repo rename Enia` 实测完成（`https://github.com/ReturnMars/Enia.git`）。
