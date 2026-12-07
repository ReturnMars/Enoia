import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  rollbackProjectRoleTemplate,
  rollbackWorkspaceRoleTemplate,
  updateProjectRoleTemplate,
  updateWorkspaceRoleTemplate,
} from "@/fetchers/runtime/role-templates";
import { updateProjectWorkflow } from "@/fetchers/runtime/update-project-workflow";
import {
  projectRoleTemplatesQueryKey,
  projectRoleTemplatesRootQueryKey,
  projectWorkflowQueryKey,
  workspaceRoleTemplatesQueryKey,
} from "@/hooks/queries/runtime/workflow-cache";
import type {
  GetProjectWorkflowResponse,
  RoleTemplateMutationResponse,
  RoleTemplateScope,
  RollbackRoleTemplateRequest,
  RunRole,
  UpdateProjectWorkflowRequest,
  UpdateProjectWorkflowResponse,
  UpdateRoleTemplateRequest,
} from "@/types/runtime";

export type UpdateProjectWorkflowVariables = {
  workspaceId: string;
  projectId: string;
  body: UpdateProjectWorkflowRequest;
};

export type UpdateRoleTemplateVariables = {
  scope: RoleTemplateScope;
  workspaceId: string;
  projectId?: string;
  role: RunRole;
  body: UpdateRoleTemplateRequest;
};

export type RollbackRoleTemplateVariables = {
  scope: RoleTemplateScope;
  workspaceId: string;
  projectId?: string;
  role: RunRole;
  body: RollbackRoleTemplateRequest;
};

export function useUpdateProjectWorkflow() {
  const queryClient = useQueryClient();

  return useMutation<
    UpdateProjectWorkflowResponse,
    Error,
    UpdateProjectWorkflowVariables
  >({
    mutationFn: ({ workspaceId, projectId, body }) =>
      updateProjectWorkflow(workspaceId, projectId, body),
    onSuccess: (data, { workspaceId, projectId }) => {
      const key = projectWorkflowQueryKey(workspaceId, projectId);
      queryClient.setQueryData<GetProjectWorkflowResponse>(key, (prev) => ({
        workflow: data.workflow,
        columns: prev?.columns ?? null,
      }));
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export function useUpdateRoleTemplate() {
  const queryClient = useQueryClient();

  return useMutation<
    RoleTemplateMutationResponse,
    Error,
    UpdateRoleTemplateVariables
  >({
    mutationFn: ({ scope, workspaceId, projectId = "", role, body }) =>
      scope === "project"
        ? updateProjectRoleTemplate(workspaceId, projectId, role, body)
        : updateWorkspaceRoleTemplate(workspaceId, role, body),
    onSuccess: (_data, { scope, workspaceId, projectId = "" }) => {
      if (scope === "project") {
        void queryClient.invalidateQueries({
          queryKey: projectRoleTemplatesQueryKey(workspaceId, projectId),
        });
      } else {
        void queryClient.invalidateQueries({
          queryKey: workspaceRoleTemplatesQueryKey(workspaceId),
        });
        void queryClient.invalidateQueries({
          queryKey: projectRoleTemplatesRootQueryKey(workspaceId),
        });
      }
    },
  });
}

export function useRollbackRoleTemplate() {
  const queryClient = useQueryClient();

  return useMutation<
    RoleTemplateMutationResponse,
    Error,
    RollbackRoleTemplateVariables
  >({
    mutationFn: ({ scope, workspaceId, projectId = "", role, body }) =>
      scope === "project"
        ? rollbackProjectRoleTemplate(workspaceId, projectId, role, body)
        : rollbackWorkspaceRoleTemplate(workspaceId, role, body),
    onSuccess: (_data, { scope, workspaceId, projectId = "" }) => {
      if (scope === "project") {
        void queryClient.invalidateQueries({
          queryKey: projectRoleTemplatesQueryKey(workspaceId, projectId),
        });
      } else {
        void queryClient.invalidateQueries({
          queryKey: workspaceRoleTemplatesQueryKey(workspaceId),
        });
        void queryClient.invalidateQueries({
          queryKey: projectRoleTemplatesRootQueryKey(workspaceId),
        });
      }
    },
  });
}
