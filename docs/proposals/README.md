---
verified: 2026-12-17
---

# 方案

本目录存放正在讨论或准备进入开发的实施方案。**这里的内容只是提议或未结案计划，不代表已实现的现状，也不单独构成编码授权。**

- 文件名：`YYYY-MM-DD-标题.md`，文件头写 `status`（`discussing` / `accepted` / `rejected`）和 `date`。
- 结案时：已落地结论写入现行文档，新拍板的决策单写 ADR 至 [decisions/](../decisions/README.md)，剩余待办同步进 [backlog.md](../backlog.md)，原方案文件原名移入 [records/](../records/README.md) 并冻结。

详细规则见[维护规则](../maintenance.md#3-方案docsproposals)。

方案保留当时的名称与计划。工程标识按 [ADR 0021](../decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md) 核对。标准研发流程按 [ADR 0022](../decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) 和[工作流规范](../product/requirements-to-dispatch.md)执行。12 月 11–14 日的讨论稿及全景图已[归档](../records/README.md)。

| 方案 | 状态 | 发起日期 | 与现行文档的关系 |
| --- | --- | --- | --- |
| [融合底座与 Phase 1 实施方案](2026-12-05-Orbyt融合底座与Phase1实施方案.md) | `accepted` | 2026-12-05 | ADR 0001–0007。Phase 1–2 已实现，真实项目复盘及验收见 V-04、V-05。 |
| [AI-Native 演进架构与分阶段实施方案](2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md) | `accepted` | 2026-12-09 | ADR 0008–0014。Phase A 已实现，Phase B 有剩余验收项，Phase C–D 待实施。见 R-14–R-16。 |
| [M1 实战任务池包与简报样例](2026-12-11-Orbyt-M1实战任务池与简报样例.md) | `accepted` | 2026-12-11 | ADR 0015–0018。保留任务拆分与依赖样例。M1 尚未启动，放行条件见 ADR 0022，实施范围见 R-17。 |
