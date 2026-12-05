---
status: accepted
date: 2026-12-04
---

# 0003 放弃 NocoBase 底座，改以 Kaneo 控制面融合 Codeg 无头执行内核

## 背景

团队评估了 Jira、Plane CE、NocoBase 3 Studio CE、Kaneo 和 Codeg 五类候选方案：
- Jira 已无开源及新购自托管路线；
- Plane CE 为 AGPL-3.0，部署偏重（8–10 容器、4C 8G 起步），且自定义工作项类型/字段锁在商业版；
- NocoBase 3 Studio CE 虽在 AI Runtime 与审批交互体验上非常契合，但实测镜像为闭源私有编译产物（无源码、不可二开自定义工作流），自定义工作流锁在 ¥50,000 专业版，且 `LICENSE.txt` 第 5.4 / 5.5 条明确禁止对外提供 AI/Agent 开发平台及公开发布商业相似能力；
- Kaneo 为纯 MIT 协议（全栈 TypeScript：Hono + Drizzle + PostgreSQL + React），覆盖看板、自定义列/字段、任务依赖、Webhook、Git 同步、MCP 与插件 SDK，但不含 AI Runtime 与对话窗口；
- Codeg 为纯 Apache-2.0 协议，已实现 ACP 20+ Agent 接入、Worktree 无人值守执行、Live Diff、端口预览与浏览器能力，但不含多人组织/权限/任务看板。

## 决定

- **放弃 NocoBase 作为技术与二开底座**；已部署的本机 NocoBase Studio CE 实例仅保留作 AI Runtime、多机调度与验收交互的参考样板。
- **确定采用「Kaneo（控制面）+ Codeg 无头内核（执行面）」融合路线**：
  - Kaneo 负责“事和流程”（项目、需求、状态机、自定义工作流、审批、权限、Git 集成与统一 Web 外壳）；
  - 丢弃 Codeg 的 Next.js 前端和 Tauri 桌面壳，仅复用其无头 Rust AI Runtime（`codeg-server` / `acp` / `work_task` / 浏览器与预览能力）；
  - 在统一界面内嵌持有“控制面 + 执行面 + 仓库规范”三侧实时上下文的对话 AI，支持对话与界面点击双驱动。

## 影响

- 规避了商业协议与闭源收费墙风险，完整拥有 MIT + Apache-2.0 底座演进自由。
- 需要自主建设三块核心增值层：自定义工作流引擎、三侧上下文对话编排层、多机 Runtime 调度注册层。

## 依据

- [2026-12-04 底座选型评估：NocoBase 对比 Kaneo](../records/2026-12-04-底座选型评估-NocoBase对比Kaneo.md)
- [2026-12-04 Orbyt 融合架构初稿](../records/2026-12-04-Orbyt融合架构初稿.md)
- [外部材料来源索引](../external/README.md)
