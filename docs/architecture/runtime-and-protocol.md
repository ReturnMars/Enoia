---
verified: 2026-12-05
---

# 多机 AI Runtime 架构与出站 WSS 通信协议

> **文档性质**：Phase 1 Step 2（2026-12-05）已实现并经实库/WSS 故障注入回归与独立只读异构复审验证：涵盖 6 张 Drizzle 增量表、`@orbyt/protocol` v1 帧校验、`@orbyt/runtime-scheduler` 调度引擎、`/api/runtime/v1/ws` 网关、`/api/orbyt/*` REST/SSE 与 `@orbyt/runtime-daemon` 出站 WSS 反连/本地事件缓冲/`RESUME` 与 `RESUME_ACK` 对账/`realpath` 目录白名单；真实仓库下调用 Codeg ACP 编码 Agent 与受控推送创建 GitHub PR 属 Step 4（`R-06`），测试环境预览与浏览器自动验收属 Phase 3（`R-11`）。

---

## 一、核心设计原则：一步到位统一反连

按[决定 0004](../decisions/0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)，**服务端托管节点与成员个人电脑节点使用完全同一套接入协议，不做“单机直连过渡版”**：

1. **统一出站 WSS 长连接**：无论节点部署在云服务器还是个人笔记本（NAT 内网之后），均由本机 `packages/runtime-daemon` 主动连向控制面 `wss://<orbyt-host>/api/runtime/v1/ws`（同机部署亦不绕过），彻底免去个人电脑配置公网 IP 或内网穿透。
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
    Note over CP: "事务内重验 Ready/权限/锁工单/分配 fence/工单置 In Progress"
    CP->>DM: "RUN_START (runId, fence, 不可变执行快照)"
    Note over DM: "持久化 (runId, fence) 后建独立 Worktree 并调用 Codeg"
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
所有双向消息统一包装：
```json
{
  "v": 1,
  "type": "RUN_EVENT",
  "messageId": "uuid-v7",
  "traceId": "trace-xxx",
  "sessionEpoch": 4,
  "payload": {}
}
```
- 服务端入口在 `JSON.parse` 之前严格校验 UTF-8 单帧字节上限（`256 KiB`）、协议版本、消息类型与 PostgreSQL `int4` 整数上界（`<= 2_147_483_647`，且 `timeoutSec <= 86_400`），并禁用 `perMessageDeflate`；仅接受与节点当前 `sessionEpoch` 匹配的连接写入，发生协议错误或同序号载荷冲突时同步中止会话并 fail-closed 断开，阻断后续管线化帧写入。

### 核心消息类型
| 方向 | `type` | 语义与关键字段 |
| --- | --- | --- |
| 节点 → 控制面 | `HELLO` | 严格校验（拒绝伪造 `ownerUserId`/`visibility`/宿主机路径与 `__proto__`）：上报 `os`/`arch`、已探测 Agent（`codex`/`claude`/`opencode` 等）、`maxConcurrency`、本地允许仓库 ID 列表（节点的归属人 `owner_user_id` 与共享范围 `visibility` 以控制面登记为准） |
| 节点 → 控制面 | `RESUME` | 重连后首包对账：上报本机持久化记录中未终结的 `(runId, fence, localExecId, lastSeq, processAlive, state, processTreeExitedAt)` |
| 控制面 → 节点 | `RESUME_ACK` | `RESUME` 对账完成或人工调用 `POST .../release` 后下发 `resolvedRunIds`；节点**仅在确认本地进程组已退出后**才清除对应 Run 的本地 `#uncertain` 隔离标记并恢复接单 |
| 节点 → 控制面 | `HEARTBEAT` | 每 **15 秒** 发送，携带活动 `runIds` 与槽位占用；服务端据此刷新 `last_seen_at` 并为匹配 `fence` 的活动 Run 续租 |
| 控制面 → 节点 | `WELCOME` | 握手通过后分配严格递增的 `sessionEpoch` 与心跳/超时参数（默认 15s / 45s） |
| 控制面 → 节点 | `RUN_OFFER` | 仅询问节点能否接单（不含正式执行授权） |
| 节点 → 控制面 | `RUN_ACCEPT` / `RUN_REJECT` | 节点校验本机槽位、`realpath` 仓库白名单与隔离状态后应答；拒绝须给机器原因码（如 `SLOTS_FULL`、`REPO_NOT_MAPPED`、`RECONCILING`、`DRAINING`、`AGENT_UNAVAILABLE`、`DUPLICATE_RUN`） |
| 控制面 → 节点 | `RUN_START` | 数据库事务提交租约与 `fence` 后下发；携带不可变快照（`runId`、`fence`、`taskId`、`projectId`、`repoId`、`baseCommit`、`role`、`promptBundle`、`allowedPathsHint`、`timeoutSec <= 86400`；Phase 3 `R-10` 可选扩展成本预算上限） |
| 控制面 → 节点 | `RUN_CANCEL` | 人类中止、超时或吊销节点时下发，要求终止对应 `runId` 整个子进程树并回传停止证据 |
| 节点 → 控制面 | `RUN_EVENT` | 携带单调递增 `seq`、`fence`、`kind`（`phase`/`log`/`diff`/`test_result`/`usage`/`terminal`）与结构化载荷；大日志与大 Diff 分块限额并显式标记截断；同 `(runId, seq)` 规范化载荷哈希冲突直接拒收并断开会话 |
| 控制面 → 节点 | `EVENT_ACK` | 控制面在 `run_events` 事务提交后返回最高连续 `ackedSeq`；节点仅在收到 ACK 后才清理本地事件缓冲 |

---

## 四、防重、断连恢复与安全隔离规则

### 1. 先落库再启动（两阶段防双跑）
- 任务获批派发时先以 `queued` 落库；收到节点 `RUN_ACCEPT` 后，控制面在同一 PostgreSQL 事务中：
  1. 锁定工单行与目标节点行，重验任务处于 `Ready`、显式前置阻塞依赖（Kaneo 原生 `task_relation`，Phase 2 `R-07` 升级为可配置多阶段工作流规则）已全部到达 `Done`、操作人有权派发至该节点；
  2. 插入/更新 `ticket_runs`（受部分唯一索引 `(task_id) WHERE released_at IS NULL` 保护），分配 `fence` 与初始租约；
  3. 将任务状态推进为 `In Progress`，事务提交后再发送 `RUN_START`。
- `runtime-daemon` 收到 `RUN_START` 后先持久化 `(runId, fence)` 到本地状态文件再调用 `runtime-core`。重复收到同 `runId + fence` 时仅返回已有状态；若本地调用 `codeg-server` 前后崩盘导致状态不明，重启后先查询本地执行实例，查不清时停在 `reconcile_required`，绝不盲目二次启动。

### 2. 离线不等于停机（严禁靠租约过期自动释放执行锁）
- **45 秒**未收到有效心跳即标记节点 `offline`：
  - 尚在 `queued` 未获 `RUN_START` 的任务保留在队列等待改派或重连；
  - 已下发 `RUN_START` 但未收终态的 Run 标记为 `interrupted`，**但 `released_at` 保持 `NULL`（继续占有任务执行锁）**。
- 节点采用指数退避 + 随机抖动重连（上限 5 秒），重连先发 `RESUME` 对账再接新单：
  - 仅在同节点、同 `fence`、本地进程仍在且租约未作废时续接事件流；
  - 已失效 `fence` 迟到的结果仅归档为历史证据，不自动推进任务状态；
  - **只有收到节点确认进程树已退出的证据，或经人类在界面核实确认隔离后，才置 `released_at` 允许重试或改派。**

### 3. 本地执行隔离与进程树清理
- `runtime-daemon` 将控制面下发的逻辑 `repoId` 映射为本机配置白名单路径，并校验规范化绝对路径（`realpath`）防符号链接/路径穿越；
- 每个 Run 固定 `baseCommit` 创建独立 `git worktree` 与独立分支（`orbyt/<task-key>-<run-short-id>`），绝不在主工作树或默认分支直接修改；
- Agent 进程不继承宿主无关通用凭据；达到硬超时（默认 20 分钟）或收到 `RUN_CANCEL` 时，强制清理整个进程组/子进程树，保留现场分支便于人工排查，并回传终态使任务转入 `Blocked`；
- 推送分支与创建 PR 通过受控 Git 适配器执行（按分支与目标分支查重、禁止 `force push`、禁止自动合入主分支）。
