import type {
  WorkflowConfig,
  WorkflowStage,
  WorkflowTemplateKey,
  WorkflowUpdate,
} from "@enoia/workflow-engine/shared";
import type { RunRole } from "./execution";

export {
  APPROVAL_GATE_TRANSITIONS,
  APPROVER_ROLES,
  WORKFLOW_ROLES,
  stages as WORKFLOW_STAGES,
  preset as getPresetWorkflowConfig,
} from "@enoia/workflow-engine/shared";
export type { WorkflowConfig, WorkflowStage, WorkflowTemplateKey };

export type ApprovalGate = WorkflowConfig["approvalGates"][number];
export type ApprovalGateTransition = ApprovalGate["transition"];
export type ApproverRole = ApprovalGate["approverRoles"][number];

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

export type UpdateProjectWorkflowRequest = WorkflowUpdate;

export type UpdateProjectWorkflowResponse = {
  workflow: ProjectWorkflow;
};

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
