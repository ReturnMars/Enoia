import { replaceEqualDeep, useQuery } from "@tanstack/react-query";
import { getProjectBinding } from "@/fetchers/runtime/get-project-binding";
import type { GetProjectBindingResponse } from "@/types/runtime";
import { projectBindingQueryKey } from "./run-cache";

function isBindingResponse(value: unknown): value is GetProjectBindingResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "binding" in value &&
    ((value as { binding: unknown }).binding === null ||
      (typeof (value as { binding: unknown }).binding === "object" &&
        (value as { binding: unknown }).binding !== null))
  );
}

export function useGetProjectBinding(
  workspaceId: string,
  projectId: string,
  options?: { enabled?: boolean },
) {
  const isEnabled =
    Boolean(workspaceId) && Boolean(projectId) && (options?.enabled ?? true);

  return useQuery({
    queryKey: projectBindingQueryKey(workspaceId, projectId),
    queryFn: () => getProjectBinding(workspaceId, projectId),
    enabled: isEnabled,
    refetchOnMount: "always",
    staleTime: 0,
    // Prevents an older in-flight GET snapshot from rolling back a fresher
    // PUT response committed to QueryCache for the same project.
    structuralSharing: (oldData, newData) => {
      if (isBindingResponse(oldData) && isBindingResponse(newData)) {
        const oldBinding = oldData.binding;
        const newBinding = newData.binding;
        if (
          oldBinding &&
          newBinding &&
          oldBinding.projectId === newBinding.projectId
        ) {
          const oldMs = Date.parse(oldBinding.updatedAt);
          const newMs = Date.parse(newBinding.updatedAt);
          if (
            Number.isFinite(oldMs) &&
            Number.isFinite(newMs) &&
            oldMs > newMs
          ) {
            return oldData;
          }
        }
      }
      return replaceEqualDeep(oldData, newData);
    },
  });
}

export default useGetProjectBinding;
