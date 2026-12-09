---
status: accepted
date: 2026-12-09
---

# 0013 通过 Runtime v2 协议协商支持无仓工作区与交互会话

## 背景

按[决定 0004](0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)，Orbyt 已实现多机 Runtime 统一出站 WSS v1 协议（`/api/runtime/v1/ws`），并经 macOS / Linux 双平台进程组监督探针与隔离实库验证。但在 `bb3f62b` 源码核查中确认：
- `packages/protocol/src/index.ts` 的 v1 协议信封、`HELLO`、`HEARTBEAT` 与 `RUN_OFFER` 均采用 `z.strictObject` 严格解码，**直接往 v1 帧新增可选字段会被既有解析器拒收**；
- 既有 `runSnapshotSchema` 强制要求 `repoId` 与 `baseCommit`，无法承载无仓任务（[决定 0008](0008-升维为通用可验证交付平台并以待我决定为首页.md)）或细粒度模型/额度/磁盘上报与交互式大管家会话。

## 决定

1. **严格版本协商，冻结 v1 兼容**：
   - 保持既有 v1 WS 端点与帧 Schema **完全不变**，确保存量 `legacy` 项目与既有 7 组自动化回归不受破坏。
   - 新增明确的 **Runtime v2 WS 路径或握手子协议**，**先完成版本与能力协商再发送首帧**；未协商成功 v2 时，**严禁**将无仓任务或 Steward 会话降级伪装成 v1 代码任务。
2. **v2 节点能力与运维遥测上报**：
   - `HELLO` v2 上报具体模型目录、Agent/工具版本、可验证能力集、支持的工作区模式、真实数据目的地、订阅额度窗口与自动暂停阈值（`%`）、磁盘可用/最低保留字节。
   - `HEARTBEAT` v2 携带序号、采样时间与增量变化，断序时触发全量重同步；未知配额不得记为零消耗。
3. **判别联合工作区与无仓 `.task` 隔离**：
   - `domain_task` 工作区类型定义为判别联合：`non_repo_task | repo_worktree | candidate_readonly`。
   - `non_repo_task` 在受控私有临时 `.task` 目录执行：输入按上下文清单只读提供，输出按端口类型、大小与 SHA-256 校验后向服务端上传确认，**不上送整个目录树，也不伪造 Git bundle**；终态对账并确认上传后清理，失败保留有期限的隔离现场。
4. **交互式 `steward_session`（Phase C）**：
   - 支持在 Runner 上运行可恢复的大管家会话（按用户、工作区/项目作用域与 `backend_profile` 隔离），由 `steward_session_leases` 维护单会话唯一活跃租约，**不占用任务执行锁**，亦不可借交互会话直写任务交付物。
5. **全量保留既有安全与防脑裂内核**：
   - v2 完整沿用 `sessionEpoch`、逐尝试 `fence`、`lease_expires_at`、事件序号/ACK、`reconcile_required` 断线对账（租约过期不等于进程退出）、`ManagedCodegAdapter` 进程组清理与环境凭据剥离；Git 凭据继续仅保留在控制面服务端 `@orbyt/git-adapter`。

## 影响

- 扩展[决定 0004](0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md)与[决定 0007](0007-确定GitHub主仓地址与首期Git及对话模型适配范围.md)，并保留 Codeg 无头内核 `acp/` 协议层零侵入原则。
- 明确 `orbyt-runtime`（`R-12` 节点运维 CLI、预编译二进制与非 root 托管 Docker 池）在 Phase C 与 Runner-hosted Steward 协同交付。
- 实施时同步更新 [runtime-and-protocol.md](../architecture/runtime-and-protocol.md) 与 [run-execution-api.md](../architecture/run-execution-api.md)。

## 依据

- `packages/protocol/src/index.ts`（`bb3f62b`）严格 Schema 核查结果。
- [2026-12-09 NocoBase Studio CE 实测与 AI-Native 转向讨论纪要](../records/2026-12-09-NocoBase-Studio-CE实测与AI-Native转向讨论纪要.md)
- [决定 0004](0004-源码纳入统一pnpm-Monorepo并一步到位支持多机Runtime反连.md) · [决定 0008](0008-升维为通用可验证交付平台并以待我决定为首页.md) · [决定 0009](0009-实行岗位契约双执行后端与数据付费边界三层解耦.md)
