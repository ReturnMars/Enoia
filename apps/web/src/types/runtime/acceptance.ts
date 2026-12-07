import type {
  RunDeliveryStatus,
  RunDiffData,
  RunRole,
  RunStatus,
  RunTestResultData,
} from "./execution";
import type { ApproverRole, ProjectWorkflow, WorkflowStage } from "./workflow";
import type {
  CandidateReview,
  EligibleReviewNode,
  TaskCandidateStatus,
  TaskWorkflowState,
} from "./workflow-state";

export type AcceptanceTaskReceipt = {
  id: string;
  status: string;
  columnId: string | null;
  statusRevision: number;
};

export type AcceptanceTaskSummary = AcceptanceTaskReceipt & {
  title: string;
  stage: WorkflowStage | null;
};

export type AcceptanceBindingSummary = {
  repoId: string;
  repoUrl: string | null;
  baseBranch: string;
  backlogColumnId: string | null;
  readyColumnId: string | null;
  inProgressColumnId: string | null;
  inReviewColumnId: string | null;
  humanAcceptanceColumnId: string | null;
  doneColumnId: string | null;
  blockedColumnId: string | null;
};

export type AcceptanceCandidateDiffSummary = Omit<RunDiffData, "patchSummary">;

export type AcceptanceCandidateTestSummary = Omit<
  RunTestResultData,
  "command" | "outputSummary"
>;

export type AcceptanceReworkLink = {
  source: "human_rejection" | "auto_review";
  candidateId: string;
  decisionId?: string;
};

export type AcceptanceSourceRun = {
  runId: string;
  nodeId: string | null;
  initiatedBy: string;
  role: RunRole;
  status: RunStatus;
  fence: number;
  candidateId: string | null;
  resolvedAgent: string | null;
  acpSessionId: string | null;
  heterogeneousFallback: boolean;
  releaseReason: string | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
  rework: AcceptanceReworkLink | null;
};

export type AcceptanceDelivery = {
  deliveryId: string;
  runId: string;
  fence: number;
  provider: string;
  repoOwner: string;
  repoName: string;
  baseBranch: string;
  headBranch: string;
  baseCommit: string;
  headCommit: string;
  status: RunDeliveryStatus;
  prNumber: number | null;
  prUrl: string | null;
  pushedAt: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AcceptanceDecisionKind = "approved" | "rejected";

export type AcceptanceDecision = {
  decisionId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  candidateId: string;
  decision: AcceptanceDecisionKind;
  actorUserId: string | null;
  actorName: string | null;
  comment: string | null;
  statusRevision: number;
  fromColumnId: string | null;
  toColumnId: string | null;
  triggeredRework: boolean;
  prNumber: number | null;
  prUrl: string | null;
  createdAt: string;
};

export type AcceptanceCandidateSummary = {
  candidateId: string;
  sourceRunId: string;
  sourceFence: number;
  sourceRole: "architect" | "developer";
  sourceAgent: string | null;
  sourceSessionId: string | null;
  repoId: string;
  baseCommit: string;
  headCommit: string;
  branchName: string | null;
  deliveryId: string | null;
  status: TaskCandidateStatus;
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
  repoMismatch: boolean;
  diffSummary: AcceptanceCandidateDiffSummary | null;
  testSummary: AcceptanceCandidateTestSummary | null;
};

export type AcceptanceCandidate = AcceptanceCandidateSummary & {
  sourceRun: AcceptanceSourceRun | null;
  delivery: AcceptanceDelivery | null;
  reviews: CandidateReview[];
  decisions: AcceptanceDecision[];
};

export type AcceptancePermissions = {
  canApprove: boolean;
  canReject: boolean;
  requiredApproverRoles: ApproverRole[];
  blockedReason: string | null;
};

export type AcceptanceTimelineEntry =
  | {
      kind: "run";
      at: string;
      id: string;
      run: AcceptanceSourceRun;
    }
  | {
      kind: "rework_run";
      at: string;
      id: string;
      runId: string;
      source: "human_rejection" | "auto_review";
      candidateId: string;
      decisionId?: string;
    }
  | {
      kind: "run_released";
      at: string;
      id: string;
      runId: string;
      status: RunStatus;
      releaseReason: string | null;
    }
  | {
      kind: "delivery";
      at: string;
      id: string;
      candidateId: string | null;
      delivery: AcceptanceDelivery;
    }
  | {
      kind: "candidate";
      at: string;
      id: string;
      candidate: AcceptanceCandidateSummary;
    }
  | {
      kind: "review";
      at: string;
      id: string;
      review: CandidateReview;
    }
  | {
      kind: "auto_rework_requested";
      at: string;
      id: string;
      candidateId: string;
      reviewId: string;
      autoDispatchRequested: boolean;
    }
  | {
      kind: "circuit_breaker";
      at: string;
      id: string;
      candidateId: string;
      reviewId: string;
      reason: string;
    }
  | {
      kind: "human_decision";
      at: string;
      id: string;
      decision: AcceptanceDecision;
    };

export type TaskAcceptanceResponse = {
  task: AcceptanceTaskSummary;
  binding: AcceptanceBindingSummary | null;
  workflow: ProjectWorkflow | null;
  workflowState: TaskWorkflowState;
  permissions: AcceptancePermissions;
  currentCandidate: AcceptanceCandidate | null;
  candidates: AcceptanceCandidate[];
  decisions: AcceptanceDecision[];
  timeline: AcceptanceTimelineEntry[];
  availableDispatchRoles: RunRole[];
  eligibleReviewNodes: EligibleReviewNode[];
  repoMismatch: boolean;
};

export type ApproveAcceptanceRequest = {
  candidateId: string;
  expectedStatusRevision: number;
  comment?: string;
};

export type ApproveAcceptancePrMergeHint = {
  prNumber: number | null;
  prUrl: string | null;
  manualMergeRequired: true;
};

export type ApproveAcceptanceResponse = {
  decision: AcceptanceDecision;
  task: AcceptanceTaskReceipt;
  candidate: AcceptanceCandidateSummary;
  prMergeHint: ApproveAcceptancePrMergeHint;
};

export type RejectAcceptanceRequest = {
  candidateId: string;
  expectedStatusRevision: number;
  reason: string;
  autoDispatchRework?: boolean;
};

export type RejectAcceptanceReworkDispatch = {
  status: "dispatched" | "waiting_for_node" | "skipped";
  runId: string | null;
  waitingReason: string | null;
};

export type RejectAcceptanceResponse = {
  decision: AcceptanceDecision;
  task: AcceptanceTaskReceipt;
  candidate: AcceptanceCandidateSummary;
  workflowState: TaskWorkflowState;
  reworkDispatch: RejectAcceptanceReworkDispatch;
};
