export type RuntimeVisibility = "team" | "personal" | "shared";

export type RuntimeDeploymentKind = "managed" | "local";

export type RuntimeNodeStatus = "online" | "offline" | "draining" | "revoked";

export type RuntimeNodeSummary = {
  nodeId: string;
  workspaceId: string;
  ownerUserId: string;
  ownerName: string;
  name: string;
  visibility: RuntimeVisibility;
  deploymentKind: RuntimeDeploymentKind;
  status: RuntimeNodeStatus;
  platformOs: string | null;
  platformArch: string | null;
  agents: string[];
  repoIds: string[];
  maxConcurrency: number;
  activeRunCount: number;
  sessionEpoch: number;
  lastSeenAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  canManage: boolean;
};

export type ListRuntimesResponse = {
  runtimes: RuntimeNodeSummary[];
};

export type CreateRuntimeRequest = {
  name: string;
  visibility: RuntimeVisibility;
  deploymentKind: RuntimeDeploymentKind;
};

export type CreateRuntimeResponse = {
  node: RuntimeNodeSummary;
  token: string;
};

export type RuntimeNodeResponse = {
  node: RuntimeNodeSummary;
};

export type RuntimeStreamState = "connecting" | "live" | "reconnecting";

export * from "./runtime/acceptance";
export * from "./runtime/execution";
export * from "./runtime/workflow";
export * from "./runtime/workflow-state";
