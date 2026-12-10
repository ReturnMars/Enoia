import {
  assembleChatContext,
  frameUntrustedWorkspaceData,
  summarizeProject,
  summarizeRunDiff,
  summarizeRuntimeSlot,
  summarizeTask,
} from "./context-assembler.ts";
import type {
  ChatContextProvider,
  ChatContextRequest,
  ContextTruncation,
  ProjectSummary,
  RunDiffSummary,
  RuntimeNodeSnapshot,
  RuntimeSlotSummary,
  TaskSummary,
} from "./context-assembler.ts";
import {
  ChatError,
  ModelProviderError,
  chatErrorPayload,
  checkChatAbort,
  countAssistantOutputBytes,
} from "./errors.ts";
import type { ChatErrorCode, ModelErrorMetadata } from "./errors.ts";
import {
  executeWithResolvedModel,
  modelExecutionError,
  resolveChatModel,
  streamWithResolvedModel,
} from "./model-resolver.ts";
import type {
  ModelConfigStore,
  ModelProvider,
  ModelSource,
  ResolvedModel,
} from "./model-resolver.ts";
import type { PendingChatProposal } from "./proposals.ts";
import type {
  ChatHistoryMessage,
  ModelAdapter,
  ProviderMessage,
  ProviderToolCall,
} from "./providers/index.ts";
import { chatTools, isProposalAction, parseChatToolCall } from "./tools.ts";
import type { ProposalAction, ReadOnlyToolCall, ToolArgs } from "./tools.ts";
import type { ProjectWorkflowContext } from "./context-assembler.ts";

export interface ToolExecutionContext extends ChatContextRequest {
  readonly sessionId: string;
  readonly messageId: string;
  readonly signal?: AbortSignal;
}

export interface ReadOnlyToolExecutor {
  get_project_workflow(args: ToolArgs<"get_project_workflow">, context: ToolExecutionContext): Promise<ProjectWorkflowContext>;
  list_projects(
    args: ToolArgs<"list_projects">,
    context: ToolExecutionContext,
  ): Promise<readonly ProjectSummary[]>;
  query_tasks(
    args: ToolArgs<"query_tasks">,
    context: ToolExecutionContext,
  ): Promise<readonly TaskSummary[]>;
  get_runtime_status(
    args: ToolArgs<"get_runtime_status">,
    context: ToolExecutionContext,
  ): Promise<readonly RuntimeNodeSnapshot[]>;
  get_run_diff_summary(
    args: ToolArgs<"get_run_diff_summary">,
    context: ToolExecutionContext,
  ): Promise<RunDiffSummary>;
}

export type ReadOnlyToolResult =
  | { readonly name: "get_project_workflow"; readonly data: ProjectWorkflowContext }
  | {
      readonly name: "list_projects";
      readonly data: { readonly projects: readonly ProjectSummary[] };
    }
  | {
      readonly name: "query_tasks";
      readonly data: { readonly tasks: readonly TaskSummary[] };
    }
  | {
      readonly name: "get_runtime_status";
      readonly data: {
        readonly nodes: readonly RuntimeSlotSummary[];
        readonly nodeCount: number;
        readonly onlineNodeCount: number;
        readonly freeSlots: number;
      };
    }
  | { readonly name: "get_run_diff_summary"; readonly data: RunDiffSummary };

export interface ProposalCreator {
  createPending(
    action: ProposalAction,
    context: ToolExecutionContext & { readonly callId: string },
  ): Promise<PendingChatProposal & { readonly resolvedAction?: ProposalAction }>;
}

export interface ChatTurnRequest extends ToolExecutionContext {
  readonly scene: string;
  readonly userMessage: string;
  readonly history?: readonly ChatHistoryMessage[];
  readonly maxContextTokens?: number;
  readonly maxToolIterations?: number;
  readonly modelTimeoutMs?: number;
  readonly modelIdleTimeoutMs?: number;
  readonly maxOutputTokens?: number;
}

export interface ChatTurnDependencies {
  readonly toolConfig?: ChatToolRuntime;
  readonly modelStore: ModelConfigStore;
  readonly getApiKey: (model: ResolvedModel) => Promise<string> | string;
  readonly contextProvider: ChatContextProvider;
  readonly adapters: {
    readonly [Provider in ModelProvider]?: ModelAdapter & {
      readonly provider: Provider;
    };
  };
  readonly readOnlyTools: ReadOnlyToolExecutor;
  readonly proposalCreator: ProposalCreator;
}

export interface ChatToolRuntime {
  tools: readonly import("./tools.ts").ToolDefinition[];
  contextSummary?: object;
  includeLegacyTools?: boolean;
  systemInstruction?: string;
  parseToolCall(name: string, argsJson: string): { name: string; args: unknown };
  executeToolCall(call: { name: string; args: unknown }, context: ToolExecutionContext & {callId: string}): Promise<{name: string; data: unknown}>;
}
export type ChatTurnEvent =
  | {
      readonly type: "context_truncated";
      readonly truncation: ContextTruncation;
    }
  | { readonly type: "delta"; readonly text: string }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly result: ReadOnlyToolResult | {name: `v2_${string}` | string; data: unknown; scope?: {workspaceId: string; projectId: string; requiresTaskRead: boolean}};
    }
  | {
      readonly type: "proposal";
      readonly callId: string;
      readonly action: ProposalAction;
      readonly proposal: PendingChatProposal;
    }
  | {
      readonly type: "done";
      readonly source: ModelSource;
      readonly outputTruncated?: true;
    }
  | (ModelErrorMetadata & {
      readonly type: "error";
      readonly code: ChatErrorCode;
      readonly message: string;
      readonly reasonCode?: ChatErrorCode;
    });

async function executeReadOnly(
  executor: ReadOnlyToolExecutor,
  call: ReadOnlyToolCall,
  context: ToolExecutionContext,
): Promise<ReadOnlyToolResult> {
  switch (call.name) {
    case "get_project_workflow":
      return { name: call.name, data: await executor.get_project_workflow(call.args, context) };
    case "list_projects":
      return {
        name: call.name,
        data: {
          projects: (await executor.list_projects(call.args, context)).map(
            summarizeProject,
          ),
        },
      };
    case "query_tasks":
      return {
        name: call.name,
        data: {
          tasks: (await executor.query_tasks(call.args, context)).map(
            summarizeTask,
          ),
        },
      };
    case "get_run_diff_summary":
      return {
        name: call.name,
        data: summarizeRunDiff(
          await executor.get_run_diff_summary(call.args, context),
        ),
      };
    case "get_runtime_status": {
      const nodes = (await executor.get_runtime_status(call.args, context)).map(
        summarizeRuntimeSlot,
      );
      return {
        name: call.name,
        data: {
          nodes,
          nodeCount: nodes.length,
          onlineNodeCount: nodes.filter(({ status }) => status === "online")
            .length,
          freeSlots: nodes.reduce((total, node) => total + node.freeSlots, 0),
        },
      };
    }
  }
}

export async function* runChatTurn(
  request: ChatTurnRequest,
  dependencies: ChatTurnDependencies,
): AsyncGenerator<ChatTurnEvent> {
  const { workspaceId, userId, scope, scene, sessionId, messageId, signal } =
    request;
  const contextRequest = {
    workspaceId, userId, scope,
    ...(request.keyPermissions ? { keyPermissions: request.keyPermissions } : {}),
  };
  const toolContext = {
    ...contextRequest,
    sessionId,
    messageId,
    ...(signal ? { signal } : {}),
  };
  const maxToolIterations = request.maxToolIterations ?? 5;
  try {
    checkChatAbort(signal);
    if (!Number.isSafeInteger(maxToolIterations) || maxToolIterations < 0)
      throw new ChatError("TOOL_LOOP_LIMIT");
    const resolved = await resolveChatModel(dependencies.modelStore, {
      workspaceId,
      userId,
      scene,
    });
    checkChatAbort(signal);
    const { contextProvider } = dependencies;
    const [controlPlane, executionPlane, repositoryIndex] = await Promise.all([
      contextProvider.loadControlPlane(contextRequest, signal),
      contextProvider.loadExecutionPlane(contextRequest, signal),
      contextProvider.loadRepositoryIndex(contextRequest, signal),
    ]);
    checkChatAbort(signal);
    const context = assembleChatContext(
      contextRequest,
      { controlPlane, executionPlane, repositoryIndex },
      request.maxContextTokens === undefined
        ? {}
        : { maxContextTokens: request.maxContextTokens },
    );
    if (context.truncation.truncated)
      yield { type: "context_truncated", truncation: context.truncation };

    checkChatAbort(signal);
    const apiKey = await executeWithResolvedModel(
      resolved,
      dependencies.getApiKey,
    );
    const messages: ProviderMessage[] = [
      ...(request.history ?? []),
      {
        role: "user",
        content: [context.contextMessage, ...(dependencies.toolConfig?.contextSummary ? [frameUntrustedWorkspaceData(dependencies.toolConfig.contextSummary)] : []), request.userMessage].join("\n\n"),
      },
    ];

    let outputBytes = 0;
    for (let iteration = 0; ; iteration++) {
      checkChatAbort(signal);
      const calls: ProviderToolCall[] = [];
      let content = "";
      let outputTruncated = false;
      const stream = streamWithResolvedModel(
        resolved,
        ({ provider, baseUrl, model }) => {
          const adapter = dependencies.adapters[provider];
          if (!adapter) throw new ModelProviderError();
          return adapter.stream({
            model: { baseUrl, model, apiKey },
            systemPrompt: dependencies.toolConfig?.systemInstruction ? `${context.systemPrompt}\n${dependencies.toolConfig.systemInstruction}` : context.systemPrompt,
            messages: [...messages],
            tools: dependencies.toolConfig ? [...(dependencies.toolConfig.includeLegacyTools ? chatTools : []), ...dependencies.toolConfig.tools] : chatTools,
            ...(signal ? { signal } : {}),
            ...(request.modelTimeoutMs === undefined
              ? {}
              : { timeoutMs: request.modelTimeoutMs }),
            ...(request.modelIdleTimeoutMs === undefined
              ? {}
              : { idleTimeoutMs: request.modelIdleTimeoutMs }),
            ...(request.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: request.maxOutputTokens }),
          });
        },
      );
      for await (const event of stream) {
        checkChatAbort(signal);
        if (event.type === "tool_call") calls.push(event.call);
        else if (event.type === "output_truncated") outputTruncated = true;
        else if (event.type === "delta") {
          try {
            outputBytes = countAssistantOutputBytes(outputBytes, event.text);
          } catch (error) {
            throw modelExecutionError(resolved, error);
          }
          content += event.text;
          yield event;
        }
      }
      checkChatAbort(signal);
      if (calls.length === 0) {
        yield {
          type: "done",
          source: resolved.source,
          ...(outputTruncated ? { outputTruncated: true } : {}),
        };
        return;
      }
      if (outputTruncated)
        throw modelExecutionError(resolved, new ChatError("MODEL_OUTPUT_TRUNCATED", {
          detailCode: "tool_call_truncated",
        }));
      if (iteration >= maxToolIterations)
        throw new ChatError("TOOL_LOOP_LIMIT");
      if (new Set(calls.map(({ id }) => id)).size !== calls.length)
        throw new ChatError("TOOL_INPUT_INVALID");
      const runtime = dependencies.toolConfig;
      const parsed = calls.map((c) =>
        runtime && (!runtime.includeLegacyTools || runtime.tools.some((tool) => tool.name === c.name))
          ? { id: c.id, runtime, call: runtime.parseToolCall(c.name, c.argumentsJson) }
          : { id: c.id, action: parseChatToolCall(c.name, c.argumentsJson) },
      );
      messages.push({ role: "assistant", content, toolCalls: calls });
      for (const item of parsed) {
        checkChatAbort(signal);
        const { id } = item;
        if (item.runtime) {
          const result = await item.runtime.executeToolCall(item.call, { ...toolContext, callId: id });
          messages.push({ role: "tool", toolCallId: id, content: frameUntrustedWorkspaceData(result) });
          yield { type: "tool_result", callId: id, result };
          continue;
        }
        const { action } = item;
        if (isProposalAction(action)) {
          const { resolvedAction, ...proposal } = await dependencies.proposalCreator.createPending(
            action,
            { ...toolContext, callId: id },
          );
          messages.push({
            role: "tool",
            toolCallId: id,
            content: frameUntrustedWorkspaceData({
              proposalId: proposal.proposalId,
              status: "pending",
              expiresAt: proposal.expiresAt,
            }),
          });
          yield { type: "proposal", callId: id, action: resolvedAction ?? action, proposal };
        } else {
          const result = await executeReadOnly(
            dependencies.readOnlyTools,
            action,
            toolContext,
          );
          checkChatAbort(signal);
          messages.push({
            role: "tool",
            toolCallId: id,
            content: frameUntrustedWorkspaceData(result),
          });
          const projectId = "projectId" in action.args ? action.args.projectId : undefined;
          yield { type: "tool_result", callId: id, result: projectId ? {...result, scope: {workspaceId, projectId, requiresTaskRead: action.name === "query_tasks"}} : result };
        }
      }
    }
  } catch (error) {
    const failure = signal?.aborted
      ? new ChatError("CHAT_ABORTED")
      : error instanceof ChatError
        ? error
        : new ChatError("CHAT_TURN_FAILED");
    yield {
      type: "error",
      ...chatErrorPayload(failure),
    };
  }
}
