import type { BackendKind, BillingOwner, Capability, DataBoundary } from "@orbyt/workflow-engine";
export { matchRoleExecutionBackend } from "@orbyt/workflow-engine";
export type {
  BackendKind,
  BackendMatchInput,
  BillingOwner,
  Capability,
  DataBoundary,
} from "@orbyt/workflow-engine";
export type AttemptRef = { attemptId: string; fence: number };
export type RevisionRef = { artifactRevisionId: string; sha256: string };
export type BackendRequest = AttemptRef & {
  workspaceId: string;
  projectId: string;
  taskId: string;
  nodeKey: string;
  roleRevisionId: string;
  profileRevisionId: string;
  manifestId: string;
  inputs: Record<string, RevisionRef[]>;
  granted: Capability[];
  dataBoundary: DataBoundary;
  billingOwner: BillingOwner;
  deadlineAt: string;
  costCap?: { micros: number; currency: string };
  maxOutputTokens: number;
  idempotencyKey: string;
};
export type BackendResult = AttemptRef & {
  status: "succeeded" | "failed" | "cancelled" | "timed_out" | "reconcile_required";
  outputs: Record<string, RevisionRef[]>;
  evidenceIds: string[];
  usage: { inputTokens?: number; outputTokens?: number; costMicros?: string };
  errorCode?: string;
};
export interface RoleExecutionBackend {
  readonly kind: BackendKind;
  start(request: BackendRequest): Promise<{ executionRef: string }>;
  inspect(ref: AttemptRef): Promise<"running" | BackendResult>;
  cancel(ref: AttemptRef): Promise<"stopping" | BackendResult>;
}
