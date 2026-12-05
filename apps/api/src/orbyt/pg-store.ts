import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lte, max, sql } from "drizzle-orm";
import {
  processExitTimestampSchema,
  runEventSchema,
  runSnapshotSchema,
  terminalDataSchema,
  type ResumeRun,
  type TerminalOutcome,
} from "@orbyt/protocol";
import {
  SchedulerError,
  type DispatchRequest,
  type NodeCapabilities,
  type NodeSession,
  type RunEventRecord,
  type RunFence,
  type RunReleaseEvidence,
  type RuntimeNodeRecord,
  type RuntimeSchedulerStore,
  type TicketRunRecord,
} from "@orbyt/runtime-scheduler";
import { z } from "zod";
import db from "../database";
import {
  runtimeNodesTable as nodes,
  ticketRunsTable as runs,
  runEventsTable as events,
  projectOrbytBindingsTable as bindings,
  type TicketRun,
  type RunEvent,
} from "../database/orbyt-schema";
import {
  columnTable as columns,
  projectTable as projects,
  taskTable as tasks,
} from "../database/schema";
import {
  assertProjectVisible,
  canUpdateWorkspaceTasks,
  isWorkspaceManager,
  workspaceRole,
} from "./access";
import {
  assertTaskDependenciesSatisfied,
  type OrbytTransaction,
} from "./guards";

const queuedSnapshot = runSnapshotSchema.omit({ fence: true });
const releaseEvidence = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("human"),
    actorUserId: z.string(),
    reason: z.string(),
  }),
  z.object({
    source: z.enum(["daemon_event", "daemon_resume"]),
    processTreeExitedAt: processExitTimestampSchema,
  }),
  z.object({ source: z.literal("not_started") }),
]);
const eventPayload = z.object({
  data: z.record(z.string(), z.json()),
  truncated: z.boolean().optional(),
});

function runRecord({ resultSummary: _resultSummary, ...row }: TicketRun) {
  return {
    ...row,
    snapshot:
      row.fence === 0
        ? queuedSnapshot.parse(row.snapshot)
        : runSnapshotSchema.parse(row.snapshot),
    releaseEvidence: releaseEvidence.nullable().parse(row.releaseEvidence),
  } satisfies TicketRunRecord;
}

function eventRecord(
  row: RunEvent,
): Omit<RunEventRecord, "data"> & { data: Record<string, unknown> } {
  return {
    ...runEventSchema.parse({
      runId: row.runId,
      seq: row.seq,
      fence: row.fence,
      kind: row.kind,
      ...eventPayload.parse(row.payload),
    }),
    payloadHash: row.payloadHash,
    createdAt: row.createdAt,
  };
}

function isTaskLockConflict(error: unknown) {
  const postgres = error instanceof Error && error.cause ? error.cause : error;
  return (
    typeof postgres === "object" &&
    postgres !== null &&
    "code" in postgres &&
    postgres.code === "23505" &&
    "constraint" in postgres &&
    postgres.constraint === "ticket_runs_unreleased_task_unique"
  );
}

const unreleased = isNull(runs.releasedAt);
const matchedFence = ({ runId, fence }: RunFence) =>
  and(eq(runs.runId, runId), eq(runs.fence, fence));

export class PgRuntimeSchedulerStore implements RuntimeSchedulerStore {
  constructor(
    private readonly database = db,
    private readonly nodeChanged?: (
      workspaceId: string,
      nodeId: string,
    ) => void,
  ) {}

  async findNodeByTokenId(tokenId: string) {
    const [node] = await this.database
      .select()
      .from(nodes)
      .where(eq(nodes.tokenId, tokenId));
    return node ?? null;
  }

  async getNode(nodeId: string) {
    const [node] = await this.database
      .select()
      .from(nodes)
      .where(eq(nodes.nodeId, nodeId));
    return node ?? null;
  }

  private async lockNode(tx: OrbytTransaction, nodeId: string) {
    const [node] = await tx
      .select()
      .from(nodes)
      .where(eq(nodes.nodeId, nodeId))
      .for("update");
    if (!node) throw new SchedulerError("NOT_FOUND");
    return node;
  }

  private assertSession(node: RuntimeNodeRecord, session: NodeSession) {
    if (
      node.sessionEpoch !== session.sessionEpoch ||
      node.nodeId !== session.nodeId
    )
      throw new SchedulerError("CONFLICT_STALE_EPOCH");
    if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
    if (node.status === "offline") throw new SchedulerError("NODE_OFFLINE");
  }

  private async lockRun(tx: OrbytTransaction, runId: string) {
    const [run] = await tx
      .select()
      .from(runs)
      .where(eq(runs.runId, runId))
      .for("update");
    if (!run) throw new SchedulerError("NOT_FOUND");
    return run;
  }

  private async lockTask(tx: OrbytTransaction, taskId: string) {
    const [task] = await tx
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .for("update");
    if (!task) throw new SchedulerError("NOT_FOUND");
    return task;
  }

  private async binding(tx: OrbytTransaction, projectId: string) {
    const [binding] = await tx
      .select()
      .from(bindings)
      .where(eq(bindings.projectId, projectId))
      .for("share");
    return binding;
  }

  private async assertDispatchable(
    tx: OrbytTransaction,
    request: DispatchRequest,
    node: RuntimeNodeRecord,
    lockProject: boolean,
  ) {
    const { taskId, projectId, repoId } = request.snapshot;
    const projectQuery = tx
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.id, projectId),
          eq(projects.workspaceId, node.workspaceId),
        ),
      );
    const [project] = await (lockProject
      ? projectQuery.for("key share")
      : projectQuery);
    const task = await this.lockTask(tx, taskId);
    if (!project || task.projectId !== projectId)
      throw new SchedulerError("NOT_FOUND");
    const role = await workspaceRole(node.workspaceId, request.actorUserId, tx);
    if (!await canUpdateWorkspaceTasks(node.workspaceId, role, tx))
      throw new SchedulerError("FORBIDDEN", "Task update permission is required to dispatch runs");
    await assertProjectVisible(request.actorUserId, projectId, tx);
    if (
      node.visibility === "personal" &&
      node.ownerUserId !== request.actorUserId
    )
      throw new SchedulerError("FORBIDDEN");
    const binding = await this.binding(tx, projectId);
    await assertTaskDependenciesSatisfied(tx, taskId);
    const [current] =
      !binding && task.columnId
        ? await tx
            .select({ isFinal: columns.isFinal })
            .from(columns)
            .where(
              and(
                eq(columns.id, task.columnId),
                eq(columns.projectId, projectId),
              ),
            )
        : [];
    if (
      project.archivedAt ||
      task.status === "archived" ||
      current?.isFinal ||
      (binding && task.columnId !== binding.readyColumnId)
    ) {
      if (lockProject) {
        const [locked] = await tx
          .select({ runId: runs.runId })
          .from(runs)
          .where(and(eq(runs.taskId, taskId), unreleased))
          .limit(1);
        if (locked) throw new SchedulerError("CONFLICT_TASK_LOCKED");
      }
      throw new SchedulerError("INVALID_STATE", "Task is not ready");
    }
    if (binding && binding.repoId !== repoId)
      throw new SchedulerError(
        "INVALID_STATE",
        "Repository does not match project binding",
      );
    return binding;
  }

  async attachSession(nodeId: string, now: Date) {
    return this.database.transaction(async (tx) => {
      const node = await this.lockNode(tx, nodeId);
      if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      const [updated] = await tx
        .update(nodes)
        .set({
          sessionEpoch: sql`${nodes.sessionEpoch} + 1`,
          status: node.status === "draining" ? "draining" : "online",
          lastSeenAt: now,
        })
        .where(eq(nodes.nodeId, nodeId))
        .returning();
      return updated!;
    });
  }

  async updateHello(
    session: NodeSession,
    capabilities: NodeCapabilities,
    now: Date,
  ) {
    return this.database.transaction(async (tx) => {
      this.assertSession(await this.lockNode(tx, session.nodeId), session);
      const [node] = await tx
        .update(nodes)
        .set({
          platformOs: capabilities.os,
          platformArch: capabilities.arch,
          agents: capabilities.agents,
          repoIds: capabilities.repoIds,
          maxConcurrency: capabilities.maxConcurrency,
          lastSeenAt: now,
        })
        .where(eq(nodes.nodeId, session.nodeId))
        .returning();
      return node!;
    });
  }

  async updateHeartbeat(
    session: NodeSession,
    active: readonly RunFence[],
    now: Date,
    leaseExpiresAt: Date,
  ) {
    return this.database.transaction(async (tx) => {
      this.assertSession(await this.lockNode(tx, session.nodeId), session);
      for (const run of active)
        await tx
          .update(runs)
          .set({ leaseExpiresAt })
          .where(
            and(
              matchedFence(run),
              eq(runs.nodeId, session.nodeId),
              eq(runs.status, "running"),
              unreleased,
            ),
          );
      return this.syncNodeSlots(tx, session.nodeId, now);
    });
  }

  async createQueuedRun(request: DispatchRequest) {
    return this.database.transaction((tx) => this.queueRunTx(tx, request));
  }

  async queueRunTx(tx: OrbytTransaction, request: DispatchRequest) {
    try {
      const node = await this.lockNode(tx, request.nodeId);
      await this.assertDispatchable(tx, request, node, true);
      if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      if (node.status === "draining") throw new SchedulerError("NODE_DRAINING");
      if (node.status !== "online") throw new SchedulerError("NODE_OFFLINE");
      const { runId, taskId, projectId, role } = request.snapshot;
      const [run] = await tx
        .insert(runs)
        .values({
          runId,
          taskId,
          projectId,
          role,
          nodeId: node.nodeId,
          workspaceId: node.workspaceId,
          initiatedBy: request.actorUserId,
          snapshot: request.snapshot,
        })
        .returning();
      return runRecord(run!);
    } catch (error) {
      if (isTaskLockConflict(error))
        throw new SchedulerError("CONFLICT_TASK_LOCKED");
      throw error;
    }
  }

  async getQueuedDispatchRequest(runId: string): Promise<DispatchRequest> {
    const [row] = await this.database
      .select()
      .from(runs)
      .where(and(eq(runs.runId, runId), eq(runs.status, "queued"), eq(runs.fence, 0), unreleased));
    if (!row?.nodeId || !row.initiatedBy) throw new SchedulerError("INVALID_STATE");
    const snapshot = queuedSnapshot.parse(row.snapshot);
    if (snapshot.runId !== runId) throw new SchedulerError("INVALID_STATE");
    return {
      nodeId: row.nodeId,
      actorUserId: row.initiatedBy,
      snapshot,
    };
  }

  async releaseUnstartedRun(runId: string, reason: string, now: Date) {
    await this.database
      .update(runs)
      .set({
        status: "cancelled",
        releasedAt: now,
        releaseReason: reason,
        releaseEvidence: { source: "not_started" } satisfies RunReleaseEvidence,
      })
      .where(
        and(
          eq(runs.runId, runId),
          eq(runs.fence, 0),
          inArray(runs.status, ["queued", "offered"]),
          unreleased,
        ),
      );
  }

  async commitRunStartTransaction(
    request: DispatchRequest,
    session: NodeSession,
    leaseExpiresAt: Date,
  ) {
    return this.database.transaction(async (tx) => {
      const node = await this.lockNode(tx, request.nodeId);
      const { taskId, projectId, runId } = request.snapshot;
      const binding = await this.assertDispatchable(tx, request, node, false);
      this.assertSession(node, session);
      if (node.status !== "online") throw new SchedulerError("NODE_DRAINING");
      if (await this.countActiveRuns(tx, node.nodeId) >= node.maxConcurrency)
        throw new SchedulerError("INVALID_STATE", "Node concurrency exhausted");
      const run = await this.lockRun(tx, runId);
      if (
        run.nodeId !== node.nodeId ||
        run.workspaceId !== node.workspaceId ||
        run.projectId !== projectId ||
        run.taskId !== taskId ||
        run.initiatedBy !== request.actorUserId
      )
        throw new SchedulerError("FORBIDDEN");
      if (
        run.releasedAt ||
        run.fence !== 0 ||
        (run.status !== "queued" && run.status !== "offered")
      )
        throw new SchedulerError("CONFLICT_TASK_LOCKED");
      const [previous] = await tx
        .select({ fence: max(runs.fence) })
        .from(runs)
        .where(eq(runs.taskId, taskId));
      const fence = (previous?.fence ?? 0) + 1;
      const snapshot = { ...queuedSnapshot.parse(run.snapshot), fence };
      const [started] = await tx
        .update(runs)
        .set({ status: "running", fence, leaseExpiresAt, snapshot })
        .where(eq(runs.runId, runId))
        .returning();
      await this.syncNodeSlots(tx, node.nodeId);
      await this.moveTask(tx, run, binding?.inProgressColumnId ?? null);
      return { run: runRecord(started!), snapshot };
    });
  }

  private async moveTask(
    tx: OrbytTransaction,
    run: TicketRun,
    columnId: string | null,
    fromColumnIds?: string[],
  ) {
    const [column] = await tx
      .select({ id: columns.id, slug: columns.slug })
      .from(columns)
      .where(
        and(
          eq(columns.projectId, run.projectId),
          columnId ? eq(columns.id, columnId) : eq(columns.slug, "in-progress"),
        ),
      )
      .limit(1)
      .for("key share");
    if (!column)
      throw new SchedulerError(
        "INVALID_STATE",
        "Project workflow column not found",
      );
    await tx
      .update(tasks)
      .set({ columnId: column.id, status: column.slug })
      .where(and(
        eq(tasks.id, run.taskId),
        eq(tasks.projectId, run.projectId),
        fromColumnIds === undefined ? undefined : inArray(tasks.columnId, fromColumnIds),
      ));
  }

  private async countActiveRuns(tx: OrbytTransaction, nodeId: string) {
    const [result] = await tx.select({ total: count() }).from(runs)
      .where(and(eq(runs.nodeId, nodeId), unreleased, gt(runs.fence, 0)));
    return result!.total;
  }

  private async syncNodeSlots(tx: OrbytTransaction, nodeId: string, lastSeenAt?: Date) {
    const [node] = await tx
      .update(nodes)
      .set({ activeRunCount: await this.countActiveRuns(tx, nodeId), lastSeenAt })
      .where(eq(nodes.nodeId, nodeId))
      .returning();
    return node!;
  }

  private async moveAfterTerminal(
    tx: OrbytTransaction,
    run: TicketRun,
    outcome: TerminalOutcome,
    options?: { fromResumePromotion?: boolean },
  ) {
    const binding = await this.binding(tx, run.projectId);
    if (!binding) return;
    const destination =
      outcome === "succeeded"
        ? binding.inReviewColumnId
        : binding.blockedColumnId;
    if (!destination) return;
    const fromColumnIds = [binding.inProgressColumnId];
    if (options?.fromResumePromotion && binding.blockedColumnId !== null)
      fromColumnIds.push(binding.blockedColumnId);
    await this.moveTask(tx, run, destination, fromColumnIds);
  }

  private async settle(
    tx: OrbytTransaction,
    run: TicketRun,
    outcome: TerminalOutcome,
    now: Date,
    evidence: Extract<
      RunReleaseEvidence,
      { source: "daemon_event" | "daemon_resume" }
    > | null,
  ) {
    await tx
      .update(runs)
      .set({
        status: evidence ? outcome : "reconcile_required",
        leaseExpiresAt: null,
        ...(evidence ? { releasedAt: now, releaseEvidence: evidence } : {}),
      })
      .where(eq(runs.runId, run.runId));
    if (evidence) await this.moveAfterTerminal(tx, run, outcome);
  }

  async reconcileSession(
    session: NodeSession,
    reports: readonly ResumeRun[],
    now: Date,
    leaseExpiresAt: Date,
  ) {
    const reportById = new Map(reports.map((report) => [report.runId, report]));
    if (reportById.size !== reports.length)
      throw new SchedulerError("INVALID_STATE", "Duplicate RESUME identity");
    const { active, resolvedRunIds, workspaceId } = await this.database.transaction(
      async (tx) => {
        const node = await this.lockNode(tx, session.nodeId);
        this.assertSession(node, session);
        const candidates = await tx
          .select()
          .from(runs)
          .where(
            and(
              eq(runs.nodeId, session.nodeId),
              unreleased,
              gt(runs.fence, 0),
              inArray(runs.status, [
                "running",
                "interrupted",
                "reconcile_required",
              ]),
            ),
          )
          .orderBy(asc(runs.taskId));
        const active: RunFence[] = [];
        for (const candidate of candidates) {
          await this.lockTask(tx, candidate.taskId);
          const run = await this.lockRun(tx, candidate.runId);
          const reported = reportById.get(run.runId);
          const report = reported?.fence === run.fence ? reported : undefined;
          if (
            report?.state === "stopped" &&
            !report.processAlive &&
            report.processTreeExitedAt &&
            processExitTimestampSchema.safeParse(report.processTreeExitedAt)
              .success
          ) {
            await tx
              .update(runs)
              .set({ localExecId: report.localExecId })
              .where(eq(runs.runId, run.runId));
            await this.settle(tx, run, "failed", now, {
              source: "daemon_resume",
              processTreeExitedAt: report.processTreeExitedAt,
            });
          } else if (
            report?.state === "running" &&
            report.processAlive &&
            report.processTreeExitedAt === null
          ) {
            await tx
              .update(runs)
              .set({
                status: "running",
                localExecId: report.localExecId,
                leaseExpiresAt,
              })
              .where(eq(runs.runId, run.runId));
            active.push({ runId: run.runId, fence: run.fence });
          } else {
            await this.settle(tx, run, "reconcile_required", now, null);
          }
        }
        await this.syncNodeSlots(tx, session.nodeId, now);
        const resolved = reports.length ? await tx.select({ runId: runs.runId }).from(runs)
          .where(and(eq(runs.nodeId, session.nodeId), inArray(runs.runId, [...reportById.keys()]), isNotNull(runs.releasedAt))) : [];
        return { active, resolvedRunIds: resolved.map(run => run.runId), workspaceId: node.workspaceId };
      },
    );
    this.nodeChanged?.(workspaceId, session.nodeId);
    return { active, resolvedRunIds };
  }

  async ingestEventTransaction(session: NodeSession, event: RunEventRecord) {
    const result = await this.database.transaction(async (tx) => {
      this.assertSession(await this.lockNode(tx, session.nodeId), session);
      const [identity] = await tx
        .select({ taskId: runs.taskId })
        .from(runs)
        .where(
          and(eq(runs.runId, event.runId), eq(runs.nodeId, session.nodeId)),
        );
      if (!identity) throw new SchedulerError("NOT_FOUND");
      await this.lockTask(tx, identity.taskId);
      const run = await this.lockRun(tx, event.runId);
      if (event.fence < run.fence) return null;
      if (event.fence > run.fence || run.fence === 0)
        throw new SchedulerError("INVALID_STATE", "Unissued run fence");
      const [existing] = await tx
        .select({ payloadHash: events.payloadHash })
        .from(events)
        .where(and(eq(events.runId, event.runId), eq(events.seq, event.seq)));
      let retired = Boolean(
        run.releasedAt || run.status === "reconcile_required",
      );
      if (existing) {
        if (existing.payloadHash !== event.payloadHash)
          throw new SchedulerError("CONFLICT_PAYLOAD_MISMATCH");
        await this.syncNodeSlots(tx, session.nodeId);
        return {
          ackedSeq: run.lastAckedSeq,
          retired,
          changedWorkspaceId: null,
        };
      }
      await tx
        .insert(events)
        .values({
          runId: event.runId,
          seq: event.seq,
          fence: event.fence,
          kind: event.kind,
          payload: { data: event.data, truncated: event.truncated },
          payloadHash: event.payloadHash,
          createdAt: event.createdAt,
        });
      let ackedSeq = run.lastAckedSeq;
      let terminalHandled = false;
      let releaseSource = releaseEvidence
        .nullable()
        .parse(run.releaseEvidence)?.source;
      let released = Boolean(run.releasedAt);
      if (event.seq === ackedSeq + 1) {
        const pending = await tx
          .select()
          .from(events)
          .where(and(eq(events.runId, run.runId), gt(events.seq, ackedSeq)))
          .orderBy(asc(events.seq));
        for (const next of pending) {
          if (next.seq !== ackedSeq + 1) break;
          ackedSeq = next.seq;
          if (next.kind !== "terminal") continue;
          terminalHandled = true;
          const { outcome, processTreeExitedAt } = terminalDataSchema.parse(
            eventPayload.parse(next.payload).data,
          );
          const proof = outcome !== "reconcile_required" && processTreeExitedAt;
          if (!released) {
            await this.settle(
              tx,
              run,
              outcome,
              event.createdAt,
              proof
                ? { source: "daemon_event", processTreeExitedAt: proof }
                : null,
            );
            released = Boolean(proof);
          } else if (proof && releaseSource === "daemon_resume") {
            await tx
              .update(runs)
              .set({
                status: outcome,
                releaseEvidence: {
                  source: "daemon_event",
                  processTreeExitedAt: proof,
                },
              })
              .where(eq(runs.runId, run.runId));
            const [successor] = await tx
              .select({ runId: runs.runId })
              .from(runs)
              .where(
                and(eq(runs.taskId, run.taskId), gt(runs.fence, run.fence)),
              )
              .limit(1);
            if (!successor)
              await this.moveAfterTerminal(tx, run, outcome, { fromResumePromotion: true });
            releaseSource = "daemon_event";
          }
          retired = true;
        }
      }
      if (ackedSeq !== run.lastAckedSeq)
        await tx
          .update(runs)
          .set({ lastAckedSeq: ackedSeq })
          .where(eq(runs.runId, run.runId));
      await this.syncNodeSlots(tx, session.nodeId);
      return {
        ackedSeq,
        retired,
        changedWorkspaceId: terminalHandled ? run.workspaceId : null,
      };
    });
    if (!result) return null;
    const { changedWorkspaceId, ...receipt } = result;
    if (changedWorkspaceId)
      this.nodeChanged?.(changedWorkspaceId, session.nodeId);
    return receipt;
  }

  async sweepOffline(cutoff: Date) {
    return this.database.transaction(async (tx) => {
      const offline = await tx
        .update(nodes)
        .set({ status: "offline" })
        .where(
          and(
            inArray(nodes.status, ["online", "draining"]),
            lte(nodes.lastSeenAt, cutoff),
          ),
        )
        .returning();
      if (offline.length)
        await tx
          .update(runs)
          .set({ status: "interrupted", leaseExpiresAt: null })
          .where(
            and(
              inArray(
                runs.nodeId,
                offline.map((node) => node.nodeId),
              ),
              inArray(runs.status, ["running", "offered"]),
              unreleased,
            ),
          );
      return offline;
    });
  }

  async interruptRun(run: RunFence) {
    await this.database
      .update(runs)
      .set({ status: "interrupted", leaseExpiresAt: null })
      .where(and(matchedFence(run), eq(runs.status, "running"), unreleased));
  }

  async getRunForCancellation(runId: string, actorUserId: string) {
    const [run] = await this.database
      .select()
      .from(runs)
      .where(eq(runs.runId, runId));
    if (!run) throw new SchedulerError("NOT_FOUND");
    await this.assertRunManager(this.database, run, actorUserId);
    return runRecord(run);
  }

  private async assertRunManager(
    database: Pick<typeof db, "select">,
    run: TicketRun,
    actorUserId: string,
  ) {
    const role = await workspaceRole(run.workspaceId, actorUserId, database);
    await assertProjectVisible(actorUserId, run.projectId, database);
    if (!isWorkspaceManager(role) &&
      (actorUserId !== run.initiatedBy || !await canUpdateWorkspaceTasks(run.workspaceId, role, database)))
      throw new SchedulerError("FORBIDDEN", "Workspace admin, owner or run initiator with task update permission is required");
  }

  async setNodeStatus(
    nodeId: string,
    status: RuntimeNodeRecord["status"],
    now: Date,
  ) {
    return this.database.transaction(async (tx) => {
      const node = await this.lockNode(tx, nodeId);
      if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      const [updated] = await tx
        .update(nodes)
        .set({ status, ...(status === "online" ? { lastSeenAt: now } : {}) })
        .where(eq(nodes.nodeId, nodeId))
        .returning();
      return updated!;
    });
  }

  async revokeNodeTransaction(nodeId: string, now: Date) {
    return this.database.transaction(async (tx) => {
      const locked = await this.lockNode(tx, nodeId);
      if (locked.status === "revoked") return { node: locked, activeRuns: [] };
      const [node] = await tx
        .update(nodes)
        .set({ status: "revoked", revokedAt: now })
        .where(eq(nodes.nodeId, nodeId))
        .returning();
      const activeRuns = await tx
        .update(runs)
        .set({ status: "interrupted", leaseExpiresAt: null })
        .where(
          and(
            eq(runs.nodeId, nodeId),
            unreleased,
            inArray(runs.status, [
              "running",
              "offered",
              "interrupted",
              "reconcile_required",
            ]),
          ),
        )
        .returning({ runId: runs.runId, fence: runs.fence });
      return { node: node!, activeRuns };
    });
  }

  async releaseRunLock(
    runId: string,
    actorUserId: string,
    reason: string,
    now: Date,
  ) {
    if (!reason.trim())
      throw new SchedulerError("INVALID_STATE", "Release reason required");
    return this.database.transaction(async (tx) => {
      const [identity] = await tx
        .select({ nodeId: runs.nodeId })
        .from(runs)
        .where(eq(runs.runId, runId));
      if (!identity) throw new SchedulerError("NOT_FOUND");
      if (identity.nodeId) await this.lockNode(tx, identity.nodeId);
      const run = await this.lockRun(tx, runId);
      await this.assertRunManager(tx, run, actorUserId);
      if (
        run.releasedAt ||
        (run.status !== "interrupted" && run.status !== "reconcile_required")
      ) {
        throw new SchedulerError(
          "INVALID_STATE",
          "Only unreleased interrupted runs can be released",
        );
      }
      const [released] = await tx
        .update(runs)
        .set({
          releasedAt: now,
          leaseExpiresAt: null,
          releaseReason: reason,
          releaseEvidence: {
            source: "human",
            actorUserId,
            reason,
          } satisfies RunReleaseEvidence,
        })
        .where(eq(runs.runId, runId))
        .returning();
      if (run.nodeId) await this.syncNodeSlots(tx, run.nodeId);
      return runRecord(released!);
    });
  }

  async readRun(
    workspaceId: string,
    runId: string,
    userId: string,
    afterSeq: number,
  ) {
    return this.database.transaction(
      async (tx) => {
        const [run] = await tx
          .select()
          .from(runs)
          .where(and(eq(runs.workspaceId, workspaceId), eq(runs.runId, runId)));
        if (!run) throw new SchedulerError("NOT_FOUND");
        await assertProjectVisible(userId, run.projectId, tx);
        const rows = await tx
          .select()
          .from(events)
          .where(and(eq(events.runId, runId), gt(events.seq, afterSeq)))
          .orderBy(asc(events.seq));
        return { run: runRecord(run), events: rows.map(eventRecord) };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
}
