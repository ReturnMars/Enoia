---
verified: 2026-12-17
---

# 文档地图

## 怎么读

先看文档类别，再区分已实现的行为和已确认的目标。核对实现时以源码、迁移和实际配置为准。五类文档共用一份未关闭事项表，详见[维护规则](maintenance.md)。

| 目录 / 文件 | 是什么 | 能不能当现状 |
| --- | --- | --- |
| 下表「现行文档」列出的 | 项目现在的实况、已确认目标、架构设计、工程规范与环境说明 | 按文中标明的实现范围核对 |
| [decisions/](decisions/README.md) | 正式决定（ADR）：为什么这样做，只增不改 | 解释原因；现状以现行文档为准 |
| [backlog.md](backlog.md) | 唯一未关闭事项总表：待决定、待验证、待办、已知问题 | 是“还没决定/还没做完什么”的唯一清单 |
| [proposals/](proposals/README.md) | 讨论中或待实施的方案 | **不能**，只是提议或未结案计划 |
| [records/](records/README.md) | 时间点冻结记录：前期调研、会议纪要、历史选型说明与已演进初稿 | **不能**，停留在写作当时 |
| [external/](external/README.md) | 外部一手来源、协议核验与参考标准索引 | **不能**，仅作外部来源引用 |

---

## 现行文档

| 主题 | 文档 |
| --- | --- |
| 项目定位、当前状态与总入口 | [根 README](../README.md) |
| AI 代理启动规则与三方协作分工 | [AGENTS.md](../AGENTS.md) |
| 唯一未关闭事项总表（待决定 / 待验证 / 待办 / 已知约束） | [未关闭事项（Backlog）](backlog.md) |
| 目标用户、核心价值、非目标与指标口径 | [产品愿景](product/vision.md) |
| 员工使用自购 AI 模型处理公司项目资料和代码 | [ADR 0026](decisions/0026-允许员工使用自购AI模型处理公司项目资料和代码.md) |
| 个人 Runtime 按项目授权自动调度与暂停接单 | [ADR 0027](decisions/0027-允许员工按项目授权个人Runtime参与自动调度.md) |
| 工作区付费与个人云的使用范围 | [ADR 0028](decisions/0028-允许工作区付费的执行后端选择个人云.md) |
| 功能需求、角色流、目标与验收标准 | [产品需求文档（PRD）](product/prd.md) |
| 已确认的标准研发流程，含两种接入路径、人工联合评审、变更回退与 P0/P1 派发 | [需求接入与研发任务派发规范](product/requirements-to-dispatch.md)（[流程图](product/assets/requirements-to-dispatch.svg)） |
| 融合架构总览（当前实况 vs 目标架构、三侧上下文、安全边界） | [架构概览](architecture/README.md) |
| 一步到位多机 AI Runtime 与出站 WS 通信协议 | [Runtime 与通信协议](architecture/runtime-and-protocol.md) |
| Run 派发、REST/SSE、项目 GitHub 绑定与交付重试 | [Run 执行与交付接口](architecture/run-execution-api.md) |
| 0→1 / 1→100 自定义工作流、4 角色契约与对话提案确认机制 | [工作流与对话编排](architecture/workflow-and-orchestration.md) |
| Enoia v3 目标总体技术架构（对齐产品 5 列 / 16 份规范、分层任务池、测试左移与 `S3-03` 自动合并） | [Enoia 目标总体技术架构（v3）](architecture/enoia-target-architecture-v3.md) |
| 目标架构的 `0089+` 数据模型 DDL（`0089`–`0091` 向前兼容迁移）与权威状态机（`FSM-01`–`03`） | [Enoia `0089+` 数据模型与状态机](architecture/enoia-0089-data-model-and-fsm.md) |
| 已实现的 `@enoia/contracts` 公共契约与规划中的 REST / SSE / Outbox / WSS 接口 | [Enoia v2 全量接口与事件契约](architecture/enoia-v2-api-and-event-contracts.md) |
| 工程规范、外部参考标准与安全/质量红线 | [工程规范总入口](engineering/README.md) |
| **公司级通用技术架构设计规范（`S2-01`–`S2-04`、`G1-01` + 四大技术栈附表，可挂载 Enoia 技能库）** | [公司级通用技术架构规范](engineering/standards/README.md) |
| Enoia 目标架构的 C4 L3 工程实施规范（绞杀者模块、0 环 DAG、`.dependency-cruiser.cjs` 与 8 条不变量红线） | [Enoia 工程实施规范（v2）](engineering/enoia-engineering-implementation-v2.md) |
| Antigravity Desktop 三方协作执行细则（主代理 / Codex CLI / UI 子代理） | [协作分工规范](engineering/collaboration-and-workflow.md) |
| 本机工具链、验证环境（Kaneo / NocoBase / FRP / Certbot）与运维命令 | [开发与运行环境](development.md) |
| 文档分类、证据性质规则、更新触发与校验脚本 | [文档维护规则](maintenance.md) |

---

## 进行中的方案

[方案索引](proposals/README.md)对应分阶段实施计划。[决定索引](decisions/README.md)标明决定的有效范围和取代关系。执行单元、ACP 审阅隔离和旧全局回复的处理分别见 [ADR 0023](decisions/0023-按独立注册的执行单元串行派发任务.md)、[ADR 0024](decisions/0024-生产会话标识缺失时暂按工作区核验审阅隔离.md)、[ADR 0025](decisions/0025-隐藏来源不可追溯的旧全局回复并保留原始记录.md)。[记录索引](records/README.md)保留原始讨论、早期全景图与回听入口。

标准研发流程的放行条件以 [ADR 0022](decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) 为准。评审与调度细则见 [D-08、D-09](backlog.md)，实施进度见同表 R-17。

---

## 给 AI 的提示

- 开始任务前先读 [AGENTS.md](../AGENTS.md)、本页与 [backlog.md](backlog.md)，再读对应主题的现行文档。
- `records/`、`proposals/`、`external/` 不代表现状；引用时必须标明写作日期，并与现行文档或源码核对。
- 修改代码、接口、表结构、配置或规则时，在同一批次更新对应现行文档、按需新增决定并更新 `backlog.md`，最后运行 `python3 docs/_tools/check_docs.py`。
