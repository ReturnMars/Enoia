import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { Hono, type Context } from "hono";
import {
  workflowIdSchema as id,
  workflowGraphV2Schema,
  V2_STAGES,
  V2_DISPOSITIONS,
} from "@enoia/workflow-engine";
import type { ApiEnvironment } from "../api-environment";
import db from "../database";
import {
  taskTable as tasks,
  projectTable as projects,
} from "../database/schema";
import { projectEnoiaBindingsTable as repos } from "../database/enoia-schema";
import {
  workflowInstancesTable as instances,
  workflowRevisionsTable as workflows,
  deliveryProjectsTable as delivery,
  nodeAttemptsTable as attempts,
  reviewEvidenceTable as evidence,
  artifactRevisionsTable as revisions,
  acceptanceDecisionsTable as decisions,
  contextManifestsTable as manifests,
  contextReadsTable as reads,
  workflowEventsTable as events,
  dependencyContractsTable as deps,
  pendingActionsTable as actions,
  commandReceiptsTable as receipts,
  backendProfilesTable as profiles,
  libraryDocumentsTable as docs,
} from "../database/enoia-v2-schema";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import type { EnoiaTransaction as Tx } from "./guards";
import { isWorkspaceManager } from "./access";
import { authorized, bad, decode } from "./v2-command-common";
import {
  confirmationBlockedReason,
  publicAction,
  foreignPersonalProfiles,
  mayReadTasks,
  needsTaskRead,
  type Principal,
} from "./v2-command-gateway";
import { personalOwnerDenied } from "./v2-delivery-state";

import { approvalRole, qualify } from "./v2-acceptance";
import { isHumanInteractiveChain } from "./v2-actor-chain";
import { unavailableReason } from "./v2-backend-registry";

/** Keep common prefix and suffix, then express the changed range as a linear-size patch. */
export function lineDiff(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let head = 0,
    tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - tail - 1] === b[b.length - tail - 1]
  )
    tail++;
  return {
    startLine: head + 1,
    removed: a.slice(head, a.length - tail),
    added: b.slice(head, b.length - tail),
  };
}
const filters = z.strictObject({
  projectId: id.optional(),
  stage: z.enum(V2_STAGES).optional(),
  disposition: z.enum(V2_DISPOSITIONS).optional(),
  mine: z.enum(["true", "false"]).optional(),
});
type Access = {
  workspaceId: string;
  userId: string;
  role: string;
  p: Principal;
};
function visible(s: Access) {
  return and(
    eq(projects.workspaceId, s.workspaceId),
    isNull(projects.archivedAt),
    projectAccessCondition(s.userId, projects.id),
    eq(delivery.writerMode, "v2"),
  );
}
async function deliveries(tx: Tx, s: Access, q: z.infer<typeof filters> = {}) {
  await authorized(
    tx,
    s.userId,
    s.workspaceId,
    q.projectId,
    s.p.keyPermissions,
    { project: ["read"], task: ["read"] },
    "preview",
  );
  return tx
    .select({
      taskId: tasks.id,
      title: tasks.title,
      projectId: projects.id,
      instanceId: instances.id,
      stage: instances.stage,
      disposition: instances.disposition,
      dispositionReason: instances.dispositionReason,
      statusRevision: instances.statusRevision,
      currentCandidateRevisionId: instances.currentCandidateRevisionId,
      latestBackend: sql<unknown>`(select case when billing_owner->>'kind'='personal' and billing_owner->>'userId' is distinct from ${s.userId} then jsonb_build_object('kind',actual_backend_snapshot->>'kind','billingKind','personal','dataBoundary',data_boundary) else actual_backend_snapshot end from node_attempts where task_id=${tasks.id} order by fence desc limit 1)`,
      latestReview: sql<
        string | null
      >`(select verdict from review_evidence where task_id=${tasks.id} and subject_revision_id=${instances.currentCandidateRevisionId} order by created_at desc limit 1)`,
    })
    .from(instances)
    .innerJoin(tasks, eq(tasks.id, instances.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(delivery, eq(delivery.projectId, projects.id))
    .where(
      and(
        visible(s),
        sql`${tasks.status}<>'archived'`,
        q.projectId ? eq(projects.id, q.projectId) : undefined,
        q.stage ? eq(instances.stage, q.stage) : undefined,
        q.disposition ? eq(instances.disposition, q.disposition) : undefined,
        q.mine === "true"
          ? or(eq(instances.createdBy, s.userId), eq(tasks.userId, s.userId))
          : undefined,
      ),
    )
    .orderBy(desc(instances.updatedAt), instances.id);
}
async function visibleActions(tx: Tx, s: Access, actionId?: string) {
  return tx
    .select({ action: actions })
    .from(actions)
    .innerJoin(projects, eq(projects.id, actions.projectId))
    .innerJoin(delivery, eq(delivery.projectId, projects.id))
    .where(and(visible(s), actionId ? eq(actions.id, actionId) : undefined))
    .orderBy(desc(actions.createdAt));
}
async function actionView(
  tx: Tx,
  s: Access,
  a: typeof actions.$inferSelect,
  foreign: ReadonlySet<string>,
) {
  const interactive = isHumanInteractiveChain(s.p.chain),
    manager = isWorkspaceManager(s.role),
    expired = a.expiresAt <= new Date();
  const permitted =
    manager ||
    (a.command === "dependency.contract.create" &&
      (await roleHasWorkspacePermission(
        s.workspaceId,
        s.role,
        { project: ["update"] },
        tx,
      )));
  const blockedReason = !interactive
    ? "HUMAN_SESSION_REQUIRED"
    : !permitted
      ? "APPROVAL_REQUIRED"
      : a.status !== "pending"
        ? `ACTION_${a.status.toUpperCase()}`
        : expired
          ? "ACTION_EXPIRED"
          : await confirmationBlockedReason(tx, a.id, s.p);
  const [receipt] = await tx
    .select({
      id: receipts.id,
      result: receipts.resultRef,
      actorChain: receipts.actorChain,
      committedAt: receipts.committedAt,
    })
    .from(receipts)
    .where(eq(receipts.pendingActionId, a.id));
  return {
    action: publicAction(a, s.userId, foreign),
    canConfirm: !blockedReason,
    canCancel:
      interactive &&
      a.status === "pending" &&
      !expired &&
      (manager || a.initiatorUserId === s.userId),
    blockedReason,
    receipt: receipt ?? null,
  };
}
export function publicIsolationProof(
  isolationProof: unknown,
  privateProducer: boolean,
  privateReviewer: boolean,
) {
  const proof = z.record(z.string(), z.unknown()).parse(isolationProof);
  if (proof.mode !== "acp_runtime") return privateReviewer ? {} : proof;
  if (privateProducer) delete proof.producerSessionId;
  if (privateReviewer) {
    delete proof.acpSessionId;
    delete proof.nodeId;
  }
  return proof;
}
export async function deliveryReport(
  tx: Tx,
  s: Access,
  taskId: string,
  projectId?: string,
) {
  const [row] = await tx
    .select({
      task: tasks,
      i: instances,
      workflow: workflows,
      projectId: projects.id,
      name: projects.name,
      writerMode: delivery.writerMode,
      repo: repos.projectId,
    })
    .from(tasks)
    .innerJoin(instances, eq(instances.taskId, tasks.id))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(delivery, eq(delivery.projectId, projects.id))
    .innerJoin(workflows, eq(workflows.id, instances.workflowRevisionId))
    .leftJoin(repos, eq(repos.projectId, projects.id))
    .where(
      and(
        visible(s),
        eq(tasks.id, taskId),
        projectId ? eq(projects.id, projectId) : undefined,
      ),
    );
  if (!row) throw bad(404, "DELIVERY_NOT_FOUND");
  await authorized(
    tx,
    s.userId,
    s.workspaceId,
    row.projectId,
    s.p.keyPermissions,
    { project: ["read"], task: ["read"] },
    "preview",
  );
  const { i, task, workflow } = row,
    graph = workflowGraphV2Schema.parse(workflow.graph);
  const history = await tx
    .select()
    .from(events)
    .where(eq(events.instanceId, i.id))
    .orderBy(events.seq);
  const acceptanceCriteria =
    history[0]?.type === "instance.started"
      ? z
          .object({ acceptanceCriteria: z.array(z.string()) })
          .parse(history[0].payload).acceptanceCriteria
      : [];
  const versions = await tx
    .select({
      artifactId: revisions.artifactId,
      revisionId: revisions.id,
      revisionNo: revisions.revisionNo,
      sha256: revisions.sha256,
      bytes: sql<string>`${revisions.bytes}::text`.mapWith((v) =>
        z.int().nonnegative().parse(Number(v)),
      ),
      contentText: revisions.contentText,
      createdAt: revisions.createdAt,
      producerAttemptId: revisions.producerAttemptId,
    })
    .from(revisions)
    .where(eq(revisions.artifactId, i.currentCandidateArtifactId ?? ""))
    .orderBy(desc(revisions.revisionNo));
  const candidate =
      versions.find((v) => v.revisionId === i.currentCandidateRevisionId) ??
      null,
    previous = versions.find(
      (v) => candidate && v.revisionNo < candidate.revisionNo,
    );
  const allAttempts = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.instanceId, i.id))
      .orderBy(attempts.fence),
    producer =
      allAttempts.find((a) => a.id === candidate?.producerAttemptId) ?? null;
  const [manifest] = producer
    ? await tx
        .select()
        .from(manifests)
        .where(eq(manifests.attemptId, producer.id))
    : [];
  const contextReads = manifest
    ? await tx
        .select()
        .from(reads)
        .where(eq(reads.manifestId, manifest.id))
        .orderBy(reads.seq)
    : [];
  const libraryVersions = manifest
    ? await tx
        .select({
          documentId: docs.id,
          title: docs.title,
          libraryKind: docs.libraryKind,
          revisionId: revisions.id,
          revisionNo: revisions.revisionNo,
          sha256: revisions.sha256,
        })
        .from(revisions)
        .innerJoin(docs, eq(docs.artifactId, revisions.artifactId))
        .where(inArray(revisions.id, manifest.permittedRevisionIds))
    : [];
  const reviewRows = await tx
      .select()
      .from(evidence)
      .where(eq(evidence.taskId, taskId))
      .orderBy(evidence.createdAt),
    currentRevisionReviews = reviewRows.filter(
      (r) => r.subjectRevisionId === candidate?.revisionId,
    ),
    qualification = qualify(
      i.currentCandidateRevisionId,
      currentRevisionReviews,
    );
  const historyDecisions = await tx
    .select()
    .from(decisions)
    .where(eq(decisions.instanceId, i.id))
    .orderBy(decisions.createdAt);
  const dependencies = await tx
    .select()
    .from(deps)
    .where(
      or(eq(deps.upstreamTaskId, taskId), eq(deps.downstreamTaskId, taskId)),
    );
  const gate = graph.nodes.find((n) => n.kind === "human_gate");
  const common = !isHumanInteractiveChain(s.p.chain)
    ? "HUMAN_SESSION_REQUIRED"
    : !gate || !approvalRole(s.role, gate)
      ? "APPROVAL_REQUIRED"
      : task.status === "archived"
        ? "TASK_ARCHIVED"
        : i.closedAt
          ? "INSTANCE_CLOSED"
          : allAttempts.some((a) => !a.releasedAt)
            ? "ACTIVE_ATTEMPT_EXISTS"
            : !candidate
              ? "CANDIDATE_REQUIRED"
              : null;
  const blockedReason =
    common ??
    (!qualification.qualified
      ? "REVIEW_EVIDENCE_REQUIRED"
      : i.stage !== "waiting_acceptance" || i.disposition !== "normal"
        ? "NOT_WAITING_ACCEPTANCE"
        : dependencies.some(
              (d) => d.downstreamTaskId === taskId && d.status === "active",
            )
          ? "DEPENDENCY_BLOCKED"
          : null);
  const backends = await tx
    .select()
    .from(profiles)
    .where(
      and(
        eq(profiles.workspaceId, s.workspaceId),
        isNull(profiles.disabledAt),
        or(
          eq(profiles.billingKind, "workspace"),
          eq(profiles.ownerUserId, s.userId),
        ),
      ),
    )
    .orderBy(profiles.profileKey, desc(profiles.version), profiles.id);
  const availableBackendsForSwitch = [];
  for (const p of backends)
    availableBackendsForSwitch.push({
      profileId: p.id,
      kind: p.kind,
      model: p.model,
      dataBoundary: p.dataBoundary,
      billingKind: p.billingKind,
      online: !(await unavailableReason(tx, p)),
    });
  const proposals = await tx
    .select({
      id: actions.id,
      createdAt: actions.createdAt,
      command: actions.command,
      status: actions.status,
    })
    .from(actions)
    .leftJoin(receipts, eq(receipts.pendingActionId, actions.id))
    .where(
      and(
        eq(actions.projectId, row.projectId),
        or(
          sql`${receipts.resultRef}->>'taskId'=${taskId}`,
          sql`${actions.canonicalPayload}->>'taskId'=${taskId}`,
        ),
      ),
    );
  const foreign = await foreignPersonalProfiles(tx, s.workspaceId, s.userId);
  const isPrivate = (a: typeof attempts.$inferSelect) => {
    const owner = z
      .object({ kind: z.literal("personal"), userId: z.string() })
      .safeParse(a.billingOwner);
    return (
      foreign.has(a.backendProfileId) ||
      (owner.success && owner.data.userId !== s.userId)
    );
  };
  const publicAttempt = (a: typeof attempts.$inferSelect) =>
    isPrivate(a)
      ? {
          ...a,
          billingOwner: { kind: "personal" },
          backendProfileId: null,
          actualBackendSnapshot: {
            kind: z.object({ kind: z.string() }).parse(a.actualBackendSnapshot)
              .kind,
            dataBoundary: a.dataBoundary,
            billingKind: "personal",
          },
          releaseEvidence: null,
          executionRef: null,
        }
      : a;
  const publicReviews = reviewRows.map((r) => {
    const reviewer = allAttempts.find((a) => a.id === r.attemptId);
    const producerId = versions.find(
      (v) => v.revisionId === r.subjectRevisionId,
    )?.producerAttemptId;
    const source = allAttempts.find((a) => a.id === producerId);
    return {
      ...r,
      isolationProof: publicIsolationProof(
        r.isolationProof,
        !source || isPrivate(source),
        !reviewer || isPrivate(reviewer),
      ),
    };
  });
  const timeline = [
    ...history.map((e) => {
      const privateAttempt = allAttempts.some(
        (a) => a.id === e.attemptId && isPrivate(a),
      );
      const payload = z
        .object({
          targetBackendProfileId: z.string().optional(),
          nodes: z.array(z.object({ profileId: z.string() })).optional(),
        })
        .safeParse(e.payload);
      const privatePlan =
        payload.success &&
        (foreign.has(payload.data.targetBackendProfileId ?? "") ||
          payload.data.nodes?.some((n) => foreign.has(n.profileId)));
      return {
        at: e.occurredAt,
        type: e.type,
        data:
          privateAttempt || privatePlan
            ? { seq: e.seq, type: e.type, attemptId: e.attemptId }
            : e,
      };
    }),
    ...allAttempts.map((a) => ({
      at: a.createdAt,
      type: "attempt",
      data: { attemptId: a.id, state: a.state },
    })),
    ...publicReviews.map((r) => ({ at: r.createdAt, type: "review", data: r })),
    ...historyDecisions.map((d) => ({
      at: d.createdAt,
      type: "decision",
      data: d,
    })),
    ...proposals.map((p) => ({ at: p.createdAt, type: "proposal", data: p })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const executable = graph.nodes.some(
    (n) => n.kind !== "human_gate" && n.key === i.currentNodeKey,
  );
  const resumeBlockedReason = !isHumanInteractiveChain(s.p.chain)
    ? "HUMAN_SESSION_REQUIRED"
    : task.status === "archived"
      ? "TASK_ARCHIVED"
      : i.closedAt || i.disposition === "cancelled"
        ? "INSTANCE_CLOSED"
        : allAttempts.some((a) => !a.releasedAt)
          ? "ACTIVE_ATTEMPT_UNRECONCILED"
          : !executable
            ? "NODE_NOT_EXECUTABLE"
            : dependencies.some(
                  (d) => d.downstreamTaskId === taskId && d.status === "active",
                )
              ? "DEPENDENCY_BLOCKED"
              : !isWorkspaceManager(s.role) &&
                  !(await roleHasWorkspacePermission(
                    s.workspaceId,
                    s.role,
                    { task: ["update"] },
                    tx,
                  ))
                ? "FORBIDDEN"
                : (await personalOwnerDenied(
                      tx,
                      i,
                      i.currentNodeKey,
                      s.userId,
                      history,
                    ))
                  ? "PERSONAL_BACKEND_DENIED"
                  : null;
  return {
    project: {
      id: row.projectId,
      name: row.name,
      writerMode: row.writerMode,
      hasRepoBinding: !!row.repo,
    },
    task: {
      id: taskId,
      title: task.title,
      description: task.description,
      columnId: task.columnId,
      stage: i.stage,
      disposition: i.disposition,
      dispositionReason: i.dispositionReason,
      statusRevision: i.statusRevision,
    },
    workflow: {
      instanceId: i.id,
      workflowRevisionId: workflow.id,
      workflowKey: workflow.workflowKey,
      workflowVersion: workflow.version,
      currentNodeKey: i.currentNodeKey,
      reworkCounts: i.reworkCounts,
      closedAt: i.closedAt,
      graphNodes: graph.nodes,
      graphEdges: graph.edges,
    },
    acceptanceCriteria,
    currentCandidate: candidate,
    revisions: versions,
    diffFromPrevious:
      previous?.contentText != null && candidate?.contentText != null
        ? lineDiff(previous.contentText!, candidate.contentText!)
        : null,
    provenance: {
      producerAttempt: producer && publicAttempt(producer),
      actualBackendSnapshot: producer
        ? publicAttempt(producer).actualBackendSnapshot
        : null,
      billingOwner: producer ? publicAttempt(producer).billingOwner : null,
      dataBoundary: producer?.dataBoundary ?? null,
      usage: producer?.usage ?? {},
      contextManifest:
        manifest && foreign.has(manifest.backendProfileId)
          ? { ...manifest, backendProfileId: null }
          : (manifest ?? null),
      libraryVersions,
      contextReads,
    },
    review: {
      currentRevisionReviews: publicReviews.filter(
        (r) => r.subjectRevisionId === candidate?.revisionId,
      ),
      historicalReviews: publicReviews.filter(
        (r) => r.subjectRevisionId !== candidate?.revisionId,
      ),
      qualifiedForAcceptance: qualification.qualified,
      qualificationReason: qualification.qualified
        ? null
        : (qualification.disqualifiedReasons[0] ?? "REVIEW_EVIDENCE_REQUIRED"),
      unverifiedItems: [
        ...(!currentRevisionReviews.length ? ["独立审阅未验证"] : []),
        "运行测试未验证",
        "真实用户验收场景未验证",
      ],
    },
    acceptance: {
      canResume: !resumeBlockedReason,
      resumeBlockedReason,
      canApprove: !blockedReason,
      canReject:
        !common && ["in_review", "waiting_acceptance"].includes(i.stage),
      blockedReason,
      decisions: historyDecisions,
    },
    attempts: allAttempts.map((a) => ({
      ...publicAttempt(a),
      reconcileRequired:
        !a.releasedAt && ["stopping", "reconcile_required"].includes(a.state),
      pauseReason: i.dispositionReason,
    })),
    availableBackendsForSwitch,
    dependencies,
    timeline,
  };
}
async function inbox(tx: Tx, s: Access) {
  const taskRead = await mayReadTasks(
    tx,
    s.workspaceId,
    s.role,
    s.p.keyPermissions,
  );
  const foreign = await foreignPersonalProfiles(tx, s.workspaceId, s.userId);
  const views = [];
  for (const { action } of await visibleActions(tx, s)) {
    if (!taskRead && needsTaskRead(action.command)) continue;
    const {
      action: projected,
      canConfirm,
      canCancel,
      blockedReason,
    } = await actionView(tx, s, action, foreign);
    views.push({ ...projected, canConfirm, canCancel, blockedReason });
  }
  const pendingActions = views.filter((v) => v.canConfirm),
    recentActions = views
      .filter(
        (a) =>
          a.status !== "pending" &&
          (a.initiatorUserId === s.userId || isWorkspaceManager(s.role)),
      )
      .slice(0, 50);
  const list = taskRead ? await deliveries(tx, s) : [];
  const waitingAcceptance = [],
    blockedAlerts = [];
  if (isHumanInteractiveChain(s.p.chain))
    for (const d of list) {
      if (d.stage !== "waiting_acceptance" && d.disposition !== "blocked")
        continue;
      const report = await deliveryReport(tx, s, d.taskId);
      if (
        d.stage === "waiting_acceptance" &&
        (report.acceptance.canApprove || report.acceptance.canReject)
      )
        waitingAcceptance.push(d);
      if (
        d.disposition === "blocked" &&
        report.acceptance.blockedReason !== "APPROVAL_REQUIRED"
      )
        blockedAlerts.push(d);
    }
  return {
    counts: {
      pendingActions: pendingActions.length,
      waitingAcceptance: waitingAcceptance.length,
      blocked: blockedAlerts.length,
      total:
        pendingActions.length + waitingAcceptance.length + blockedAlerts.length,
    },
    pendingActions,
    recentActions,
    waitingAcceptance,
    blockedAlerts,
  };
}
type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer E)[]
    ? Wire<E>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;
export type DeliveryReportDTO = Wire<
  Awaited<ReturnType<typeof deliveryReport>>
>;
export type InboxDTO = Wire<Awaited<ReturnType<typeof inbox>>>;
export type ActionDetailDTO = Wire<Awaited<ReturnType<typeof actionView>>>;
export type DeliveriesDTO = {
  deliveries: Wire<Awaited<ReturnType<typeof deliveries>>>;
};
export function deliveryReadRoutes(
  principal: (c: Context<ApiEnvironment>) => Principal,
) {
  async function read<T>(
    c: Context<ApiEnvironment>,
    fn: (tx: Tx, s: Access) => Promise<T>,
  ) {
    const p = principal(c),
      userId = p.chain.initiatorUserId!,
      workspaceId = decode(id, c.req.param("workspaceId"));
    return db.transaction(
      async (tx) => {
        const role = await authorized(
          tx,
          userId,
          workspaceId,
          undefined,
          p.keyPermissions,
          { project: ["read"] },
          "preview",
        );
        return fn(tx, { p, userId, workspaceId, role });
      },
      { isolationLevel: "repeatable read" },
    );
  }
  return new Hono<ApiEnvironment>()
    .get("/projects", async (c) =>
      c.json({
        projects: await read(c, (tx, s) =>
          tx
            .select({
              id: projects.id,
              name: projects.name,
              slug: projects.slug,
              defaultWorkflowKey: delivery.defaultWorkflowKey,
              writerEpoch: delivery.writerEpoch,
            })
            .from(projects)
            .innerJoin(delivery, eq(delivery.projectId, projects.id))
            .where(visible(s))
            .orderBy(projects.name, projects.id),
        ),
      }),
    )
    .get("/inbox", async (c) => c.json(await read(c, inbox)))
    .get("/actions/:actionId", async (c) =>
      c.json(
        await read(c, async (tx, s) => {
          const [a] = await visibleActions(
            tx,
            s,
            decode(id, c.req.param("actionId")),
          );
          if (!a) throw bad(404, "ACTION_NOT_FOUND");
          if (
            needsTaskRead(a.action.command) &&
            !(await mayReadTasks(tx, s.workspaceId, s.role, s.p.keyPermissions))
          )
            throw bad(403, "FORBIDDEN");
          return actionView(
            tx,
            s,
            a.action,
            await foreignPersonalProfiles(tx, s.workspaceId, s.userId),
          );
        }),
      ),
    )
    .get("/deliveries", async (c) =>
      c.json({
        deliveries: await read(c, (tx, s) =>
          deliveries(tx, s, decode(filters, c.req.query())),
        ),
      }),
    )
    .get("/tasks/:taskId/delivery-report", async (c) =>
      c.json(
        await read(c, (tx, s) =>
          deliveryReport(
            tx,
            s,
            decode(id, c.req.param("taskId")),
            decode(id.optional(), c.req.query("projectId")),
          ),
        ),
      ),
    );
}
