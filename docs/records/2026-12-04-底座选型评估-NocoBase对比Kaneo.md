> 时间点记录：内容停留在写作当时，不代表现状。现状见 [docs/README](../README.md)。

# 技术底座选型评估：从 NocoBase 转向 Kaneo（及二开可行性分析）

> **文档状态**：初步选型评估 / 讨论稿（**非最终决定**）  
> **日期**：2026-12-04  
> **适用范围**：团队内部同步与决策对齐（可直接转发私有群）

---

## 一、核心结论（一分钟速览）

1. **放弃原定的 NocoBase 作为二开底座**：今天完成了 NocoBase 实测部署并核查了官方源码与许可协议——官网展示的 **AI 协同工作台（NocoBase 3 Studio）闭源无源码**，自定义工作流属于付费商业版能力，且协议存在禁止做 AI/Agent 开发平台的硬红线。
2. **初步选定 Kaneo（MIT 协议）作为任务状态机中枢与二开底座**：源码 100% 开源无商业阉割，原生覆盖看板/自定义字段/任务依赖/Webhook/MCP/Git 自动移列，且提供官方插件 SDK，**全栈 TypeScript（Hono + Drizzle + PostgreSQL + React）二开友好**。
3. **两套工具的分工定位**：
   - **Kaneo**（体验环境：`https://kaneo.sneezio.com`）：作为实际的任务中枢与二次开发底座；
   - **NocoBase 3 Studio 社区版**（参考环境：`https://orbyt.sneezio.com/main/`）：保留作“活体参考样板”，重点借鉴其 **AI Runtime 多机调度、跨模型审阅与验收交互设计**。

---

## 二、为什么放弃原定的 NocoBase 作为底座

今天先后实测部署了 NocoBase 2.x（`v2.2.55`）与 NocoBase 3 Studio 社区版（`nocobase/studio-ce`），并逐条核查了容器包结构与 GitHub `v3` 分支的 `LICENSE.txt`（2026-11-16 版），发现 3 个无法绕过的硬约束：

1. **正式 AI 工作台闭源无源码**
   - GitHub `nocobase/nocobase`（`v3` 分支）开源的仅是底层应用框架 **NocoBase Core**；
   - 官网展示的多 Agent 研发协同工作台 **Studio** 以私有编译镜像（`dist/` + `vendor/@nocobase/studio-*`）分发，不公开源码，也不向社区版提供自定义工作流插件扩展机制。
2. **自定义多角色工作流位于收费墙后**
   - Studio 社区版仅内置 2 条固定开发工作流（`Simple` 与 `Standard`）；
   - 我们核心需要的**多角色自定义工作流、研发前技术负责人审批、双人会签、预算熔断控制、企微/飞书 SSO** 属于专业版（**¥50,000 / \$8,000 一次性买断**），质量管理与自动回归闭环属于企业版。
3. **许可协议存在明确红线**
   - **第 5.4 / 7.3 条**：严禁基于 NocoBase（含 Core 与 Studio，无论原版或修改版）对外提供任何形式的 AI 应用开发平台、Agent 开发平台 SaaS/PaaS 或开发者工具；
   - **第 5.5 条**：禁止公开发布与商业版功能相同或实质相似的插件、模板或扩展（仅允许公司纯内部自用）。

---

## 三、为什么初步选定 Kaneo：与我们要求的匹配度核查

核查了 `github.com/usekaneo/kaneo` 源码并完成了实测部署，结论是 **Kaneo 高度契合我们的任务状态机中枢需求，且二开自由度最高**：

| 我们的核心诉求 | Kaneo 现状（基于源码实测） | 匹配度 |
| :--- | :--- | :---: |
| **无协议隐患、可深度二开与产品化** | **100% 纯 MIT 协议**（近 1 万 Star、高频迭代），无任何商业附加条款或功能阉割 | ✅ 完全匹配 |
| **0→1 串行架构锁住 1→100 并行研发** | 原生免费支持**自定义状态列（`column`）、自定义字段（`custom-field`）、子任务与任务依赖（`task-relation`）、自定义角色权限** | ✅ 完全匹配 |
| **工单状态机 + 事件驱动解耦多 Agent** | 原生提供**三级 Webhook**（实例级、项目级、个人级，含签名与重试队列）及官方 **`@kaneo/plugin-sdk`**（直接暴露 `task.created`、`task.status_changed`、`task.assignee_changed`、`task.moved`、`comment.created` 等 11 个事件钩子） | ✅ 完全匹配 |
| **对接本机 Codex / Claude Code** | 原生内置 **MCP Server（`/api/mcp`）**、REST API + API Keys + OAuth，以及 **GitHub / GitLab / Gitea** 双向集成（`branch_push` / `pr_opened` / `pr_merged` 自动移列） | ✅ 完全匹配 |
| **轻量化部署与运维** | 单容器应用 + PostgreSQL（2 容器），显著轻于 Plane（8–10 容器） | ✅ 完全匹配 |
| **AI Runtime 调度、网页对话窗、审批门控** | 原生不包含，需要二次开发补齐 | 🔧 需二开补齐 |

### 候选底座横向对照

| 维度 | Plane CE | NocoBase 3 Studio CE | **Kaneo** |
| :--- | :--- | :--- | :--- |
| **协议** | AGPL-3.0 | Studio 闭源 + 限制做 AI 平台 | **纯 MIT（无任何商业限制）** |
| **开箱 AI 调度** | 无 | **最强**（自带多机 Runtime + 2 条固定流） | 无（自带 MCP + Webhook + 插件 SDK） |
| **自定义工作流/字段二开** | 难（Django + Next 微服务重，商业版锁字段） | 无法二开（无源码） | **最友好（纯 TS：Hono + Drizzle + React）** |
| **当前定位** | 暂不采用 | 留作 **AI Runtime 交互参考样板** | **初步确定为任务中枢与二开底座** |

---

## 四、Kaneo 缺失能力与二次开发难度评估

Kaneo 本质是克制的开源 Linear / Jira，**原生不包含 AI 执行端调度器和网页端 AI 对话窗口**。围绕我们的落地目标，需要二开补齐以下 3 大模块（PRD、架构蓝图、角色规范等文档直接沉淀在 Git 仓库，Kaneo 任务挂链接与摘要，不重复造重型 Wiki）：

### 1. AI 执行端接入与多机 Runtime（核心模块）
- **要做什么**：借鉴 NocoBase Studio 的 Runtime 思路，接入个人电脑与团队服务器上的 **Codex / Claude Code / OpenCode**，支持随时上下线、认领任务、独立 `git worktree` 隔离执行、并发上限控制、执行日志与结果回写。
- **二开难度**：**中等**（核心难点不在 Kaneo 本身，而在本地/服务端 Runner 的沙箱隔离、任务抢占防重与异常超时熔断）。
- **渐进落地策略**：第 1 阶段无需重开发，**1–2 天**即可先用 Kaneo 原生 **MCP + 轻量本地 Pull Runner** 跑通端到端接单闭环；跑顺后再补统一的 Runtime 管理页面与多机调度。

### 2. 自定义工作流与审批门控
- **要做什么**：在 Kaneo 原生“Git 事件自动移列”之外，补齐我们的研发治理规则——例如：
  - 0→1 架构前置任务未完成时锁定下游并行开发子单；
  - 进入研发前需人类/技术负责人审批确认（`Ready` 门控）；
  - 强制写审分离（开发完成后自动触发独立审阅 Agent）；
  - 审阅打回超轮数（如 >2 轮）自动转入 `Blocked` 熔断并通知人工介入。
- **二开难度**：**低～中等**。Kaneo 后端基于 **Hono + Drizzle ORM**，模块边界非常清晰，利用官方 `@kaneo/plugin-sdk` 的 11 个事件钩子，或在 `task` / `column` 流转层增加状态机校验守卫，**几天内即可产出第一版**。

### 3. 网页端 AI 对话窗口与需求拆单助手
- **要做什么**：在 Kaneo 网页端增加侧边 AI 对话抽屉，让产品/业务/Leader 通过自然语言梳理需求、补齐验收标准，并直接调用 Kaneo 内部 API / MCP 一键生成标准主任务与子任务。
- **二开难度**：**低**。前端为标准 React + TanStack，接入大模型流式对话 + 工具调用（创建/更新任务、拉取上下文）即可，工程成熟度高。

---

## 五、总体评估与下一步建议

- **整体二开难度结论**：**中等偏低、风险可控**。全栈统一 TypeScript（API、Web、CLI、MCP、插件 SDK 一套技术栈），无复杂微服务包袱。以 Kaneo 为底座相当于省去 **1–2 个月**重造看板、权限体系、自定义字段、Webhook 队列、Git 同步与 MCP 的基础开发量，团队可以把精力聚焦在真正核心的 **AI Runtime 调度** 与 **0→1 / 1→100 研发工作流治理** 上。
- **当前可用体验环境**（供团队对比体验）：
  - **Kaneo 底座体验**：`https://kaneo.sneezio.com`（端口 `14000` 穿透，MCP 端点 `https://kaneo.sneezio.com/api/mcp`）
  - **NocoBase Studio 参考样板**：`https://orbyt.sneezio.com/main/`（重点看 Runtimes、Issues 交付报告、跨模型审阅与验收交互）
- **建议下一步**：
  1. 团队成员体验两套环境，对齐对 Kaneo 底座和 NocoBase Runtime 借鉴点的共识；
  2. 确认无异议后，输出 **基于 Kaneo 的二开技术架构设计**（插件层 vs Fork 改动边界、AI Runtime 协议、首期 MVP 状态机与审批流拆解）。
