import type { RunDiffData, RunRole, RunTestResultData } from "./execution";

export type TaskCandidateStatus =
  | "pending_review"
  | "in_review"
  | "review_failed"
  | "changes_requested"
  | "pending_qa"
  | "in_qa"
  | "qa_failed"
  | "ready_for_acceptance"
  | "accepted"
  | "human_rejected"
  | "superseded"
  | "blocked";

export type CandidateReviewRole = "reviewer" | "qa";

export type CandidateReviewVerdict =
  | "approve"
  | "request_changes"
  | "pass"
  | "fail"
  | "parse_failed"
  | "failed";

export type ReviewP0Finding = {
  location: string;
  scenario: string;
  impact: string;
  evidence: string;
};

export type ReviewP1Finding = {
  location: string;
  impact: string;
  evidence: string;
};

export type ReviewP2Finding = {
  location: string;
  note: string;
};

export type QaCheckItem = {
  name: string;
  passed: boolean;
  detail: string;
};

export type StructuredReviewerFindings = {
  verdict: "approve" | "request_changes";
  summary: string;
  p0: ReviewP0Finding[];
  p1: ReviewP1Finding[];
  p2: ReviewP2Finding[];
};

export type StructuredQaFindings = {
  verdict: "pass" | "fail";
  summary: string;
  positiveChecks: QaCheckItem[];
  negativeChecks: QaCheckItem[];
  evidence: string[];
};

export type FailedReviewFindings = {
  verdict: "parse_failed" | "failed";
  parseError?: string;
  reason?: string;
  summary?: string;
};

export type CandidateReviewFindings =
  | StructuredReviewerFindings
  | StructuredQaFindings
  | FailedReviewFindings
  | Record<string, unknown>;

export type PendingReworkContext = {
  source?: "auto_review" | "human_rejection";
  candidateId: string;
  summary: string;
  reason?: string;
  decisionId?: string;
  rejectedBy?: string;
  p0: ReviewP0Finding[];
};

export type TaskWorkflowState = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  currentCandidateId: string | null;
  autoReviewRejectCount: number;
  humanRejectCount: number;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
  pendingReworkContext: PendingReworkContext | null;
  lastAutoDispatchKey: string | null;
  waitingReason: string | null;
  updatedAt: string | null;
};

export type TaskCandidate = {
  candidateId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  sourceRunId: string;
  sourceFence: number;
  sourceRole: "architect" | "developer";
  sourceAgent: string | null;
  sourceSessionId: string | null;
  repoId: string;
  baseCommit: string;
  headCommit: string;
  branchName: string | null;
  bundleSha256: string | null;
  bundleBytes: number | null;
  deliveryId: string | null;
  handoffSummary: string | null;
  diffSummary: RunDiffData | null;
  testSummary: RunTestResultData | null;
  status: TaskCandidateStatus;
  isCurrent: boolean;
  repoMismatch?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CandidateReview = {
  reviewId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  candidateId: string;
  runId: string;
  role: CandidateReviewRole;
  reviewRound: number;
  developerSessionId: string | null;
  reviewerSessionId: string | null;
  sessionIsolated: boolean;
  sourceAgent: string | null;
  reviewerAgent: string | null;
  heterogeneous: boolean;
  heterogeneousFallback: boolean;
  verdict: CandidateReviewVerdict;
  p0Count: number;
  p1Count: number;
  p2Count: number;
  findings: CandidateReviewFindings;
  createdAt: string;
};

export type EligibleReviewNode = {
  nodeId: string;
  agent: string;
  heterogeneous: boolean;
  heterogeneousFallback: boolean;
};

export type TaskWorkflowStateResponse = {
  workflowState: TaskWorkflowState;
  currentCandidate: TaskCandidate | null;
  candidates: TaskCandidate[];
  reviews: CandidateReview[];
  availableDispatchRoles: RunRole[];
  eligibleReviewNodes: EligibleReviewNode[];
  repoMismatch?: boolean;
};
