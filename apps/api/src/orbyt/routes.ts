import { randomUUID } from "node:crypto";
import type { HttpBindings, Http2Bindings } from "@hono/node-server";
import {
  ProtocolFrameError,
  cancelReasonSchema,
  runSnapshotSchema,
} from "@orbyt/protocol";
import {
  SchedulerError,
  issueRuntimeNodeToken,
  type SchedulerErrorCode,
} from "@orbyt/runtime-scheduler";
import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { validator } from "hono/validator";
import { z } from "zod";
import type { ApiEnvironment } from "../api-environment";
import db from "../database";
import {
  projectOrbytBindingsTable as bindings,
  runtimeNodesTable as nodes,
  ticketRunsTable as runs,
} from "../database/orbyt-schema";
import {
  columnTable as columns,
  projectTable as projects,
  taskTable as tasks,
  userTable as users,
} from "../database/schema";
import { httpExceptionResponse } from "../errors/http-exception-response";
import {
  createTrustedProxyMatcher,
  inspectForwardedFor,
  parseForwarded,
} from "../utils/client-ip";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import {
  assertProjectVisible,
  canUpdateWorkspaceTasks,
  isWorkspaceManager,
  workspaceRole,
} from "./access";
import { BlockedDependencyError } from "./guards";
import type { OrbytService } from "./service";
import { createChatRoutes } from "./chat-routes";

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);
const createNode = z.strictObject({
  name: z.string().trim().min(1).max(150),
  visibility: z.enum(["team", "personal", "shared"]),
  deploymentKind: z.enum(["managed", "local"]),
});
const dispatch = runSnapshotSchema
  .omit({ runId: true, projectId: true, fence: true })
  .extend({ nodeId: id });
const release = z.strictObject({
  reason: z.string().trim().min(1).max(1000),
  confirmedIsolated: z.literal(true),
});
const cancel = z.strictObject({ reason: cancelReasonSchema.optional() });
const sequence = z.object({
  afterSeq: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().max(2_147_483_647))
    .optional(),
});
const bindingInput = z.strictObject({
  repoId: id,
  repoUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  baseBranch: id.optional(),
  readyColumnId: id,
  inProgressColumnId: id,
  inReviewColumnId: id,
  doneColumnId: id,
  blockedColumnId: id.nullable().optional(),
});

const checked =
  <Output, Input>(schema: z.ZodType<Output, Input>) =>
  (value: unknown) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new HTTPException(400, { message: "Invalid Orbyt request" });
    return parsed.data;
  };

const schedulerStatus = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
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

type OrbytEnvironment = {
  Bindings: HttpBindings | Http2Bindings;
  Variables: ApiEnvironment["Variables"] & { orbytManager: boolean; orbytRole: string };
};

const loopbackPeer = /^(?:127\.0\.0\.1|::1|::ffff:(?:127\.0\.0\.1|7f00:1))$/i;

function isLoopbackHost(host: string) {
  if (loopbackPeer.test(host)) return true;
  const match = /^(?:localhost|127\.0\.0\.1|\[(:[a-f\d:.]+)\])(?::(\d+))?$/i.exec(host);
  return (
    !!match &&
    (!match[1] || loopbackPeer.test(match[1])) &&
    (match[2] === undefined || Number(match[2]) <= 65535)
  );
}

function canIssueRuntimeToken(
  context: Context<OrbytEnvironment>,
  isTrustedProxy: (address: string) => boolean,
) {
  const socket = context.env?.incoming?.socket;
  if (socket && "encrypted" in socket && socket.encrypted === true) return true;

  const peer = socket?.remoteAddress;
  const proto = context.req.header("x-forwarded-proto");
  const forwardedHeader = context.req.header("forwarded");
  if (proto !== undefined && proto.toLowerCase() !== "https") return false;
  const forwarded =
    forwardedHeader === undefined ? [] : parseForwarded(forwardedHeader);
  if (!forwarded || forwarded.some((hop) => {
    const protocol = hop.get("proto");
    return protocol !== undefined && protocol.toLowerCase() !== "https";
  })) return false;

  const url = new URL(context.req.url);
  if (!socket && url.protocol === "https:") return true;
  if (proto !== undefined) return !!peer && isTrustedProxy(peer);

  const host = context.req.header("host") ?? url.host;
  const forwardedHost = context.req.header("x-forwarded-host");
  if (
    !isLoopbackHost(host) ||
    !isLoopbackHost(url.hostname) ||
    (socket !== undefined && (!peer || !loopbackPeer.test(peer))) ||
    (forwardedHost !== undefined && !forwardedHost.split(",").every((entry) =>
      isLoopbackHost(entry.replace(/^[ \t]+|[ \t]+$/g, "")),
    ))
  )
    return false;

  for (const hop of forwarded) {
    const host = hop.get("host");
    const client = hop.get("for");
    const by = hop.get("by");
    if (
      (host !== undefined && !isLoopbackHost(host)) ||
      (client !== undefined && !loopbackPeer.test(client)) ||
      (by !== undefined && !loopbackPeer.test(by))
    )
      return false;
  }

  const client = inspectForwardedFor(
    peer,
    context.req.header("x-forwarded-for"),
    isTrustedProxy,
  );
  return (
    client.status === "absent" ||
    (client.status === "resolved" &&
      loopbackPeer.test(client.address) &&
      client.hops.every((hop) => loopbackPeer.test(hop)))
  );
}

const summaryFields = {
  nodeId: nodes.nodeId,
  workspaceId: nodes.workspaceId,
  ownerUserId: nodes.ownerUserId,
  ownerName: users.name,
  name: nodes.name,
  visibility: nodes.visibility,
  deploymentKind: nodes.deploymentKind,
  status: nodes.status,
  platformOs: nodes.platformOs,
  platformArch: nodes.platformArch,
  agents: nodes.agents,
  repoIds: nodes.repoIds,
  maxConcurrency: nodes.maxConcurrency,
  activeRunCount: nodes.activeRunCount,
  sessionEpoch: nodes.sessionEpoch,
  lastSeenAt: nodes.lastSeenAt,
  createdAt: nodes.createdAt,
  revokedAt: nodes.revokedAt,
};

function nodeSummaries(
  workspaceId: string,
  userId: string,
  manager: boolean,
  nodeId?: string,
) {
  return db
    .select(summaryFields)
    .from(nodes)
    .innerJoin(users, eq(users.id, nodes.ownerUserId))
    .where(
      and(
        eq(nodes.workspaceId, workspaceId),
        nodeId ? eq(nodes.nodeId, nodeId) : undefined,
        manager
          ? undefined
          : or(ne(nodes.visibility, "personal"), eq(nodes.ownerUserId, userId)),
      ),
    )
    .orderBy(asc(nodes.createdAt), asc(nodes.nodeId));
}

type NodeSummaryRow = Awaited<ReturnType<typeof nodeSummaries>>[number];
function summary(node: NodeSummaryRow, userId: string, manager: boolean) {
  return { ...node, canManage: manager || node.ownerUserId === userId };
}

export type RuntimeNodeSummary = ReturnType<typeof summary>;

async function managedNode(
  workspaceId: string,
  nodeId: string,
  userId: string,
  manager: boolean,
) {
  const [node] = await nodeSummaries(workspaceId, userId, true, nodeId);
  if (!node) throw new SchedulerError("NOT_FOUND");
  if (!manager && node.ownerUserId !== userId)
    throw new SchedulerError("FORBIDDEN", "Only the runtime owner or a workspace admin can manage this runtime");
  return node;
}

async function scopedRun(workspaceId: string, runId: string) {
  const [run] = await db
    .select({ nodeId: runs.nodeId })
    .from(runs)
    .where(and(eq(runs.workspaceId, workspaceId), eq(runs.runId, runId)));
  if (!run) throw new SchedulerError("NOT_FOUND");
  return run;
}

export function createOrbytRoutes(service: OrbytService) {
  const { store, scheduler, bus } = service;
  const isTrustedProxy = createTrustedProxyMatcher();
  const access = createMiddleware<OrbytEnvironment>(async (context, next) => {
    if (context.get("apiKey"))
      throw new SchedulerError(
        "FORBIDDEN",
        "Orbyt endpoints require a user session",
      );
    const workspaceId = context.req.param("workspaceId")!;
    const role = await workspaceRole(workspaceId, context.get("userId"));
    context.set("orbytRole", role);
    context.set("orbytManager", isWorkspaceManager(role));
    await next();
  });
  return new Hono<OrbytEnvironment>()
    .onError((error, context) => {
      if (error instanceof SchedulerError)
        return context.json(
          {
            code: error.code,
            message: error.detail ?? error.code,
            ...(error instanceof BlockedDependencyError
              ? { blockingTaskIds: error.blockingTaskIds }
              : {}),
          },
          schedulerStatus[error.code],
        );
      if (error instanceof ProtocolFrameError)
        return context.json(
          { code: error.code, message: "Invalid dispatch frame" },
          400,
        );
      if (error instanceof HTTPException) return httpExceptionResponse(error);
      console.error("Orbyt API request failed");
      return context.json(
        { code: "INTERNAL_ERROR", message: "Internal Server Error" },
        500,
      );
    })
    .route("/workspaces/:workspaceId/chat", createChatRoutes(service))
    .use("/workspaces/:workspaceId/*", access)
    .get("/workspaces/:workspaceId/runtimes", async (context) => {
      const userId = context.get("userId");
      const manager = context.get("orbytManager");
      const rows = await nodeSummaries(
        context.req.param("workspaceId"),
        userId,
        manager,
      );
      return context.json({
        runtimes: rows.map((node) => summary(node, userId, manager)),
      });
    })
    .get("/workspaces/:workspaceId/runtimes/stream", (context) => {
      const { workspaceId } = context.req.param();
      const userId = context.get("userId");
      context.header("Cache-Control", "no-cache, no-transform");
      context.header("X-Accel-Buffering", "no");
      return streamSSE(context, async (stream) => {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const pending = new Set<string>();
        let flushing = false;
        const flush = async () => {
          if (flushing || !pending.size || stream.aborted || stream.closed) return;
          flushing = true;
          try {
            while (pending.size && !stream.aborted && !stream.closed) {
              const batch = [...pending];
              pending.clear();
              const manager = isWorkspaceManager(
                await workspaceRole(workspaceId, userId),
              );
              for (const changedNodeId of batch) {
                const [node] = await nodeSummaries(
                  workspaceId,
                  userId,
                  manager,
                  changedNodeId,
                );
                if (node)
                  await stream.writeSSE({
                    event: "runtime_updated",
                    data: JSON.stringify(summary(node, userId, manager)),
                  });
              }
            }
          } catch {
            finish();
            return;
          } finally {
            flushing = false;
          }
          if (pending.size) void flush();
        };
        const unsubscribe = bus.subscribe(workspaceId, (nodeId) => {
          if (nodeId === null) {
            finish();
            return;
          }
          pending.add(nodeId);
          void flush();
        });
        stream.onAbort(finish);
        const heartbeat = setInterval(() => {
          void workspaceRole(workspaceId, userId).then(
            () => stream.write(": keepalive\n\n"),
            finish,
          );
        }, 15_000).unref();
        try {
          await stream.write(": connected\n\n");
          await done;
        } finally {
          unsubscribe();
          clearInterval(heartbeat);
          pending.clear();
        }
      });
    })
    .post(
      "/workspaces/:workspaceId/runtimes",
      validator("json", checked(createNode)),
      async (context) => {
        const { workspaceId } = context.req.param();
        const ownerUserId = context.get("userId");
        const manager = context.get("orbytManager");
        const input = context.req.valid("json");
        if (
          !manager &&
          (input.visibility === "team" || input.deploymentKind === "managed")
        )
          throw new SchedulerError("FORBIDDEN", "Workspace admin or owner permission is required to register team or managed runtimes");
        if (!await canUpdateWorkspaceTasks(workspaceId, context.get("orbytRole")))
          throw new SchedulerError("FORBIDDEN", "Task update permission is required to register runtimes");
        if (!canIssueRuntimeToken(context, isTrustedProxy))
          return context.json({
            code: "HTTPS_REQUIRED",
            message: "HTTPS is required to issue runtime node tokens across hosts",
          }, 403);
        const { tokenId, tokenHash, plaintextToken } = issueRuntimeNodeToken();
        const [created] = await db
          .insert(nodes)
          .values({ ...input, ownerUserId, workspaceId, tokenId, tokenHash })
          .returning({ nodeId: nodes.nodeId });
        const [node] = await nodeSummaries(
          workspaceId,
          ownerUserId,
          manager,
          created!.nodeId,
        );
        bus.publish(workspaceId, created!.nodeId);
        context.header("Cache-Control", "no-store");
        return context.json(
          { node: summary(node!, ownerUserId, manager), token: plaintextToken },
          201,
        );
      },
    )
    .post(
      "/workspaces/:workspaceId/runtimes/:nodeId/drain",
      async (context) => {
        const { workspaceId, nodeId } = context.req.param();
        const actor = context.get("userId");
        const manager = context.get("orbytManager");
        const node = await managedNode(workspaceId, nodeId, actor, manager);
        const { status, lastSeenAt, sessionEpoch, activeRunCount } =
          await scheduler.drainNode(nodeId);
        return context.json({
          node: summary(
            { ...node, status, lastSeenAt, sessionEpoch, activeRunCount },
            actor,
            manager,
          ),
        });
      },
    )
    .post(
      "/workspaces/:workspaceId/runtimes/:nodeId/resume",
      async (context) => {
        const { workspaceId, nodeId } = context.req.param();
        const actor = context.get("userId");
        const manager = context.get("orbytManager");
        const node = await managedNode(workspaceId, nodeId, actor, manager);
        const { status, lastSeenAt, sessionEpoch, activeRunCount } =
          await scheduler.resumeNode(nodeId);
        return context.json({
          node: summary(
            { ...node, status, lastSeenAt, sessionEpoch, activeRunCount },
            actor,
            manager,
          ),
        });
      },
    )
    .post(
      "/workspaces/:workspaceId/runtimes/:nodeId/revoke",
      async (context) => {
        const { workspaceId, nodeId } = context.req.param();
        const actor = context.get("userId");
        const manager = context.get("orbytManager");
        const node = await managedNode(workspaceId, nodeId, actor, manager);
        const { status, lastSeenAt, sessionEpoch, activeRunCount, revokedAt } =
          await scheduler.revokeNode(nodeId);
        return context.json({
          node: summary(
            {
              ...node,
              status,
              lastSeenAt,
              sessionEpoch,
              activeRunCount,
              revokedAt,
            },
            actor,
            manager,
          ),
        });
      },
    )
    .post(
      "/workspaces/:workspaceId/runs/dispatch",
      validator("json", checked(dispatch)),
      async (context) => {
        const { workspaceId } = context.req.param();
        if (!await canUpdateWorkspaceTasks(workspaceId, context.get("orbytRole")))
          throw new SchedulerError("FORBIDDEN", "Task update permission is required to dispatch runs");
        const { nodeId, ...input } = context.req.valid("json");
        const [task] = await db
          .select({ projectId: tasks.projectId })
          .from(tasks)
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              eq(tasks.id, input.taskId),
              eq(projects.workspaceId, workspaceId),
            ),
          );
        const [node] = await db
          .select({ nodeId: nodes.nodeId })
          .from(nodes)
          .where(
            and(eq(nodes.workspaceId, workspaceId), eq(nodes.nodeId, nodeId)),
          );
        if (!task || !node) throw new SchedulerError("NOT_FOUND");
        const result = await scheduler.dispatchRun({
          nodeId,
          actorUserId: context.get("userId"),
          snapshot: {
            ...input,
            projectId: task.projectId,
            runId: randomUUID(),
          },
        });
        bus.publish(workspaceId, nodeId);
        return context.json(result, 201);
      },
    )
    .get(
      "/workspaces/:workspaceId/runs/:runId",
      validator("query", checked(sequence)),
      async (context) => {
        const { workspaceId, runId } = context.req.param();
        return context.json(
          await store.readRun(
            workspaceId,
            runId,
            context.get("userId"),
            context.req.valid("query").afterSeq ?? 0,
          ),
        );
      },
    )
    .post(
      "/workspaces/:workspaceId/runs/:runId/cancel",
      validator("json", checked(cancel)),
      async (context) => {
        const { workspaceId, runId } = context.req.param();
        await scopedRun(workspaceId, runId);
        await scheduler.cancelRun(
          runId,
          context.get("userId"),
          context.req.valid("json").reason,
        );
        return context.json({ ok: true });
      },
    )
    .post(
      "/workspaces/:workspaceId/runs/:runId/release",
      validator("json", checked(release)),
      async (context) => {
        const { workspaceId, runId } = context.req.param();
        const { nodeId } = await scopedRun(workspaceId, runId);
        const run = await scheduler.releaseRunLock(
          runId,
          context.get("userId"),
          context.req.valid("json").reason,
        );
        if (nodeId) bus.publish(workspaceId, nodeId);
        return context.json({ run });
      },
    )
    .get(
      "/workspaces/:workspaceId/projects/:projectId/binding",
      async (context) => {
        const { workspaceId, projectId } = context.req.param();
        const [project] = await db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, projectId),
              eq(projects.workspaceId, workspaceId),
            ),
          );
        if (!project) throw new SchedulerError("NOT_FOUND");
        await assertProjectVisible(context.get("userId"), projectId);
        const [binding] = await db
          .select()
          .from(bindings)
          .where(
            and(
              eq(bindings.workspaceId, workspaceId),
              eq(bindings.projectId, projectId),
            ),
          );
        return context.json({ binding: binding ?? null });
      },
    )
    .put(
      "/workspaces/:workspaceId/projects/:projectId/binding",
      validator("json", checked(bindingInput)),
      async (context) => {
        const { workspaceId, projectId } = context.req.param();
        const userId = context.get("userId");
        const input = context.req.valid("json");
        const binding = await db.transaction(async (tx) => {
          const [project] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                eq(projects.id, projectId),
                eq(projects.workspaceId, workspaceId),
              ),
            )
            .for("no key update");
          if (!project) throw new SchedulerError("NOT_FOUND");
          await assertProjectVisible(userId, projectId, tx);
          const role = await workspaceRole(workspaceId, userId, tx);
          if (
            !isWorkspaceManager(role) &&
            !(await roleHasWorkspacePermission(
              workspaceId,
              role,
              { project: ["update"] },
              tx,
            ))
          ) {
            throw new SchedulerError("FORBIDDEN");
          }
          const ids = new Set([
            input.readyColumnId,
            input.inProgressColumnId,
            input.inReviewColumnId,
            input.doneColumnId,
          ]);
          if (input.blockedColumnId) ids.add(input.blockedColumnId);
          const valid = await tx
            .select({ id: columns.id })
            .from(columns)
            .where(
              and(
                eq(columns.projectId, projectId),
                inArray(columns.id, [...ids]),
              ),
            )
            .orderBy(asc(columns.id))
            .for("key share");
          if (valid.length !== ids.size)
            throw new HTTPException(400, {
              message: "Binding columns must belong to the project",
            });
          const values = {
            ...input,
            repoUrl: input.repoUrl ?? null,
            baseBranch: input.baseBranch ?? "main",
            blockedColumnId: input.blockedColumnId ?? null,
          };
          const [saved] = await tx
            .insert(bindings)
            .values({ workspaceId, projectId, ...values })
            .onConflictDoUpdate({ target: bindings.projectId, set: values })
            .returning();
          return saved!;
        });
        return context.json({ binding });
      },
    );
}
