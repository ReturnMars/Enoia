import { useQuery } from "@tanstack/react-query";
import { getProjectWorkflow } from "@/fetchers/runtime/get-project-workflow";
import { projectWorkflowQueryKey } from "./workflow-cache";

export function useGetProjectWorkflow(
  workspaceId: string,
  projectId: string,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: projectWorkflowQueryKey(workspaceId, projectId),
    queryFn: () => getProjectWorkflow(workspaceId, projectId),
    enabled: Boolean(workspaceId && projectId) && (options?.enabled ?? true),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

export { useGetProjectWorkflow as useProjectWorkflow };

export default useGetProjectWorkflow;
