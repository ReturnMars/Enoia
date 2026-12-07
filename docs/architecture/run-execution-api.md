---
verified: 2026-12-07
---

# Run 执行与交付接口

浏览器接口的前缀为 `/api/orbyt/workspaces/:workspaceId`，使用 Better Auth 会话（Cookie 或 Bearer）。写入仅接受交互会话，不接受 API Key、MCP 或设备流会话（`403 HUMAN_SESSION_REQUIRED`）。Run/绑定读取均检查工作空间成员资格与项目可见性；创建 Run 还需 `task:update` 与目标节点使用权；修改/测试绑定需管理者或 `project:update`；重试交付需管理者，或仍有 `task:update` 的 Run 发起人。REST 路由纳入 API 的 `AppType`；SSE 的数据结构按下文解析，节点上传不属于浏览器 RPC。

不存在的工作空间返回 `404 NOT_FOUND`。已归档工作空间拒绝成员访问前缀下的所有接口；已归档项目拒绝派发 Run、修改或测试绑定、重试交付和订阅 Run SSE。归档拦截在解密凭据及发起 GitHub 请求之前执行。

## 派发与读取

| 方法与路径（相对前缀） | 请求 | 成功响应 |
| --- | --- | --- |
| `POST /runs/dispatch` | `taskId`, `nodeId`, `role`（`architect`、`developer`、`reviewer`、`qa`）；可选 `agent`, `baseCommit`, `allowedPathsHint`, `testCommand`, `timeoutSec`（1–86400，默认 1200） | `201 {run,snapshot}`；复用读取与人工释放接口的 `Run` 结构，`run.delivery` 为 `null`；`snapshot` 同 `run.snapshot` |
| `GET /tasks/:taskId/runs` | 可选 `limit`（1–100，默认 25）、`cursor`（原样传回 `nextCursor`） | `200 {runs,hasMore,nextCursor}`，按 `createdAt DESC, runId DESC` 排序；最后一页 `nextCursor: null` |
| `GET /runs/:runId` | 可选 `afterSeq`（默认 0） | `200 {run,delivery,events}`，连续历史事件按 `seq` 升序 |
| `GET /runs/:runId/events` | 可选 `afterSeq`（默认 0）、`limit`（1–250，默认 100） | `200 {events,lastAckedSeq,hasMore,runStatus}`；只读 `afterSeq < seq <= lastAckedSeq` |
| `GET /runs/:runId/stream` | 可选 `afterSeq` 与 `Last-Event-ID`；两者都提供时取较大值 | `200 text/event-stream`；先按顺序回放 `run_event`（`id: <seq>`，`data: Event`），随后发 `run_state`（无 ID，`data: {run,delivery}`）；后续按数据库已确认事件补发，空闲约 15 秒发 `: keepalive`。重连使用最后收到的事件 ID，`run_state` 不更新游标 |
| `POST /runs/:runId/retry-delivery` | 无 JSON 请求体 | `200 {delivery}`；`pending`、`pushed`、`failed` 可重试，已 `pr_created` 幂等原样返回；结果仍可能是 `failed`，以响应状态字段为准 |
| `POST /runs/:runId/cancel` | `{reason?}`，通常传 `{}`，`reason` 可为 `user`、`timeout`、`revoked`、`reconcile` | `200 {ok:true}`；终态异步由事件送达 |
| `POST /runs/:runId/release` | `{reason,confirmedIsolated:true}` | `200 {run}`；仅按既有人工安全释放契约使用，提交后清理该 `(runId, fence)` 残留的暂存 bundle |

- `Run`：`runId, workspaceId, projectId, taskId, nodeId, initiatedBy, role, status, fence, localExecId, leaseExpiresAt, releasedAt, releaseReason, releaseEvidence, lastAckedSeq, createdAt, updatedAt, snapshot, resultSummary, delivery`。状态为 `queued/offered/running/interrupted/reconcile_required/succeeded/failed/cancelled/timed_out`；时间使用 ISO 字符串，尚无值的数据库字段为 `null`。`releaseEvidence` 为 `null` 或 `source`（`not_started`、`human`、`daemon_event`、`daemon_resume`）及相应人工原因或 `processTreeExitedAt`。
- `Snapshot`：`runId, taskId, projectId, role, repoId, baseCommit, timeoutSec, allowedPathsHint`，以及可选 `agent, fence, taskKey, baseBranch, templateSource, templateVersion, templateRevisionId, skillVersion, skillDigest, permissionMode, deliveryEnabled`。`allowedPathsHint` 脱敏，不返回 `promptBundle` 或快照中的 `testCommand`；人工释放返回相同公开 Run 结构。新请求的 `baseCommit` 是完整 SHA；缺省先读本地绑定，再尝试凭据授权的远端分支。旧 `repoId/baseCommit/promptBundle/allowedPathsHint/timeoutSec` 调用仍兼容，显式按 `deny` 派发，不启用交付。
- `Event`：`runId, seq, fence, kind, data, payloadHash, createdAt, truncated?`。`phase/log` 为结构化状态与脱敏文本（兼容旧文本字段）；`diff` 含 `baseCommit, headCommit?, branchName?, files[{path,status,additions,deletions}], totalFiles, totalAdditions, totalDeletions, patchSummary, patchTruncated?, filesTruncated?`；`test_result` 含 `command, exitCode`（进程被终止时为 `null`）、`passed, durationMs?, outputSummary, outputTruncated?`；`usage` 至少含 `available`，无计量时为 `{available:false,reason:"runtime_core_unreported"}`；`terminal` 包含 `outcome, processTreeExitedAt?` 及适用的产物摘要。
- `resultSummary`：`null` 或 `outcome, processTreeExitedAt?, branchName?, headCommit?, hasCommits?, bundleSha256?, bundleBytes?, diffSummary?, testSummary?, usage?, errorCode?, errorMessage?, delivery`。任务执行结果和交付状态分开：Run 可以是 `succeeded` 而交付为 `failed`。
- `Delivery`：`null` 或 `deliveryId, runId, fence, workspaceId, projectId, taskId, provider, repoOwner, repoName, baseBranch, headBranch, baseCommit, headCommit, status, pushedAt, prNumber, prUrl, externalLinkId, errorCode, errorMessage, createdAt, updatedAt`。`status` 为 `pending/pushed/pr_created/failed`，`pushedAt` 为已确认推送的 UTC 时间，PR 失败后仍保留；尚未赋值的推送时间、PR 和错误字段为 `null`。

## 项目绑定

| 方法与路径（相对前缀） | 请求 | 成功响应 |
| --- | --- | --- |
| `GET /projects/:projectId/binding` | 无 | `200 {binding}`，未绑定时为 `null` |
| `PUT /projects/:projectId/binding` | 必填 `repoId, readyColumnId, inProgressColumnId, inReviewColumnId, doneColumnId, blockedColumnId`；可选 `repoUrl`（GitHub 仓库 URL 或 `null`）、`baseBranch`（默认 `main`）、`gitAuthMode`（`pat`、预留 `github_app` 或 `null`）、`gitAuthToken`、`clearGitCredential`、`gitPrDraft` | `200 {binding}`；保存前验证项目内五列不同，不可同时传新令牌和清除标记 |
| `POST /projects/:projectId/binding/test-git` | 对当前绑定传 `{}`；可选 `repoUrl, baseBranch, gitAuthMode, gitAuthToken` | `200 {ok:true,repoUrl,baseBranch}`；验证 push 权限及基准分支，不改绑定、不推送 |

`Binding`：`projectId, workspaceId, repoId, repoUrl, baseBranch, readyColumnId, inProgressColumnId, inReviewColumnId, doneColumnId, blockedColumnId, gitProvider, gitAuthMode, gitCredentialMask, hasGitCredential, gitPrDraft, createdAt, updatedAt`。凭据封套、主密钥、明文不出现在响应中。当前生产接线支持 GitHub PAT，GitHub App 仅预留。已有凭据时，修改仓库 URL 或认证模式必须提供新凭据或设置 `clearGitCredential: true`；有未释放 Run 时不能改 `repoId/repoUrl/baseBranch/inProgressColumnId/inReviewColumnId/blockedColumnId`。

## 节点产物上传与错误处理

`POST /api/runtime/v1/runs/:runId/bundle`：HTTPS（允许回环 HTTP），节点 `Authorization: Bearer …`，`Content-Type: application/octet-stream`、`Content-Length`、`X-Orbyt-Session-Epoch`、`X-Orbyt-Run-Fence`、`X-Orbyt-Head-Branch`、`X-Orbyt-Head-Commit`、`X-Orbyt-Bundle-Sha256` 必填；请求体为 ≤16 MiB 的原始 Git bundle。校验节点、当前会话、`running` Run、fence、规范分支、流长度和 SHA-256；返回 `201 {ok:true,bundleSha256,bundleBytes}`。只允许同一内容幂等重传。默认使用控制面进程私有目录，可通过 `ORBYT_BUNDLE_DIRECTORY` 配置；多实例应提供一致、持久且按该进程用户隔离的暂存目录。

- `400`：请求参数非法，或 `REVIEWER_TEST_COMMAND_FORBIDDEN`、`INVALID_CURSOR`、`INVALID_BUNDLE_HEADERS`、`INVALID_HEAD_BRANCH`、`BUNDLE_LENGTH_MISMATCH`、`BUNDLE_DIGEST_MISMATCH`、`BINDING_COLUMNS_DUPLICATE`、`BINDING_COLUMNS_INVALID`、`GIT_REPOSITORY_REQUIRED`、`GIT_CREDENTIAL_REQUIRED`、`GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE`、`GIT_CREDENTIAL_REQUIRED_ON_AUTH_MODE_CHANGE`、Git URL/分支/认证模式不受支持。
- `401` 未认证/节点身份无效；`403` 权限不足、节点不匹配、`WORKSPACE_ARCHIVED`、`PROJECT_ARCHIVED`、`HTTPS_REQUIRED` 或 `GIT_ACCESS_DENIED`；`404 NOT_FOUND` 资源不存在或不在请求工作空间。
- `409`：`ACTIVE_RUNS_EXIST`、`CONFLICT_TASK_LOCKED`、`CONFLICT_BLOCKED_DEPENDENCY`、`CONFLICT_STALE_EPOCH`、`CONFLICT_PAYLOAD_MISMATCH`、`INVALID_STATE`、`NODE_OFFLINE`、`NODE_DRAINING`、`NODE_REVOKED`、`OFFER_REJECTED`、`DELIVERY_BINDING_CHANGED`。`413 BUNDLE_TOO_LARGE`；`502` Git 提供方/出站或凭据解密失败；`503 GIT_KEY_UNAVAILABLE`；`504 OFFER_TIMEOUT`。
- Run/绑定的业务错误通常返回 `{code,message}`，依赖冲突额外有 `blockingTaskIds`；认证中间件和通用请求校验沿用 API 的错误体。Run 与 Runtime SSE 均设置 `Cache-Control: no-cache, no-transform` 和 `X-Accel-Buffering: no`。Run SSE 建连前返回 HTTP 错误，建连后在下一次推送或周期复检（空闲时每 15 秒）发现归档或权限撤回即关闭流，服务停止也关闭流。

## 执行、交付与移列守卫

Runtime 使用独立工作树、`orbyt/<taskKey>-<runShortId>` 分支（短 ID 包含 run 哈希与 fence），确认 Agent/Codeg 整组退出后才采集。受控派单为 `reviewer`、`qa` 分配 `reads`，不补建候选提交或启用交付；`architect`、`developer` 使用 `allow`。`reviewer` 传入 `testCommand` 返回 `400 REVIEWER_TEST_COMMAND_FORBIDDEN`，Runtime 即使收到也不执行。其他角色的测试命令在隔离环境中最多运行 120 秒且不超过 Run 配置的时长；退出码记录在事件里，不改写 Agent 的执行结论。配置可指定 `agentPath`、`controlPlaneHttpUrl`、`passEnvironment`；后者只透传语言、时区、终端和 CI 等安全辅助环境。Codeg 自己生成的 `CODEG_CLI`、`CODEG_CLI_CALLER` 是本地 CLI 路径与归因标识，不是宿主继承的凭据。工作树和净化环境不是隔离恶意代码的操作系统沙箱；节点与任务测试命令必须来自受信任的操作者。

允许交付且有有效新提交时，必须先上传再发终态。控制面只向绑定仓库推同一目标分支，不强推、不推基准或保护分支、不合并；同 SHA 幂等，异 SHA 拒绝。单进程内同一交付合并并发调用，短事务核对权限与绑定，Git/GitHub 请求均在事务外执行。推送成功立即持久化 `pushedAt`；此后即使 GitHub 创建 PR 失败且暂存 bundle 已丢失，重试也直接查找或创建 PR，不查 bundle、不再推送。推送前失败则仍须保留有效暂存；交付未完成时，仓库标识、URL 或基准分支漂移会拒绝重试。已创建 PR 的交付通过权限校验后原样返回，不受后续绑定变化影响。

PR 成功后在短事务内关联原生外链、写 Run 摘要并移动仍处在执行中列的任务，提交后清理暂存并通知订阅者。交付失败按同一列守卫尝试移至阻塞列；移列在事务内重查并锁定当前项目绑定与目标列。重试成功不覆盖已阻塞或人工移列的任务。可应用的终态没有生成交付时清理孤儿 bundle；审阅、无交付及无新提交的成功任务按守卫进审阅；超时、取消、失败保留 Runtime 工作树、禁止推送，按守卫进阻塞。原生 push 和 PR Webhook 不对 Orbyt 管理的 `orbyt/` 分支自动移列，仍记录分支链接及同步 PR 外链元数据。

## Batch 2 文件清单

以下按目录列出本批新增和修改；未重新列出工作区已有的 Batch 1 迁移、适配器和探针文件。

| 目录 | 新增 | 修改 |
| --- | --- | --- |
| `apps/api/src` | `orbyt/delivery-service.ts`, `orbyt/github-delivery-webhook.ts`, `orbyt/project-binding.ts`, `orbyt/run-dispatch.ts` | `index.ts`, `orbyt/access.ts`, `orbyt/chat-proposals.ts`, `orbyt/chat-routes.ts`, `orbyt/commands.ts`, `orbyt/pg-store.ts`, `orbyt/realtime-bus.ts`, `orbyt/routes.ts`, `orbyt/run-snapshot.ts`, `orbyt/service.ts`, `plugins/github/webhooks/pull-request-opened.ts`, `plugins/github/webhooks/pull-request-closed.ts`, `plugins/github/webhooks/push.ts` |
| `packages/runtime-daemon/src` | `git-artifacts.ts` | `cli.ts`, `codeg-adapter.ts`, `codeg-guardian.ts`, `daemon-client.ts`, `event-buffer.ts`, `index.ts`, `worktree.ts` |
| 其他工作区包 | — | `packages/git-adapter/src/bundle.ts`, `packages/git-adapter/src/contracts.ts`, `packages/git-adapter/src/github.ts`, `packages/protocol/src/step4-events.ts`, `packages/runtime-scheduler/src/memory-store.ts`, `packages/runtime-scheduler/src/types.ts` |
| 验证与命令 | `scripts/fixtures/step4-execution-acp.mjs`, `scripts/verify-step4-execution.mjs` | `package.json`, `apps/api/scripts/verify-step2-db.mjs`, `scripts/local-db-target.mjs`, `scripts/verify-step2-runtime.mjs`, `scripts/verify-step3-chat.mjs` |
| 文档 | 本页 | `UPSTREAM.md`, `docs/README.md`, `docs/architecture/README.md`, `docs/architecture/runtime-and-protocol.md`, `docs/architecture/workflow-and-orchestration.md`, `docs/backlog.md`, `docs/development.md` |
