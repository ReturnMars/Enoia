---
verified: 2026-12-17
---

# 多机 AI Runtime 架构与出站 WSS 通信协议

| 范围 | 协议与边界 |
| --- | --- |
| 有仓执行（已实现） | `/api/runtime/v1/ws` 处理 `RUN_*`。下文时序、租约和断连规则针对 v1，见[协议定义](../../packages/protocol/src/index.ts)。 |
| 无仓 PRD（Phase B 已实现） | `/api/runtime/v2/ws` 独立协商 `non_repo_task`。`WELCOME_V2`、`HELLO_V2`、`RESUME_V2` 与 `ATTEMPT_*` 见 [v2 帧定义](../../packages/protocol/src/v2.ts)。制品经 `/api/runtime/v2/attempts/:attemptId/artifacts` 上传，见[交付接口](run-execution-api.md#phase-b-无仓交付接口r-14-后端)。 |
| 后续目标 | [ADR 0013](../decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) 的遥测扩展与可恢复大管家会话见 [R-15](../backlog.md)。`DISPATCH_*` 与 30 秒心跳、2 分钟超时属于 [v3 目标协议](enoia-v2-api-and-event-contracts.md)。 |

现有 [v1 调度器](../../packages/runtime-scheduler/src/scheduler.ts)和 [v2 调度器](../../packages/runtime-scheduler/src/v2.ts)默认均为 15 秒心跳、45 秒离线。一次 Run 的硬超时另行配置。

---

## 一、核心设计原则：一步到位统一反连

按[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)，**服务端托管节点与成员个人电脑节点使用完全同一套接入协议，不做“单机直连过渡版”**：

1. **统一出站 WSS 长连接**：无论节点部署在云服务器还是个人笔记本（NAT 内网之后），均由本机 `packages/runtime-daemon` 主动连向控制面的相应版本端点（同机部署亦不绕过），彻底免去个人电脑配置公网 IP 或内网穿透。
2. **隔离本机 `runtime-core`**：`runtime-daemon` 在本机以独立认证令牌拉起并连接 `apps/runtime-core`（Codeg 无头内核 `codeg-server`），显式仅绑定回环地址，不对外发布端口，也不代理任意未声明请求。
3. **最大风险防控——防“脑裂双跑”**：分布式执行中最大的工程风险不是 WS 断连，而是**控制面误以为旧 Run 已停止并改派，但旧机器上的 Coding Agent 仍在后台继续改代码或提 PR**。因此必须同时引入 **会话纪元（`sessionEpoch`）+ 执行代号（`fence`）+ 显式释放锁（`released_at`）**。

---

## 二、连接与任务生命周期时序

```mermaid
sequenceDiagram
    participant CP as "控制面 (apps/api + scheduler)"
    participant DM as "节点守护 (runtime-daemon)"
    participant CG as "无头内核 (runtime-core / Codeg)"

    DM->>CP: "WSS Upgrade (携带节点专属 Token)"
    CP-->>DM: "WELCOME (分配递增 sessionEpoch)"
    DM->>CP: "HELLO (平台/可用Agent/槽位上限/仓库白名单ID)"
    DM->>CP: "RESUME (上报本机持久化残留 Run 与最后 seq)"
    CP-->>DM: "RESUME_ACK (返回控制面已释放的 resolvedRunIds)"

    Note over CP,DM: "心跳每 15s 上报活动 Run 与空闲槽位；45s 超时判 offline"

    CP->>DM: "RUN_OFFER (询问是否可承接 runId)"
    DM-->>CP: "RUN_ACCEPT (校验仓库白名单与本地槽位)"
    Note over CP: "事务内重验阶段、权限、依赖，锁工单并分配 fence"
    CP->>DM: "RUN_START (runId, fence, 不可变执行快照)"
    Note over DM: "持久化 (runId, fence) 后准备隔离的 Worktree 并调用 Codeg"
    DM->>CG: "启动指定 ACP Agent (独立目录与受限环境)"

    loop "流式执行回传"
        CG-->>DM: "阶段/日志/Diff/自测/用量事件"
        DM->>CP: "RUN_EVENT (runId, fence, seq, kind, data)"
        CP-->>DM: "EVENT_ACK (runId, ackedSeq，事务提交后返回)"
    end
```

---

## 三、v1 协议帧契约（已实现 · Step 2）

### 公共信封
下例展示一帧合法的心跳信封。
```json
{
  "v": 1,
  "type": "HEARTBEAT",
  "messageId": "uuid-v7",
  "traceId": "trace-xxx",
  "sessionEpoch": 4,
  "payload": { "activeRunIds": [], "usedSlots": 0, "maxConcurrency": 1 }
}
```
- 服务端入口在 `JSON.parse` 之前校验 UTF-8 单帧字节上限（`256 KiB`），解析后校验协议版本、消息类型与 PostgreSQL `int4` 整数上界（`<= 2_147_483_647`，且 `timeoutSec <= 86_400`），并禁用 `perMessageDeflate`；仅接受与节点当前 `sessionEpoch` 匹配的连接写入，发生协议错误或同序号载荷冲突时同步中止会话并 fail-closed 断开，阻断后续管线化帧写入。

### 核心消息类型
| 方向 | `type` | 语义与关键字段 |
| --- | --- | --- |
| 节点 → 控制面 | `HELLO` | 严格校验（拒绝伪造 `ownerUserId`/`visibility`/宿主机路径与 `__proto__`）：上报 `os`/`arch`、已探测 Agent（`codex`/`claude`/`opencode` 等）、`maxConcurrency`、本地允许仓库 ID 列表（节点的归属人 `owner_user_id` 与共享范围 `visibility` 以控制面登记为准） |
| 节点 → 控制面 | `RESUME` | 重连后在 `HELLO` 之后对账：上报本机持久化记录中未终结的 `(runId, fence, localExecId, lastSeq, processAlive, state, processTreeExitedAt)` |
| 控制面 → 节点 | `RESUME_ACK` | `RESUME` 对账完成或人工调用 `POST .../release` 后下发 `resolvedRunIds`；节点**仅在确认本地进程组已退出后**才清除对应 Run 的本地 `#uncertain` 隔离标记并恢复接单 |
| 节点 → 控制面 | `HEARTBEAT` | 每 **15 秒** 发送，携带`activeRunIds`、`usedSlots` 与 `maxConcurrency`；服务端据此刷新 `last_seen_at` 并为匹配 `fence` 的活动 Run 续租 |
| 控制面 → 节点 | `WELCOME` | 握手通过后分配严格递增的 `sessionEpoch` 与心跳/超时参数（默认 15s / 45s） |
| 控制面 → 节点 | `RUN_OFFER` | 仅询问节点能否接单（不含正式执行授权） |
| 节点 → 控制面 | `RUN_ACCEPT` / `RUN_REJECT` | 节点校验本机槽位、`realpath` 仓库白名单与隔离状态后应答；拒绝须给机器原因码（如 `SLOTS_FULL`、`REPO_NOT_MAPPED`、`RECONCILING`、`DRAINING`、`AGENT_UNAVAILABLE`、`DUPLICATE_RUN`） |
| 控制面 → 节点 | `RUN_START` | 数据库事务提交租约与 `fence` 后下发；携带不可变快照（`runId`、`fence`、`taskId`、`projectId`、`repoId`、`baseCommit`、`role`、`promptBundle`、`allowedPathsHint`、`timeoutSec <= 86400`；Phase 3 `R-10` 可选扩展成本预算上限） |
| 控制面 → 节点 | `RUN_CANCEL` | 人类中止、超时或吊销节点时下发，要求终止对应 `runId` 整个子进程树并回传停止证据 |
| 节点 → 控制面 | `RUN_EVENT` | 携带单调递增 `seq`、`fence`、`kind`（`phase`/`log`/`diff`/`test_result`/`usage`/`terminal`）与结构化载荷；大日志与大 Diff 分块限额并显式标记截断；同 `(runId, seq)` 规范化载荷哈希冲突直接拒收并断开会话 |
| 控制面 → 节点 | `EVENT_ACK` | 控制面在 `run_events` 事务提交后返回最高连续 `ackedSeq`；节点仅在收到 ACK 后才清理本地事件缓冲 |

### v1 执行与受控交付

- `0081` 为 `ticket_runs` 增加 `(task_id, created_at DESC, run_id DESC)` 索引；新增 `run_deliveries`，以 `(run_id, fence)` 去重（`fence >= 1`），关联工作区、项目、工单与运行，支持 `pending → pushed → pr_created` 及 `failed`，并记录 `pushed_at` 里程碑使建 PR 失败后的 `retry-delivery` 无需重推或依赖本地暂存 bundle。绑定表增加可空 GitHub provider、`pat` / `github_app` 模式和五列凭据封套（全空或全非空），草稿 PR 默认关闭。
- v1 `RUN_START` 快照支持可选 `taskKey`、`baseBranch`、`skillDigest`、`permissionMode`、`testCommand`、`deliveryEnabled`；未提供权限时，`reviewer`、`qa` 默认 `reads`，写角色默认 `allow`。`reviewer` 和固定候选的 QA 不执行 `testCommand`。`RUN_EVENT` 保持六类并兼容旧 `{phase}` / `{text}`，整帧和 `data` 上限为 256 KiB / 252 KiB；发送侧先脱敏再按 UTF-8 字节截断，只上报仓库相对路径。
- `@enoia/git-adapter` 提供 `parseRepoUrl`、`verifyAccess`、`pushBundleBranch`、`findOrCreatePullRequest`，没有合并或强推接口。GitHub PAT 已实现，GitHub App installation token 注入点及其他 provider 类型预留。AES-256-GCM 封套的 AAD 绑定工作区、项目、规范化仓库地址；`ENOIA_GIT_MASTER_KEY` 未设置才回退 `ENOIA_CHAT_MASTER_KEY`。控制面 `DeliveryService` 采用三段式短事务（全部外部 Git/GitHub 网络 I/O 移出数据库事务），并在归档工作空间/项目、凭据解密前严格 fail-closed 拦截。
- 交付 Git 要求 2.37+，默认只接收不超过 16 MiB、含单个目标 ref 的 bundle。临时 bare repo 验证提交与祖先关系；固定 IP 的 HTTPS Git 不接受重定向，凭据只透过单次 Git 调用的 askpass 环境供给。远端已有同 SHA 可重试，异 SHA 拒绝；实际推送端再次校验接收端引用广告，覆盖首次查询后出现的同名分支竞态。Git REST 与传输共同使用出站地址策略；`ENOIA_GIT_SSRF_ALLOWLIST` 和 `ENOIA_MODEL_SSRF_ALLOWLIST` 可放行经核准的 TUN Fake-IP，不放行私网、回环与元数据地址。
- HTTP/SSE 契约与阶段守卫见 [Run 执行与交付接口](run-execution-api.md)，探针及自动化命令见[开发与运行环境](../development.md#step-4-执行与交付实库回归)。

---

## 四、防重、断连恢复与安全隔离规则

### 1. 先落库再启动（两阶段防双跑）
- 任务获批派发时先以 `queued` 落库；收到节点 `RUN_ACCEPT` 后，控制面在同一 PostgreSQL 事务中：
  1. 锁定工单行与目标节点行，复核权限和工作流依赖。绑定项目的写角色要求任务在 `Ready`，候选审阅与 QA 要求任务在 `In Review` 且候选有效。
  2. 插入/更新 `ticket_runs`（受部分唯一索引 `(task_id) WHERE released_at IS NULL` 保护），分配 `fence` 与初始租约；
  3. 将写角色任务推进为 `In Progress`，候选审阅与 QA 保持 `In Review`。提交后才发送 `RUN_START`。
- `runtime-daemon` 收到 `RUN_START` 后先持久化 `(runId, fence)` 到本地状态文件再调用 `runtime-core`。重复收到同 `runId + fence` 时仅返回已有状态；若本地调用 `codeg-server` 前后崩盘导致状态不明，重启后先查询本地执行实例，查不清时停在 `reconcile_required`，绝不盲目二次启动。

### 2. 离线不等于停机（严禁靠租约过期自动释放执行锁）
- [调度器](../../packages/runtime-scheduler/src/scheduler.ts)在启动事务提交前派发失败时，取消尚未发放 `fence` 的排队或邀约记录并释放锁。提交后若 `RUN_START` 送达不明，保留锁。
- [离线扫描](../../apps/api/src/enoia/pg-store.ts)默认在 45 秒无有效心跳时将节点标为 `offline`，未释放的 `running` 或 `offered` Run 转 `interrupted`。`released_at` 仍为 `NULL`。
- 节点采用指数退避 + 随机抖动重连（上限 5 秒），重连先发 `RESUME` 对账再接新单：
  - 同节点、同 `fence` 的未释放 Run 有存活证明时恢复 `running` 并续租，无法确认时进入 `reconcile_required`；
  - 小于当前 `fence` 的事件被忽略，未签发的 `fence` 返回 `INVALID_STATE`；
  - **只有收到节点确认进程树已退出的证据，或经人类在界面核实确认隔离后，才置 `released_at` 允许重试或改派。**

### 3. 本地执行隔离与进程树清理
- `runtime-daemon` 将控制面下发的逻辑 `repoId` 映射为本机配置白名单路径，并校验规范化绝对路径（`realpath`）防符号链接/路径穿越；
- 写角色从固定 `baseCommit` 创建独立 `git worktree` 与分支（`enoia/<task-key>-<run-short-id>`）。[只读候选](run-execution-api.md#节点读取候选-bundle)使用分离式检出；
- Agent 进程不继承宿主无关通用凭据；达到硬超时（默认 20 分钟）或收到 `RUN_CANCEL` 时，强制清理整个进程组/子进程树，保留已有现场分支便于人工排查。终态按[工作流守卫](workflow-and-orchestration.md)处理；
- 推送分支与创建 PR 通过受控 Git 适配器执行（按分支与目标分支查重、禁止 `force push`、禁止自动合入主分支）。
