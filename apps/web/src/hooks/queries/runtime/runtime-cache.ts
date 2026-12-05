import type { RuntimeNodeSummary } from "@/types/runtime";

export function runtimesQueryKey(workspaceId: string) {
  return ["runtimes", workspaceId] as const;
}

const VALID_STATUSES = new Set(["online", "offline", "draining", "revoked"]);
const VALID_VISIBILITIES = new Set(["team", "personal", "shared"]);
const VALID_DEPLOYMENT_KINDS = new Set(["managed", "local"]);

let logicalClock = 0;
const nodeRealtimeSeq = new Map<string, number>();

function nodeStampKey(workspaceId: string, nodeId: string): string {
  return `${workspaceId}:${nodeId}`;
}

export function nextRuntimeClock(): number {
  logicalClock += 1;
  return logicalClock;
}

export function recordNodeRealtimeSeq(
  workspaceId: string,
  nodeId: string,
): number {
  const seq = nextRuntimeClock();
  nodeRealtimeSeq.set(nodeStampKey(workspaceId, nodeId), seq);
  return seq;
}

export function getNodeRealtimeSeq(
  workspaceId: string,
  nodeId: string,
): number {
  return nodeRealtimeSeq.get(nodeStampKey(workspaceId, nodeId)) ?? 0;
}

export function resetRuntimeCacheTrackingForTests(): void {
  logicalClock = 0;
  nodeRealtimeSeq.clear();
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isRuntimeNodeSummary(
  value: unknown,
): value is RuntimeNodeSummary {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.nodeId === "string" &&
    typeof candidate.workspaceId === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.ownerUserId === "string" &&
    typeof candidate.ownerName === "string" &&
    typeof candidate.status === "string" &&
    VALID_STATUSES.has(candidate.status) &&
    typeof candidate.visibility === "string" &&
    VALID_VISIBILITIES.has(candidate.visibility) &&
    typeof candidate.deploymentKind === "string" &&
    VALID_DEPLOYMENT_KINDS.has(candidate.deploymentKind) &&
    isNullableString(candidate.platformOs) &&
    isNullableString(candidate.platformArch) &&
    isStringArray(candidate.agents) &&
    isStringArray(candidate.repoIds) &&
    typeof candidate.maxConcurrency === "number" &&
    Number.isFinite(candidate.maxConcurrency) &&
    typeof candidate.activeRunCount === "number" &&
    Number.isFinite(candidate.activeRunCount) &&
    typeof candidate.sessionEpoch === "number" &&
    Number.isFinite(candidate.sessionEpoch) &&
    isNullableString(candidate.lastSeenAt) &&
    typeof candidate.createdAt === "string" &&
    isNullableString(candidate.revokedAt) &&
    typeof candidate.canManage === "boolean"
  );
}

function parseTimestamp(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns true if `incoming` is demonstrably older than `existing` and must be ignored.
 */
export function isStaleRuntimeUpdate(
  existing: RuntimeNodeSummary,
  incoming: RuntimeNodeSummary,
): boolean {
  if (existing.status === "revoked" && incoming.status !== "revoked") {
    return true;
  }
  if (incoming.status === "revoked" && existing.status !== "revoked") {
    return false;
  }

  if (incoming.sessionEpoch < existing.sessionEpoch) {
    return true;
  }
  if (incoming.sessionEpoch > existing.sessionEpoch) {
    return false;
  }

  const existingSeen = parseTimestamp(existing.lastSeenAt);
  const incomingSeen = parseTimestamp(incoming.lastSeenAt);
  if (existingSeen !== null) {
    if (incomingSeen === null) {
      return true;
    }
    if (incomingSeen < existingSeen) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true if `incoming` carries strictly newer monotonic progress than `existing`.
 */
export function isStrictlyNewerRuntimeUpdate(
  existing: RuntimeNodeSummary,
  incoming: RuntimeNodeSummary,
): boolean {
  if (incoming.status === "revoked" && existing.status !== "revoked") {
    return true;
  }
  if (incoming.sessionEpoch > existing.sessionEpoch) {
    return true;
  }
  if (incoming.sessionEpoch < existing.sessionEpoch) {
    return false;
  }

  const existingSeen = parseTimestamp(existing.lastSeenAt);
  const incomingSeen = parseTimestamp(incoming.lastSeenAt);
  if (
    incomingSeen !== null &&
    (existingSeen === null || incomingSeen > existingSeen)
  ) {
    return true;
  }

  return false;
}

export function upsertRuntimeNode(
  current: RuntimeNodeSummary[] | undefined,
  nextNode: RuntimeNodeSummary,
): RuntimeNodeSummary[] {
  if (!current || current.length === 0) {
    return [nextNode];
  }

  const index = current.findIndex((item) => item.nodeId === nextNode.nodeId);
  if (index === -1) {
    return [nextNode, ...current];
  }

  const existing = current[index];
  if (isStaleRuntimeUpdate(existing, nextNode)) {
    return current;
  }

  const next = [...current];
  next[index] = nextNode;
  return next;
}

/**
 * Merges an authoritative GET list started at `fetchStartedSeq` against the current cache:
 * - Preserves nodes absent from `fetched` ONLY when they received a realtime SSE/mutation
 *   update strictly after `fetchStartedSeq` (so a stale GET cannot erase a newly SSE-created
 *   node from another tab, while RBAC role narrowing still removes older absent nodes).
 * - Prevents an in-flight GET started before a newer SSE/mutation update from reverting state.
 */
export function mergeAuthoritativeRuntimesList(
  workspaceId: string,
  previous: RuntimeNodeSummary[] | undefined,
  fetched: RuntimeNodeSummary[],
  fetchStartedSeq: number,
): RuntimeNodeSummary[] {
  if (!previous || previous.length === 0) {
    return fetched;
  }

  const previousById = new Map(previous.map((node) => [node.nodeId, node]));
  const fetchedIds = new Set<string>();

  const merged = fetched.map((incoming) => {
    fetchedIds.add(incoming.nodeId);
    const existing = previousById.get(incoming.nodeId);
    if (!existing) {
      return incoming;
    }

    if (isStaleRuntimeUpdate(existing, incoming)) {
      return existing;
    }

    const realtimeSeq = getNodeRealtimeSeq(workspaceId, incoming.nodeId);
    if (
      realtimeSeq > fetchStartedSeq &&
      !isStrictlyNewerRuntimeUpdate(existing, incoming)
    ) {
      return existing;
    }

    return incoming;
  });

  const newerRealtimeOnly = previous.filter(
    (node) =>
      !fetchedIds.has(node.nodeId) &&
      getNodeRealtimeSeq(workspaceId, node.nodeId) > fetchStartedSeq,
  );

  return newerRealtimeOnly.length > 0
    ? [...newerRealtimeOnly, ...merged]
    : merged;
}
