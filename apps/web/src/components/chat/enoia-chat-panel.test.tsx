import enUS from "@i18n/en-US.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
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
import type {
  ChatMessage,
  ChatScope,
  ChatSession,
  ModelConfigsResponse,
} from "@/types/chat";
import { EnoiaChatDock } from "./enoia-chat-dock";
import {
  clearRecoverableChatTurnsForTests,
  EnoiaChatPanel,
  POST_STREAM_RECONCILE_TIMEOUT_MS,
} from "./enoia-chat-panel";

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
  getModelConfigs: vi.fn(),
  getChatSessions: vi.fn(),
  createChatSession: vi.fn(),
  deleteChatSession: vi.fn(),
  getChatMessages: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  matches: [] as Array<{
    params?: Record<string, string>;
    search?: Record<string, unknown>;
  }>,
  locationSearch: {} as Record<string, unknown> | string,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    className,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string | undefined>;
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
    if (search) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(search)) {
        if (v !== undefined) qs.set(k, v);
      }
      const query = qs.toString();
      if (query) href = `${href}?${query}`;
    }
    return (
      <a href={href} className={className} {...rest}>
        {children}
      </a>
    );
  },
  useMatches: () => mocks.matches,
  useLocation: () => ({ search: mocks.locationSearch }),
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

vi.mock("@/fetchers/chat/model-configs", () => ({
  getModelConfigs: (...args: unknown[]) => mocks.getModelConfigs(...args),
}));

vi.mock("@/fetchers/chat/sessions", () => ({
  getChatSessions: (...args: unknown[]) => mocks.getChatSessions(...args),
  createChatSession: (...args: unknown[]) => mocks.createChatSession(...args),
  deleteChatSession: (...args: unknown[]) => mocks.deleteChatSession(...args),
  getChatMessages: (...args: unknown[]) => mocks.getChatMessages(...args),
}));

vi.mock("@/fetchers/column/get-columns", () => ({
  default: vi
    .fn()
    .mockResolvedValue([{ id: "col-todo", name: "To Do", slug: "to-do" }]),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

const WORKSPACE_ID = "ws-chat-1";

const DEFAULT_MODEL_RESPONSE: ModelConfigsResponse = {
  configs: [
    {
      configId: "cfg-personal-1",
      workspaceId: WORKSPACE_ID,
      ownerUserId: "user-1",
      scope: "personal",
      scene: "default",
      provider: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      enabled: true,
      keyMask: "sk-p****1234",
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:00:00.000Z",
    },
  ],
  effective: {
    configId: "cfg-personal-1",
    scene: "default",
    provider: "openai_compatible",
    model: "gpt-4o-mini",
    source: "personal",
  },
};

const GLOBAL_SESSION: ChatSession = {
  sessionId: "sess-global",
  workspaceId: WORKSPACE_ID,
  createdBy: "user-1",
  scopeKind: "global",
  projectId: null,
  taskId: null,
  title: "Workspace overview",
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:05:00.000Z",
};

const PROJECT_SESSION: ChatSession = {
  sessionId: "sess-project",
  workspaceId: WORKSPACE_ID,
  createdBy: "user-1",
  scopeKind: "project",
  projectId: "proj-1",
  taskId: null,
  title: "Project planning",
  createdAt: "2026-12-05T10:10:00.000Z",
  updatedAt: "2026-12-05T10:15:00.000Z",
};

const TASK_SESSION: ChatSession = {
  sessionId: "sess-task",
  workspaceId: WORKSPACE_ID,
  createdBy: "user-1",
  scopeKind: "task",
  projectId: "proj-1",
  taskId: "task-drawer-7",
  title: "Task drawer thread",
  createdAt: "2026-12-05T10:20:00.000Z",
  updatedAt: "2026-12-05T10:25:00.000Z",
};

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function renderPanel(scopeOverride?: ChatScope) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  return {
    queryClient,
    ...render(
      <EnoiaChatPanel
        workspaceId={WORKSPACE_ID}
        scopeOverride={scopeOverride}
      />,
      { wrapper: Wrapper },
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearRecoverableChatTurnsForTests();
  mocks.matches = [{ params: { workspaceId: WORKSPACE_ID } }];
  mocks.locationSearch = {};
  mocks.getModelConfigs.mockResolvedValue(DEFAULT_MODEL_RESPONSE);
  mocks.getChatSessions.mockResolvedValue([
    GLOBAL_SESSION,
    PROJECT_SESSION,
    TASK_SESSION,
  ]);
  mocks.getChatMessages.mockResolvedValue({ messages: [], nextCursor: null });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EnoiaChatPanel", () => {
  it("derives real route scope (global, project, /task/$taskId, and ?taskId= drawer) without scopeOverride and never creates empty sessions (P1-2)", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    // 1. Global route
    mocks.matches = [{ params: { workspaceId: WORKSPACE_ID } }];
    mocks.locationSearch = {};
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Workspace",
    );
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    // 2. Project board route
    mocks.matches = [
      { params: { workspaceId: WORKSPACE_ID } },
      { params: { projectId: "proj-1" } },
    ];
    mocks.locationSearch = {};
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent("Project");
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Project planning",
      ),
    );

    // 3. Task drawer via `?taskId=task-drawer-7` on Project board -> switches to Task scope!
    mocks.locationSearch = { taskId: "task-drawer-7" };
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent("Task");
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Task drawer thread",
      ),
    );

    // 4. Dedicated `/task/$taskId` route with no session yet -> clean new-chat state, zero POST /sessions
    mocks.matches = [
      { params: { workspaceId: WORKSPACE_ID } },
      { params: { projectId: "proj-1", taskId: "task-brand-new" } },
    ];
    mocks.locationSearch = {};
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent("Task");
    expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
      "New chat",
    );
    expect(screen.getByTestId("chat-empty-state")).toBeInTheDocument();
    expect(mocks.createChatSession).not.toHaveBeenCalled();
  });

  it("streams fetch POST SSE events, blocks untrusted Markdown <img> tags, and renders structured runtime/truncation/proposal widgets (P1-9)", async () => {
    const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString();
    const ssePayloads = [
      `event: context_truncated\r\ndata: ${JSON.stringify({
        type: "context_truncated",
        truncation: {
          truncated: true,
          estimatedTokens: 6400,
          budgetTokens: 6000,
          omittedItems: [
            {
              section: "history",
              originalCount: 12,
              keptCount: 8,
              reason: "context_budget",
            },
          ],
        },
      })}\r\n\r\n`,
      `event: tool_result\r\ndata: ${JSON.stringify({
        type: "tool_result",
        callId: "call-rt-1",
        result: {
          name: "get_runtime_status",
          data: {
            nodeCount: 2,
            onlineNodeCount: 1,
            freeSlots: 3,
            nodes: [
              {
                nodeId: "node-mac-1",
                name: "mac-studio-dev",
                status: "online",
                agents: ["codex", "claude"],
                maxConcurrency: 4,
                activeRunCount: 1,
                lastSeenAt: "2026-12-05T12:30:00.000Z",
                freeSlots: 3,
              },
            ],
          },
        },
      })}\r\n\r\n`,
      `event: delta\r\ndata: ${JSON.stringify({
        type: "delta",
        text: "Found 1 online node. ![tracking pixel](https://tracker.evil/pixel.png)",
      })}\r\n\r\n`,
      `event: proposal\r\ndata: ${JSON.stringify({
        type: "proposal",
        callId: "call-prop-1",
        action: {
          name: "propose_dispatch_run",
          args: {
            taskId: "task-42",
            nodeId: "node-mac-1",
            role: "developer",
            agent: "codex",
          },
        },
        proposal: {
          proposalId: "prop-live-1",
          status: "pending",
          expiresAt: futureExpiry,
          targetFingerprint: "a".repeat(64),
        },
      })}\r\n\r\n`,
      `event: done\r\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\r\n\r\n`,
    ];

    const fetchMock = vi.fn().mockResolvedValue(makeSseResponse(ssePayloads));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = renderPanel({ kind: "project", projectId: "proj-1" });

    const activePill = await screen.findByTestId("chat-active-model-pill");
    expect(activePill).toHaveTextContent("gpt-4o-mini");
    expect(activePill).toHaveAttribute(
      "href",
      `/dashboard/settings/account/ai-models?workspaceId=${WORKSPACE_ID}`,
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Check runtime nodes and dispatch task-42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByTestId("context-truncation-banner"),
    ).toHaveTextContent("Context limit reached");

    // Defense-in-depth: Markdown `<img>` MUST NOT render an actual <img> element
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("markdown-image-placeholder")).toHaveTextContent(
      "[Image: tracking pixel]",
    );

    const runtimeTool = screen.getByTestId("tool-result-runtime-call-rt-1");
    expect(within(runtimeTool).getByText("1/2 online")).toBeInTheDocument();
    expect(within(runtimeTool).getByText("mac-studio-dev")).toBeInTheDocument();
    expect(
      within(runtimeTool).getByTestId("tool-runtime-lastseen-node-mac-1"),
    ).toHaveTextContent("Last seen:");
    expect(screen.getByTestId("proposal-card-prop-live-1")).toBeInTheDocument();
  });

  it("renders PERSONAL_MODEL_ERROR with workspaceId-scoped link and retries with fresh clientMessageId (P1-7)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeSseResponse([
          `event: error\ndata: ${JSON.stringify({
            type: "error",
            code: "PERSONAL_MODEL_ERROR",
            message: "Upstream 401",
            reasonCode: "MODEL_PROVIDER_ERROR",
          })}\n\n`,
        ]),
      )
      .mockResolvedValueOnce(
        makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Recovered answer" })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\n\n`,
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Summarize projects" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    const callout = await screen.findByTestId("personal-model-error-callout");
    expect(callout).toHaveTextContent("MODEL_PROVIDER_ERROR");
    expect(
      within(callout).getByRole("link", {
        name: /Inspect or disable personal model/i,
      }),
    ).toHaveAttribute(
      "href",
      `/dashboard/settings/account/ai-models?workspaceId=${WORKSPACE_ID}`,
    );

    const firstBody = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
    ) as { clientMessageId: string };

    fireEvent.click(within(callout).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const secondBody = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    ) as { clientMessageId: string };
    expect(secondBody.clientMessageId).not.toBe(firstBody.clientMessageId);
    expect(await screen.findByText("Recovered answer")).toBeInTheDocument();
  });

  it("renders distinct error banners for model config, session, and message query failures instead of empty/unconfigured states (P1-8)", async () => {
    // 1. Model config query failure (503 CHAT_KEY_UNAVAILABLE) must NOT show "Configure an AI model"
    mocks.getModelConfigs.mockRejectedValueOnce(
      new ChatApiError(503, "Master key missing", {
        code: "CHAT_KEY_UNAVAILABLE",
      }),
    );
    const first = renderPanel({ kind: "global" });
    const modelErr = await screen.findByTestId("chat-model-config-error");
    expect(modelErr).toHaveTextContent("ENOIA_CHAT_MASTER_KEY");
    expect(
      screen.queryByTestId("chat-model-not-configured"),
    ).not.toBeInTheDocument();
    first.unmount();

    // 2. Sessions query failure shows dedicated error in both panel & dropdown menu and blocks composer
    mocks.getModelConfigs.mockResolvedValue(DEFAULT_MODEL_RESPONSE);
    mocks.getChatSessions.mockRejectedValueOnce(
      new ChatApiError(403, "Archived", { code: "WORKSPACE_ARCHIVED" }),
    );
    const second = renderPanel({ kind: "global" });
    expect(await screen.findByTestId("chat-sessions-error")).toHaveTextContent(
      "archived",
    );
    expect(screen.getByLabelText("Message Enoia")).toBeDisabled();
    fireEvent.click(screen.getByTestId("chat-session-switcher"));
    expect(
      await screen.findByTestId("chat-sessions-menu-error"),
    ).toBeInTheDocument();
    second.unmount();

    // 3. Messages query failure shows dedicated error instead of empty chat state
    mocks.getChatSessions.mockResolvedValue([GLOBAL_SESSION]);
    mocks.getChatMessages.mockRejectedValueOnce(
      new ChatApiError(500, "DB error", { code: "INTERNAL_ERROR" }),
    );
    renderPanel({ kind: "global" });
    expect(
      await screen.findByTestId("chat-messages-error"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("chat-empty-state")).not.toBeInTheDocument();
  });

  it("renders guided MODEL_NOT_CONFIGURED state with workspaceId-scoped links (P1-7)", async () => {
    mocks.getModelConfigs.mockResolvedValue({ configs: [], effective: null });

    renderPanel({ kind: "global" });

    const guide = await screen.findByTestId("chat-model-not-configured");
    expect(
      within(guide).getByRole("link", { name: "Personal AI Model" }),
    ).toHaveAttribute(
      "href",
      `/dashboard/settings/account/ai-models?workspaceId=${WORKSPACE_ID}`,
    );
    expect(
      within(guide).getByRole("link", { name: "Workspace AI Model" }),
    ).toHaveAttribute(
      "href",
      `/dashboard/settings/workspace/ai-models?workspaceId=${WORKSPACE_ID}`,
    );
  });

  it("loads paginated messages with useInfiniteQuery and guards scope switches against stale createSession races (P1-3, P1-4)", async () => {
    const page1Msg: ChatMessage = {
      messageId: "m-1",
      sessionId: GLOBAL_SESSION.sessionId,
      seq: 1,
      role: "user",
      clientMessageId: "cm-1",
      content: "Page 1 prompt",
      status: "completed",
      toolResults: null,
      contextTruncation: null,
      errorCode: null,
      errorMessage: null,
      createdAt: "2026-12-05T10:00:00.000Z",
      proposals: [],
    };
    const page2Msg: ChatMessage = {
      messageId: "m-51",
      sessionId: GLOBAL_SESSION.sessionId,
      seq: 51,
      role: "assistant",
      clientMessageId: null,
      content: "Page 2 reply",
      status: "completed",
      toolResults: null,
      contextTruncation: null,
      errorCode: null,
      errorMessage: null,
      createdAt: "2026-12-05T10:01:00.000Z",
      proposals: [],
    };
    mocks.getChatMessages.mockImplementation(
      async (_ws: string, _sid: string, opts?: { cursor?: number }) => {
        if ((opts?.cursor ?? 0) === 0) {
          return { messages: [page1Msg], nextCursor: 50 };
        }
        return { messages: [page2Msg], nextCursor: null };
      },
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Page 1 prompt")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Load newer messages" }),
    );
    expect(await screen.findByText("Page 2 reply")).toBeInTheDocument();

    // Now test stale createSession race across scope switch:
    let resolveCreate: ((session: ChatSession) => void) | null = null;
    mocks.createChatSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    // Switch to a task scope with no existing session and click Send
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-race-a",
          }}
        />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Race prompt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(resolveCreate).not.toBeNull());

    // Switch to another task scope BEFORE old createSession resolves
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-race-b",
          }}
        />
      </QueryClientProvider>,
    );

    // Composer in new scope MUST NOT be stuck disabled
    expect(screen.getByLabelText("Message Enoia")).toBeEnabled();

    // Old createSession resolves now -> MUST NOT overwrite active session in task-race-b
    await act(async () => {
      resolveCreate?.({
        sessionId: "sess-stale-race",
        workspaceId: WORKSPACE_ID,
        createdBy: "user-1",
        scopeKind: "task",
        projectId: "proj-1",
        taskId: "task-race-a",
        title: "Race prompt",
        createdAt: "2026-12-05T11:00:00.000Z",
        updatedAt: "2026-12-05T11:00:00.000Z",
      });
    });

    expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
      "New chat",
    );
  });

  it("displays scope mismatch bar when viewing another scope session and switches back cleanly (P1-3)", async () => {
    renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.click(screen.getByTestId("chat-session-switcher"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Project planning" }),
    );

    // Header badge shows the active session's actual scope ("Project · proj-1") + mismatch notice
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Project · proj-1",
    );
    const mismatch = screen.getByTestId("chat-scope-mismatch-banner");
    expect(mismatch).toHaveTextContent("Viewing Project · proj-1 session");

    fireEvent.click(
      within(mismatch).getByRole("button", { name: /Switch to Workspace/i }),
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Workspace",
    );
    expect(
      screen.queryByTestId("chat-scope-mismatch-banner"),
    ).not.toBeInTheDocument();
  });

  it("recovers disconnected turns with SAME clientMessageId across dock collapse/reopen and recovers aborted/orphaned streaming turns (P1-5)", async () => {
    const fetchMock = vi
      .fn()
      // First call: emits partial delta then drops stream before done/error
      .mockResolvedValueOnce(
        makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Partial chunk..." })}\n\n`,
        ]),
      )
      // Second call (replay after reopen): emits complete text + done
      .mockResolvedValueOnce(
        makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Full replayed response." })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\n\n`,
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatDock workspaceId={WORKSPACE_ID} defaultOpen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Generate sprint plan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(
      await screen.findByTestId("chat-disconnected-banner"),
    ).toBeInTheDocument();

    const firstBody = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
    ) as { clientMessageId: string; text: string };

    // Collapse dock and reopen -> replay recovery banner MUST still be present!
    fireEvent.click(
      screen.getByRole("button", { name: "Close Enoia chat panel" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("enoia-chat-panel")).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("enoia-chat-toggle"));
    const reopenedBanner = await screen.findByTestId(
      "chat-disconnected-banner",
    );

    fireEvent.click(
      within(reopenedBanner).getByRole("button", {
        name: /Reconnect & replay/i,
      }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const replayBody = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    ) as { clientMessageId: string; text: string };
    expect(replayBody.clientMessageId).toBe(firstBody.clientMessageId);
    expect(
      await screen.findByText("Full replayed response."),
    ).toBeInTheDocument();
  });

  it("handles Cmd/Ctrl+Shift+O safely (ignoring editable fields and repeat) and provides modal dialog a11y on narrow viewports (P1-9)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 1023px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <input aria-label="External input" />
        <EnoiaChatDock workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );

    const externalInput = screen.getByLabelText("External input");
    externalInput.focus();

    // Shortcut MUST be ignored when focus is inside an editable input
    fireEvent.keyDown(externalInput, {
      key: "O",
      metaKey: true,
      shiftKey: true,
    });
    expect(screen.queryByTestId("enoia-chat-panel")).not.toBeInTheDocument();

    // Old Ctrl+J MUST NOT toggle the dock
    externalInput.blur();
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });
    expect(screen.queryByTestId("enoia-chat-panel")).not.toBeInTheDocument();

    // Key repeat MUST be ignored
    fireEvent.keyDown(window, {
      key: "O",
      ctrlKey: true,
      shiftKey: true,
      repeat: true,
    });
    expect(screen.queryByTestId("enoia-chat-panel")).not.toBeInTheDocument();

    // Valid Cmd/Ctrl+Shift+O opens narrow-screen modal drawer with role="dialog" aria-modal="true"
    fireEvent.keyDown(window, { key: "O", metaKey: true, shiftKey: true });
    const dialog = await screen.findByRole("dialog", {
      name: "Enoia chat panel",
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    // Pressing Escape closes the narrow drawer and restores focus to launcher button
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("enoia-chat-toggle")).toHaveFocus();
  });

  it("recovers orphaned persisted streaming messages and aborted turns with Retry / Replay controls (P1-5)", async () => {
    mocks.getChatMessages.mockResolvedValue({
      messages: [
        {
          messageId: "u-stale",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 1,
          role: "user",
          clientMessageId: "cm-stale-1",
          content: "Inspect backlog",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-05T10:00:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-stale",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 2,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "streaming",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-05T10:00:01.000Z",
          proposals: [],
        },
        {
          messageId: "u-abort",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 3,
          role: "user",
          clientMessageId: "cm-abort-2",
          content: "Draft RFC",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-05T10:02:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-abort",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 4,
          role: "assistant",
          clientMessageId: null,
          content: "Partial draft...",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "CHAT_ABORTED",
          errorMessage: "Aborted",
          createdAt: "2026-12-05T10:02:01.000Z",
          proposals: [],
        },
      ],
      nextCursor: null,
    });

    renderPanel({ kind: "global" });

    const staleBanner = await screen.findByTestId(
      "chat-stale-streaming-banner",
    );
    expect(
      within(staleBanner).getByRole("button", { name: /Reconnect & replay/i }),
    ).toBeEnabled();

    const abortedBanner = screen.getByTestId("chat-aborted-banner");
    expect(
      within(abortedBanner).getByRole("button", { name: "Retry" }),
    ).toBeEnabled();
    expect(
      within(abortedBanner).getByRole("button", {
        name: /Reconnect & replay/i,
      }),
    ).toBeEnabled();
  });

  it("isolates composer drafts per scope, distinguishes Task A vs Task B, and pins active session across background refetches (P1-3, P1-4)", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const newerGlobalSession: ChatSession = {
      ...GLOBAL_SESSION,
      sessionId: "sess-global-newer",
      title: "Newer background session",
      updatedAt: "2026-12-05T12:00:00.000Z",
    };

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    // Background refetch brings a newer global session AND pushes pinned session out of top-100 ->
    // pinned active session MUST NOT jump! (P1-3)
    mocks.getChatSessions.mockResolvedValue([
      newerGlobalSession,
      PROJECT_SESSION,
    ]);
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["chat", WORKSPACE_ID, "sessions"],
      });
    });
    expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
      "Workspace overview",
    );
    expect(mocks.getChatMessages).not.toHaveBeenCalledWith(
      WORKSPACE_ID,
      newerGlobalSession.sessionId,
      expect.anything(),
    );

    // P1-4: Workspace-scoped drafts never leak from Workspace A to Workspace B
    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Workspace A secret draft" },
    });
    expect(screen.getByLabelText("Message Enoia")).toHaveValue(
      "Workspace A secret draft",
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId="ws-chat-2"
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Message Enoia")).toHaveValue("");
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Message Enoia")).toHaveValue(
      "Workspace A secret draft",
    );

    // P1-4: Identical project names & shared-prefix long task IDs stay unmistakably distinct
    queryClient.setQueryData(
      ["projects", WORKSPACE_ID],
      [
        { id: "proj-same-1", name: "Shared Service" },
        { id: "proj-same-2", name: "Shared Service" },
      ],
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "project", projectId: "proj-same-1" }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Project · Shared Service (#proj-same-1)",
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "project", projectId: "proj-same-2" }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Project · Shared Service (#proj-same-2)",
    );

    // Long shared-prefix task IDs stay distinct via start…end compact ID
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-shared-prefix-0001",
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Task · task-s…0001",
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-shared-prefix-0002",
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Task · task-s…0002",
    );

    // P1-4: Switch to Task A, type draft -> switch to Task B -> draft is isolated & badges distinguish Task A vs Task B
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-alpha",
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Task · task-alpha",
    );
    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Draft only for alpha" },
    });
    expect(screen.getByLabelText("Message Enoia")).toHaveValue(
      "Draft only for alpha",
    );

    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-beta",
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("chat-scope-badge")).toHaveTextContent(
      "Task · task-beta",
    );
    expect(screen.getByLabelText("Message Enoia")).toHaveValue("");

    // Switching back to Task A restores its draft
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-alpha",
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Message Enoia")).toHaveValue(
      "Draft only for alpha",
    );
  });

  it("preserves mid-stream unmount replay and reconciles local disconnected overlay once server completes (P1-5)", async () => {
    const readControl: { resolve: (() => void) | null } = { resolve: null };
    const hangingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Streaming..." })}\n\n`,
          ),
        );
      },
      pull() {
        return new Promise((resolve) => {
          readControl.resolve = resolve;
        });
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(hangingStream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const first = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Long running turn" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Streaming...")).toBeInTheDocument();

    const sentBody = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
    ) as { clientMessageId: string };

    // Unmount WHILE still streaming -> must save interrupted turn for replay
    first.unmount();
    readControl.resolve?.();

    // Reopen when server has NOT yet persisted completed turn -> disconnected replay banner appears
    const second = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{ kind: "global" }}
        />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByTestId("chat-disconnected-banner"),
    ).toBeInTheDocument();

    // Now server finishes persisting completed turn -> refetch reconciles & removes stale disconnected banner!
    mocks.getChatMessages.mockResolvedValue({
      messages: [
        {
          messageId: "u-done",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 1,
          role: "user",
          clientMessageId: sentBody.clientMessageId,
          content: "Long running turn",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-05T10:00:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-done",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 2,
          role: "assistant",
          clientMessageId: null,
          content: "Authoritative completed server answer.",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-05T10:00:05.000Z",
          proposals: [],
        },
      ],
      nextCursor: null,
    });

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["chat", WORKSPACE_ID, "messages", GLOBAL_SESSION.sessionId],
      });
    });

    expect(
      await screen.findByText("Authoritative completed server answer."),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("chat-disconnected-banner"),
    ).not.toBeInTheDocument();
    second.unmount();
  });

  it("restores focus to previously focused non-launcher element and keeps Tab inside open child portals on narrow viewports (P1-8)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 1023px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <button type="button" data-testid="board-trigger">
          Board action
        </button>
        <EnoiaChatDock workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );

    const boardButton = screen.getByTestId("board-trigger");
    boardButton.focus();
    expect(boardButton).toHaveFocus();

    // Open via shortcut from focused board button
    fireEvent.keyDown(window, { key: "O", metaKey: true, shiftKey: true });
    await screen.findByRole("dialog", { name: "Enoia chat panel" });

    // Open session switcher popover (child portal) and ensure Tab does not yank focus away
    fireEvent.click(screen.getByTestId("chat-session-switcher"));
    const newChatBtn = await screen.findByRole("button", {
      name: /New chat in current scope/i,
    });
    newChatBtn.focus();
    expect(newChatBtn).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab" });
    expect(newChatBtn).toHaveFocus();

    // Close popover first, then Escape closes drawer and restores focus to boardButton!
    fireEvent.click(
      screen.getByRole("button", { name: "Close Enoia chat panel" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Enoia chat panel" }),
      ).not.toBeInTheDocument(),
    );
    expect(boardButton).toHaveFocus();
  });

  it("auto-reconciles disconnected overlays via periodic polling without manual refresh (P1-5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          makeSseResponse([
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Partial before drop..." })}\n\n`,
          ]),
        );
      vi.stubGlobal("fetch", fetchMock);

      renderPanel({ kind: "global" });
      await waitFor(() =>
        expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
          "Workspace overview",
        ),
      );

      fireEvent.change(screen.getByLabelText("Message Enoia"), {
        target: { value: "Auto-reconcile me" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      expect(
        await screen.findByTestId("chat-disconnected-banner"),
      ).toBeInTheDocument();

      const sentBody = JSON.parse(
        String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
      ) as { clientMessageId: string };

      // Server finishes persisting the completed assistant response while panel stays open
      mocks.getChatMessages.mockResolvedValue({
        messages: [
          {
            messageId: "u-auto",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 1,
            role: "user",
            clientMessageId: sentBody.clientMessageId,
            content: "Auto-reconcile me",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-05T10:00:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-auto",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 2,
            role: "assistant",
            clientMessageId: null,
            content: "Completed via background poll.",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-05T10:00:03.000Z",
            proposals: [],
          },
        ],
        nextCursor: null,
      });

      // Advance fake timers past 2500ms refetchInterval -> auto-reconciles & clears stale banner!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2600);
      });

      expect(
        await screen.findByText("Completed via background poll."),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("chat-disconnected-banner"),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders Retry inside chat-model-config-error even when sessionsQuery also errors or cached messages exist (P1-6)", async () => {
    // Case 1: Simultaneous modelConfigs error + sessions error (no messages)
    mocks.getModelConfigs.mockRejectedValueOnce(
      new ChatApiError(503, "Master key missing", {
        code: "CHAT_KEY_UNAVAILABLE",
      }),
    );
    mocks.getChatSessions.mockRejectedValueOnce(
      new ChatApiError(500, "Sessions unavailable", {
        code: "INTERNAL_ERROR",
      }),
    );

    const first = renderPanel({ kind: "global" });
    const modelErr = await screen.findByTestId("chat-model-config-error");
    const sessionsErr = await screen.findByTestId("chat-sessions-error");
    expect(modelErr).toBeInTheDocument();
    expect(sessionsErr).toBeInTheDocument();

    mocks.getModelConfigs.mockResolvedValueOnce(DEFAULT_MODEL_RESPONSE);
    fireEvent.click(within(modelErr).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        screen.queryByTestId("chat-model-config-error"),
      ).not.toBeInTheDocument(),
    );
    // sessions error remains visible with its own Retry button
    expect(screen.getByTestId("chat-sessions-error")).toBeInTheDocument();
    first.unmount();

    // Case 2: Model config error + sessions error while cached messages exist
    const cachedMsg: ChatMessage = {
      messageId: "m-cached-1",
      sessionId: GLOBAL_SESSION.sessionId,
      seq: 1,
      role: "assistant",
      clientMessageId: null,
      content: "Cached conversation answer",
      status: "completed",
      toolResults: null,
      contextTruncation: null,
      errorCode: null,
      errorMessage: null,
      createdAt: "2026-12-05T10:00:00.000Z",
      proposals: [],
    };
    mocks.getChatMessages.mockResolvedValue({
      messages: [cachedMsg],
      nextCursor: null,
    });
    mocks.getChatSessions.mockResolvedValueOnce([GLOBAL_SESSION]);
    mocks.getModelConfigs.mockRejectedValueOnce(
      new ChatApiError(500, "Model config fetch failed", {
        code: "INTERNAL_ERROR",
      }),
    );

    const { queryClient } = renderPanel({ kind: "global" });
    expect(
      await screen.findByText("Cached conversation answer"),
    ).toBeInTheDocument();
    const inlineModelErr = screen.getByTestId("chat-model-config-error");
    expect(
      within(inlineModelErr).getByRole("button", { name: "Retry" }),
    ).toBeEnabled();

    // Now sessions refetch also fails -> BOTH inline error alerts remain visible with Retry buttons
    mocks.getChatSessions.mockRejectedValueOnce(
      new ChatApiError(500, "Sessions fetch failed", {
        code: "INTERNAL_ERROR",
      }),
    );
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["chat", WORKSPACE_ID, "sessions"],
      });
    });
    const bothModelErr = await screen.findByTestId("chat-model-config-error");
    const bothSessionsErr = await screen.findByTestId("chat-sessions-error");
    expect(
      within(bothModelErr).getByRole("button", { name: "Retry" }),
    ).toBeEnabled();
    expect(
      within(bothSessionsErr).getByRole("button", { name: "Retry" }),
    ).toBeEnabled();
  });

  it("reconciles disconnected overlay and stops polling when server persists a terminal failed assistant message (P1-5)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          makeSseResponse([
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Partial before server failure..." })}\n\n`,
          ]),
        );
      vi.stubGlobal("fetch", fetchMock);

      renderPanel({ kind: "global" });
      await waitFor(() =>
        expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
          "Workspace overview",
        ),
      );

      fireEvent.change(screen.getByLabelText("Message Enoia"), {
        target: { value: "Trigger terminal failure" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      expect(
        await screen.findByTestId("chat-disconnected-banner"),
      ).toBeInTheDocument();

      const sentBody = JSON.parse(
        String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
      ) as { clientMessageId: string };

      // Server finishes persisting a terminal FAILED assistant message
      mocks.getChatMessages.mockResolvedValue({
        messages: [
          {
            messageId: "u-fail",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 1,
            role: "user",
            clientMessageId: sentBody.clientMessageId,
            content: "Trigger terminal failure",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-05T10:00:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-fail",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 2,
            role: "assistant",
            clientMessageId: null,
            content: "",
            status: "failed",
            toolResults: null,
            contextTruncation: null,
            errorCode: "MODEL_TIMEOUT",
            errorMessage: "Model timed out",
            createdAt: "2026-12-05T10:00:03.000Z",
            proposals: [],
          },
        ],
        nextCursor: null,
      });

      // First poll picks up terminal failed message -> clears disconnected overlay
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2600);
      });

      await waitFor(() =>
        expect(
          screen.queryByTestId("chat-disconnected-banner"),
        ).not.toBeInTheDocument(),
      );
      expect(
        await screen.findByText(/model request timed out/i),
      ).toBeInTheDocument();

      // Polling MUST stop once reconciled: advancing another 6s triggers zero extra fetches
      const callsAfterReconcile = mocks.getChatMessages.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(mocks.getChatMessages.mock.calls.length).toBe(callsAfterReconcile);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders completed text truncation notice on live SSE and persisted reload, and sends continuation prompt only from the latest turn", async () => {
    let persisted: ChatMessage[] = [];
    let releasePersistedRefetch: (() => void) | null = null;
    let holdNextRefetch = false;
    mocks.getChatMessages.mockImplementation(async () => {
      if (holdNextRefetch) {
        holdNextRefetch = false;
        await new Promise<void>((resolve) => {
          releasePersistedRefetch = resolve;
        });
      }
      return {
        messages: persisted,
        nextCursor: null,
      };
    });

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          clientMessageId: string;
          text: string;
        };
        holdNextRefetch = true;
        persisted = [
          {
            messageId: "u-trunc-1",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 1,
            role: "user",
            clientMessageId: body.clientMessageId,
            content: body.text,
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:00:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-trunc-1",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 2,
            role: "assistant",
            clientMessageId: null,
            content: "First half of the architecture writeup.",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            outputTruncated: true,
            createdAt: "2026-12-08T10:00:02.000Z",
            proposals: [],
          },
        ];
        return makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({
            type: "delta",
            text: "First half of the architecture writeup.",
          })}\n\n`,
          `event: done\ndata: ${JSON.stringify({
            type: "done",
            source: "personal",
            outputTruncated: true,
          })}\n\n`,
        ]);
      })
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          clientMessageId: string;
          text: string;
        };
        persisted = [
          ...persisted,
          {
            messageId: "u-cont-2",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 3,
            role: "user",
            clientMessageId: body.clientMessageId,
            content: body.text,
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:01:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-cont-2",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 4,
            role: "assistant",
            clientMessageId: null,
            content: "Remaining conclusion of the writeup.",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:01:02.000Z",
            proposals: [],
          },
        ];
        return makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({
            type: "delta",
            text: "Remaining conclusion of the writeup.",
          })}\n\n`,
          `event: done\ndata: ${JSON.stringify({
            type: "done",
            source: "personal",
          })}\n\n`,
        ]);
      });
    vi.stubGlobal("fetch", fetchMock);

    renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Write a full design doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    // Phase 1: Live SSE `done` with `outputTruncated: true` while post-stream refetch is STILL pending
    // Composer, Send, and Continue MUST stay locked until post-stream refetch finishes!
    const liveBanner = await screen.findByTestId(
      "chat-output-truncated-banner",
    );
    expect(liveBanner).toHaveAttribute("role", "status");
    expect(liveBanner).toHaveTextContent(/reached the model's token limit/i);
    expect(
      screen.getByText("First half of the architecture writeup."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("chat-error-banner")).not.toBeInTheDocument();
    expect(
      within(liveBanner).getByTestId("chat-continue-output-button"),
    ).toBeDisabled();
    expect(screen.getByLabelText("Message Enoia")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    // Phase 2: Persisted `GET .../messages` resolves and reconciles -> notice & Continue unlock cleanly!
    await act(async () => {
      releasePersistedRefetch?.();
    });
    const persistedMsg = await screen.findByTestId(
      "chat-message-assistant-a-trunc-1",
    );
    expect(persistedMsg).toHaveTextContent(
      "First half of the architecture writeup.",
    );
    const persistedBanner = within(persistedMsg).getByTestId(
      "chat-output-truncated-banner",
    );
    const continueBtn = within(persistedBanner).getByTestId(
      "chat-continue-output-button",
    );
    await waitFor(() => expect(continueBtn).toBeEnabled());
    expect(screen.getByLabelText("Message Enoia")).toBeEnabled();

    // Phase 3: Double-clicking Continue only fires ONE continuation turn with clean localized prompt
    fireEvent.click(continueBtn);
    fireEvent.click(continueBtn);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const continueBody = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    ) as { text: string };
    expect(continueBody.text).toBe(
      "Please continue from where your previous reply stopped without repeating what you already wrote.",
    );

    const contMsg = await screen.findByTestId(
      "chat-message-assistant-a-cont-2",
    );
    expect(contMsg).toHaveTextContent("Remaining conclusion of the writeup.");
    expect(
      within(contMsg).queryByTestId("chat-output-truncated-banner"),
    ).not.toBeInTheDocument();

    // Older truncated turn keeps its subtle truncation notice, but NO Continue button!
    const olderMsg = screen.getByTestId("chat-message-assistant-a-trunc-1");
    expect(
      within(olderMsg).getByTestId("chat-output-truncated-banner"),
    ).toBeInTheDocument();
    expect(
      within(olderMsg).queryByTestId("chat-continue-output-button"),
    ).not.toBeInTheDocument();
  });

  it("propagates live SSE error diagnostics (detailCode & httpStatus) on PERSONAL_MODEL_ERROR before persisted reload", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeSseResponse([
        `event: error\ndata: ${JSON.stringify({
          type: "error",
          code: "PERSONAL_MODEL_ERROR",
          message: "Rate limit exceeded",
          reasonCode: "MODEL_RATE_LIMITED",
          httpStatus: 429,
          detailCode: "upstream_http_error",
        })}\n\n`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Trigger live personal 429" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    const callout = await screen.findByTestId("personal-model-error-callout");
    expect(callout).toHaveAttribute("data-reason-code", "MODEL_RATE_LIMITED");
    expect(callout).toHaveAttribute("data-detail-code", "upstream_http_error");
    expect(callout).toHaveTextContent("MODEL_RATE_LIMITED");
    expect(
      within(callout).getByTestId("chat-error-http-status"),
    ).toHaveTextContent("HTTP 429");
    expect(callout).toHaveTextContent(/rate-limited|quota/i);
    expect(callout.textContent).not.toMatch(/base url|api key/i);
  });

  it("renders accurate error diagnostics, ADR 0005 personal isolation, and sanitized HTTP status pills across live SSE and persisted reloads", async () => {
    mocks.getChatMessages.mockResolvedValue({
      messages: [
        {
          messageId: "u-pers-trunc",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 1,
          role: "user",
          clientMessageId: "cm-pers-trunc",
          content: "Create 20 tasks at once",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:00:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-pers-trunc",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 2,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "PERSONAL_MODEL_ERROR",
          errorMessage: "Personal model output truncated",
          reasonCode: "MODEL_OUTPUT_TRUNCATED",
          detailCode: "tool_call_truncated",
          createdAt: "2026-12-08T10:00:02.000Z",
          proposals: [],
        },
        {
          messageId: "u-pers-rate",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 3,
          role: "user",
          clientMessageId: "cm-pers-rate",
          content: "Check status",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:01:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-pers-rate",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 4,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "PERSONAL_MODEL_ERROR",
          errorMessage: "Rate limited",
          reasonCode: "MODEL_RATE_LIMITED",
          httpStatus: 429,
          detailCode: "upstream_http_error",
          createdAt: "2026-12-08T10:01:02.000Z",
          proposals: [],
        },
        {
          messageId: "u-team-auth",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 5,
          role: "user",
          clientMessageId: "cm-team-auth",
          content: "Team call",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:02:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-team-auth",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 6,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "MODEL_AUTH_FAILED",
          errorMessage: "Unauthorized",
          httpStatus: 401,
          detailCode: "upstream_http_error",
          createdAt: "2026-12-08T10:02:02.000Z",
          proposals: [],
        },
        {
          messageId: "u-team-cap",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 7,
          role: "user",
          clientMessageId: "cm-team-cap",
          content: "Huge text output",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:03:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-team-cap",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 8,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "MODEL_OUTPUT_TRUNCATED",
          errorMessage: "Output cap exceeded",
          httpStatus: 999,
          createdAt: "2026-12-08T10:03:02.000Z",
          proposals: [],
        },
      ],
      nextCursor: null,
    });

    renderPanel({ kind: "global" });

    // 1. Personal model + MODEL_OUTPUT_TRUNCATED + tool_call_truncated
    const personalTruncMsg = await screen.findByTestId(
      "chat-message-assistant-a-pers-trunc",
    );
    const personalTruncCard = within(personalTruncMsg).getByTestId(
      "personal-model-error-callout",
    );
    expect(personalTruncCard).toHaveTextContent("team quota was not used");
    expect(personalTruncCard).toHaveTextContent("MODEL_OUTPUT_TRUNCATED");
    expect(personalTruncCard).toHaveTextContent(/proposal or tool parameters/i);
    expect(personalTruncCard).toHaveTextContent(/safely discarded/i);
    expect(personalTruncCard.textContent).not.toMatch(/base url|api key/i);

    // 2. Personal model + MODEL_RATE_LIMITED + HTTP 429 pill
    const personalRateMsg = screen.getByTestId(
      "chat-message-assistant-a-pers-rate",
    );
    const personalRateCard = within(personalRateMsg).getByTestId(
      "personal-model-error-callout",
    );
    expect(personalRateCard).toHaveTextContent("MODEL_RATE_LIMITED");
    expect(
      within(personalRateCard).getByTestId("chat-error-http-status"),
    ).toHaveTextContent("HTTP 429");
    expect(personalRateCard).toHaveTextContent(/rate-limited|quota/i);

    // 3. Team model + MODEL_AUTH_FAILED + HTTP 401 pill
    const teamAuthMsg = screen.getByTestId(
      "chat-message-assistant-a-team-auth",
    );
    const teamAuthBanner = within(teamAuthMsg).getByTestId("chat-error-banner");
    expect(teamAuthBanner).toHaveTextContent("MODEL_AUTH_FAILED");
    expect(
      within(teamAuthBanner).getByTestId("chat-error-http-status"),
    ).toHaveTextContent("HTTP 401");
    expect(teamAuthBanner).toHaveTextContent(/authentication or permission/i);

    // 4. Team model + MODEL_OUTPUT_TRUNCATED (128 KiB cap, no detailCode) + invalid httpStatus 999 suppressed
    const teamCapMsg = screen.getByTestId("chat-message-assistant-a-team-cap");
    const teamCapBanner = within(teamCapMsg).getByTestId("chat-error-banner");
    expect(teamCapBanner).toHaveTextContent("MODEL_OUTPUT_TRUNCATED");
    expect(teamCapBanner).toHaveTextContent(/output size limit/i);
    expect(
      within(teamCapBanner).queryByTestId("chat-error-http-status"),
    ).not.toBeInTheDocument();
  });

  it("keeps chat header controls and long project scope strip cleanly separated without overlap at narrow widths", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const longProjectName =
      "My Very Long Cross-Functional Enterprise Platform Project";
    const longProjectId = "eu2fl6abcdef9876543210ojn";

    queryClient.setQueryData(
      ["projects", WORKSPACE_ID],
      [{ id: longProjectId, name: longProjectName }],
    );

    render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          onClose={() => {}}
          scopeOverride={{ kind: "project", projectId: longProjectId }}
        />
      </QueryClientProvider>,
    );

    const header = screen.getByTestId("chat-panel-header");
    const headerBar = within(header).getByTestId("chat-header-bar");
    const scopeStrip = within(header).getByTestId("chat-scope-strip");
    const scopeBadge = within(scopeStrip).getByTestId("chat-scope-badge");

    // Top header bar contains only identity + session switcher + close button (never the scope chip)
    expect(
      within(headerBar).getByTestId("chat-session-switcher"),
    ).toBeInTheDocument();
    expect(
      within(headerBar).getByRole("button", { name: "Close Enoia chat panel" }),
    ).toBeInTheDocument();
    expect(
      within(headerBar).queryByTestId("chat-scope-badge"),
    ).not.toBeInTheDocument();

    // Scope badge lives in its own full-width strip with shrinkable truncation classes and full untruncated tooltip
    expect(scopeBadge.className).toContain("min-w-0");
    expect(scopeBadge.className).toContain("max-w-full");
    expect(scopeBadge.className).toContain("overflow-hidden");
    expect(scopeBadge.className).toContain("shrink");
    expect(scopeBadge).toHaveAttribute(
      "title",
      `Project · ${longProjectName} (#${longProjectId})`,
    );
    expect(scopeBadge).toHaveTextContent(longProjectName);
    expect(scopeBadge).toHaveTextContent("(#eu2fl6…0ojn)");
  });

  it("keeps Send and Continue disabled during delayed post-stream refetch without dropping composer draft, then submits cleanly once unlocked", async () => {
    let persisted: ChatMessage[] = [];
    let releaseRefetch: (() => void) | null = null;
    let holdNextRefetch = false;
    mocks.getChatMessages.mockImplementation(async () => {
      if (holdNextRefetch) {
        holdNextRefetch = false;
        await new Promise<void>((resolve) => {
          releaseRefetch = resolve;
        });
      }
      return { messages: persisted, nextCursor: null };
    });

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          clientMessageId: string;
          text: string;
        };
        holdNextRefetch = true;
        persisted = [
          {
            messageId: "u-lock-1",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 1,
            role: "user",
            clientMessageId: body.clientMessageId,
            content: body.text,
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:00:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-lock-1",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 2,
            role: "assistant",
            clientMessageId: null,
            content: "Truncated first reply.",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            outputTruncated: true,
            createdAt: "2026-12-08T10:00:02.000Z",
            proposals: [],
          },
        ];
        return makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Truncated first reply." })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal", outputTruncated: true })}\n\n`,
        ]);
      })
      .mockResolvedValueOnce(
        makeSseResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Follow-up answer." })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\n\n`,
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );

    const composer = screen.getByLabelText("Message Enoia");
    const sendBtn = screen.getByRole("button", { name: "Send message" });

    fireEvent.change(composer, { target: { value: "Initial prompt" } });
    fireEvent.click(sendBtn);

    // Stream emits `done` with `outputTruncated: true`, while post-stream refetch is held pending
    const liveBanner = await screen.findByTestId(
      "chat-output-truncated-banner",
    );
    const liveContinueBtn = within(liveBanner).getByTestId(
      "chat-continue-output-button",
    );
    expect(liveContinueBtn).toBeDisabled();
    expect(composer).toBeDisabled();
    expect(sendBtn).toBeDisabled();

    // Even if a draft is entered/attempted via Enter while refetch lock is held, draft MUST NOT be cleared or dropped
    fireEvent.change(composer, { target: { value: "Do not drop this draft" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    fireEvent.click(liveContinueBtn);
    expect(composer).toHaveValue("Do not drop this draft");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Release post-stream refetch -> composer, Send, and Continue unlock immediately and preserved draft submits cleanly!
    await act(async () => {
      releaseRefetch?.();
    });
    await waitFor(() => expect(composer).toBeEnabled());
    expect(screen.getByTestId("chat-continue-output-button")).toBeEnabled();
    expect(composer).toHaveValue("Do not drop this draft");
    expect(sendBtn).toBeEnabled();

    fireEvent.click(sendBtn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    ) as { text: string };
    expect(secondBody.text).toBe("Do not drop this draft");
    expect(composer).toHaveValue("");
  });

  it("renders accurate CHAT_KEY_DECRYPT_FAILED guidance inside PersonalModelErrorCallout on live SSE and persisted reload", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeSseResponse([
        `event: error\ndata: ${JSON.stringify({
          type: "error",
          code: "PERSONAL_MODEL_ERROR",
          message: "Personal model key could not be decrypted",
          reasonCode: "CHAT_KEY_DECRYPT_FAILED",
        })}\n\n`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    // 1. Live SSE PERSONAL_MODEL_ERROR + CHAT_KEY_DECRYPT_FAILED
    const first = renderPanel({ kind: "global" });
    await waitFor(() =>
      expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
        "Workspace overview",
      ),
    );
    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Trigger live decrypt error" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    const liveCallout = await screen.findByTestId(
      "personal-model-error-callout",
    );
    expect(liveCallout).toHaveTextContent("team quota was not used");
    expect(liveCallout).toHaveTextContent("CHAT_KEY_DECRYPT_FAILED");
    expect(liveCallout).toHaveTextContent(/could not be decrypted/i);
    expect(liveCallout.textContent).not.toMatch(
      /base url|model name|provider status/i,
    );
    first.unmount();

    // 2. Persisted GET .../messages reload with PERSONAL_MODEL_ERROR + CHAT_KEY_DECRYPT_FAILED
    mocks.getChatMessages.mockResolvedValueOnce({
      messages: [
        {
          messageId: "u-decrypt-1",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 1,
          role: "user",
          clientMessageId: "cm-decrypt-1",
          content: "Reload decrypt error",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:00:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-decrypt-1",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 2,
          role: "assistant",
          clientMessageId: null,
          content: "",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "PERSONAL_MODEL_ERROR",
          errorMessage: "Could not decrypt key",
          reasonCode: "CHAT_KEY_DECRYPT_FAILED",
          createdAt: "2026-12-08T10:00:02.000Z",
          proposals: [],
        },
      ],
      nextCursor: null,
    });

    renderPanel({ kind: "global" });
    const persistedCallout = await screen.findByTestId(
      "personal-model-error-callout",
    );
    expect(persistedCallout).toHaveTextContent("team quota was not used");
    expect(persistedCallout).toHaveTextContent("CHAT_KEY_DECRYPT_FAILED");
    expect(persistedCallout).toHaveTextContent(/could not be decrypted/i);
    expect(persistedCallout.textContent).not.toMatch(
      /base url|model name|provider status/i,
    );
  });

  it("refetches messages instead of firing a blind POST when Continue target messageId is superseded", async () => {
    const truncatedPair: ChatMessage[] = [
      {
        messageId: "u-stale-cont-1",
        sessionId: GLOBAL_SESSION.sessionId,
        seq: 1,
        role: "user",
        clientMessageId: "cm-stale-cont-1",
        content: "Long reply",
        status: "completed",
        toolResults: null,
        contextTruncation: null,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-12-08T10:00:00.000Z",
        proposals: [],
      },
      {
        messageId: "a-stale-cont-1",
        sessionId: GLOBAL_SESSION.sessionId,
        seq: 2,
        role: "assistant",
        clientMessageId: null,
        content: "Truncated text",
        status: "completed",
        toolResults: null,
        contextTruncation: null,
        errorCode: null,
        errorMessage: null,
        outputTruncated: true,
        createdAt: "2026-12-08T10:00:02.000Z",
        proposals: [],
      },
    ];
    const supersededMessages: ChatMessage[] = [
      ...truncatedPair,
      {
        messageId: "u-stale-cont-2",
        sessionId: GLOBAL_SESSION.sessionId,
        seq: 3,
        role: "user",
        clientMessageId: "cm-stale-cont-2",
        content: "Newer turn from another tab",
        status: "completed",
        toolResults: null,
        contextTruncation: null,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-12-08T10:01:00.000Z",
        proposals: [],
      },
      {
        messageId: "a-stale-cont-2",
        sessionId: GLOBAL_SESSION.sessionId,
        seq: 4,
        role: "assistant",
        clientMessageId: null,
        content: "Already continued elsewhere",
        status: "completed",
        toolResults: null,
        contextTruncation: null,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-12-08T10:01:02.000Z",
        proposals: [],
      },
    ];

    mocks.getChatMessages
      .mockResolvedValueOnce({ messages: truncatedPair, nextCursor: null })
      .mockResolvedValue({ messages: supersededMessages, nextCursor: null });

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { queryClient } = renderPanel({ kind: "global" });
    const continueBtn = await screen.findByTestId(
      "chat-continue-output-button",
    );
    expect(continueBtn).toBeEnabled();

    const callsBeforeClick = mocks.getChatMessages.mock.calls.length;

    // Simulate cache superseding `a-stale-cont-1` before the stale button click executes
    queryClient.setQueryData(
      ["chat", WORKSPACE_ID, "messages", GLOBAL_SESSION.sessionId],
      {
        pages: [{ messages: supersededMessages, nextCursor: null }],
        pageParams: [0],
      },
    );
    fireEvent.click(continueBtn);

    await waitFor(() =>
      expect(mocks.getChatMessages.mock.calls.length).toBeGreaterThan(
        callsBeforeClick,
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Already continued elsewhere"),
    ).toBeInTheDocument();
  });

  it("preserves composer draft when createSession rejects or scope switches mid-creation without firing POST /messages (P0-1)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1. createSession rejects -> draft stays intact & zero message POST fires
    mocks.createChatSession.mockRejectedValueOnce(
      new ChatApiError(500, "Session creation failed", {
        code: "INTERNAL_ERROR",
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-draft-fail",
          }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Message Enoia")).toBeEnabled(),
    );

    const composer = screen.getByLabelText("Message Enoia");
    fireEvent.change(composer, {
      target: { value: "Keep this draft if session fails" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() =>
      expect(mocks.createChatSession).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(composer).toBeEnabled());
    expect(composer).toHaveValue("Keep this draft if session fails");
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Scope switches while createSession is in-flight -> draft preserved on original scope & zero message POST fires
    let resolveCreate: ((session: ChatSession) => void) | null = null;
    mocks.createChatSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-draft-switch-a",
          }}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("Message Enoia"), {
      target: { value: "Draft kept across scope switch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(resolveCreate).not.toBeNull());

    // Switch to another scope while createSession is still pending
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-draft-switch-b",
          }}
        />
      </QueryClientProvider>,
    );

    await act(async () => {
      resolveCreate?.({
        sessionId: "sess-abandoned-create",
        workspaceId: WORKSPACE_ID,
        createdBy: "user-1",
        scopeKind: "task",
        projectId: "proj-1",
        taskId: "task-draft-switch-a",
        title: "Draft kept across scope switch",
        createdAt: "2026-12-08T10:00:00.000Z",
        updatedAt: "2026-12-08T10:00:00.000Z",
      });
    });

    // Return to scope A -> original draft is still preserved and zero message POST happened
    rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaChatPanel
          workspaceId={WORKSPACE_ID}
          scopeOverride={{
            kind: "task",
            projectId: "proj-1",
            taskId: "task-draft-switch-a",
          }}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText("Message Enoia")).toHaveValue(
      "Draft kept across scope switch",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never deadlocks composer when post-stream sessions or messages refetch hangs, and guards stale live-assistant Continue targets (P0-2, P1)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // 1. Hanging sessions refetch MUST NOT block unlock once messages refetch resolves
      mocks.getChatSessions
        .mockResolvedValueOnce([GLOBAL_SESSION])
        .mockImplementationOnce(() => new Promise(() => {}));
      mocks.getChatMessages.mockResolvedValueOnce({
        messages: [],
        nextCursor: null,
      });

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          makeSseResponse([
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Done despite hanging sessions." })}\n\n`,
            `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\n\n`,
          ]),
        )
        .mockResolvedValueOnce(
          makeSseResponse([
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Live truncated reply." })}\n\n`,
            `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal", outputTruncated: true })}\n\n`,
          ]),
        );
      vi.stubGlobal("fetch", fetchMock);

      const { queryClient } = renderPanel({ kind: "global" });
      await waitFor(() =>
        expect(screen.getByTestId("chat-session-switcher")).toHaveTextContent(
          "Workspace overview",
        ),
      );

      // First turn: sessions invalidation hangs forever, messages resolves immediately -> composer unlocks promptly!
      mocks.getChatMessages.mockResolvedValueOnce({
        messages: [],
        nextCursor: null,
      });
      fireEvent.change(screen.getByLabelText("Message Enoia"), {
        target: { value: "First turn" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByLabelText("Message Enoia")).toBeEnabled(),
      );

      // 2. Second turn: messages refetch hangs forever -> stays locked before timeout, then unlocks cleanly at timeout!
      mocks.getChatMessages.mockImplementationOnce(() => new Promise(() => {}));
      fireEvent.change(screen.getByLabelText("Message Enoia"), {
        target: { value: "Second turn with hanging messages refetch" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));

      const liveBanner = await screen.findByTestId(
        "chat-output-truncated-banner",
      );
      const liveContinueBtn = within(liveBanner).getByTestId(
        "chat-continue-output-button",
      );
      expect(liveContinueBtn).toBeDisabled();
      expect(screen.getByLabelText("Message Enoia")).toBeDisabled();

      // Advance past reconcile timeout -> composer & Continue unlock cleanly without permanent deadlock!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          POST_STREAM_RECONCILE_TIMEOUT_MS + 50,
        );
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Message Enoia")).toBeEnabled(),
      );
      expect(liveContinueBtn).toBeEnabled();

      // 3. Stale `live-assistant-*` guard: cache receives a newer persisted message (seq > baselineSeq)
      //    -> clicking Continue on the stale live turn refetches instead of firing a blind POST!
      mocks.getChatMessages.mockResolvedValue({
        messages: [
          {
            messageId: "u-other-tab",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 1,
            role: "user",
            clientMessageId: "cm-other-tab",
            content: "Other tab prompt",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:05:00.000Z",
            proposals: [],
          },
          {
            messageId: "a-other-tab",
            sessionId: GLOBAL_SESSION.sessionId,
            seq: 2,
            role: "assistant",
            clientMessageId: null,
            content: "Other tab completed reply",
            status: "completed",
            toolResults: null,
            contextTruncation: null,
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-08T10:05:02.000Z",
            proposals: [],
          },
        ],
        nextCursor: null,
      });

      const msgCallsBeforeLiveContinue =
        mocks.getChatMessages.mock.calls.length;
      queryClient.setQueryData(
        ["chat", WORKSPACE_ID, "messages", GLOBAL_SESSION.sessionId],
        {
          pages: [
            {
              messages: [
                {
                  messageId: "a-other-tab",
                  sessionId: GLOBAL_SESSION.sessionId,
                  seq: 2,
                  role: "assistant",
                  clientMessageId: null,
                  content: "Other tab completed reply",
                  status: "completed",
                  toolResults: null,
                  contextTruncation: null,
                  errorCode: null,
                  errorMessage: null,
                  createdAt: "2026-12-08T10:05:02.000Z",
                  proposals: [],
                },
              ],
              nextCursor: null,
            },
          ],
          pageParams: [0],
        },
      );

      fireEvent.click(liveContinueBtn);

      await waitFor(() =>
        expect(mocks.getChatMessages.mock.calls.length).toBeGreaterThan(
          msgCallsBeforeLiveContinue,
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gates fresh Retry on isComposerBlocked while keeping Reconnect & replay independent", async () => {
    mocks.getModelConfigs.mockRejectedValueOnce(
      new ChatApiError(503, "Master key unavailable", {
        code: "CHAT_KEY_UNAVAILABLE",
      }),
    );
    mocks.getChatMessages.mockResolvedValueOnce({
      messages: [
        {
          messageId: "u-gate-1",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 1,
          role: "user",
          clientMessageId: "cm-gate-1",
          content: "Prompt with aborted reply",
          status: "completed",
          toolResults: null,
          contextTruncation: null,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-08T10:00:00.000Z",
          proposals: [],
        },
        {
          messageId: "a-gate-1",
          sessionId: GLOBAL_SESSION.sessionId,
          seq: 2,
          role: "assistant",
          clientMessageId: null,
          content: "Partial...",
          status: "failed",
          toolResults: null,
          contextTruncation: null,
          errorCode: "CHAT_ABORTED",
          errorMessage: "Aborted",
          createdAt: "2026-12-08T10:00:02.000Z",
          proposals: [],
        },
      ],
      nextCursor: null,
    });

    renderPanel({ kind: "global" });

    const abortedBanner = await screen.findByTestId("chat-aborted-banner");
    expect(
      within(abortedBanner).getByRole("button", { name: "Retry" }),
    ).toBeDisabled();
    expect(
      within(abortedBanner).getByRole("button", {
        name: /Reconnect & replay/i,
      }),
    ).toBeEnabled();
  });
});
