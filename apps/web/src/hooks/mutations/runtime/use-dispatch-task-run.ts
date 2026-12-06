import {
  type InfiniteData,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { dispatchTaskRun } from "@/fetchers/runtime/dispatch-task-run";
import {
  invalidateTaskExecutionCaches,
  runDetailQueryKey,
  taskRunsQueryKey,
  upsertTaskRunInInfinitePages,
} from "@/hooks/queries/runtime/run-cache";
import type {
  DispatchTaskRunRequest,
  GetRunDetailResponse,
  ListTaskRunsResponse,
} from "@/types/runtime";

export function useDispatchTaskRun(
  workspaceId: string,
  projectId: string,
  taskId: string,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: DispatchTaskRunRequest) =>
      dispatchTaskRun(workspaceId, payload),
    onSuccess: (response) => {
      queryClient.setQueryData<
        InfiniteData<ListTaskRunsResponse, string | undefined>
      >(taskRunsQueryKey(workspaceId, taskId), (prev) =>
        upsertTaskRunInInfinitePages(prev, response.run),
      );
      queryClient.setQueryData<GetRunDetailResponse>(
        runDetailQueryKey(workspaceId, response.run.runId),
        {
          run: response.run,
          delivery: response.run.delivery,
          events: [],
        },
      );
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId: response.run.runId,
      });
    },
  });
}

export default useDispatchTaskRun;
