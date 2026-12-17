import { setTimeout as delay } from "node:timers/promises";
import { and, asc, desc, eq, exists, gt, inArray, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import db from "../database";
import {
  chatMessagesTable as messages,
  chatProposalsTable as proposals,
  chatSessionsTable as sessions,
  type ChatMessage,
} from "../database/enoia-schema";
import {
  projectTable as projects,
  taskTable as tasks,
} from "../database/schema";
import {
  assertChatScope,
  assertChatWorkspace,
  chatReadAllowed,
  badRequest,
  ChatRouteError,
  scopeOf,
  visibleProjects,
  type ChatActor,
  type ChatReader,
} from "./chat-access";
import {
  ChatError,
  chatErrorPayload,
  countAssistantOutputBytes,
  modelDetailCodes,
  modelExecutionError,
  PersonalModelError,
  redactSecrets,
  runChatTurn,
  type ChatHistoryMessage,
  type ChatTurnEvent,
  type ModelErrorMetadata,
} from "./chat-core";
import { chatContext, chatReadOnlyTools } from "./chat-context";
import { modelAdapters, turnModels } from "./chat-models";
import {
  chatProposalCreator,
  listProposals,
  readSession,
} from "./chat-proposals";

import type { EnoiaTransaction as Tx } from "./guards";
import { authorized } from "./v2-command-common";
import { ApiError } from "../errors/api-error";
import { SchedulerError } from "@enoia/runtime-scheduler";
import { ExecutionError } from "./access";
import { stewardTools, actionCard } from "./v2-steward";
import type { Principal } from "./v2-command-gateway";
type EventName = ChatTurnEvent["type"] | "action";
type Send = (name: EventName, data: object) => Promise<void>;
const turnTimeoutMs = 240_000;
const modelTimeoutMs = 180_000;
const modelIdleTimeoutMs = 60_000;
const abandonedAfterMs = turnTimeoutMs + 15_000;
const replies = alias(messages, "chat_history_replies");
const historyContentLimit = 4_000;
const historyWhitespace =
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const emptyAssistantHistory =
  "[Assistant completed tool calls or created proposals.]";
const resourceScope = z.object({
  workspaceId: z.string(),
  projectId: z.string(),
  taskId: z.string().optional(),
  requiresTaskRead: z.boolean().optional(),
});
type ResourceScope = z.infer<typeof resourceScope>;
const messageMeta = z.object({
  contextScopes: z.array(resourceScope).optional(),
  source: z.enum(["team", "personal"]).nullable(),
  events: z.array(
    z.object({
      type: z.literal("tool_result"),
      callId: z.string(),
      result: z.unknown(),
    }),
  ),
  reasonCode: z.string().optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  detailCode: z.enum(modelDetailCodes).optional(),
  outputTruncated: z.literal(true).optional(),
});

function readMetadata(row: ChatMessage) {
  return row.toolResults === null ? null : messageMeta.parse(row.toolResults);
}

const toolRecord = z.object({
  name: z.string(),
  data: z.unknown(),
  scope: resourceScope.optional(),
  scopes: z.array(resourceScope).optional(),
});
// Older legacy rows only recorded the result. Recover every contributing project, including global queries.
async function toolScopes(
  reader: ChatReader,
  workspaceId: string,
  tool: z.infer<typeof toolRecord>,
  fallback?: string,
) {
  const needsTask = [
    "query_tasks",
    "get_run_diff_summary",
    "v2_get_delivery_report",
    "v2_propose_start_delivery",
  ].includes(tool.name);
  const result = new Map<
    string,
    {
      workspaceId: string;
      projectId: string;
      taskId?: string | undefined;
      requiresTaskRead: boolean;
    }
  >();
  const add = (projectId: string, taskId?: string) =>
    result.set(projectId, {
      workspaceId,
      projectId,
      ...(taskId ? { taskId } : {}),
      requiresTaskRead: needsTask,
    });
  if (tool.name === "get_runtime_status") return [];
  if (tool.scope || tool.scopes) {
    for (const s of [
      ...(tool.scopes ?? []),
      ...(tool.scope ? [tool.scope] : []),
    ])
      result.set(s.projectId, {
        ...s,
        requiresTaskRead: needsTask || !!s.requiresTaskRead || !!s.taskId,
      });
  } else {
    if (fallback) add(fallback);
    if (tool.name === "list_projects")
      for (const p of z
        .object({ projects: z.array(z.object({ id: z.string() })) })
        .parse(tool.data).projects)
        add(p.id);
    if (tool.name === "query_tasks")
      for (const t of z
        .object({ tasks: z.array(z.object({ projectId: z.string() })) })
        .parse(tool.data).tasks)
        add(t.projectId);
    if (tool.name === "get_project_workflow")
      add(z.object({ projectId: z.string() }).parse(tool.data).projectId);
    if (tool.name === "get_run_diff_summary") {
      const { taskId } = z.object({ taskId: z.string() }).parse(tool.data);
      const [task] = await reader
        .select({ projectId: tasks.projectId })
        .from(tasks)
        .where(eq(tasks.id, taskId));
      if (task) add(task.projectId, taskId);
    }
  }
  return [...result.values()];
}
async function visibleMetadata(
  actor: ChatActor,
  row: ChatMessage,
  tx: Tx,
  projectId?: string,
) {
  const metadata = readMetadata(row);
  if (!metadata && row.role !== "assistant") return null;
  // The initial prompt can include many projects even when the model never calls a tool.
  // Recheck their visibility together so history reads don't query once per project.
  // Older scoped turns did not say whether their prompt included tasks.
  // Global turns without a snapshot cannot be reconstructed from tool calls.
  // A recorded [] is a known empty snapshot. Streaming rows are still being built.
  const contextScopes: ResourceScope[] = metadata?.contextScopes
    ? [...metadata.contextScopes]
    : projectId
      ? [{ workspaceId: actor.workspaceId, projectId, requiresTaskRead: true }]
      : [];
  let contentRedacted =
    row.role === "assistant" &&
    row.status !== "streaming" &&
    projectId === undefined &&
    metadata?.contextScopes === undefined;
  if (contextScopes.length) {
    const { role } = await assertChatWorkspace(actor, tx);
    const taskRead = contextScopes.some(
      (scope) => scope.requiresTaskRead || scope.taskId,
    );
    const ids = new Set(contextScopes.map((scope) => scope.projectId));
    if (
      contextScopes.some((scope) => scope.workspaceId !== actor.workspaceId) ||
      !(await chatReadAllowed(actor, role, taskRead, tx))
    ) {
      contentRedacted = true;
    } else {
      const visible = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(visibleProjects(actor), inArray(projects.id, [...ids])));
      contentRedacted = visible.length !== ids.size;
    }
  }
  const events = metadata?.events ?? [];
  for (const event of events) {
    const tool = toolRecord.parse(event.result);
    const scopes = await toolScopes(tx, actor.workspaceId, tool, projectId);
    contextScopes.push(...scopes);
    let denied =
      !scopes.length &&
      (tool.name.startsWith("v2_") || tool.name === "get_run_diff_summary");
    let revokedProject: string | null = null;
    for (const scope of scopes) {
      if (scope.workspaceId === actor.workspaceId) {
        try {
          await authorized(
            tx,
            actor.userId,
            actor.workspaceId,
            scope.projectId,
            actor.keyPermissions,
            scope.requiresTaskRead
              ? { project: ["read"], task: ["read"] }
              : { project: ["read"] },
            "preview",
          );
          continue;
        } catch (e) {
          if (!(
            e instanceof ApiError ||
            e instanceof SchedulerError ||
            e instanceof ExecutionError
          ))
            throw e;
        }
      }
      denied = true;
      revokedProject = scope.projectId;
      break;
    }
    if (denied) {
      contentRedacted = true;
      event.result = {
        ...tool,
        data: {
          redacted: true,
          reason: "PROJECT_ACCESS_REVOKED",
          projectId: revokedProject,
        },
      };
    }
  }
  return { ...metadata, events, contextScopes, contentRedacted };
}
function failureMetadata(
  metadata: {
    reasonCode?: string | undefined;
    httpStatus?: number | undefined;
    detailCode?: ModelErrorMetadata["detailCode"];
  } | null,
) {
  return {
    ...(metadata?.reasonCode === undefined
      ? {}
      : { reasonCode: metadata.reasonCode }),
    ...(metadata?.httpStatus === undefined
      ? {}
      : { httpStatus: metadata.httpStatus }),
    ...(metadata?.detailCode === undefined
      ? {}
      : { detailCode: metadata.detailCode }),
  };
}

function assistantHistoryContent(content: string) {
  if (!content.trim()) return emptyAssistantHistory;
  if (content.length <= historyContentLimit) return content;
  const head = content.slice(0, 1_500).replace(/[\uD800-\uDBFF]$/, "");
  const tail = content.slice(-2_400).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head}\n...\n${tail}`;
}

export function listSessions(actor: ChatActor) {
  const matchingTask = db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(eq(tasks.id, sessions.taskId), eq(tasks.projectId, projects.id)),
    );
  const matchingProject = db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, sessions.projectId),
        visibleProjects(actor),
        or(eq(sessions.scopeKind, "project"), exists(matchingTask)),
      ),
    );
  return db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.workspaceId, actor.workspaceId),
        eq(sessions.createdBy, actor.userId),
        or(eq(sessions.scopeKind, "global"), exists(matchingProject)),
      ),
    )
    .orderBy(desc(sessions.updatedAt), desc(sessions.sessionId))
    .limit(100);
}

export async function listMessages(
  actor: ChatActor,
  sessionId: string,
  afterSeq: number,
  limit: number,
) {
  const session = await readSession(actor, sessionId);
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.sessionId, sessionId), gt(messages.seq, afterSeq)))
    .orderBy(asc(messages.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const proposals = await listProposals(
    actor,
    page.map((row) => row.messageId),
  );
  return {
    messages: await Promise.all(
      page.map(async (row) => {
        const metadata = await db.transaction((tx) =>
          visibleMetadata(actor, row, tx, session.projectId ?? undefined),
        );
        return {
          ...row,
          ...(metadata?.contentRedacted
            ? { content: "", contentRedacted: true }
            : {}),
          toolResults: metadata?.events ?? null,
          ...failureMetadata(metadata),
          ...(metadata?.outputTruncated
            ? { outputTruncated: true as const }
            : {}),
          proposals: proposals.filter(
            (proposal) => proposal.messageId === row.messageId,
          ),
        };
      }),
    ),
    nextCursor: rows.length > limit ? page.at(-1)!.seq : null,
  };
}

function storedFailure(row: ChatMessage) {
  return {
    type: "error" as const,
    code: row.errorCode ?? "CHAT_TURN_FAILED",
    message: row.errorMessage ?? new ChatError("CHAT_TURN_FAILED").message,
  };
}

function abandonedMessageUpdate(row: ChatMessage) {
  const metadata = readMetadata(row);
  const error = new ChatError("MODEL_TIMEOUT");
  const failure = chatErrorPayload(
    metadata?.source
      ? modelExecutionError({ source: metadata.source }, error)
      : error,
  );
  return {
    status: "failed" as const,
    errorCode: failure.code,
    errorMessage: failure.message,
    toolResults: metadata && { ...metadata, ...failureMetadata(failure) },
  };
}

export async function reserveTurn(
  actor: ChatActor,
  sessionId: string,
  input: { clientMessageId: string; text: string; scene: string },
  masterKey: Uint8Array,
) {
  return db.transaction(async (tx) => {
    const session = await readSession(actor, sessionId, tx, true);
    const [prior] = await tx
      .select({ seq: messages.seq })
      .from(messages)
      .where(
        and(
          eq(messages.sessionId, sessionId),
          eq(messages.clientMessageId, input.clientMessageId),
        ),
      );
    if (prior) return { kind: "replay" as const, seq: prior.seq + 1 };
    const [latest] = await tx
      .select()
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (latest?.status === "streaming") {
      if (Date.now() - latest.createdAt.getTime() <= abandonedAfterMs)
        throw new ChatRouteError(
          409,
          "INVALID_STATE",
          "Another message is streaming in this session.",
        );
      await tx
        .update(messages)
        .set(abandonedMessageUpdate(latest))
        .where(eq(messages.messageId, latest.messageId));
    }
    const selectedModel = await turnModels(actor, input.scene, masterKey, tx);
    const seq = (latest?.seq ?? 0) + 1;
    const [rows, history] = await Promise.all([
      tx
        .insert(messages)
        .values([
          {
            sessionId,
            seq,
            role: "user",
            clientMessageId: input.clientMessageId,
            content: input.text,
          },
          {
            sessionId,
            seq: seq + 1,
            role: "assistant",
            content: "",
            status: "streaming",
            toolResults: { source: selectedModel.chosen.source, events: [] },
          },
        ])
        .returning(),
      tx
        .select({ user: messages.content, assistant: replies })
        .from(messages)
        .innerJoin(
          replies,
          and(
            eq(replies.sessionId, messages.sessionId),
            eq(replies.seq, sql`${messages.seq} + 1`),
            eq(replies.role, "assistant"),
            eq(replies.status, "completed"),
            or(
              sql`btrim(${replies.content}, ${historyWhitespace}) <> ''`,
              sql`jsonb_typeof(${replies.toolResults} -> 'events') = 'array'
              and (${replies.toolResults} -> 'events' -> 0) is not null`,
              exists(
                tx
                  .select({ id: proposals.proposalId })
                  .from(proposals)
                  .where(
                    and(
                      eq(proposals.sessionId, replies.sessionId),
                      eq(proposals.messageId, replies.messageId),
                    ),
                  ),
              ),
            ),
          ),
        )
        .where(
          and(
            eq(messages.sessionId, sessionId),
            eq(messages.role, "user"),
            eq(messages.status, "completed"),
            lt(replies.seq, seq),
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(6),
    ]);
    const visibleHistory: ChatHistoryMessage[] = [];
    const historyScopes: ResourceScope[] = [];
    for (const pair of history.reverse()) {
      const metadata = await visibleMetadata(
        actor,
        pair.assistant,
        tx,
        session.projectId ?? undefined,
      );
      if (metadata?.contentRedacted) continue;
      if (metadata) historyScopes.push(...metadata.contextScopes);
      visibleHistory.push(
        { role: "user", content: pair.user.slice(0, historyContentLimit) },
        {
          role: "assistant",
          content: assistantHistoryContent(pair.assistant.content),
        },
      );
    }
    const assistant = rows.find((row) => row.role === "assistant")!;
    await tx
      .update(sessions)
      .set({ updatedAt: new Date() })
      .where(eq(sessions.sessionId, sessionId));
    return {
      kind: "turn" as const,
      assistant,
      history: visibleHistory,
      historyScopes,
      session,
      selectedModel,
    };
  });
}

export async function replayTurn(
  actor: ChatActor,
  sessionId: string,
  seq: number,
  signal: AbortSignal,
  send: Send,
) {
  while (!signal.aborted) {
    const [row] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.sessionId, sessionId),
          eq(messages.seq, seq),
          eq(messages.role, "assistant"),
        ),
      );
    if (!row) throw badRequest();
    if (row.status === "streaming") {
      if (Date.now() - row.createdAt.getTime() > abandonedAfterMs) {
        await db
          .update(messages)
          .set(abandonedMessageUpdate(row))
          .where(
            and(
              eq(messages.messageId, row.messageId),
              eq(messages.status, "streaming"),
            ),
          );
      }
      await delay(150, undefined, { signal });
      continue;
    }
    const session = await readSession(actor, sessionId);
    const metadata = await db.transaction((tx) =>
      visibleMetadata(actor, row, tx, session.projectId ?? undefined),
    );
    if (row.contextTruncation !== null)
      await send("context_truncated", {
        type: "context_truncated",
        truncation: row.contextTruncation,
      });
    if (row.content && !metadata?.contentRedacted)
      await send("delta", { type: "delta", text: row.content });
    for (const event of metadata?.events ?? []) {
      await send("tool_result", event);
      const card = actionCard(event.result);
      if (card) await send("action", card);
    }
    const linked = await listProposals(actor, [row.messageId]);
    for (const {
      callId,
      payload,
      proposalId,
      status,
      expiresAt,
      targetFingerprint,
    } of linked.reverse()) {
      await send("proposal", {
        type: "proposal",
        callId,
        action: payload,
        proposal: { proposalId, status, expiresAt, targetFingerprint },
      });
    }
    if (row.status === "failed")
      await send("error", {
        ...storedFailure(row),
        ...failureMetadata(metadata),
      });
    else
      await send("done", {
        type: "done",
        source: metadata?.source,
        ...(metadata?.contentRedacted ? { contentRedacted: true } : {}),
        ...(metadata?.outputTruncated ? { outputTruncated: true } : {}),
      });
    return;
  }
}

export function streamKeyRedactor() {
  let secret = "";
  let pending = "";
  return {
    protect(key: string) {
      secret = key;
    },
    clean(text: string) {
      return redactSecrets(text.replaceAll("\u0000", ""), [secret]);
    },
    delta(text: string) {
      let safe = this.clean(pending + text);
      pending = "";
      for (
        let length = Math.min(safe.length, secret.length - 1);
        length > 0;
        length--
      ) {
        if (!safe.endsWith(secret.slice(0, length))) continue;
        pending = safe.slice(-length);
        safe = safe.slice(0, -length);
        break;
      }
      return safe;
    },
    flush() {
      const suffix = pending;
      pending = "";
      return suffix.length >= 6 ? "[REDACTED]" : suffix;
    },
    contains(value: string) {
      return secret !== "" && value.includes(secret);
    },
  };
}

export async function executeTurn(
  actor: ChatActor,
  reservation: Extract<
    Awaited<ReturnType<typeof reserveTurn>>,
    { kind: "turn" }
  >,
  input: { text: string; scene: string },
  disconnected: AbortSignal,
  send: Send,
  principal?: Principal,
) {
  const { assistant, session, history, selectedModel } = reservation;
  const { chosen } = selectedModel;
  const scope = scopeOf(session);
  const timeout = AbortSignal.timeout(turnTimeoutMs);
  const signal = AbortSignal.any([disconnected, timeout]);
  const models = modelAdapters();
  const redactor = streamKeyRedactor();
  const tools: z.infer<typeof messageMeta>["events"] = [];
  const contextScopes = new Map<string, ResourceScope>();
  let content = "";
  let outputBytes = 0;
  let contextTruncation: unknown = null;
  let terminal:
    | Extract<ChatTurnEvent, { type: "done" }>
    | (ModelErrorMetadata & {
        type: "error";
        code: string;
        message: string;
        reasonCode?: string;
      })
    | undefined;
  const emitDelta = async (text: string) => {
    if (!text) return;
    try {
      outputBytes = countAssistantOutputBytes(outputBytes, text);
    } catch (error) {
      throw modelExecutionError(chosen, error);
    }
    content += text;
    if (!disconnected.aborted) await send("delta", { type: "delta", text });
  };
  try {
    const reader = principal
      ? { ...actor, keyPermissions: principal.keyPermissions }
      : actor;
    const controlPlane = await chatContext.loadControlPlane(
      { ...reader, scope },
      signal,
    );
    // Project, task and global conversations share the same read policy.
    // Never downgrade a task read inherited from a prior turn.
    const rememberProject = (projectId: string, requiresTaskRead: boolean) => {
      if (!contextScopes.get(projectId)?.requiresTaskRead)
        contextScopes.set(projectId, {
          workspaceId: actor.workspaceId,
          projectId,
          requiresTaskRead,
        });
    };
    const taskProjects = new Set(controlPlane.tasks.map((task) => task.projectId));
    for (const { id } of controlPlane.projects)
      rememberProject(id, taskProjects.has(id));
    for (const prior of reservation.historyScopes)
      rememberProject(prior.projectId, Boolean(prior.requiresTaskRead || prior.taskId));
    const toolConfig =
      principal &&
      (await stewardTools(
        actor,
        scope,
        principal,
        session.sessionId,
        (value) => redactor.contains(value),
        controlPlane.projects.filter((p) => p.writerMode === "v2"),
      ));
    for await (const event of runChatTurn(
      {
        ...reader,
        scope,
        sessionId: session.sessionId,
        messageId: assistant.messageId,
        history,
        userMessage: input.text,
        scene: input.scene,
        signal,
        modelTimeoutMs,
        modelIdleTimeoutMs,
        maxContextTokens: 6000,
      },
      {
        ...(toolConfig ? { toolConfig } : {}),
        ...models,
        ...selectedModel,
        getApiKey(model) {
          const key = selectedModel.getApiKey(model);
          redactor.protect(key);
          return key;
        },
        contextProvider: {
          ...chatContext,
          loadControlPlane: async () => controlPlane,
          async loadRepositoryIndex(request, signal) {
            // The binding query is independent of the 100-project snapshot.
            const index = await chatContext.loadRepositoryIndex(request, signal);
            if (index.sourceProjectId && index.entries.length)
              rememberProject(index.sourceProjectId, false);
            return index;
          },
        },
        readOnlyTools: chatReadOnlyTools,
        proposalCreator: {
          createPending(action, context) {
            if (redactor.contains(JSON.stringify(action)))
              throw new ChatError("TOOL_INPUT_INVALID");
            return chatProposalCreator.createPending(action, {
              ...context,
              callId: redactor.clean(context.callId),
            });
          },
        },
      },
    )) {
      if (event.type === "done" || event.type === "error") {
        terminal = event;
        break;
      }
      if (event.type === "delta") await emitDelta(redactor.delta(event.text));
      else if (event.type === "tool_result") {
        const safe = {
          ...event,
          callId: redactor.clean(event.callId),
          result: JSON.parse(
            JSON.stringify(event.result, (_key, value: unknown) =>
              typeof value === "string" ? redactor.clean(value) : value,
            ),
          ),
        };
        const tool = toolRecord.parse(safe.result);
        const scopes = await toolScopes(
          db,
          actor.workspaceId,
          tool,
          session.projectId ?? undefined,
        );
        if (scopes.length)
          safe.result = {
            ...tool,
            scope: scopes[0],
            ...(scopes.length > 1 ? { scopes } : {}),
          };
        tools.push(safe);
        const card = actionCard(safe.result);
        if (card) await send("action", card);
        await send("tool_result", safe);
      } else if (event.type === "context_truncated") {
        contextTruncation = event.truncation;
        await send(event.type, event);
      } else
        await send(event.type, {
          ...event,
          callId: redactor.clean(event.callId),
        });
    }
    await emitDelta(redactor.flush());
    await assertChatScope(actor, scope);
  } catch (error) {
    terminal =
      error instanceof ChatError
        ? { type: "error", ...chatErrorPayload(error) }
        : error instanceof ChatRouteError
          ? { type: "error", code: error.code, message: error.message }
          : undefined;
  }
  if (!disconnected.aborted && models.destinationForbidden()) {
    const failure = new ChatError("MODEL_DESTINATION_FORBIDDEN");
    terminal = {
      type: "error",
      ...chatErrorPayload(
        chosen.source === "personal"
          ? new PersonalModelError(failure.code)
          : failure,
      ),
    };
  } else if (!terminal || disconnected.aborted || timeout.aborted) {
    const failure = new ChatError(
      disconnected.aborted
        ? "CHAT_ABORTED"
        : timeout.aborted
          ? "MODEL_TIMEOUT"
          : "CHAT_TURN_FAILED",
    );
    terminal = {
      type: "error",
      ...chatErrorPayload(
        timeout.aborted && !disconnected.aborted
          ? modelExecutionError(chosen, failure)
          : failure,
      ),
    };
  }
  const failure = terminal.type === "error" ? terminal : null;
  const [saved] = await db
    .update(messages)
    .set({
      status: failure ? "failed" : "completed",
      content,
      contextTruncation,
      errorCode: failure?.code ?? null,
      errorMessage: failure?.message ?? null,
      toolResults: {
        source: chosen.source,
        events: tools,
        contextScopes: [...contextScopes.values()],
        ...failureMetadata(failure),
        ...(terminal.type === "done" && terminal.outputTruncated
          ? { outputTruncated: true }
          : {}),
      },
    })
    .where(
      and(
        eq(messages.messageId, assistant.messageId),
        eq(messages.status, "streaming"),
      ),
    )
    .returning({ id: messages.messageId });
  if (!disconnected.aborted) {
    if (!saved)
      throw new ChatRouteError(
        409,
        "INVALID_STATE",
        "The chat message is no longer streaming.",
      );
    await send(terminal.type, terminal);
  }
  if (
    saved &&
    failure &&
    (failure.code === "PERSONAL_MODEL_ERROR" ||
      failure.code.startsWith("MODEL_"))
  )
    return {
      workspaceId: actor.workspaceId,
      sessionId: session.sessionId,
      provider: chosen.provider,
      model: redactor.clean(chosen.model),
      source: chosen.source,
      code: failure.code,
      ...failureMetadata(failure),
    };
}
