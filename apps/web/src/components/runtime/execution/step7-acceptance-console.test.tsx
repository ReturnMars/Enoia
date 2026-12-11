import enUS from "@i18n/en-US.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { RuntimeApiError } from "@/fetchers/runtime/runtime-http";
import { resolveRunExecutionErrorMessage } from "@/hooks/mutations/runtime/runtime-error";
import { taskAcceptanceQueryKey } from "@/hooks/queries/runtime/run-cache";
import {
  shouldPollTaskAcceptance,
  TASK_ACCEPTANCE_IDLE_POLL_INTERVAL_MS,
  TASK_ACCEPTANCE_POLL_INTERVAL_MS,
  useGetTaskAcceptance,
} from "@/hooks/queries/runtime/use-get-task-acceptance";
import { resolveKnownTaskWorkflowErrorMessage } from "@/lib/task-workflow-error";
import type {
  AcceptanceCandidate,
  AcceptanceDecision,
  ApproveAcceptanceResponse,
  CandidateReview,
  GetRunDetailResponse,
  ProjectEnoiaBinding,
  RejectAcceptanceResponse,
  RuntimeNodeSummary,
  TaskAcceptanceResponse,
  TaskRun,
  TaskWorkflowStateResponse,
} from "@/types/runtime";
import {
  ApproveAcceptanceDialog,
  RejectAcceptanceDialog,
} from "./acceptance-decision-dialogs";
import { DispatchRunDialog } from "./dispatch-run-dialog";
import { TaskExecutionPanel } from "./task-execution-panel";

function resolveTranslation(
  key: string,
  options?: Record<string, unknown>,
): string {
  const [namespace, rest] = key.includes(":")
    ? key.split(":", 2)
    : ["common", key];
  const segments = rest.split(".");
  let current: unknown = (enUS as Record<string, unknown>)[namespace];
  for (const segment of segments) {
    if (typeof current === "object" && current !== null && segment in current) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      current = undefined;
      break;
    }
  }
  const template =
    typeof current === "string"
      ? current
      : typeof options?.defaultValue === "string"
        ? options.defaultValue
        : key;

  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) => {
    const val = options?.[token];
    return val !== undefined && val !== null ? String(val) : "";
  });
}

const mocks = vi.hoisted(() => ({
  getProjectBinding: vi.fn(),
  getTaskRuns: vi.fn(),
  getTaskWorkflowState: vi.fn(),
  getTaskAcceptance: vi.fn(),
  approveTaskAcceptance: vi.fn(),
  rejectTaskAcceptance: vi.fn(),
  getRunDetail: vi.fn(),
  getRunEvents: vi.fn(),
  getRuntimes: vi.fn(),
  dispatchTaskRun: vi.fn(),
  cancelTaskRun: vi.fn(),
  releaseTaskRun: vi.fn(),
  retryRunDelivery: vi.fn(),
  streamRunEvents: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  canUpdateTasks: true,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    children,
    className,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) => {
    let href = to;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        href = href.replace(`$${k}`, v);
      }
    }
    return (
      <a href={href} className={className} {...rest}>
        {children}
      </a>
    );
  },
}));

vi.mock("@/lib/i18n", () => ({
  i18n: {
    t: resolveTranslation,
    language: "en-US",
    resolvedLanguage: "en-US",
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: resolveTranslation,
    i18n: { language: "en-US", resolvedLanguage: "en-US" },
  }),
}));

vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canUpdateTasks: () => mocks.canUpdateTasks,
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

vi.mock("@/fetchers/runtime/get-project-binding", () => ({
  getProjectBinding: (...args: unknown[]) => mocks.getProjectBinding(...args),
  default: (...args: unknown[]) => mocks.getProjectBinding(...args),
}));

vi.mock("@/fetchers/runtime/get-task-runs", () => ({
  getTaskRuns: (...args: unknown[]) => mocks.getTaskRuns(...args),
  default: (...args: unknown[]) => mocks.getTaskRuns(...args),
}));

vi.mock("@/fetchers/runtime/get-task-workflow-state", () => ({
  getTaskWorkflowState: (...args: unknown[]) =>
    mocks.getTaskWorkflowState(...args),
  default: (...args: unknown[]) => mocks.getTaskWorkflowState(...args),
}));

vi.mock("@/fetchers/runtime/get-task-acceptance", () => ({
  getTaskAcceptance: (...args: unknown[]) => mocks.getTaskAcceptance(...args),
  default: (...args: unknown[]) => mocks.getTaskAcceptance(...args),
}));

vi.mock("@/fetchers/runtime/approve-task-acceptance", () => ({
  approveTaskAcceptance: (...args: unknown[]) =>
    mocks.approveTaskAcceptance(...args),
  default: (...args: unknown[]) => mocks.approveTaskAcceptance(...args),
}));

vi.mock("@/fetchers/runtime/reject-task-acceptance", () => ({
  rejectTaskAcceptance: (...args: unknown[]) =>
    mocks.rejectTaskAcceptance(...args),
  default: (...args: unknown[]) => mocks.rejectTaskAcceptance(...args),
}));

vi.mock("@/fetchers/runtime/get-run-detail", () => ({
  getRunDetail: (...args: unknown[]) => mocks.getRunDetail(...args),
  default: (...args: unknown[]) => mocks.getRunDetail(...args),
}));

vi.mock("@/fetchers/runtime/get-run-events", () => ({
  getRunEvents: (...args: unknown[]) => mocks.getRunEvents(...args),
  default: (...args: unknown[]) => mocks.getRunEvents(...args),
}));

vi.mock("@/fetchers/runtime/get-runtimes", () => ({
  default: (...args: unknown[]) => mocks.getRuntimes(...args),
}));

vi.mock("@/fetchers/runtime/dispatch-task-run", () => ({
  dispatchTaskRun: (...args: unknown[]) => mocks.dispatchTaskRun(...args),
  default: (...args: unknown[]) => mocks.dispatchTaskRun(...args),
}));

vi.mock("@/fetchers/runtime/cancel-task-run", () => ({
  cancelTaskRun: (...args: unknown[]) => mocks.cancelTaskRun(...args),
  default: (...args: unknown[]) => mocks.cancelTaskRun(...args),
}));

vi.mock("@/fetchers/runtime/release-task-run", () => ({
  releaseTaskRun: (...args: unknown[]) => mocks.releaseTaskRun(...args),
  default: (...args: unknown[]) => mocks.releaseTaskRun(...args),
}));

vi.mock("@/fetchers/runtime/retry-run-delivery", () => ({
  retryRunDelivery: (...args: unknown[]) => mocks.retryRunDelivery(...args),
  default: (...args: unknown[]) => mocks.retryRunDelivery(...args),
}));

vi.mock("@/fetchers/runtime/stream-run-events", () => ({
  streamRunEvents: (...args: unknown[]) => mocks.streamRunEvents(...args),
  default: (...args: unknown[]) => mocks.streamRunEvents(...args),
}));

const BASE_BINDING: ProjectEnoiaBinding = {
  projectId: "proj-1",
  workspaceId: "ws-1",
  repoId: "enoia-core",
  repoUrl: "https://github.com/acme/enoia",
  baseBranch: "main",
  backlogColumnId: "col-backlog",
  readyColumnId: "col-ready",
  inProgressColumnId: "col-progress",
  inReviewColumnId: "col-review",
  humanAcceptanceColumnId: "col-acceptance",
  doneColumnId: "col-done",
  blockedColumnId: "col-blocked",
  gitProvider: "github",
  gitAuthMode: "pat",
  gitCredentialMask: "ghp_••••1234",
  hasGitCredential: true,
  gitPrDraft: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const NODE_A: RuntimeNodeSummary = {
  nodeId: "node-a",
  workspaceId: "ws-1",
  ownerUserId: "user-1",
  ownerName: "Alice",
  name: "Linux Reviewer Box",
  visibility: "team",
  deploymentKind: "local",
  status: "online",
  platformOs: "linux",
  platformArch: "x64",
  agents: ["claude-code", "codex"],
  repoIds: ["enoia-core"],
  maxConcurrency: 2,
  activeRunCount: 0,
  sessionEpoch: 2,
  lastSeenAt: "2026-12-07T10:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

function makeReview(overrides: Partial<CandidateReview> = {}): CandidateReview {
  return {
    reviewId: "rev-2",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    candidateId: "cand-2",
    runId: "run-rev-2",
    role: "reviewer",
    reviewRound: 2,
    developerSessionId: "dev-sess-2",
    reviewerSessionId: "rev-sess-2",
    sessionIsolated: true,
    sourceAgent: "codex",
    reviewerAgent: "claude-code",
    heterogeneous: true,
    heterogeneousFallback: false,
    verdict: "approve",
    p0Count: 0,
    p1Count: 1,
    p2Count: 0,
    findings: {
      verdict: "approve",
      summary: "All P0 issues resolved; clean diff and passing tests.",
      p0: [],
      p1: [
        {
          location: "apps/web/src/console.tsx:42",
          impact: "Minor helper extraction opportunity",
          evidence: "Repeated formatter call",
        },
      ],
      p2: [],
    },
    createdAt: "2026-12-07T11:20:00.000Z",
    ...overrides,
  };
}

function makeQaReview(
  overrides: Partial<CandidateReview> = {},
): CandidateReview {
  return makeReview({
    reviewId: "qa-2",
    runId: "run-qa-2",
    role: "qa",
    reviewRound: 1,
    reviewerSessionId: "qa-sess-2",
    reviewerAgent: "codex",
    heterogeneous: false,
    heterogeneousFallback: true,
    verdict: "pass",
    p0Count: 0,
    p1Count: 0,
    p2Count: 0,
    findings: {
      verdict: "pass",
      summary: "Positive and negative verification suites passed.",
      positiveChecks: [
        {
          name: "Approve transitions task to Done",
          passed: true,
          detail: "200 OK with manualMergeRequired=true",
        },
      ],
      negativeChecks: [
        {
          name: "Whitespace rejection reason rejected",
          passed: true,
          detail: "400 Bad Request returned",
        },
        {
          name: "Direct Kanban drag blocked",
          passed: true,
          detail: "409 ACCEPTANCE_COMMAND_REQUIRED",
        },
      ],
      evidence: ["pnpm run verify:step7-acceptance -> exit 0"],
    },
    createdAt: "2026-12-07T11:30:00.000Z",
    ...overrides,
  });
}

function makeDecision(
  overrides: Partial<AcceptanceDecision> = {},
): AcceptanceDecision {
  return {
    decisionId: "dec-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    candidateId: "cand-1",
    decision: "rejected",
    actorUserId: "user-leader",
    actorName: "Leader <script>alert(1)</script>",
    comment:
      "Missing edge-case guard for 409 conflict <img src=x onerror=alert(1)>",
    statusRevision: 3,
    fromColumnId: "col-acceptance",
    toColumnId: "col-ready",
    triggeredRework: true,
    prNumber: 41,
    prUrl: "https://github.com/acme/enoia/pull/41",
    createdAt: "2026-12-07T10:30:00.000Z",
    ...overrides,
  };
}

function makeCandidate(
  overrides: Partial<AcceptanceCandidate> = {},
): AcceptanceCandidate {
  return {
    candidateId: "cand-2",
    sourceRunId: "run-dev-2",
    sourceFence: 4,
    sourceRole: "developer",
    sourceAgent: "codex",
    sourceSessionId: "dev-sess-2",
    repoId: "enoia-core",
    baseCommit: "1111111111111111111111111111111111111111",
    headCommit: "abcdef1234567890abcdef1234567890abcdef12",
    branchName: "enoia/orb-9-cand2",
    deliveryId: "del-2",
    status: "ready_for_acceptance",
    isCurrent: true,
    createdAt: "2026-12-07T11:00:00.000Z",
    updatedAt: "2026-12-07T11:30:00.000Z",
    repoMismatch: false,
    diffSummary: {
      baseCommit: "1111111111111111111111111111111111111111",
      headCommit: "abcdef1234567890abcdef1234567890abcdef12",
      branchName: "enoia/orb-9-cand2",
      files: [
        {
          path: "apps/web/src/acceptance.tsx",
          status: "M",
          additions: 48,
          deletions: 6,
        },
      ],
      totalFiles: 1,
      totalAdditions: 48,
      totalDeletions: 6,
    },
    testSummary: {
      exitCode: 0,
      passed: true,
      durationMs: 3200,
    },
    sourceRun: {
      runId: "run-dev-2",
      nodeId: "node-a",
      initiatedBy: "user-leader",
      role: "developer",
      status: "succeeded",
      fence: 4,
      candidateId: "cand-2",
      resolvedAgent: "codex",
      acpSessionId: "dev-sess-2-full-id",
      heterogeneousFallback: false,
      releaseReason: null,
      releasedAt: "2026-12-07T11:05:00.000Z",
      createdAt: "2026-12-07T10:45:00.000Z",
      updatedAt: "2026-12-07T11:05:00.000Z",
      rework: {
        source: "human_rejection",
        candidateId: "cand-1",
        decisionId: "dec-1",
      },
    },
    delivery: {
      deliveryId: "del-2",
      runId: "run-dev-2",
      fence: 4,
      provider: "github",
      repoOwner: "acme",
      repoName: "enoia",
      baseBranch: "main",
      headBranch: "enoia/orb-9-cand2",
      baseCommit: "1111111111111111111111111111111111111111",
      headCommit: "abcdef1234567890abcdef1234567890abcdef12",
      status: "pr_created",
      prNumber: 42,
      prUrl: "https://github.com/acme/enoia/pull/42",
      pushedAt: "2026-12-07T11:01:00.000Z",
      errorCode: null,
      createdAt: "2026-12-07T11:00:00.000Z",
      updatedAt: "2026-12-07T11:02:00.000Z",
    },
    reviews: [makeQaReview(), makeReview()],
    decisions: [],
    ...overrides,
  };
}

function makeAcceptanceResponse(
  overrides: Partial<TaskAcceptanceResponse> = {},
): TaskAcceptanceResponse {
  const historicalDecision = makeDecision();
  const c1 = makeCandidate({
    candidateId: "cand-1",
    sourceRunId: "run-dev-1",
    sourceFence: 1,
    headCommit: "9999888877776666555544443333222211110000",
    branchName: "enoia/orb-9-cand1",
    status: "superseded",
    isCurrent: false,
    createdAt: "2026-12-07T09:00:00.000Z",
    updatedAt: "2026-12-07T10:30:00.000Z",
    sourceRun: {
      runId: "run-dev-1",
      nodeId: "node-a",
      initiatedBy: "user-1",
      role: "developer",
      status: "succeeded",
      fence: 1,
      candidateId: "cand-1",
      resolvedAgent: "codex",
      acpSessionId: "dev-sess-1",
      heterogeneousFallback: false,
      releaseReason: null,
      releasedAt: "2026-12-07T09:10:00.000Z",
      createdAt: "2026-12-07T08:50:00.000Z",
      updatedAt: "2026-12-07T09:10:00.000Z",
      rework: null,
    },
    delivery: {
      deliveryId: "del-1",
      runId: "run-dev-1",
      fence: 1,
      provider: "github",
      repoOwner: "acme",
      repoName: "enoia",
      baseBranch: "main",
      headBranch: "enoia/orb-9-cand1",
      baseCommit: "1111111111111111111111111111111111111111",
      headCommit: "9999888877776666555544443333222211110000",
      status: "pr_created",
      prNumber: 41,
      prUrl: "https://github.com/acme/enoia/pull/41",
      pushedAt: "2026-12-07T09:05:00.000Z",
      errorCode: null,
      createdAt: "2026-12-07T09:04:00.000Z",
      updatedAt: "2026-12-07T09:06:00.000Z",
    },
    reviews: [],
    decisions: [historicalDecision],
  });
  const c2 = makeCandidate();
  const currentCandidate =
    overrides.currentCandidate !== undefined ? overrides.currentCandidate : c2;
  const candidates = overrides.candidates ?? [c2, c1];
  const decisions = overrides.decisions ?? [historicalDecision];

  return {
    task: {
      id: "task-1",
      title: "Implement Step 7 Acceptance Console",
      status: "human-acceptance",
      columnId: "col-acceptance",
      statusRevision: 7,
      stage: "human_acceptance",
      ...overrides.task,
    },
    binding:
      overrides.binding !== undefined
        ? overrides.binding
        : {
            repoId: "enoia-core",
            repoUrl: "https://github.com/acme/enoia",
            baseBranch: "main",
            backlogColumnId: "col-backlog",
            readyColumnId: "col-ready",
            inProgressColumnId: "col-progress",
            inReviewColumnId: "col-review",
            humanAcceptanceColumnId: "col-acceptance",
            doneColumnId: "col-done",
            blockedColumnId: "col-blocked",
          },
    workflow: null,
    workflowState: {
      workspaceId: "ws-1",
      projectId: "proj-1",
      taskId: "task-1",
      currentCandidateId: currentCandidate?.candidateId ?? null,
      autoReviewRejectCount: 2,
      humanRejectCount: 1,
      circuitBreakerTripped: false,
      circuitBreakerReason: null,
      pendingReworkContext: null,
      lastAutoDispatchKey: null,
      waitingReason: "HUMAN_ACCEPTANCE_REQUIRED",
      updatedAt: "2026-12-07T11:30:00.000Z",
      ...overrides.workflowState,
    },
    permissions: {
      canApprove: true,
      canReject: true,
      requiredApproverRoles: ["owner", "admin"],
      blockedReason: null,
      ...overrides.permissions,
    },
    currentCandidate,
    candidates,
    decisions,
    timeline: overrides.timeline ?? [
      {
        kind: "run",
        at: "2026-12-07T08:50:00.000Z",
        id: "run-dev-1",
        run: c1.sourceRun!,
      },
      {
        kind: "delivery",
        at: "2026-12-07T09:06:00.000Z",
        id: "del-1",
        candidateId: "cand-1",
        delivery: c1.delivery!,
      },
      {
        kind: "candidate",
        at: "2026-12-07T09:07:00.000Z",
        id: "cand-1",
        candidate: c1,
      },
      {
        kind: "human_decision",
        at: "2026-12-07T10:30:00.000Z",
        id: "dec-1",
        decision: historicalDecision,
      },
      {
        kind: "rework_run",
        at: "2026-12-07T10:45:00.000Z",
        id: "run-dev-2",
        runId: "run-dev-2",
        source: "human_rejection",
        candidateId: "cand-1",
        decisionId: "dec-1",
      },
      {
        kind: "review",
        at: "2026-12-07T11:20:00.000Z",
        id: "rev-2",
        review: c2.reviews[1]!,
      },
      {
        kind: "run_released",
        at: "2026-12-07T11:21:00.000Z",
        id: "run-rev-2",
        runId: "run-rev-2",
        status: "succeeded",
        releaseReason: null,
      },
    ],
    availableDispatchRoles: overrides.availableDispatchRoles ?? [],
    eligibleReviewNodes: overrides.eligibleReviewNodes ?? [],
    repoMismatch: overrides.repoMismatch ?? false,
  };
}

function makeSourceRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    runId: "run-dev-2",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    nodeId: "node-a",
    initiatedBy: "user-leader",
    role: "developer",
    status: "succeeded",
    fence: 4,
    localExecId: "exec-4",
    acpSessionId: "dev-sess-2-full-id",
    resolvedAgent: "codex",
    candidateId: "cand-2",
    heterogeneousFallback: false,
    leaseExpiresAt: null,
    releasedAt: "2026-12-07T11:05:00.000Z",
    releaseReason: null,
    releaseEvidence: {
      source: "daemon_event",
      processTreeExitedAt: "2026-12-07T11:04:55.000Z",
    },
    lastAckedSeq: 2,
    createdAt: "2026-12-07T10:45:00.000Z",
    updatedAt: "2026-12-07T11:05:00.000Z",
    snapshot: {
      runId: "run-dev-2",
      taskId: "task-1",
      projectId: "proj-1",
      role: "developer",
      repoId: "enoia-core",
      baseCommit: "1111111111111111111111111111111111111111",
      timeoutSec: 1200,
      allowedPathsHint: [],
      agent: "codex",
      templateSource: "project",
      templateVersion: 3,
      skillVersion: "sha256:0123456789abcdef",
      permissionMode: "allow",
      deliveryEnabled: true,
    },
    resultSummary: {
      outcome: "succeeded",
      branchName: "enoia/orb-9-cand2",
      headCommit: "abcdef1234567890abcdef1234567890abcdef12",
      hasCommits: true,
      diffSummary: {
        baseCommit: "1111111111111111111111111111111111111111",
        headCommit: "abcdef1234567890abcdef1234567890abcdef12",
        branchName: "enoia/orb-9-cand2",
        files: [
          {
            path: "apps/web/src/acceptance.tsx",
            status: "M",
            additions: 48,
            deletions: 6,
          },
        ],
        totalFiles: 1,
        totalAdditions: 48,
        totalDeletions: 6,
        patchSummary:
          'diff --git a/apps/web/src/acceptance.tsx b/apps/web/src/acceptance.tsx\n@@ -1,2 +1,3 @@\n+const safe = "<img src=x onerror=alert(1)>";\n-const oldVal = 1;',
      },
      testSummary: {
        command: "pnpm --filter @kaneo/web test",
        exitCode: 0,
        passed: true,
        durationMs: 3200,
        outputSummary: "All 12 Step 7 UI tests passed",
      },
      delivery: null,
    },
    delivery: null,
    ...overrides,
  };
}

function makeWorkflowResponse(
  overrides: Partial<TaskWorkflowStateResponse> = {},
): TaskWorkflowStateResponse {
  return {
    workflowState: {
      workspaceId: "ws-1",
      projectId: "proj-1",
      taskId: "task-1",
      currentCandidateId: "cand-2",
      autoReviewRejectCount: 2,
      humanRejectCount: 1,
      circuitBreakerTripped: false,
      circuitBreakerReason: null,
      pendingReworkContext: null,
      lastAutoDispatchKey: null,
      waitingReason: "HUMAN_ACCEPTANCE_REQUIRED",
      updatedAt: "2026-12-07T11:30:00.000Z",
      ...overrides.workflowState,
    },
    currentCandidate: overrides.currentCandidate ?? null,
    candidates: overrides.candidates ?? [],
    reviews: overrides.reviews ?? [],
    availableDispatchRoles: overrides.availableDispatchRoles ?? [],
    eligibleReviewNodes: overrides.eligibleReviewNodes ?? [],
    repoMismatch: overrides.repoMismatch ?? false,
  };
}

function makeQueryClient(refetchOnMount: boolean = true) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount,
        refetchOnWindowFocus: false,
      },
      mutations: { retry: false },
    },
  });
}

beforeEach(() => {
  mocks.canUpdateTasks = true;
  mocks.getProjectBinding.mockResolvedValue({ binding: BASE_BINDING });
  const run2 = makeSourceRun();
  const run1 = makeSourceRun({
    runId: "run-dev-1",
    fence: 1,
    createdAt: "2026-12-07T08:50:00.000Z",
  });
  mocks.getTaskRuns.mockResolvedValue({
    runs: [run2, run1],
    hasMore: false,
    nextCursor: null,
  });
  mocks.getTaskWorkflowState.mockResolvedValue(makeWorkflowResponse());
  mocks.getTaskAcceptance.mockResolvedValue(makeAcceptanceResponse());
  mocks.getRunDetail.mockImplementation(
    async (_ws: string, runId: string): Promise<GetRunDetailResponse> => ({
      run: runId === "run-dev-1" ? run1 : run2,
      delivery: null,
      events: [],
    }),
  );
  mocks.getRuntimes.mockResolvedValue([NODE_A]);
  mocks.streamRunEvents.mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Step 7 Unified Structured Delivery Acceptance Console", () => {
  it("auto-selects Delivery & Acceptance in human_acceptance, renders candidate selector, safe PR link, embedded Diff, Test Report, Reviews/QA, immutable Decisions, and multi-round Timeline with jump-to-run", async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    // Auto-selected Delivery & Acceptance console
    const consoleEl = await screen.findByTestId("task-acceptance-console");
    expect(consoleEl).toBeInTheDocument();

    // Independent counters & safe GitHub PR link
    expect(
      screen.getByTestId("acceptance-auto-reject-count"),
    ).toHaveTextContent("Auto-review P0 rejections: 2");
    expect(
      screen.getByTestId("acceptance-human-reject-count"),
    ).toHaveTextContent("Human rejections: 1");

    const prBtn = screen.getByTestId("acceptance-open-pr-button");
    expect(prBtn).toHaveAttribute(
      "href",
      "https://github.com/acme/enoia/pull/42",
    );
    expect(prBtn).toHaveTextContent("Open PR #42");

    // 1. Diff & Changed Files tab fetches full unified diff from sourceRun.runId & renders safely
    const diffTab = await screen.findByTestId("run-diff-tab");
    expect(diffTab).toHaveTextContent("apps/web/src/acceptance.tsx");
    expect(diffTab).toHaveTextContent("+48");
    expect(diffTab).toHaveTextContent("-6");
    expect(diffTab.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(diffTab.querySelector("img")).toBeNull();

    // 2. Handoff & Test Report tab renders provenance + full RunTestTab
    fireEvent.click(screen.getByTestId("acceptance-tab-handoff"));
    const metaBox = await screen.findByTestId("acceptance-source-run-meta");
    expect(metaBox).toHaveTextContent("codex");
    expect(metaBox).toHaveTextContent("dev-sess-2-f");
    expect(
      screen.getByTestId("acceptance-template-provenance"),
    ).toHaveTextContent("v3");
    expect(
      screen.getByTestId("acceptance-rework-provenance"),
    ).toHaveTextContent(/Human rejection/i);
    const testTab = screen.getByTestId("run-test-tab");
    expect(testTab).toHaveTextContent("pnpm --filter @kaneo/web test");
    expect(testTab).toHaveTextContent("All 12 Step 7 UI tests passed");

    // 3. Reviews & QA tab shows session isolation proof, heterogeneous/fallback badges, P1 & QA checks
    fireEvent.click(screen.getByTestId("acceptance-tab-reviews"));
    const reviewsSection = await screen.findByTestId(
      "candidate-reviews-section",
    );
    expect(
      within(reviewsSection).getAllByTestId("candidate-review-card"),
    ).toHaveLength(2);
    expect(reviewsSection).toHaveTextContent(/Isolated Session/i);
    expect(reviewsSection).toHaveTextContent(/Heterogeneous/i);
    expect(reviewsSection).toHaveTextContent(/Same-Agent Fallback/i);
    expect(reviewsSection).toHaveTextContent(
      /Approve transitions task to Done/i,
    );

    // 4. Human Decisions tab shows historical decision safely (XSS escaped) + triggeredRework badge
    fireEvent.click(screen.getByTestId("acceptance-tab-decisions"));
    const decisionCard = await screen.findByTestId("acceptance-decision-card");
    expect(decisionCard).toHaveAttribute("data-decision-kind", "rejected");
    expect(decisionCard.querySelector("script")).toBeNull();
    expect(decisionCard.querySelector("img")).toBeNull();
    expect(decisionCard.textContent).toContain(
      "Leader <script>alert(1)</script>",
    );
    expect(decisionCard.textContent).toContain(
      "Missing edge-case guard for 409 conflict <img src=x onerror=alert(1)>",
    );
    expect(decisionCard).toHaveTextContent(/Rework auto-dispatch requested/i);

    // 5. Switch to historical C1 candidate -> shows read-only badge and Jump back CTA
    const candTrigger = screen.getByTestId("acceptance-candidate-select");
    fireEvent.click(candTrigger, { detail: 1 });
    const candOptions = await screen.findAllByRole("option");
    expect(candOptions).toHaveLength(2);
    fireEvent.pointerDown(candOptions[1]!);
    fireEvent.click(candOptions[1]!);
    expect(
      await screen.findByTestId("acceptance-historical-readonly-badge"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("acceptance-historical-banner"),
    ).toHaveTextContent(/C1.*C2/);
    fireEvent.click(screen.getByTestId("acceptance-switch-to-current"));
    await waitFor(() => {
      expect(
        screen.queryByTestId("acceptance-historical-readonly-badge"),
      ).toBeNull();
    });

    // 6. Multi-round timeline in chronological order + jump-to-run switches to Runs & Live Logs
    const timeline = screen.getByTestId("acceptance-timeline");
    const items = within(timeline).getAllByTestId("acceptance-timeline-item");
    expect(items).toHaveLength(7);
    expect(items[0]).toHaveAttribute("data-timeline-kind", "run");
    expect(items[3]).toHaveAttribute("data-timeline-kind", "human_decision");
    expect(items[4]).toHaveAttribute("data-timeline-kind", "rework_run");

    fireEvent.click(screen.getByTestId("timeline-inspect-run-run-dev-1"));
    await waitFor(() => {
      expect(screen.queryByTestId("task-acceptance-console")).toBeNull();
      expect(screen.getByTestId("run-resolved-agent")).toHaveTextContent(
        "codex",
      );
    });
  });

  it("Approve dialog freezes variables, sends exact candidateId & expectedStatusRevision, and renders manual PR merge banner without auto-merge claims", async () => {
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    let resolveApprove!: (value: ApproveAcceptanceResponse) => void;
    mocks.approveTaskAcceptance.mockImplementation(
      () =>
        new Promise<ApproveAcceptanceResponse>((resolve) => {
          resolveApprove = resolve;
        }),
    );

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("acceptance-approve-button"));
    const dialog = await screen.findByTestId("approve-acceptance-dialog");
    expect(
      within(dialog).getByTestId("approve-manual-merge-notice"),
    ).toHaveTextContent(/NOT auto-merged/i);
    expect(
      within(dialog).getByTestId("approve-target-snapshot"),
    ).toHaveTextContent("abcdef12");
    expect(
      within(dialog).getByTestId("approve-target-snapshot"),
    ).toHaveTextContent("rev #7");

    fireEvent.change(within(dialog).getByLabelText(/Acceptance note/i), {
      target: { value: "  Verified diff and QA evidence  " },
    });
    fireEvent.click(
      within(dialog).getByTestId("confirm-approve-acceptance-button"),
    );

    await waitFor(() => {
      expect(mocks.approveTaskAcceptance).toHaveBeenCalledWith(
        "ws-1",
        "task-1",
        {
          candidateId: "cand-2",
          expectedStatusRevision: 7,
          comment: "Verified diff and QA evidence",
        },
      );
    });

    resolveApprove({
      decision: makeDecision({
        decisionId: "dec-approve-1",
        candidateId: "cand-2",
        decision: "approved",
        comment: "Verified diff and QA evidence",
        statusRevision: 8,
        prNumber: 42,
        prUrl: "https://github.com/acme/enoia/pull/42",
        triggeredRework: false,
      }),
      task: {
        id: "task-1",
        status: "done",
        columnId: "col-done",
        statusRevision: 8,
      },
      candidate: makeCandidate({ status: "accepted" }),
      prMergeHint: {
        prNumber: 42,
        prUrl: "https://github.com/acme/enoia/pull/42",
        manualMergeRequired: true,
      },
    });

    const banner = await screen.findByTestId("acceptance-approved-banner");
    expect(banner).toHaveTextContent(/manual PR merge required/i);
    expect(banner).toHaveTextContent(/never auto-merges/i);
    const mergeCta = within(banner).getByTestId("acceptance-approved-open-pr");
    expect(mergeCta).toHaveAttribute(
      "href",
      "https://github.com/acme/enoia/pull/42",
    );
    expect(mergeCta).toHaveTextContent("Open PR #42 on GitHub to Merge");

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["task", "task-1"] }),
      );
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["tasks", "proj-1"] }),
      );
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: taskAcceptanceQueryKey("ws-1", "task-1"),
        }),
      );
    });

    // Switching to another task resets the acceptance console cleanly (keyed by workspace:project:task)
    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        task: {
          id: "task-2",
          title: "Task 2",
          status: "human-acceptance",
          columnId: "col-acceptance",
          statusRevision: 2,
          stage: "human_acceptance",
        },
      }),
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-2"
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId("acceptance-approved-banner")).toBeNull();
    });
  });

  it("Reject dialog blocks empty/whitespace reason, sends trimmed reason + autoDispatchRework, and renders dispatched & waiting_for_node outcomes", async () => {
    const dispatchedResponse: RejectAcceptanceResponse = {
      decision: makeDecision({
        decisionId: "dec-rej-2",
        candidateId: "cand-2",
        decision: "rejected",
        comment: "Fix retry button state on 409 conflict",
        statusRevision: 8,
        triggeredRework: true,
      }),
      task: {
        id: "task-1",
        status: "ready",
        columnId: "col-ready",
        statusRevision: 8,
      },
      candidate: makeCandidate({ status: "human_rejected" }),
      workflowState: {
        ...makeAcceptanceResponse().workflowState,
        humanRejectCount: 2,
      },
      reworkDispatch: {
        status: "dispatched",
        runId: "run-rework-99",
        waitingReason: null,
      },
    };
    mocks.rejectTaskAcceptance.mockResolvedValueOnce(dispatchedResponse);

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("acceptance-reject-button"));
    const dialog = await screen.findByTestId("reject-acceptance-dialog");

    // Empty and whitespace-only reasons are blocked inline
    const reasonInput = within(dialog).getByLabelText(/Rejection reason/i);
    fireEvent.change(reasonInput, { target: { value: "    \n\t  " } });
    fireEvent.click(
      within(dialog).getByTestId("confirm-reject-acceptance-button"),
    );

    expect(
      await within(dialog).findByTestId("reject-reason-error"),
    ).toHaveTextContent(/non-empty rejection reason/i);
    expect(mocks.rejectTaskAcceptance).not.toHaveBeenCalled();

    // Valid reason submits with autoDispatchRework: true by default
    fireEvent.change(reasonInput, {
      target: { value: "  Fix retry button state on 409 conflict  " },
    });
    expect(
      within(dialog).getByTestId("reject-reason-counter"),
    ).toHaveTextContent("38/4000");
    fireEvent.click(
      within(dialog).getByTestId("confirm-reject-acceptance-button"),
    );

    await waitFor(() => {
      expect(mocks.rejectTaskAcceptance).toHaveBeenCalledWith(
        "ws-1",
        "task-1",
        {
          candidateId: "cand-2",
          expectedStatusRevision: 7,
          reason: "Fix retry button state on 409 conflict",
          autoDispatchRework: true,
        },
      );
    });

    const dispatchedBanner = await screen.findByTestId(
      "acceptance-rejected-banner",
    );
    expect(dispatchedBanner).toHaveAttribute(
      "data-rework-status",
      "dispatched",
    );
    expect(
      within(dispatchedBanner).getByTestId("acceptance-inspect-rework-run"),
    ).toBeInTheDocument();

    // Second rejection test: waiting_for_node outcome
    const waitingResponse: RejectAcceptanceResponse = {
      ...dispatchedResponse,
      reworkDispatch: {
        status: "waiting_for_node",
        runId: null,
        waitingReason: "NO_ELIGIBLE_REWORK_NODE",
      },
    };
    mocks.rejectTaskAcceptance.mockResolvedValueOnce(waitingResponse);

    fireEvent.click(screen.getByTestId("acceptance-reject-button"));
    const dialog2 = await screen.findByTestId("reject-acceptance-dialog");
    fireEvent.change(within(dialog2).getByLabelText(/Rejection reason/i), {
      target: { value: "Add pagination test" },
    });
    fireEvent.click(
      within(dialog2).getByTestId("confirm-reject-acceptance-button"),
    );

    const waitingBanner = await screen.findByTestId(
      "acceptance-rejected-banner",
    );
    await waitFor(() => {
      expect(waitingBanner).toHaveAttribute(
        "data-rework-status",
        "waiting_for_node",
      );
    });
    expect(waitingBanner).toHaveTextContent(/awaiting an online node/i);
  });

  it("renders permission blockedReason for APPROVAL_REQUIRED, handles 409 STALE_STATUS_REVISION reload button, and maps Step 7 workflow errors", async () => {
    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        permissions: {
          canApprove: false,
          canReject: false,
          requiredApproverRoles: ["owner", "admin"],
          blockedReason: "APPROVAL_REQUIRED",
        },
      }),
    );

    const { unmount } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    const blocked = await screen.findByTestId("acceptance-blocked-reason");
    expect(blocked).toHaveAttribute("data-blocked-reason", "APPROVAL_REQUIRED");
    expect(blocked).toHaveTextContent(/owner \/ admin/i);
    expect(screen.getByTestId("acceptance-approve-button")).toBeDisabled();
    expect(screen.getByTestId("acceptance-reject-button")).toBeDisabled();
    unmount();

    // 409 STALE_STATUS_REVISION inside Approve dialog shows Reload Latest CTA
    mocks.getTaskAcceptance.mockResolvedValue(makeAcceptanceResponse());
    mocks.approveTaskAcceptance.mockRejectedValueOnce(
      new RuntimeApiError(409, "STALE_STATUS_REVISION", {
        code: "STALE_STATUS_REVISION",
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("acceptance-approve-button"));
    const dialog = await screen.findByTestId("approve-acceptance-dialog");
    fireEvent.click(
      within(dialog).getByTestId("confirm-approve-acceptance-button"),
    );

    const conflictAlert = await within(dialog).findByTestId(
      "acceptance-conflict-alert",
    );
    expect(conflictAlert).toHaveAttribute(
      "data-error-code",
      "STALE_STATUS_REVISION",
    );

    const callsBeforeReload = mocks.getTaskAcceptance.mock.calls.length;
    fireEvent.click(
      within(conflictAlert).getByTestId("acceptance-reload-latest-button"),
    );
    await waitFor(() => {
      expect(mocks.getTaskAcceptance.mock.calls.length).toBeGreaterThan(
        callsBeforeReload,
      );
    });

    // Verify localized Step 7 error mapping in both workflow & runtime helpers
    expect(
      resolveKnownTaskWorkflowErrorMessage(
        new RuntimeApiError(409, "ACCEPTANCE_COMMAND_REQUIRED", {
          code: "ACCEPTANCE_COMMAND_REQUIRED",
        }),
        resolveTranslation,
      ),
    ).toMatch(/Delivery Acceptance Console/i);

    for (const code of [
      "ACCEPTANCE_COMMAND_REQUIRED",
      "STALE_STATUS_REVISION",
      "STALE_CANDIDATE",
      "CANDIDATE_NOT_ACCEPTABLE",
      "TASK_ARCHIVED",
      "PROJECT_NOT_BOUND",
    ]) {
      expect(
        resolveKnownTaskWorkflowErrorMessage(
          new RuntimeApiError(409, code, { code }),
          resolveTranslation,
        ),
      ).not.toBeNull();
      expect(
        resolveRunExecutionErrorMessage(
          new RuntimeApiError(409, code, { code }),
          "tasks:execution.acceptance.toasts.approveFailed",
          "fallback",
          resolveTranslation,
        ),
      ).not.toBe("fallback");
    }
  });

  it("enforces refetchOnMount: true and smart polling intervals on useGetTaskAcceptance (5s active, 15s open bound idle, false for done/archived/unbound)", async () => {
    // Bound task in ready without candidates yet -> 15s gentle fallback poll
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          task: {
            ...makeAcceptanceResponse().task,
            status: "ready",
            stage: "ready",
          },
          workflowState: {
            ...makeAcceptanceResponse().workflowState,
            currentCandidateId: null,
            waitingReason: null,
          },
          currentCandidate: null,
          candidates: [],
        }),
      ),
    ).toBe(TASK_ACCEPTANCE_IDLE_POLL_INTERVAL_MS);

    // Bound task waiting in human_acceptance -> 15s gentle fallback poll
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          workflowState: {
            ...makeAcceptanceResponse().workflowState,
            waitingReason: "HUMAN_ACCEPTANCE_REQUIRED",
          },
          currentCandidate: makeCandidate({ status: "ready_for_acceptance" }),
        }),
      ),
    ).toBe(TASK_ACCEPTANCE_IDLE_POLL_INTERVAL_MS);

    // Active automation waitingReason -> 5s poll
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          workflowState: {
            ...makeAcceptanceResponse().workflowState,
            waitingReason: "AUTO_REVIEW_PENDING",
          },
          currentCandidate: makeCandidate({ status: "pending_review" }),
        }),
      ),
    ).toBe(TASK_ACCEPTANCE_POLL_INTERVAL_MS);

    // Active in_qa candidate -> 5s poll
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          workflowState: {
            ...makeAcceptanceResponse().workflowState,
            waitingReason: null,
          },
          currentCandidate: makeCandidate({ status: "in_qa" }),
        }),
      ),
    ).toBe(TASK_ACCEPTANCE_POLL_INTERVAL_MS);

    // Done task -> no polling
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          task: {
            ...makeAcceptanceResponse().task,
            status: "done",
            stage: "done",
          },
          currentCandidate: makeCandidate({ status: "accepted" }),
        }),
      ),
    ).toBe(false);

    // Archived task -> no polling
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          task: {
            ...makeAcceptanceResponse().task,
            status: "archived",
          },
          currentCandidate: makeCandidate({ status: "in_review" }),
        }),
      ),
    ).toBe(false);

    // Unbound task with no active wait -> no polling
    expect(
      shouldPollTaskAcceptance(
        makeAcceptanceResponse({
          binding: null,
          workflowState: {
            ...makeAcceptanceResponse().workflowState,
            waitingReason: null,
          },
          currentCandidate: null,
          candidates: [],
        }),
      ),
    ).toBe(false);

    function AcceptanceProbe() {
      const query = useGetTaskAcceptance("ws-1", "task-1");
      if (!query.data) return <div>loading</div>;
      return (
        <div data-testid="probe-rev">{query.data.task.statusRevision}</div>
      );
    }

    const queryClient = makeQueryClient(false);
    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        task: { ...makeAcceptanceResponse().task, statusRevision: 7 },
      }),
    );

    const first = render(
      <QueryClientProvider client={queryClient}>
        <AcceptanceProbe />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("probe-rev")).toHaveTextContent("7");
    first.unmount();

    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        task: { ...makeAcceptanceResponse().task, statusRevision: 9 },
      }),
    );
    await queryClient.invalidateQueries({
      queryKey: taskAcceptanceQueryKey("ws-1", "task-1"),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AcceptanceProbe />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(mocks.getTaskAcceptance).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("probe-rev")).toHaveTextContent("9");
    });
  });

  it("blocks unsafe non-http(s) PR URLs in the acceptance decision bar", async () => {
    const unsafeCand = makeCandidate({
      delivery: {
        ...makeCandidate().delivery!,
        prUrl: "javascript:alert(1)",
      },
    });
    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        currentCandidate: unsafeCand,
        candidates: [unsafeCand],
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTestId("acceptance-unsafe-pr-url-warning"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("acceptance-open-pr-button")).toBeNull();
  });

  it("[P0-1] locks candidate & statusRevision on open in Approve and Reject dialogs, warns on drift, disables submit, and NEVER submits Candidate B", async () => {
    const candidateA = makeCandidate({
      candidateId: "cand-a",
      headCommit: "aaaa111122223333444455556666777788889999",
    });
    const candidateB = makeCandidate({
      candidateId: "cand-b",
      headCommit: "bbbb999988887777666655554444333322221111",
    });

    // 1. ApproveAcceptanceDialog drift protection
    const approveClient = makeQueryClient();
    const approveView = render(
      <QueryClientProvider client={approveClient}>
        <ApproveAcceptanceDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          candidate={candidateA}
          candidateLabel="C1"
          statusRevision={7}
          isReloading={false}
          onReloadLatest={vi.fn()}
          onApproved={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const approveDialog = await screen.findByTestId(
      "approve-acceptance-dialog",
    );
    expect(
      within(approveDialog).getByTestId("approve-target-snapshot"),
    ).toHaveTextContent("aaaa1111");
    expect(
      within(approveDialog).getByTestId("approve-target-snapshot"),
    ).toHaveTextContent("rev #7");

    // Background refresh replaces Candidate A (rev 7) with Candidate B (rev 9) while open
    approveView.rerender(
      <QueryClientProvider client={approveClient}>
        <ApproveAcceptanceDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          candidate={candidateB}
          candidateLabel="C2"
          statusRevision={9}
          isReloading={false}
          onReloadLatest={vi.fn()}
          onApproved={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // Locked snapshot stays on Candidate A (rev 7), drift alert appears, submit is disabled
    expect(
      within(approveDialog).getByTestId("approve-target-snapshot"),
    ).toHaveTextContent("aaaa1111");
    expect(
      within(approveDialog).getByTestId("approve-target-snapshot"),
    ).not.toHaveTextContent("bbbb9999");
    expect(
      within(approveDialog).getByTestId("acceptance-target-drifted-alert"),
    ).toBeInTheDocument();
    expect(
      within(approveDialog).getByTestId("acceptance-close-review-latest"),
    ).toBeInTheDocument();

    const approveSubmit = within(approveDialog).getByTestId(
      "confirm-approve-acceptance-button",
    );
    expect(approveSubmit).toBeDisabled();
    fireEvent.submit(approveDialog.querySelector("form")!);
    expect(mocks.approveTaskAcceptance).not.toHaveBeenCalled();
    approveView.unmount();

    // 2. RejectAcceptanceDialog drift protection
    const rejectClient = makeQueryClient();
    const rejectView = render(
      <QueryClientProvider client={rejectClient}>
        <RejectAcceptanceDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          candidate={candidateA}
          candidateLabel="C1"
          statusRevision={7}
          isReloading={false}
          onReloadLatest={vi.fn()}
          onRejected={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const rejectDialog = await screen.findByTestId("reject-acceptance-dialog");
    fireEvent.change(within(rejectDialog).getByLabelText(/Rejection reason/i), {
      target: { value: "Candidate A missed error branch" },
    });

    rejectView.rerender(
      <QueryClientProvider client={rejectClient}>
        <RejectAcceptanceDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          candidate={candidateB}
          candidateLabel="C2"
          statusRevision={9}
          isReloading={false}
          onReloadLatest={vi.fn()}
          onRejected={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(
      within(rejectDialog).getByTestId("reject-target-snapshot"),
    ).toHaveTextContent("aaaa1111");
    expect(
      within(rejectDialog).getByTestId("reject-target-snapshot"),
    ).not.toHaveTextContent("bbbb9999");
    expect(
      within(rejectDialog).getByTestId("acceptance-target-drifted-alert"),
    ).toBeInTheDocument();

    const rejectSubmit = within(rejectDialog).getByTestId(
      "confirm-reject-acceptance-button",
    );
    expect(rejectSubmit).toBeDisabled();
    fireEvent.submit(rejectDialog.querySelector("form")!);
    expect(mocks.rejectTaskAcceptance).not.toHaveBeenCalled();
  });

  it("[P1-1] disables Submit on 409 STALE_STATUS_REVISION, keeps conflict + error when Reload Latest fails, and clears cleanly when reload succeeds", async () => {
    mocks.approveTaskAcceptance.mockRejectedValueOnce(
      new RuntimeApiError(409, "STALE_STATUS_REVISION", {
        code: "STALE_STATUS_REVISION",
      }),
    );

    const onReloadLatest = vi
      .fn()
      .mockResolvedValueOnce({
        isError: true,
        error: new RuntimeApiError(503, "Acceptance service unreachable"),
        data: makeAcceptanceResponse(),
      })
      .mockResolvedValueOnce({
        isError: false,
        data: makeAcceptanceResponse(),
      });

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ApproveAcceptanceDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          candidate={makeCandidate()}
          candidateLabel="C2"
          statusRevision={7}
          isReloading={false}
          onReloadLatest={onReloadLatest}
          onApproved={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("approve-acceptance-dialog");
    const submitBtn = within(dialog).getByTestId(
      "confirm-approve-acceptance-button",
    );
    fireEvent.click(submitBtn);

    const conflictAlert = await within(dialog).findByTestId(
      "acceptance-conflict-alert",
    );
    expect(submitBtn).toBeDisabled();

    // Typing in the note must NOT clear the 409 conflict or re-enable Submit
    fireEvent.change(within(dialog).getByLabelText(/Acceptance note/i), {
      target: { value: "editing note" },
    });
    expect(
      within(dialog).getByTestId("acceptance-conflict-alert"),
    ).toBeInTheDocument();
    expect(submitBtn).toBeDisabled();

    // First Reload Latest fails (isError: true) -> conflict stays, submit stays disabled, reload error shows
    fireEvent.click(
      within(conflictAlert).getByTestId("acceptance-reload-latest-button"),
    );
    expect(
      await within(dialog).findByTestId("acceptance-reload-error"),
    ).toHaveTextContent(/Acceptance service unreachable/i);
    expect(
      within(dialog).getByTestId("acceptance-conflict-alert"),
    ).toBeInTheDocument();
    expect(submitBtn).toBeDisabled();

    // Second Reload Latest succeeds -> conflict and reload error clear cleanly
    fireEvent.click(
      within(dialog).getByTestId("acceptance-reload-latest-button"),
    );
    await waitFor(() => {
      expect(
        within(dialog).queryByTestId("acceptance-conflict-alert"),
      ).toBeNull();
      expect(
        within(dialog).queryByTestId("acceptance-reload-error"),
      ).toBeNull();
    });
  });

  it("[P1-1] DispatchRunDialog handles 409 STALE_CANDIDATE by auto-refetching and offering Reload Latest Candidate recovery", async () => {
    mocks.getTaskWorkflowState.mockResolvedValue(
      makeWorkflowResponse({
        currentCandidate: {
          candidateId: "cand-stale-1",
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          sourceRunId: "run-dev-2",
          sourceFence: 4,
          sourceRole: "developer",
          sourceAgent: "codex",
          sourceSessionId: "dev-sess-2",
          repoId: "enoia-core",
          baseCommit: "1111111111111111111111111111111111111111",
          headCommit: "abcdef1234567890abcdef1234567890abcdef12",
          branchName: "enoia/orb-9-cand2",
          bundleSha256: null,
          bundleBytes: null,
          deliveryId: null,
          handoffSummary: null,
          diffSummary: null,
          testSummary: null,
          status: "pending_review",
          isCurrent: true,
          createdAt: "2026-12-07T11:00:00.000Z",
          updatedAt: "2026-12-07T11:00:00.000Z",
        },
        availableDispatchRoles: ["reviewer"],
        eligibleReviewNodes: [
          {
            nodeId: "node-a",
            agent: "claude-code",
            heterogeneous: true,
            heterogeneousFallback: false,
          },
        ],
      }),
    );
    mocks.dispatchTaskRun.mockRejectedValueOnce(
      new RuntimeApiError(409, "STALE_CANDIDATE", {
        code: "STALE_CANDIDATE",
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <DispatchRunDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          binding={BASE_BINDING}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: /Reviewer/i })).toBeChecked();
    });
    const callsBeforeSubmit = mocks.getTaskWorkflowState.mock.calls.length;
    const dispatchSubmit = screen.getByRole("button", {
      name: /Dispatch Run/i,
    });
    fireEvent.click(dispatchSubmit);

    const errAlert = await screen.findByTestId("dispatch-run-error");
    expect(errAlert).toHaveAttribute("data-error-code", "STALE_CANDIDATE");
    expect(dispatchSubmit).toBeDisabled();

    // Auto-refetched workflow state on 409 STALE_CANDIDATE
    await waitFor(() => {
      expect(mocks.getTaskWorkflowState.mock.calls.length).toBeGreaterThan(
        callsBeforeSubmit,
      );
    });

    // Clicking Reload Latest Candidate recovers cleanly
    const reloadBtn = within(errAlert).getByTestId(
      "dispatch-reload-candidate-button",
    );
    fireEvent.click(reloadBtn);
    await waitFor(() => {
      expect(screen.queryByTestId("dispatch-run-error")).toBeNull();
      expect(dispatchSubmit).toBeEnabled();
    });
  });

  it("[P1-2 & P1-3] refetches acceptance on tab switch and preserves inspecting a historical timeline Run beyond the first 25 runs", async () => {
    const recentRuns = Array.from({ length: 25 }, (_, index) =>
      makeSourceRun({
        runId: `run-recent-${index + 1}`,
        fence: 30 - index,
        resolvedAgent: `recent-agent-${index + 1}`,
        createdAt: `2026-12-07T12:${String(25 - index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const historicalRun30 = makeSourceRun({
      runId: "run-older-30",
      fence: 1,
      resolvedAgent: "anthropic-audit-agent",
      createdAt: "2026-12-01T08:00:00.000Z",
    });

    mocks.getTaskRuns.mockResolvedValue({
      runs: recentRuns,
      hasMore: true,
      nextCursor: "cursor-page-2",
    });
    mocks.getRunDetail.mockImplementation(
      async (_ws: string, runId: string): Promise<GetRunDetailResponse> => {
        if (runId === "run-older-30") {
          return {
            run: historicalRun30,
            delivery: null,
            events: [
              {
                runId: "run-older-30",
                seq: 1,
                fence: 1,
                kind: "log",
                data: {
                  eventType: "notice",
                  text: "Historical run #30 audit log",
                },
                payloadHash: "hash-30",
                createdAt: "2026-12-01T08:01:00.000Z",
              },
            ],
          };
        }
        const matched =
          recentRuns.find((item) => item.runId === runId) ?? recentRuns[0]!;
        return { run: matched, delivery: null, events: [] };
      },
    );
    mocks.getTaskAcceptance.mockResolvedValue(
      makeAcceptanceResponse({
        timeline: [
          {
            kind: "run",
            at: "2026-12-01T08:00:00.000Z",
            id: "run-older-30",
            run: {
              runId: "run-older-30",
              nodeId: "node-a",
              initiatedBy: "user-1",
              role: "developer",
              status: "succeeded",
              fence: 1,
              candidateId: "cand-1",
              resolvedAgent: "anthropic-audit-agent",
              acpSessionId: "sess-older-30",
              heterogeneousFallback: false,
              releaseReason: null,
              releasedAt: "2026-12-01T08:05:00.000Z",
              createdAt: "2026-12-01T08:00:00.000Z",
              updatedAt: "2026-12-01T08:05:00.000Z",
              rework: null,
            },
          },
        ],
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    // Click Inspect run on historical run-older-30 (NOT in recent 25 runs)
    const inspectOlderBtn = await screen.findByTestId(
      "timeline-inspect-run-run-older-30",
    );
    fireEvent.click(inspectOlderBtn);

    // Must keep run-older-30 selected & render its detail/logs without snapping back to run-recent-1
    await waitFor(() => {
      expect(screen.getByTestId("run-resolved-agent")).toHaveTextContent(
        "anthropic-audit-agent",
      );
      expect(
        screen.getByTestId("pinned-historical-run-badge"),
      ).toHaveTextContent(/Historical/i);
    });
    expect(
      await screen.findByText(/Historical run #30 audit log/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("run-resolved-agent")).not.toHaveTextContent(
      "recent-agent-1",
    );

    // Switching back to Delivery & Acceptance triggers an acceptance refetch
    const acceptanceCallsBeforeSwitch =
      mocks.getTaskAcceptance.mock.calls.length;
    fireEvent.click(screen.getByTestId("panel-mode-acceptance"));
    await waitFor(() => {
      expect(mocks.getTaskAcceptance.mock.calls.length).toBeGreaterThan(
        acceptanceCallsBeforeSwitch,
      );
    });
  });

  it("folds in Step 6 polish: expectedCandidateId on reviewer dispatch, repoMismatch alert, agentless node guard, P0 evidence, and human_rejection rework context", async () => {
    // 1. DispatchRunDialog sends expectedCandidateId on reviewer dispatch & shows repoMismatch warning
    mocks.dispatchTaskRun.mockResolvedValueOnce({
      run: makeSourceRun({ runId: "run-rev-manual", role: "reviewer" }),
      snapshot: makeSourceRun().snapshot,
    });
    mocks.getTaskWorkflowState.mockResolvedValueOnce(
      makeWorkflowResponse({
        currentCandidate: {
          candidateId: "cand-expected-99",
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          sourceRunId: "run-dev-2",
          sourceFence: 4,
          sourceRole: "developer",
          sourceAgent: "codex",
          sourceSessionId: "dev-sess-2",
          repoId: "legacy-repo",
          baseCommit: "1111111111111111111111111111111111111111",
          headCommit: "abcdef1234567890abcdef1234567890abcdef12",
          branchName: "enoia/orb-9-cand2",
          bundleSha256: null,
          bundleBytes: null,
          deliveryId: null,
          handoffSummary: null,
          diffSummary: null,
          testSummary: null,
          status: "pending_review",
          isCurrent: true,
          repoMismatch: true,
          createdAt: "2026-12-07T11:00:00.000Z",
          updatedAt: "2026-12-07T11:00:00.000Z",
        },
        availableDispatchRoles: ["reviewer", "qa"],
        eligibleReviewNodes: [
          {
            nodeId: "node-a",
            agent: "claude-code",
            heterogeneous: true,
            heterogeneousFallback: false,
          },
        ],
        repoMismatch: true,
      }),
    );

    const dialogView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <DispatchRunDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          binding={BASE_BINDING}
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTestId("dispatch-repo-mismatch-alert"),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: /Reviewer/i })).toBeChecked();
    });
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Run/i }));

    await waitFor(() => {
      expect(mocks.dispatchTaskRun).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          role: "reviewer",
          expectedCandidateId: "cand-expected-99",
        }),
      );
    });
    dialogView.unmount();

    // 2. Agentless online node must NOT trigger strict heterogeneous mode warning
    mocks.getRuntimes.mockResolvedValueOnce([{ ...NODE_A, agents: [] }]);
    mocks.getTaskWorkflowState.mockResolvedValueOnce(
      makeWorkflowResponse({
        currentCandidate: {
          candidateId: "cand-2",
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          sourceRunId: "run-dev-2",
          sourceFence: 4,
          sourceRole: "developer",
          sourceAgent: "codex",
          sourceSessionId: "dev-sess-2",
          repoId: "enoia-core",
          baseCommit: "1111111111111111111111111111111111111111",
          headCommit: "abcdef1234567890abcdef1234567890abcdef12",
          branchName: "enoia/orb-9-cand2",
          bundleSha256: null,
          bundleBytes: null,
          deliveryId: null,
          handoffSummary: null,
          diffSummary: null,
          testSummary: null,
          status: "pending_review",
          isCurrent: true,
          createdAt: "2026-12-07T11:00:00.000Z",
          updatedAt: "2026-12-07T11:00:00.000Z",
        },
        workflowState: {
          ...makeWorkflowResponse().workflowState,
          waitingReason: null,
        },
        availableDispatchRoles: ["reviewer"],
        eligibleReviewNodes: [],
      }),
    );

    const agentlessView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <DispatchRunDialog
          open={true}
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
          binding={BASE_BINDING}
        />
      </QueryClientProvider>,
    );
    const noEligibleAlert = await screen.findByTestId(
      "dispatch-no-eligible-review-nodes-alert",
    );
    expect(noEligibleAlert).toHaveTextContent(
      /No eligible review nodes available/i,
    );
    expect(noEligibleAlert).not.toHaveTextContent(
      /Heterogeneous review node required/i,
    );
    agentlessView.unmount();

    // 3. TaskExecutionPanel renders human_rejection rework context AND P0 evidence
    mocks.getTaskAcceptance.mockResolvedValueOnce(
      makeAcceptanceResponse({
        task: {
          id: "task-1",
          title: "Task 1",
          status: "ready",
          columnId: "col-ready",
          statusRevision: 8,
          stage: "ready",
        },
        currentCandidate: null,
        candidates: [],
        decisions: [],
        timeline: [],
      }),
    );
    mocks.getTaskWorkflowState.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflowState: {
          ...makeWorkflowResponse().workflowState,
          waitingReason: "HUMAN_REWORK_PENDING",
          pendingReworkContext: {
            source: "human_rejection",
            candidateId: "cand-2",
            summary: "Fix empty state contrast in dark mode",
            reason: "Fix empty state contrast in dark mode",
            decisionId: "dec-rej-2",
            rejectedBy: "user-leader",
            p0: [
              {
                location: "apps/web/src/console.tsx:88",
                scenario: "Dark mode empty card",
                impact: "Low text contrast",
                evidence: "Measured 2.1:1 ratio on muted/20",
              },
            ],
          },
        },
      }),
    );

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    const reworkCard = await screen.findByTestId(
      "workflow-pending-rework-card",
    );
    expect(reworkCard).toHaveAttribute("data-rework-source", "human_rejection");
    expect(
      within(reworkCard).getByTestId("pending-rework-source-badge"),
    ).toHaveTextContent(/Human rejection/i);
    expect(reworkCard).toHaveTextContent(
      "Fix empty state contrast in dark mode",
    );
    expect(
      within(reworkCard).getByTestId("pending-rework-p0-evidence"),
    ).toHaveTextContent("Measured 2.1:1 ratio on muted/20");
  });
});
