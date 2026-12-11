---
verified: 2026-12-11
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
| 项目定位、当前状态与总入口（无 YAML 文件头） | [根 README](../README.md) |
| AI 代理启动规则与三方协作分工（无 YAML 文件头） | [AGENTS.md](../AGENTS.md) |
| 唯一未关闭事项总表（待决定 / 待验证 / 待办 / 已知约束） | [未关闭事项（Backlog）](backlog.md) |
| 目标用户、核心价值、非目标与指标口径 | [产品愿景](product/vision.md) |
| Phase 1–3 功能需求、角色流与验收标准 | [产品需求文档（PRD）](product/prd.md) |
| 融合架构总览（当前实况 vs 目标架构、三侧上下文、安全边界） | [架构概览](architecture/README.md) |
| 一步到位多机 AI Runtime 与出站 WS 通信协议 | [Runtime 与通信协议](architecture/runtime-and-protocol.md) |
| Run 派发、REST/SSE、项目 GitHub 绑定与交付重试 | [Run 执行与交付接口](architecture/run-execution-api.md) |
| 0→1 / 1→100 自定义工作流、4 角色契约与对话提案确认机制 | [工作流与对话编排](architecture/workflow-and-orchestration.md) |
| 工程规范、外部参考标准与安全/质量红线 | [工程规范总入口](engineering/README.md) |
| Antigravity Desktop 三方协作执行细则（主代理 / Codex CLI / UI 子代理） | [协作分工规范](engineering/collaboration-and-workflow.md) |
| 本机工具链、验证环境（Kaneo / NocoBase / FRP / Certbot）与运维命令 | [开发与运行环境](development.md) |
| 文档分类、证据性质规则、更新触发与校验脚本 | [文档维护规则](maintenance.md) |

---

## 进行中的方案

| 方案 | 状态 | 说明 |
| --- | --- | --- |
| [Orbyt 融合底座与 Phase 1 实施方案](proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md) | `accepted` | 基于 `ADR 0001`–`0007` 的 Phase 1–2 实施路线；Phase 1 Step 1–4（`R-01`–`R-06`）与 Phase 2 Step 5–7（`R-07`–`R-09`）均已完成全栈实现、自动化实库/Codeg 验收与双端独立异构复审（全部 P0 清零），余留真实内部小项目复盘（`V-04`）与公网真仓/真模型手测（`V-05`、`V-06`） |
| [Orbyt AI-Native 演进架构与分阶段实施方案](proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md) | `accepted` | 基于 `ADR 0008`–`0014` 的 AI-Native 联合架构蓝图：**Phase A（`R-13`）**已完成实现、16 项回归验证与双端独立异构复审（P0=0）并关闭；**Phase B（`R-14`，Slice 1 无仓 PRD 交付闭环）**已完成 B1–B4 全栈实现（0 新迁移）、两轮独立复审修复及全量自动化回归，第 3 轮只读复审已达 Gemini `P0=0` 与 GPT 前端界面本身 `P0=0`，余 6 项后端 `P0` 边界项与真实浏览器手测（含 `V-06`）见 [backlog.md](backlog.md)；Phase C–D（`R-15`–`R-16`）尚未编码实现 |
| [公司级通用技术架构设计规范体系方案](proposals/2026-12-11-公司级通用技术架构设计规范体系方案.md) | `discussing` | 对齐产品 5 列 / 16 份规范框架的技术架构牵头 5 份独立规范总纲（`S2-01`–`S2-04` + `G1-01`），与 Orbyt 双轨共创：**Step 1–5 全部草案已齐套**（[S2-04](proposals/standards-draft/S2-04-ta-deploy-nfr-spec.md)、[S2-03](proposals/standards-draft/S2-03-ta-scaffold-spec.md)、[S2-01](proposals/standards-draft/S2-01-ia-data-model-spec.md)、[S2-02](proposals/standards-draft/S2-02-aa-api-contract-spec.md)、[G1-01](proposals/standards-draft/G1-01-task-split-brief-spec.md)、[四大技术栈附表](proposals/standards-draft/tech-stack-profiles.md)），待团队总审后拍板转正 |
| [Orbyt 目标总体技术架构设计方案（v3）](proposals/2026-12-11-Orbyt目标总体技术架构设计方案-v3.md) | `discussing` | 对齐 2026-12-11 产品 5 列 / 16 份规范全景图与白板架构的 L1–L2 总体技术架构升级稿（P0/P1 分层任务池、测试左移 `S4-01`、`S3-03` 代码审查自动合并、`TaskAlert` 与可扩展 Agent 注册表），作为 `S2-04` 一号实战样板 |
| [Orbyt 架构工程与实施规范（v2）](proposals/2026-12-11-Orbyt架构工程与实施规范-v2.md) | `discussing` | 对齐 v3 的 L3 工程与实施硬契约升级稿（包/域单向 DAG、表写主归属、Outbox 四大解环、M1–M3 工程格子与 P0 脚手架清单、`.dependency-cruiser.cjs` 门禁与 8 条核心不变量红线），作为 `S2-03` 一号实战样板 |
| [Orbyt `0089+` 物理数据模型 DDL 与状态机设计](proposals/2026-12-11-Orbyt-0089增量物理数据模型与状态机设计.md) | `discussing` | 冻结 `0000`–`0088`，按 `0089`–`0091` 向前兼容迁移给出全量 PG DDL、单任务活跃派发部分唯一索引、按月分区事件流水与 `FSM-01`–`FSM-03` 合法跃迁矩阵，作为 `S2-01` 一号实战样板 |
| [Orbyt v2 全量接口与事件契约设计](proposals/2026-12-11-Orbyt-v2全量接口与事件契约设计.md) | `discussing` | 面向 `@orbyt/contracts` 的 M1–M3 全量 REST、7 类 Outbox 解环瘦事件、3 条 SSE 频道、WSS 控制帧扩展与四级策略权限矩阵，作为 `S2-02` 一号实战样板 |
| [Orbyt M1 实战任务池包与简报样例](proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md) | `discussing` | Orbyt M1 分层任务池（前置清零 `R-14` + 5 项 P0 锁 7 项 P1）、依赖解锁 DAG、测试左移场景包与 2 份完整 `TaskBrief` 实战样例，作为 `G1-01` 一号实战样板 |

---

## 给 AI 的提示

- 开始任务前先读 [AGENTS.md](../AGENTS.md)、本页与 [backlog.md](backlog.md)，再读对应主题的现行文档。
- `records/`、`proposals/`、`external/` 不代表现状；引用时必须标明写作日期，并与现行文档或源码核对。
- 修改代码、接口、表结构、配置或规则时，在同一批次更新对应现行文档、按需新增决定并更新 `backlog.md`，最后运行 `python3 docs/_tools/check_docs.py`。
