import { client } from "@kaneo/libs";
import type {
  ListRoleTemplatesResponse,
  RoleTemplateMutationResponse,
  RollbackRoleTemplateRequest,
  RunRole,
  UpdateRoleTemplateRequest,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function getWorkspaceRoleTemplates(
  workspaceId: string,
): Promise<ListRoleTemplatesResponse> {
  if (!workspaceId) {
    return { templates: [] };
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"][
    "role-templates"
  ].$get({
    param: { workspaceId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as ListRoleTemplatesResponse;
}

export async function updateWorkspaceRoleTemplate(
  workspaceId: string,
  role: RunRole,
  body: UpdateRoleTemplateRequest,
): Promise<RoleTemplateMutationResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"][
    "role-templates"
  ][":role"].$put({
    param: { workspaceId, role },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RoleTemplateMutationResponse;
}

export async function rollbackWorkspaceRoleTemplate(
  workspaceId: string,
  role: RunRole,
  body: RollbackRoleTemplateRequest,
): Promise<RoleTemplateMutationResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"][
    "role-templates"
  ][":role"].rollback.$post({
    param: { workspaceId, role },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RoleTemplateMutationResponse;
}

export async function getProjectRoleTemplates(
  workspaceId: string,
  projectId: string,
): Promise<ListRoleTemplatesResponse> {
  if (!workspaceId || !projectId) {
    return { templates: [] };
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ]["role-templates"].$get({
    param: { workspaceId, projectId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as ListRoleTemplatesResponse;
}

export async function updateProjectRoleTemplate(
  workspaceId: string,
  projectId: string,
  role: RunRole,
  body: UpdateRoleTemplateRequest,
): Promise<RoleTemplateMutationResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ]["role-templates"][":role"].$put({
    param: { workspaceId, projectId, role },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RoleTemplateMutationResponse;
}

export async function rollbackProjectRoleTemplate(
  workspaceId: string,
  projectId: string,
  role: RunRole,
  body: RollbackRoleTemplateRequest,
): Promise<RoleTemplateMutationResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ]["role-templates"][":role"].rollback.$post({
    param: { workspaceId, projectId, role },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RoleTemplateMutationResponse;
}
