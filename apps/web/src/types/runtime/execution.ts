import type { WorkflowRole as RunRole } from "@enoia/workflow-engine/shared";

export type { RunRole };

export type RunStatus =
  | "queued"
  | "offered"
  | "running"
  | "interrupted"
  | "reconcile_required"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out";

export type TerminalOutcome =
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "reconcile_required";

export type CancelReason = "user" | "timeout" | "revoked" | "reconcile";

export type PermissionMode = "deny" | "reads" | "allow";

export type RunDeliveryStatus = "pending" | "pushed" | "pr_created" | "failed";

export type GitAuthMode = "pat" | "github_app";

export type RunEventKind =
  | "phase"
  | "log"
  | "diff"
  | "test_result"
  | "usage"
  | "terminal";

export type RunReleaseEvidence =
  | {
      source: "human";
      actorUserId: string;
      reason: string;
    }
  | {
      source: "daemon_event" | "daemon_resume";
      processTreeExitedAt: string;
    }
  | {
      source: "not_started";
    };

export type RunSnapshot = {
  runId: string;
  taskId: string;
  projectId: string;
  role: RunRole;
  repoId: string;
  baseCommit: string;
  timeoutSec: number;
  allowedPathsHint: string[];
  agent?: string;
  fence?: number;
  taskKey?: string;
  baseBranch?: string;
  skillVersion?: string;
  skillDigest?: string;
  templateSource?: "builtin" | "workspace" | "project";
  templateVersion?: number;
  templateRevisionId?: string | null;
  permissionMode?: PermissionMode;
  deliveryEnabled?: boolean;
  candidateId?: string;
  candidateCommit?: string;
  sourceRunId?: string;
  heterogeneousFallback?: boolean;
};

export type RunDiffFile = {
  path: string;
  status: string;
  additions: number;
  deletions: number;
};

export type RunDiffData = {
  baseCommit: string;
  headCommit?: string;
  branchName?: string;
  files: RunDiffFile[];
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  patchSummary: string;
  patchTruncated?: boolean;
  filesTruncated?: boolean;
};

export type RunTestResultData = {
  command: string;
  exitCode: number | null;
  passed: boolean;
  durationMs?: number;
  outputSummary: string;
  outputTruncated?: boolean;
};

export type RunUsageData = {
  available: boolean;
  reason?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextUsed?: number;
  contextSize?: number;
};

export type RunDelivery = {
  deliveryId: string;
  runId: string;
  fence: number;
  workspaceId: string;
  projectId: string;
  taskId: string;
  provider: string;
  repoOwner: string;
  repoName: string;
  baseBranch: string;
  headBranch: string;
  baseCommit: string;
  headCommit: string;
  status: RunDeliveryStatus;
  pushedAt: string | null;
  prNumber: number | null;
  prUrl: string | null;
  externalLinkId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RunResultSummary = {
  outcome: TerminalOutcome;
  processTreeExitedAt?: string | null;
  branchName?: string;
  headCommit?: string;
  hasCommits?: boolean;
  bundleSha256?: string;
  bundleBytes?: number;
  diffSummary?: RunDiffData;
  testSummary?: RunTestResultData;
  usage?: RunUsageData;
  errorCode?: string;
  errorMessage?: string;
  acpSessionId?: string;
  delivery: RunDelivery | null;
};

export type TaskRun = {
  runId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  nodeId: string | null;
  initiatedBy: string;
  role: RunRole;
  status: RunStatus;
  fence: number;
  localExecId: string | null;
  acpSessionId?: string | null;
  resolvedAgent?: string | null;
  candidateId?: string | null;
  heterogeneousFallback?: boolean;
  leaseExpiresAt: string | null;
  releasedAt: string | null;
  releaseReason: string | null;
  releaseEvidence: RunReleaseEvidence | null;
  lastAckedSeq: number;
  createdAt: string;
  updatedAt: string;
  snapshot: RunSnapshot;
  resultSummary: RunResultSummary | null;
  delivery: RunDelivery | null;
};

export type TaskRunEvent = {
  runId: string;
  seq: number;
  fence: number;
  kind: RunEventKind;
  data: Record<string, unknown>;
  payloadHash: string;
  createdAt: string;
  truncated?: boolean;
};

export type ProjectEnoiaBinding = {
  projectId: string;
  workspaceId: string;
  repoId: string;
  repoUrl: string | null;
  baseBranch: string;
  backlogColumnId?: string | null;
  readyColumnId: string;
  inProgressColumnId: string;
  inReviewColumnId: string;
  humanAcceptanceColumnId?: string | null;
  doneColumnId: string;
  blockedColumnId: string;
  gitProvider: string | null;
  gitAuthMode: GitAuthMode | null;
  gitCredentialMask: string | null;
  hasGitCredential: boolean;
  gitPrDraft: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ListTaskRunsResponse = {
  runs: TaskRun[];
  hasMore: boolean;
  nextCursor: string | null;
};

export type GetRunDetailResponse = {
  run: TaskRun;
  delivery: RunDelivery | null;
  events: TaskRunEvent[];
};

export type GetRunEventsResponse = {
  events: TaskRunEvent[];
  lastAckedSeq: number;
  hasMore: boolean;
  runStatus: RunStatus;
};

export type RunStatePayload = {
  run: TaskRun;
  delivery: RunDelivery | null;
};

export type DispatchTaskRunRequest = {
  taskId: string;
  nodeId: string;
  role: RunRole;
  agent?: string;
  baseCommit?: string;
  allowedPathsHint?: string[];
  testCommand?: string;
  timeoutSec?: number;
  expectedCandidateId?: string;
};

export type DispatchTaskRunInput = DispatchTaskRunRequest;

export type DispatchTaskRunResponse = {
  run: TaskRun;
  snapshot: RunSnapshot;
};

export type CancelTaskRunRequest = {
  reason?: CancelReason;
};

export type CancelTaskRunResponse = {
  ok: true;
};

export type ReleaseTaskRunRequest = {
  reason: string;
  confirmedIsolated: true;
};

export type ReleaseTaskRunResponse = {
  run: TaskRun;
};

export type RetryRunDeliveryResponse = {
  delivery: RunDelivery;
};

export type GetProjectBindingResponse = {
  binding: ProjectEnoiaBinding | null;
};

export type UpdateProjectBindingRequest = {
  repoId: string;
  repoUrl?: string | null;
  baseBranch?: string;
  backlogColumnId?: string | null;
  readyColumnId: string;
  inProgressColumnId: string;
  inReviewColumnId: string;
  humanAcceptanceColumnId?: string | null;
  doneColumnId: string;
  blockedColumnId: string;
  gitAuthMode?: GitAuthMode | null;
  gitAuthToken?: string;
  clearGitCredential?: boolean;
  gitPrDraft?: boolean;
};

export type UpdateProjectBindingResponse = {
  binding: ProjectEnoiaBinding;
};

export type TestProjectBindingGitRequest = {
  repoUrl?: string;
  baseBranch?: string;
  gitAuthMode?: GitAuthMode;
  gitAuthToken?: string;
};

export type TestProjectBindingGitResponse = {
  ok: true;
  repoUrl: string;
  baseBranch: string;
};

export type RunStreamStatus =
  | "idle"
  | "connecting"
  | "live"
  | "reconnecting"
  | "closed"
  | "error";
