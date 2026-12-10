import { ApiError } from "../errors/api-error";
import { principal as deliveryPrincipal } from "./v2-routes";
import { verifiedActorChain } from "./v2-actor-chain";
import {
  SchedulerError,
  type SchedulerErrorCode,
} from "@orbyt/runtime-scheduler";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { validator } from "hono/validator";
import { z } from "zod";
import type { ApiEnvironment } from "../api-environment";
import db from "../database";
import { chatSessionsTable as sessions } from "../database/orbyt-schema";
import { ExecutionError } from "./access";
import { ChatError, chatErrorPayload } from "./chat-core";
import {
  assertChatScope,
  assertChatWorkspace,
  badRequest,
  ChatRouteError,
  forbidden,
  loadChatMasterKey,
  type ChatActor,
} from "./chat-access";
import {
  createConfig,
  configSummary,
  deleteConfig,
  getConfig,
  listConfigs,
  newConfig,
  patchConfig,
  sceneInput,
  testConfig,
  updateConfig,
} from "./chat-models";
import {
  executeTurn,
  listMessages,
  listSessions,
  replayTurn,
  reserveTurn,
} from "./chat-messages";
import {
  cancelProposal,
  chatId,
  chatScopeInput,
  confirmProposal,
  getProposal,
  listProposals,
  readSession,
} from "./chat-proposals";
import { ModelDestinationError } from "./chat-outbound";
import { BlockedDependencyError } from "./guards";
import { WorkflowTransitionError } from "./guards";
import { isWriteRequest, workflowRequestActor } from "./workflow-actor";
import type { OrbytService } from "./service";

type ChatEnvironment = {
  Variables: ApiEnvironment["Variables"] & {
    chatActor: ChatActor;
    chatMasterKey: Uint8Array;
  };
};
const configQuery = z.object({ scene: sceneInput.default("default") });
const titleInput = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .refine((value) => !value.includes("\u0000"));
const sessionInput = z.strictObject({
  scope: chatScopeInput,
  title: titleInput.optional(),
});
const messageInput = z.strictObject({
  clientMessageId: chatId,
  text: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .refine((value) => !value.includes("\u0000")),
  scene: sceneInput.default("default"),
});
const messageQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().max(2_147_483_647))
    .optional()
    .default(0),
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .optional()
    .default(50),
});

function checked<Output, Input>(schema: z.ZodType<Output, Input>) {
  return (value: unknown) => {
    const result = schema.safeParse(value);
    if (!result.success) throw badRequest();
    return result.data;
  };
}

const schedulerStatus = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PROJECT_MANAGED_BY_V2: 409,
  CONFLICT_TASK_LOCKED: 409,
  CONFLICT_BLOCKED_DEPENDENCY: 409,
  CONFLICT_STALE_EPOCH: 409,
  CONFLICT_PAYLOAD_MISMATCH: 409,
  NODE_OFFLINE: 409,
  NODE_DRAINING: 409,
  NODE_REVOKED: 409,
  OFFER_REJECTED: 409,
  OFFER_TIMEOUT: 504,
  INVALID_STATE: 409,
} as const satisfies Record<SchedulerErrorCode, number>;

async function chatFailure(error: unknown) {
  if (error instanceof WorkflowTransitionError)
    return { status: error.status as 403 | 409, code: error.code === "CONFLICT_BLOCKED_DEPENDENCY" ? "DEPENDENCY_BLOCKED" : error.code,
      message: error.message, ...error.details };
  if (error instanceof ChatRouteError || error instanceof ExecutionError)
    return { status: error.status, code: error.code, message: error.message };
  if (error instanceof ModelDestinationError)
    return { status: 422 as const, code: error.code, message: error.message };
  if (error instanceof BlockedDependencyError)
    return {
      status: 409 as const,
      code: "DEPENDENCY_BLOCKED",
      message: "Blocking tasks are not complete.",
      blockingTaskIds: error.blockingTaskIds,
    };
  if (error instanceof SchedulerError)
    return {
      status: schedulerStatus[error.code],
      code: error.code,
      message: error.detail ?? error.code,
    };
  if (error instanceof ChatError) {
    if (
      error.code === "CHAT_KEY_UNAVAILABLE" ||
      error.code === "CHAT_KEY_DECRYPT_FAILED"
    )
      return {
        status: 503 as const,
        code: "CHAT_KEY_UNAVAILABLE",
        message: new ChatError("CHAT_KEY_UNAVAILABLE").message,
      };
    if (error.code === "MODEL_NOT_CONFIGURED")
      return { status: 422 as const, code: error.code, message: error.message };
    if (error.code === "MODEL_TIMEOUT")
      return { status: 504 as const, code: error.code, message: error.message };
    return {
      status: 502 as const,
      ...chatErrorPayload(error),
    };
  }
  if (error instanceof ApiError && (error.code === "PROJECT_WRITER_DRAINING" || error.code === "PROJECT_MANAGED_BY_V2"))
    return {status:409 as const,code:error.code,message:error.message};
  if (error instanceof HTTPException) {
    if (error.status === 400)
      return {
        status: 400 as const,
        code: "BAD_REQUEST",
        message: "Invalid chat request.",
      };
    if (error.status === 403)
      return {
        status: 403 as const,
        code: "FORBIDDEN",
        message: "Access denied.",
      };
    if (error.status === 404)
      return {
        status: 404 as const,
        code: "NOT_FOUND",
        message: "Resource not found.",
      };
    if (error.status === 409) {
      const body = await error.res?.json().catch(() => null);
      if (body?.code === "CONFLICT_BLOCKED_DEPENDENCY")
        return {
          status: 409 as const,
          code: "DEPENDENCY_BLOCKED",
          message: "Blocking tasks are not complete.",
          blockingTaskIds: body.blockingTaskIds,
        };
      return {
        status: 409 as const,
        code: "INVALID_STATE",
        message: "The proposal cannot be applied to the current state.",
      };
    }
  }
  console.error("Chat API request failed");
  return {
    status: 500 as const,
    code: "INTERNAL_ERROR",
    message: "Internal Server Error",
  };
}

async function rejectPayload(request: Request) {
  const body = await request.text();
  if (body.length === 0) return;
  try {
    if (z.strictObject({}).safeParse(JSON.parse(body)).success) return;
  } catch {
    throw badRequest();
  }
  throw badRequest();
}

export function createChatRoutes(service: OrbytService) {
  return new Hono<ChatEnvironment>()
    .onError(async (error, context) => {
      const { status, ...body } = await chatFailure(error);
      return context.json(body, status);
    })
    .use("*", async (context, next) => {
      context.header("Cache-Control", "no-store");
      if (isWriteRequest(context.req.method) && workflowRequestActor(context).kind !== "human")
        throw new ExecutionError(403, "HUMAN_SESSION_REQUIRED");
      if (context.get("apiKey")) throw forbidden();
      const userId = context.get("userId");
      if (!userId || !context.get("session"))
        throw new ChatRouteError(
          401,
          "UNAUTHORIZED",
          "A user session is required.",
        );
      const actor = {
        workspaceId: checked(chatId)(context.req.param("workspaceId")),
        userId,
        keyPermissions: context.get("apiKey")?.permissions,
      };
      await assertChatWorkspace(actor);
      context.set("chatActor", actor);
      context.set("chatMasterKey", loadChatMasterKey());
      await next();
    })
    .use("/model-configs/:configId/*", async (context, next) => {
      checked(chatId)(context.req.param("configId"));
      await next();
    })
    .use("/sessions/:sessionId/*", async (context, next) => {
      checked(chatId)(context.req.param("sessionId"));
      await next();
    })
    .use("/proposals/:proposalId/*", async (context, next) => {
      checked(chatId)(context.req.param("proposalId"));
      await next();
    })
    .get(
      "/model-configs",
      validator("query", checked(configQuery)),
      async (context) =>
        context.json(
          await listConfigs(
            context.get("chatActor"),
            context.req.valid("query").scene,
          ),
        ),
    )
    .post(
      "/model-configs",
      validator("json", checked(newConfig)),
      async (context) =>
        context.json(
          {
            config: await createConfig(
              context.get("chatActor"),
              context.req.valid("json"),
              context.get("chatMasterKey"),
            ),
          },
          201,
        ),
    )
    .get("/model-configs/:configId", async (context) =>
      context.json({
        config: configSummary(
          await getConfig(
            context.get("chatActor"),
            context.req.param("configId"),
          ),
        ),
      }),
    )
    .patch(
      "/model-configs/:configId",
      validator("json", checked(patchConfig)),
      async (context) =>
        context.json({
          config: await updateConfig(
            context.get("chatActor"),
            context.req.param("configId"),
            context.req.valid("json"),
            context.get("chatMasterKey"),
          ),
        }),
    )
    .delete("/model-configs/:configId", async (context) => {
      await deleteConfig(
        context.get("chatActor"),
        context.req.param("configId"),
      );
      return context.json({ ok: true as const });
    })
    .post("/model-configs/:configId/test", async (context) =>
      context.json(
        await testConfig(
          context.get("chatActor"),
          context.req.param("configId"),
          context.get("chatMasterKey"),
          context.req.raw.signal,
        ),
      ),
    )
    .get("/sessions", async (context) =>
      context.json({ sessions: await listSessions(context.get("chatActor")) }),
    )
    .post(
      "/sessions",
      validator("json", checked(sessionInput)),
      async (context) => {
        const actor = context.get("chatActor");
        const { scope, title } = context.req.valid("json");
        const session = await db.transaction(async (tx) => {
          await assertChatScope(actor, scope, tx);
          const [row] = await tx
            .insert(sessions)
            .values({
              workspaceId: actor.workspaceId,
              createdBy: actor.userId,
              scopeKind: scope.kind,
              projectId: scope.kind === "global" ? null : scope.projectId,
              taskId: scope.kind === "task" ? scope.taskId : null,
              title,
            })
            .returning();
          return row!;
        });
        return context.json({ session }, 201);
      },
    )
    .delete("/sessions/:sessionId", async (context) => {
      const actor = context.get("chatActor");
      const sessionId = context.req.param("sessionId");
      await db.transaction(async (tx) => {
        await readSession(actor, sessionId, tx, true);
        await tx
          .delete(sessions)
          .where(
            and(
              eq(sessions.workspaceId, actor.workspaceId),
              eq(sessions.sessionId, sessionId),
            ),
          );
      });
      return context.json({ ok: true as const });
    })
    .get(
      "/sessions/:sessionId/messages",
      validator("query", checked(messageQuery)),
      async (context) => {
        const { cursor, limit } = context.req.valid("query");
        return context.json(
          await listMessages(
            context.get("chatActor"),
            context.req.param("sessionId"),
            cursor,
            limit,
          ),
        );
      },
    )
    .post(
      "/sessions/:sessionId/messages",
      validator("json", checked(messageInput)),
      async (context) => {
        const actor = context.get("chatActor");
        const sessionId = context.req.param("sessionId");
        const input = context.req.valid("json");
        const reservation = await reserveTurn(
          actor,
          sessionId,
          input,
          context.get("chatMasterKey"),
        );
        context.header("X-Accel-Buffering", "no");
        const response = streamSSE(context, async (stream) => {
          const closed = new AbortController();
          stream.onAbort(() => closed.abort());
          const signal = AbortSignal.any([
            closed.signal,
            context.req.raw.signal,
          ]);
          const send = async (name: string, data: object) => {
            if (!signal.aborted)
              await stream.writeSSE({
                event: name,
                data: JSON.stringify(data),
              });
          };
          try {
            if (reservation.kind === "replay")
              await replayTurn(actor, sessionId, reservation.seq, signal, send);
            else {
              const failure = await executeTurn(
                actor, reservation, input, signal, send, deliveryPrincipal(context),
              );
              if (failure) console.warn("Chat model request failed", failure);
            }
          } catch (error) {
            if (!signal.aborted) {
              const { status: _status, ...failure } = await chatFailure(error);
              await send("error", { type: "error", ...failure });
            }
          }
        });
        context.header("Cache-Control", "no-store");
        response.headers.set("Cache-Control", "no-store");
        return response;
      },
    )
    .get("/proposals", async (context) =>
      context.json({
        proposals: await listProposals(context.get("chatActor")),
      }),
    )
    .get("/proposals/:proposalId", async (context) =>
      context.json({
        proposal: await getProposal(
          context.get("chatActor"),
          context.req.param("proposalId"),
        ),
      }),
    )
    .post("/proposals/:proposalId/confirm", async (context) => {
      await rejectPayload(context.req.raw);
      const result = await confirmProposal(
        service,
        context.get("chatActor"),
        context.req.param("proposalId"),
        verifiedActorChain(context),
      );
      return context.json(result.body, result.status);
    })
    .post("/proposals/:proposalId/cancel", async (context) => {
      await rejectPayload(context.req.raw);
      return context.json(
        await cancelProposal(
          context.get("chatActor"),
          context.req.param("proposalId"),
        ),
      );
    });
}
