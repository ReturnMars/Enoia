import { useMutation, useQueryClient } from "@tanstack/react-query";
import { retryRunDelivery } from "@/fetchers/runtime/retry-run-delivery";
import {
  invalidateTaskExecutionCaches,
  patchRunDeliveryInDetail,
  runDetailQueryKey,
} from "@/hooks/queries/runtime/run-cache";
import type { GetRunDetailResponse } from "@/types/runtime";

export function useRetryRunDelivery(
  workspaceId: string,
  projectId: string,
  taskId: string,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (runId: string) => retryRunDelivery(workspaceId, runId),
    onSuccess: (response, runId) => {
      queryClient.setQueryData<GetRunDetailResponse>(
        runDetailQueryKey(workspaceId, runId),
        (prev) => patchRunDeliveryInDetail(prev, response.delivery),
      );
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId,
      });
    },
  });
}

export default useRetryRunDelivery;
