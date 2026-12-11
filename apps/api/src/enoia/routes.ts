import { bodyLimit } from "hono/body-limit";
import { uploadRuntimeArtifact } from "./v2-runtime-artifacts";
import { randomUUID } from "node:crypto";
import type { HttpBindings, Http2Bindings } from "@hono/node-server";
import { GitAdapterError, parseGitHubRepoUrl } from "@enoia/git-adapter";
import {
  ProtocolFrameError,
  cancelReasonSchema,
  runSnapshotSchema,
} from "@enoia/protocol";
import {
  SchedulerError,
  issueRuntimeNodeToken,
  type SchedulerErrorCode,
} from "@enoia/runtime-scheduler";
import { and, asc, eq, ne, or } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { validator } from "hono/validator";
import { z } from "zod";
import { roleSchema, roleTemplateRollbackSchema, roleTemplateUpdateSchema, roleToolConstraints, workflowIdSchema, workflowUpdateSchema } from "@enoia/workflow-engine";
import type { ApiEnvironment } from "../api-environment";
import db from "../database";
import {
  projectEnoiaBindingsTable as bindings,
  runtimeNodesTable as nodes,
  ticketRunsTable as runs,
} from "../database/enoia-schema";
import {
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
import {
  assertProjectActive,
  assertProjectVisible,
  canUpdateWorkspaceTasks,
  ExecutionError,
  isWorkspaceManager,
  workspaceRole,
} from "./access";
import { BlockedDependencyError } from "./guards";
import type { EnoiaService } from "./service";
import { createChatRoutes } from "./chat-routes";
import { ChatRouteError } from "./chat-access";
import { gitTarget } from "./delivery-service";
import { publicRun } from "./pg-store";
import { buildDispatchSnapshot, resolveDispatchBase } from "./run-dispatch";
import { bindingInput, checkBindingProject, publicBinding, publicBindingFields, saveBinding, testGitInput } from "./project-binding";
import { authorizeWorkflowScope, listRoleTemplates, readWorkflowView, saveProjectWorkflow, saveRoleTemplate } from "./workflow-settings";
import { isWriteRequest, workflowRequestActor } from "./workflow-actor";
import { readTaskWorkflow } from "./workflow-router";
import { approveAcceptance, approveAcceptanceSchema, rejectAcceptance, rejectAcceptanceSchema } from "./acceptance-service";
import { v2Routes } from "./v2-routes";
import { assertLegacyWriterAllowedTx } from "./v2-project-writer";
import { readAcceptance } from "./acceptance-view";

const id = workflowIdSchema;
const createNode = z.strictObject({
  name: z.string().trim().min(1).max(150),
  visibility: z.enum(["team", "personal", "shared"]),
  deploymentKind: z.enum(["managed", "local"]),
});
const legacyDispatch = runSnapshotSchema
  .omit({ runId: true, projectId: true, fence: true, taskKey: true, baseBranch: true, skillDigest: true,
    templateSource: true, templateVersion: true, templateRevisionId: true,
    permissionMode: true, testCommand: true, deliveryEnabled: true, candidateId: true, candidateCommit: true,
    candidateBundleSha256: true, sourceRunId: true, heterogeneousFallback: true })
  .extend({ nodeId: id });
const dispatch = z.union([z.strictObject({ taskId: id, nodeId: id, role: runSnapshotSchema.shape.role, agent: id.optional(),
  baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i).optional(), allowedPathsHint: z.array(id).max(128).optional(),
  testCommand: runSnapshotSchema.shape.testCommand, timeoutSec: runSnapshotSchema.shape.timeoutSec.optional(),
  expectedCandidateId: id.optional() }).refine(input => input.expectedCandidateId === undefined || input.role === "reviewer" || input.role === "qa"), legacyDispatch]);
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
const pageLimit = (maximum: number) => z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.int().max(maximum)).optional();
const eventPage = sequence.extend({ limit: pageLimit(250) });
const runsPage = z.object({ limit: pageLimit(100), cursor: z.string().regex(/^[\w-]{1,512}$/).optional() });
const cursorSchema = z.tuple([z.iso.datetime({ precision: 6 }), id]);

function parseRunCursor(value: string | undefined) {
  if (!value) return undefined;
  try {
    const [timestamp, runId] = cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString()));
    return { createdAt: timestamp, runId };
  } catch { throw new ExecutionError(400, "INVALID_CURSOR"); }
}

const checked =
  <Output, Input>(schema: z.ZodType<Output, Input>) =>
  (value: unknown) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new HTTPException(400, { message: "Invalid Enoia request" });
    return parsed.data;
  };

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

type EnoiaEnvironment = {
  Bindings: HttpBindings | Http2Bindings;
  Variables: ApiEnvironment["Variables"] & { enoiaManager: boolean; enoiaRole: string; runtimeNodeId: string };
};

function executionError(error: Error, context: Context) {
  if (error instanceof BlockedDependencyError) return context.json({ code: error.responseCode,
    message: error.detail ?? error.code, blockingTaskIds: error.blockingTaskIds }, 409);
  if (error instanceof SchedulerError) return context.json({ code: error.code, message: error.detail ?? error.code }, schedulerStatus[error.code]);
  if (error instanceof ExecutionError || error instanceof ChatRouteError) return context.json({ code: error.code, message: error.message }, error.status);
  if (error instanceof GitAdapterError) {
    const status = error.code === "GIT_KEY_UNAVAILABLE" ? 503 : error.code === "GIT_ACCESS_DENIED" ? 403 :
      ["GIT_PROVIDER_FAILED", "GIT_DESTINATION_FORBIDDEN", "GIT_CREDENTIAL_DECRYPT_FAILED"].includes(error.code) ? 502 : 400;
    return context.json({ code: error.code, message: error.message }, status);
  }
  if (error instanceof ProtocolFrameError) return context.json({ code: error.code, message: "Invalid dispatch frame" }, 400);
  if (error instanceof HTTPException) return httpExceptionResponse(error);
  console.error("Enoia API request failed");
  return context.json({ code: "INTERNAL_ERROR", message: "Internal Server Error" }, 500);
}

export const enoiaV2Routes = new Hono<EnoiaEnvironment>()
  .onError(executionError)
  .route("/", v2Routes);

export function createRuntimeArtifactRoutes(service: EnoiaService) {
  const trusted = createTrustedProxyMatcher();
  return new Hono<EnoiaEnvironment>()
    .onError(executionError)
    .post("/attempts/:attemptId/artifacts", async (c,next)=>{
      const auth=await service.scheduler.authenticateHandshake(c.req.header("authorization"));
      if(!canIssueRuntimeToken(c,trusted)) throw new ExecutionError(403,"HTTPS_REQUIRED");
      if(c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json") return c.json({code:"INVALID_CONTENT_TYPE"},415);
      c.set("runtimeNodeId",auth.nodeId);
      await next();
    },bodyLimit({maxSize:8*1024*1024,onError:c=>c.json({code:"PAYLOAD_TOO_LARGE"},413)}),async c=>{
      let raw:unknown;
      try { raw=await c.req.json(); } catch { throw new ExecutionError(400,"INVALID_JSON"); }
      return c.json(await uploadRuntimeArtifact(c.get("runtimeNodeId"),c.req.param("attemptId"),raw,
        (id,epoch)=>service.schedulerV2.isSessionActive(id,epoch)));
    });
}

export function createRuntimeBundleRoutes(service: EnoiaService) {
  const trusted = createTrustedProxyMatcher();
  return new Hono<EnoiaEnvironment>().onError(executionError).post("/runs/:runId/bundle", async context => {
    const auth = await service.scheduler.authenticateHandshake(context.req.header("authorization"));
    if (!canIssueRuntimeToken(context, trusted)) throw new ExecutionError(403, "HTTPS_REQUIRED");
    return context.json(await service.delivery.upload(checked(id)(context.req.param("runId")), context.req.raw, auth), 201);
  }).get("/runs/:runId/candidate-bundle", async context => {
    const auth = await service.scheduler.authenticateHandshake(context.req.header("authorization"));
    if (!canIssueRuntimeToken(context, trusted)) throw new ExecutionError(403, "HTTPS_REQUIRED");
    const bytes = await service.delivery.downloadCandidate(checked(id)(context.req.param("runId")), context.req.raw, auth,
      epoch => service.scheduler.isSessionActive(auth.nodeId, epoch));
    return new Response(new Uint8Array(bytes), { headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length),
      "cache-control": "no-store", "x-enoia-bundle-sha256": context.req.header("x-enoia-bundle-sha256")! } });
  });
}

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
  context: Context<EnoiaEnvironment>,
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

export function createEnoiaV1Routes(service: EnoiaService) {
  const { store, scheduler, bus, delivery } = service;
  const isTrustedProxy = createTrustedProxyMatcher();
  const access = createMiddleware<EnoiaEnvironment>(async (context, next) => {
    if (isWriteRequest(context.req.method) && workflowRequestActor(context).kind !== "human")
      throw new ExecutionError(403, "HUMAN_SESSION_REQUIRED");
    if (context.get("apiKey"))
      throw new SchedulerError(
        "FORBIDDEN",
        "Enoia endpoints require a user session",
      );
    const workspaceId = checked(id)(context.req.param("workspaceId"));
    const role = await workspaceRole(workspaceId, context.get("userId"));
    context.set("enoiaRole", role);
    context.set("enoiaManager", isWorkspaceManager(role));
    await next();
  });
  const settingsActor = (context: Context<EnoiaEnvironment>) => ({
    workspaceId: checked(id)(context.req.param("workspaceId")), userId: context.get("userId"),
  });
  const validatePathIds = createMiddleware<EnoiaEnvironment>(async (context, next) => {
    for (const value of Object.values(context.req.param())) checked(id)(value);
    await next();
  });
  const acceptanceActor = (context: Context<EnoiaEnvironment>) => ({ ...settingsActor(context), taskId: checked(id)(context.req.param("taskId")) });
  const requireHuman = createMiddleware<EnoiaEnvironment>(async (context, next) => {
    if (workflowRequestActor(context).kind !== "human") throw new ExecutionError(403, "HUMAN_SESSION_REQUIRED");
    await next();
  });
  return new Hono<EnoiaEnvironment>()
    .onError(executionError)
    .get("/workspaces/:workspaceId/tasks/:taskId/acceptance", async context => {
      if (context.get("apiKey")) throw new SchedulerError("FORBIDDEN");
      return context.json(await readAcceptance({ ...acceptanceActor(context), interactive: workflowRequestActor(context).kind === "human" }));
    })
    .post("/workspaces/:workspaceId/tasks/:taskId/acceptance/approve", requireHuman, validator("json", checked(approveAcceptanceSchema)), async context =>
      context.json(await approveAcceptance(service, acceptanceActor(context), context.req.valid("json"))))
    .post("/workspaces/:workspaceId/tasks/:taskId/acceptance/reject", requireHuman, validator("json", checked(rejectAcceptanceSchema)), async context =>
      context.json(await rejectAcceptance(service, acceptanceActor(context), context.req.valid("json"))))
    .route("/workspaces/:workspaceId/chat", createChatRoutes(service))
    .use("/workspaces/:workspaceId/*", access)
    .use("/workspaces/:workspaceId/projects/:projectId/*", validatePathIds)
    .use("/workspaces/:workspaceId/runtimes/:nodeId/*", validatePathIds)
    .use("/workspaces/:workspaceId/runs/:runId/*", validatePathIds)
    .use("/workspaces/:workspaceId/tasks/:taskId/*", validatePathIds)
    .get("/workspaces/:workspaceId/runtimes", async (context) => {
      const userId = context.get("userId");
      const manager = context.get("enoiaManager");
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
      context.header("X-Accel-Buffering", "no");
      const response = streamSSE(context, async (stream) => {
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
      context.header("Cache-Control", "no-cache, no-transform");
      response.headers.set("Cache-Control", "no-cache, no-transform");
      return response;
    })
    .post(
      "/workspaces/:workspaceId/runtimes",
      validator("json", checked(createNode)),
      async (context) => {
        const { workspaceId } = context.req.param();
        const ownerUserId = context.get("userId");
        const manager = context.get("enoiaManager");
        const input = context.req.valid("json");
        if (
          !manager &&
          (input.visibility === "team" || input.deploymentKind === "managed")
        )
          throw new SchedulerError("FORBIDDEN", "Workspace admin or owner permission is required to register team or managed runtimes");
        if (!await canUpdateWorkspaceTasks(workspaceId, context.get("enoiaRole")))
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
        const manager = context.get("enoiaManager");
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
        const manager = context.get("enoiaManager");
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
        const manager = context.get("enoiaManager");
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
        if (!await canUpdateWorkspaceTasks(workspaceId, context.get("enoiaRole")))
          throw new SchedulerError("FORBIDDEN", "Task update permission is required to dispatch runs");
        const { nodeId, ...input } = context.req.valid("json");
        if ("testCommand" in input && input.testCommand && !roleToolConstraints(input.role).allowTestCommand)
          throw new ExecutionError(400, "REVIEWER_TEST_COMMAND_FORBIDDEN");
        const [task] = await db
          .select({ id: tasks.id, projectId: tasks.projectId, columnId: tasks.columnId, title: tasks.title, description: tasks.description,
            number: tasks.number, projectArchivedAt: projects.archivedAt })
          .from(tasks)
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              eq(tasks.id, input.taskId),
              eq(projects.workspaceId, workspaceId),
            ),
          );
        const [node] = await db
          .select({ nodeId: nodes.nodeId, agents: nodes.agents, visibility: nodes.visibility, ownerUserId: nodes.ownerUserId })
          .from(nodes)
          .where(
            and(eq(nodes.workspaceId, workspaceId), eq(nodes.nodeId, nodeId)),
          );
        if (!task || !node) throw new SchedulerError("NOT_FOUND");
        const actorUserId = context.get("userId");
        await assertProjectVisible(actorUserId, task.projectId);
        assertProjectActive(task.projectArchivedAt);
        if (node.visibility === "personal" && node.ownerUserId !== actorUserId) throw new SchedulerError("FORBIDDEN");
        await db.transaction(tx => assertLegacyWriterAllowedTx(tx, workspaceId, task.projectId));
        const runId = randomUUID();
        const expectedCandidateId = "expectedCandidateId" in input ? input.expectedCandidateId : undefined;
        const [binding] = "promptBundle" in input ? [] : await db.select().from(bindings).where(eq(bindings.projectId, task.projectId));
        const prepare = async () => {
          if ("promptBundle" in input) return { ...input, projectId: task.projectId, runId, permissionMode: "deny" as const };
          if (!binding) {
            if (expectedCandidateId !== undefined) throw new ExecutionError(409, "STALE_CANDIDATE");
            throw new SchedulerError("INVALID_STATE", "Project repository binding required");
          }
          return buildDispatchSnapshot(db, binding, task, { ...input, runId, nodeAgents: node.agents,
            baseCommit: roleToolConstraints(input.role).readOnly ? undefined : input.baseCommit ?? await resolveDispatchBase(service, binding) });
        };
        const snapshot = await prepare();
        const result = await scheduler.dispatchRun({
          nodeId,
          actorUserId, snapshot, expectedCandidateId, ...(binding ? { bindingRevision: binding.updatedAt.getTime() } : {}),
        });
        bus.publish(workspaceId, nodeId);
        const run = publicRun(result.run);
        return context.json({ run, snapshot: { ...run.snapshot, fence: run.fence } }, 201);
      },
    )
    .get("/workspaces/:workspaceId/tasks/:taskId/workflow-state", async context => {
      const { workspaceId, taskId } = context.req.param();
      return context.json(await readTaskWorkflow(workspaceId, checked(id)(taskId), context.get("userId")));
    })
    .get("/workspaces/:workspaceId/tasks/:taskId/runs", validator("query", checked(runsPage)), async context => {
      const { workspaceId, taskId } = context.req.param();
      const { limit, cursor } = context.req.valid("query");
      const { runs, next } = await store.listTaskRuns(workspaceId, taskId, context.get("userId"), limit ?? 25, parseRunCursor(cursor));
      return context.json({ runs, hasMore: next !== null, nextCursor: next ? Buffer.from(JSON.stringify(next)).toString("base64url") : null });
    })
    .get("/workspaces/:workspaceId/runs/:runId/events", validator("query", checked(eventPage)), async context => {
      const { workspaceId, runId } = context.req.param();
      const { afterSeq = 0, limit = 100 } = context.req.valid("query");
      const result = await store.readRun(workspaceId, runId, context.get("userId"), afterSeq, limit);
      return context.json({ events: result.events, lastAckedSeq: result.run.lastAckedSeq,
        hasMore: (result.events.at(-1)?.seq ?? afterSeq) < result.run.lastAckedSeq, runStatus: result.run.status });
    })
    .get("/workspaces/:workspaceId/runs/:runId/stream", validator("query", checked(sequence)), async context => {
      const { workspaceId, runId } = context.req.param();
      const userId = context.get("userId");
      const afterSeq = context.req.valid("query").afterSeq ?? 0;
      const lastId = context.req.header("last-event-id");
      let cursor = Math.max(afterSeq, lastId === undefined ? 0 : checked(sequence)({ afterSeq: lastId }).afterSeq ?? 0);
      const options = { requireActiveProject: true };
      await store.readRun(workspaceId, runId, userId, cursor, 0, options);
      context.header("X-Accel-Buffering", "no");
      const response = streamSSE(context, async stream => {
        let dirty = true;
        let stopped = false;
        let wake: (() => void) | undefined;
        let state = "";
        const notify = () => { dirty = true; wake?.(); };
        const finish = () => { stopped = true; wake?.(); };
        const unsubscribe = bus.subscribeRuns(workspaceId, change => change === null ? finish() : notify());
        const heartbeat = setInterval(notify, 15_000).unref();
        stream.onAbort(finish);
        try {
          while (!stopped && !stream.aborted) {
            if (!dirty) await new Promise<void>(resolve => { wake = resolve; });
            wake = undefined;
            if (stopped || stream.aborted) break;
            dirty = false;
            await workspaceRole(workspaceId, userId);
            const next = await store.readRun(workspaceId, runId, userId, cursor, 100, options);
            for (const event of next.events) {
              await stream.writeSSE({ id: String(event.seq), event: "run_event", data: JSON.stringify(event) });
              cursor = event.seq;
            }
            if (next.events.length > 0 && cursor < next.run.lastAckedSeq) { dirty = true; continue; }
            const current = JSON.stringify({ run: next.run, delivery: next.delivery });
            if (current !== state) {
              state = current;
              await stream.writeSSE({ event: "run_state", data: current });
            } else if (!next.events.length) await stream.write(": keepalive\n\n");
          }
        } catch (error) {
          if (!(error instanceof SchedulerError || error instanceof ExecutionError) && !stream.aborted) console.error("Enoia run stream failed");
        } finally { unsubscribe(); clearInterval(heartbeat); }
      });
      context.header("Cache-Control", "no-cache, no-transform");
      response.headers.set("Cache-Control", "no-cache, no-transform");
      return response;
    })
    .post("/workspaces/:workspaceId/runs/:runId/retry-delivery", async context => {
      const { workspaceId, runId } = context.req.param();
      return context.json({ delivery: await delivery.retry(workspaceId, runId, context.get("userId")) });
    })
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
        const userId = context.get("userId");
        await scheduler.releaseRunLock(
          runId,
          userId,
          context.req.valid("json").reason,
        );
        if (nodeId) bus.publish(workspaceId, nodeId);
        const { run } = await store.readRun(workspaceId, runId, userId, 0, 0);
        return context.json({ run });
      },
    )
    .get(
      "/workspaces/:workspaceId/projects/:projectId/binding",
      async (context) => {
        const { workspaceId, projectId } = context.req.param();
        await checkBindingProject(workspaceId, projectId, context.get("userId"), context.get("enoiaRole"));
        const [binding] = await db
          .select(publicBindingFields)
          .from(bindings)
          .where(
            and(
              eq(bindings.workspaceId, workspaceId),
              eq(bindings.projectId, projectId),
            ),
          );
        return context.json({ binding: binding ? { ...binding, ...publicBinding(binding) } : null });
      },
    )
    .put(
      "/workspaces/:workspaceId/projects/:projectId/binding",
      validator("json", checked(bindingInput)),
      async (context) => {
        const { workspaceId, projectId } = context.req.param();
        return context.json({ binding: await saveBinding(workspaceId, projectId, context.get("userId"), context.req.valid("json")) });
      },
    )
    .get("/workspaces/:workspaceId/projects/:projectId/workflow", async context => {
      const actor = settingsActor(context);
      const { projectId } = context.req.param();
      await authorizeWorkflowScope(actor, projectId);
      return context.json(await readWorkflowView(db, actor.workspaceId, projectId));
    })
    .put("/workspaces/:workspaceId/projects/:projectId/workflow", validator("json", checked(workflowUpdateSchema)), async context => {
      const actor = settingsActor(context);
      const { projectId } = context.req.param();
      const input = context.req.valid("json");
      return context.json({ workflow: await db.transaction(tx => saveProjectWorkflow(tx, actor, projectId, input)) });
    })
    .get("/workspaces/:workspaceId/role-templates", async context => {
      const actor = settingsActor(context);
      await authorizeWorkflowScope(actor, null);
      return context.json({ templates: await listRoleTemplates(db, { workspaceId: actor.workspaceId, projectId: null }) });
    })
    .put("/workspaces/:workspaceId/role-templates/:role", validator("json", checked(roleTemplateUpdateSchema)), async context => {
      const actor = settingsActor(context);
      const role = checked(roleSchema)(context.req.param("role"));
      const input = context.req.valid("json");
      return context.json({ revision: await db.transaction(tx => saveRoleTemplate(tx, actor, null, role, input)) });
    })
    .post("/workspaces/:workspaceId/role-templates/:role/rollback", validator("json", checked(roleTemplateRollbackSchema)), async context => {
      const actor = settingsActor(context);
      const role = checked(roleSchema)(context.req.param("role"));
      const input = context.req.valid("json");
      return context.json({ revision: await db.transaction(tx => saveRoleTemplate(tx, actor, null, role, input)) });
    })
    .get("/workspaces/:workspaceId/projects/:projectId/role-templates", async context => {
      const actor = settingsActor(context);
      const { projectId } = context.req.param();
      await authorizeWorkflowScope(actor, projectId);
      return context.json({ templates: await listRoleTemplates(db, { workspaceId: actor.workspaceId, projectId }) });
    })
    .put("/workspaces/:workspaceId/projects/:projectId/role-templates/:role", validator("json", checked(roleTemplateUpdateSchema)), async context => {
      const actor = settingsActor(context);
      const { projectId } = context.req.param();
      const role = checked(roleSchema)(context.req.param("role"));
      const input = context.req.valid("json");
      return context.json({ revision: await db.transaction(tx => saveRoleTemplate(tx, actor, projectId, role, input)) });
    })
    .post("/workspaces/:workspaceId/projects/:projectId/role-templates/:role/rollback", validator("json", checked(roleTemplateRollbackSchema)), async context => {
      const actor = settingsActor(context);
      const { projectId } = context.req.param();
      const role = checked(roleSchema)(context.req.param("role"));
      const input = context.req.valid("json");
      return context.json({ revision: await db.transaction(tx => saveRoleTemplate(tx, actor, projectId, role, input)) });
    })
    .post("/workspaces/:workspaceId/projects/:projectId/binding/test-git", validator("json", checked(testGitInput)), async context => {
      const { workspaceId, projectId } = context.req.param();
      await checkBindingProject(workspaceId, projectId, context.get("userId"), context.get("enoiaRole"), true);
      const input = context.req.valid("json");
      const [binding] = await db.select().from(bindings).where(eq(bindings.projectId, projectId));
      if (!binding && (!input.repoUrl || !input.gitAuthToken)) throw new SchedulerError("NOT_FOUND");
      if (input.repoUrl && !input.gitAuthToken && binding?.gitCredentialCiphertext &&
        parseGitHubRepoUrl(input.repoUrl).normalizedRepoUrl !== binding.repoUrl)
        throw new ExecutionError(400, "GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE");
      const target = gitTarget({ ...binding, workspaceId, projectId, repoUrl: input.repoUrl ?? binding?.repoUrl ?? null,
        baseBranch: input.baseBranch ?? binding?.baseBranch ?? "main", gitAuthMode: input.gitAuthMode ?? binding?.gitAuthMode ?? "pat",
        gitCredentialKeyId: binding?.gitCredentialKeyId ?? null, gitCredentialNonce: binding?.gitCredentialNonce ?? null,
        gitCredentialTag: binding?.gitCredentialTag ?? null, gitCredentialCiphertext: binding?.gitCredentialCiphertext ?? null,
        gitCredentialMask: binding?.gitCredentialMask ?? null }, input.gitAuthToken);
      await delivery.adapter.verifyAccess(target);
      return context.json({ ok: true as const, repoUrl: target.repoUrl, baseBranch: target.baseBranch });
    });
}
