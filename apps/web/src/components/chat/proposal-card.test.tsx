import enUS from "@i18n/en-US.json";
import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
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
import { ChatApiError } from "@/fetchers/chat/chat-http";
import { chatQueryKeys } from "@/hooks/queries/chat/chat-query-keys";
import {
  projectRoleTemplatesQueryKey,
  projectWorkflowQueryKey,
} from "@/hooks/queries/runtime/workflow-cache";
import type { ChatMessagesResponse, ChatScope, Proposal } from "@/types/chat";
import { ProposalCard } from "./proposal-card";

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
  confirmProposal: vi.fn(),
  cancelProposal: vi.fn(),
  getProposal: vi.fn(),
  getColumns: vi.fn(),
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
        href = href.replace(`$${k}`, encodeURIComponent(v));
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

vi.mock("@/fetchers/chat/proposals", () => ({
  confirmProposal: (...args: unknown[]) => mocks.confirmProposal(...args),
  cancelProposal: (...args: unknown[]) => mocks.cancelProposal(...args),
  getProposal: (...args: unknown[]) => mocks.getProposal(...args),
}));

vi.mock("@/fetchers/column/get-columns", () => ({
  default: (...args: unknown[]) => mocks.getColumns(...args),
}));

const WORKSPACE_ID = "ws-prop-1";
const PROJECT_ID = "proj-prop-1";

function baseProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    proposalId: "prop-1",
    workspaceId: WORKSPACE_ID,
    createdBy: "user-1",
    projectId: PROJECT_ID,
    callId: "call-1",
    payload: {
      name: "propose_create_tasks",
      args: {
        projectId: PROJECT_ID,
        tasks: [
          {
            tempId: "t1",
            title: "Design database schema",
            priority: "high",
            status: "todo",
          },
          {
            tempId: "t2",
            title: "Build migration runner",
            priority: "medium",
            columnId: "col-ready-1",
            dependsOnTempIds: ["t1"],
            relationType: "blocks",
          },
        ],
      },
    },
    targetFingerprint: "f".repeat(64),
    status: "pending",
    receipt: null,
    createdAt: "2026-12-05T10:00:00.000Z",
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    executedAt: null,
    sessionId: "sess-1",
    messageId: "msg-1",
    ...overrides,
  };
}

function renderCard(
  proposal: Proposal,
  options?: {
    sessionScope?: ChatScope;
    seedProjects?: Array<{ id: string; name: string }>;
    seedInfiniteMessages?: InfiniteData<ChatMessagesResponse, number>;
  },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (options?.seedProjects) {
    queryClient.setQueryData(["projects", WORKSPACE_ID], options.seedProjects);
  }
  if (options?.seedInfiniteMessages && proposal.sessionId) {
    queryClient.setQueryData(
      chatQueryKeys.messages(WORKSPACE_ID, proposal.sessionId),
      options.seedInfiniteMessages,
    );
  }
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

  return {
    queryClient,
    invalidateSpy,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ProposalCard
          workspaceId={WORKSPACE_ID}
          proposal={proposal}
          sessionScope={options?.sessionScope}
        />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getColumns.mockResolvedValue([
    { id: "col-todo", name: "To Do", slug: "to-do" },
    { id: "col-ready-1", name: "Ready for Dev", slug: "ready-for-dev" },
    { id: "col-review-2", name: "In Review", slug: "in-review" },
  ]);
});

afterEach(() => {
  cleanup();
});

describe("ProposalCard", () => {
  it("discloses target project, columnId targets, task-scope auto-subtask attachment, dependency edges, and updates page-2 InfiniteData cache on confirm (P0-3, P1-4)", async () => {
    const proposal = baseProposal();
    const executedProposal: Proposal = {
      ...proposal,
      status: "executed",
      executedAt: "2026-12-05T10:01:00.000Z",
      receipt: {
        type: "create_tasks",
        taskIds: ["task-created-1", "task-created-2"],
        relationIds: ["rel-1"],
      },
    };
    mocks.confirmProposal.mockResolvedValue({
      proposal: executedProposal,
      receipt: executedProposal.receipt,
    });

    const seededInfinite: InfiniteData<ChatMessagesResponse, number> = {
      pageParams: [0, 50],
      pages: [
        { messages: [], nextCursor: 50 },
        {
          messages: [
            {
              messageId: "msg-page-2",
              sessionId: "sess-1",
              seq: 52,
              role: "assistant",
              clientMessageId: null,
              content: "Drafted tasks",
              status: "completed",
              toolResults: null,
              contextTruncation: null,
              errorCode: null,
              errorMessage: null,
              createdAt: "2026-12-05T10:00:00.000Z",
              proposals: [proposal],
            },
          ],
          nextCursor: null,
        },
      ],
    };

    const { queryClient, invalidateSpy } = renderCard(proposal, {
      sessionScope: {
        kind: "task",
        projectId: PROJECT_ID,
        taskId: "task-parent-9",
      },
      seedProjects: [{ id: PROJECT_ID, name: "Orbyt Platform" }],
      seedInfiniteMessages: seededInfinite,
    });

    const card = screen.getByTestId("proposal-card-prop-1");

    // P0-3: Target project name + ID always shown
    const targetProject = within(card).getByTestId(
      "proposal-target-project-prop-1",
    );
    expect(targetProject).toHaveTextContent("Orbyt Platform");
    expect(targetProject).toHaveTextContent(PROJECT_ID);

    // P0-3: Task-scope auto-subtask disclosure
    expect(
      within(card).getByTestId("proposal-auto-subtask-notice-prop-1"),
    ).toHaveTextContent("task-parent-9");

    // P0-3: columnId displayed while column names are still loading
    expect(
      within(card).getByTestId("proposal-task-column-t2"),
    ).toHaveTextContent("col:col-ready-1");
    // Once resolved, hasColumnOnly collapses into ONE clean target column badge with full columnId tooltip
    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-task-column-status-t2"),
      ).toHaveTextContent("Column: Ready for Dev (ready-for-dev)"),
    );
    expect(
      within(card).getByTestId("proposal-task-column-status-t2"),
    ).toHaveAttribute("title", "Ready for Dev (ready-for-dev) · col-ready-1");
    expect(within(card).queryByTestId("proposal-task-column-t2")).toBeNull();
    expect(within(card).queryByTestId("proposal-task-placement-t2")).toBeNull();

    expect(
      within(card).getByText("1. Design database schema"),
    ).toBeInTheDocument();
    expect(
      within(card).getByText("2. Build migration runner"),
    ).toBeInTheDocument();
    expect(within(card).getByText(/Blocked by/i)).toBeInTheDocument();

    fireEvent.click(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    );

    await waitFor(() =>
      expect(mocks.confirmProposal).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "prop-1",
      ),
    );

    expect(
      await within(card).findByTestId("proposal-receipt-prop-1"),
    ).toBeInTheDocument();
    expect(
      within(card).getByTestId("proposal-status-prop-1"),
    ).toHaveTextContent("Executed");
    expect(
      within(card).getByRole("link", { name: "task-created-1" }),
    ).toHaveAttribute(
      "href",
      `/dashboard/workspace/${WORKSPACE_ID}/project/${PROJECT_ID}/task/task-created-1`,
    );

    // P1-4: Verify page-2 InfiniteData cache entry was patched in place
    const updatedCache = queryClient.getQueryData<
      InfiniteData<ChatMessagesResponse, number>
    >(chatQueryKeys.messages(WORKSPACE_ID, "sess-1"));
    expect(updatedCache?.pages[1]?.messages[0]?.proposals[0]?.status).toBe(
      "executed",
    );

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey,
    );
    expect(invalidatedKeys).toContainEqual(["tasks"]);
    expect(invalidatedKeys).toContainEqual(["tasks", PROJECT_ID]);
    expect(invalidatedKeys).toContainEqual(["task-relations"]);
    expect(invalidatedKeys).toContainEqual(["projects"]);
    expect(invalidatedKeys).toContainEqual(["chat", WORKSPACE_ID, "messages"]);
  });

  it("renders propose_transition_task including targetColumnId without targetStatus and explicit Clear description for empty string (P0-3)", async () => {
    const proposal = baseProposal({
      proposalId: "prop-trans-1",
      payload: {
        name: "propose_transition_task",
        args: {
          taskId: "task-77",
          targetColumnId: "col-review-2",
          description: "",
          priority: "urgent",
        },
      },
    });
    const receipt = {
      type: "transition_task" as const,
      taskId: "task-77",
      status: "in-review",
      columnId: "col-review-2",
      statusRevision: 4,
    };
    mocks.confirmProposal.mockResolvedValue({
      proposal: { ...proposal, status: "executed", receipt },
      receipt,
    });

    const { invalidateSpy } = renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-trans-1");

    // P0-3: targetColumnId shown even without targetStatus
    const transitionColumn = within(card).getByTestId(
      "proposal-transition-column-prop-trans-1",
    );
    await waitFor(() =>
      expect(transitionColumn).toHaveTextContent(
        "Column: In Review (in-review)",
      ),
    );
    expect(transitionColumn).toHaveTextContent("col-review-2");
    // P0-3: empty string description explicitly disclosed as "Clear description"
    expect(
      within(card).getByTestId("proposal-transition-description-prop-trans-1"),
    ).toHaveTextContent("Clear description");
    expect(within(card).getByText("urgent")).toBeInTheDocument();

    const confirmBtn = within(card).getByRole("button", {
      name: /Confirm & apply/i,
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    fireEvent.click(confirmBtn);

    const receiptBox = await within(card).findByTestId(
      "proposal-receipt-prop-trans-1",
    );
    expect(within(receiptBox).getByText("rev #4")).toBeInTheDocument();
    expect(
      within(receiptBox).getByRole("link", { name: /Open task/i }),
    ).toHaveAttribute(
      "href",
      `/dashboard/workspace/${WORKSPACE_ID}/project/${PROJECT_ID}/task/task-77`,
    );

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey,
    );
    expect(invalidatedKeys).toContainEqual(["task", "task-77"]);
  });

  it("renders propose_dispatch_run with Queued receipt, runId, task/Runtimes links, and invalidates runtimes cache", async () => {
    const proposal = baseProposal({
      proposalId: "prop-disp-1",
      payload: {
        name: "propose_dispatch_run",
        args: {
          taskId: "task-88",
          nodeId: "node-mac-01",
          role: "reviewer",
          agent: "codex",
          timeoutSec: 600,
        },
      },
    });
    const receipt = {
      type: "dispatch_run" as const,
      runId: "run-xyz-99",
      taskId: "task-88",
      nodeId: "node-mac-01",
      status: "queued" as const,
    };
    mocks.confirmProposal.mockResolvedValue({
      proposal: { ...proposal, status: "executed", receipt },
      receipt,
    });

    const { invalidateSpy } = renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-disp-1");
    expect(within(card).getByText("reviewer")).toBeInTheDocument();
    expect(within(card).getByText("node-mac-01")).toBeInTheDocument();
    expect(within(card).getByText("600s")).toBeInTheDocument();

    fireEvent.click(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    );

    expect(
      await within(card).findByTestId("proposal-dispatch-queued-prop-disp-1"),
    ).toHaveTextContent("Queued");
    expect(within(card).getByText("run-xyz-99")).toBeInTheDocument();
    expect(
      within(card).getByRole("link", { name: /View Runtimes/i }),
    ).toHaveAttribute("href", `/dashboard/workspace/${WORKSPACE_ID}/runtimes`);

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey,
    );
    expect(invalidatedKeys).toContainEqual(["runtimes", WORKSPACE_ID]);
  });

  it("cancels a pending proposal cleanly", async () => {
    const proposal = baseProposal({ proposalId: "prop-cancel" });
    mocks.cancelProposal.mockResolvedValue({
      ...proposal,
      status: "cancelled",
    });

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-cancel");

    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-status-prop-cancel"),
      ).toHaveTextContent("Cancelled"),
    );
    expect(
      within(card).queryByRole("button", { name: /Confirm & apply/i }),
    ).not.toBeInTheDocument();
  });

  it("handles 409 PROPOSAL_STALE by transitioning to conflict state and syncing InfiniteData cache", async () => {
    const proposal = baseProposal({ proposalId: "prop-stale" });
    mocks.confirmProposal.mockRejectedValue(
      new ChatApiError(409, "Target changed", { code: "PROPOSAL_STALE" }),
    );

    const { queryClient } = renderCard(proposal, {
      seedInfiniteMessages: {
        pageParams: [0],
        pages: [
          {
            messages: [
              {
                messageId: "msg-stale",
                sessionId: "sess-1",
                seq: 2,
                role: "assistant",
                clientMessageId: null,
                content: "",
                status: "completed",
                toolResults: null,
                contextTruncation: null,
                errorCode: null,
                errorMessage: null,
                createdAt: "2026-12-05T10:00:00.000Z",
                proposals: [proposal],
              },
            ],
            nextCursor: null,
          },
        ],
      },
    });
    const card = screen.getByTestId("proposal-card-prop-stale");
    const confirmBtn = within(card).getByRole("button", {
      name: /Confirm & apply/i,
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    fireEvent.click(confirmBtn);

    const err = await within(card).findByTestId("proposal-error-prop-stale");
    expect(err).toHaveAttribute("data-error-code", "PROPOSAL_STALE");
    expect(err).toHaveTextContent("changed since this proposal was created");
    expect(
      within(card).getByTestId("proposal-status-prop-stale"),
    ).toHaveTextContent("Outdated");

    const updatedCache = queryClient.getQueryData<
      InfiniteData<ChatMessagesResponse, number>
    >(chatQueryKeys.messages(WORKSPACE_ID, "sess-1"));
    expect(updatedCache?.pages[0]?.messages[0]?.proposals[0]?.status).toBe(
      "conflict",
    );
  });

  it("handles 410 PROPOSAL_EXPIRED by transitioning to expired state", async () => {
    const proposal = baseProposal({ proposalId: "prop-exp" });
    mocks.confirmProposal.mockRejectedValue(
      new ChatApiError(410, "Expired", { code: "PROPOSAL_EXPIRED" }),
    );

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-exp");
    const confirmBtn = within(card).getByRole("button", {
      name: /Confirm & apply/i,
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    fireEvent.click(confirmBtn);

    const err = await within(card).findByTestId("proposal-error-prop-exp");
    expect(err).toHaveAttribute("data-error-code", "PROPOSAL_EXPIRED");
    expect(
      within(card).getByTestId("proposal-status-prop-exp"),
    ).toHaveTextContent("Expired");
  });

  it("handles 409 DEPENDENCY_BLOCKED (matching exact backend payload without blockingTaskIds) and preserves pending state", async () => {
    const proposal = baseProposal({ proposalId: "prop-blocked" });
    mocks.confirmProposal.mockRejectedValue(
      new ChatApiError(409, "Blocking tasks are not complete.", {
        code: "DEPENDENCY_BLOCKED",
      }),
    );

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-blocked");
    const confirmBtn = within(card).getByRole("button", {
      name: /Confirm & apply/i,
    });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    fireEvent.click(confirmBtn);

    const err = await within(card).findByTestId("proposal-error-prop-blocked");
    expect(err).toHaveAttribute("data-error-code", "DEPENDENCY_BLOCKED");
    expect(err).toHaveTextContent("Blocked by incomplete prerequisite tasks");
    expect(card).toHaveAttribute("data-proposal-status", "pending");
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
  });

  it("never hides long titles/descriptions behind line-clamp or truncate AND discloses default to-do placement when status & columnId are omitted (P0-1, P0-2)", async () => {
    const longTitle = `${"Long task title segment ".repeat(8)}END-OF-LONG-TITLE-999`;
    const longDescription = `Line 1\nLine 2\nLine 3\n${"Detailed write payload ".repeat(10)}END-OF-LONG-DESCRIPTION-999`;

    const createProposal = baseProposal({
      proposalId: "prop-full-disclosure",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-default",
              title: longTitle,
              description: longDescription,
              // Both status and columnId omitted -> backend defaults to "to-do"
            },
          ],
        },
      },
    });

    const first = renderCard(createProposal);
    const titleEl = screen.getByTestId("proposal-task-title-t-default");
    const descEl = screen.getByTestId("proposal-task-description-t-default");

    expect(titleEl).toHaveTextContent("END-OF-LONG-TITLE-999");
    expect(titleEl.className).not.toContain("truncate");
    expect(descEl).toHaveTextContent("END-OF-LONG-DESCRIPTION-999");
    expect(descEl.className).not.toMatch(/line-clamp/);

    // P0-2: Default to-do effective placement explicitly shown
    await waitFor(() =>
      expect(
        screen.getByTestId("proposal-task-placement-t-default"),
      ).toHaveTextContent("Status: to-do (To Do, default)"),
    );
    first.unmount();

    // Also verify propose_transition_task renders full title & description without truncate/line-clamp
    const transitionProposal = baseProposal({
      proposalId: "prop-trans-long",
      payload: {
        name: "propose_transition_task",
        args: {
          taskId: "task-long",
          title: longTitle,
          description: longDescription,
        },
      },
    });
    renderCard(transitionProposal);
    const transTitle = screen.getByTestId(
      "proposal-transition-title-prop-trans-long",
    );
    const transDesc = screen.getByTestId(
      "proposal-transition-description-prop-trans-long",
    );
    expect(transTitle).toHaveTextContent("END-OF-LONG-TITLE-999");
    expect(transTitle.className).not.toContain("truncate");
    expect(transDesc).toHaveTextContent("END-OF-LONG-DESCRIPTION-999");
    expect(transDesc.innerHTML).not.toMatch(/line-clamp/);
  });

  it("wraps 100+ character custom column names cleanly without whitespace-nowrap clipping (P0-1)", async () => {
    const veryLongColumnName = `${"Cross-Functional Release Readiness Verification Pipeline Column ".repeat(2)}TAIL-MARKER-123`;
    expect(veryLongColumnName.length).toBeGreaterThan(100);
    mocks.getColumns.mockResolvedValue([
      {
        id: "col-long-1",
        name: veryLongColumnName,
        slug: "release-readiness-verification",
      },
    ]);

    const proposal = baseProposal({
      proposalId: "prop-long-col",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-long-col",
              title: "Verify release checklist",
              status: "release-readiness-verification",
            },
          ],
        },
      },
    });

    renderCard(proposal);
    const colBadge = await screen.findByTestId(
      "proposal-task-column-status-t-long-col",
    );
    await waitFor(() => expect(colBadge).toHaveTextContent("TAIL-MARKER-123"));
    expect(colBadge).toHaveTextContent(veryLongColumnName);
    expect(colBadge.className).toContain("whitespace-normal");
    expect(colBadge.className).toContain("[overflow-wrap:anywhere]");
    expect(colBadge.className).not.toContain("break-words");
    expect(colBadge.className).not.toContain("whitespace-nowrap");
  });

  it("discloses unresolved column when columns query fails on status-only propose_create_tasks and keeps Confirm enabled (P0-2)", async () => {
    const deferred: { reject: ((err: Error) => void) | null } = {
      reject: null,
    };
    mocks.getColumns.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          deferred.reject = reject;
        }),
    );

    const proposal = baseProposal({
      proposalId: "prop-col-err",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-status-only",
              title: "Ship API endpoint",
              status: "in-progress",
            },
          ],
        },
      },
    });

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-col-err");

    // While initial column query is pending: show resolving note & disable Confirm (Cancel stays enabled)
    expect(
      within(card).getByTestId("proposal-task-column-status-t-status-only"),
    ).toHaveTextContent("Target column: resolving…");
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Cancel" })).toBeEnabled();

    // When column query fails -> show explicit unresolved disclosure & re-enable Confirm
    deferred.reject?.(new Error("Columns service unavailable"));

    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-task-column-status-t-status-only"),
      ).toHaveTextContent(
        "Target column: unresolved — will resolve by status on confirm",
      ),
    );
    expect(
      within(card).getByTestId("proposal-task-placement-t-status-only"),
    ).toHaveTextContent("Status: in-progress");
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
  });

  it("queries columns for targetStatus-only propose_transition_task and handles both resolved and failed column lookups (P0-2)", async () => {
    const proposal = baseProposal({
      proposalId: "prop-trans-status-only",
      payload: {
        name: "propose_transition_task",
        args: {
          taskId: "task-91",
          targetStatus: "in-review",
        },
      },
    });

    const first = renderCard(proposal);
    const colRow = screen.getByTestId(
      "proposal-transition-column-prop-trans-status-only",
    );
    await waitFor(() =>
      expect(colRow).toHaveTextContent("Column: In Review (in-review)"),
    );
    expect(
      screen.queryByTestId("proposal-transition-status-prop-trans-status-only"),
    ).toBeNull();
    expect(mocks.getColumns).toHaveBeenCalledWith(PROJECT_ID);
    expect(
      screen.getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
    first.unmount();

    // When columns lookup fails on targetStatus-only transition -> explicit unresolved disclosure + Target status preserved + Confirm enabled
    mocks.getColumns.mockRejectedValueOnce(new Error("Timeout"));
    renderCard(proposal);
    await waitFor(() =>
      expect(
        screen.getByTestId("proposal-transition-column-prop-trans-status-only"),
      ).toHaveTextContent(
        "Target column: unresolved — will resolve by status on confirm",
      ),
    );
    expect(
      screen.getByTestId("proposal-transition-status-prop-trans-status-only"),
    ).toHaveTextContent("in-review");
    expect(
      screen.getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
  });

  it("hydrates live Global-scope propose_transition_task (empty projectId) via GET /proposals/:id, fetches columns, and discloses project & column name (P0-2)", async () => {
    const GLOBAL_TARGET_PROJECT_ID = "proj-global-9";
    const liveGlobalProposal = baseProposal({
      proposalId: "prop-global-live-1",
      projectId: "",
      payload: {
        name: "propose_transition_task",
        args: {
          taskId: "task-global-42",
          targetColumnId: "col-review-2",
        },
      },
    });

    const hydratedDeferred: { resolve: ((p: Proposal) => void) | null } = {
      resolve: null,
    };
    mocks.getProposal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          hydratedDeferred.resolve = resolve;
        }),
    );

    renderCard(liveGlobalProposal, {
      seedProjects: [
        { id: GLOBAL_TARGET_PROJECT_ID, name: "Global Target Project" },
      ],
    });

    const card = screen.getByTestId("proposal-card-prop-global-live-1");
    expect(mocks.getProposal).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "prop-global-live-1",
    );
    // While hydrating proposal, Confirm is disabled and resolving badge is visible
    expect(
      within(card).getByTestId("proposal-transition-column-prop-global-live-1"),
    ).toHaveTextContent("Target column: resolving…");
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeDisabled();

    // Proposal hydration resolves with projectId -> triggers column fetch
    hydratedDeferred.resolve?.({
      ...liveGlobalProposal,
      projectId: GLOBAL_TARGET_PROJECT_ID,
    });

    await waitFor(() =>
      expect(mocks.getColumns).toHaveBeenCalledWith(GLOBAL_TARGET_PROJECT_ID),
    );
    await waitFor(() =>
      expect(
        within(card).getByTestId(
          "proposal-transition-column-prop-global-live-1",
        ),
      ).toHaveTextContent("Column: In Review (in-review)"),
    );
    expect(
      within(card).getByTestId("proposal-transition-column-prop-global-live-1"),
    ).toHaveTextContent("col-review-2");

    const projectRow = within(card).getByTestId(
      "proposal-target-project-prop-global-live-1",
    );
    expect(projectRow).toHaveTextContent("Global Target Project");
    expect(projectRow).toHaveTextContent(GLOBAL_TARGET_PROJECT_ID);
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
  });

  it("gates Confirm during live Global-scope propose_dispatch_run hydration and renders explicit unavailable project row on hydration failure (Final P0)", async () => {
    const liveGlobalDispatch = baseProposal({
      proposalId: "prop-global-disp-1",
      projectId: "",
      payload: {
        name: "propose_dispatch_run",
        args: {
          taskId: "task-dispatch-9",
          nodeId: "node-mac-01",
          role: "developer",
          agent: "codex",
        },
      },
    });

    const hydrationDeferred: { reject: ((err: Error) => void) | null } = {
      reject: null,
    };
    mocks.getProposal.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          hydrationDeferred.reject = reject;
        }),
    );

    renderCard(liveGlobalDispatch);
    const card = screen.getByTestId("proposal-card-prop-global-disp-1");

    // While GET /proposals/:id is pending: Confirm disabled, Cancel enabled, Resolving project shown
    expect(mocks.getProposal).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "prop-global-disp-1",
    );
    expect(
      within(card).getByTestId("proposal-target-project-prop-global-disp-1"),
    ).toHaveTextContent("Resolving project…");
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Cancel" })).toBeEnabled();

    // On GET /proposals/:id failure: explicit unresolved Target project row stays visible & Confirm re-enables
    hydrationDeferred.reject?.(new Error("Proposal hydration failed"));

    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-target-project-prop-global-disp-1"),
      ).toHaveTextContent("Target project: unavailable (verified on confirm)"),
    );
    expect(
      within(card).getByRole("button", { name: /Confirm & apply/i }),
    ).toBeEnabled();
  });

  it("renders complete informed-consent preview (both gates incl. Disabled, exact approverUserIds, full >300-char template without truncation), receipt, cache invalidation, and errors for propose_update_workflow", async () => {
    const longTemplate = `# Reviewer Checklist\n${"Verify strict boundary checks and migration rollback steps. ".repeat(6)}TAIL_GUARDRAIL_SENTINEL_350`;
    expect(longTemplate.length).toBeGreaterThan(300);

    const workflowProposal = baseProposal({
      proposalId: "prop-wf-1",
      payload: {
        name: "propose_update_workflow",
        args: {
          projectId: PROJECT_ID,
          workflow: {
            templateKey: "custom",
            expectedVersion: 1,
            config: {
              autoReviewOnInReview: true,
              autoQaAfterReview: false,
              maxAutoReviewRejections: 3,
              requireHeterogeneousReview: true,
              autoReworkOnReject: true,
              enforceDependencyLock: true,
              approvalGates: [
                {
                  transition: "human_acceptance_to_done",
                  approverRoles: ["owner", "admin"],
                  approverUserIds: ["user-alice-42"],
                },
              ],
            },
          },
          roleTemplates: {
            reviewer: {
              overrideMode: "override",
              content: longTemplate,
              changeNote: "Tighten security checklist",
            },
            qa: {
              overrideMode: "inherit",
            },
          },
        },
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ProposalCard
          workspaceId={WORKSPACE_ID}
          proposal={workflowProposal}
          projectName="Orbyt Platform"
        />
      </QueryClientProvider>,
    );

    const card = screen.getByTestId("proposal-card-prop-wf-1");
    expect(
      within(card).getByTestId("proposal-workflow-preview-prop-wf-1"),
    ).toBeInTheDocument();
    expect(
      within(card).getByTestId("proposal-target-project-prop-wf-1"),
    ).toHaveTextContent("Orbyt Platform");
    expect(
      within(card).getByTestId("proposal-workflow-rules-prop-wf-1"),
    ).toHaveTextContent(/Max rejections: 3/i);

    // P0-1(A): BOTH canonical gates are explicitly disclosed, flagging disabled backlog_to_ready with warning
    const disabledGate = within(card).getByTestId(
      "proposal-workflow-gate-backlog_to_ready",
    );
    expect(disabledGate).toHaveAttribute("data-gate-enabled", "false");
    expect(
      within(disabledGate).getByTestId(
        "proposal-workflow-gate-status-backlog_to_ready",
      ),
    ).toHaveTextContent("Disabled");
    expect(disabledGate).toHaveTextContent(/Approval gate will be disabled/i);

    const enabledGate = within(card).getByTestId(
      "proposal-workflow-gate-human_acceptance_to_done",
    );
    expect(enabledGate).toHaveAttribute("data-gate-enabled", "true");
    expect(
      within(enabledGate).getByTestId(
        "proposal-workflow-gate-status-human_acceptance_to_done",
      ),
    ).toHaveTextContent("Enabled");

    // P0-1(B): Exact approverUserIds are displayed individually (not collapsed to count)
    expect(
      within(enabledGate).getByTestId(
        "proposal-workflow-gate-user-human_acceptance_to_done-user-alice-42",
      ),
    ).toHaveTextContent("user-alice-42");

    // Swapping approver A -> approver B with same count (1) renders visibly distinct approver ID
    const swappedApproverProposal = baseProposal({
      proposalId: "prop-wf-swap",
      payload: {
        name: "propose_update_workflow",
        args: {
          projectId: PROJECT_ID,
          workflow: {
            templateKey: "custom",
            expectedVersion: 1,
            config: {
              autoReviewOnInReview: true,
              autoQaAfterReview: false,
              maxAutoReviewRejections: 3,
              requireHeterogeneousReview: true,
              autoReworkOnReject: true,
              enforceDependencyLock: true,
              approvalGates: [
                {
                  transition: "human_acceptance_to_done",
                  approverRoles: ["owner", "admin"],
                  approverUserIds: ["user-mallory-99"],
                },
              ],
            },
          },
        },
      },
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <ProposalCard
          workspaceId={WORKSPACE_ID}
          proposal={swappedApproverProposal}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.getByTestId(
        "proposal-workflow-gate-user-human_acceptance_to_done-user-mallory-99",
      ),
    ).toHaveTextContent("user-mallory-99");
    expect(
      screen.queryByTestId(
        "proposal-workflow-gate-user-human_acceptance_to_done-user-alice-42",
      ),
    ).toBeNull();

    // Restore original proposal for full template & confirm assertions
    rerender(
      <QueryClientProvider client={queryClient}>
        <ProposalCard
          workspaceId={WORKSPACE_ID}
          proposal={workflowProposal}
          projectName="Orbyt Platform"
        />
      </QueryClientProvider>,
    );
    const restoredCard = screen.getByTestId("proposal-card-prop-wf-1");

    expect(
      within(restoredCard).getByTestId("proposal-role-change-reviewer"),
    ).toHaveTextContent(/Tighten security checklist/i);
    expect(
      within(restoredCard).getByTestId("proposal-role-change-qa"),
    ).toHaveTextContent(/Reset to inherit/i);

    // P0-1(C): Full >300-char template including tail sentinel is rendered immediately with NO expand button
    expect(
      within(restoredCard).queryByRole("button", {
        name: /Show full template/i,
      }),
    ).toBeNull();
    const fullContentEl = within(restoredCard).getByTestId(
      "proposal-role-content-reviewer",
    );
    expect(fullContentEl.textContent).toBe(longTemplate);
    expect(fullContentEl.textContent).toContain("TAIL_GUARDRAIL_SENTINEL_350");

    // 1. Handle 409 WORKFLOW_VERSION_CONFLICT gracefully
    mocks.confirmProposal.mockRejectedValueOnce(
      new ChatApiError(409, "Workflow conflict", {
        code: "WORKFLOW_VERSION_CONFLICT",
      }),
    );
    fireEvent.click(
      within(restoredCard).getByRole("button", { name: /Confirm & apply/i }),
    );
    const conflictErr = await within(restoredCard).findByTestId(
      "proposal-error-prop-wf-1",
    );
    expect(conflictErr).toHaveAttribute(
      "data-error-code",
      "WORKFLOW_VERSION_CONFLICT",
    );

    // 2. Confirm successfully -> displays receipt + link & invalidates workflow/template caches
    const receipt = {
      type: "update_workflow" as const,
      projectId: PROJECT_ID,
      workflowVersion: 2,
      roleTemplateRevisions: [
        { role: "reviewer" as const, revisionId: "rev-r2", version: 2 },
        { role: "qa" as const, revisionId: "rev-q1", version: 1 },
      ],
    };
    mocks.confirmProposal.mockResolvedValueOnce({
      proposal: { ...workflowProposal, status: "executed", receipt },
      receipt,
    });

    fireEvent.click(
      within(restoredCard).getByRole("button", { name: /Confirm & apply/i }),
    );

    expect(
      await within(restoredCard).findByTestId(
        "proposal-workflow-version-prop-wf-1",
      ),
    ).toHaveTextContent("Workflow v2");
    expect(
      within(restoredCard).getByTestId("proposal-role-revision-reviewer"),
    ).toHaveTextContent("reviewer v2");
    expect(
      within(restoredCard).getByTestId("proposal-role-revision-qa"),
    ).toHaveTextContent("qa v1");
    expect(
      within(restoredCard).getByTestId(
        "proposal-workflow-settings-link-prop-wf-1",
      ),
    ).toHaveAttribute(
      "href",
      `/dashboard/settings/projects/${PROJECT_ID}/orbyt-workflow`,
    );

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: projectWorkflowQueryKey(WORKSPACE_ID, PROJECT_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: projectRoleTemplatesQueryKey(WORKSPACE_ID, PROJECT_ID),
    });

    // 3. Also verify HUMAN_SESSION_REQUIRED error message rendering
    const secondProposal = baseProposal({
      proposalId: "prop-wf-2",
      payload: workflowProposal.payload,
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <ProposalCard workspaceId={WORKSPACE_ID} proposal={secondProposal} />
      </QueryClientProvider>,
    );
    mocks.confirmProposal.mockRejectedValueOnce(
      new ChatApiError(403, "Human session required", {
        code: "HUMAN_SESSION_REQUIRED",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm & apply/i }));
    const humanErr = await screen.findByTestId("proposal-error-prop-wf-2");
    expect(humanErr).toHaveAttribute(
      "data-error-code",
      "HUMAN_SESSION_REQUIRED",
    );
    expect(humanErr.textContent).toMatch(/interactive human session/i);
  });

  it("renders an explicit workflow rules & approval gates unchanged notice when propose_update_workflow modifies only roleTemplates", () => {
    const developerTemplate =
      "# Developer Role Override\nAlways run targeted Vitest tests before pushing.\nVerify full payload disclosure.";
    const roleOnlyProposal = baseProposal({
      proposalId: "prop-wf-roles-only",
      payload: {
        name: "propose_update_workflow",
        args: {
          projectId: PROJECT_ID,
          roleTemplates: {
            developer: {
              overrideMode: "override",
              content: developerTemplate,
              changeNote: "Clarify developer test workflow",
            },
          },
        },
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ProposalCard
          workspaceId={WORKSPACE_ID}
          proposal={roleOnlyProposal}
          projectName="Orbyt Platform"
        />
      </QueryClientProvider>,
    );

    const card = screen.getByTestId("proposal-card-prop-wf-roles-only");
    expect(
      within(card).getByTestId("proposal-workflow-preview-prop-wf-roles-only"),
    ).toBeInTheDocument();
    expect(
      within(card).queryByTestId("proposal-workflow-rules-prop-wf-roles-only"),
    ).toBeNull();

    const unchangedNotice = within(card).getByTestId(
      "proposal-workflow-rules-unchanged-prop-wf-roles-only",
    );
    expect(unchangedNotice).toHaveTextContent(
      "Workflow rules & approval gates unchanged",
    );
    expect(unchangedNotice).toHaveTextContent("Unchanged");

    expect(
      within(card).getByTestId(
        "proposal-workflow-templates-prop-wf-roles-only",
      ),
    ).toBeInTheDocument();
    expect(
      within(card).getByTestId("proposal-role-change-developer"),
    ).toHaveTextContent(/Clarify developer test workflow/i);
    expect(
      within(card).getByTestId("proposal-role-content-developer").textContent,
    ).toBe(developerTemplate);
  });

  it("deduplicates propose_create_tasks target column badges across hasBoth (matching), hasColumnOnly, and hasStatusOnly while avoiding Backlog (backlog) noise", async () => {
    mocks.getColumns.mockResolvedValue([
      { id: "lqqc9faggogip4yug0o1jsqj", name: "To Do", slug: "to-do" },
      { id: "col-backlog-1", name: "Backlog", slug: "backlog" },
      { id: "col-ready-1", name: "Ready", slug: "ready" },
    ]);

    const proposal = baseProposal({
      proposalId: "prop-dedup-clean",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-both-match",
              title: "Both status and columnId matching",
              status: "to-do",
              columnId: "lqqc9faggogip4yug0o1jsqj",
            },
            {
              tempId: "t-both-same-label",
              title: "Both matching with same name and slug",
              status: "backlog",
              columnId: "col-backlog-1",
            },
            {
              tempId: "t-col-only-resolved",
              title: "Column only resolved",
              columnId: "col-backlog-1",
            },
            {
              tempId: "t-col-only-missing",
              title: "Column only unresolved",
              columnId: "col-missing-99",
            },
            {
              tempId: "t-status-only-diff",
              title: "Status only matching with distinct name",
              status: "to-do",
            },
            {
              tempId: "t-status-only-same",
              title: "Status only matching with same name and slug",
              status: "ready",
            },
          ],
        },
      },
    });

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-dedup-clean");

    // hasBoth matching (distinct name/slug): ONE clean column badge, full columnId in title, no raw col: or Status: badge
    const bothMatchBadge = await within(card).findByTestId(
      "proposal-task-column-status-t-both-match",
    );
    await waitFor(() =>
      expect(bothMatchBadge).toHaveTextContent("Column: To Do (to-do)"),
    );
    expect(bothMatchBadge).toHaveAttribute(
      "title",
      "To Do (to-do) · lqqc9faggogip4yug0o1jsqj",
    );
    expect(
      within(card).queryByTestId("proposal-task-placement-t-both-match"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-column-t-both-match"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-column-mismatch-t-both-match"),
    ).toBeNull();

    // hasBoth matching (name case-insensitively equal to slug): avoids "Backlog (backlog)"
    const bothSameBadge = within(card).getByTestId(
      "proposal-task-column-status-t-both-same-label",
    );
    expect(bothSameBadge.textContent).toBe("Column: Backlog");
    expect(bothSameBadge).toHaveAttribute(
      "title",
      "Backlog (backlog) · col-backlog-1",
    );
    expect(
      within(card).queryByTestId("proposal-task-placement-t-both-same-label"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-column-t-both-same-label"),
    ).toBeNull();

    // hasColumnOnly resolved: ONE clean column badge with columnId tooltip, no raw col: badge
    const colOnlyResolved = within(card).getByTestId(
      "proposal-task-column-status-t-col-only-resolved",
    );
    expect(colOnlyResolved.textContent).toBe("Column: Backlog");
    expect(colOnlyResolved).toHaveAttribute(
      "title",
      "Backlog (backlog) · col-backlog-1",
    );
    expect(
      within(card).queryByTestId("proposal-task-column-t-col-only-resolved"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-placement-t-col-only-resolved"),
    ).toBeNull();

    // hasColumnOnly unresolved: shows ONLY unavailable column ID warning (no misleading "Status resolved from column")
    expect(
      within(card).getByTestId("proposal-task-column-t-col-only-missing"),
    ).toHaveTextContent("Column ID: col-missing-99 (column name unavailable)");
    expect(
      within(card).queryByTestId("proposal-task-placement-t-col-only-missing"),
    ).toBeNull();
    expect(card).not.toHaveTextContent("Status resolved from column");

    // hasStatusOnly matching (distinct name/slug): ONE clean column badge, no duplicate Status: badge
    const statusOnlyDiff = within(card).getByTestId(
      "proposal-task-column-status-t-status-only-diff",
    );
    expect(statusOnlyDiff.textContent).toBe("Column: To Do (to-do)");
    expect(statusOnlyDiff).toHaveAttribute(
      "title",
      "To Do (to-do) · lqqc9faggogip4yug0o1jsqj",
    );
    expect(
      within(card).queryByTestId("proposal-task-placement-t-status-only-diff"),
    ).toBeNull();

    // hasStatusOnly matching (case-insensitive name === slug): avoids "Ready (ready)"
    const statusOnlySame = within(card).getByTestId(
      "proposal-task-column-status-t-status-only-same",
    );
    expect(statusOnlySame.textContent).toBe("Column: Ready");
    expect(statusOnlySame).toHaveAttribute(
      "title",
      "Ready (ready) · col-ready-1",
    );
    expect(
      within(card).queryByTestId("proposal-task-placement-t-status-only-same"),
    ).toBeNull();
  });

  it("preserves full disclosure (incl. visible raw col:<id> and exact slug) when propose_create_tasks hasBoth has value, case, whitespace, or Unicode mismatch or unresolved column", async () => {
    const deferred: {
      resolve:
        | ((cols: Array<{ id: string; name: string; slug: string }>) => void)
        | null;
    } = { resolve: null };
    mocks.getColumns.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const nfcCafe = "caf\u00e9";
    const nfdCafe = "cafe\u0301";
    expect(nfdCafe).not.toBe(nfcCafe);

    const proposal = baseProposal({
      proposalId: "prop-both-mismatch",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-mismatch",
              title: "Mismatched status and columnId",
              status: "in-review",
              columnId: "col-todo",
            },
            {
              tempId: "t-mismatch-same-label",
              title: "Value mismatch against same name/slug column",
              status: "done",
              columnId: "col-backlog-1",
            },
            {
              tempId: "t-case-mismatch",
              title: "Case-only mismatched status and columnId",
              status: "Backlog",
              columnId: "col-backlog-1",
            },
            {
              tempId: "t-ws-mismatch",
              title: "Trailing-whitespace mismatched status and columnId",
              status: "to-do ",
              columnId: "col-todo",
            },
            {
              tempId: "t-unicode-mismatch",
              title: "Unicode NFD vs NFC mismatched status and columnId",
              status: nfdCafe,
              columnId: "col-cafe",
            },
            {
              tempId: "t-both-missing",
              title: "Unresolved columnId with explicit status",
              status: "in-progress",
              columnId: "col-gone-404",
            },
          ],
        },
      },
    });

    renderCard(proposal);
    const card = screen.getByTestId("proposal-card-prop-both-mismatch");

    // While loading: keep full disclosure (Status + resolving + raw col:<id>)
    expect(
      within(card).getByTestId("proposal-task-placement-t-mismatch"),
    ).toHaveTextContent("Status: in-review");
    expect(
      within(card).getByTestId("proposal-task-column-status-t-mismatch"),
    ).toHaveTextContent("Target column: resolving…");
    expect(
      within(card).getByTestId("proposal-task-column-t-mismatch"),
    ).toHaveTextContent("col:col-todo");

    deferred.resolve?.([
      { id: "col-todo", name: "To Do", slug: "to-do" },
      { id: "col-backlog-1", name: "Backlog", slug: "backlog" },
      { id: "col-cafe", name: "Caf\u00e9", slug: nfcCafe },
    ]);

    // 1. Value mismatch: ALL FOUR badges visible in DOM (Status, Column with slug, raw col:<id>, mismatch warning)
    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-task-column-mismatch-t-mismatch"),
      ).toHaveTextContent("Status/column mismatch"),
    );
    expect(
      within(card).getByTestId("proposal-task-placement-t-mismatch"),
    ).toHaveTextContent("Status: in-review");
    const mismatchCol = within(card).getByTestId(
      "proposal-task-column-status-t-mismatch",
    );
    expect(mismatchCol).toHaveTextContent("Column: To Do (to-do)");
    expect(mismatchCol).toHaveAttribute("title", "To Do (to-do) · col-todo");
    expect(
      within(card).getByTestId("proposal-task-column-t-mismatch"),
    ).toHaveTextContent("col:col-todo");

    // 2. Value mismatch where column name === slug case-insensitively: ALWAYS includes exact (slug) + raw col:<id>
    expect(
      within(card).getByTestId("proposal-task-placement-t-mismatch-same-label"),
    ).toHaveTextContent("Status: done");
    expect(
      within(card).getByTestId(
        "proposal-task-column-status-t-mismatch-same-label",
      ),
    ).toHaveTextContent("Column: Backlog (backlog)");
    expect(
      within(card).getByTestId("proposal-task-column-t-mismatch-same-label"),
    ).toHaveTextContent("col:col-backlog-1");
    expect(
      within(card).getByTestId(
        "proposal-task-column-mismatch-t-mismatch-same-label",
      ),
    ).toHaveTextContent("Status/column mismatch");

    // 3. Case-only mismatch: all four visible including exact slug and raw col:<id>
    expect(
      within(card).getByTestId("proposal-task-placement-t-case-mismatch"),
    ).toHaveTextContent("Status: Backlog");
    expect(
      within(card).getByTestId("proposal-task-column-status-t-case-mismatch"),
    ).toHaveTextContent("Column: Backlog (backlog)");
    expect(
      within(card).getByTestId("proposal-task-column-t-case-mismatch"),
    ).toHaveTextContent("col:col-backlog-1");
    expect(
      within(card).getByTestId("proposal-task-column-mismatch-t-case-mismatch"),
    ).toHaveTextContent("Status/column mismatch");

    // 4. Whitespace mismatch: strict equality keeps all four badges visible in DOM
    expect(
      within(card).getByTestId("proposal-task-placement-t-ws-mismatch")
        .textContent,
    ).toBe("Status: to-do ");
    expect(
      within(card).getByTestId("proposal-task-column-status-t-ws-mismatch"),
    ).toHaveTextContent("Column: To Do (to-do)");
    expect(
      within(card).getByTestId("proposal-task-column-t-ws-mismatch"),
    ).toHaveTextContent("col:col-todo");
    expect(
      within(card).getByTestId("proposal-task-column-mismatch-t-ws-mismatch"),
    ).toHaveTextContent("Status/column mismatch");

    // 5. Unicode NFD vs NFC mismatch: strict equality keeps all four badges visible in DOM
    expect(
      within(card).getByTestId("proposal-task-placement-t-unicode-mismatch")
        .textContent,
    ).toBe(`Status: ${nfdCafe}`);
    expect(
      within(card).getByTestId("proposal-task-column-status-t-unicode-mismatch")
        .textContent,
    ).toBe(`Column: Caf\u00e9 (${nfcCafe})`);
    expect(
      within(card).getByTestId("proposal-task-column-t-unicode-mismatch"),
    ).toHaveTextContent("col:col-cafe");
    expect(
      within(card).getByTestId(
        "proposal-task-column-mismatch-t-unicode-mismatch",
      ),
    ).toHaveTextContent("Status/column mismatch");

    // 6. Unresolved column with explicit status: shows BOTH Status and unavailable column ID warning
    expect(
      within(card).getByTestId("proposal-task-placement-t-both-missing"),
    ).toHaveTextContent("Status: in-progress");
    expect(
      within(card).getByTestId("proposal-task-column-t-both-missing"),
    ).toHaveTextContent("Column ID: col-gone-404 (column name unavailable)");
  });

  it("does not hide raw col:<id> or task.status while refetching or when columns query errors (with or without stale cache)", async () => {
    const refetchDeferred: {
      reject: ((err: Error) => void) | null;
    } = { reject: null };
    mocks.getColumns
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refetchDeferred.reject = reject;
          }),
      )
      .mockResolvedValueOnce([
        { id: "col-backlog-1", name: "Backlog", slug: "backlog" },
      ]);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    // Seed stale cached columns so refetch runs with data already present
    queryClient.setQueryData(
      ["columns", PROJECT_ID],
      [{ id: "col-backlog-1", name: "Backlog", slug: "backlog" }],
      { updatedAt: 0 },
    );

    const proposal = baseProposal({
      proposalId: "prop-col-stale-err",
      payload: {
        name: "propose_create_tasks",
        args: {
          projectId: PROJECT_ID,
          tasks: [
            {
              tempId: "t-col-only",
              title: "Column only during refetch/error",
              columnId: "col-backlog-1",
            },
            {
              tempId: "t-status-only",
              title: "Status only during refetch/error",
              status: "backlog",
            },
            {
              tempId: "t-both",
              title: "Both during refetch/error",
              status: "backlog",
              columnId: "col-backlog-1",
            },
          ],
        },
      },
    });

    const first = render(
      <QueryClientProvider client={queryClient}>
        <ProposalCard workspaceId={WORKSPACE_ID} proposal={proposal} />
      </QueryClientProvider>,
    );
    const card = screen.getByTestId("proposal-card-prop-col-stale-err");

    // During in-flight background refetch: do NOT collapse raw col:<id> or Status
    expect(
      within(card).getByTestId("proposal-task-column-t-col-only"),
    ).toHaveTextContent("col:col-backlog-1");
    expect(
      within(card).getByTestId("proposal-task-column-status-t-col-only"),
    ).toHaveTextContent("Column: Backlog (backlog)");
    expect(
      within(card).getByTestId("proposal-task-placement-t-status-only"),
    ).toHaveTextContent("Status: backlog");
    expect(
      within(card).getByTestId("proposal-task-placement-t-both"),
    ).toHaveTextContent("Status: backlog");
    expect(
      within(card).getByTestId("proposal-task-column-t-both"),
    ).toHaveTextContent("col:col-backlog-1");

    // When refetch fails (isError === true with stale data still present): still preserve raw fields
    refetchDeferred.reject?.(new Error("Stale refresh failed"));
    await waitFor(() =>
      expect(queryClient.getQueryState(["columns", PROJECT_ID])?.status).toBe(
        "error",
      ),
    );
    expect(
      within(card).getByTestId("proposal-task-column-t-col-only"),
    ).toHaveTextContent("col:col-backlog-1");
    expect(
      within(card).getByTestId("proposal-task-placement-t-status-only"),
    ).toHaveTextContent("Status: backlog");
    expect(
      within(card).getByTestId("proposal-task-placement-t-both"),
    ).toHaveTextContent("Status: backlog");
    expect(
      within(card).getByTestId("proposal-task-column-t-both"),
    ).toHaveTextContent("col:col-backlog-1");

    // Once a retry settles cleanly, deduplication kicks in
    await queryClient.refetchQueries({ queryKey: ["columns", PROJECT_ID] });
    await waitFor(() =>
      expect(
        within(card).queryByTestId("proposal-task-column-t-both"),
      ).toBeNull(),
    );
    expect(
      within(card).queryByTestId("proposal-task-placement-t-both"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-column-t-col-only"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("proposal-task-placement-t-status-only"),
    ).toBeNull();
    first.unmount();

    // Initial error (no cache) on hasColumnOnly: warning only, no "Status resolved from column"
    mocks.getColumns.mockRejectedValueOnce(new Error("Columns unavailable"));
    renderCard(
      baseProposal({
        proposalId: "prop-col-initial-err",
        payload: {
          name: "propose_create_tasks",
          args: {
            projectId: PROJECT_ID,
            tasks: [
              {
                tempId: "t-err-col-only",
                title: "Column only on initial error",
                columnId: "col-err-1",
              },
            ],
          },
        },
      }),
    );
    const errCard = screen.getByTestId("proposal-card-prop-col-initial-err");
    await waitFor(() =>
      expect(
        within(errCard).getByTestId("proposal-task-column-t-err-col-only"),
      ).toHaveTextContent("Column ID: col-err-1 (column name unavailable)"),
    );
    expect(
      within(errCard).queryByTestId("proposal-task-placement-t-err-col-only"),
    ).toBeNull();
    expect(errCard).not.toHaveTextContent("Status resolved from column");
  });

  it("preserves full raw disclosure and matches the first entry when multiple columns share a duplicate slug", async () => {
    mocks.getColumns.mockResolvedValue([
      { id: "col-dup-1", name: "Backlog", slug: "backlog" },
      { id: "col-dup-2", name: "Backlog Secondary", slug: "backlog" },
    ]);

    const createView = renderCard(
      baseProposal({
        proposalId: "prop-dup-slug",
        payload: {
          name: "propose_create_tasks",
          args: {
            projectId: PROJECT_ID,
            tasks: [
              {
                tempId: "t-dup-col-only",
                title: "Column only with duplicate slug",
                columnId: "col-dup-2",
              },
              {
                tempId: "t-dup-status-only",
                title: "Status only with duplicate slug",
                status: "backlog",
              },
              {
                tempId: "t-dup-both",
                title: "Both matching with duplicate slug",
                status: "backlog",
                columnId: "col-dup-2",
              },
            ],
          },
        },
      }),
    );
    const card = screen.getByTestId("proposal-card-prop-dup-slug");

    // hasColumnOnly keeps raw col:<id> + exact (slug) when slug is ambiguous
    await waitFor(() =>
      expect(
        within(card).getByTestId("proposal-task-column-status-t-dup-col-only"),
      ).toHaveTextContent("Column: Backlog Secondary (backlog)"),
    );
    expect(
      within(card).getByTestId("proposal-task-column-t-dup-col-only"),
    ).toHaveTextContent("col:col-dup-2");

    // hasStatusOnly keeps Status badge AND picks the FIRST matching column (col-dup-1, matching backend find)
    expect(
      within(card).getByTestId("proposal-task-placement-t-dup-status-only"),
    ).toHaveTextContent("Status: backlog");
    const statusOnlyCol = within(card).getByTestId(
      "proposal-task-column-status-t-dup-status-only",
    );
    expect(statusOnlyCol).toHaveTextContent("Column: Backlog (backlog)");
    expect(statusOnlyCol).toHaveAttribute(
      "title",
      "Backlog (backlog) · col-dup-1",
    );

    // hasBoth keeps Status, Column (slug), AND raw col:<id>, without a false mismatch warning
    expect(
      within(card).getByTestId("proposal-task-placement-t-dup-both"),
    ).toHaveTextContent("Status: backlog");
    expect(
      within(card).getByTestId("proposal-task-column-status-t-dup-both"),
    ).toHaveTextContent("Column: Backlog Secondary (backlog)");
    expect(
      within(card).getByTestId("proposal-task-column-t-dup-both"),
    ).toHaveTextContent("col:col-dup-2");
    expect(
      within(card).queryByTestId("proposal-task-column-mismatch-t-dup-both"),
    ).toBeNull();
    createView.unmount();

    // propose_transition_task with duplicate slug also keeps Target status row visible
    renderCard(
      baseProposal({
        proposalId: "prop-trans-dup",
        payload: {
          name: "propose_transition_task",
          args: {
            taskId: "task-dup-1",
            targetStatus: "backlog",
            targetColumnId: "col-dup-2",
          },
        },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("proposal-transition-column-prop-trans-dup"),
      ).toHaveTextContent("Column: Backlog Secondary (backlog)"),
    );
    expect(
      screen.getByTestId("proposal-transition-status-prop-trans-dup"),
    ).toHaveTextContent("backlog");
    expect(
      screen.getByTestId("proposal-transition-column-prop-trans-dup"),
    ).toHaveTextContent("col-dup-2");
  });

  it("deduplicates propose_transition_task targetStatus only when matching resolvedTransitionColumn and preserves full disclosure on mismatch or unresolved column", async () => {
    mocks.getColumns.mockResolvedValue([
      { id: "col-backlog-1", name: "Backlog", slug: "backlog" },
      { id: "col-ready-1", name: "Ready for Dev", slug: "ready-for-dev" },
    ]);

    // 1. Matching targetStatus + targetColumnId (name === slug case-insensitively)
    const matching = renderCard(
      baseProposal({
        proposalId: "prop-trans-match",
        payload: {
          name: "propose_transition_task",
          args: {
            taskId: "task-101",
            targetStatus: "backlog",
            targetColumnId: "col-backlog-1",
          },
        },
      }),
    );
    const matchColRow = screen.getByTestId(
      "proposal-transition-column-prop-trans-match",
    );
    await waitFor(() =>
      expect(matchColRow).toHaveTextContent("Column: Backlog"),
    );
    expect(matchColRow).not.toHaveTextContent("Backlog (backlog)");
    expect(matchColRow).toHaveTextContent("col-backlog-1");
    expect(
      screen.queryByTestId("proposal-transition-status-prop-trans-match"),
    ).toBeNull();
    expect(
      screen.queryByTestId(
        "proposal-transition-column-mismatch-prop-trans-match",
      ),
    ).toBeNull();
    matching.unmount();

    // 2. Mismatched targetStatus vs resolved targetColumnId
    const mismatched = renderCard(
      baseProposal({
        proposalId: "prop-trans-mismatch",
        payload: {
          name: "propose_transition_task",
          args: {
            taskId: "task-102",
            targetStatus: "backlog",
            targetColumnId: "col-ready-1",
          },
        },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId(
          "proposal-transition-column-mismatch-prop-trans-mismatch",
        ),
      ).toHaveTextContent("Status/column mismatch"),
    );
    expect(
      screen.getByTestId("proposal-transition-status-prop-trans-mismatch"),
    ).toHaveTextContent("backlog");
    expect(
      screen.getByTestId("proposal-transition-column-prop-trans-mismatch"),
    ).toHaveTextContent("Column: Ready for Dev (ready-for-dev)");
    mismatched.unmount();

    // 3. Unresolved targetColumnId with explicit targetStatus
    renderCard(
      baseProposal({
        proposalId: "prop-trans-unresolved",
        payload: {
          name: "propose_transition_task",
          args: {
            taskId: "task-103",
            targetStatus: "backlog",
            targetColumnId: "col-missing-77",
          },
        },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("proposal-transition-column-prop-trans-unresolved"),
      ).toHaveTextContent(
        "Column ID: col-missing-77 (column name unavailable)",
      ),
    );
    expect(
      screen.getByTestId("proposal-transition-status-prop-trans-unresolved"),
    ).toHaveTextContent("backlog");
  });
});
