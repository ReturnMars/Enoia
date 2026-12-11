export function projectWorkflowQueryKey(
  workspaceId: string,
  projectId: string,
) {
  return ["enoia-project-workflow", workspaceId, projectId] as const;
}

export function workspaceRoleTemplatesQueryKey(workspaceId: string) {
  return ["enoia-workspace-role-templates", workspaceId] as const;
}

export function projectRoleTemplatesRootQueryKey(workspaceId: string) {
  return ["enoia-project-role-templates", workspaceId] as const;
}

export function projectRoleTemplatesQueryKey(
  workspaceId: string,
  projectId: string,
) {
  return ["enoia-project-role-templates", workspaceId, projectId] as const;
}
