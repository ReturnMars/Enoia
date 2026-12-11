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
| [Orbyt M1 实战任务池包与简报样例](2026-12-11-Orbyt-M1实战任务池与简报样例.md) | `accepted` | 2026-12-11 | 基于 `ADR 0015`–`0018` 与 `G1-01` 的 Orbyt M1 已批准实施任务包（前置清零 `R-14` + 5 项 P0 锁 7 项 P1、并行解锁 DAG、测试左移 `S4-01` 场景包与 2 份完整 `TaskBrief` 样例，待启动 M1 编码实施，见 [backlog.md](../backlog.md) `R-17`） |
