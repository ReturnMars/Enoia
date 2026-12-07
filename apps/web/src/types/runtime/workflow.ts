import type { RunRole } from "./execution";

export const WORKFLOW_STAGES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "human_acceptance",
  "done",
  "blocked",
] as const;

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

export type WorkflowTemplateKey = "standard" | "fast" | "custom";

export const APPROVAL_GATE_TRANSITIONS = [
  "backlog_to_ready",
  "human_acceptance_to_done",
] as const;

export type ApprovalGateTransition = (typeof APPROVAL_GATE_TRANSITIONS)[number];

export const APPROVER_ROLES = ["owner", "admin"] as const;

export type ApproverRole = (typeof APPROVER_ROLES)[number];

export type ApprovalGate = {
  transition: ApprovalGateTransition;
  approverRoles: ApproverRole[];
  approverUserIds: string[];
};

export type WorkflowConfig = {
  autoReviewOnInReview: boolean;
  autoQaAfterReview: boolean;
  maxAutoReviewRejections: number;
  requireHeterogeneousReview: boolean;
  autoReworkOnReject: boolean;
  approvalGates: ApprovalGate[];
  enforceDependencyLock: boolean;
};

export type WorkflowColumnsMap = Record<WorkflowStage, string | null>;

export type ProjectWorkflow = {
  projectId: string;
  workspaceId: string;
  templateKey: WorkflowTemplateKey;
  version: number;
  config: WorkflowConfig;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type GetProjectWorkflowResponse = {
  workflow: ProjectWorkflow | null;
  columns: WorkflowColumnsMap | null;
};

export type UpdateProjectWorkflowRequest =
  | {
      templateKey: "standard" | "fast";
      expectedVersion?: number;
    }
  | {
      templateKey: "custom";
      config: WorkflowConfig;
      expectedVersion?: number;
    };

export type UpdateProjectWorkflowResponse = {
  workflow: ProjectWorkflow;
};

export const WORKFLOW_ROLES: readonly RunRole[] = [
  "architect",
  "developer",
  "reviewer",
  "qa",
] as const;

export type RoleTemplateScope = "workspace" | "project";

export type RoleTemplateSource = "builtin" | "workspace" | "project";

export type RoleTemplateOverrideMode = "override" | "inherit";

export type RoleToolConstraints = {
  readOnly: boolean;
  allowTestCommand: boolean;
  allowDelivery: boolean;
  allowMerge: boolean;
};

export type RoleTemplateRevision = {
  revisionId: string;
  workspaceId: string;
  projectId: string | null;
  scope: RoleTemplateScope;
  role: RunRole;
  version: number;
  overrideMode: RoleTemplateOverrideMode;
  isActive: boolean;
  content: string;
  contentSha256: string;
  changeNote: string | null;
  createdBy: string;
  createdAt: string;
};

export type RoleTemplateHistoryEntry = {
  revisionId: string;
  role: RunRole;
  version: number;
  overrideMode: RoleTemplateOverrideMode;
  isActive: boolean;
  contentSha256: string;
  changeNote: string | null;
  createdBy: string;
  createdAt: string;
};

export type EffectiveRoleTemplate = {
  templateSource: RoleTemplateSource;
  templateVersion: number;
  templateRevisionId: string | null;
  content: string;
  contentSha256: string;
  constraints: RoleToolConstraints;
};

export type RoleTemplateEntry = {
  role: RunRole;
  active: RoleTemplateRevision | null;
  effective: EffectiveRoleTemplate;
  history: RoleTemplateHistoryEntry[];
};

export type ListRoleTemplatesResponse = {
  templates: RoleTemplateEntry[];
};

export type UpdateRoleTemplateRequest =
  | {
      overrideMode: "override";
      content: string;
      changeNote?: string;
    }
  | {
      overrideMode: "inherit";
      changeNote?: string;
    };

export type RollbackRoleTemplateRequest = {
  revisionId: string;
  changeNote?: string;
};

export type RoleTemplateMutationResponse = {
  revision: RoleTemplateRevision;
};

export function getPresetWorkflowConfig(
  templateKey: "standard" | "fast",
): WorkflowConfig {
  return {
    autoReviewOnInReview: true,
    autoQaAfterReview: templateKey === "standard",
    maxAutoReviewRejections: 2,
    requireHeterogeneousReview: false,
    autoReworkOnReject: true,
    approvalGates: APPROVAL_GATE_TRANSITIONS.map((transition) => ({
      transition,
      approverRoles: ["owner", "admin"],
      approverUserIds: [],
    })),
    enforceDependencyLock: true,
  };
}
