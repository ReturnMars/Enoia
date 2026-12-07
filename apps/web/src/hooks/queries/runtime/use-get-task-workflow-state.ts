import { useQuery } from "@tanstack/react-query";
import { getTaskWorkflowState } from "@/fetchers/runtime/get-task-workflow-state";
import { taskWorkflowStateQueryKey } from "./run-cache";

export function useGetTaskWorkflowState(
  workspaceId: string,
  taskId: string,
  options?: { enabled?: boolean },
) {
  const isEnabled =
    Boolean(workspaceId) && Boolean(taskId) && (options?.enabled ?? true);

  return useQuery({
    queryKey: taskWorkflowStateQueryKey(workspaceId, taskId),
    queryFn: () => getTaskWorkflowState(workspaceId, taskId),
    enabled: isEnabled,
    refetchOnMount: true,
    staleTime: 0,
  });
}

export default useGetTaskWorkflowState;
