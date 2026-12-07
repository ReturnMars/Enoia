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
import { taskWorkflowStateQueryKey } from "@/hooks/queries/runtime/run-cache";
import { useGetTaskWorkflowState } from "@/hooks/queries/runtime/use-get-task-workflow-state";
import type {
  CandidateReview,
  ProjectOrbytBinding,
  RunStatePayload,
  RuntimeNodeSummary,
  TaskCandidate,
  TaskRun,
  TaskWorkflowStateResponse,
} from "@/types/runtime";
import { CandidateReviewsSection } from "./candidate-reviews-section";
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

const BASE_BINDING: ProjectOrbytBinding = {
  projectId: "proj-1",
  workspaceId: "ws-1",
  repoId: "orbyt-core",
  repoUrl: "https://github.com/acme/orbyt",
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

const NODE_HETEROGENEOUS: RuntimeNodeSummary = {
  nodeId: "node-het",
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
  repoIds: ["orbyt-core"],
  maxConcurrency: 2,
  activeRunCount: 0,
  sessionEpoch: 2,
  lastSeenAt: "2026-12-07T10:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

const NODE_SAME_AGENT: RuntimeNodeSummary = {
  ...NODE_HETEROGENEOUS,
  nodeId: "node-same",
  name: "Mac Author Box",
  platformOs: "darwin",
  platformArch: "arm64",
  agents: ["codex"],
};

function makeCandidate(overrides: Partial<TaskCandidate> = {}): TaskCandidate {
  return {
    candidateId: "cand-2",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    sourceRunId: "run-dev-2",
    sourceFence: 2,
    sourceRole: "developer",
    sourceAgent: "codex",
    sourceSessionId: "dev-session-alpha-9999",
    repoId: "orbyt-core",
    baseCommit: "1111111111111111111111111111111111111111",
    headCommit: "abcdef1234567890abcdef1234567890abcdef12",
    branchName: "orbyt/orb-10-cand2",
    bundleSha256: "f".repeat(64),
    bundleBytes: 4096,
    deliveryId: "del-2",
    handoffSummary: "Implemented candidate 2",
    diffSummary: null,
    testSummary: null,
    status: "pending_review",
    isCurrent: true,
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

function makeWorkflowResponse(
  overrides: Partial<TaskWorkflowStateResponse> = {},
): TaskWorkflowStateResponse {
  const currentCandidate =
    overrides.currentCandidate !== undefined
      ? overrides.currentCandidate
      : makeCandidate();
  return {
    workflowState: {
      workspaceId: "ws-1",
      projectId: "proj-1",
      taskId: "task-1",
      currentCandidateId: currentCandidate?.candidateId ?? null,
      autoReviewRejectCount: 0,
      humanRejectCount: 0,
      circuitBreakerTripped: false,
      circuitBreakerReason: null,
      pendingReworkContext: null,
      lastAutoDispatchKey: null,
      waitingReason: null,
      updatedAt: "2026-12-07T10:00:00.000Z",
      ...overrides.workflowState,
    },
    currentCandidate,
    candidates:
      overrides.candidates ?? (currentCandidate ? [currentCandidate] : []),
    reviews: overrides.reviews ?? [],
    availableDispatchRoles: overrides.availableDispatchRoles ?? [
      "reviewer",
      "qa",
    ],
    eligibleReviewNodes: overrides.eligibleReviewNodes ?? [
      {
        nodeId: "node-het",
        agent: "claude-code",
        heterogeneous: true,
        heterogeneousFallback: false,
      },
      {
        nodeId: "node-same",
        agent: "codex",
        heterogeneous: false,
        heterogeneousFallback: true,
      },
    ],
  };
}

function makeReview(overrides: Partial<CandidateReview> = {}): CandidateReview {
  return {
    reviewId: "rev-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    candidateId: "cand-2",
    runId: "run-rev-1",
    role: "reviewer",
    reviewRound: 1,
    developerSessionId: "dev-session-alpha-9999",
    reviewerSessionId: "rev-session-beta-8888",
    sessionIsolated: true,
    sourceAgent: "codex",
    reviewerAgent: "claude-code",
    heterogeneous: true,
    heterogeneousFallback: false,
    verdict: "request_changes",
    p0Count: 1,
    p1Count: 1,
    p2Count: 1,
    findings: {
      verdict: "request_changes",
      summary: "Found a critical race condition in lock release.",
      p0: [
        {
          location: "apps/api/src/orbyt/workflow-router.ts:188",
          scenario:
            "Concurrent terminal frame replay <img src=x onerror=alert(1)>",
          impact: "Duplicate review row increments rejection counter twice",
          evidence: "Missing unique conflict check on (runId)",
        },
      ],
      p1: [
        {
          location:
            "apps/web/src/components/runtime/execution/task-execution-panel.tsx:120",
          impact: "Consider memoizing review filter derivation",
          evidence: "Recomputes on unrelated state updates",
        },
      ],
      p2: [
        {
          location: "apps/web/src/types/runtime/workflow-state.ts:12",
          note: "Optional doc comment for status transitions",
        },
      ],
    },
    createdAt: "2026-12-07T10:05:00.000Z",
    ...overrides,
  };
}

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    runId: "run-rev-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    nodeId: "node-same",
    initiatedBy: "user-1",
    role: "reviewer",
    status: "succeeded",
    fence: 3,
    localExecId: "exec-3",
    acpSessionId: "acp-session-reviewer-987654321",
    resolvedAgent: "codex",
    candidateId: "cand-2",
    heterogeneousFallback: true,
    leaseExpiresAt: null,
    releasedAt: "2026-12-07T10:06:00.000Z",
    releaseReason: null,
    releaseEvidence: {
      source: "daemon_event",
      processTreeExitedAt: "2026-12-07T10:05:55.000Z",
    },
    lastAckedSeq: 2,
    createdAt: "2026-12-07T10:01:00.000Z",
    updatedAt: "2026-12-07T10:06:00.000Z",
    snapshot: {
      runId: "run-rev-1",
      taskId: "task-1",
      projectId: "proj-1",
      role: "reviewer",
      repoId: "orbyt-core",
      baseCommit: "1111111111111111111111111111111111111111",
      candidateId: "cand-2",
      candidateCommit: "abcdef1234567890abcdef1234567890abcdef12",
      sourceRunId: "run-dev-2",
      heterogeneousFallback: true,
      timeoutSec: 1200,
      allowedPathsHint: [],
      agent: "codex",
      permissionMode: "reads",
      deliveryEnabled: false,
    },
    resultSummary: {
      outcome: "succeeded",
      acpSessionId: "acp-session-reviewer-987654321",
      delivery: null,
    },
    delivery: null,
    ...overrides,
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
  mocks.getTaskRuns.mockResolvedValue({
    runs: [],
    hasMore: false,
    nextCursor: null,
  });
  mocks.getTaskWorkflowState.mockResolvedValue(makeWorkflowResponse());
  mocks.getTaskAcceptance.mockResolvedValue({
    task: {
      id: "task-1",
      title: "Task 1",
      status: "blocked",
      columnId: "col-blocked",
      statusRevision: 2,
      stage: "blocked",
    },
    binding: null,
    workflow: null,
    workflowState: {
      workspaceId: "ws-1",
      projectId: "proj-1",
      taskId: "task-1",
      currentCandidateId: null,
      autoReviewRejectCount: 0,
      humanRejectCount: 0,
      circuitBreakerTripped: false,
      circuitBreakerReason: null,
      pendingReworkContext: null,
      lastAutoDispatchKey: null,
      waitingReason: null,
      updatedAt: null,
    },
    permissions: {
      canApprove: false,
      canReject: false,
      requiredApproverRoles: ["owner", "admin"],
      blockedReason: "STALE_CANDIDATE",
    },
    currentCandidate: null,
    candidates: [],
    decisions: [],
    timeline: [],
    availableDispatchRoles: [],
    eligibleReviewNodes: [],
    repoMismatch: false,
  });
  mocks.getRunDetail.mockResolvedValue(null);
  mocks.getRuntimes.mockResolvedValue([NODE_SAME_AGENT, NODE_HETEROGENEOUS]);
  mocks.streamRunEvents.mockImplementation(
    (
      _ws: string,
      _runId: string,
      opts?: { onStatusChange?: (s: string) => void },
    ) => {
      opts?.onStatusChange?.("live");
      return new Promise(() => {});
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Step 6 DispatchRunDialog multi-stage routing", () => {
  it("In Review enables reviewer/qa, disables developer/architect, defaults to reviewer, shows candidate commit, and prioritizes heterogeneous over fallback nodes", async () => {
    const queryClient = makeQueryClient();
    mocks.dispatchTaskRun.mockResolvedValue({
      run: makeRun({ runId: "run-dispatched-rev" }),
      snapshot: makeRun().snapshot,
    });

    render(
      <QueryClientProvider client={queryClient}>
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

    // Role defaults to reviewer in In Review; developer & architect are disabled
    const reviewerRadio = await screen.findByRole("radio", {
      name: /Reviewer/i,
    });
    const qaRadio = screen.getByRole("radio", { name: /^QA/i });
    const developerRadio = screen.getByRole("radio", { name: /Developer/i });
    const architectRadio = screen.getByRole("radio", { name: /Architect/i });

    await waitFor(() => {
      expect(reviewerRadio).toBeChecked();
      expect(reviewerRadio).toBeEnabled();
      expect(qaRadio).toBeEnabled();
      expect(developerRadio).toBeDisabled();
      expect(architectRadio).toBeDisabled();
    });

    // Disabled role displays stage helper reason
    expect(
      screen.getByTestId("dispatch-role-option-developer"),
    ).toHaveTextContent(/Requires Ready stage/i);

    // Target candidate commit, base commit, and branch are displayed
    const candidateBox = await screen.findByTestId("dispatch-target-candidate");
    expect(
      within(candidateBox).getByTestId("dispatch-candidate-head-commit"),
    ).toHaveTextContent("abcdef12");
    expect(
      within(candidateBox).getByTestId("dispatch-candidate-base-commit"),
    ).toHaveTextContent("11111111");
    expect(
      within(candidateBox).getByTestId("dispatch-candidate-branch"),
    ).toHaveTextContent("orbyt/orb-10-cand2");

    // Heterogeneous node/agent is prioritized first even though NODE_SAME_AGENT was first in getRuntimes()
    await waitFor(() => {
      expect(
        screen.getByTestId("dispatch-selected-node-heterogeneous-badge"),
      ).toHaveTextContent(/Heterogeneous/i);
      expect(
        screen.getByTestId("dispatch-agent-heterogeneous-badge"),
      ).toHaveTextContent(/Heterogeneous/i);
    });

    // Open node dropdown to confirm both Heterogeneous and Same-Agent Fallback badges appear
    const nodeTrigger = screen.getByRole("combobox", {
      name: /Runtime node/i,
    });
    fireEvent.click(nodeTrigger, { detail: 1 });
    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveTextContent(/Linux Reviewer Box/i);
    expect(options[0]).toHaveTextContent(/Heterogeneous/i);
    expect(options[1]).toHaveTextContent(/Mac Author Box/i);
    expect(options[1]).toHaveTextContent(/Same-Agent Fallback/i);

    // Selecting same-agent fallback node shows fallback badge and hint
    fireEvent.pointerDown(options[1]!);
    fireEvent.click(options[1]!);
    await waitFor(() => {
      expect(
        screen.getByTestId("dispatch-selected-node-fallback-badge"),
      ).toHaveTextContent(/Same-Agent Fallback/i);
      expect(
        screen.getByTestId("dispatch-fallback-agent-hint"),
      ).toBeInTheDocument();
    });

    // Switching to QA keeps testCommand disabled
    fireEvent.click(qaRadio);
    expect(screen.getByLabelText(/Self-test command/i)).toBeDisabled();

    // Submit dispatches with frozen scope and selected fallback node/agent
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Run/i }));
    await waitFor(() => {
      expect(mocks.dispatchTaskRun).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          taskId: "task-1",
          nodeId: "node-same",
          role: "qa",
          agent: "codex",
        }),
      );
    });
  });

  it("Ready stage enables developer/architect, defaults to developer, and disables reviewer/qa with clear helper reasons", async () => {
    mocks.getTaskWorkflowState.mockResolvedValue(
      makeWorkflowResponse({
        currentCandidate: null,
        candidates: [],
        availableDispatchRoles: ["architect", "developer"],
        eligibleReviewNodes: [],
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

    const developerRadio = await screen.findByRole("radio", {
      name: /Developer/i,
    });
    const architectRadio = screen.getByRole("radio", { name: /Architect/i });
    const reviewerRadio = screen.getByRole("radio", { name: /Reviewer/i });
    const qaRadio = screen.getByRole("radio", { name: /^QA/i });

    await waitFor(() => {
      expect(developerRadio).toBeChecked();
      expect(developerRadio).toBeEnabled();
      expect(architectRadio).toBeEnabled();
      expect(reviewerRadio).toBeDisabled();
      expect(qaRadio).toBeDisabled();
    });

    expect(
      screen.getByTestId("dispatch-role-option-reviewer"),
    ).toHaveTextContent(/Requires In Review with a reviewable candidate/i);
    expect(screen.getByTestId("dispatch-role-option-qa")).toHaveTextContent(
      /Requires In Review with a reviewable candidate/i,
    );
  });

  it("shows strict heterogeneous blocking alert and disables submit when strict mode leaves no eligible review nodes", async () => {
    mocks.getTaskWorkflowState.mockResolvedValue(
      makeWorkflowResponse({
        workflowState: {
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          currentCandidateId: "cand-2",
          autoReviewRejectCount: 0,
          humanRejectCount: 0,
          circuitBreakerTripped: false,
          circuitBreakerReason: null,
          pendingReworkContext: null,
          lastAutoDispatchKey: null,
          waitingReason: "HETEROGENEOUS_NODE_REQUIRED",
          updatedAt: "2026-12-07T10:00:00.000Z",
        },
        availableDispatchRoles: ["reviewer", "qa"],
        eligibleReviewNodes: [],
      }),
    );

    const queryClient = makeQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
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

    const alert = await screen.findByTestId(
      "dispatch-no-eligible-review-nodes-alert",
    );
    expect(alert).toHaveTextContent(/Heterogeneous review node required/i);
    expect(alert).toHaveTextContent(/codex/i);

    const submitBtn = screen.getByRole("button", { name: /Dispatch Run/i });
    expect(submitBtn).toBeDisabled();
  });

  it("maps Step 6 error codes cleanly in resolveRunExecutionErrorMessage", () => {
    expect(
      resolveRunExecutionErrorMessage(
        new RuntimeApiError(409, "Heterogeneous required", {
          code: "HETEROGENEOUS_NODE_REQUIRED",
        }),
        "tasks:execution.toasts.dispatchFailed",
        "fallback",
        resolveTranslation,
      ),
    ).toMatch(/Strict heterogeneous review/i);

    expect(
      resolveRunExecutionErrorMessage(
        new RuntimeApiError(409, "Missing commit", {
          code: "COMMIT_NOT_AVAILABLE",
        }),
        "tasks:execution.toasts.dispatchFailed",
        "fallback",
        resolveTranslation,
      ),
    ).toMatch(/candidate commit or bundle is not available/i);

    expect(
      resolveRunExecutionErrorMessage(
        new RuntimeApiError(409, "Circuit tripped", {
          code: "AUTO_REVIEW_P0_LIMIT_EXCEEDED",
        }),
        "tasks:execution.toasts.dispatchFailed",
        "fallback",
        resolveTranslation,
      ),
    ).toMatch(/circuit breaker/i);

    expect(
      resolveRunExecutionErrorMessage(
        new RuntimeApiError(409, "INVALID_STATE", {
          code: "INVALID_STATE",
        }),
        "tasks:execution.toasts.dispatchFailed",
        "fallback",
        resolveTranslation,
      ),
    ).toMatch(/not in a valid state/i);
  });
});

describe("Step 6 TaskExecutionPanel & CandidateReviewsSection", () => {
  it("displays run provenance, independent reject counters, circuit breaker alert, pending rework context, and structured Reviewer + QA findings safely", async () => {
    const olderCandidate = makeCandidate({
      candidateId: "cand-1",
      headCommit: "0000aaaa1111bbbb2222cccc3333dddd4444eeee",
      status: "superseded",
      isCurrent: false,
      createdAt: "2026-12-07T09:00:00.000Z",
    });
    const currentCandidate = makeCandidate({
      candidateId: "cand-2",
      status: "blocked",
      isCurrent: true,
    });

    const reviewerFinding = makeReview({
      reviewId: "rev-current-1",
      candidateId: "cand-2",
      role: "reviewer",
      reviewRound: 2,
      sessionIsolated: true,
      heterogeneous: true,
      heterogeneousFallback: false,
    });

    const qaFinding = makeReview({
      reviewId: "rev-current-qa",
      candidateId: "cand-2",
      runId: "run-qa-1",
      role: "qa",
      reviewRound: 1,
      developerSessionId: "dev-session-alpha-9999",
      reviewerSessionId: "qa-session-gamma-7777",
      sessionIsolated: true,
      sourceAgent: "codex",
      reviewerAgent: "codex",
      heterogeneous: false,
      heterogeneousFallback: true,
      verdict: "fail",
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      findings: {
        verdict: "fail",
        summary: "Negative boundary test failed on empty payload.",
        positiveChecks: [
          {
            name: "Happy path dispatch",
            passed: true,
            detail: "201 Created returned with fence 1",
          },
        ],
        negativeChecks: [
          {
            name: "Reject empty payload",
            passed: false,
            detail: "Returned 500 instead of 400",
          },
          {
            name: "Block cross-workspace access",
            passed: true,
            detail: "Returned 404 NOT_FOUND",
          },
        ],
        evidence: [
          "pnpm run verify:step6-review-routing -> exit 1",
          '<script>alert("xss")</script>',
        ],
      },
      createdAt: "2026-12-07T10:07:00.000Z",
    });

    const historicalParseFailed = makeReview({
      reviewId: "rev-hist-parse-failed",
      candidateId: "cand-1",
      runId: "run-rev-old",
      role: "reviewer",
      reviewRound: 1,
      sessionIsolated: true,
      verdict: "parse_failed",
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      findings: {
        verdict: "parse_failed",
        parseError: "Missing orbyt-review-json fenced block",
      },
      createdAt: "2026-12-07T09:10:00.000Z",
    });

    const run = makeRun();
    mocks.getTaskRuns.mockResolvedValue({
      runs: [run],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run,
      delivery: null,
      events: [],
    });
    mocks.getTaskWorkflowState.mockResolvedValue(
      makeWorkflowResponse({
        workflowState: {
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          currentCandidateId: "cand-2",
          autoReviewRejectCount: 3,
          humanRejectCount: 1,
          circuitBreakerTripped: true,
          circuitBreakerReason: "AUTO_REVIEW_P0_LIMIT_EXCEEDED",
          pendingReworkContext: {
            candidateId: "cand-2",
            summary: "Fix idempotent review upsert before re-submitting.",
            p0: [
              {
                location: "apps/api/src/orbyt/workflow-router.ts:188",
                scenario: "Concurrent replay",
                impact: "Double P0 count",
                evidence: "Test trace #42",
              },
            ],
          },
          lastAutoDispatchKey: "cand-2:reviewer",
          waitingReason: "AUTO_REVIEW_P0_LIMIT_EXCEEDED",
          updatedAt: "2026-12-07T10:08:00.000Z",
        },
        currentCandidate,
        candidates: [currentCandidate, olderCandidate],
        reviews: [qaFinding, reviewerFinding, historicalParseFailed],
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

    // 1. Independent auto-review P0 vs human rejection counters
    expect(
      await screen.findByTestId("workflow-auto-reject-count"),
    ).toHaveTextContent("Auto-review P0 rejections: 3");
    expect(screen.getByTestId("workflow-human-reject-count")).toHaveTextContent(
      "Human rejections: 1",
    );

    // 2. Prominent destructive circuit breaker alert distinguishing from reconcile_required lock
    const cbAlert = screen.getByTestId("workflow-circuit-breaker-alert");
    expect(cbAlert).toHaveTextContent(/circuit breaker tripped/i);
    expect(cbAlert).toHaveTextContent("AUTO_REVIEW_P0_LIMIT_EXCEEDED");
    expect(cbAlert).toHaveTextContent(
      /separate from crash\/disconnection reconcile locks/i,
    );

    // 3. Pending rework context card
    const reworkCard = screen.getByTestId("workflow-pending-rework-card");
    expect(reworkCard).toHaveTextContent(
      /Fix idempotent review upsert before re-submitting/i,
    );
    expect(reworkCard).toHaveTextContent(
      "apps/api/src/orbyt/workflow-router.ts:188",
    );

    // 4. Run provenance badges (resolvedAgent, acpSessionId with tooltip, candidateCommit, Same-Agent Fallback)
    expect(screen.getByTestId("run-resolved-agent")).toHaveTextContent("codex");
    const sessionEl = screen.getByTestId("run-acp-session-id");
    expect(sessionEl).toHaveAttribute(
      "title",
      "acp-session-reviewer-987654321",
    );
    expect(sessionEl.textContent).toContain("acp-session-");
    const candCommitEl = screen.getByTestId("run-candidate-commit");
    expect(candCommitEl).toHaveTextContent("abcdef12");
    expect(candCommitEl).toHaveAttribute(
      "title",
      "abcdef1234567890abcdef1234567890abcdef12",
    );
    expect(
      screen.getByTestId("run-heterogeneous-fallback-badge"),
    ).toHaveTextContent(/Same-Agent Fallback/i);

    // 5. Structured Reviews default to Current Candidate (2 cards: QA + Reviewer), toggle to All History reveals parse_failed card
    const reviewSection = screen.getByTestId("candidate-reviews-section");
    expect(
      within(reviewSection).getAllByTestId("candidate-review-card"),
    ).toHaveLength(2);

    const reviewerCard = reviewSection.querySelector(
      '[data-review-id="rev-current-1"]',
    ) as HTMLElement;
    expect(reviewerCard).not.toBeNull();
    expect(
      within(reviewerCard).getByTestId("review-session-isolation-badge"),
    ).toHaveTextContent(/Isolated Session/i);
    expect(
      within(reviewerCard).getByTestId("review-session-isolation-badge"),
    ).toHaveAttribute(
      "title",
      "rev-session-beta-8888 !== dev-session-alpha-9999",
    );
    expect(
      within(reviewerCard).getByTestId("review-heterogeneity-badge"),
    ).toHaveTextContent(/Heterogeneous/i);

    // Reviewer P0/P1/P2 findings rendered safely as plain text (no <img> injected)
    const p0Section = within(reviewerCard).getByTestId("review-p0-section");
    expect(p0Section.querySelector("img")).toBeNull();
    expect(p0Section.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(
      within(reviewerCard).getByTestId("review-p1-section"),
    ).toHaveTextContent(/Consider memoizing/i);
    expect(
      within(reviewerCard).getByTestId("review-p2-section"),
    ).toHaveTextContent(/Optional doc comment/i);

    // QA positive checks, negative checks, evidence, and Same-Agent Fallback badge
    const qaCard = reviewSection.querySelector(
      '[data-review-id="rev-current-qa"]',
    ) as HTMLElement;
    expect(qaCard).not.toBeNull();
    expect(
      within(qaCard).getByTestId("review-heterogeneity-badge"),
    ).toHaveTextContent(/Same-Agent Fallback/i);
    expect(within(qaCard).getByTestId("qa-positive-checks")).toHaveTextContent(
      /Happy path dispatch/i,
    );
    expect(within(qaCard).getByTestId("qa-negative-checks")).toHaveTextContent(
      /Reject empty payload/i,
    );
    const qaEvidence = within(qaCard).getByTestId("qa-evidence-list");
    expect(qaEvidence.querySelector("script")).toBeNull();
    expect(qaEvidence.textContent).toContain('<script>alert("xss")</script>');

    // Toggle to All History reveals historical fail-closed parse_failed card with parseError detail
    fireEvent.click(screen.getByTestId("reviews-filter-all"));
    expect(
      within(reviewSection).getAllByTestId("candidate-review-card"),
    ).toHaveLength(3);
    const parseFailedAlert = within(reviewSection).getByTestId(
      "review-parse-failed-alert",
    );
    expect(parseFailedAlert).toHaveTextContent(/halted instead of advancing/i);
    expect(
      within(parseFailedAlert).getByTestId("review-parse-error-detail"),
    ).toHaveTextContent("Missing orbyt-review-json fenced block");
  });

  it("renders informative waiting status banner for workflow waitingReason when circuit breaker is not tripped", async () => {
    mocks.getTaskWorkflowState.mockResolvedValue(
      makeWorkflowResponse({
        workflowState: {
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          currentCandidateId: "cand-2",
          autoReviewRejectCount: 1,
          humanRejectCount: 0,
          circuitBreakerTripped: false,
          circuitBreakerReason: null,
          pendingReworkContext: null,
          lastAutoDispatchKey: null,
          waitingReason: "NO_ELIGIBLE_REVIEWER_NODE",
          updatedAt: "2026-12-07T10:08:00.000Z",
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

    const waitingBanner = await screen.findByTestId("workflow-waiting-banner");
    expect(waitingBanner).toHaveAttribute(
      "data-waiting-reason",
      "NO_ELIGIBLE_REVIEWER_NODE",
    );
    expect(waitingBanner).toHaveTextContent(
      /Waiting for an online Runtime node/i,
    );
    expect(screen.queryByTestId("workflow-circuit-breaker-alert")).toBeNull();
  });

  it("renders destructive Session Not Isolated warning when sessionIsolated is false", () => {
    const nonIsolatedReview = makeReview({
      reviewId: "rev-unisolated",
      sessionIsolated: false,
      developerSessionId: "same-sess-1",
      reviewerSessionId: "same-sess-1",
      verdict: "failed",
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      findings: { verdict: "failed" },
    });

    render(
      <CandidateReviewsSection
        reviews={[nonIsolatedReview]}
        candidates={[makeCandidate()]}
        currentCandidate={makeCandidate()}
      />,
    );

    const badge = screen.getByTestId("review-session-isolation-badge");
    expect(badge).toHaveAttribute("data-session-isolated", "false");
    expect(badge).toHaveTextContent(/Session Not Isolated/i);
    expect(
      screen.getByTestId("review-session-not-isolated-alert"),
    ).toHaveTextContent(/write\/review separation/i);
  });

  it("invalidates taskWorkflowStateQueryKey when SSE run_state transitions to terminal", async () => {
    let emitState: ((state: RunStatePayload) => void) | undefined;
    mocks.streamRunEvents.mockImplementation(
      (
        _ws: string,
        _runId: string,
        opts?: {
          onStatusChange?: (s: string) => void;
          onState?: (state: RunStatePayload) => void;
        },
      ) => {
        emitState = opts?.onState;
        opts?.onStatusChange?.("live");
        return new Promise(() => {});
      },
    );

    const runningRun = makeRun({
      status: "running",
      releasedAt: null,
      resultSummary: null,
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [runningRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: runningRun,
      delivery: null,
      events: [],
    });

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TaskExecutionPanel
          workspaceId="ws-1"
          projectId="proj-1"
          taskId="task-1"
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mocks.streamRunEvents).toHaveBeenCalledTimes(1));
    const initialCalls = mocks.getTaskWorkflowState.mock.calls.length;

    emitState?.({
      run: {
        ...runningRun,
        status: "succeeded",
        releasedAt: "2026-12-07T10:12:00.000Z",
      },
      delivery: null,
    });

    await waitFor(() => {
      expect(mocks.getTaskWorkflowState.mock.calls.length).toBeGreaterThan(
        initialCalls,
      );
    });
  });

  it("useGetTaskWorkflowState sets refetchOnMount: true so invalidated cache refetches on remount despite global refetchOnMount: false", async () => {
    function WorkflowProbe() {
      const query = useGetTaskWorkflowState("ws-1", "task-1");
      if (!query.data) return <div>loading</div>;
      return (
        <div data-testid="probe-reject-count">
          {query.data.workflowState.autoReviewRejectCount}
        </div>
      );
    }

    const queryClient = makeQueryClient(false);

    mocks.getTaskWorkflowState.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflowState: {
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          currentCandidateId: "cand-2",
          autoReviewRejectCount: 1,
          humanRejectCount: 0,
          circuitBreakerTripped: false,
          circuitBreakerReason: null,
          pendingReworkContext: null,
          lastAutoDispatchKey: null,
          waitingReason: null,
          updatedAt: "2026-12-07T10:00:00.000Z",
        },
      }),
    );

    const first = render(
      <QueryClientProvider client={queryClient}>
        <WorkflowProbe />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("probe-reject-count")).toHaveTextContent(
      "1",
    );
    expect(mocks.getTaskWorkflowState).toHaveBeenCalledTimes(1);
    first.unmount();

    mocks.getTaskWorkflowState.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflowState: {
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          currentCandidateId: "cand-2",
          autoReviewRejectCount: 2,
          humanRejectCount: 0,
          circuitBreakerTripped: false,
          circuitBreakerReason: null,
          pendingReworkContext: null,
          lastAutoDispatchKey: null,
          waitingReason: null,
          updatedAt: "2026-12-07T10:15:00.000Z",
        },
      }),
    );

    await queryClient.invalidateQueries({
      queryKey: taskWorkflowStateQueryKey("ws-1", "task-1"),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <WorkflowProbe />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(mocks.getTaskWorkflowState).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByTestId("probe-reject-count")).toHaveTextContent(
      "2",
    );
  });
});
