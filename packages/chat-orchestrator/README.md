# `@enoia/chat-orchestrator`

Phase 1 Step 3 Batch 1A 的对话核心，不访问数据库、不读取环境变量、不执行写操作，也不内置网络传输。

## Batch 1B 接线契约

| 导出 | 接线职责 |
| --- | --- |
| `parseChatMasterKey`、`encryptApiKey`、`decryptApiKey` | 调用方从环境读取主密钥，按 `workspaceId`、`ownerUserId`（团队为 `null`）、配置行 `recordId` 加解密。数据库保存密文字段，配置 API 仅返回 `keyMask`，不返回主密钥或模型 API Key。 |
| `ModelConfigStore`、`resolveChatModel`、`executeWithResolvedModel` | 两个查询只返回匹配场景的启用配置，查空用 `null`，查错抛异常。`getApiKey` 只解密选中的配置；个人模型请求失败不重试或回退团队模型。 |
| `OpenAICompatibleAdapter`、`AnthropicAdapter`、`HttpFetch` | 流式和连通性请求均注入同一个 SSRF 校验并固定目标地址的传输；传输须执行允许列表、DNS/IP 复核、不跟随重定向，并遵守 `AbortSignal`。适配器不提供默认 `fetch`。 |
| `ChatContextProvider`、`assembleChatContext` | 提供已按调用人和会话范围过滤的三侧快照。仓库索引仅可返回允许读取、固定 commit 的规则和技能摘要。预算按 UTF-8 字节数除以 4 向上取整，只计带标签的上下文，不计系统提示、历史和本轮用户消息。 |
| `ReadOnlyToolExecutor`、`ProposalCreator` | 只读工具逐次重验 RBAC，只返回安全摘要；不要把原始提示、完整日志、凭据放进 `tool_results`。`createPending` 只写待确认行；`sessionId`、`messageId` 是当前会话和助理消息，`callId` 是本轮的模型工具调用标识。 |
| `computeTargetFingerprint`、`ChatProposalStatus` | 使用同一组字段生成并在确认事务中重算指纹：任务字段、所有入边和出边、项目绑定，或项目列和引用的已有依赖任务。指纹不同由 API 返回 `409 PROPOSAL_STALE`。核心不执行确认事务。 |

`runChatTurn(request, dependencies)` 返回异步事件流：`context_truncated`、`delta`、`tool_result`、`proposal`，最后是 `done` 或 `error`。编排器不保存事件、不分配消息 `seq`，也不处理会话幂等；服务端接线负责这些事务，以及校验任务确实属于会话指定的项目。会话删除会级联删消息，但保留提案和回执。

包内验证：`pnpm --filter @enoia/chat-orchestrator run typecheck`、`pnpm --filter @enoia/chat-orchestrator run build`、`pnpm --filter @enoia/chat-orchestrator run test`，无需 Postgres 或 Rust。
