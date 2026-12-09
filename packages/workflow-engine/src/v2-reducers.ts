import {
  V2_BACKEND_KINDS,
  V2_DATA_BOUNDARIES,
  type BackendKind,
  type Capability,
  type DataBoundary,
  type V2_STAGES,
  type V2_DISPOSITIONS,
} from "./v2-graph.ts";

type EvidenceKind = "review" | "qa";
export function evaluateCandidateEvidenceQualification(input: {
  currentRevisionId: string;
  requiredKinds: readonly EvidenceKind[];
  reviews: readonly {
    kind: EvidenceKind;
    subjectRevisionId: string;
    isIndependent: boolean;
    verdict: string;
    p0Count: number;
  }[];
}) {
  const conflicting = new Set<EvidenceKind>();
  const passing = new Set<EvidenceKind>(),
    reasons = new Set<string>();
  for (const review of input.reviews) {
    const failures = [];
    if (review.subjectRevisionId !== input.currentRevisionId) failures.push("STALE_REVISION");
    if (review.isIndependent !== true) failures.push("NOT_INDEPENDENT");
    if (review.p0Count !== 0) failures.push("HAS_P0");
    if (review.verdict !== (review.kind === "review" ? "approve" : "pass"))
      failures.push("NON_PASSING_VERDICT");
    if (review.subjectRevisionId === input.currentRevisionId && failures.length) conflicting.add(review.kind);
    if (!failures.length) passing.add(review.kind);
    for (const f of failures) reasons.add(f);
  }
  const missingKinds = input.requiredKinds.filter((k) => !passing.has(k) || conflicting.has(k));
  return { qualified: !missingKinds.length, missingKinds, disqualifiedReasons: [...reasons] };
}
type Dependency = { upstreamTaskId: string; downstreamTaskId: string };
export function hasDependencyCycle(existingEdges: readonly Dependency[], newEdge: Dependency) {
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const { upstreamTaskId: source, downstreamTaskId: target } of [...existingEdges, newEdge]) {
    const targets = outgoing.get(source) ?? [];
    targets.push(target);
    outgoing.set(source, targets);
    if (!indegree.has(source)) indegree.set(source, 0);
    indegree.set(target, (indegree.get(target) ?? 0) + 1);
  }
  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id);
  for (let i = 0; i < ready.length; i++) {
    for (const target of outgoing.get(ready[i]!) ?? []) {
      const remaining = indegree.get(target)! - 1;
      indegree.set(target, remaining);
      if (remaining === 0) ready.push(target);
    }
  }
  return ready.length !== indegree.size;
}
export type V2Stage = (typeof V2_STAGES)[number];
export type V2Disposition = (typeof V2_DISPOSITIONS)[number];
export function projectStageToColumn({
  stage,
  disposition,
  columns,
}: {
  stage: V2Stage;
  disposition: V2Disposition;
  columns: Record<V2Stage, string> & Partial<Record<"blocked" | "cancelled", string | null>>;
}) {
  const dedicated = disposition !== "normal" ? columns[disposition] : null;
  return {
    columnId: dedicated ?? columns[stage],
    stage,
    disposition,
    badge: !dedicated && disposition !== "normal" ? disposition : null,
  };
}
export type BillingOwner = { kind: "workspace"; workspaceId: string } | { kind: "personal"; userId: string };
export interface BackendMatchInput {
  backendKind: BackendKind;
  profileDisabled: boolean;
  memberAuthorized: boolean;
  backendOnline: boolean;
  quotaPaused: boolean;
  requiredCapabilities: readonly Capability[];
  workspaceHardCeiling: readonly Capability[];
  projectNarrowedCapabilities: readonly Capability[];
  nodeGrantedCapabilities: readonly Capability[];
  backendVerifiedCapabilities: readonly Capability[];
  backendDataBoundary: DataBoundary | null;
  inputs: readonly { allowedBoundaries: readonly DataBoundary[] }[];
  billingOwner: BillingOwner;
  workspaceId: string;
  initiatorUserId: string | null;
  costCapMicros?: number;
  backendSupportsHardCostCap: boolean;
  deadlineAt: string;
  expectedBillingOwner?: BillingOwner;
}
export function matchRoleExecutionBackend(i: BackendMatchInput, now = Date.now()) {
  const deny = <C extends string>(code: C) => ({ ok: false, code }) as const;
  if (!V2_BACKEND_KINDS.includes(i.backendKind)) return deny("BACKEND_KIND_UNSUPPORTED");
  if (i.profileDisabled !== false) return deny("BACKEND_DISABLED");
  if (i.memberAuthorized !== true) return deny("FORBIDDEN");
  if (i.backendOnline !== true) return deny("BACKEND_OFFLINE");
  if (i.quotaPaused !== false) return deny("QUOTA_PAUSED");
  for (const c of new Set([...i.nodeGrantedCapabilities, ...i.requiredCapabilities])) {
    if (
      ![i.workspaceHardCeiling, i.projectNarrowedCapabilities, i.nodeGrantedCapabilities].every((s) =>
        s.includes(c),
      )
    )
      return deny("CAPABILITY_EXCEEDS_CEILING");
    if (
      !i.backendVerifiedCapabilities.includes(c) ||
      (i.backendKind === "direct_llm_api" &&
        ["exec_test", "repo_write_worktree", "repo_read", "platform_cli"].includes(c))
    )
      return deny("CAPABILITY_MISSING");
  }
  const boundary = i.backendDataBoundary;
  if (
    !boundary ||
    !V2_DATA_BOUNDARIES.includes(boundary) ||
    i.inputs.some((item) => !item.allowedBoundaries.includes(boundary))
  )
    return deny("DATA_BOUNDARY_DENIED");
  const owner = i.billingOwner;
  if (
    !(owner.kind === "personal"
      ? typeof i.initiatorUserId === "string" &&
        i.initiatorUserId.length > 0 &&
        owner.userId === i.initiatorUserId
      : owner.kind === "workspace" && owner.workspaceId === i.workspaceId)
  )
    return deny("BILLING_OWNER_MISMATCH");
  const expected = i.expectedBillingOwner;
  if (
    expected &&
    (expected.kind === "personal"
      ? owner.kind !== "personal" || owner.userId !== expected.userId
      : owner.kind !== "workspace" || owner.workspaceId !== expected.workspaceId)
  )
    return deny("BILLING_OWNER_MISMATCH");
  if (
    i.costCapMicros !== undefined &&
    (!Number.isSafeInteger(i.costCapMicros) || i.costCapMicros < 0 || i.backendSupportsHardCostCap !== true)
  )
    return deny("COST_CAP_UNENFORCEABLE");
  if (!(Date.parse(i.deadlineAt) > now)) return deny("DEADLINE_EXPIRED");
  return { ok: true } as const;
}
