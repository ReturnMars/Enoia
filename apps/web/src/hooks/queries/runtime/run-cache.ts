import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  GetRunDetailResponse,
  ListTaskRunsResponse,
  RunDelivery,
  RunDeliveryStatus,
  RunStatus,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";
import { runtimesQueryKey } from "./runtime-cache";

export function taskRunsQueryKey(workspaceId: string, taskId: string) {
  return ["enoia-task-runs", workspaceId, taskId] as const;
}

export function taskWorkflowStateQueryKey(workspaceId: string, taskId: string) {
  return ["enoia-task-workflow-state", workspaceId, taskId] as const;
}

export function taskAcceptanceQueryKey(workspaceId: string, taskId: string) {
  return ["enoia-task-acceptance", workspaceId, taskId] as const;
}

export function runDetailQueryKey(workspaceId: string, runId: string) {
  return ["enoia-run-detail", workspaceId, runId] as const;
}

export function projectBindingQueryKey(workspaceId: string, projectId: string) {
  return ["enoia-project-binding", workspaceId, projectId] as const;
}

export function isActiveRunStatus(status: RunStatus): boolean {
  return status === "queued" || status === "offered" || status === "running";
}

export function isReconcileRunStatus(status: RunStatus): boolean {
  return status === "interrupted" || status === "reconcile_required";
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "timed_out"
  );
}

/**
 * Determines whether a Run should actively maintain a live SSE stream:
 * - Active lifecycle states (`queued`, `offered`, `running`), OR
 * - Unreleased `interrupted` runs (`releasedAt === null`), which may recover
 *   in place to `running` once the Runtime node reconnects (`RESUME`), OR
 * - `succeeded` where:
 *   - `delivery !== null` and `delivery.status` is `"pending"` or `"pushed"`, OR
 *   - `delivery === null` AND `run.snapshot.deliveryEnabled === true` AND `run.resultSummary?.hasCommits === true`
 *     (runs with no new commits never create a delivery record and must not stay connected).
 */
export function shouldStreamRun(
  run:
    | Pick<
        TaskRun,
        "status" | "snapshot" | "delivery" | "resultSummary" | "releasedAt"
      >
    | null
    | undefined,
  delivery?: Pick<RunDelivery, "status"> | null,
): boolean {
  if (!run) return false;
  if (isActiveRunStatus(run.status)) {
    return true;
  }
  if (run.status === "interrupted" && run.releasedAt === null) {
    return true;
  }
  if (run.status === "succeeded") {
    const effectiveDelivery = delivery !== undefined ? delivery : run.delivery;
    if (effectiveDelivery !== null) {
      return (
        effectiveDelivery.status === "pending" ||
        effectiveDelivery.status === "pushed"
      );
    }
    return (
      run.snapshot.deliveryEnabled === true &&
      run.resultSummary?.hasCommits === true
    );
  }
  return false;
}

export function hasUnreleasedRun(runs: readonly TaskRun[]): boolean {
  return runs.some((run) => run.releasedAt === null);
}

export function mergeRunEvents(
  existing: readonly TaskRunEvent[],
  incoming: readonly TaskRunEvent[],
): TaskRunEvent[] {
  if (incoming.length === 0) return [...existing];
  if (existing.length === 0) {
    return [...incoming].sort((left, right) => left.seq - right.seq);
  }
  const bySeq = new Map<number, TaskRunEvent>();
  for (const event of existing) {
    bySeq.set(event.seq, event);
  }
  for (const event of incoming) {
    bySeq.set(event.seq, event);
  }
  return Array.from(bySeq.values()).sort((left, right) => left.seq - right.seq);
}

const DELIVERY_STATUS_RANK: Record<RunDeliveryStatus, number> = {
  pending: 1,
  pushed: 2,
  failed: 3,
  pr_created: 4,
};

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return Date.parse(iso);
}

function isDeliveryFresher(
  candidate: RunDelivery | null,
  baseline: RunDelivery | null,
): boolean {
  if (!candidate) return false;
  if (!baseline) return true;
  if (candidate.fence !== baseline.fence) {
    return candidate.fence > baseline.fence;
  }
  const candUpdated = parseTimestampMs(candidate.updatedAt);
  const baseUpdated = parseTimestampMs(baseline.updatedAt);
  if (
    Number.isFinite(candUpdated) &&
    Number.isFinite(baseUpdated) &&
    candUpdated !== baseUpdated
  ) {
    return candUpdated > baseUpdated;
  }
  if (candidate.status === "pr_created" && baseline.status !== "pr_created") {
    return true;
  }
  if (baseline.status === "pr_created" && candidate.status !== "pr_created") {
    return false;
  }
  if (candidate.pushedAt && !baseline.pushedAt) return true;
  if (baseline.pushedAt && !candidate.pushedAt) return false;
  return (
    DELIVERY_STATUS_RANK[candidate.status] >
    DELIVERY_STATUS_RANK[baseline.status]
  );
}

function pickFresherDelivery(
  existing: RunDelivery | null,
  incoming: RunDelivery | null,
): RunDelivery | null {
  if (!existing) return incoming;
  if (!incoming) return existing;
  return isDeliveryFresher(existing, incoming) ? existing : incoming;
}

/**
 * Compares two snapshots of the same `runId`:
 * - Higher `fence` always wins.
 * - On the same `fence`:
 *   - Released (`releasedAt !== null`) beats unreleased (`releasedAt === null`).
 *   - True irreversible terminal status (`succeeded | failed | cancelled | timed_out`)
 *     never regresses to a non-terminal status.
 *   - Between non-terminal states (including legitimate same-fence recovery
 *     such as `interrupted -> running`) or two terminal states, strictly newer
 *     `updatedAt` wins, breaking ties by strictly higher `lastAckedSeq`.
 */
export function isExistingRunFresher(
  existing: TaskRun,
  incoming: TaskRun,
): boolean {
  if (existing.fence !== incoming.fence) {
    return existing.fence > incoming.fence;
  }
  if (existing.releasedAt !== null && incoming.releasedAt === null) {
    return true;
  }
  if (existing.releasedAt === null && incoming.releasedAt !== null) {
    return false;
  }
  const existingTerminal = isTerminalRunStatus(existing.status);
  const incomingTerminal = isTerminalRunStatus(incoming.status);
  if (existingTerminal && !incomingTerminal) {
    return true;
  }
  if (!existingTerminal && incomingTerminal) {
    return false;
  }

  const existingUpdated = parseTimestampMs(existing.updatedAt);
  const incomingUpdated = parseTimestampMs(incoming.updatedAt);
  if (
    Number.isFinite(existingUpdated) &&
    Number.isFinite(incomingUpdated) &&
    existingUpdated !== incomingUpdated
  ) {
    return existingUpdated > incomingUpdated;
  }

  if (existing.lastAckedSeq !== incoming.lastAckedSeq) {
    return existing.lastAckedSeq > incoming.lastAckedSeq;
  }

  return false;
}

export function mergeTaskRun(existing: TaskRun, incoming: TaskRun): TaskRun {
  if (existing.runId !== incoming.runId) {
    return incoming;
  }
  const keepExisting = isExistingRunFresher(existing, incoming);
  const preferred = keepExisting ? existing : incoming;
  const preferredDelivery = pickFresherDelivery(
    existing.delivery,
    incoming.delivery,
  );
  const highestAckedSeq = Math.max(
    preferred.lastAckedSeq,
    existing.lastAckedSeq,
    incoming.lastAckedSeq,
  );
  const baseSummary =
    preferred.resultSummary ?? existing.resultSummary ?? incoming.resultSummary;

  return {
    ...preferred,
    acpSessionId:
      preferred.acpSessionId ??
      existing.acpSessionId ??
      incoming.acpSessionId ??
      null,
    resolvedAgent:
      preferred.resolvedAgent ??
      existing.resolvedAgent ??
      incoming.resolvedAgent ??
      null,
    candidateId:
      preferred.candidateId ??
      existing.candidateId ??
      incoming.candidateId ??
      null,
    heterogeneousFallback:
      preferred.heterogeneousFallback ??
      existing.heterogeneousFallback ??
      incoming.heterogeneousFallback ??
      false,
    lastAckedSeq: highestAckedSeq,
    delivery: preferredDelivery,
    resultSummary: baseSummary
      ? { ...baseSummary, delivery: preferredDelivery }
      : null,
  };
}

/**
 * Merges a newly fetched `GET /runs/:runId` response with existing cached
 * realtime SSE state so a slow REST GET can never drop SSE-delivered events
 * or roll back a fresher `run`/`delivery` state, while still allowing
 * legitimate same-fence non-terminal transitions (`interrupted -> running`).
 */
export function mergeRunDetailResponse(
  existing: GetRunDetailResponse | undefined,
  incoming: GetRunDetailResponse,
): GetRunDetailResponse {
  if (!existing || existing.run.runId !== incoming.run.runId) {
    return {
      ...incoming,
      events: mergeRunEvents([], incoming.events),
    };
  }

  const mergedEvents = mergeRunEvents(existing.events, incoming.events);
  const highestEventSeq = mergedEvents.at(-1)?.seq ?? 0;
  const mergedRunBase = mergeTaskRun(
    {
      ...existing.run,
      delivery: existing.delivery ?? existing.run.delivery,
    },
    {
      ...incoming.run,
      delivery: incoming.delivery ?? incoming.run.delivery,
    },
  );

  const mergedRun: TaskRun = {
    ...mergedRunBase,
    lastAckedSeq: Math.max(mergedRunBase.lastAckedSeq, highestEventSeq),
  };

  return {
    run: mergedRun,
    delivery: mergedRun.delivery,
    events: mergedEvents,
  };
}

function sortTaskRunsDesc(runs: TaskRun[]): TaskRun[] {
  return [...runs].sort((left, right) => {
    const timeDiff = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return right.runId.localeCompare(left.runId);
  });
}

export function flattenTaskRunsPages(
  pages: readonly ListTaskRunsResponse[] | undefined,
): TaskRun[] {
  if (!pages || pages.length === 0) return [];
  const byId = new Map<string, TaskRun>();
  for (const page of pages) {
    for (const run of page.runs) {
      const existing = byId.get(run.runId);
      byId.set(run.runId, existing ? mergeTaskRun(existing, run) : run);
    }
  }
  return sortTaskRunsDesc(Array.from(byId.values()));
}

/**
 * Monotonically merges `InfiniteData<ListTaskRunsResponse>` inside TanStack
 * Query's `structuralSharing` so an in-flight page fetch or background refetch
 * can never overwrite fresher SSE-delivered run transitions.
 */
export function mergeTaskRunsInfiniteData(
  oldData: InfiniteData<ListTaskRunsResponse, string | undefined> | undefined,
  newData: InfiniteData<ListTaskRunsResponse, string | undefined>,
): InfiniteData<ListTaskRunsResponse, string | undefined> {
  if (!oldData || oldData.pages.length === 0) {
    return newData;
  }

  const existingById = new Map<string, TaskRun>();
  for (const page of oldData.pages) {
    for (const run of page.runs) {
      const prev = existingById.get(run.runId);
      existingById.set(run.runId, prev ? mergeTaskRun(prev, run) : run);
    }
  }

  return {
    ...newData,
    pages: newData.pages.map((page) => ({
      ...page,
      runs: page.runs.map((run) => {
        const existing = existingById.get(run.runId);
        return existing ? mergeTaskRun(existing, run) : run;
      }),
    })),
  };
}

export function upsertTaskRunInList(
  previous: ListTaskRunsResponse | undefined,
  run: TaskRun,
): ListTaskRunsResponse {
  const existingRuns = previous?.runs ?? [];
  const index = existingRuns.findIndex((item) => item.runId === run.runId);
  const nextRuns =
    index === -1
      ? [run, ...existingRuns]
      : existingRuns.map((item, idx) =>
          idx === index ? mergeTaskRun(item, run) : item,
        );

  return {
    runs: sortTaskRunsDesc(nextRuns),
    hasMore: previous?.hasMore ?? false,
    nextCursor: previous?.nextCursor ?? null,
  };
}

export function upsertTaskRunInInfinitePages(
  previous: InfiniteData<ListTaskRunsResponse, string | undefined> | undefined,
  run: TaskRun,
): InfiniteData<ListTaskRunsResponse, string | undefined> {
  if (!previous || previous.pages.length === 0) {
    return {
      pages: [{ runs: [run], hasMore: false, nextCursor: null }],
      pageParams: [undefined],
    };
  }

  let updatedExisting = false;
  const nextPages = previous.pages.map((page) => {
    const index = page.runs.findIndex((item) => item.runId === run.runId);
    if (index === -1) return page;
    updatedExisting = true;
    return {
      ...page,
      runs: page.runs.map((item, idx) =>
        idx === index ? mergeTaskRun(item, run) : item,
      ),
    };
  });

  if (!updatedExisting) {
    const firstPage = nextPages[0]!;
    nextPages[0] = {
      ...firstPage,
      runs: sortTaskRunsDesc([run, ...firstPage.runs]),
    };
  }

  return {
    ...previous,
    pages: nextPages,
  };
}

export function patchRunDeliveryInDetail(
  previous: GetRunDetailResponse | undefined,
  delivery: RunDelivery,
): GetRunDetailResponse | undefined {
  if (!previous) return previous;
  const preferredDelivery = pickFresherDelivery(
    previous.delivery ?? previous.run.delivery,
    delivery,
  );
  return {
    ...previous,
    delivery: preferredDelivery,
    run: {
      ...previous.run,
      delivery: preferredDelivery,
      resultSummary: previous.run.resultSummary
        ? { ...previous.run.resultSummary, delivery: preferredDelivery }
        : previous.run.resultSummary,
    },
  };
}

export function invalidateTaskExecutionCaches(
  queryClient: QueryClient,
  scope: {
    workspaceId: string;
    projectId: string;
    taskId: string;
    runId?: string;
  },
) {
  const { workspaceId, projectId, taskId, runId } = scope;
  const tasks: Array<Promise<unknown>> = [
    queryClient.invalidateQueries({
      queryKey: taskRunsQueryKey(workspaceId, taskId),
    }),
    queryClient.invalidateQueries({
      queryKey: taskWorkflowStateQueryKey(workspaceId, taskId),
    }),
    queryClient.invalidateQueries({
      queryKey: taskAcceptanceQueryKey(workspaceId, taskId),
    }),
    queryClient.invalidateQueries({ queryKey: ["task", taskId] }),
    queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
    queryClient.invalidateQueries({ queryKey: ["external-links", taskId] }),
    queryClient.invalidateQueries({
      queryKey: runtimesQueryKey(workspaceId),
    }),
  ];

  if (runId) {
    tasks.push(
      queryClient.invalidateQueries({
        queryKey: runDetailQueryKey(workspaceId, runId),
      }),
    );
  }

  return Promise.allSettled(tasks);
}
