import type {
  DeliveriesFilterParams,
  LibrariesFilterParams,
} from "@/fetchers/v2";

export const v2QueryKeys = {
  all: ["enoia-v2"] as const,
  workspace: (workspaceId: string) => ["enoia-v2", workspaceId] as const,
  projects: (workspaceId: string) =>
    ["enoia-v2", workspaceId, "projects"] as const,
  inbox: (workspaceId: string) => ["enoia-v2", workspaceId, "inbox"] as const,
  action: (workspaceId: string, actionId: string) =>
    ["enoia-v2", workspaceId, "action", actionId] as const,
  deliveries: (workspaceId: string, filters?: DeliveriesFilterParams) =>
    ["enoia-v2", workspaceId, "deliveries", filters ?? {}] as const,
  deliveriesPrefix: (workspaceId: string) =>
    ["enoia-v2", workspaceId, "deliveries"] as const,
  deliveryReportPrefix: (workspaceId: string, taskId: string) =>
    ["enoia-v2", workspaceId, "delivery-report", taskId] as const,
  deliveryReport: (workspaceId: string, taskId: string, projectId?: string) =>
    [
      "enoia-v2",
      workspaceId,
      "delivery-report",
      taskId,
      projectId ?? null,
    ] as const,
  roles: (workspaceId: string) => ["enoia-v2", workspaceId, "roles"] as const,
  backends: (workspaceId: string) =>
    ["enoia-v2", workspaceId, "backends"] as const,
  projectBindings: (workspaceId: string, projectId: string) =>
    ["enoia-v2", workspaceId, "project-bindings", projectId] as const,
  projectInspect: (workspaceId: string, projectId: string) =>
    ["enoia-v2", workspaceId, "project-inspect", projectId] as const,
  libraries: (workspaceId: string, filters?: LibrariesFilterParams) =>
    ["enoia-v2", workspaceId, "libraries", filters ?? {}] as const,
  librariesPrefix: (workspaceId: string) =>
    ["enoia-v2", workspaceId, "libraries"] as const,
  libraryDetail: (workspaceId: string, documentId: string) =>
    ["enoia-v2", workspaceId, "library", documentId] as const,
  workflows: (workspaceId: string) =>
    ["enoia-v2", workspaceId, "workflows"] as const,
  workflowDetail: (workspaceId: string, workflowRevisionId: string) =>
    ["enoia-v2", workspaceId, "workflow", workflowRevisionId] as const,
};
