---
verified: 2026-12-11
---

# Run 执行与交付接口

浏览器接口的前缀为 `/api/enoia/v1/workspaces/:workspaceId`，使用 Better Auth 会话（Cookie 或 Bearer）。写入仅接受交互会话，不接受 API Key、MCP 或设备流会话（`403 HUMAN_SESSION_REQUIRED`）。Run/绑定读取均检查工作空间成员资格与项目可见性；创建 Run 还需 `task:update` 与目标节点使用权；修改/测试绑定需管理者或 `project:update`；重试交付需管理者，或仍有 `task:update` 的 Run 发起人。REST 路由纳入 API 的 `AppType`；SSE 的数据结构按下文解析，节点上传不属于浏览器 RPC。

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

- `Run`：`runId, workspaceId, projectId, taskId, nodeId, initiatedBy, role, status, fence, localExecId, leaseExpiresAt, releasedAt, releaseReason, releaseEvidence, lastAckedSeq, createdAt, updatedAt, snapshot, resultSummary, delivery`；Step 6 增加 `acpSessionId, resolvedAgent, candidateId`（`string | null`）和 `heterogeneousFallback`（`boolean`）。状态为 `queued/offered/running/interrupted/reconcile_required/succeeded/failed/cancelled/timed_out`；时间使用 ISO 字符串，尚无值的数据库字段为 `null`。`releaseEvidence` 为 `null` 或 `source`（`not_started`、`human`、`daemon_event`、`daemon_resume`）及相应人工原因或 `processTreeExitedAt`。
- `Snapshot`：`runId, taskId, projectId, role, repoId, baseCommit, timeoutSec, allowedPathsHint`，以及可选 `agent, fence, taskKey, baseBranch, templateSource, templateVersion, templateRevisionId, skillVersion, skillDigest, permissionMode, deliveryEnabled, candidateId, candidateCommit, sourceRunId, heterogeneousFallback`。`allowedPathsHint` 脱敏，不返回 `promptBundle` 或快照中的 `testCommand`；人工释放返回相同公开 Run 结构。新请求的 `baseCommit` 是完整 SHA；候选审阅固定用候选的基准和提交，写角色缺省先读本地绑定，再尝试凭据授权的远端分支。旧 `repoId/baseCommit/promptBundle/allowedPathsHint/timeoutSec` 调用仍兼容，显式按 `deny` 派发，不启用交付。
- `Event`：`runId, seq, fence, kind, data, payloadHash, createdAt, truncated?`。`phase/log` 为结构化状态与脱敏文本（兼容旧文本字段）；`diff` 含 `baseCommit, headCommit?, branchName?, files[{path,status,additions,deletions}], totalFiles, totalAdditions, totalDeletions, patchSummary, patchTruncated?, filesTruncated?`；`test_result` 含 `command, exitCode`（进程被终止时为 `null`）、`passed, durationMs?, outputSummary, outputTruncated?`；`usage` 至少含 `available`，无计量时为 `{available:false,reason:"runtime_core_unreported"}`；`terminal` 包含 `outcome, processTreeExitedAt?, acpSessionId?, finalOutput?` 及适用的产物摘要。
- `resultSummary`：`null` 或 `outcome, processTreeExitedAt?, branchName?, headCommit?, hasCommits?, bundleSha256?, bundleBytes?, diffSummary?, testSummary?, usage?, errorCode?, errorMessage?, acpSessionId?, delivery`，不含 `finalOutput`。任务执行结果和交付状态分开：Run 可以是 `succeeded` 而交付为 `failed`。
- `Delivery`：`null` 或 `deliveryId, runId, fence, workspaceId, projectId, taskId, provider, repoOwner, repoName, baseBranch, headBranch, baseCommit, headCommit, status, pushedAt, prNumber, prUrl, externalLinkId, errorCode, errorMessage, createdAt, updatedAt`。`status` 为 `pending/pushed/pr_created/failed`，`pushedAt` 为已确认推送的 UTC 时间，PR 失败后仍保留；尚未赋值的推送时间、PR 和错误字段为 `null`。

## 项目绑定

| 方法与路径（相对前缀） | 请求 | 成功响应 |
| --- | --- | --- |
| `GET /projects/:projectId/binding` | 无 | `200 {binding}`，未绑定时为 `null` |
| `PUT /projects/:projectId/binding` | 必填 `repoId, readyColumnId, inProgressColumnId, inReviewColumnId, doneColumnId, blockedColumnId`；可选 `repoUrl`（GitHub 仓库 URL 或 `null`）、`baseBranch`（默认 `main`）、`gitAuthMode`（`pat`、预留 `github_app` 或 `null`）、`gitAuthToken`、`clearGitCredential`、`gitPrDraft` | `200 {binding}`；保存前验证项目内五列不同，不可同时传新令牌和清除标记 |
| `POST /projects/:projectId/binding/test-git` | 对当前绑定传 `{}`；可选 `repoUrl, baseBranch, gitAuthMode, gitAuthToken` | `200 {ok:true,repoUrl,baseBranch}`；验证 push 权限及基准分支，不改绑定、不推送 |

`Binding`：`projectId, workspaceId, repoId, repoUrl, baseBranch, readyColumnId, inProgressColumnId, inReviewColumnId, doneColumnId, blockedColumnId, gitProvider, gitAuthMode, gitCredentialMask, hasGitCredential, gitPrDraft, createdAt, updatedAt`。凭据封套、主密钥、明文不出现在响应中。当前生产接线支持 GitHub PAT，GitHub App 仅预留。已有凭据时，修改仓库 URL 或认证模式必须提供新凭据或设置 `clearGitCredential: true`；有未释放 Run 时不能改 `repoId/repoUrl/baseBranch/inProgressColumnId/inReviewColumnId/blockedColumnId`。

## 节点产物上传与错误处理

`POST /api/runtime/v1/runs/:runId/bundle`：HTTPS（允许回环 HTTP），节点 `Authorization: Bearer …`，`Content-Type: application/octet-stream`、`Content-Length`、`X-Enoia-Session-Epoch`、`X-Enoia-Run-Fence`、`X-Enoia-Head-Branch`、`X-Enoia-Head-Commit`、`X-Enoia-Bundle-Sha256` 必填；请求体为 ≤16 MiB 的原始 Git bundle。校验节点、当前会话、`running` Run、fence、规范分支、流长度和 SHA-256；返回 `201 {ok:true,bundleSha256,bundleBytes}`。只允许同一内容幂等重传。默认使用控制面进程私有目录，可通过 `ENOIA_BUNDLE_DIRECTORY` 配置；多实例应提供一致、持久且按该进程用户隔离的暂存目录。

- `400`：请求参数非法，或 `REVIEWER_TEST_COMMAND_FORBIDDEN`、`INVALID_CURSOR`、`INVALID_BUNDLE_HEADERS`、`INVALID_HEAD_BRANCH`、`BUNDLE_LENGTH_MISMATCH`、`BUNDLE_DIGEST_MISMATCH`、`BINDING_COLUMNS_DUPLICATE`、`BINDING_COLUMNS_INVALID`、`GIT_REPOSITORY_REQUIRED`、`GIT_CREDENTIAL_REQUIRED`、`GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE`、`GIT_CREDENTIAL_REQUIRED_ON_AUTH_MODE_CHANGE`、Git URL/分支/认证模式不受支持。
- `401` 未认证/节点身份无效；`403` 权限不足、节点不匹配、`WORKSPACE_ARCHIVED`、`PROJECT_ARCHIVED`、`HTTPS_REQUIRED` 或 `GIT_ACCESS_DENIED`；`404 NOT_FOUND` 资源不存在或不在请求工作空间。
- `409`：`ACTIVE_RUNS_EXIST`、`CONFLICT_TASK_LOCKED`、`CONFLICT_BLOCKED_DEPENDENCY`、`DEPENDENCY_BLOCKED`、`CONFLICT_STALE_EPOCH`、`CONFLICT_PAYLOAD_MISMATCH`、`INVALID_STATE`、`NODE_OFFLINE`、`NODE_DRAINING`、`NODE_REVOKED`、`OFFER_REJECTED`、`DELIVERY_BINDING_CHANGED`。`413 BUNDLE_TOO_LARGE`；`502` Git 提供方/出站或凭据解密失败；`503 GIT_KEY_UNAVAILABLE`；`504 OFFER_TIMEOUT`。
- Run/绑定的业务错误通常返回 `{code,message}`，依赖冲突额外有 `blockingTaskIds`。已绑定项目的派发依赖冲突返回 `409 DEPENDENCY_BLOCKED`，未绑定项目的旧派发接口保留 `409 CONFLICT_BLOCKED_DEPENDENCY`。看板、对话和自动路由在排队及启动时共用依赖守卫，不因 `Ready` 是等待池而放行。认证中间件和通用请求校验沿用 API 的错误体。Run 与 Runtime SSE 均设置 `Cache-Control: no-cache, no-transform` 和 `X-Accel-Buffering: no`。Run SSE 建连前返回 HTTP 错误，建连后在下一次推送或周期复检（空闲时每 15 秒）发现归档或权限撤回即关闭流，服务停止也关闭流。

## 执行、交付与移列守卫

Runtime 的写角色使用独立工作树和 `enoia/<taskKey>-<runShortId>` 分支（短 ID 包含 run 哈希与 fence），确认 Agent/Codeg 整组退出后才采集。受控派单为 `reviewer`、`qa` 分配 `reads` 和独立的只读分离工作树，不补建候选提交或启用交付；`architect`、`developer` 使用 `allow`。`reviewer` 传入 `testCommand` 返回 `400 REVIEWER_TEST_COMMAND_FORBIDDEN`；有固定候选的只读运行不接收或执行该命令。可执行的测试命令在隔离环境中最多运行 120 秒且不超过 Run 配置的时长；退出码记录在事件里，不改写 Agent 的执行结论。配置可指定 `agentPath`、`controlPlaneHttpUrl`、`passEnvironment`；后者只透传语言、时区、终端和 CI 等安全辅助环境。Codeg 自己生成的 `CODEG_CLI`、`CODEG_CLI_CALLER` 是本地 CLI 路径与归因标识，不是宿主继承的凭据。工作树和净化环境不是隔离恶意代码的操作系统沙箱；节点与任务测试命令必须来自受信任的操作者。

允许交付且有有效新提交时，必须先上传再发终态。控制面只向绑定仓库推同一目标分支，不强推、不推基准或保护分支、不合并；同 SHA 幂等，异 SHA 拒绝。单进程内同一交付合并并发调用，短事务核对权限与绑定，Git/GitHub 请求均在事务外执行。推送成功立即持久化 `pushedAt`；此后即使 GitHub 创建 PR 失败且暂存 bundle 已丢失，重试也直接查找或创建 PR，不查 bundle、不再推送。推送前失败则仍须保留有效暂存；交付未完成时，仓库标识、URL 或基准分支漂移会拒绝重试。已创建 PR 的交付通过权限校验后原样返回，不受后续绑定变化影响。

PR 成功后在短事务内关联原生外链、写 Run 摘要并移动仍处在执行中列的任务，提交后清理上传暂存并通知订阅者。交付失败按同一列守卫尝试移至阻塞列；移列在事务内重查并锁定当前项目绑定与目标列。推送或 PR 失败后重试成功，干净成功的写角色仍会登记有新提交的候选，但已在阻塞列的任务不会自动移列或派发审阅；人工移到其他列的任务不受影响。只读运行期间留在审阅列。超时、取消、失败不触发工作流自动派发；对账及持锁规则独立。原生 push 和 PR Webhook 不对 Enoia 管理的 `enoia/` 分支自动移列，仍记录分支链接及同步 PR 外链元数据。工作流状态及结构化报告见 [Step 6 契约](workflow-and-orchestration.md#5-step-6-候选审阅验收与自动派发)。

### 节点读取候选 Bundle

- `GET /api/runtime/v1/runs/:runId/candidate-bundle` 只接受 HTTPS 或回环 HTTP。请求带节点 `Authorization: Bearer …`、`X-Enoia-Session-Epoch`、`X-Enoia-Run-Fence`（正整数）和 `X-Enoia-Bundle-Sha256`（64 位十六进制）。当前 WSS 会话、库中 epoch、目标节点、Run fence、未释放的 `offered/running`、`reviewer/qa` 角色、当前候选及快照摘要必须全部匹配。不合规请求返回 `400`（头格式）、`401`（无效鉴权）、`403`（运输、目标节点或角色）、`409`（状态、epoch、fence、摘要或候选不可用）。
- 成功返回 `200 application/octet-stream`、`Cache-Control: no-store` 与 `X-Enoia-Bundle-Sha256`。项目或工作空间归档时拒绝下载。活跃候选 Bundle 副本存于 `ENOIA_BUNDLE_DIRECTORY/candidates`，最大 16 MiB；候选替换时清理，验收、拒收或删除后由清理任务回收。副本在最终登记事务前保存；推送完成后重试 PR 若暂存 Bundle 已丢失，仍可登记 `pr_created`，候选的 `bundleSha256`、`bundleBytes` 均为 `null`，节点需要已持有该提交。任务仍在阻塞列时可登记候选，但不移列或自动派发。GitHub PAT 只在控制面 GitHub 交付中使用，不进入 Bundle 请求或 Runtime 快照。
- 节点协议 `RunSnapshot` 的可选字段为 `candidateId`、40 位十六进制 `candidateCommit`、64 位十六进制 `candidateBundleSha256`、`sourceRunId` 和 `heterogeneousFallback`。旧派发请求不接受这五个字段；创建 Run 时只允许绑定项目的只读角色使用服务端生成的候选引用。Runtime 校验本地基准和候选，必要时下载并校验大小、SHA-256、Bundle 声明和提交祖先关系，分离式检出后核对 `HEAD^{commit}`。候选与基准不能是同一 SHA；工作树目录和可执行文件权限为 `0500`，普通文件为 `0400`。不创建交付分支；候选不可用时 Codeg 不启动，发带退出证明的 `failed / COMMIT_NOT_AVAILABLE` 终态。
- `RUN_START` 中 `untrustedTaskData.candidate` 的紧凑 JSON 最多 24 KiB；`handoffTruncated`、`diffSummary.filesTruncated`、`diffSummary.patchTruncated`、`testSummary.outputTruncated` 标明摘要截断。只读快照不携带测试命令；完整差异在检出的工作树中通过 `git diff baseCommit..candidateCommit` 查看，其中两端替换为固定提交 SHA。
- 节点终态可携带真实 `acpSessionId` 与 `finalOutput`（最多 48 KiB、脱敏）。优先 Codeg 原生最终文本，无最终文本才合并 `message_delta`；超限不截出可误判为通过的报告。每次新建 Codeg 会话，不传旧 `sessionId` 或 `conversationId`。

## Batch 2 文件清单

以下按目录列出本批新增和修改；未重新列出工作区已有的 Batch 1 迁移、适配器和探针文件。

| 目录 | 新增 | 修改 |
| --- | --- | --- |
| `apps/api/src` | `enoia/delivery-service.ts`, `enoia/github-delivery-webhook.ts`, `enoia/project-binding.ts`, `enoia/run-dispatch.ts` | `index.ts`, `enoia/access.ts`, `enoia/chat-proposals.ts`, `enoia/chat-routes.ts`, `enoia/commands.ts`, `enoia/pg-store.ts`, `enoia/realtime-bus.ts`, `enoia/routes.ts`, `enoia/run-snapshot.ts`, `enoia/service.ts`, `plugins/github/webhooks/pull-request-opened.ts`, `plugins/github/webhooks/pull-request-closed.ts`, `plugins/github/webhooks/push.ts` |
| `packages/runtime-daemon/src` | `git-artifacts.ts` | `cli.ts`, `codeg-adapter.ts`, `codeg-guardian.ts`, `daemon-client.ts`, `event-buffer.ts`, `index.ts`, `worktree.ts` |
| 其他工作区包 | — | `packages/git-adapter/src/bundle.ts`, `packages/git-adapter/src/contracts.ts`, `packages/git-adapter/src/github.ts`, `packages/protocol/src/step4-events.ts`, `packages/runtime-scheduler/src/memory-store.ts`, `packages/runtime-scheduler/src/types.ts` |
| 验证与命令 | `scripts/fixtures/step4-execution-acp.mjs`, `scripts/verify-step4-execution.mjs` | `package.json`, `apps/api/scripts/verify-step2-db.mjs`, `scripts/local-db-target.mjs`, `scripts/verify-step2-runtime.mjs`, `scripts/verify-step3-chat.mjs` |
| 文档 | 本页 | `UPSTREAM.md`, `docs/README.md`, `docs/architecture/README.md`, `docs/architecture/runtime-and-protocol.md`, `docs/architecture/workflow-and-orchestration.md`, `docs/backlog.md`, `docs/development.md` |

## Phase B 无仓交付接口（R-14 后端）

以下路径以 `/api/enoia/v2/workspaces/:workspaceId` 为前缀。

| 接口或对象 | 前端契约 |
| --- | --- |
| `GET /projects` | `projects[]` 按名称和 ID 排序。每项含 `id`、`name`、`slug`、`defaultWorkflowKey`、`writerEpoch`。列表限当前用户可见的活跃 v2 项目。 |
| `GET /tasks/:taskId/delivery-report?projectId=…` | 交付读取要求 `project:read` 和 `task:read`。项目不匹配返回 `404 DELIVERY_NOT_FOUND`。`acceptance.canResume` 和 `resumeBlockedReason` 供恢复按钮使用。缺少任一版正文时 `diffFromPrevious` 为 `null`。他人个人尝试的 `backendProfileId` 为 `null`，后端快照仅保留类型、费用种类和数据边界。 |
| 启动交付预览 | `previewSummary` 提供标题、描述、完整 `acceptanceCriteria`、工作流键和固定版本、`estimatedMaxTokens`、节点岗位及后端信息、`inputRevisions`、`dependencies`。 |
| 切换后端预览 | `taskTitle`、`nodeKey`、`targetBackend`、`fixedStandards`、`fixedStandardRevisionIds`、`carriedRevisions`、`excludedSources` 与 `reason` 描述本次派发。强制规范变化后须重新提交。 |
| 大管家报告工具 | 工具结果带 `scope`。`data` 只含交付状态、验收条款、候选修订引用、审阅与决定摘要和依赖。撤权后消息列表与 SSE 回放返回 `redacted: true`、`reason: PROJECT_ACCESS_REVOKED` 和 `projectId`。 |
| `GET /inbox` | `pendingActions[]` 和 `recentActions[]` 在原动作字段同层返回 `canConfirm`、`canCancel` 和 `blockedReason`（字符串或 `null`）。两个按钮分别使用对应权限。 |
| 动作与回执 | 交付动作列表按 `project:read` 和 `task:read` 过滤，详情缺权返回 `403 FORBIDDEN`。他人个人后端预览仅返回 `kind`、`billingKind`、`dataBoundary`，`canonicalPayload.roleBackendOverrides` 中对应值为 `[REDACTED_PERSONAL_BACKEND]`，`targetBackendProfileId` 省略。确认及重放的 `receipt` 字段为 `id`、`command`、`pendingActionId`、`resultRef`、`actorChain`、`committedAt`。 |
| 交付报告 | `workflow.graphEdges` 与 `graphNodes` 来自同一固定工作流版本。他人个人费用归属为 `{kind:"personal"}`。ACP 隔离证明按两端归属投影，生产端涉及时省略 `producerSessionId`，审阅端涉及时省略 `acpSessionId` 和 `nodeId`。 |
| 聊天历史 | 项目工具结果的 `scope` 含 `workspaceId`、`projectId`、`requiresTaskRead` 和可选 `taskId`。跨项目汇总另带 `scopes[]`。任一结果撤权时，助手消息返回 `contentRedacted: true` 和空正文。回放保留脱敏结果，后续模型历史跳过整轮。 |

启动确认、换后端、恢复和打回事件记录 `turnAuthorizerUserId`。后继节点以本轮授权人创建尝试。他人个人后端会使实例进入 `blocked / PERSONAL_BACKEND_OWNER_RESUME_REQUIRED`。首次切换派发只携带确认的交接清单，成功后的返工可按数据边界纳入新候选和反馈。生产和审阅均需 `doc_read`，并分别要求 `doc_write_draft` 和 `review_structured`。

ACP 收到 `ATTEMPT_ACCEPT` 后复核授权、绑定、强制规范和每份修订，持锁写出 `ATTEMPT_START`。制品上传与事件结算等待启动记账提交。已送达的尝试保留 `executionRef`、`attempt.started` 和 `context_reads`。启动前撤回会释放预留并关闭实例。显式取消后的 `attempt.reconcile_release` 关闭实例，普通断线对账后进入 `blocked / HUMAN_RECONCILED`，可恢复或换后端。

无仓 PRD 按原始 UTF-8 正文校验端口、字节数和 SHA-256。命中凭据模式以 `ARTIFACT_SECRET_DETECTED` 拒绝交付。日志和事件继续脱敏。

Direct API 的 `local_only` 仅允许管理员配置的工作区后端。除 `endpointPolicy.localOnly: true` 外，目标须为 `ENOIA_MODEL_SSRF_ALLOWLIST` 允许的私网或回环字面 IP，且规范化的 `<origin>|<model>` 须命中服务端 `ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS`（逗号分隔）。清单默认为空，创建及派发均返回 `DATA_BOUNDARY_DENIED`。端点漂移要求重新绑定。ACP 当前拒绝 `local_only`。

> **注（2026-12-10 检查点）**：当前普通（非换后端）ACP 派发在 `ATTEMPT_ACCEPT` 后复核既有 manifest 修订集合，第 3 轮 GPT 独立只读复审余留的 6 项后端 P0 边界项（含无工具调用全局会话 `contextScopes`、交付 `ASK` 命令 `task:read`、自定义角色 `FOR SHARE` 锁、`OFFER` 阶段 `executionRef IS NOT NULL` 拦截、PRD 输出端口必填与服务端凭据检测）与待手测项均统一登记在 [backlog `R-14`](../backlog.md#待办已确认方向待进入实施)。
