import { useQuery } from "@tanstack/react-query";
import { getTaskAcceptance } from "@/fetchers/runtime/get-task-acceptance";
import type {
  TaskAcceptanceResponse,
  TaskCandidateStatus,
} from "@/types/runtime";
import { taskAcceptanceQueryKey } from "./run-cache";

export const TASK_ACCEPTANCE_POLL_INTERVAL_MS = 5_000;
export const TASK_ACCEPTANCE_IDLE_POLL_INTERVAL_MS = 15_000;

const POLLING_CANDIDATE_STATUSES = new Set<TaskCandidateStatus>([
  "pending_review",
  "in_review",
  "pending_qa",
  "in_qa",
]);

const ACTIVE_WAITING_REASONS = new Set<string>([
  "AUTO_REVIEW_PENDING",
  "AUTO_QA_PENDING",
  "AUTO_REWORK_PENDING",
  "HUMAN_REWORK_PENDING",
  "NO_ELIGIBLE_REVIEWER_NODE",
  "HETEROGENEOUS_NODE_REQUIRED",
  "NO_ELIGIBLE_QA_NODE",
  "NO_ELIGIBLE_REWORK_NODE",
  "NO_ELIGIBLE_DEVELOPER_NODE",
]);

/**
 * Returns the polling interval (in ms) for `useGetTaskAcceptance`, or `false`
 * when polling should stop:
 * - `5_000ms`: active automation/review waiting states or in-flight review/QA
 *   candidates so newly dispatched runs and verdicts appear rapidly.
 * - `15_000ms`: gentle fallback while mounted on a bound task that is neither
 *   `done` nor `archived`, so an already-open task drawer discovers another
 *   session's first run or delivery without manual reload.
 * - `false`: `done`, `archived`, unbound tasks with no active wait, or no data.
 */
export function shouldPollTaskAcceptance(
  data: TaskAcceptanceResponse | undefined,
): number | false {
  if (!data) return false;
  if (data.task.status === "archived") return false;
  if (data.task.stage === "done") return false;

  if (!data.workflowState.circuitBreakerTripped) {
    const waitingReason = data.workflowState.waitingReason;
    if (waitingReason && ACTIVE_WAITING_REASONS.has(waitingReason)) {
      return TASK_ACCEPTANCE_POLL_INTERVAL_MS;
    }

    const candidateStatus = data.currentCandidate?.status;
    if (candidateStatus && POLLING_CANDIDATE_STATUSES.has(candidateStatus)) {
      return TASK_ACCEPTANCE_POLL_INTERVAL_MS;
    }
  }

  if (data.binding !== null) {
    return TASK_ACCEPTANCE_IDLE_POLL_INTERVAL_MS;
  }

  return false;
}

export function useGetTaskAcceptance(
  workspaceId: string,
  taskId: string,
  options?: { enabled?: boolean },
) {
  const isEnabled =
    Boolean(workspaceId) && Boolean(taskId) && (options?.enabled ?? true);

  return useQuery({
    queryKey: taskAcceptanceQueryKey(workspaceId, taskId),
    queryFn: () => getTaskAcceptance(workspaceId, taskId),
    enabled: isEnabled,
    refetchOnMount: true,
    staleTime: 0,
    refetchInterval: (query) => shouldPollTaskAcceptance(query.state.data),
  });
}

export default useGetTaskAcceptance;
