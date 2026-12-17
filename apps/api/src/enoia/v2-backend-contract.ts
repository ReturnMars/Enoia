import type { AttemptStart, AttemptTerminal } from "@enoia/protocol";
import type {
  BackendKind,
  BillingOwner,
  Capability,
  DataBoundary,
} from "@enoia/workflow-engine";
export { matchRoleExecutionBackend } from "@enoia/workflow-engine";
export type {
  BackendKind,
  BackendMatchInput,
  BillingOwner,
  Capability,
  DataBoundary,
} from "@enoia/workflow-engine";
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
  status:
    "succeeded" | "failed" | "cancelled" | "timed_out" | "reconcile_required";
  outputs: Record<string, RevisionRef[]>;
  evidenceIds: string[];
  usage: { inputTokens?: number; outputTokens?: number; costMicros?: string };
  errorCode?: string;
};
export interface RoleExecutionBackend {
  readonly kind: BackendKind;
  start(
    request: ExecutionRequest,
    onResult: (result: ExecutionResult) => Promise<void>,
  ): Promise<{ executionRef: string; afterCommit?: () => void }>;
  inspect(ref: AttemptRef): Promise<"running" | ExecutionResult>;
  cancel(ref: AttemptRef): Promise<"stopping" | ExecutionResult>;
}

// Text outputs are staged in memory and committed together with the fenced result.
export type DirectIsolationProof = {
  mode: "direct_llm_api";
  freshRequestChain: true;
  readOnlyCapabilities: true;
  noProducerHistory: true;
  manifestId: string;
  manifestDigest: string;
  provider: string;
  model: string;
  requestId: string;
};
export type AcpIsolationProof = {
  mode: "acp_runtime";
  acpSessionId: string;
  producerSessionId: string | null;
  sessionIsolated: boolean;
  resolvedAgent: string;
  nodeId: string;
  manifestId: string;
  manifestDigest: string;
  readOnlyCapabilities: true;
};
export type ExecutionResult = BackendResult & {
  providerAbort?: {
    localStreamAbortedAt: string;
    providerTerminationConfirmed: false;
  };
  exitProof?: AttemptTerminal["exitProof"];
  document?: {
    portKey: string;
    text: string;
    sha256: string;
    truncated: false;
  };
  isolationProof?: DirectIsolationProof | AcpIsolationProof;
};
export type ExecutionRequest = BackendRequest & {
  instanceId: string;
  actorUserId: string;
  nodeKind: "produce" | "review";
  outputPortKey: string;
  manifestDigest: string;
  runtime?: { nodeId: string; sessionEpoch: number; start: AttemptStart };
  systemPrompt: string;
  contextMessage: string;
};

export function backendResult(
  ref: AttemptRef,
  status: ExecutionResult["status"],
  errorCode?: string,
): ExecutionResult {
  return {
    attemptId: ref.attemptId,
    fence: ref.fence,
    status,
    outputs: {},
    evidenceIds: [],
    usage: {},
    ...(errorCode ? { errorCode } : {}),
  };
}
