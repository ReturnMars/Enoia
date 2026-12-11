---
verified: 2026-12-11
---

# 公司级通用技术架构设计规范（可独立挂载 Orbyt 技能库）

> **现行生效声明（2026-12-11 总审定稿）**：本目录存放经正式评审定稿并纳入 [决定 0015](../../decisions/0015-确立五份独立公司级技术架构规范与四大技术栈附表体系.md) 的**公司级通用技术架构设计规范体系**，完整对齐产品 5 列 / 16 份研发规范全景图中由技术架构牵头的 **5 份独立可挂载规范 + 1 份共享四大技术栈附表**。所有文件采用 `H2` 独立分块安全边界与稳定语义 ID，可直接挂载至 Orbyt 规范库并驱动 `DocChunk` / `ProjectWorkspace` / `TaskBrief` 自动化流转。

---

## 一、规范总索引

| 编号 | 规范文件 | Orbyt `skill_id` | 挂载层级 / 阶段 | 核心产出与解决的断层 | Orbyt 实战样板 |
| --- | --- | --- | --- | --- | --- |
| **`S2-01`** | [S2-01-ia-data-model-spec.md](S2-01-ia-data-model-spec.md) | `ia-data-model-spec` | `role` · STAGE 2 IA | 收敛 PRD 中文字段为权威物理 DDL、类型纠偏、有序主键、Append-Only、状态机跃迁矩阵、主数据快照策略与向前兼容迁移 | [orbyt-0089-data-model-and-fsm.md](../../architecture/orbyt-0089-data-model-and-fsm.md) |
| **`S2-02`** | [S2-02-aa-api-contract-spec.md](S2-02-aa-api-contract-spec.md) | `aa-api-contract-spec` | `role` · STAGE 2 AA | 补全内外 REST/OpenAPI 契约、统一信封与写幂等、跨 L4/L5 与 `PT-JCPT` 集成通信表、瘦事件与 RBAC/行级/`HUMAN_ONLY` 权限声明 | [orbyt-v2-api-and-event-contracts.md](../../architecture/orbyt-v2-api-and-event-contracts.md) |
| **`S2-03`** | [S2-03-ta-scaffold-spec.md](S2-03-ta-scaffold-spec.md) | `ta-scaffold-spec` | `stage` · STAGE 2 TA & P0 | 模块化单体优先门槛、前后端标准目录骨架与《工程目录规范.md》、单向依赖 DAG 与自动化门禁、逐条 L5 工程格子落点与 P0 脚手架验收 | [orbyt-engineering-implementation-v2.md](../orbyt-engineering-implementation-v2.md) |
| **`S2-04`** | [S2-04-ta-deploy-nfr-spec.md](S2-04-ta-deploy-nfr-spec.md) | `ta-deploy-nfr-spec` | `stage` · STAGE 2 TA & P0 | 量化画像算账、4 栈推荐基线（项目头锁定）、公司 `PT` 底座复用、中间件演进阈值、PRD NFR 转译矩阵、可开关信创条款与三环境拓扑 | [orbyt-target-architecture-v3.md](../../architecture/orbyt-target-architecture-v3.md) |
| **`G1-01`** | [G1-01-task-split-brief-spec.md](G1-01-task-split-brief-spec.md) | `task-split-brief-spec` | `stage` · 任务池与调度 | `DocChunk` 机读骨架与局部标脏、T1/T2/T3 与快捷通道红线、Gate 1 双驱动（P0 锁 P1 + 左移 `S4-01`）、`TaskBrief`（`≤24K tokens`）Schema 与采购策划试金石 | [2026-12-11-Orbyt-M1实战任务池与简报样例.md](../../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) |
| **共享附表** | [tech-stack-profiles.md](tech-stack-profiles.md) | `tech-stack-profiles` | `shared-profile`（`S2-03`/`S2-04` 共用） | **TS/React、Java、Go、Vue 3** 目录骨架、自动化依赖门禁（`dependency-cruiser`/`ArchUnit`/`internal/`+`depguard`）、迁移工具与 `verify_commands` | [orbyt-engineering-implementation-v2.md](../orbyt-engineering-implementation-v2.md) |

---

## 二、快速使用指南（按变更级别裁剪）

- **T1 轻量变更 / 缺陷**：不改表、不改状态机、不改外部契约 → 跳过 `S2-01`–`S2-04`，按 [G1-01 §3](G1-01-task-split-brief-spec.md#3-t1--t2--t3-精确判定门槛与快捷直入通道shortcut红线) 走快捷直入通道（`SHORTCUT`），依然过确定性校验与 `S3-03` 自动 CR。
- **T2 标准特性迭代（~80%）**：只读复用已归档的 `S2-03`/`S2-04` 底座；重点按 `S2-01` + `S2-02` + `S2-03 §5`（L5 工程格子）编写增量方案 → Gate 1 → `G1-01` 拆任务并左移触发 `S4-01`。
- **T3 系统级架构包（0→1 / 重构）**：完整执行 `S2-04` → `S2-03` → `S2-01` → `S2-02` → Gate 1 → `G1-01` 派生 `P0_ARCH` 搭架锁定 `P1_BIZ`。
