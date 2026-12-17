// Browser entry point. Keep validators, hashing and execution logic out of runtime imports.
import { APPROVAL_GATE_TRANSITIONS, APPROVER_ROLES } from "./definitions.ts";
import type { WorkflowConfig } from "./v1-workflow.ts";

export * from "./definitions.ts";
export type { WorkflowConfig, WorkflowRole, WorkflowStage, WorkflowTemplateKey, WorkflowUpdate } from "./v1-workflow.ts";
export type { WorkflowGraphV2 } from "./v2-graph.ts";

export function preset(templateKey: "standard" | "fast"): WorkflowConfig {
  return {
    autoReviewOnInReview: true,
    autoQaAfterReview: templateKey === "standard",
    maxAutoReviewRejections: 2,
    requireHeterogeneousReview: false,
    autoReworkOnReject: true,
    approvalGates: APPROVAL_GATE_TRANSITIONS.map(transition => ({
      transition,
      approverRoles: [...APPROVER_ROLES],
      approverUserIds: [],
    })),
    enforceDependencyLock: true,
  };
}
