import { assertLegacyWriterAllowedByProjectIdTx, readDeliveryModeTx, readLockedWriterModeTx } from "./v2-project-writer";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lte, max, sql } from "drizzle-orm";
import {
  processExitTimestampSchema,
  redactRunEventText,
  runEventSchema,
  runSnapshotSchema,
  terminalDeliveryFields,
  terminalDataSchema,
  terminalOutcomeSchema,
  type ResumeRun,
  type TerminalOutcome,
} from "@enoia/protocol";
import {
  RetiredRunEventError, SchedulerError,
  type DispatchRequest,
  type NodeCapabilities,
  type NodeSession,
  type RunEventRecord,
  type RunFence,
  type RunReleaseEvidence,
  type RuntimeNodeRecord,
  type RuntimeSchedulerStore,
  type TicketRunRecord,
} from "@enoia/runtime-scheduler";
import { z } from "zod";
import db from "../database";
import {
  runtimeNodesTable as nodes,
  ticketRunsTable as runs,
  runEventsTable as events,
  projectEnoiaBindingsTable as bindings,
  runDeliveriesTable as deliveries,
  type TicketRun,
  type RunEvent,
} from "../database/enoia-schema";
import {
  columnTable as columns,
  projectTable as projects,
  taskTable as tasks,
} from "../database/schema";
import {
  assertProjectActive,
  assertProjectVisible,
  canUpdateWorkspaceTasks,
  ExecutionError,
  isWorkspaceManager,
  workspaceRole,
} from "./access";
import {
  assertDispatchDependencies,
  assertWorkflowTransition,
  workflowAllowsAutomation,
  type EnoiaTransaction,
} from "./guards";
import { publicDelivery, type DeliveryService } from "./delivery-service";
import { assertCandidateDispatch, blockUnresolvedRework, claimAutomaticDispatch, currentCandidate, recordCandidate, recordCandidateStart, recordFailedCandidateRun, reviewTerminal } from "./workflow-router";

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
const resultSummary = z.object({ outcome: terminalOutcomeSchema, processTreeExitedAt: processExitTimestampSchema.nullable().optional(),
  ...terminalDeliveryFields });

function runRecord(row: TicketRun) {
  return {
    ...row,
    snapshot:
      row.fence === 0
        ? queuedSnapshot.parse(row.snapshot)
        : runSnapshotSchema.parse(row.snapshot),
    releaseEvidence: releaseEvidence.nullable().parse(row.releaseEvidence),
  } satisfies TicketRunRecord;
}

export function publicRun(run: TicketRunRecord, delivery: ReturnType<typeof publicDelivery> = null) {
  const { promptBundle: _promptBundle, testCommand: _testCommand, candidateBundleSha256: _candidateBundleSha256, ...snapshot } = run.snapshot;
  const summary = run.resultSummary === null ? null : resultSummary.omit({ finalOutput: true }).parse(run.resultSummary);
  return { ...run, acpSessionId: run.acpSessionId ?? null, resolvedAgent: run.resolvedAgent ?? null, candidateId: run.candidateId ?? null,
    heterogeneousFallback: run.heterogeneousFallback ?? false,
    snapshot: { ...snapshot, allowedPathsHint: snapshot.allowedPathsHint.map(path => redactRunEventText(path)) },
    resultSummary: summary && { ...summary, delivery }, delivery };
}

function eventRecord(row: RunEvent): Omit<RunEventRecord, "data"> & { data: Record<string, unknown> } {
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
    private readonly deliveryService?: DeliveryService,
    private readonly workflowChanged?: (taskId: string, supersededId?: string) => void,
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

  private async lockNode(tx: EnoiaTransaction, nodeId: string) {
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

  private async lockRun(tx: EnoiaTransaction, runId: string) {
    const [run] = await tx
      .select()
      .from(runs)
      .where(eq(runs.runId, runId))
      .for("update");
    if (!run) throw new SchedulerError("NOT_FOUND");
    return run;
  }

  private async lockTask(tx: EnoiaTransaction, taskId: string) {
    const [task] = await tx
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .for("update");
    if (!task) throw new SchedulerError("NOT_FOUND");
    return task;
  }

  private async binding(tx: EnoiaTransaction, projectId: string) {
    const [binding] = await tx
      .select()
      .from(bindings)
      .where(eq(bindings.projectId, projectId))
      .for("share");
    return binding;
  }

  private async assertDispatchable(
    tx: EnoiaTransaction,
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
      ? projectQuery.for("share")
      : projectQuery);
    const task = await this.lockTask(tx, taskId);
    if (!project || task.projectId !== projectId)
      throw new SchedulerError("NOT_FOUND");
    const role = await workspaceRole(node.workspaceId, request.actorUserId, tx);
    if (!await canUpdateWorkspaceTasks(node.workspaceId, role, tx))
      throw new SchedulerError("FORBIDDEN", "Task update permission is required to dispatch runs");
    await assertProjectVisible(request.actorUserId, projectId, tx);
    assertProjectActive(project.archivedAt);
    if (
      node.visibility === "personal" &&
      node.ownerUserId !== request.actorUserId
    )
      throw new SchedulerError("FORBIDDEN");
    const binding = await this.binding(tx, projectId);
    if (request.expectedCandidateId !== undefined && (request.snapshot.role === "reviewer" || request.snapshot.role === "qa")) {
      const candidate = await currentCandidate(tx, task, node.workspaceId);
      if (candidate?.candidateId !== request.expectedCandidateId) throw new ExecutionError(409, "STALE_CANDIDATE");
    }
    await assertDispatchDependencies(tx, taskId, projectId, binding != null);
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
      task.status === "archived" ||
      current?.isFinal ||
      (binding && task.columnId !== (request.snapshot.role === "reviewer" || request.snapshot.role === "qa" ? binding.inReviewColumnId : binding.readyColumnId))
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
    if (request.snapshot.baseBranch && (!binding || request.snapshot.baseBranch !== binding.baseBranch ||
      (request.bindingRevision !== undefined && request.bindingRevision !== binding.updatedAt.getTime())))
      throw new SchedulerError("INVALID_STATE", "Project binding changed while preparing dispatch");
    await assertCandidateDispatch(tx, binding, task, request, node);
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

  async queueRunTx(tx: EnoiaTransaction, request: DispatchRequest) {
    await assertLegacyWriterAllowedByProjectIdTx(tx, request.snapshot.projectId);
    try {
      const node = await this.lockNode(tx, request.nodeId);
      const binding = await this.assertDispatchable(tx, request, node, true);
      if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      if (node.status === "draining") throw new SchedulerError("NODE_DRAINING");
      if (node.status !== "online") throw new SchedulerError("NODE_OFFLINE");
      const { runId, taskId, projectId, role } = request.snapshot;
      await claimAutomaticDispatch(tx, request, node.workspaceId);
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
          candidateId: binding && (role === "reviewer" || role === "qa") ? request.snapshot.candidateId : undefined,
          resolvedAgent: request.snapshot.agent,
          heterogeneousFallback: request.snapshot.heterogeneousFallback ?? false,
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
        resultSummary: { outcome: "cancelled", delivery: null },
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
      const { taskId, projectId, runId } = request.snapshot;
      await assertLegacyWriterAllowedByProjectIdTx(tx, projectId);
      const node = await this.lockNode(tx, request.nodeId);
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
      if (!binding || (run.role !== "reviewer" && run.role !== "qa")) await this.moveTask(tx, run, binding?.inProgressColumnId ?? null);
      if (binding) await recordCandidateStart(tx, started!);
      return { run: runRecord(started!), snapshot };
    });
  }

  private async moveTask(
    tx: EnoiaTransaction,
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
    const task = await this.lockTask(tx, run.taskId);
    if (task.projectId !== run.projectId || (fromColumnIds && !fromColumnIds.includes(task.columnId ?? ""))) return;
    const transition = { taskId: run.taskId, projectId: run.projectId, fromColumnId: task.columnId, toColumnId: column.id };
    if (fromColumnIds) {
      if (!await workflowAllowsAutomation(tx, transition, "runtime")) return;
    } else {
      await assertWorkflowTransition(tx, { ...transition, actor: { kind: "runtime" } });
    }
    await tx
      .update(tasks)
      .set({ columnId: column.id, status: column.slug })
      .where(and(
        eq(tasks.id, run.taskId),
        eq(tasks.projectId, run.projectId),
        fromColumnIds === undefined ? undefined : inArray(tasks.columnId, fromColumnIds),
      ));
  }

  private async countActiveRuns(tx: EnoiaTransaction, nodeId: string) {
    const [result] = await tx.select({ total: count() }).from(runs)
      .where(and(eq(runs.nodeId, nodeId), unreleased, gt(runs.fence, 0)));
    return result!.total;
  }

  private async syncNodeSlots(tx: EnoiaTransaction, nodeId: string, lastSeenAt?: Date) {
    const [node] = await tx
      .update(nodes)
      .set({ activeRunCount: await this.countActiveRuns(tx, nodeId), lastSeenAt })
      .where(eq(nodes.nodeId, nodeId))
      .returning();
    return node!;
  }

  private async moveAfterTerminal(
    tx: EnoiaTransaction,
    run: TicketRun,
    outcome: TerminalOutcome,
    options?: { fromResumePromotion?: boolean; strictProgress?: boolean },
  ) {
    const binding = await this.binding(tx, run.projectId);
    if (!binding) return;
    const destination =
      outcome === "succeeded"
        ? binding.inReviewColumnId
        : binding.blockedColumnId;
    if (!destination) return;
    const fromColumnIds = [binding.inProgressColumnId];
    if (options?.fromResumePromotion && !options.strictProgress && binding.blockedColumnId !== null)
      fromColumnIds.push(binding.blockedColumnId);
    await this.moveTask(tx, run, destination, fromColumnIds);
  }

  private async settle(
    tx: EnoiaTransaction,
    run: TicketRun,
    outcome: TerminalOutcome,
    now: Date,
    evidence: Extract<
      RunReleaseEvidence,
      { source: "daemon_event" | "daemon_resume" }
    > | null,
    deferMove = false,
    moveOutcome = outcome,
  ) {
    await tx
      .update(runs)
      .set({
        status: evidence ? outcome : "reconcile_required",
        leaseExpiresAt: null,
        ...(evidence ? { releasedAt: now, releaseEvidence: evidence } : {}),
      })
      .where(eq(runs.runId, run.runId));
    if (evidence && !deferMove) await this.moveAfterTerminal(tx, run, moveOutcome);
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
        // A stopped report can arrive after a prior connection released the process.
        // Lock its parent first so recording a new high-water mark serializes with cutover.
        const stopped = reports.filter(report => report.state === "stopped" && !report.processAlive &&
          processExitTimestampSchema.safeParse(report.processTreeExitedAt).success);
        const sources = stopped.length ? await tx.select({runId: runs.runId, projectId: runs.projectId, taskId: runs.taskId}).from(runs)
          .where(and(eq(runs.nodeId, session.nodeId), inArray(runs.runId, stopped.map(r => r.runId)))) : [];
        const reportingProjects = new Set<string>();
        const parents = sources.length ? await tx.select({ id: projects.id }).from(projects)
          .where(inArray(projects.id, [...new Set(sources.map(r => r.projectId))]))
          .orderBy(projects.id).for("key share") : [];
        for (const { id } of parents) {
          if (await readDeliveryModeTx(tx, id) !== "v2") reportingProjects.add(id);
        }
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
        const taskIds = [...new Set([
          ...sources.filter(source => reportingProjects.has(source.projectId)).map(source => source.taskId),
          ...candidates.map(candidate => candidate.taskId),
        ])].sort();
        if (taskIds.length) await tx.select({ id: tasks.id }).from(tasks).where(inArray(tasks.id, taskIds))
          .orderBy(tasks.id).for("update");
        for (const source of sources) {
          if (!reportingProjects.has(source.projectId)) continue;
          const report = reportById.get(source.runId)!;
          await tx.update(runs).set({reportedLastSeq: sql`greatest(${runs.reportedLastSeq}, ${report.lastSeq})`})
            .where(and(eq(runs.runId, source.runId), eq(runs.fence, report.fence), isNotNull(runs.releasedAt),
              gt(sql<number>`${report.lastSeq}::integer`, runs.lastAckedSeq),
              gt(sql`${report.lastSeq}::integer`, sql`coalesce(${runs.reportedLastSeq}, 0)`)));
        }
        const active: RunFence[] = [];
        for (const candidate of candidates) {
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
              .set({ localExecId: report.localExecId, reportedLastSeq: report.lastSeq, releaseReason: "runtime_reconciled" })
              .where(eq(runs.runId, run.runId));
            const waitingForTerminal = report.lastSeq > run.lastAckedSeq;
            const reviewRun = Boolean(run.candidateId && (run.role === "reviewer" || run.role === "qa"));
            await this.settle(tx, run, "failed", now, {
              source: "daemon_resume",
              processTreeExitedAt: report.processTreeExitedAt,
            }, reviewRun || (waitingForTerminal && queuedSnapshot.parse(stripFence(run.snapshot)).skillDigest !== undefined));
            if (reviewRun) await recordFailedCandidateRun(tx, run, "RUN_RECONCILED");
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
                releaseReason: "runtime_reconciled",
              })
              .where(eq(runs.runId, run.runId));
            active.push({ runId: run.runId, fence: run.fence });
          } else {
            await this.settle(tx, run, "reconcile_required", now, null);
          }
        }
        await this.syncNodeSlots(tx, session.nodeId, now);
        const resolved = reports.length ? await tx.select({ runId: runs.runId }).from(runs)
          .where(and(eq(runs.nodeId, session.nodeId), inArray(runs.runId, [...reportById.keys()]), isNotNull(runs.releasedAt), sql`coalesce(${runs.reportedLastSeq}, 0) <= ${runs.lastAckedSeq}`)) : [];
        return { active, resolvedRunIds: resolved.map(run => run.runId), workspaceId: node.workspaceId };
      },
    );
    this.nodeChanged?.(workspaceId, session.nodeId);
    return { active, resolvedRunIds };
  }

  async ingestEventTransaction(session: NodeSession, event: RunEventRecord) {
    const result = await this.database.transaction(async (tx) => {
      const [identity] = await tx
        .select({ taskId: runs.taskId, projectId: runs.projectId })
        .from(runs)
        .where(
          and(eq(runs.runId, event.runId), eq(runs.nodeId, session.nodeId)),
        );
      if (!identity) throw new SchedulerError("NOT_FOUND");
      const writerMode = await readLockedWriterModeTx(tx, identity.projectId);
      this.assertSession(await this.lockNode(tx, session.nodeId), session);
      const task = await this.lockTask(tx, identity.taskId);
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
      // A replay may acknowledge already recorded evidence after switch, but a late
      // terminal cannot promote a resumed run or move a task owned by v2.
      if (writerMode === "v2") throw new RetiredRunEventError(run.runId, run.lastAckedSeq);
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
      let automatic = false;
      let discardBundle = false;
      let workflowChanged = false;
      let supersededId: string | undefined;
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
          const terminal = terminalDataSchema.parse(
            eventPayload.parse(next.payload).data,
          );
          const { outcome, processTreeExitedAt } = terminal;
          const proof = outcome !== "reconcile_required" && processTreeExitedAt;
          const clean = Boolean(proof && run.status === "running" && !run.releaseReason && !released && !retired);
          const invalidHead = (run.role === "developer" || run.role === "architect") && terminal.hasCommits && terminal.headCommit &&
            terminal.headCommit.toLowerCase() === queuedSnapshot.parse(stripFence(run.snapshot)).baseCommit.toLowerCase();
          const cleanSuccess = clean && outcome === "succeeded" && !terminal.errorCode && !invalidHead;
          const canApply = !released || Boolean(proof && releaseSource === "daemon_resume");
          const result = canApply ? await this.deliveryService?.recordTerminal(tx, run, terminal, task) : undefined;
          automatic ||= writerMode === "legacy" && cleanSuccess && Boolean(result?.automatic);
          discardBundle ||= canApply && !result?.deferMove;
          const moveOutcome = result?.failed || (outcome === "succeeded" && (terminal.errorCode || invalidHead)) ? "failed" : outcome;
          const reviewRun = Boolean(run.candidateId && (run.role === "reviewer" || run.role === "qa"));
          if (!released) {
            const stageCandidate = cleanSuccess && !result?.deferMove && !result?.failed;
            await this.settle(
              tx,
              run,
              outcome,
              next.createdAt,
              proof
                ? { source: "daemon_event", processTreeExitedAt: proof }
                : null, (result?.deferMove && moveOutcome === "succeeded") || stageCandidate || reviewRun || (moveOutcome === "succeeded" && !cleanSuccess), moveOutcome,
            );
            released = Boolean(proof);
            if (proof && terminal.acpSessionId) await tx.update(runs).set({ acpSessionId: terminal.acpSessionId }).where(eq(runs.runId, run.runId));
            if (stageCandidate && reviewRun) workflowChanged = await reviewTerminal(tx, run, terminal);
            else if (stageCandidate) {
              const candidate = await recordCandidate(tx, run, terminal);
              if (candidate) { workflowChanged = true; supersededId = candidate.supersededId; }
              else if (await blockUnresolvedRework(tx, run)) workflowChanged = true;
              else await this.moveAfterTerminal(tx, run, moveOutcome);
            } else if (proof && reviewRun) {
              await recordFailedCandidateRun(tx, run, terminal.errorCode ?? (outcome === "succeeded" ? "RUN_NOT_CLEAN" : `RUN_${outcome.toUpperCase()}`));
            }
          } else if (proof && releaseSource === "daemon_resume") {
            await tx
              .update(runs)
              .set({
                status: outcome,
                ...(terminal.acpSessionId ? { acpSessionId: terminal.acpSessionId } : {}),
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
            if (!successor && reviewRun) await recordFailedCandidateRun(tx, run, terminal.errorCode ?? "RUN_RECONCILED");
            else if (!successor && !result?.deferMove && (moveOutcome !== "succeeded" || queuedSnapshot.parse(stripFence(run.snapshot)).skillDigest === undefined))
              await this.moveAfterTerminal(tx, run, moveOutcome, { fromResumePromotion: true,
                strictProgress: queuedSnapshot.parse(stripFence(run.snapshot)).skillDigest !== undefined });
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
        changedWorkspaceId: ackedSeq !== run.lastAckedSeq || terminalHandled ? run.workspaceId : null,
        automatic, discardBundle, workflowTaskId: workflowChanged ? run.taskId : undefined, supersededId,
      };
    });
    if (!result) return null;
    const { changedWorkspaceId, automatic, discardBundle, workflowTaskId, supersededId, ...receipt } = result;
    if (changedWorkspaceId)
      this.nodeChanged?.(changedWorkspaceId, session.nodeId);
    if (changedWorkspaceId && automatic) this.deliveryService?.trigger(changedWorkspaceId, event.runId);
    if (discardBundle && !automatic) void this.deliveryService?.discard(event.runId, event.fence);
    if (workflowTaskId) this.workflowChanged?.(workflowTaskId, supersededId);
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
          .set({ status: "interrupted", leaseExpiresAt: null, releaseReason: "runtime_disconnected" })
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
      .set({ status: "interrupted", leaseExpiresAt: null, releaseReason: "runtime_disconnected" })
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

  async markCancellationRequested(fence: RunFence) {
    await this.database.update(runs).set({ releaseReason: "cancellation_requested" }).where(and(matchedFence(fence), unreleased));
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
    const releasedRun = await this.database.transaction(async (tx) => {
      const [identity] = await tx
        .select({ nodeId: runs.nodeId, taskId: runs.taskId })
        .from(runs)
        .where(eq(runs.runId, runId));
      if (!identity) throw new SchedulerError("NOT_FOUND");
      if (identity.nodeId) await this.lockNode(tx, identity.nodeId);
      await this.lockTask(tx, identity.taskId);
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
      await recordFailedCandidateRun(tx, run, "RUN_LOCK_RELEASED");
      if (run.nodeId) await this.syncNodeSlots(tx, run.nodeId);
      return runRecord(released!);
    });
    await this.deliveryService?.discard(releasedRun.runId, releasedRun.fence);
    return releasedRun;
  }

  async readRun(
    workspaceId: string,
    runId: string,
    userId: string,
    afterSeq: number,
    limit?: number,
    options?: { requireActiveProject: boolean },
  ) {
    return this.database.transaction(
      async (tx) => {
        const [entry] = await tx
          .select({ run: runs, projectArchivedAt: projects.archivedAt })
          .from(runs)
          .innerJoin(projects, eq(projects.id, runs.projectId))
          .where(and(eq(runs.workspaceId, workspaceId), eq(runs.runId, runId)));
        if (!entry) throw new SchedulerError("NOT_FOUND");
        const { run, projectArchivedAt } = entry;
        await assertProjectVisible(userId, run.projectId, tx);
        if (options?.requireActiveProject) assertProjectActive(projectArchivedAt);
        const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.runId, runId))
          .orderBy(desc(deliveries.fence)).limit(1);
        const query = tx
          .select()
          .from(events)
          .where(and(eq(events.runId, runId), gt(events.seq, afterSeq), lte(events.seq, run.lastAckedSeq)))
          .orderBy(asc(events.seq));
        const rows = await (limit === undefined ? query : query.limit(limit));
        return { run: publicRun(runRecord(run), publicDelivery(delivery)), delivery: publicDelivery(delivery), events: rows.map(eventRecord) };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async listTaskRuns(workspaceId: string, taskId: string, userId: string, limit: number, cursor?: { createdAt: string; runId: string }) {
    return this.database.transaction(async tx => {
      const [task] = await tx.select({ projectId: tasks.projectId }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(eq(tasks.id, taskId), eq(projects.workspaceId, workspaceId)));
      if (!task) throw new SchedulerError("NOT_FOUND");
      await assertProjectVisible(userId, task.projectId, tx);
      const rows = await tx.select({ run: runs, cursorTime: sql<string>`to_char(${runs.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` })
        .from(runs).where(and(eq(runs.workspaceId, workspaceId), eq(runs.taskId, taskId), cursor ?
          sql`(${runs.createdAt}, ${runs.runId}) < (${cursor.createdAt}::timestamp, ${cursor.runId})` : undefined))
        .orderBy(desc(runs.createdAt), desc(runs.runId)).limit(limit + 1);
      const window = rows.slice(0, limit);
      const delivered = window.length ? await tx.selectDistinctOn([deliveries.runId]).from(deliveries)
        .where(inArray(deliveries.runId, window.map(({ run }) => run.runId))).orderBy(asc(deliveries.runId), desc(deliveries.fence)) : [];
      const byRun = new Map(delivered.map(delivery => [delivery.runId, delivery]));
      const last = window.at(-1);
      const next = rows.length > limit && last ? [last.cursorTime, last.run.runId] : null;
      return { runs: window.map(({ run }) => publicRun(runRecord(run), publicDelivery(byRun.get(run.runId)))), next };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }
}

function stripFence(value: unknown) {
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "fence"));
  return value;
}
