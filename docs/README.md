---
verified: 2026-12-17
---

# 文档地图

## 怎么读

本仓库文档按目录分为五类。**判断一份文档能不能当现状，只看它在哪个目录**（完整规则见 [maintenance.md](maintenance.md)）：

| 目录 / 文件 | 是什么 | 能不能当现状 |
| --- | --- | --- |
| 下表「现行文档」列出的 | 项目现在的实况、已确认目标、架构设计、工程规范与环境说明 | **能**；与源码或运行配置冲突时以源码/实际配置为准，并同步修文档 |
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
| 个人 Runtime 按项目授权自动调度与暂停接单 | [ADR 0027](decisions/0027-允许员工按项目授权个人Runtime参与自动调度.md) |
| Phase 1–3 功能需求、角色流与验收标准 | [产品需求文档（PRD）](product/prd.md) |
| 融合架构总览（当前实况 vs 目标架构、三侧上下文、安全边界） | [架构概览](architecture/README.md) |
| 一步到位多机 AI Runtime 与出站 WS 通信协议 | [Runtime 与通信协议](architecture/runtime-and-protocol.md) |
| Run 派发、REST/SSE、项目 GitHub 绑定与交付重试 | [Run 执行与交付接口](architecture/run-execution-api.md) |
| 0→1 / 1→100 自定义工作流、4 角色契约与对话提案确认机制 | [工作流与对话编排](architecture/workflow-and-orchestration.md) |
| Enoia v3 目标总体技术架构（对齐产品 5 列 / 16 份规范、分层任务池、测试左移与 `S3-03` 自动合并） | [Enoia 目标总体技术架构（v3）](architecture/enoia-target-architecture-v3.md) |
| Enoia `0089+` 物理数据模型 DDL（`0089`–`0091` 向前兼容迁移）与权威状态机（`FSM-01`–`03`） | [Enoia `0089+` 数据模型与状态机](architecture/enoia-0089-data-model-and-fsm.md) |
| Enoia v2 全量 REST / SSE / Outbox / WSS 接口与事件契约（`@enoia/contracts` 唯一真相源） | [Enoia v2 全量接口与事件契约](architecture/enoia-v2-api-and-event-contracts.md) |
| 工程规范、外部参考标准与安全/质量红线 | [工程规范总入口](engineering/README.md) |
| **公司级通用技术架构设计规范（`S2-01`–`S2-04`、`G1-01` + 四大技术栈附表，可挂载 Enoia 技能库）** | [公司级通用技术架构规范](engineering/standards/README.md) |
| Enoia C4 L3 架构工程与实施规范（绞杀者模块、0 环 DAG、`.dependency-cruiser.cjs` 与 8 条不变量红线） | [Enoia 工程实施规范（v2）](engineering/enoia-engineering-implementation-v2.md) |
| Antigravity Desktop 三方协作执行细则（主代理 / Codex CLI / UI 子代理） | [协作分工规范](engineering/collaboration-and-workflow.md) |
| 本机工具链、验证环境（Kaneo / NocoBase / FRP / Certbot）与运维命令 | [开发与运行环境](development.md) |
| 文档分类、证据性质规则、更新触发与校验脚本 | [文档维护规则](maintenance.md) |

---

## 进行中的方案

| 方案 | 状态 | 说明 |
| --- | --- | --- |
| [Enoia 融合底座与 Phase 1 实施方案](proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md) | `accepted` | 基于 `ADR 0001`–`0007` 的 Phase 1–2 实施路线；Phase 1 Step 1–4（`R-01`–`R-06`）与 Phase 2 Step 5–7（`R-07`–`R-09`）均已完成全栈实现、自动化实库/Codeg 验收与双端独立异构复审（全部 P0 清零），余留真实内部小项目复盘（`V-04`）与公网真仓/真模型手测（`V-05`、`V-06`） |
| [Enoia AI-Native 演进架构与分阶段实施方案](proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md) | `accepted` | 基于 `ADR 0008`–`0014` 的 AI-Native 联合架构蓝图：**Phase A（`R-13`）**已完成实现、16 项回归验证与双端独立异构复审（P0=0）并关闭；**Phase B（`R-14`，Slice 1 无仓 PRD 交付闭环）**已完成 B1–B4 全栈实现（0 新迁移）、两轮独立复审修复及全量自动化回归，第 3 轮只读复审已达 Gemini `P0=0` 与 GPT 前端界面本身 `P0=0`，余 6 项后端 `P0` 边界项与真实浏览器手测（含 `V-06`）见 [backlog.md](backlog.md)；Phase C–D（`R-15`–`R-16`）尚未编码实现 |
| [Enoia M1 实战任务池包与简报样例](proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) | `accepted` | 基于 `ADR 0015`–`0018` 与 `G1-01` 产出的 Enoia M1 已批准实施任务包（前置清零 `R-14` + 5 项 P0 锁 7 项 P1、依赖解锁 DAG、测试左移 `S4-01` 场景包与 2 份完整 `TaskBrief` 样例，尚未进入编码实施，见 [backlog.md](backlog.md) `R-17`） |

---

## 给 AI 的提示

- 开始任务前先读 [AGENTS.md](../AGENTS.md)、本页与 [backlog.md](backlog.md)，再读对应主题的现行文档。
- `records/`、`proposals/`、`external/` 不代表现状；引用时必须标明写作日期，并与现行文档或源码核对。
- 修改代码、接口、表结构、配置或规则时，在同一批次更新对应现行文档、按需新增决定并更新 `backlog.md`，最后运行 `python3 docs/_tools/check_docs.py`。
