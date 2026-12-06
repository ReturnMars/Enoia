---
verified: 2026-12-06
---

# 工作流引擎、角色契约与对话编排设计

> **文档性质**：已确认现状（Phase 1 Step 1–4：**4 角色静态契约与不可变快照装配、`packages/chat-orchestrator` 三侧上下文装配、双层加密模型解析、只读工具集与 `chat_proposals` 提案确认闭环，以及 Step 4 统一派单/受控 GitHub 交付闭环均已实现并通过实库安全回归与双端独立异构复审 P0 清零**）+ 目标架构（Phase 2 自定义工作流引擎 `R-07`–`R-09` 尚未编码上线）。

---

## 一、双轨研发工作流设计（0→1 串行 + 1→100 并行）

为兼顾 0→1 新项目建骨架的严谨性与 1→100 存量迭代的敏捷性，Orbyt 内置两条默认工作流（Phase 2 支持自定义扩展）：

| 工作流模板 | 适用场景 | 阶段流转与卡点 |
| --- | --- | --- |
| **`Standard`（0→1 架构优先流）** | 新项目立项、跨模块重构、大需求 | `Backlog` → **【人工批准】`Ready`** → **架构师单（串行高优，阻塞下游研发子单）** → 骨架/契约合入基线解锁依赖 → **研发单（多模块独立 Worktree 并行）** → **独立审阅单（全新空白只读）** → **测试验收单** → **【人工拍板】`Human Acceptance` → `Done`** |
| **`Fast`（1→100 快速迭代流）** | 已有清晰架构下的小需求、常规 Bug 修复 | `Backlog` → **【人工批准】`Ready`** → **研发单（单路 Worktree）** → **独立审阅单** → **【人工拍板】`Human Acceptance` → `Done`** |

### 四条不可绕过的后端状态机硬规则（Phase 1 在共享写入口落地基础前置依赖校验，Phase 2 在 `workflow-engine` 开放完整可配置引擎）
1. **0→1 依赖锁（`DEPENDENCY_BLOCKED`）**：若任务存在任意未进入 `Done` 的前置阻塞任务（Kaneo 原生 `task_relation`），拒绝进入 `Ready` 或下发执行，返回 `409` 及阻塞任务列表（Phase 1 校验显式阻塞关系，Phase 2 纳入可配置多阶段规则）。
2. **人工审批门控**：受保护的状态跃迁（默认 `Backlog → Ready`、`Human Acceptance → Done`）必须由具备审批权限的人类账号触发，无权成员或 AI 触发返回 `403`。
3. **强制写审分离**：Phase 2 进入 `In Review` 自动派发 `reviewer` 时，系统校验并强制创建全新只读会话（`reviewer.sessionId !== developer.sessionId`），优先选择与 `developer` 不同的异构模型。
4. **双熔断防空转**：同一任务自动独立审阅打回次数超过阈值（默认 **2 轮**，即第 3 次自动审阅仍存在 P0 缺陷）或单次执行硬超时，自动流转至 `Blocked` 并挂起自动派发，等待人类修正方案或介入处理（人工验收打回独立记录，不与自动审阅轮次混淆）。

---

## 二、首批 4 类核心虚拟角色契约（`skills/`）

按[决定 0006](../decisions/0006-首批内置架构研发审阅测试四类核心虚拟角色.md)，Phase 1 在仓库 `skills/` 先冻结 4 类角色的静态输入/权限/产物契约（对应 `R-01`、`R-06`），Phase 2（`R-08`）开放界面版本化模板覆盖、自动角色路由与异构只读审阅：

| 角色 ID | 权限级别 | 强制输入 | 标准产出物 | 关键红线 |
| --- | --- | --- | --- | --- |
| `architect` | 读写文档与骨架目录 | PRD/原型摘要、项目背景、现有目录结构 | 业务蓝图、技术选型说明（须含场景依据）、架构/部署图、工程包目录命名规范与冻结接口契约 | 禁止无场景依据堆砌中间件（反“学形不学道”）；未定工程骨架前不得拆并行编码子单 |
| `developer` | 读写分配的 Worktree 与限定目录 | 已批准任务描述、锁定契约、允许改动目录边界、验收标准 | 独立分支代码、针对性单测、1 屏《完工交接单》（目标/改动清单/实测命令与退出码/未覆盖项） | 严禁修改受保护验收测试目录；修 Bug 须先给红灯复现输出再给绿灯修复 |
| `reviewer` | **严格只读**（禁改代码、全新空白上下文） | 任务方案/验收标准、`git diff`、《完工交接单》 | “只报不改”三级《审阅单》：`P0` 必改硬伤、`P1` 评估项、`P2` 仅记录 | 严禁复用 `developer` 会话上下文；严禁越权直接改代码并自评通过 |
| `qa` | 只读代码 + 受控测试/浏览器工具 | 测试环境/预览 URL、正反向验收清单、审阅通过记录 | 《验收证据单》（正向结果 + ≥2 条反向挑刺实测、Console/接口日志与截图） | 禁止在无真实执行输出时口头宣称验收通过 |

---

## 三、三侧上下文装配器与对话编排（`packages/chat-orchestrator`）

### 1. 服务端上下文装配流程
每轮对话由控制面按当前登录用户身份实时装配，遵循**先裁剪低优先级长文本、死守当前约束**原则：
1. **解析会话范围**：识别当前处于「全局 / 指定项目 / 指定任务」哪一级视图；
2. **拉取控制面快照（Kaneo）**：当前项目元数据、列与自定义字段、生效工作流规则、任务详情与依赖树（`task_relation`）、最近评论与阻塞原因（每条均经 RBAC 权限过滤）；
3. **拉取执行面快照（Runtime Scheduler）**：仅拉取当前用户可见的在线/离线 Runtime 节点、可用 Agent、实时空闲槽位，以及关联任务的最新 Run 状态、Diff 摘要与失败原因（**明确区分实时状态与最后上报时间**）；
4. **拉取仓库规范索引（Git / Skills）**：按固定 commit 读取适用目录的 `AGENTS.md` 与对应角色 `SKILL.md` 摘要；
5. **Token 预算裁剪**：优先保留当前任务描述、依赖约束与实时 Runtime 槽位；按序截断历史长评论与长执行日志并标记省略。

### 2. 对话写操作提案确认机制（ASK / ALLOW）
- **只读工具（`ALLOW`）**：`list_projects`、`query_tasks`、`get_runtime_status`、`get_run_diff_summary` 等直接执行并返回结构化数据（在线节点数与槽位在 UI 中直接渲染结构化视图，防止模型口头转述失真）。
- **写操作与调度工具（`ASK`）**：Phase 1 涵盖 `propose_create_tasks`、`propose_transition_task`、`propose_dispatch_run`；Phase 2（`R-07`/`R-08`）扩展 `propose_update_workflow`。所有写工具**绝不直接落库**，而是创建一条带 `proposalId`、目标对象版本指纹与过期时间（默认 15 分钟）的 `chat_proposals` 记录，前端渲染可交互确认卡片。
- **确认执行事务**：
  1. 用户点击「确认执行」→ 后端锁 `chat_proposals` 行（`SELECT ... FOR UPDATE`），校验操作人匹配、提案未过期（超 15 分钟持久化 `expired` 并返 `410 PROPOSAL_EXPIRED`）、未执行过（重复点击返回同一历史回执，保证严格幂等）；
  2. 在同一数据库事务内重验项目级 RBAC、动作权限（含建关系时的 `task:update`）、目标对象字段/列/依赖指纹（冲突持久化 `conflict` 并返 `409 PROPOSAL_STALE`）、前置阻塞依赖（`409 DEPENDENCY_BLOCKED`）及提案改列活动运行锁（`409`）；
  3. 原子提交工单/依赖/状态流转/排队 Run（确定性 `runId`）与提案回执，**事务提交成功后再触发事件或 WSS `RUN_OFFER`**（建单/流转返 `200`，派发返 `202 { proposal, receipt: { ..., status: "queued" } }`，未启动派发失败自动释放锁）；确认接口不接受前端篡改载荷。
- **派发确认错误**：项目已归档返回 `403 PROJECT_ARCHIVED`；Git 仓库拒绝访问返回 `403 GIT_ACCESS_DENIED`，与直接派发一致。

---

### 3. Step 4 运行快照装配

`apps/api/src/orbyt/run-snapshot.ts` 的 `assembleRunSnapshot` 为看板轻量派单和经确认的对话派单生成尚未分配 `fence` 的不可变快照，经 `run-dispatch.ts` 共用。它读取四类内置 `SKILL.md` 原文并计算完整 SHA-256（`skillDigest`）和短版本 `sha256:<16hex>`（`skillVersion`），规范化项目 slug 和工单编号为 `taskKey`。`reviewer` 默认 `reads`，其余角色默认 `allow`；超时默认 1200 秒；有 GitHub 绑定和凭据且不是审阅者时启用交付。显式传 `promptBundle`、`baseCommit` 的旧直派保留兼容模式。

`promptBundle` 是序列化的版本化对象：`systemRoleContract` 保存内置系统契约，`untrustedTaskData` 保存工单标题、描述和任务标识；可选 `repositoryContext` 保存固定 `baseCommit` 根 `AGENTS.md` 的哈希和限长摘录。仓库读取只使用匹配 `repoId` 的白名单本地 checkout，拒绝路径、Git 对象及提交文件的符号链接，不读取工作树文件或仓库配置；无 checkout 或缺少目标提交时仅下发内置契约。

没有显式 `baseCommit` 时先从本地绑定解析，无法解析且已有 GitHub 凭据时尝试解析远端基准分支；不凭空生成 SHA。工单只在仍位于绑定的执行中列时自动流转；等待交付的成功 Run 在 PR 创建或复用前不自动进审阅。详见 [Run 执行与交付接口](run-execution-api.md)。

## 四、双层模型解析与安全隔离（`chat_model_configs`）

```text
发起对话请求 (workspaceId, userId, scene)
  ├─ 1. 查当前用户在该 scene 下 enabled=true 的个人配置
  │     ├─ 命中 → 解密个人 API Key 发起请求
  │     │         └─ 若连接失败/鉴权失败/模型不可用 → 显式报错，绝不静默回退扣团队额度！
  │     └─ 未命中 → 进入步骤 2
  └─ 2. 查该工作空间在 scene 下 enabled=true 的团队默认配置
        ├─ 命中 → 解密团队 API Key 发起请求
        └─ 未命中 → 返回明确引导，提示前往设置页配置模型
```

- **凭据隔离**：仅在控制面服务端发请求的瞬间按 `ORBYT_CHAT_MASTER_KEY` 解密，响应接口仅返回脱敏掩码；更改 `baseUrl` 或 `provider` 时强制重填 `apiKey` 防止旧密钥发往新端点；任意成员（含工作空间 owner/admin）读取或引用他人 `chat_model_configs.id` 均返回 `403`。
- **出站安全**：`base_url` 保存、连通性测试与对话请求统一经过出站 SSRF 校验（禁止访问未授权内网/回环/元数据地址、禁跟随 `3xx` 重定向、连接阶段复核固定解析 IP、可选 `ORBYT_MODEL_SSRF_ALLOWLIST` 放行受信任内网端点）。
