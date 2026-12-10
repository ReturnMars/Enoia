import type {
  DeliveriesFilterParams,
  LibrariesFilterParams,
} from "@/fetchers/v2";

export const v2QueryKeys = {
  all: ["orbyt-v2"] as const,
  workspace: (workspaceId: string) => ["orbyt-v2", workspaceId] as const,
  projects: (workspaceId: string) =>
    ["orbyt-v2", workspaceId, "projects"] as const,
  inbox: (workspaceId: string) => ["orbyt-v2", workspaceId, "inbox"] as const,
  action: (workspaceId: string, actionId: string) =>
    ["orbyt-v2", workspaceId, "action", actionId] as const,
  deliveries: (workspaceId: string, filters?: DeliveriesFilterParams) =>
    ["orbyt-v2", workspaceId, "deliveries", filters ?? {}] as const,
  deliveriesPrefix: (workspaceId: string) =>
    ["orbyt-v2", workspaceId, "deliveries"] as const,
  deliveryReportPrefix: (workspaceId: string, taskId: string) =>
    ["orbyt-v2", workspaceId, "delivery-report", taskId] as const,
  deliveryReport: (workspaceId: string, taskId: string, projectId?: string) =>
    [
      "orbyt-v2",
      workspaceId,
      "delivery-report",
      taskId,
      projectId ?? null,
    ] as const,
  roles: (workspaceId: string) => ["orbyt-v2", workspaceId, "roles"] as const,
  backends: (workspaceId: string) =>
    ["orbyt-v2", workspaceId, "backends"] as const,
  projectBindings: (workspaceId: string, projectId: string) =>
    ["orbyt-v2", workspaceId, "project-bindings", projectId] as const,
  projectInspect: (workspaceId: string, projectId: string) =>
    ["orbyt-v2", workspaceId, "project-inspect", projectId] as const,
  libraries: (workspaceId: string, filters?: LibrariesFilterParams) =>
    ["orbyt-v2", workspaceId, "libraries", filters ?? {}] as const,
  librariesPrefix: (workspaceId: string) =>
    ["orbyt-v2", workspaceId, "libraries"] as const,
  libraryDetail: (workspaceId: string, documentId: string) =>
    ["orbyt-v2", workspaceId, "library", documentId] as const,
  workflows: (workspaceId: string) =>
    ["orbyt-v2", workspaceId, "workflows"] as const,
  workflowDetail: (workspaceId: string, workflowRevisionId: string) =>
    ["orbyt-v2", workspaceId, "workflow", workflowRevisionId] as const,
};
