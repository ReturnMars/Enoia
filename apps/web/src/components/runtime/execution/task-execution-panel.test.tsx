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
import {
  mergeRunDetailResponse,
  mergeTaskRunsInfiniteData,
  runDetailQueryKey,
  shouldStreamRun,
} from "@/hooks/queries/runtime/run-cache";
import type {
  GetRunDetailResponse,
  ProjectOrbytBinding,
  RunDelivery,
  RunStatePayload,
  RuntimeNodeSummary,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";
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
  readyColumnId: "col-ready",
  inProgressColumnId: "col-progress",
  inReviewColumnId: "col-review",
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

const ONLINE_NODE: RuntimeNodeSummary = {
  nodeId: "node-online",
  workspaceId: "ws-1",
  ownerUserId: "user-1",
  ownerName: "Alice",
  name: "Mac Studio Runner",
  visibility: "team",
  deploymentKind: "local",
  status: "online",
  platformOs: "darwin",
  platformArch: "arm64",
  agents: ["claude-code", "codex"],
  repoIds: ["orbyt-core"],
  maxConcurrency: 2,
  activeRunCount: 0,
  sessionEpoch: 3,
  lastSeenAt: "2026-12-06T12:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

const DRAINING_NODE: RuntimeNodeSummary = {
  ...ONLINE_NODE,
  nodeId: "node-draining",
  name: "Draining Node",
  status: "draining",
};

function makeDelivery(overrides: Partial<RunDelivery> = {}): RunDelivery {
  return {
    deliveryId: "del-1",
    runId: "run-1",
    fence: 1,
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    provider: "github",
    repoOwner: "acme",
    repoName: "orbyt",
    baseBranch: "main",
    headBranch: "orbyt/orb-1-abcd1234-1",
    baseCommit: "a".repeat(40),
    headCommit: "b".repeat(40),
    status: "pr_created",
    pushedAt: "2026-12-06T12:05:00.000Z",
    prNumber: 42,
    prUrl: "https://github.com/acme/orbyt/pull/42",
    externalLinkId: "link-1",
    errorCode: null,
    errorMessage: null,
    createdAt: "2026-12-06T12:04:00.000Z",
    updatedAt: "2026-12-06T12:05:30.000Z",
    ...overrides,
  };
}

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  const delivery = overrides.delivery ?? null;
  return {
    runId: "run-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    nodeId: "node-online",
    initiatedBy: "user-1",
    role: "developer",
    status: "succeeded",
    fence: 1,
    localExecId: "exec-1",
    leaseExpiresAt: null,
    releasedAt: "2026-12-06T12:06:00.000Z",
    releaseReason: "completed",
    releaseEvidence: {
      source: "daemon_event",
      processTreeExitedAt: "2026-12-06T12:05:50.000Z",
    },
    lastAckedSeq: 3,
    createdAt: "2026-12-06T12:00:00.000Z",
    updatedAt: "2026-12-06T12:06:00.000Z",
    snapshot: {
      runId: "run-1",
      taskId: "task-1",
      projectId: "proj-1",
      role: "developer",
      repoId: "orbyt-core",
      baseCommit: "a".repeat(40),
      timeoutSec: 1200,
      allowedPathsHint: [],
      agent: "claude-code",
    },
    resultSummary: {
      outcome: "succeeded",
      branchName: "orbyt/orb-1-abcd1234-1",
      headCommit: "b".repeat(40),
      hasCommits: true,
      diffSummary: {
        baseCommit: "a".repeat(40),
        headCommit: "b".repeat(40),
        branchName: "orbyt/orb-1-abcd1234-1",
        files: [
          {
            path: "apps/web/src/app.tsx",
            status: "M",
            additions: 12,
            deletions: 3,
          },
          {
            path: "apps/web/src/new-file.ts",
            status: "A",
            additions: 20,
            deletions: 0,
          },
        ],
        totalFiles: 2,
        totalAdditions: 32,
        totalDeletions: 3,
        patchSummary:
          'diff --git a/apps/web/src/app.tsx b/apps/web/src/app.tsx\n@@ -1,2 +1,3 @@\n+<img src=x onerror="alert(1)">\n-old line',
        filesTruncated: true,
        patchTruncated: true,
      },
      testSummary: {
        command: "pnpm run test:ts",
        exitCode: 0,
        passed: true,
        durationMs: 2450,
        outputSummary: "All 42 tests passed",
        outputTruncated: true,
      },
      usage: {
        available: false,
        reason: "runtime_core_unreported",
      },
      delivery,
    },
    delivery,
    ...overrides,
  };
}

function renderPanel(providedQueryClient?: QueryClient) {
  const queryClient =
    providedQueryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskExecutionPanel
        workspaceId="ws-1"
        projectId="proj-1"
        taskId="task-1"
      />
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

beforeEach(() => {
  mocks.canUpdateTasks = true;
  mocks.getProjectBinding.mockResolvedValue({ binding: BASE_BINDING });
  mocks.getTaskRuns.mockResolvedValue({
    runs: [],
    hasMore: false,
    nextCursor: null,
  });
  mocks.getTaskWorkflowState.mockResolvedValue({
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
    currentCandidate: null,
    candidates: [],
    reviews: [],
    availableDispatchRoles: ["architect", "developer"],
    eligibleReviewNodes: [],
  });
  mocks.getTaskAcceptance.mockResolvedValue({
    task: {
      id: "task-1",
      title: "Task 1",
      status: "ready",
      columnId: "col-ready",
      statusRevision: 1,
      stage: "ready",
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
    availableDispatchRoles: ["architect", "developer"],
    eligibleReviewNodes: [],
    repoMismatch: false,
  });
  mocks.getRunDetail.mockResolvedValue(null);
  mocks.getRuntimes.mockResolvedValue([ONLINE_NODE, DRAINING_NODE]);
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

describe("TaskExecutionPanel", () => {
  it("shows setup onboarding banner linking to project runtime settings when unbound", async () => {
    mocks.getProjectBinding.mockResolvedValue({ binding: null });

    renderPanel();

    const banner = await screen.findByTestId("project-binding-setup-banner");
    expect(banner).toBeInTheDocument();
    const link = within(banner).getByRole("link", {
      name: /Configure Runtime/i,
    });
    expect(link).toHaveAttribute(
      "href",
      "/dashboard/settings/projects/proj-1/runtime",
    );

    const dispatchBtn = screen.getByRole("button", {
      name: /Dispatch to Runtime/i,
    });
    expect(dispatchBtn).toBeDisabled();
  });

  it("disables and clears testCommand when reviewer role is selected in dispatch dialog and maps dependency conflicts", async () => {
    mocks.getTaskWorkflowState.mockResolvedValue({
      workflowState: {
        workspaceId: "ws-1",
        projectId: "proj-1",
        taskId: "task-1",
        currentCandidateId: "cand-1",
        autoReviewRejectCount: 0,
        humanRejectCount: 0,
        circuitBreakerTripped: false,
        circuitBreakerReason: null,
        pendingReworkContext: null,
        lastAutoDispatchKey: null,
        waitingReason: null,
        updatedAt: "2026-12-06T12:00:00.000Z",
      },
      currentCandidate: {
        candidateId: "cand-1",
        workspaceId: "ws-1",
        projectId: "proj-1",
        taskId: "task-1",
        sourceRunId: "run-dev-1",
        sourceFence: 1,
        sourceRole: "developer",
        sourceAgent: "codex",
        sourceSessionId: "sess-dev-1",
        repoId: "orbyt-core",
        baseCommit: "a".repeat(40),
        headCommit: "b".repeat(40),
        branchName: "orbyt/orb-1-abcd1234-1",
        bundleSha256: null,
        bundleBytes: null,
        deliveryId: null,
        handoffSummary: null,
        diffSummary: null,
        testSummary: null,
        status: "pending_review",
        isCurrent: true,
        createdAt: "2026-12-06T12:00:00.000Z",
        updatedAt: "2026-12-06T12:00:00.000Z",
      },
      candidates: [],
      reviews: [],
      availableDispatchRoles: ["developer", "reviewer"],
      eligibleReviewNodes: [
        {
          nodeId: "node-online",
          agent: "claude-code",
          heterogeneous: true,
          heterogeneousFallback: false,
        },
      ],
    });
    mocks.dispatchTaskRun.mockRejectedValue(
      new RuntimeApiError(409, "Blocked", {
        code: "CONFLICT_BLOCKED_DEPENDENCY",
        blockingTaskIds: ["task-dep-1", "task-dep-2"],
      }),
    );

    renderPanel();

    const dispatchBtn = await screen.findByRole("button", {
      name: /Dispatch to Runtime/i,
    });
    await waitFor(() => expect(dispatchBtn).toBeEnabled());
    fireEvent.click(dispatchBtn);

    const testCommandInput = await screen.findByLabelText(/Self-test command/i);
    fireEvent.change(testCommandInput, {
      target: { value: "pnpm run test:ts" },
    });
    expect(testCommandInput).toHaveValue("pnpm run test:ts");

    // Switch role to Reviewer -> input must clear and disable
    const reviewerRadio = screen.getByRole("radio", { name: /Reviewer/i });
    fireEvent.click(reviewerRadio);

    expect(testCommandInput).toBeDisabled();
    expect(testCommandInput).toHaveValue("");
    expect(
      screen.getByTestId("reviewer-test-command-notice"),
    ).toBeInTheDocument();

    // Submit and verify testCommand is omitted & dependency error is surfaced
    const submitBtn = screen.getByRole("button", { name: /Dispatch Run/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mocks.dispatchTaskRun).toHaveBeenCalledTimes(1);
    });
    const dispatchedPayload = mocks.dispatchTaskRun.mock
      .calls[0]?.[1] as Record<string, unknown>;
    expect(dispatchedPayload.role).toBe("reviewer");
    expect(dispatchedPayload.nodeId).toBe("node-online");
    expect(dispatchedPayload).not.toHaveProperty("testCommand");

    const errorAlert = await screen.findByTestId("dispatch-run-error");
    expect(errorAlert).toHaveAttribute(
      "data-error-code",
      "CONFLICT_BLOCKED_DEPENDENCY",
    );
    expect(errorAlert.textContent).toContain("task-dep-1");
  });

  it("renders unreported usage without fabricating 0, diff with truncation & XSS safety, test exit code, and safe PR link", async () => {
    const delivery = makeDelivery();
    const run = makeRun({ delivery });
    const detail: GetRunDetailResponse = {
      run,
      delivery,
      events: [],
    };
    mocks.getTaskRuns.mockResolvedValue({
      runs: [run],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue(detail);

    renderPanel();

    // Unreported usage explicitly stated (not 0)
    const unreported = await screen.findByTestId("run-usage-unreported");
    expect(unreported.textContent).toContain(
      "Runtime did not report token usage",
    );
    expect(unreported.textContent).toContain("runtime_core_unreported");

    // Diff tab: changed files, truncation indicators, and safe plain-text rendering of HTML payload
    fireEvent.click(screen.getByRole("tab", { name: /Changes & Diff/i }));
    const diffTab = await screen.findByTestId("run-diff-tab");
    expect(diffTab.textContent).toContain("+32");
    expect(diffTab.textContent).toContain("-3");
    expect(screen.getByTestId("diff-truncation-notice")).toBeInTheDocument();
    expect(diffTab.querySelector("img")).toBeNull();
    expect(diffTab.textContent).toContain('<img src=x onerror="alert(1)">');

    // Self-test tab: exit 0 badge + truncation warning
    fireEvent.click(screen.getByRole("tab", { name: /Self-Test/i }));
    const exitBadge = await screen.findByTestId("test-exit-code-badge");
    expect(exitBadge.textContent).toContain("exit 0");
    expect(screen.getByTestId("test-output-truncated")).toBeInTheDocument();

    // Delivery tab: safe external PR link with target=_blank rel=noopener noreferrer
    fireEvent.click(screen.getByRole("tab", { name: /GitHub Delivery/i }));
    const prLink = await screen.findByRole("link", {
      name: /GitHub PR #42/i,
    });
    expect(prLink).toHaveAttribute(
      "href",
      "https://github.com/acme/orbyt/pull/42",
    );
    expect(prLink).toHaveAttribute("target", "_blank");
    expect(prLink).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("blocks unsafe PR URL protocols and allows retrying failed GitHub delivery on succeeded run", async () => {
    const failedDelivery = makeDelivery({
      status: "failed",
      prNumber: null,
      prUrl: "javascript:alert(1)",
      errorCode: "GIT_PROVIDER_FAILED",
      errorMessage: "GitHub API returned 502",
    });
    const run = makeRun({ status: "succeeded", delivery: failedDelivery });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [run],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run,
      delivery: failedDelivery,
      events: [],
    });
    mocks.retryRunDelivery.mockResolvedValue({
      delivery: makeDelivery({ status: "pr_created", prNumber: 99 }),
    });

    renderPanel();

    fireEvent.click(
      await screen.findByRole("tab", { name: /GitHub Delivery/i }),
    );
    const card = await screen.findByTestId("run-delivery-card");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(screen.getByTestId("unsafe-pr-url-warning")).toBeInTheDocument();
    expect(screen.getByTestId("delivery-error-alert").textContent).toContain(
      "GIT_PROVIDER_FAILED",
    );

    const retryBtn = screen.getByRole("button", {
      name: /Retry GitHub delivery/i,
    });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(mocks.retryRunDelivery).toHaveBeenCalledWith("ws-1", "run-1");
    });
  });

  it("requires explicit isolation checkbox and reason before releasing a reconcile_required run lock", async () => {
    const reconcileRun = makeRun({
      status: "reconcile_required",
      releasedAt: null,
      resultSummary: null,
      delivery: null,
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [reconcileRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: reconcileRun,
      delivery: null,
      events: [],
    });
    mocks.releaseTaskRun.mockResolvedValue({
      run: {
        ...reconcileRun,
        releasedAt: "2026-12-06T12:15:00.000Z",
        releaseReason: "Verified process tree exited",
      },
    });

    renderPanel();

    // Unreleased lock notice disables dispatch
    expect(
      await screen.findByTestId("unreleased-run-lock-notice"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Dispatch to Runtime/i }),
    ).toBeDisabled();

    // Reconcile banner opens release dialog
    const banner = screen.getByTestId("reconcile-required-banner");
    fireEvent.click(
      within(banner).getByRole("button", { name: /Verify & release lock/i }),
    );

    const submitReleaseBtn = await screen.findByRole("button", {
      name: /^Release lock$/i,
    });
    expect(submitReleaseBtn).toBeDisabled();

    // Reason alone is not enough
    const reasonInput = screen.getByLabelText(/Verification reason/i);
    fireEvent.change(reasonInput, {
      target: { value: "Verified process tree exited" },
    });
    expect(submitReleaseBtn).toBeDisabled();

    // Checking mandatory confirmation checkbox enables submit
    const confirmCheckbox = screen.getByRole("checkbox");
    fireEvent.click(confirmCheckbox);
    expect(submitReleaseBtn).toBeEnabled();

    fireEvent.click(submitReleaseBtn);

    await waitFor(() => {
      expect(mocks.releaseTaskRun).toHaveBeenCalledWith("ws-1", "run-1", {
        reason: "Verified process tree exited",
        confirmedIsolated: true,
      });
    });
  });

  it("supports cancelling an active running run, renders real token usage, interrupted test exit code, and loads more log events", async () => {
    const activeRun = makeRun({
      status: "running",
      releasedAt: null,
      lastAckedSeq: 5,
      resultSummary: {
        outcome: "succeeded",
        testSummary: {
          command: "pnpm run test:ts",
          exitCode: null,
          passed: false,
          durationMs: 120_000,
          outputSummary: "Terminated after timeout",
        },
        usage: {
          available: true,
          inputTokens: 12_500,
          outputTokens: 3_400,
          cacheReadTokens: 8_000,
        },
        delivery: null,
      },
      delivery: null,
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [activeRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: activeRun,
      delivery: null,
      events: [
        {
          runId: "run-1",
          seq: 1,
          fence: 1,
          kind: "phase",
          data: { phase: "plan", title: "Planning edits" },
          payloadHash: "h1",
          createdAt: "2026-12-06T12:00:01.000Z",
        },
        {
          runId: "run-1",
          seq: 2,
          fence: 1,
          kind: "log",
          data: {
            eventType: "tool_call",
            tool: "read_file",
            text: "Reading src/app.tsx",
          },
          payloadHash: "h2",
          createdAt: "2026-12-06T12:00:02.000Z",
          truncated: true,
        },
      ],
    });
    mocks.getRunEvents.mockResolvedValue({
      events: [
        {
          runId: "run-1",
          seq: 3,
          fence: 1,
          kind: "log",
          data: { eventType: "message_delta", text: "Loaded paginated log #3" },
          payloadHash: "h3",
          createdAt: "2026-12-06T12:00:03.000Z",
        },
      ],
      lastAckedSeq: 5,
      hasMore: true,
      runStatus: "running",
    });
    mocks.cancelTaskRun.mockResolvedValue({ ok: true });

    renderPanel();

    // Real usage metrics rendered
    const usageCard = await screen.findByTestId("run-usage-card");
    expect(usageCard.textContent).toContain("12,500");
    expect(usageCard.textContent).toContain("3,400");

    // Logs tab shows truncation badge and loads more events via pagination
    expect(
      await screen.findByTestId("logs-truncated-badge"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Load more events/i }));
    await waitFor(() => {
      expect(mocks.getRunEvents).toHaveBeenCalledWith("ws-1", "run-1", {
        afterSeq: 2,
        limit: 100,
      });
    });
    expect(
      await screen.findByText(/Loaded paginated log #3/i),
    ).toBeInTheDocument();

    // Test tab shows interrupted exitCode === null badge
    fireEvent.click(screen.getByRole("tab", { name: /Self-Test/i }));
    const exitBadge = await screen.findByTestId("test-exit-code-badge");
    expect(exitBadge.textContent).toContain("Interrupted");

    // Cancel active run via confirmation AlertDialog
    fireEvent.click(screen.getByRole("button", { name: /^Cancel run$/i }));
    const confirmCancelButtons = await screen.findAllByRole("button", {
      name: /^Cancel run$/i,
    });
    fireEvent.click(confirmCancelButtons.at(-1)!);

    await waitFor(() => {
      expect(mocks.cancelTaskRun).toHaveBeenCalledWith("ws-1", "run-1", {
        reason: "user",
      });
    });
  });

  it("does not open SSE for historical settled runs and aborts SSE immediately once run_state becomes terminal", async () => {
    // 1. Historical settled run (succeeded + pr_created) must NEVER open SSE
    const historicalDelivery = makeDelivery({ status: "pr_created" });
    const historicalRun = makeRun({
      status: "succeeded",
      snapshot: {
        ...makeRun().snapshot,
        deliveryEnabled: true,
      },
      delivery: historicalDelivery,
    });
    expect(shouldStreamRun(historicalRun, historicalDelivery)).toBe(false);
    expect(
      shouldStreamRun(historicalRun, makeDelivery({ status: "pending" })),
    ).toBe(true);
    expect(
      shouldStreamRun(historicalRun, makeDelivery({ status: "pushed" })),
    ).toBe(true);
    expect(
      shouldStreamRun(
        makeRun({
          status: "succeeded",
          snapshot: { ...makeRun().snapshot, deliveryEnabled: false },
          delivery: null,
        }),
        null,
      ),
    ).toBe(false);

    mocks.getTaskRuns.mockResolvedValue({
      runs: [historicalRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: historicalRun,
      delivery: historicalDelivery,
      events: [],
    });

    const firstRender = renderPanel();
    await screen.findByTestId("run-usage-unreported");
    expect(mocks.streamRunEvents).not.toHaveBeenCalled();
    firstRender.unmount();

    // 2. Active run opens SSE, then aborts stream immediately upon terminal run_state
    let capturedSignal: AbortSignal | undefined;
    let emitState: ((state: RunStatePayload) => void) | undefined;
    mocks.streamRunEvents.mockImplementation(
      (
        _ws: string,
        _runId: string,
        opts?: {
          signal?: AbortSignal;
          onStatusChange?: (s: string) => void;
          onState?: (state: RunStatePayload) => void;
        },
      ) => {
        capturedSignal = opts?.signal;
        emitState = opts?.onState;
        opts?.onStatusChange?.("live");
        return new Promise(() => {});
      },
    );

    const runningRun = makeRun({
      status: "running",
      releasedAt: null,
      snapshot: { ...makeRun().snapshot, deliveryEnabled: true },
      delivery: null,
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

    renderPanel();
    await waitFor(() => {
      expect(mocks.streamRunEvents).toHaveBeenCalledTimes(1);
    });
    expect(capturedSignal?.aborted).toBe(false);

    // Emit terminal succeeded + pr_created state -> stream MUST abort immediately
    const finalDelivery = makeDelivery({ status: "pr_created" });
    emitState?.({
      run: {
        ...runningRun,
        status: "succeeded",
        releasedAt: "2026-12-06T12:10:00.000Z",
      },
      delivery: finalDelivery,
    });

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
    });
  });

  it("preserves SSE-delivered events and fresher run state when a slower REST GET resolves afterwards", () => {
    const ev1: TaskRunEvent = {
      runId: "run-1",
      seq: 1,
      fence: 1,
      kind: "log",
      data: { eventType: "message_delta", text: "step 1" },
      payloadHash: "h1",
      createdAt: "2026-12-06T12:00:01.000Z",
    };
    const ev2: TaskRunEvent = {
      runId: "run-1",
      seq: 2,
      fence: 1,
      kind: "log",
      data: { eventType: "message_delta", text: "step 2 from SSE" },
      payloadHash: "h2",
      createdAt: "2026-12-06T12:00:02.000Z",
    };
    const ev3: TaskRunEvent = {
      runId: "run-1",
      seq: 3,
      fence: 1,
      kind: "terminal",
      data: { outcome: "succeeded" },
      payloadHash: "h3",
      createdAt: "2026-12-06T12:00:03.000Z",
    };

    const fresherCached: GetRunDetailResponse = {
      run: makeRun({
        status: "succeeded",
        lastAckedSeq: 3,
        releasedAt: "2026-12-06T12:00:04.000Z",
        updatedAt: "2026-12-06T12:00:04.000Z",
        delivery: makeDelivery({ status: "pr_created" }),
      }),
      delivery: makeDelivery({ status: "pr_created" }),
      events: [ev2, ev3],
    };

    const staleSlowGet: GetRunDetailResponse = {
      run: makeRun({
        status: "running",
        lastAckedSeq: 1,
        releasedAt: null,
        updatedAt: "2026-12-06T12:00:01.000Z",
        delivery: null,
        resultSummary: null,
      }),
      delivery: null,
      events: [ev1],
    };

    const merged = mergeRunDetailResponse(fresherCached, staleSlowGet);

    expect(merged.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(merged.run.status).toBe("succeeded");
    expect(merged.run.lastAckedSeq).toBe(3);
    expect(merged.delivery?.status).toBe("pr_created");
  });

  it("loads 26th+ historical runs via nextCursor when clicking Load older runs", async () => {
    const firstPageRuns = Array.from({ length: 25 }, (_, idx) =>
      makeRun({
        runId: `p1run-${String(idx + 1).padStart(2, "0")}`,
        createdAt: new Date(
          Date.UTC(2026, 11, 6, 12, 0, 50 - idx),
        ).toISOString(),
      }),
    );
    const run26 = makeRun({
      runId: "p2run-26",
      createdAt: "2026-12-06T11:00:00.000Z",
    });

    mocks.getTaskRuns.mockImplementation(
      (_ws: string, _taskId: string, opts?: { cursor?: string }) => {
        if (opts?.cursor === "cursor-page-2") {
          return Promise.resolve({
            runs: [run26],
            hasMore: false,
            nextCursor: null,
          });
        }
        return Promise.resolve({
          runs: firstPageRuns,
          hasMore: true,
          nextCursor: "cursor-page-2",
        });
      },
    );
    mocks.getRunDetail.mockResolvedValue({
      run: firstPageRuns[0]!,
      delivery: null,
      events: [],
    });

    renderPanel();

    const selector = await screen.findByRole("combobox", {
      name: /Select execution run/i,
    });
    fireEvent.click(selector, { detail: 1 });

    const loadMoreBtn = await screen.findByTestId("load-more-runs-button");
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(mocks.getTaskRuns).toHaveBeenCalledWith("ws-1", "task-1", {
        limit: 25,
        cursor: "cursor-page-2",
      });
    });

    expect(
      await screen.findByRole("option", { name: /#p2run-26/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(26);
    expect(screen.queryByTestId("load-more-runs-button")).toBeNull();
  });

  it("renders explicit load error alerts with retry buttons instead of empty or unbound states when queries fail", async () => {
    mocks.getProjectBinding.mockRejectedValueOnce(
      new RuntimeApiError(500, "Binding service unavailable"),
    );
    mocks.getTaskRuns.mockRejectedValueOnce(
      new RuntimeApiError(500, "Runs service unavailable"),
    );

    renderPanel();

    expect(
      await screen.findByTestId("project-binding-load-error"),
    ).toBeInTheDocument();
    expect(
      await screen.findByTestId("task-runs-load-error"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("project-binding-setup-banner")).toBeNull();
    expect(screen.queryByTestId("task-runs-empty")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Dispatch to Runtime/i }),
    ).toBeDisabled();

    // Retrying reloads successfully
    mocks.getProjectBinding.mockResolvedValueOnce({ binding: BASE_BINDING });
    mocks.getTaskRuns.mockResolvedValueOnce({
      runs: [],
      hasMore: false,
      nextCursor: null,
    });

    const retryButtons = screen.getAllByRole("button", { name: /^Retry$/i });
    for (const btn of retryButtons) {
      fireEvent.click(btn);
    }

    expect(await screen.findByTestId("task-runs-empty")).toBeInTheDocument();
  });

  it("does not open or hold SSE for succeeded runs with delivery: null and hasCommits: false", async () => {
    const noCommitSucceeded = makeRun({
      status: "succeeded",
      snapshot: { ...makeRun().snapshot, deliveryEnabled: true },
      delivery: null,
      resultSummary: {
        outcome: "succeeded",
        hasCommits: false,
        delivery: null,
      },
    });
    expect(shouldStreamRun(noCommitSucceeded, null)).toBe(false);
    expect(
      shouldStreamRun(
        {
          ...noCommitSucceeded,
          resultSummary: {
            outcome: "succeeded",
            hasCommits: true,
            delivery: null,
          },
        },
        null,
      ),
    ).toBe(true);

    // 1. Opening historical succeeded run with hasCommits: false never opens SSE
    mocks.getTaskRuns.mockResolvedValue({
      runs: [noCommitSucceeded],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: noCommitSucceeded,
      delivery: null,
      events: [],
    });
    const firstView = renderPanel();
    await screen.findByTestId("run-logs-tab");
    expect(mocks.streamRunEvents).not.toHaveBeenCalled();
    firstView.unmount();

    // 2. Active run transitioning to succeeded + delivery: null + hasCommits: false immediately aborts SSE
    let capturedSignal: AbortSignal | undefined;
    let emitState: ((state: RunStatePayload) => void) | undefined;
    mocks.streamRunEvents.mockImplementation(
      (
        _ws: string,
        _runId: string,
        opts?: {
          signal?: AbortSignal;
          onStatusChange?: (s: string) => void;
          onState?: (state: RunStatePayload) => void;
        },
      ) => {
        capturedSignal = opts?.signal;
        emitState = opts?.onState;
        opts?.onStatusChange?.("live");
        return new Promise(() => {});
      },
    );

    const activeRun = makeRun({
      status: "running",
      releasedAt: null,
      snapshot: { ...makeRun().snapshot, deliveryEnabled: true },
      delivery: null,
      resultSummary: null,
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [activeRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: activeRun,
      delivery: null,
      events: [],
    });

    renderPanel();
    await waitFor(() => expect(mocks.streamRunEvents).toHaveBeenCalledTimes(1));
    expect(capturedSignal?.aborted).toBe(false);

    emitState?.({
      run: noCommitSucceeded,
      delivery: null,
    });
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));
  });

  it("merges slow GET atomically via structuralSharing with SSE events and allows same-fence interrupted -> running recovery", async () => {
    const ev1: TaskRunEvent = {
      runId: "run-1",
      seq: 1,
      fence: 1,
      kind: "log",
      data: { eventType: "message_delta", text: "log-from-slow-get" },
      payloadHash: "h1",
      createdAt: "2026-12-06T12:00:01.000Z",
    };
    const ev2: TaskRunEvent = {
      runId: "run-1",
      seq: 2,
      fence: 1,
      kind: "log",
      data: { eventType: "message_delta", text: "log-from-sse-seq2" },
      payloadHash: "h2",
      createdAt: "2026-12-06T12:00:02.000Z",
    };

    const interruptedRun = makeRun({
      status: "interrupted",
      fence: 1,
      releasedAt: null,
      lastAckedSeq: 1,
      updatedAt: "2026-12-06T12:00:05.000Z",
      resultSummary: null,
      delivery: null,
    });
    const recoveredRunning = makeRun({
      status: "running",
      fence: 1,
      releasedAt: null,
      lastAckedSeq: 2,
      updatedAt: "2026-12-06T12:00:08.000Z",
      resultSummary: null,
      delivery: null,
    });

    // Verify same-fence interrupted -> running recovery succeeds AND unreleased interrupted keeps SSE open
    expect(shouldStreamRun(interruptedRun, null)).toBe(true);
    expect(
      shouldStreamRun(
        { ...interruptedRun, releasedAt: "2026-12-06T12:06:00.000Z" },
        null,
      ),
    ).toBe(false);

    const recoveredMerged = mergeRunDetailResponse(
      { run: interruptedRun, delivery: null, events: [ev1] },
      { run: recoveredRunning, delivery: null, events: [ev1, ev2] },
    );
    expect(recoveredMerged.run.status).toBe("running");
    expect(recoveredMerged.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(shouldStreamRun(recoveredMerged.run, null)).toBe(true);

    // Unreleased interrupted run opens SSE and recovers in-place to running upon RESUME run_state
    let capturedInterruptedSignal: AbortSignal | undefined;
    let emitInterruptedState: ((state: RunStatePayload) => void) | undefined;
    mocks.streamRunEvents.mockImplementationOnce(
      (
        _ws: string,
        _runId: string,
        opts?: {
          signal?: AbortSignal;
          onStatusChange?: (s: string) => void;
          onState?: (state: RunStatePayload) => void;
        },
      ) => {
        capturedInterruptedSignal = opts?.signal;
        emitInterruptedState = opts?.onState;
        opts?.onStatusChange?.("live");
        return new Promise(() => {});
      },
    );
    mocks.getTaskRuns.mockResolvedValueOnce({
      runs: [interruptedRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValueOnce({
      run: interruptedRun,
      delivery: null,
      events: [ev1],
    });

    const recoveryView = renderPanel();
    await waitFor(() => expect(mocks.streamRunEvents).toHaveBeenCalledTimes(1));
    expect(capturedInterruptedSignal?.aborted).toBe(false);
    expect(screen.getByTestId("reconcile-required-banner")).toBeInTheDocument();

    emitInterruptedState?.({
      run: recoveredRunning,
      delivery: null,
    });

    await waitFor(() => {
      expect(screen.queryByTestId("reconcile-required-banner")).toBeNull();
      expect(screen.getByText(/^Running$/i)).toBeInTheDocument();
    });
    expect(capturedInterruptedSignal?.aborted).toBe(false);
    recoveryView.unmount();
    mocks.getRunDetail.mockClear();

    // Real QueryClient structuralSharing race: GET is in-flight, SSE writes seq=2,
    // then slow GET resolves with only [seq=1] -> cache MUST retain [1, 2]
    let resolveSlowGet!: (value: GetRunDetailResponse) => void;
    mocks.getTaskRuns.mockResolvedValue({
      runs: [recoveredRunning],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockImplementationOnce(
      () =>
        new Promise<GetRunDetailResponse>((resolve) => {
          resolveSlowGet = resolve;
        }),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    renderPanel(queryClient);

    await waitFor(() => expect(mocks.getRunDetail).toHaveBeenCalledTimes(1));

    // Simulate SSE writing seq=2 into QueryCache while GET is still pending
    queryClient.setQueryData<GetRunDetailResponse>(
      runDetailQueryKey("ws-1", "run-1"),
      {
        run: recoveredRunning,
        delivery: null,
        events: [ev2],
      },
    );

    // Now resolve the slow GET returning older [ev1] snapshot
    resolveSlowGet({
      run: {
        ...recoveredRunning,
        lastAckedSeq: 1,
        updatedAt: "2026-12-06T12:00:01.000Z",
      },
      delivery: null,
      events: [ev1],
    });

    await waitFor(() => {
      const cached = queryClient.getQueryData<GetRunDetailResponse>(
        runDetailQueryKey("ws-1", "run-1"),
      );
      expect(cached?.events.map((e) => e.seq)).toEqual([1, 2]);
      expect(cached?.run.lastAckedSeq).toBe(2);
    });
  });

  it("preserves fresher SSE run status during pagination and keeps loaded history visible when page 2 fails", async () => {
    const queuedRun1 = makeRun({
      runId: "p1run-01",
      status: "queued",
      releasedAt: null,
      lastAckedSeq: 0,
      updatedAt: "2026-12-06T12:00:00.000Z",
      resultSummary: null,
      delivery: null,
    });
    const runningRun1 = {
      ...queuedRun1,
      status: "running" as const,
      lastAckedSeq: 2,
      updatedAt: "2026-12-06T12:00:05.000Z",
    };

    // 1. Structural sharing merge preserves queued -> running from SSE over stale page snapshot
    const mergedInfinite = mergeTaskRunsInfiniteData(
      {
        pages: [{ runs: [runningRun1], hasMore: true, nextCursor: "cursor-2" }],
        pageParams: [undefined],
      },
      {
        pages: [{ runs: [queuedRun1], hasMore: true, nextCursor: "cursor-2" }],
        pageParams: [undefined],
      },
    );
    expect(mergedInfinite.pages[0]?.runs[0]?.status).toBe("running");
    expect(mergedInfinite.pages[0]?.runs[0]?.lastAckedSeq).toBe(2);

    // 2. Page 2 fetch error preserves loaded runs and exposes inline retry
    const page1Run = makeRun({
      runId: "p1run-01",
      createdAt: "2026-12-06T12:00:00.000Z",
    });
    const page2Run = makeRun({
      runId: "p2run-26",
      createdAt: "2026-12-06T11:00:00.000Z",
    });

    let page2Attempt = 0;
    mocks.getTaskRuns.mockImplementation(
      (_ws: string, _taskId: string, opts?: { cursor?: string }) => {
        if (opts?.cursor === "cursor-2") {
          page2Attempt += 1;
          if (page2Attempt === 1) {
            return Promise.reject(new RuntimeApiError(502, "Page 2 failed"));
          }
          return Promise.resolve({
            runs: [page2Run],
            hasMore: false,
            nextCursor: null,
          });
        }
        return Promise.resolve({
          runs: [page1Run],
          hasMore: true,
          nextCursor: "cursor-2",
        });
      },
    );
    mocks.getRunDetail.mockResolvedValue({
      run: page1Run,
      delivery: null,
      events: [],
    });

    renderPanel();

    const selector = await screen.findByRole("combobox", {
      name: /Select execution run/i,
    });
    fireEvent.click(selector, { detail: 1 });
    fireEvent.click(await screen.findByTestId("load-more-runs-button"));

    // Loaded run view remains visible, full-panel error is NOT shown, inline retry IS shown
    const inlineErr = await screen.findByTestId("load-more-runs-error");
    expect(inlineErr).toBeInTheDocument();
    expect(screen.queryByTestId("task-runs-load-error")).toBeNull();
    expect(screen.getByTestId("run-logs-tab")).toBeInTheDocument();

    // Retry loading older runs recovers and appends page 2
    fireEvent.click(
      within(inlineErr).getByRole("button", {
        name: /Retry loading older runs/i,
      }),
    );
    await waitFor(() => expect(page2Attempt).toBe(2));
    await waitFor(() =>
      expect(screen.queryByTestId("load-more-runs-error")).toBeNull(),
    );
  });

  it("blocks submission inside an already-open DispatchRunDialog if background binding/runs refresh fails", async () => {
    const { queryClient } = renderPanel();

    const dispatchBtn = await screen.findByRole("button", {
      name: /Dispatch to Runtime/i,
    });
    await waitFor(() => expect(dispatchBtn).toBeEnabled());
    fireEvent.click(dispatchBtn);

    const submitBtn = await screen.findByRole("button", {
      name: /Dispatch Run/i,
    });
    await waitFor(() => expect(submitBtn).toBeEnabled());

    // Simulate background binding refresh failing while dialog is open
    mocks.getProjectBinding.mockRejectedValueOnce(
      new RuntimeApiError(503, "Binding backend down"),
    );
    await queryClient.invalidateQueries({
      queryKey: ["orbyt-project-binding", "ws-1", "proj-1"],
    });

    expect(
      await screen.findByTestId("dispatch-background-error"),
    ).toBeInTheDocument();
    expect(submitBtn).toBeDisabled();

    // Even programmatic form submission must be rejected without calling dispatchTaskRun
    const form = submitBtn.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    expect(mocks.dispatchTaskRun).not.toHaveBeenCalled();
  });

  it("shows an inline retry alert when background runs refresh fails with existing runs loaded and re-enables dispatch after retry", async () => {
    const historicalRun = makeRun({
      runId: "run-hist-1",
      status: "succeeded",
      releasedAt: "2026-12-06T12:06:00.000Z",
    });
    mocks.getTaskRuns.mockResolvedValueOnce({
      runs: [historicalRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: historicalRun,
      delivery: null,
      events: [],
    });

    const { queryClient } = renderPanel();

    const dispatchBtn = await screen.findByRole("button", {
      name: /Dispatch to Runtime/i,
    });
    await waitFor(() => expect(dispatchBtn).toBeEnabled());
    expect(await screen.findByTestId("run-logs-tab")).toBeInTheDocument();

    // Simulate background refetch of page 1 failing while historical runs are already loaded
    mocks.getTaskRuns.mockRejectedValueOnce(
      new RuntimeApiError(503, "Runs backend temporarily unavailable"),
    );
    await queryClient.invalidateQueries({
      queryKey: ["orbyt-task-runs", "ws-1", "task-1"],
    });

    const refreshErr = await screen.findByTestId("task-runs-refresh-error");
    expect(refreshErr).toBeInTheDocument();
    // Already-loaded run details stay visible; full-panel empty error does NOT replace them
    expect(screen.getByTestId("run-logs-tab")).toBeInTheDocument();
    expect(screen.queryByTestId("task-runs-load-error")).toBeNull();
    expect(dispatchBtn).toBeDisabled();

    // Clicking inline Retry recovers and re-enables Dispatch to Runtime
    mocks.getTaskRuns.mockResolvedValueOnce({
      runs: [historicalRun],
      hasMore: false,
      nextCursor: null,
    });
    fireEvent.click(
      within(refreshErr).getByRole("button", { name: /^Retry$/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("task-runs-refresh-error")).toBeNull();
      expect(dispatchBtn).toBeEnabled();
    });
  });

  it("keeps raw max seq for getRunEvents pagination when consecutive message_delta chunks are merged in the view", async () => {
    const runningRun = makeRun({
      status: "running",
      releasedAt: null,
      lastAckedSeq: 20,
      resultSummary: null,
      delivery: null,
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [runningRun],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: runningRun,
      delivery: null,
      events: [
        {
          runId: "run-1",
          seq: 16,
          fence: 1,
          kind: "log",
          data: { eventType: "message_delta", text: "检查 " },
          payloadHash: "h16",
          createdAt: "2026-12-07T03:00:16.000Z",
        },
        {
          runId: "run-1",
          seq: 17,
          fence: 1,
          kind: "log",
          data: { eventType: "message_delta", text: "`hello-a" },
          payloadHash: "h17",
          createdAt: "2026-12-07T03:00:17.000Z",
        },
        {
          runId: "run-1",
          seq: 18,
          fence: 1,
          kind: "log",
          data: { eventType: "message_delta", text: ".txt`" },
          payloadHash: "h18",
          createdAt: "2026-12-07T03:00:18.000Z",
        },
      ],
    });
    mocks.getRunEvents.mockResolvedValue({
      events: [
        {
          runId: "run-1",
          seq: 19,
          fence: 1,
          kind: "log",
          data: { eventType: "message_delta", text: " 完成" },
          payloadHash: "h19",
          createdAt: "2026-12-07T03:00:19.000Z",
        },
      ],
      lastAckedSeq: 20,
      hasMore: true,
      runStatus: "running",
    });

    renderPanel();

    const entries = await screen.findAllByTestId("run-log-entry");
    expect(entries).toHaveLength(1);
    expect(within(entries[0]!).getByTestId("run-log-seq")).toHaveTextContent(
      "#16–18",
    );
    expect(entries[0]!.querySelector("pre")?.textContent).toBe(
      "检查 `hello-a.txt`",
    );

    // Clicking Load more events MUST use raw max seq 18 (not merged count 1)
    fireEvent.click(screen.getByRole("button", { name: /Load more events/i }));
    await waitFor(() => {
      expect(mocks.getRunEvents).toHaveBeenCalledWith("ws-1", "run-1", {
        afterSeq: 18,
        limit: 100,
      });
    });

    await waitFor(() => {
      const updated = screen.getAllByTestId("run-log-entry");
      expect(updated).toHaveLength(1);
      expect(within(updated[0]!).getByTestId("run-log-seq")).toHaveTextContent(
        "#16–19",
      );
      expect(updated[0]!.querySelector("pre")?.textContent).toBe(
        "检查 `hello-a.txt` 完成",
      );
    });
  });

  it("displays immutable run template provenance (templateSource, templateVersion, skillVersion) when present on snapshot", async () => {
    const runWithProvenance = makeRun({
      runId: "run-prov-1",
      status: "succeeded",
      snapshot: {
        runId: "run-prov-1",
        taskId: "task-1",
        projectId: "proj-1",
        role: "reviewer",
        repoId: "orbyt-core",
        baseCommit: "1111111111111111111111111111111111111111",
        timeoutSec: 1800,
        allowedPathsHint: [],
        agent: "codex",
        fence: 1,
        templateSource: "project",
        templateVersion: 3,
        templateRevisionId: "rev-proj-3",
        skillVersion: "sha256:0123456789abcdef",
      },
    });
    mocks.getTaskRuns.mockResolvedValue({
      runs: [runWithProvenance],
      hasMore: false,
      nextCursor: null,
    });
    mocks.getRunDetail.mockResolvedValue({
      run: runWithProvenance,
      delivery: null,
      events: [],
    });

    renderPanel();

    const provenance = await screen.findByTestId("run-template-provenance");
    expect(
      within(provenance).getByTestId("run-template-source-badge"),
    ).toHaveTextContent("Project");
    expect(
      within(provenance).getByTestId("run-template-version"),
    ).toHaveTextContent("v3");
    expect(
      within(provenance).getByTestId("run-skill-version"),
    ).toHaveTextContent("sha256:0123456789abcdef");
  });
});
