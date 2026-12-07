export function projectWorkflowQueryKey(
  workspaceId: string,
  projectId: string,
) {
  return ["orbyt-project-workflow", workspaceId, projectId] as const;
}

export function workspaceRoleTemplatesQueryKey(workspaceId: string) {
  return ["orbyt-workspace-role-templates", workspaceId] as const;
}

export function projectRoleTemplatesRootQueryKey(workspaceId: string) {
  return ["orbyt-project-role-templates", workspaceId] as const;
}

export function projectRoleTemplatesQueryKey(
  workspaceId: string,
  projectId: string,
) {
  return ["orbyt-project-role-templates", workspaceId, projectId] as const;
}
