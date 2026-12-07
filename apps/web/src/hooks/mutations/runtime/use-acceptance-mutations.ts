import { useMutation, useQueryClient } from "@tanstack/react-query";
import { approveTaskAcceptance } from "@/fetchers/runtime/approve-task-acceptance";
import { rejectTaskAcceptance } from "@/fetchers/runtime/reject-task-acceptance";
import { invalidateTaskExecutionCaches } from "@/hooks/queries/runtime/run-cache";
import { invalidateMyWork } from "@/lib/invalidate-my-work";
import { isPerTaskRelationQuery } from "@/lib/relation-query-keys";
import type {
  ApproveAcceptanceRequest,
  ApproveAcceptanceResponse,
  RejectAcceptanceRequest,
  RejectAcceptanceResponse,
} from "@/types/runtime";

export type ApproveTaskAcceptanceVariables = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  body: ApproveAcceptanceRequest;
};

export type RejectTaskAcceptanceVariables = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  body: RejectAcceptanceRequest;
};

function invalidateAcceptanceSideEffects(
  queryClient: ReturnType<typeof useQueryClient>,
  scope: {
    workspaceId: string;
    projectId: string;
    taskId: string;
    runId?: string;
  },
) {
  invalidateMyWork(queryClient);
  return Promise.allSettled([
    invalidateTaskExecutionCaches(queryClient, scope),
    queryClient.invalidateQueries({ queryKey: ["activities", scope.taskId] }),
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    queryClient.invalidateQueries({ queryKey: ["notifications"] }),
    queryClient.invalidateQueries({ predicate: isPerTaskRelationQuery }),
  ]);
}

export function useApproveTaskAcceptance() {
  const queryClient = useQueryClient();

  return useMutation<
    ApproveAcceptanceResponse,
    Error,
    ApproveTaskAcceptanceVariables
  >({
    mutationFn: ({ workspaceId, taskId, body }) =>
      approveTaskAcceptance(workspaceId, taskId, body),
    onSuccess: (_data, { workspaceId, projectId, taskId }) => {
      void invalidateAcceptanceSideEffects(queryClient, {
        workspaceId,
        projectId,
        taskId,
      });
    },
  });
}

export function useRejectTaskAcceptance() {
  const queryClient = useQueryClient();

  return useMutation<
    RejectAcceptanceResponse,
    Error,
    RejectTaskAcceptanceVariables
  >({
    mutationFn: ({ workspaceId, taskId, body }) =>
      rejectTaskAcceptance(workspaceId, taskId, body),
    onSuccess: (data, { workspaceId, projectId, taskId }) => {
      void invalidateAcceptanceSideEffects(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId: data.reworkDispatch.runId ?? undefined,
      });
    },
  });
}
