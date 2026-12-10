import type {
  ApprovalGateTransition,
  ApproverRole,
  UpdateProjectWorkflowRequest,
  UpdateRoleTemplateRequest,
  WorkflowColumnsMap,
  WorkflowConfig,
  WorkflowTemplateKey,
} from "@/types/runtime";
import type { V2PendingActionCardData } from "@/types/v2";

export type { V2PendingActionCardData };

export type IsoDate = string;

export type ModelSource = "team" | "personal";

export type Provider = "openai_compatible" | "anthropic";

export const MODEL_DETAIL_CODES = [
  "upstream_http_error",
  "malformed_sse",
  "tool_call_truncated",
  "network_error",
] as const;

export type ModelDetailCode = (typeof MODEL_DETAIL_CODES)[number];

export type ModelConfig = {
  configId: string;
  workspaceId: string;
  ownerUserId: string | null;
  scope: ModelSource;
  scene: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  enabled: boolean;
  keyMask: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
};

export type EffectiveModel = Pick<
  ModelConfig,
  "configId" | "scene" | "provider" | "model"
> & {
  source: ModelSource;
};

export type ModelConfigsResponse = {
  configs: ModelConfig[];
  effective: EffectiveModel | null;
};

export type NewModelConfig = {
  scope: ModelSource;
  scene?: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled?: boolean;
};

export type PatchModelConfig = Partial<{
  scene: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled: boolean;
}>;

export type TestModelConfigResponse = {
  ok: true;
  latencyMs: number;
  provider: Provider;
  model: string;
};

export type ChatScope =
  | { kind: "global" }
  | { kind: "project"; projectId: string }
  | { kind: "task"; projectId: string; taskId: string };

export type ChatSession = {
  sessionId: string;
  workspaceId: string;
  createdBy: string;
  scopeKind: ChatScope["kind"];
  projectId: string | null;
  taskId: string | null;
  title: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
};

export type ContextTruncationItem = {
  section: string;
  originalCount: number;
  keptCount: number;
  reason: "context_budget";
};

export type ContextTruncation = {
  truncated: boolean;
  estimatedTokens: number;
  budgetTokens: number;
  omittedItems: ContextTruncationItem[];
};

export type RuntimeSlot = {
  nodeId: string;
  name: string;
  status: "online" | "offline" | "draining" | "revoked";
  agents: string[];
  maxConcurrency: number;
  activeRunCount: number;
  lastSeenAt: IsoDate | null;
  freeSlots: number;
};

export type ToolResult =
  | {
      name: "list_projects";
      data: {
        projects: {
          id: string;
          name: string;
          description?: string | null;
        }[];
      };
    }
  | {
      name: "query_tasks";
      data: {
        tasks: {
          id: string;
          projectId: string;
          title: string;
          status: string;
          columnId: string | null;
          priority: string;
          blocked: boolean;
        }[];
      };
    }
  | {
      name: "get_runtime_status";
      data: {
        nodes: RuntimeSlot[];
        nodeCount: number;
        onlineNodeCount: number;
        freeSlots: number;
      };
    }
  | {
      name: "get_run_diff_summary";
      data: {
        runId: string;
        taskId: string;
        status: string;
        diffSummary: string | null;
      };
    }
  | {
      name: "get_project_workflow";
      data: {
        projectId: string;
        columns: WorkflowColumnsMap | null;
        templateKey: WorkflowTemplateKey | null;
        version: number | null;
        config:
          | (Omit<WorkflowConfig, "approvalGates"> & {
              approvalGates: {
                transition: ApprovalGateTransition;
                approverRoles: ApproverRole[];
                approverUserCount: number;
              }[];
            })
          | null;
      };
    }
  | {
      name: "v2_propose_start_delivery";
      data:
        | V2PendingActionCardData
        | {
            status: "confirmed";
            receipt: { id: string };
            result?: Record<string, unknown>;
          }
        | {
            redacted: true;
            reason?: string;
            projectId?: string | null;
          };
    }
  | {
      name:
        | "v2_get_project_delivery_overview"
        | "v2_search_libraries"
        | "v2_get_delivery_report"
        | "v2_draft_delivery_plan";
      data: unknown;
    };

export type ToolResultEvent = {
  type: "tool_result";
  callId: string;
  result: ToolResult;
};

export type ProposalStatus =
  | "pending"
  | "executed"
  | "cancelled"
  | "expired"
  | "conflict";

export type ProposedTask = {
  tempId: string;
  title: string;
  description?: string;
  status?: string;
  columnId?: string;
  priority?: string;
  assigneeEmail?: string;
  dependsOnTaskIds?: string[];
  dependsOnTempIds?: string[];
  relationType?: "blocks" | "subtask";
};

export type ProposalDispatchRole =
  | "architect"
  | "developer"
  | "reviewer"
  | "qa";

export type ProposalAction =
  | {
      name: "propose_create_tasks";
      args: { projectId: string; tasks: ProposedTask[] };
    }
  | {
      name: "propose_transition_task";
      args: {
        taskId: string;
        targetStatus?: string;
        targetColumnId?: string;
        title?: string;
        description?: string;
        priority?: string;
      };
    }
  | {
      name: "propose_dispatch_run";
      args: {
        taskId: string;
        nodeId: string;
        agent?: string;
        timeoutSec?: number;
        role: ProposalDispatchRole;
      };
    }
  | {
      name: "propose_update_workflow";
      args: {
        projectId: string;
        workflow?: UpdateProjectWorkflowRequest;
        roleTemplates?: Partial<
          Record<ProposalDispatchRole, UpdateRoleTemplateRequest>
        >;
      };
    };

export type ProposalReceipt =
  | { type: "create_tasks"; taskIds: string[]; relationIds: string[] }
  | {
      type: "transition_task";
      taskId: string;
      status: string;
      columnId: string | null;
      statusRevision: number;
    }
  | {
      type: "dispatch_run";
      runId: string;
      taskId: string;
      nodeId: string;
      status: "queued";
    }
  | {
      type: "update_workflow";
      projectId: string;
      workflowVersion: number | null;
      roleTemplateRevisions: {
        role: ProposalDispatchRole;
        revisionId: string;
        version: number;
      }[];
    };

export type Proposal = {
  proposalId: string;
  workspaceId: string;
  createdBy: string;
  projectId: string;
  callId: string;
  payload: ProposalAction;
  targetFingerprint: string;
  status: ProposalStatus;
  receipt: ProposalReceipt | null;
  createdAt: IsoDate;
  expiresAt: IsoDate;
  executedAt: IsoDate | null;
  sessionId: string | null;
  messageId: string | null;
};

export type ChatMessage = {
  messageId: string;
  sessionId: string;
  seq: number;
  role: "user" | "assistant";
  clientMessageId: string | null;
  content: string;
  contentRedacted?: boolean;
  status: "streaming" | "completed" | "failed";
  toolResults: ToolResultEvent[] | null;
  contextTruncation: ContextTruncation | null;
  errorCode: string | null;
  errorMessage: string | null;
  reasonCode?: string;
  httpStatus?: number;
  detailCode?: ModelDetailCode;
  outputTruncated?: true;
  createdAt: IsoDate;
  proposals: Proposal[];
};

export type ChatMessagesResponse = {
  messages: ChatMessage[];
  nextCursor: number | null;
};

export type ChatSseEvent =
  | { type: "context_truncated"; truncation: ContextTruncation }
  | { type: "delta"; text: string }
  | ToolResultEvent
  | { type: "action"; action: V2PendingActionCardData }
  | {
      type: "proposal";
      callId: string;
      action: ProposalAction;
      proposal: Pick<
        Proposal,
        "proposalId" | "status" | "expiresAt" | "targetFingerprint"
      >;
    }
  | {
      type: "done";
      source?: ModelSource | null;
      outputTruncated?: true;
      contentRedacted?: true;
    }
  | {
      type: "error";
      code: string;
      message: string;
      reasonCode?: string;
      httpStatus?: number;
      detailCode?: ModelDetailCode;
    };

export type ConfirmProposalResponse = {
  proposal: Proposal;
  receipt: ProposalReceipt;
};
