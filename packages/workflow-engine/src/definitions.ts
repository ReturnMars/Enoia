import { V2_CAPABILITIES, V2_DATA_BOUNDARIES } from "@enoia/protocol/capabilities";

export { V2_CAPABILITIES, V2_DATA_BOUNDARIES };

export const stages = ["backlog", "ready", "in_progress", "in_review", "human_acceptance", "done", "blocked"] as const;
export const APPROVAL_GATE_TRANSITIONS = ["backlog_to_ready", "human_acceptance_to_done"] as const;
export const APPROVER_ROLES = ["owner", "admin"] as const;
export const WORKFLOW_ROLES = ["architect", "developer", "reviewer", "qa"] as const;

export const V2_STAGES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "waiting_acceptance",
  "done",
] as const;
export const V2_DISPOSITIONS = ["normal", "blocked", "cancelled"] as const;
export const V2_BACKEND_KINDS = ["direct_llm_api", "acp_runtime"] as const;
export const V2_UNLOCK_ON = ["artifact_accepted", "pr_merged"] as const;
export type Capability = (typeof V2_CAPABILITIES)[number];
export type DataBoundary = (typeof V2_DATA_BOUNDARIES)[number];
export type BackendKind = (typeof V2_BACKEND_KINDS)[number];
export type V2Stage = (typeof V2_STAGES)[number];
export type V2Disposition = (typeof V2_DISPOSITIONS)[number];

export const V2_DIRECT_API_CAPABILITIES: readonly Capability[] = Object.freeze([
  "doc_read",
  "doc_write_draft",
  "review_structured",
]);
