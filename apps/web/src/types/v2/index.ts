export type IsoDate = string;

export const V2_CAPABILITIES = [
  "doc_read",
  "doc_write_draft",
  "repo_read",
  "repo_write_worktree",
  "exec_test",
  "review_structured",
  "platform_cli",
] as const;
export type V2Capability = (typeof V2_CAPABILITIES)[number];

export const V2_DIRECT_API_CAPABILITIES: readonly V2Capability[] = [
  "doc_read",
  "doc_write_draft",
  "review_structured",
];

export const V2_STAGES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "waiting_acceptance",
  "done",
] as const;
export type V2Stage = (typeof V2_STAGES)[number];

export const V2_DISPOSITIONS = ["normal", "blocked", "cancelled"] as const;
export type V2Disposition = (typeof V2_DISPOSITIONS)[number];

export const V2_DATA_BOUNDARIES = [
  "local_only",
  "org_approved_cloud",
  "personal_cloud",
] as const;
export type V2DataBoundary = (typeof V2_DATA_BOUNDARIES)[number];

export const V2_BACKEND_KINDS = ["direct_llm_api", "acp_runtime"] as const;
export type V2BackendKind = (typeof V2_BACKEND_KINDS)[number];

export const V2_BILLING_KINDS = ["workspace", "personal"] as const;
export type V2BillingKind = (typeof V2_BILLING_KINDS)[number];

export const V2_LIBRARY_KINDS = ["knowledge", "standard", "process"] as const;
export type V2LibraryKind = (typeof V2_LIBRARY_KINDS)[number];

export const V2_LIBRARY_SCOPES = ["workspace", "project"] as const;
export type V2LibraryScope = (typeof V2_LIBRARY_SCOPES)[number];

export const V2_LIBRARY_LIFECYCLE_STATES = [
  "draft",
  "in_review",
  "published",
  "superseded",
  "archived",
] as const;
export type V2LibraryLifecycleState =
  (typeof V2_LIBRARY_LIFECYCLE_STATES)[number];

export const V2_ACTION_STATUSES = [
  "pending",
  "confirmed",
  "cancelled",
  "expired",
  "conflict",
  "superseded",
] as const;
export type V2ActionStatus = (typeof V2_ACTION_STATUSES)[number];

export type V2WriterMode = "legacy" | "draining" | "v2";

export type V2PortSpec = {
  key: string;
  artifactKind: string;
  schemaId: string;
  schemaVersion: number | string;
  cardinality: "one" | "many";
  required: boolean;
};

export type V2GateSpec =
  | { kind: "dependency"; parameters: { unlockOn?: "artifact_accepted" | "pr_merged" } }
  | { kind: "schema_valid"; parameters: { port: string } }
  | { kind: "independent_verdict"; parameters: { kind: "review" | "qa" } }
  | { kind: "human_decision"; parameters: { humanPolicyId: string } }
  | { kind: "revision_current"; parameters: { port: string } }
  | {
      kind: "budget_available";
      parameters: { costCapMicros: number; currency: string };
    };

export type V2GraphNode = {
  key: string;
  kind: "produce" | "review" | "qa" | "decision" | "human_gate";
  owner: { roleRevisionId: string } | { humanPolicyId: string };
  inputs: V2PortSpec[];
  outputs: V2PortSpec[];
  requiredCapabilities: V2Capability[];
  entryGates: V2GateSpec[];
  exitGates: V2GateSpec[];
  timeoutSec: number;
  maxReworkRounds: number;
  costCapMicros?: number;
  currency?: string;
  reworkTarget?: string;
  allowedChoices?: string[];
};

export type V2GraphEdge = {
  key: string;
  from: { node: string; port: string };
  to: { node: string; port: string };
  when?: string;
};

export type V2WorkflowGraph = {
  schemaVersion: 2;
  key: string;
  inputs: V2PortSpec[];
  outputs: V2PortSpec[];
  nodes: V2GraphNode[];
  edges: V2GraphEdge[];
};

export type V2ActualBackendSnapshot = {
  profileId?: string;
  kind?: V2BackendKind;
  model?: string;
  version?: number;
  bindingId?: string;
  dataBoundary?: V2DataBoundary;
  billingKind?: V2BillingKind;
  runtimeNodeId?: string;
  sessionEpoch?: number;
  agent?: string;
  permissionMode?: string;
  [key: string]: unknown;
};

export type V2BillingOwner =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "personal"; userId?: string }
  | Record<string, unknown>;

export type V2UsageMetrics = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  [key: string]: unknown;
};

export type V2PendingAction = {
  id: string;
  workspaceId: string;
  projectId: string | null;
  sessionId: string | null;
  initiatorUserId: string | null;
  initiatorAuthKind: string | null;
  idempotencyKey: string;
  command: string;
  policyTier: "ask";
  policyVersion: number;
  canonicalPayload: Record<string, unknown>;
  payloadHash: string;
  targetFingerprint: string;
  previewSummary: Record<string, unknown>;
  status: V2ActionStatus;
  decidedBy: string | null;
  decidedAt: IsoDate | null;
  expiresAt: IsoDate;
  resolutionNote: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
};

export type V2Receipt = {
  id: string;
  command: string;
  pendingActionId: string | null;
  resultRef: Record<string, unknown>;
  actorChain: Record<string, unknown>;
  committedAt: IsoDate;
};

export type V2ActionReceipt = {
  id: string;
  result: Record<string, unknown>;
  actorChain: Record<string, unknown>;
  committedAt: IsoDate;
};

export type V2InboxAction = V2PendingAction & {
  canConfirm: boolean;
  canCancel: boolean;
  blockedReason: string | null;
};

export type V2ActionDetailDTO = {
  action: V2PendingAction;
  canConfirm: boolean;
  canCancel: boolean;
  blockedReason: string | null;
  receipt: V2ActionReceipt | null;
};

export type V2DeliverySummary = {
  taskId: string;
  title: string;
  projectId: string;
  instanceId: string;
  stage: V2Stage;
  disposition: V2Disposition;
  dispositionReason: string | null;
  statusRevision: number;
  currentCandidateRevisionId: string | null;
  latestBackend: V2ActualBackendSnapshot | null;
  latestReview: string | null;
};

export type V2InboxDTO = {
  counts: {
    pendingActions: number;
    waitingAcceptance: number;
    blocked: number;
    total: number;
  };
  pendingActions: V2InboxAction[];
  recentActions: V2InboxAction[];
  waitingAcceptance: V2DeliverySummary[];
  blockedAlerts: V2DeliverySummary[];
};

export type V2DeliveryProjectSummary = {
  id: string;
  name: string;
  slug: string;
  defaultWorkflowKey: string | null;
  writerEpoch: number;
};

export type V2DeliveriesDTO = {
  deliveries: V2DeliverySummary[];
};

export type V2ArtifactRevisionItem = {
  artifactId: string;
  revisionId: string;
  revisionNo: number;
  sha256: string;
  bytes: number;
  contentText: string | null;
  createdAt: IsoDate;
  producerAttemptId: string | null;
};

export type V2LineDiff = {
  startLine: number;
  removed: string[];
  added: string[];
};

export type V2AttemptBase = {
  id: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  instanceId: string;
  roleRevisionId: string;
  backendProfileId: string | null;
  nodeKey: string;
  attemptNo: number;
  fence: number;
  state:
    | "queued"
    | "running"
    | "stopping"
    | "reconcile_required"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "timed_out";
  actualBackendSnapshot: V2ActualBackendSnapshot;
  billingOwner: V2BillingOwner;
  grantedCapabilities: V2Capability[];
  dataBoundary: V2DataBoundary;
  executionRef: string | null;
  leaseExpiresAt: IsoDate | null;
  releasedAt: IsoDate | null;
  releaseEvidence: Record<string, unknown> | null;
  usage: V2UsageMetrics | null;
  errorCode: string | null;
  errorMessage: string | null;
  initiatedBy: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
};

export type V2NodeAttempt = V2AttemptBase & {
  reconcileRequired: boolean;
  pauseReason: string | null;
};

export type V2ContextManifestEntry = {
  layer?: string;
  key?: string;
  artifactRevisionId?: string;
  required?: boolean;
  tokens?: number;
  bytes?: number;
  sha256?: string;
  truncated?: boolean;
  included?: boolean;
  omittedReason?: string;
  [key: string]: unknown;
};

export type V2ContextManifestBudget = {
  maxTotalTokens?: number;
  reservedOutputTokens?: number;
  usedTokens?: number;
  estimator?: string;
  actorUserId?: string;
  projectId?: string | null;
  [key: string]: unknown;
};

export type V2ContextManifest = {
  id: string;
  workspaceId: string;
  roleRevisionId: string | null;
  backendProfileId: string | null;
  attemptId: string | null;
  sessionId: string | null;
  turnNo: number | null;
  manifestDigest: string;
  policyVersion: number;
  budget: V2ContextManifestBudget;
  orderedEntries: V2ContextManifestEntry[];
  permittedRevisionIds: string[];
  dataDestination: V2DataBoundary;
  createdAt: IsoDate;
};

export type V2ContextRead = {
  workspaceId: string;
  manifestId: string;
  seq: number;
  artifactRevisionId: string;
  section: string | null;
  fragmentSha256: string;
  bytes: number;
  deliveredAt: IsoDate;
};

export type V2LibraryVersionRef = {
  documentId: string;
  title: string;
  libraryKind: V2LibraryKind;
  revisionId: string;
  revisionNo: number;
  sha256: string;
};

export type V2ReviewFinding = {
  location?: string;
  scenario?: string;
  impact?: string;
  evidence?: string;
  note?: string;
  [key: string]: unknown;
};

export type V2ReviewFindingsPayload = {
  summary?: string;
  p0?: V2ReviewFinding[];
  p1?: V2ReviewFinding[];
  p2?: V2ReviewFinding[];
  [key: string]: unknown;
};

export type V2IsolationProof = {
  mode?: V2BackendKind;
  manifestId?: string;
  manifestDigest?: string;
  readOnlyCapabilities?: boolean;
  freshRequestChain?: boolean;
  noProducerHistory?: boolean;
  provider?: string;
  requestId?: string;
  model?: string;
  acpSessionId?: string;
  producerSessionId?: string | null;
  sessionIsolated?: boolean;
  nodeId?: string;
  resolvedAgent?: string;
  runtimeNodeId?: string;
  [key: string]: unknown;
};

export type V2ReviewEvidence = {
  id: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  attemptId: string;
  subjectArtifactId: string;
  subjectRevisionId: string;
  kind: "review" | "qa";
  verdict:
    | "approve"
    | "request_changes"
    | "pass"
    | "fail"
    | "parse_failed"
    | "failed";
  p0Count: number;
  p1Count: number;
  p2Count: number;
  findings: V2ReviewFindingsPayload;
  isolationProof: V2IsolationProof;
  evidenceRefs: unknown[];
  isIndependent: boolean;
  createdAt: IsoDate;
};

export type V2AcceptanceDecision = {
  id: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  instanceId: string;
  candidateArtifactId: string;
  candidateRevisionId: string;
  decision: "approved" | "rejected";
  expectedStatusRevision: number;
  actorUserId: string | null;
  actorSnapshot: Record<string, unknown>;
  reason: string | null;
  commandId: string;
  fromStage: V2Stage;
  toStage: V2Stage;
  createdAt: IsoDate;
};

export type V2AvailableBackendForSwitch = {
  profileId: string;
  kind: V2BackendKind;
  model: string;
  dataBoundary: V2DataBoundary;
  billingKind: V2BillingKind;
  online: boolean;
};

export type V2DependencyContract = {
  id: string;
  workspaceId: string;
  projectId: string;
  upstreamTaskId: string;
  downstreamTaskId: string;
  outputPort: string;
  unlockOn: "artifact_accepted" | "pr_merged";
  repoId: string | null;
  targetRef: string | null;
  status: "active" | "satisfied" | "superseded" | "cancelled";
  satisfiedRevisionId: string | null;
  satisfiedAt: IsoDate | null;
  createdBy: string | null;
  createdAt: IsoDate;
};

export type V2TimelineEntry = {
  at: IsoDate;
  type: string;
  data: Record<string, unknown>;
};

export type V2DeliveryReportDTO = {
  project: {
    id: string;
    name: string;
    writerMode: V2WriterMode;
    hasRepoBinding: boolean;
  };
  task: {
    id: string;
    title: string;
    description: string | null;
    columnId: string | null;
    stage: V2Stage;
    disposition: V2Disposition;
    dispositionReason: string | null;
    statusRevision: number;
  };
  workflow: {
    instanceId: string;
    workflowRevisionId: string;
    workflowKey: string;
    workflowVersion: number;
    currentNodeKey: string | null;
    reworkCounts: Record<string, number>;
    closedAt: IsoDate | null;
    graphNodes: V2GraphNode[];
    graphEdges?: V2GraphEdge[];
  };
  acceptanceCriteria: string[];
  currentCandidate: V2ArtifactRevisionItem | null;
  revisions: V2ArtifactRevisionItem[];
  diffFromPrevious: V2LineDiff | null;
  provenance: {
    producerAttempt: V2AttemptBase | null;
    actualBackendSnapshot: V2ActualBackendSnapshot | null;
    billingOwner: V2BillingOwner | null;
    dataBoundary: V2DataBoundary | null;
    usage: V2UsageMetrics;
    contextManifest: V2ContextManifest | null;
    libraryVersions: V2LibraryVersionRef[];
    contextReads: V2ContextRead[];
  };
  review: {
    currentRevisionReviews: V2ReviewEvidence[];
    historicalReviews: V2ReviewEvidence[];
    qualifiedForAcceptance: boolean;
    qualificationReason: string | null;
    unverifiedItems: string[];
  };
  acceptance: {
    canResume: boolean;
    resumeBlockedReason: string | null;
    canApprove: boolean;
    canReject: boolean;
    blockedReason: string | null;
    decisions: V2AcceptanceDecision[];
  };
  attempts: V2NodeAttempt[];
  availableBackendsForSwitch: V2AvailableBackendForSwitch[];
  dependencies: V2DependencyContract[];
  timeline: V2TimelineEntry[];
};

export type V2RoleRevisionFull = {
  id: string;
  workspaceId: string;
  roleId: string;
  version: number;
  responsibilities: string;
  ioContract: Record<string, unknown>;
  instructionsContent: string;
  contentSha256: string;
  changeNote: string | null;
  publishedBy: string | null;
  publishedBySnapshot: string | null;
  createdAt: IsoDate;
};

export type V2RoleRevisionMeta = {
  id: string;
  version: number;
  contentSha256: string;
  changeNote: string | null;
  createdAt: IsoDate;
  publishedBy: string | null;
};

export type V2Role = {
  id: string;
  workspaceId: string;
  key: string;
  displayName: string;
  isBuiltin: boolean;
  hardCapabilityCeiling: V2Capability[];
  currentRevisionId: string | null;
  revokedAt: IsoDate | null;
  createdBy: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  currentRevision: V2RoleRevisionFull | null;
  revisions: V2RoleRevisionMeta[];
};

export type V2BackendProfile = {
  id: string;
  workspaceId: string;
  profileKey: string;
  version: number;
  kind: V2BackendKind;
  displayName: string;
  model: string;
  strengthTags: string[];
  capabilities: V2Capability[];
  dataBoundary: V2DataBoundary;
  billingKind: V2BillingKind;
  ownerUserId: string | null;
  chatModelConfigId: string | null;
  runtimeNodeId: string | null;
  managedPoolKey: string | null;
  endpointPolicy: { localOnly?: boolean };
  disabledAt: IsoDate | null;
  disabledReason: string | null;
  createdBy: string | null;
  createdAt: IsoDate;
};

export type V2ProjectRoleBinding = {
  id: string;
  workspaceId: string;
  projectId: string;
  roleId: string;
  roleRevisionId: string;
  backendProfileId: string | null;
  version: number;
  projectInstructionsOverride: string | null;
  mountedDocumentIds: string[];
  narrowedCapabilities: V2Capability[];
  isActive: boolean;
  retiredAt: IsoDate | null;
  createdBy: string | null;
  createdAt: IsoDate;
  effectiveCapabilities: V2Capability[];
};

export type V2LibraryDocumentListItem = {
  id: string;
  workspaceId: string;
  artifactId: string;
  projectId: string | null;
  libraryKind: V2LibraryKind;
  authority: "platform" | "git";
  scope: V2LibraryScope;
  title: string;
  lifecycleState: V2LibraryLifecycleState;
  verifiedAt: IsoDate | null;
  verifiedBy: string | null;
  publishedRevisionId: string | null;
  mirrorStatus: "none" | "synced" | "conflict" | "missing" | "error";
  createdBy: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  key: string;
  latestRevisionId: string | null;
};

export type V2LibraryRevisionItem = {
  id: string;
  revisionNo: number;
  parentRevisionId: string | null;
  mimeType: string;
  schemaId: string | null;
  schemaVersion: string | null;
  sha256: string;
  bytes: string;
  extractionStatus: "not_applicable" | "pending" | "succeeded" | "failed";
  extractedLineCount: number | null;
  createdAt: IsoDate;
  createdBy: string | null;
};

export type V2LibraryPublicationEvent = {
  id: string;
  workspaceId: string;
  documentId: string;
  artifactId: string;
  revisionId: string;
  seq: number;
  fromState: V2LibraryLifecycleState | null;
  toState: V2LibraryLifecycleState;
  actorUserId: string | null;
  actorSnapshot: Record<string, unknown>;
  reason: string | null;
  sourceRevisionId: string | null;
  createdAt: IsoDate;
};

export type V2LibraryDocumentDetail = {
  document: Omit<V2LibraryDocumentListItem, "latestRevisionId">;
  revisions: V2LibraryRevisionItem[];
  currentPublishedRevision: { id: string; content: string | null } | null;
  latestRevision: { id: string; content: string | null } | null;
  publications: V2LibraryPublicationEvent[];
};

export type V2WorkflowRevisionSummary = {
  id: string;
  workspaceId: string;
  workflowKey: string;
  version: number;
  libraryDocumentId: string;
  libraryArtifactId: string;
  libraryRevisionId: string;
  schemaVersion: number;
  digest: string;
  publishedBy: string | null;
  publishedBySnapshot: string;
  createdAt: IsoDate;
};

export type V2WorkflowRevisionDetail = V2WorkflowRevisionSummary & {
  graph: V2WorkflowGraph;
};

export type V2ProjectInspectResponse = {
  exists: boolean;
  projectId: string;
  workspaceId: string;
  row: {
    workspaceId: string;
    projectId: string;
    writerMode: V2WriterMode;
    writerEpoch: number;
    firstV2WriteAt: IsoDate | null;
    defaultWorkflowKey: string | null;
  } | null;
  writerMode: V2WriterMode;
  writerEpoch: number;
  unmappedLegacyTaskCount: number;
  ready: boolean;
  blockers: Record<string, number>;
  hasV2Writes: boolean;
};

export type V2CommandExecutedResponse<TResult = Record<string, unknown>> = {
  status: "executed" | "confirmed";
  receipt: {
    id: string;
    command: string;
    resultRef: TResult;
    committedAt: IsoDate;
  };
  result: TResult;
};

export type V2CommandPendingApprovalResponse = {
  status: "pending_approval";
  actionId: string;
  action?: V2PendingAction;
  reviewUrl: string;
  expiresAt: IsoDate;
  targetFingerprint: string;
  previewSummary: Record<string, unknown>;
};

export type V2AskCommandResponse<TResult = Record<string, unknown>> =
  | V2CommandPendingApprovalResponse
  | V2CommandExecutedResponse<TResult>;

export type V2DecideActionResponse =
  | {
      status: "confirmed";
      action: V2PendingAction;
      receipt: {
        id: string;
        command: string;
        resultRef: Record<string, unknown>;
        committedAt: IsoDate;
      };
    }
  | {
      status: "cancelled";
      action: V2PendingAction;
    };

export type V2PendingActionCardData = {
  kind: "v2_pending_action";
  actionId: string;
  reviewUrl: string;
  previewSummary: Record<string, unknown>;
  status: V2ActionStatus | string;
  expiresAt: IsoDate;
};
