---
verified: 2026-12-11
---

# 方案

本目录存放正在讨论或准备进入开发的实施方案。**这里的内容只是提议或未结案计划，不代表已实现的现状，也不单独构成编码授权。**

- 文件名：`YYYY-MM-DD-标题.md`，文件头写 `status`（`discussing` / `accepted` / `rejected`）和 `date`。
- 结案时：已落地结论写入现行文档，新拍板的决策单写 ADR 至 [decisions/](../decisions/README.md)，剩余待办同步进 [backlog.md](../backlog.md)，原方案文件原名移入 [records/](../records/README.md) 并冻结。

详细规则见[维护规则](../maintenance.md#3-方案docsproposals)。

| 方案 | 状态 | 发起日期 | 概要 |
| --- | --- | --- | --- |
| [Orbyt 融合底座与 Phase 1 实施方案](2026-12-05-Orbyt融合底座与Phase1实施方案.md) | `accepted` | 2026-12-05 | 统一 pnpm Monorepo 建库、Kaneo/Codeg 源码纳入边界、增量 Schema、多机反连协议与 Phase 1 实施路线（Phase 1–2 已全栈落地，余留 `V-04`/`V-05`/`V-06` 手测与复盘） |
| [Orbyt AI-Native 演进架构与分阶段实施方案](2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md) | `accepted` | 2026-12-09 | 基于 `ADR 0008`–`0014` 的业务/技术/数据（`0085+`）联合蓝图：通用可验证交付、大管家统一命令策略网关、双供给后端、Workflow Engine v2、三库上下文编译与 Slice 1 无仓 PRD 首切路线（尚未编码实现） |
| [公司级通用技术架构设计规范体系方案](2026-12-11-公司级通用技术架构设计规范体系方案.md) | `discussing` | 2026-12-11 | 对齐产品 16 份研发规范框架的技术架构牵头 5 份独立规范总纲（`S2-01`–`S2-04` + `G1-01`），与 Orbyt 双轨共创；**Step 1–5 全部草案已齐套**：[S2-04](standards-draft/S2-04-ta-deploy-nfr-spec.md)、[S2-03](standards-draft/S2-03-ta-scaffold-spec.md)、[S2-01](standards-draft/S2-01-ia-data-model-spec.md)、[S2-02](standards-draft/S2-02-aa-api-contract-spec.md)、[G1-01](standards-draft/G1-01-task-split-brief-spec.md) 与共用 [四大技术栈附表](standards-draft/tech-stack-profiles.md)，待总审拍板转正 |
| [Orbyt 目标总体技术架构设计方案（v3）](2026-12-11-Orbyt目标总体技术架构设计方案-v3.md) | `discussing` | 2026-12-11 | 在 12-10 v2 底座上对齐产品 5 列 / 16 份规范全景图（P0/P1 任务池与快捷通道、Gate 1 触发测试左移 `S4-01`、取消独立人工 Gate 2 改由代码审查 Agent `S3-03` 自动合并、`TaskAlert` 预警与扩展 Agent 槽位），同时作为 `S2-04` 一号实战样板 |
| [Orbyt 架构工程与实施规范（v2）](2026-12-11-Orbyt架构工程与实施规范-v2.md) | `discussing` | 2026-12-11 | C4 L3 编码防跑偏硬契约升级稿：对齐 v3 总体架构（`task_tier`/P0 锁 P1、`gate1.approved` 双驱动测试左移、`task_alerts` 写主归 L1 保持 0 环、`.dependency-cruiser.cjs` 门禁、M1–M3 工程格子与 P0 脚手架清单、8 条不变量红线），同时作为 `S2-03` 一号实战样板 |
| [Orbyt `0089+` 物理数据模型 DDL 与状态机设计](2026-12-11-Orbyt-0089增量物理数据模型与状态机设计.md) | `discussing` | 2026-12-11 | 冻结 `0000`–`0088`，按 `0089`–`0091` 三批向前兼容增量给出 17 张核心/扩展表精确 PG DDL、部分唯一互斥锁、按月分区流水表、Append-Only 约束与 `FSM-01`–`FSM-03` 合法跃迁矩阵，同时作为 `S2-01` 一号实战样板 |
| [Orbyt v2 全量接口与事件契约设计](2026-12-11-Orbyt-v2全量接口与事件契约设计.md) | `discussing` | 2026-12-11 | 面向 `@orbyt/contracts` 的 M1–M3 全量 REST（AIP `:verb` + 游标分页 + `202` LRO + `Idempotency-Key`）、7 类 Outbox 解环瘦事件、3 条 SSE 频道、WSS 控制帧扩展（含 `DISPATCH_STOP`/`roleCapabilities`）与 `PERM-01`–`PERM-99` 权限矩阵，作为 `S2-02` 一号实战样板 |
| [Orbyt M1 实战任务池包与简报样例](2026-12-11-Orbyt-M1实战任务池与简报样例.md) | `discussing` | 2026-12-11 | 按 `G1-01` 产出的 M1 全套分层任务池（`T-M1-00` + 5 项 P0 锁 7 项 P1）、并行解锁 DAG、测试左移 `S4-01` 场景包与 2 份可直接开工的完整 `TaskBrief` 实战样例，作为 `G1-01` 一号实战样板 |
