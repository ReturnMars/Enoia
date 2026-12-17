import { inArray, and, desc, eq, isNull, or } from "drizzle-orm";
import {
  workflowGraphV2Schema,
  type WorkflowGraphV2,
} from "@enoia/workflow-engine";
import { z } from "zod";
import {
  artifactRevisionsTable as rev,
  artifactsTable as artifacts,
  roleRevisionsTable as versions,
  rolesTable as roles,
  projectRoleBindingsTable as bindings,
  workflowRevisionsTable as workflows,
  libraryDocumentsTable as docs,
  workflowInstancesTable as instances,
  acceptanceDecisionsTable as decisions,
  dependencyContractsTable as deps,
} from "../database/enoia-v2-schema";
import { chatSessionsTable as sessions } from "../database/enoia-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import { activeProfile } from "./v2-backend-directory";
import { bad } from "./v2-command-common";
import { ApiError } from "../errors/api-error";
import { hasPrdCapabilities } from "./v2-default-workflow";
import { loadSource } from "./v2-context-compiler";
import {
  startInput,
  startRevisionIds,
  switchInput,
  lockedState,
  liveAttempt,
  type Node,
  type Scope,
} from "./v2-delivery-state";
import { assertV2WriterAllowedTx } from "./v2-project-writer";

export type ActorScope = Scope & { userId: string };
// Slice 1 executes only the PRD port/gate topology that it can enforce.
export function assertPrdCapabilities(
  node: Node,
  granted?: readonly string[],
) {
  if (
    (node.kind !== "produce" && node.kind !== "review") ||
    !hasPrdCapabilities(node.kind, node.requiredCapabilities) ||
    (granted && !hasPrdCapabilities(node.kind, granted))
  )
    throw bad(409, "CAPABILITY_MISSING");
}
export function prdNodes(graph: WorkflowGraphV2) {
  const nodes = pinnedPrdNodes(graph);
  if (!nodes.produce.outputs[0]?.required)
    throw bad(409, "UNSUPPORTED_DELIVERY_GRAPH");
  return nodes;
}
// Historical instances can have an optional producer port. Acceptance still
// requires a current candidate and checks its evidence before approval.
export function pinnedPrdNodes(graph: WorkflowGraphV2) {
  const produce = graph.nodes.find((n) => n.kind === "produce"),
    review = graph.nodes.find((n) => n.kind === "review"),
    gate = graph.nodes.find((n) => n.kind === "human_gate");
  if (
    !produce ||
    !review ||
    !gate ||
    !("roleRevisionId" in produce.owner) ||
    !("roleRevisionId" in review.owner) ||
    !("humanPolicyId" in gate.owner)
  )
    throw bad(409, "UNSUPPORTED_DELIVERY_GRAPH");
  assertPrdCapabilities(produce);
  assertPrdCapabilities(review);
  const noExecGates = [produce, review].every((n) =>
    [...n.entryGates, ...n.exitGates].every(
      (g) => g.kind === "schema_valid" || g.kind === "dependency",
    ),
  );
  const [prd] = produce.outputs,
    [report] = review.outputs;
  const follows = (from: Node, to: Node, kind: string) =>
    graph.edges.some(
      (edge) =>
        edge.from.node === from.key &&
        edge.to.node === to.key &&
        from.outputs.some(
          (p) => p.key === edge.from.port && p.artifactKind === kind,
        ) &&
        to.inputs.some(
          (p) => p.key === edge.to.port && p.artifactKind === kind,
        ),
    );
  const supported =
    graph.nodes.length === 3 &&
    graph.outputs.length === 1 &&
    graph.outputs[0]?.artifactKind === "prd" &&
    !produce.inputs.length &&
    produce.outputs.length === 1 &&
    prd?.artifactKind === "prd" &&
    review.inputs.length === 1 &&
    review.outputs.length === 1 &&
    report?.artifactKind === "review_report" &&
    review.reworkTarget === produce.key &&
    gate.reworkTarget === produce.key &&
    follows(produce, review, "prd") &&
    follows(review, gate, "review_report") &&
    follows(produce, gate, "prd") &&
    graph.edges.some(
      (e) =>
        e.from.node === gate.key &&
        e.to.node === "$workflow" &&
        e.to.port === graph.outputs[0]!.key,
    ) &&
    noExecGates &&
    gate.entryGates.every(
      (g) =>
        g.kind === "dependency" ||
        g.kind === "revision_current" ||
        g.kind === "schema_valid" ||
        (g.kind === "independent_verdict" && g.parameters.kind === "review"),
    ) &&
    gate.exitGates.every(
      (g) =>
        g.kind === "human_decision" &&
        "humanPolicyId" in gate.owner &&
        g.parameters.humanPolicyId === gate.owner.humanPolicyId,
    );
  if (!supported) throw bad(409, "UNSUPPORTED_DELIVERY_GRAPH");
  return { produce, review, gate };
}
export function acceptedPrdPorts(graph: WorkflowGraphV2, gate: Node) {
  return graph.edges
    .filter((e) =>
      e.from.node === gate.key &&
      e.to.node === "$workflow" &&
      gate.outputs.some((p) => p.key === e.from.port && p.artifactKind === "prd") &&
      graph.outputs.some((p) => p.key === e.to.port && p.artifactKind === "prd"),
    )
    .map((e) => e.to.port);
}

// Both writers hold the same exclusive project lock as decideAcceptance.
// Re-read on confirmation, so either this insert or approval satisfies the edge.
export async function artifactDependency(
  tx: Tx,
  s: Scope,
  d: { upstreamTaskId: string; outputPort: string },
) {
  const [row] = await tx
    .select({
      stage: instances.stage,
      currentNodeKey: instances.currentNodeKey,
      graph: workflows.graph,
      approvedRevisionId: decisions.candidateRevisionId,
    })
    .from(instances)
    .innerJoin(workflows, eq(workflows.id, instances.workflowRevisionId))
    .leftJoin(decisions, and(
      eq(decisions.instanceId, instances.id),
      eq(decisions.decision, "approved"),
      eq(decisions.candidateRevisionId, instances.currentCandidateRevisionId),
    ))
    .where(and(
      eq(instances.workspaceId, s.workspaceId),
      eq(instances.projectId, s.projectId),
      eq(instances.taskId, d.upstreamTaskId),
    ))
    .orderBy(desc(instances.createdAt), desc(instances.id))
    .limit(1);
  // Phase A can create a contract between tasks without workflow instances.
  if (!row) return;
  const graph = workflowGraphV2Schema.parse(row.graph);
  const { gate } = pinnedPrdNodes(graph);
  if (!acceptedPrdPorts(graph, gate).includes(d.outputPort))
    throw bad(409, "DEPENDENCY_TARGET_INVALID");
  if (row.stage !== "done") return { satisfiedRevisionId: null };
  if (row.currentNodeKey !== gate.key || !row.approvedRevisionId)
    throw bad(409, "DEPENDENCY_TARGET_INVALID");
  return { satisfiedRevisionId: row.approvedRevisionId };
}

export function dependencyStatus(satisfiedRevisionId: string | null) {
  return {
    satisfiedRevisionId,
    status: satisfiedRevisionId ? "satisfied" : "active",
    satisfiedAt: satisfiedRevisionId ? new Date() : null,
  } as const;
}

// A contract created by an older release after approval may still be active.
// Reports only preview the evidence. Writers recheck under the project lock.
export async function blockedDependency(
  tx: Tx,
  taskId: string,
  preview?: readonly (typeof deps.$inferSelect)[],
) {
  const active = preview
    ? preview.filter((d) => d.downstreamTaskId === taskId && d.status === "active")
    : await tx.select().from(deps)
        .where(and(eq(deps.downstreamTaskId, taskId), eq(deps.status, "active")));
  for (const edge of active) {
    if (edge.unlockOn !== "artifact_accepted" || edge.legacyRelationId) return true;
    let evidence;
    try {
      evidence = await artifactDependency(tx, edge, edge);
    } catch (error) {
      // Older contracts could name a port that was never an accepted PRD output.
      if (error instanceof ApiError && error.code === "DEPENDENCY_TARGET_INVALID") return true;
      throw error;
    }
    if (!evidence?.satisfiedRevisionId) return true;
    if (!preview)
      await tx.update(deps).set(dependencyStatus(evidence.satisfiedRevisionId))
        .where(and(eq(deps.id, edge.id), eq(deps.status, "active")));
  }
  return false;
}

export async function roleFor(
  tx: Tx,
  s: ActorScope,
  node: Node,
  override?: string | Record<string, string>,
  preview = false,
) {
  if (!("roleRevisionId" in node.owner))
    throw bad(409, "EXECUTION_ROLE_REQUIRED");
  const roleQuery = tx
    .select({ role: roles, revision: versions, binding: bindings })
    .from(versions)
    .innerJoin(roles, eq(roles.id, versions.roleId))
    .innerJoin(
      bindings,
      and(
        eq(bindings.roleRevisionId, versions.id),
        eq(bindings.projectId, s.projectId),
        eq(bindings.isActive, true),
      ),
    )
    .where(
      and(
        eq(versions.workspaceId, s.workspaceId),
        eq(versions.id, node.owner.roleRevisionId),
        isNull(roles.revokedAt),
      ),
    );
  const [row] = await (preview ? roleQuery : roleQuery.for("share"));
  if (!row) throw bad(409, "ROLE_BINDING_REQUIRED");
  const profileId =
    typeof override === "string"
      ? override
      : (override?.[node.key] ??
        override?.[row.role.key] ??
        override?.[row.role.id] ??
        row.binding.backendProfileId);
  const profile = await activeProfile(
    tx,
    s.workspaceId,
    profileId,
    s.userId,
    preview,
  );
  return { ...row, profile };
}
export async function sessionAllowed(
  tx: Tx,
  s: ActorScope,
  sessionId?: string,
  preview = false,
) {
  if (!sessionId) return;
  const query = tx
    .select({ id: sessions.sessionId })
    .from(sessions)
    .where(
      and(
        eq(sessions.workspaceId, s.workspaceId),
        eq(sessions.sessionId, sessionId),
        eq(sessions.createdBy, s.userId),
        or(isNull(sessions.projectId), eq(sessions.projectId, s.projectId)),
      ),
    );
  const [row] = await (preview ? query : query.for("share"));
  if (!row) throw bad(403, "SESSION_DENIED");
}
export async function planStart(
  tx: Tx,
  s: ActorScope,
  p: z.infer<typeof startInput>,
  preview = false,
) {
  const writer = await assertV2WriterAllowedTx(
    tx,
    s.workspaceId,
    s.projectId,
    undefined,
    preview,
  );
  await sessionAllowed(tx, s, p.sessionId, preview);
  const query = tx
    .select({ version: workflows })
    .from(workflows)
    .innerJoin(
      docs,
      and(
        eq(docs.id, workflows.libraryDocumentId),
        eq(docs.publishedRevisionId, workflows.libraryRevisionId),
      ),
    )
    .where(
      and(
        eq(workflows.workspaceId, s.workspaceId),
        p.workflowRevisionId
          ? eq(workflows.id, p.workflowRevisionId)
          : eq(
              workflows.workflowKey,
              p.workflowKey ?? writer.row!.defaultWorkflowKey ?? "",
            ),
        eq(docs.lifecycleState, "published"),
        or(eq(docs.projectId, s.projectId), isNull(docs.projectId)),
      ),
    )
    .orderBy(desc(workflows.version))
    .limit(1);
  const [workflow] = await (preview ? query : query.for("share"));
  if (
    !workflow ||
    (p.workflowKey && p.workflowKey !== workflow.version.workflowKey)
  )
    throw bad(409, "PUBLISHED_WORKFLOW_REQUIRED");
  const graph = workflowGraphV2Schema.parse(workflow.version.graph),
    { produce, review, gate } = prdNodes(graph);
  if (p.draftRevisionId) {
    const [draft] = await tx
      .select({ id: rev.id })
      .from(rev)
      .innerJoin(artifacts, eq(artifacts.id, rev.artifactId))
      .where(
        and(
          eq(rev.id, p.draftRevisionId),
          eq(artifacts.workspaceId, s.workspaceId),
          eq(artifacts.projectId, s.projectId),
          eq(rev.kind, "delivery_plan"),
        ),
      );
    if (!draft) throw bad(409, "DELIVERY_DRAFT_REQUIRED");
  }
  const overrideKeys = new Set<string>();
  const nodes = [],
    inputRevisionIds = startRevisionIds(p);
  for (const n of [produce, review]) {
    const { role, revision, binding, profile } = await roleFor(
      tx,
      s,
      n,
      p.roleBackendOverrides,
      preview,
    );
    assertPrdCapabilities(
      n,
      n.requiredCapabilities.filter(
        (c) =>
          role.hardCapabilityCeiling.includes(c) &&
          binding.narrowedCapabilities.includes(c) &&
          profile.capabilities.includes(c),
      ),
    );
    for (const artifactRevisionId of inputRevisionIds)
      await loadSource(
        tx,
        { ...s, dataDestination: profile.dataBoundary },
        { artifactRevisionId },
        "untrusted_task_and_tool_output",
        false,
        preview,
      );
    for (const key of [n.key, role.key, role.id]) overrideKeys.add(key);
    nodes.push({
      nodeKey: n.key,
      roleKey: role.key,
      roleId: role.id,
      roleRevisionId: revision.id,
      bindingId: binding.id,
      profileId: profile.id,
      backendProfileId: profile.id,
      displayName: profile.displayName,
      kind: profile.kind,
      model: profile.model,
      dataBoundary: profile.dataBoundary,
      billingKind: profile.billingKind,
      billingOwner: profile.ownerUserId ?? s.workspaceId,
    });
  }
  if (
    Object.keys(p.roleBackendOverrides ?? {}).some((k) => !overrideKeys.has(k))
  )
    throw bad(400, "UNKNOWN_ROLE_OVERRIDE");
  const dependencies = [];
  for (const d of p.dependencies ?? []) {
    const target = await artifactDependency(tx, s, d);
    if (!target) throw bad(409, "DEPENDENCY_TARGET_INVALID");
    dependencies.push({ ...d, ...target });
  }
  if (
    new Set(
      dependencies.map((d) => JSON.stringify([d.upstreamTaskId, d.outputPort])),
    ).size !== dependencies.length
  )
    throw bad(409, "DEPENDENCY_EXISTS");
  return {
    projectId: s.projectId,
    writerEpoch: writer.writerEpoch,
    workflowRevisionId: workflow.version.id,
    workflowKey: graph.key,
    workflowVersion: workflow.version.version,
    title: p.title,
    description: p.description,
    inputRevisions: await revisionRefs(tx, inputRevisionIds),
    entry: produce.key,
    humanGate: gate.owner,
    nodes,
    inputRevisionIds,
    dependencies,
    estimatedMaxTokens: p.estimatedMaxTokens ?? 128000,
    acceptanceCriteria: p.acceptanceCriteria,
    actorUserId: s.userId,
  };
}
async function revisionRefs(tx: Tx, ids: string[]) {
  const rows = await tx
    .select({
      revisionId: rev.id,
      artifactKind: rev.kind,
      revisionNo: rev.revisionNo,
      sha256: rev.sha256,
      bytes: rev.bytes,
    })
    .from(rev)
    .where(inArray(rev.id, ids))
    .orderBy(rev.id);
  return rows.map((r) => ({
    ...r,
    bytes: z.int().nonnegative().parse(Number(r.bytes)),
  }));
}
export async function requiredStandards(tx: Tx, s: Scope, mounted: string[]) {
  return tx
    .select({
      documentId: docs.id,
      title: docs.title,
      revisionId: rev.id,
      revisionNo: rev.revisionNo,
      sha256: rev.sha256,
    })
    .from(docs)
    .innerJoin(rev, eq(rev.id, docs.publishedRevisionId))
    .where(
      and(
        eq(docs.workspaceId, s.workspaceId),
        or(eq(docs.projectId, s.projectId), isNull(docs.projectId)),
        eq(docs.lifecycleState, "published"),
        or(
          eq(docs.libraryKind, "standard"),
          and(eq(docs.libraryKind, "process"), inArray(docs.id, mounted)),
        ),
      ),
    )
    .orderBy(docs.id);
}
export async function planSwitch(
  tx: Tx,
  s: ActorScope,
  p: z.infer<typeof switchInput>,
  preview = false,
) {
  await sessionAllowed(tx, s, p.sessionId, preview);
  const state = await lockedState(tx, s, p.taskId, p.instanceId, preview);
  if (await liveAttempt(tx, p.taskId, preview))
    throw bad(409, "ACTIVE_ATTEMPT_UNRECONCILED");
  const node = state.graph.nodes.find((n) => n.key === p.nodeKey);
  if (
    !node ||
    node.key !== state.instance.currentNodeKey ||
    node.kind === "human_gate"
  )
    throw bad(409, "INVALID_SWITCH_TARGET");
  if (
    node.kind === "review" &&
    !p.carriedRevisionIds.includes(
      state.instance.currentCandidateRevisionId ?? "",
    )
  )
    throw bad(409, "CANDIDATE_INPUT_REQUIRED");
  const { profile, binding } = await roleFor(
    tx,
    s,
    node,
    p.targetBackendProfileId,
    preview,
  );
  if (
    !node.requiredCapabilities.every(
      (c) =>
        profile.capabilities.includes(c) &&
        binding.narrowedCapabilities.includes(c),
    )
  )
    throw bad(409, "CAPABILITY_MISSING");
  for (const artifactRevisionId of p.carriedRevisionIds)
    await loadSource(
      tx,
      { ...s, dataDestination: profile.dataBoundary },
      { artifactRevisionId },
      "untrusted_task_and_tool_output",
      false,
      preview,
    );
  const fixedStandards = await requiredStandards(
    tx,
    s,
    binding.mountedDocumentIds,
  );
  for (const v of fixedStandards)
    await loadSource(
      tx,
      { ...s, dataDestination: profile.dataBoundary },
      { artifactRevisionId: v.revisionId },
      "published_standard",
      false,
      preview,
    );
  return {
    ...p,
    taskTitle: state.task.title,
    fixedStandards,
    fixedStandardRevisionIds: fixedStandards.map((d) => d.revisionId),
    carriedRevisions: await revisionRefs(tx, p.carriedRevisionIds),
    excludedSources: [
      "mounted_knowledge",
      "project_instructions_override",
      "prior_feedback",
      "chat_history",
      "shell_output",
      "memory",
      "session_cache",
    ],
    targetBackend: {
      profileId: profile.id,
      displayName: profile.displayName,
      kind: profile.kind,
      model: profile.model,
      dataBoundary: profile.dataBoundary,
      billingKind: profile.billingKind,
    },
    projectId: s.projectId,
    actorUserId: s.userId,
    bindingId: binding.id,
    writerEpoch: state.project.writerEpoch,
    statusRevision: state.instance.statusRevision,
    kind: profile.kind,
    model: profile.model,
    dataBoundary: profile.dataBoundary,
    billingKind: profile.billingKind,
    billingOwner: profile.ownerUserId ?? s.workspaceId,
  };
}
