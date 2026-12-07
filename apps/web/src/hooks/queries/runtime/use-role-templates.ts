import { useQuery } from "@tanstack/react-query";
import {
  getProjectRoleTemplates,
  getWorkspaceRoleTemplates,
} from "@/fetchers/runtime/role-templates";
import type { RoleTemplateScope } from "@/types/runtime";
import {
  projectRoleTemplatesQueryKey,
  workspaceRoleTemplatesQueryKey,
} from "./workflow-cache";

export function useGetRoleTemplates(params: {
  scope: RoleTemplateScope;
  workspaceId: string;
  projectId?: string;
  enabled?: boolean;
}) {
  const { scope, workspaceId, projectId = "", enabled = true } = params;
  const isProject = scope === "project";

  return useQuery({
    queryKey: isProject
      ? projectRoleTemplatesQueryKey(workspaceId, projectId)
      : workspaceRoleTemplatesQueryKey(workspaceId),
    queryFn: () =>
      isProject
        ? getProjectRoleTemplates(workspaceId, projectId)
        : getWorkspaceRoleTemplates(workspaceId),
    enabled:
      Boolean(workspaceId) && (!isProject || Boolean(projectId)) && enabled,
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

export function useWorkspaceRoleTemplates(
  workspaceId: string,
  options?: { enabled?: boolean },
) {
  return useGetRoleTemplates({
    scope: "workspace",
    workspaceId,
    enabled: options?.enabled,
  });
}

export function useProjectRoleTemplates(
  workspaceId: string,
  projectId: string,
  options?: { enabled?: boolean },
) {
  return useGetRoleTemplates({
    scope: "project",
    workspaceId,
    projectId,
    enabled: options?.enabled,
  });
}

export default useGetRoleTemplates;
