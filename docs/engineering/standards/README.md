---
verified: 2026-12-17
---

# 公司级通用技术架构设计规范（可独立挂载 Enoia 技能库）

[ADR 0015](../../decisions/0015-确立五份独立公司级技术架构规范与四大技术栈附表体系.md) 确认的五份公司级规范及共享附表自 2026-12-11 生效。表中样板对应 Enoia 的[目标架构](../../architecture/enoia-target-architecture-v3.md)及实施计划。自动拆章、挂载和简报装配的实施状态见 [R-17](../../backlog.md)。

---

## 一、规范总索引

| 编号 | 规范文件 | Enoia `skill_id` | 挂载层级 / 阶段 | 核心产出与解决的断层 | Enoia 实战样板 |
| --- | --- | --- | --- | --- | --- |
| **`S2-01`** | [S2-01-ia-data-model-spec.md](S2-01-ia-data-model-spec.md) | `ia-data-model-spec` | `role` · STAGE 2 IA | 收敛 PRD 中文字段为权威物理 DDL、类型纠偏、有序主键、Append-Only、状态机跃迁矩阵、主数据快照策略与向前兼容迁移 | [enoia-0089-data-model-and-fsm.md](../../architecture/enoia-0089-data-model-and-fsm.md) |
| **`S2-02`** | [S2-02-aa-api-contract-spec.md](S2-02-aa-api-contract-spec.md) | `aa-api-contract-spec` | `role` · STAGE 2 AA | 补全内外 REST/OpenAPI 契约、统一信封与写幂等、跨 L4/L5 与 `PT-JCPT` 集成通信表、瘦事件与 RBAC/行级/`HUMAN_ONLY` 权限声明 | [enoia-v2-api-and-event-contracts.md](../../architecture/enoia-v2-api-and-event-contracts.md) |
| **`S2-03`** | [S2-03-ta-scaffold-spec.md](S2-03-ta-scaffold-spec.md) | `ta-scaffold-spec` | `stage` · STAGE 2 TA & P0 | 模块化单体优先门槛、前后端标准目录骨架与《工程目录规范.md》、单向依赖 DAG 与自动化门禁、逐条 L5 工程格子落点与 P0 脚手架验收 | [enoia-engineering-implementation-v2.md](../enoia-engineering-implementation-v2.md) |
| **`S2-04`** | [S2-04-ta-deploy-nfr-spec.md](S2-04-ta-deploy-nfr-spec.md) | `ta-deploy-nfr-spec` | `stage` · STAGE 2 TA & P0 | 量化画像算账、4 栈推荐基线（项目头锁定）、公司 `PT` 底座复用、中间件演进阈值、PRD NFR 转译矩阵、可开关信创条款与三环境拓扑 | [enoia-target-architecture-v3.md](../../architecture/enoia-target-architecture-v3.md) |
| **`G1-01`** | [G1-01-task-split-brief-spec.md](G1-01-task-split-brief-spec.md) | `task-split-brief-spec` | `stage` · 任务池与调度 | `DocChunk` 机读骨架与局部标脏、T1/T2/T3 与快捷通道红线、Gate 1 双驱动（P0 锁 P1 + 左移 `S4-01`）、`TaskBrief`（`≤24K tokens`）Schema 与采购策划试金石 | [2026-12-11 M1 实战任务池与简报样例](../../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) |
| **共享附表** | [tech-stack-profiles.md](tech-stack-profiles.md) | `tech-stack-profiles` | `shared-profile`（`S2-03`/`S2-04` 共用） | **TS/React、Java、Go、Vue 3** 目录骨架、自动化依赖门禁（`dependency-cruiser`/`ArchUnit`/`internal/`+`depguard`）、迁移工具与 `verify_commands` | [enoia-engineering-implementation-v2.md](../enoia-engineering-implementation-v2.md) |

---

## 二、快速使用指南（按变更级别裁剪）

先按 [G1-01 §3](G1-01-task-split-brief-spec.md#3-t1--t2--t3-精确判定门槛与快捷直入通道shortcut红线) 判级，各份 S2 规范据此裁剪本专业内容。Enoia 的接入、并行设计、联合评审与调度边界见[产品规范](../../product/requirements-to-dispatch.md)。下列编写顺序只涉及技术设计线。

- **T1**　符合快捷条件的轻量变更或缺陷走 `SHORTCUT`，仍需精简 `TaskBrief`、路径白名单、确定性校验与独立代码审查。
- **T2**　复用已有底座，按受影响范围补充 `S2-01`、`S2-02` 和 `S2-03 §5` 的工程映射。按需列出前置建设建议。
- **T3**　按 `S2-04 → S2-03 → S2-01 → S2-02` 完成技术设计。Enoia 项目新增独立仓库或引入新中间件须按 `G1-01` 升档。`S2-03`、`S2-04` 中的增量登记说明不能作为维持 T2 的依据。

T2、T3 在 Gate 1 人工联合评审通过后，才按 `G1-01` 正式拆单并触发 `S4-01` 测试左移。此前的技术侧清单用于核对方案和依赖。
