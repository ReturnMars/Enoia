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
import CreateProjectModal from "@/components/shared/modals/create-project-modal";
import { streamChatMessage } from "@/fetchers/chat/stream-chat-message";
import type { ChatSseEvent } from "@/types/chat";
import type {
  V2BackendProfile,
  V2GraphNode,
  V2InboxAction,
  V2InboxDTO,
  V2LibraryDocumentDetail,
  V2LibraryDocumentListItem,
  V2Role,
  V2WorkflowRevisionDetail,
  V2WorkflowRevisionSummary,
} from "@/types/v2";
import { V2BackendsGovernancePage } from "./v2-backends-governance-page";
import { V2DecisionsInboxPage } from "./v2-decisions-inbox-page";
import { V2LibrariesWorkbenchPage } from "./v2-libraries-workbench-page";
import { V2RolesGovernancePage } from "./v2-roles-governance-page";
import { V2StewardActionCard } from "./v2-steward-action-card";
import { V2TaskDeliverySection } from "./v2-task-delivery-section";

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
  navigate: vi.fn(),
  legacyCreateProject: vi.fn(),
  legacyCreateProjectArgs: [] as Array<Record<string, unknown>>,
  projectsList: [
    {
      id: "proj-1",
      name: "Checkout Initiative",
      slug: "CHK",
      icon: "Layout",
      statistics: { completionPercentage: 50, totalTasks: 2 },
    },
  ],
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
  useNavigate: () => mocks.navigate,
  useRouter: () => ({
    preloadRoute: vi.fn(),
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      resolveTranslation(key, options),
    i18n: { language: "en-US" },
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/hooks/queries/project/use-get-projects", () => ({
  default: () => ({ data: mocks.projectsList, isLoading: false }),
}));

vi.mock("@/hooks/mutations/project/use-create-project", () => ({
  default: (params: Record<string, unknown>) => ({
    mutateAsync: (...args: unknown[]) => {
      mocks.legacyCreateProjectArgs.push(params);
      return mocks.legacyCreateProject(...args);
    },
    isPending: false,
  }),
}));

vi.mock("@/hooks/queries/workspace/use-active-workspace", () => ({
  default: () => ({
    data: { id: "ws-1", name: "Enoia Team", slug: "enoia-team" },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/chat/use-model-configs", () => ({
  default: () => ({
    data: {
      teamConfigs: [
        {
          id: "cfg-1",
          name: "Team Claude Sonnet",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          scope: "workspace",
        },
      ],
      personalConfigs: [],
    },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/runtime/use-get-runtimes", () => ({
  default: () => ({
    data: [
      {
        id: "node-1",
        name: "Mac Studio Runner",
        status: "online",
        visibility: "workspace",
      },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/components/runtime/execution/task-execution-panel", () => ({
  TaskExecutionPanel: ({
    taskId,
  }: {
    workspaceId: string;
    projectId: string;
    taskId: string;
  }) => (
    <div data-testid="legacy-task-execution-panel">
      Legacy Execution Panel for {taskId}
    </div>
  ),
}));

vi.mock("@/components/v2/v2-delivery-report-panel", () => ({
  V2DeliveryReportPanel: ({ taskId }: { taskId: string }) => (
    <div data-testid="mocked-v2-delivery-report-panel">
      V2 Delivery Report Panel for {taskId}
    </div>
  ),
}));

const BASE_NOW_MS = Date.now();
const relIso = (offsetMin: number) =>
  new Date(BASE_NOW_MS + offsetMin * 60_000).toISOString();

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeAction(overrides: Partial<V2InboxAction> = {}): V2InboxAction {
  return {
    id: "act-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    sessionId: null,
    initiatorUserId: "user-1",
    initiatorAuthKind: "human_interactive",
    idempotencyKey: "idem-1",
    command: "task.delivery.start",
    policyTier: "ask",
    policyVersion: 1,
    canonicalPayload: {},
    payloadHash: "abc123",
    targetFingerprint: "task:t-1",
    previewSummary: {
      title: "Start Checkout PRD Delivery",
      objective: "Produce and independently review Checkout PRD.",
      dataBoundary: "org_approved_cloud",
      billingKind: "workspace",
    },
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    expiresAt: relIso(60),
    resolutionNote: null,
    createdAt: relIso(-30),
    updatedAt: relIso(-30),
    canConfirm: true,
    canCancel: true,
    blockedReason: null,
    ...overrides,
  };
}

function makeGraphNode(
  key: string,
  kind: V2GraphNode["kind"],
  owner: V2GraphNode["owner"],
): V2GraphNode {
  return {
    key,
    kind,
    owner,
    inputs: [],
    outputs: [],
    requiredCapabilities: ["doc_read"],
    entryGates: [],
    exitGates: [],
    timeoutSec: 300,
    maxReworkRounds: 2,
  };
}

function renderWithQuery(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("V2DecisionsInboxPage", () => {
  it("renders inbox counts, confirms and cancels pending actions with {} JSON POST, expands historical status badges, and lists waiting acceptance and blocked alerts", async () => {
    const inboxData: V2InboxDTO = {
      counts: {
        pendingActions: 2,
        waitingAcceptance: 1,
        blocked: 1,
        total: 4,
      },
      pendingActions: [
        makeAction({ id: "act-1" }),
        makeAction({
          id: "act-2",
          command: "task.delivery.switch_backend",
          previewSummary: {
            title: "Switch backend to local ACP",
            dataBoundary: "local_only",
            billingKind: "personal",
          },
        }),
      ],
      recentActions: [
        makeAction({ id: "act-hist-1", status: "confirmed" }),
        makeAction({ id: "act-hist-2", status: "expired" }),
        makeAction({ id: "act-hist-3", status: "conflict" }),
        makeAction({ id: "act-hist-4", status: "superseded" }),
      ],
      waitingAcceptance: [
        {
          taskId: "task-accept-1",
          title: "Billing Invoice PRD",
          projectId: "proj-1",
          instanceId: "inst-1",
          stage: "waiting_acceptance",
          disposition: "normal",
          dispositionReason: null,
          statusRevision: 4,
          currentCandidateRevisionId: "rev-2",
          latestBackend: {
            kind: "direct_llm_api",
            model: "claude-sonnet-4-5",
            dataBoundary: "org_approved_cloud",
          },
          latestReview: "approve",
        },
      ],
      blockedAlerts: [
        {
          taskId: "task-blocked-1",
          title: "Search Ranking PRD",
          projectId: "proj-1",
          instanceId: "inst-2",
          stage: "in_progress",
          disposition: "blocked",
          dispositionReason: "RUNNER_OFFLINE",
          statusRevision: 3,
          currentCandidateRevisionId: null,
          latestBackend: {
            kind: "acp_runtime",
            model: "claude-sonnet-4-5",
            dataBoundary: "local_only",
          },
          latestReview: null,
        },
      ],
    };

    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/workspaces/ws-1/inbox")) {
          return makeJsonResponse(inboxData);
        }
        if (url.includes("/actions/act-1/confirm")) {
          return makeJsonResponse({
            status: "confirmed",
            action: makeAction({ id: "act-1", status: "confirmed" }),
            receipt: {
              id: "rcpt-1",
              command: "task.delivery.start",
              resultRef: { taskId: "task-new-1" },
              committedAt: relIso(-5),
            },
          });
        }
        if (url.includes("/actions/act-2/cancel")) {
          return makeJsonResponse({
            status: "cancelled",
            action: makeAction({ id: "act-2", status: "cancelled" }),
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<V2DecisionsInboxPage workspaceId="ws-1" />);

    expect(
      await screen.findByTestId("v2-inbox-pending-action-act-1"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("v2-inbox-count-pending")).toHaveTextContent("2");
    expect(screen.getByTestId("v2-inbox-count-acceptance")).toHaveTextContent(
      "1",
    );
    expect(screen.getByTestId("v2-inbox-count-blocked")).toHaveTextContent("1");

    // Waiting acceptance & blocked alert cards rendered
    expect(
      screen.getByTestId("v2-inbox-acceptance-task-accept-1"),
    ).toHaveTextContent("Billing Invoice PRD");
    expect(
      screen.getByTestId("v2-inbox-blocked-task-blocked-1"),
    ).toHaveTextContent("Search Ranking PRD");

    // Inline Confirm sends POST {} with application/json
    fireEvent.click(screen.getByTestId("v2-inbox-confirm-act-1"));
    await waitFor(() => {
      const confirmCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes("/api/enoia/v2/actions/act-1/confirm"),
      );
      expect(confirmCall).toBeDefined();
      const init = confirmCall?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
        "application/json",
      );
      expect(init.body).toBe("{}");
    });

    // Inline Cancel sends POST {} with application/json
    fireEvent.click(screen.getByTestId("v2-inbox-cancel-act-2"));
    await waitFor(() => {
      const cancelCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes("/api/enoia/v2/actions/act-2/cancel"),
      );
      expect(cancelCall).toBeDefined();
      const init = cancelCall?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.body).toBe("{}");
    });

    // Expand recent history -> verify distinct status badges
    fireEvent.click(screen.getByTestId("v2-inbox-recent-toggle"));
    expect(await screen.findByText("Confirmed")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("Conflict")).toBeInTheDocument();
    expect(screen.getByText("Superseded")).toBeInTheDocument();
  });
});

describe("Global Steward v2_pending_action SSE & Card", () => {
  it("parses SSE event: action with kind v2_pending_action in streamChatMessage", async () => {
    const encoder = new TextEncoder();
    const ssePayload =
      `event: action\ndata: ${JSON.stringify({
        kind: "v2_pending_action",
        actionId: "act-steward-99",
        reviewUrl: "/inbox/actions/act-steward-99",
        previewSummary: {
          title: "Start Auth PRD",
          dataBoundary: "org_approved_cloud",
          billingKind: "workspace",
        },
        status: "pending",
        expiresAt: relIso(60),
      })}\n\n` +
      `event: done\ndata: ${JSON.stringify({ type: "done", source: "team" })}\n\n`;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const events: ChatSseEvent[] = [];
    const outcome = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "msg-1", text: "Start an auth PRD delivery" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(outcome).toEqual({ outcome: "done", source: "team" });
    expect(events).toEqual([
      {
        type: "action",
        action: {
          kind: "v2_pending_action",
          actionId: "act-steward-99",
          reviewUrl: "/inbox/actions/act-steward-99",
          previewSummary: {
            title: "Start Auth PRD",
            dataBoundary: "org_approved_cloud",
            billingKind: "workspace",
          },
          status: "pending",
          expiresAt: relIso(60),
        },
      },
      { type: "done", source: "team" },
    ]);
  });

  it("renders V2StewardActionCard, confirms via POST {}, and reveals direct link to created delivery task", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/workspaces/ws-1/actions/act-steward-99")) {
          return makeJsonResponse({
            action: makeAction({
              id: "act-steward-99",
              command: "task.delivery.start",
              status: "pending",
              previewSummary: {
                title: "Start Auth PRD",
                dataBoundary: "org_approved_cloud",
                billingKind: "workspace",
              },
            }),
            canConfirm: true,
            canCancel: true,
            blockedReason: null,
            receipt: null,
          });
        }
        if (url.includes("/actions/act-steward-99/confirm")) {
          return makeJsonResponse({
            status: "confirmed",
            action: makeAction({ id: "act-steward-99", status: "confirmed" }),
            receipt: {
              id: "rcpt-99",
              command: "task.delivery.start",
              resultRef: { taskId: "task-created-99" },
              committedAt: relIso(-1),
            },
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2StewardActionCard
        workspaceId="ws-1"
        card={{
          kind: "v2_pending_action",
          actionId: "act-steward-99",
          reviewUrl: "/inbox/actions/act-steward-99",
          previewSummary: {
            title: "Start Auth PRD",
            dataBoundary: "org_approved_cloud",
            billingKind: "workspace",
          },
          status: "pending",
          expiresAt: relIso(60),
        }}
      />,
    );

    expect(
      screen.getByTestId("v2-steward-action-card-act-steward-99"),
    ).toBeInTheDocument();
    expect(screen.getByText("Start Auth PRD")).toBeInTheDocument();

    const confirmBtn = screen.getByTestId("v2-steward-confirm-act-steward-99");
    await waitFor(() => expect(confirmBtn).not.toBeDisabled());
    fireEvent.click(confirmBtn);

    const taskLinkBanner = await screen.findByTestId(
      "v2-steward-action-task-link-act-steward-99",
    );
    expect(within(taskLinkBanner).getByRole("link")).toHaveAttribute(
      "href",
      expect.stringContaining("/dashboard/workspace/ws-1/deliveries"),
    );

    const confirmCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes("/api/enoia/v2/actions/act-steward-99/confirm"),
    );
    expect(confirmCall?.[1]?.body).toBe("{}");
  });
});

describe("Three Libraries, Roles, and Backends Governance Views", () => {
  it("renders Process Library documents, immutable revisions, and published workflow head/tail human gates", async () => {
    const docListItem: V2LibraryDocumentListItem = {
      id: "doc-proc-1",
      workspaceId: "ws-1",
      artifactId: "art-proc-1",
      projectId: null,
      libraryKind: "process",
      authority: "platform",
      scope: "workspace",
      title: "PRD Delivery Standard Process",
      lifecycleState: "published",
      verifiedAt: relIso(-120),
      verifiedBy: "user-1",
      publishedRevisionId: "lrev-1",
      mirrorStatus: "none",
      createdBy: "user-1",
      createdAt: relIso(-120),
      updatedAt: relIso(-120),
      key: "prd_delivery",
      latestRevisionId: "lrev-1",
    };
    const docDetail: V2LibraryDocumentDetail = {
      document: docListItem,
      revisions: [
        {
          id: "lrev-1",
          revisionNo: 1,
          parentRevisionId: null,
          mimeType: "text/markdown",
          schemaId: null,
          schemaVersion: null,
          sha256: "1234567890abcdef1234567890abcdef",
          bytes: "1024",
          extractionStatus: "succeeded",
          extractedLineCount: 24,
          createdAt: relIso(-120),
          createdBy: "user-1",
        },
      ],
      currentPublishedRevision: {
        id: "lrev-1",
        content: "# PRD Delivery Process\nHead and tail human gates.",
      },
      latestRevision: {
        id: "lrev-1",
        content: "# PRD Delivery Process\nHead and tail human gates.",
      },
      publications: [],
    };
    const wfSummary: V2WorkflowRevisionSummary = {
      id: "wrev-1",
      workspaceId: "ws-1",
      workflowKey: "prd_delivery",
      version: 1,
      libraryDocumentId: "doc-proc-1",
      libraryArtifactId: "art-proc-1",
      libraryRevisionId: "lrev-1",
      schemaVersion: 2,
      digest: "aabbccddeeff001122334455",
      publishedBy: "user-1",
      publishedBySnapshot: "Alice",
      createdAt: relIso(-120),
    };
    const wfDetail: V2WorkflowRevisionDetail = {
      ...wfSummary,
      graph: {
        schemaVersion: 2,
        key: "prd_delivery",
        inputs: [],
        outputs: [],
        nodes: [
          makeGraphNode("human_entry", "human_gate", {
            humanPolicyId: "human_start",
          }),
          makeGraphNode("prd_author", "produce", {
            roleRevisionId: "rrev-pm-1",
          }),
          makeGraphNode("human_accept", "human_gate", {
            humanPolicyId: "human_accept",
          }),
        ],
        edges: [],
      },
    };

    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/libraries/doc-proc-1")) {
          return makeJsonResponse(docDetail);
        }
        if (url.includes("/libraries")) {
          return makeJsonResponse({ documents: [docListItem] });
        }
        if (url.includes("/workflows/wrev-1")) {
          return makeJsonResponse({ workflow: wfDetail });
        }
        if (url.includes("/workflows")) {
          return makeJsonResponse({ workflows: [wfSummary] });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2LibrariesWorkbenchPage workspaceId="ws-1" libraryKind="process" />,
    );

    expect(
      await screen.findByTestId("v2-library-doc-doc-proc-1"),
    ).toBeInTheDocument();
    expect(
      await screen.findByTestId("v2-library-rev-1"),
    ).toHaveTextContent(/1234567890ab/);
    expect(
      await screen.findByTestId("v2-process-published-workflows"),
    ).toHaveTextContent(/prd_delivery/);
    expect(
      await screen.findByTestId("v2-graph-node-human_entry"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("v2-graph-node-human_accept")).toBeInTheDocument();
  });

  it("renders Roles Governance with bootstrap CTA, built-in role capability badges, and reserved product_designer note", async () => {
    const roles: V2Role[] = [
      {
        id: "role-1",
        workspaceId: "ws-1",
        key: "product_manager",
        displayName: "Product Manager",
        isBuiltin: true,
        hardCapabilityCeiling: ["doc_read", "doc_write_draft"],
        currentRevisionId: "rrev-1",
        revokedAt: null,
        createdBy: null,
        createdAt: relIso(-120),
        updatedAt: relIso(-120),
        currentRevision: {
          id: "rrev-1",
          workspaceId: "ws-1",
          roleId: "role-1",
          version: 1,
          responsibilities: "Draft high-clarity PRDs.",
          ioContract: {},
          instructionsContent: "Follow PRD Quality Standard.",
          contentSha256: "abc123456789",
          changeNote: "Initial seed",
          publishedBy: null,
          publishedBySnapshot: "system",
          createdAt: relIso(-120),
        },
        revisions: [
          {
            id: "rrev-1",
            version: 1,
            contentSha256: "abc123456789",
            changeNote: "Initial seed",
            createdAt: relIso(-120),
            publishedBy: null,
          },
        ],
      },
    ];

    let rolesResponse: V2Role[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/workspaces/ws-1/roles")) {
          return makeJsonResponse({ roles: rolesResponse });
        }
        if (url.includes("/commands/workspace.delivery.bootstrap")) {
          rolesResponse = roles;
          return makeJsonResponse({
            status: "executed",
            receipt: {
              id: "rcpt-boot-1",
              command: "workspace.delivery.bootstrap",
              resultRef: { seeded: true },
              committedAt: relIso(-60),
            },
            result: { seeded: true },
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<V2RolesGovernancePage workspaceId="ws-1" />);

    // Before initialization: bootstrap button is visible + reserved product_designer notice
    const bootstrapBtn = await screen.findByTestId("v2-roles-bootstrap-btn");
    expect(screen.getByText(/product_designer/)).toBeInTheDocument();
    fireEvent.click(bootstrapBtn);

    // After bootstrap: built-in Product Manager role and capability labels appear
    const pmCard = await screen.findByTestId("v2-role-card-product_manager");
    expect(within(pmCard).getByText("Product Manager")).toBeInTheDocument();
    expect(within(pmCard).getByText("Read documents")).toBeInTheDocument();
    expect(within(pmCard).getByText("Write draft documents")).toBeInTheDocument();
  });

  it("renders Backends Governance distinguishing Direct LLM API vs ACP Runtime, billing/boundary, and ranking-hint strengthTags", async () => {
    const profiles: V2BackendProfile[] = [
      {
        id: "bp-1",
        workspaceId: "ws-1",
        profileKey: "team-claude",
        version: 1,
        kind: "direct_llm_api",
        displayName: "Team Claude Direct",
        model: "claude-sonnet-4-5",
        strengthTags: ["prd", "review"],
        capabilities: ["doc_read", "doc_write_draft", "review_structured"],
        dataBoundary: "org_approved_cloud",
        billingKind: "workspace",
        ownerUserId: null,
        chatModelConfigId: "cfg-1",
        runtimeNodeId: null,
        managedPoolKey: null,
        endpointPolicy: {},
        disabledAt: null,
        disabledReason: null,
        createdBy: "user-1",
        createdAt: relIso(-120),
      },
      {
        id: "bp-2",
        workspaceId: "ws-1",
        profileKey: "local-acp",
        version: 1,
        kind: "acp_runtime",
        displayName: "Local ACP Claude",
        model: "claude-sonnet-4-5",
        strengthTags: ["coding"],
        capabilities: ["doc_read", "repo_read", "repo_write_worktree"],
        dataBoundary: "local_only",
        billingKind: "personal",
        ownerUserId: "user-1",
        chatModelConfigId: null,
        runtimeNodeId: "node-1",
        managedPoolKey: null,
        endpointPolicy: { localOnly: true },
        disabledAt: null,
        disabledReason: null,
        createdBy: "user-1",
        createdAt: relIso(-120),
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeJsonResponse({ backends: profiles })),
    );

    renderWithQuery(<V2BackendsGovernancePage workspaceId="ws-1" />);

    expect(
      await screen.findByTestId("v2-backend-card-team-claude-v1"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("v2-backend-card-local-acp-v1"),
    ).toBeInTheDocument();
    expect(screen.getByText("Direct LLM API")).toBeInTheDocument();
    expect(screen.getByText("ACP Runtime")).toBeInTheDocument();
    expect(screen.getByText("Org-approved cloud")).toBeInTheDocument();
    expect(screen.getByText("Local only")).toBeInTheDocument();
    expect(screen.getAllByText(/ranking hint/i).length).toBeGreaterThanOrEqual(
      2,
    );
  });
});

describe("CreateProjectModal (v2 repo-less vs legacy)", () => {
  it("creates a repo-less v2 project via delivery.project.create_v2 and navigates to deliveries, while preserving legacy mode", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/delivery.project.create_v2")) {
          return makeJsonResponse({
            status: "executed",
            receipt: {
              id: "rcpt-proj-1",
              command: "delivery.project.create_v2",
              resultRef: { projectId: "proj-v2-99" },
              committedAt: relIso(-10),
            },
            result: {
              project: { id: "proj-v2-99", slug: "MO" },
            },
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);
    mocks.legacyCreateProject.mockResolvedValue({ id: "proj-legacy-1" });

    const onClose = vi.fn();
    renderWithQuery(<CreateProjectModal open onClose={onClose} />);

    expect(
      within(screen.getByTestId("project-mode-v2")).getByText(
        "AI-Native project",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("project-mode-legacy")).getByText(
        "Traditional project",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("project-mode-v2")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const nameInput = screen.getByPlaceholderText(/Project name/i);
    fireEvent.change(nameInput, { target: { value: "Mobile Onboarding" } });

    const submitBtn = screen.getByRole("button", { name: /Create project/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) =>
        String(c[0]).includes(
          "/api/enoia/v2/commands/delivery.project.create_v2",
        ),
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body));
      expect(body.workspaceId).toBe("ws-1");
      expect(body.payload).toMatchObject({
        name: "Mobile Onboarding",
        defaultWorkflowKey: "non_repo_prd_v1",
      });
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "/dashboard/workspace/$workspaceId/project/$projectId/deliveries",
          params: { workspaceId: "ws-1", projectId: "proj-v2-99" },
        }),
      );
    });

    // Switch to Legacy mode and confirm legacy createProject flow works unchanged
    cleanup();
    mocks.navigate.mockReset();
    renderWithQuery(<CreateProjectModal open onClose={onClose} />);
    fireEvent.click(screen.getByTestId("project-mode-legacy"));
    expect(screen.getByTestId("project-mode-legacy")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.change(screen.getByPlaceholderText(/Project name/i), {
      target: { value: "Legacy Board" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }));

    await waitFor(() => {
      expect(mocks.legacyCreateProject).toHaveBeenCalled();
      expect(mocks.legacyCreateProjectArgs.at(-1)).toMatchObject({
        name: "Legacy Board",
        workspaceId: "ws-1",
      });
    });
  });
});

describe("V2TaskDeliverySection (v2 report vs legacy TaskExecutionPanel fallback)", () => {
  it("renders V2DeliveryReportPanel on 200 OK and seamlessly falls back to legacy TaskExecutionPanel on 404 DELIVERY_NOT_FOUND", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tasks/task-v2/delivery-report")) {
          return makeJsonResponse({
            project: {
              id: "proj-1",
              name: "Checkout",
              writerMode: "v2",
              hasRepoBinding: false,
            },
            task: {
              id: "task-v2",
              title: "V2 Task",
              description: null,
              columnId: null,
              stage: "in_progress",
              disposition: "normal",
              dispositionReason: null,
              statusRevision: 1,
            },
            attempts: [],
          });
        }
        return makeJsonResponse(
          { code: "DELIVERY_NOT_FOUND", message: "Not a v2 delivery" },
          404,
        );
      });
    vi.stubGlobal("fetch", fetchMock);

    // 1. V2 task -> renders V2DeliveryReportPanel
    const { unmount } = renderWithQuery(
      <V2TaskDeliverySection
        workspaceId="ws-1"
        projectId="proj-1"
        taskId="task-v2"
      />,
    );
    expect(
      await screen.findByTestId("mocked-v2-delivery-report-panel"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("legacy-task-execution-panel"),
    ).not.toBeInTheDocument();
    unmount();

    // 2. Legacy task (404 DELIVERY_NOT_FOUND) -> seamlessly falls back to TaskExecutionPanel
    renderWithQuery(
      <V2TaskDeliverySection
        workspaceId="ws-1"
        projectId="proj-1"
        taskId="task-legacy"
      />,
    );
    expect(
      await screen.findByTestId("legacy-task-execution-panel"),
    ).toHaveTextContent("Legacy Execution Panel for task-legacy");
    expect(
      screen.queryByTestId("mocked-v2-delivery-report-panel"),
    ).not.toBeInTheDocument();
  });
});
