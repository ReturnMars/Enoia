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
import { ChatMessageItem } from "@/components/chat/chat-message-item";
import { ToolResultCard } from "@/components/chat/tool-result-card";
import { AuthContext } from "@/components/providers/auth-provider";
import { clearPendingIdempotencyKey, invokeV2Command } from "@/fetchers/v2";
import { streamChatMessage } from "@/fetchers/chat/stream-chat-message";
import type { ChatSseEvent, ToolResultEvent } from "@/types/chat";
import type {
  V2BackendProfile,
  V2DeliveryReportDTO,
  V2GraphEdge,
  V2GraphNode,
  V2InboxAction,
  V2InboxDTO,
  V2LibraryDocumentDetail,
  V2LibraryDocumentListItem,
  V2Role,
} from "@/types/v2";
import { V2ActionPreview } from "./v2-action-preview";
import {
  getAllowedDataBoundaries,
  V2BackendsGovernancePage,
} from "./v2-backends-governance-page";
import { V2DecisionsInboxPage } from "./v2-decisions-inbox-page";
import { V2DeliveriesPage } from "./v2-deliveries-page";
import { V2DeliveryReportPanel } from "./v2-delivery-report-panel";
import { V2LibrariesWorkbenchPage } from "./v2-libraries-workbench-page";
import { V2ProjectBindingsPage } from "./v2-project-bindings-page";
import { V2StartDeliveryModal } from "./v2-start-delivery-modal";
import { V2StewardActionCard } from "./v2-steward-action-card";
import { V2SwitchBackendDialog } from "./v2-switch-backend-dialog";
import { V2TaskDeliverySection } from "./v2-task-delivery-section";

const BASE_NOW_MS = Date.now();
const relIso = (offsetMin: number) =>
  new Date(BASE_NOW_MS + offsetMin * 60_000).toISOString();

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
    search?: Record<string, string>;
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
    if (search) {
      const qs = new URLSearchParams(search).toString();
      if (qs) href = `${href}?${qs}`;
    }
    return (
      <a href={href} className={className} {...rest}>
        {children}
      </a>
    );
  },
  useNavigate: () => vi.fn(),
  useParams: () => ({ workspaceId: "ws-1" }),
  useRouter: () => ({ preloadRoute: vi.fn() }),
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
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/hooks/queries/project/use-get-projects", () => ({
  default: () => ({
    data: [
      { id: "proj-legacy", name: "Legacy Only Repo" },
      { id: "proj-a", name: "Alpha Delivery" },
      { id: "proj-b", name: "Beta Delivery" },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/chat/use-model-configs", () => ({
  default: () => ({
    data: {
      teamConfigs: [
        {
          id: "cfg-team-1",
          name: "Team Local Ollama",
          provider: "openai-compatible",
          model: "qwen2.5-coder",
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
        nodeId: "node-self-1",
        name: "My Laptop",
        status: "online",
        visibility: "private",
        ownerUserId: "user-self",
      },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/store/chat-panel", () => ({
  useChatPanelStore: () => ({ openPanel: vi.fn() }),
}));

vi.mock("@/components/home/home-projects", () => ({
  HomeProjects: () => null,
}));

vi.mock("@/components/shared/modals/create-project-modal", () => ({
  default: () => null,
}));

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function chooseSelectOption(trigger: HTMLElement, optionName: RegExp) {
  fireEvent.click(trigger, { detail: 1 });
  const option = await screen.findByRole("option", { name: optionName });
  fireEvent.pointerDown(option);
  fireEvent.mouseDown(option);
  fireEvent.pointerUp(option);
  fireEvent.click(option);
}

function makeNode(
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

function makeReport(
  overrides: Partial<V2DeliveryReportDTO> = {},
): V2DeliveryReportDTO {
  const rev = {
    artifactId: "art-1",
    revisionId: "rev-1",
    revisionNo: 1,
    sha256: "abcdef0123456789abcdef0123456789",
    bytes: 640,
    contentText: "# Draft PRD",
    createdAt: relIso(-15),
    producerAttemptId: "att-1",
  };
  return {
    project: {
      id: "proj-a",
      name: "Alpha Delivery",
      writerMode: "v2",
      hasRepoBinding: false,
    },
    task: {
      id: "task-a",
      title: "Alpha Checkout PRD",
      description: "Scope description",
      columnId: "col-accept",
      stage: "waiting_acceptance",
      disposition: "normal",
      dispositionReason: null,
      statusRevision: 3,
    },
    workflow: {
      instanceId: "inst-a",
      workflowRevisionId: "wrev-1",
      workflowKey: "prd_delivery",
      workflowVersion: 1,
      currentNodeKey: "human_accept",
      reworkCounts: { human: 0 },
      closedAt: null,
      graphNodes: [
        makeNode("human_entry", "human_gate", { humanPolicyId: "start" }),
        makeNode("prd_author", "produce", { roleRevisionId: "rr-pm" }),
        makeNode("human_accept", "human_gate", { humanPolicyId: "accept" }),
      ],
    },
    acceptanceCriteria: ["Defines checkout retries"],
    currentCandidate: rev,
    revisions: [rev],
    diffFromPrevious: null,
    provenance: {
      producerAttempt: null,
      actualBackendSnapshot: {
        kind: "direct_llm_api",
        model: "claude-sonnet-4-5",
        billingKind: "workspace",
      },
      billingOwner: { kind: "workspace", workspaceId: "ws-1" },
      dataBoundary: "org_approved_cloud",
      usage: { inputTokens: 200, outputTokens: 220 },
      contextManifest: {
        id: "cm-1",
        workspaceId: "ws-1",
        roleRevisionId: "rr-pm",
        backendProfileId: "bp-1",
        attemptId: "att-1",
        sessionId: null,
        turnNo: null,
        manifestDigest: "1234567890abcdef",
        policyVersion: 1,
        budget: {
          usedTokens: 420,
          maxTotalTokens: 8000,
          reservedOutputTokens: 2000,
          estimator: "utf8_bytes_upper_bound_v1",
        },
        orderedEntries: [],
        permittedRevisionIds: [],
        dataDestination: "org_approved_cloud",
        createdAt: relIso(-15),
      },
      libraryVersions: [],
      contextReads: [],
    },
    review: {
      currentRevisionReviews: [],
      historicalReviews: [],
      qualifiedForAcceptance: true,
      qualificationReason: null,
      unverifiedItems: [],
    },
    acceptance: {
      canResume: false,
      resumeBlockedReason: "PERSONAL_BACKEND_OWNER_RESUME_REQUIRED",
      canApprove: true,
      canReject: true,
      blockedReason: null,
      decisions: [],
    },
    attempts: [],
    availableBackendsForSwitch: [
      {
        profileId: "bp-2",
        kind: "direct_llm_api",
        model: "gpt-5.4",
        billingKind: "workspace",
        dataBoundary: "org_approved_cloud",
        online: true,
      },
    ],
    dependencies: [],
    timeline: [],
    ...overrides,
  };
}

function makeInboxAction(
  overrides: Partial<V2InboxAction> = {},
): V2InboxAction {
  return {
    id: "act-1",
    workspaceId: "ws-1",
    projectId: "proj-a",
    sessionId: null,
    initiatorUserId: "user-other",
    initiatorAuthKind: "human_interactive",
    idempotencyKey: "idem-1",
    command: "task.delivery.start",
    policyTier: "ask",
    policyVersion: 1,
    canonicalPayload: {},
    payloadHash: "hash-1",
    targetFingerprint: "proj:proj-a",
    previewSummary: { title: "Alpha Launch PRD" },
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    expiresAt: relIso(60),
    resolutionNote: null,
    createdAt: relIso(-10),
    updatedAt: relIso(-10),
    canConfirm: true,
    canCancel: true,
    blockedReason: null,
    ...overrides,
  };
}

function renderWithQuery(ui: ReactNode, userId = "user-self") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  return {
    queryClient,
    ...render(
      <AuthContext.Provider
        value={{
          user: {
            id: userId,
            name: "Self User",
            email: "self@example.com",
          } as never,
          isLoading: false,
          refetchUser: async () => {},
        }}
      >
        <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
      </AuthContext.Provider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPendingIdempotencyKey();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Pass 2B regressions", () => {
  it("#1: hides assistant prose and outputTruncated banner on contentRedacted or redacted tool result, and propagates SSE done.contentRedacted", async () => {
    const { rerender } = renderWithQuery(
      <ChatMessageItem
        workspaceId="ws-1"
        isBusy={false}
        canContinueOutput
        message={{
          id: "msg-1",
          role: "assistant",
          content: "SECRET REVENUE NUMBERS FROM REVOKED PROJECT",
          contentRedacted: true,
          status: "completed",
          contextTruncation: null,
          toolResults: [],
          proposals: [],
          errorCode: null,
          reasonCode: null,
          outputTruncated: true,
        }}
      />,
    );
    expect(
      screen.getByTestId("chat-message-content-redacted"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("chat-message-content-redacted"),
    ).toHaveTextContent(/could not verify your access/i);
    expect(
      screen.queryByText(/SECRET REVENUE NUMBERS/),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /continue/i })).toBeNull();

    rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatMessageItem
          workspaceId="ws-1"
          isBusy={false}
          message={{
            id: "msg-2",
            role: "assistant",
            content: "LEAKED VIA TOOL RESULT SUMMARY",
            status: "completed",
            contextTruncation: null,
            toolResults: [
              {
                type: "tool_result",
                callId: "tc-1",
                result: {
                  name: "v2_get_delivery_report",
                  data: {
                    redacted: true,
                    reason: "PROJECT_ACCESS_REVOKED",
                    projectId: "proj-revoked",
                  },
                },
              } as unknown as ToolResultEvent,
            ],
            proposals: [],
            errorCode: null,
            reasonCode: null,
          }}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.getByTestId("chat-message-content-redacted"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/LEAKED VIA TOOL RESULT SUMMARY/),
    ).not.toBeInTheDocument();

    // SSE done.contentRedacted parsing
    const encoder = new TextEncoder();
    const ssePayload = `data: ${JSON.stringify({
      type: "done",
      messageId: "m-9",
      contentRedacted: true,
    })}\n\n`;
    const stream = new ReadableStream({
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
    await streamChatMessage(
      "ws-1",
      "sess-1",
      {
        text: "status?",
        clientMessageId: "cm-1",
      },
      {
        onEvent: (ev: ChatSseEvent) => events.push(ev),
      },
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: "done",
        contentRedacted: true,
      }),
    ]);
  });

  it("#2: renders repoId, targetRef, and expectedEpoch for pr_merged dependency contract previews", () => {
    renderWithQuery(
      <V2ActionPreview
        command="dependency.contract.create"
        previewSummary={{
          upstreamTaskId: "task-up-1",
          downstreamTaskId: "task-down-2",
          outputPort: "api_contract",
          unlockOn: "pr_merged",
          repoId: "repo-payments-api",
          targetRef: "refs/heads/release-2026",
          expectedEpoch: 11,
        }}
      />,
    );
    expect(screen.getByTestId("v2-preview-dep-repo")).toHaveTextContent(
      "repo-payments-api",
    );
    expect(screen.getByTestId("v2-preview-dep-target-ref")).toHaveTextContent(
      "refs/heads/release-2026",
    );
    expect(screen.getByTestId("v2-preview-dep-epoch")).toHaveTextContent("11");
  });

  it("#3: displays projectId, humanGate, billingOwner, and safely labels redacted foreign personal backends in task.delivery.start preview", () => {
    renderWithQuery(
      <V2ActionPreview
        command="task.delivery.start"
        projectId="proj-uuid-9988"
        projectName="Duplicate Name Project"
        previewSummary={{
          title: "Billing Rewrite PRD",
          humanGate: { humanPolicyId: "human_accept" },
          nodes: [
            {
              nodeKey: "prd_author",
              roleKey: "product_manager",
              kind: "direct_llm_api",
              dataBoundary: "personal_cloud",
              billingKind: "personal",
              // Foreign personal backend stripped of displayName/model/profileId/billingOwner
            },
            {
              nodeKey: "independent_review",
              roleKey: "reviewer",
              kind: "acp_runtime",
              displayName: "[REDACTED_PERSONAL_BACKEND]",
              dataBoundary: "personal_cloud",
              billingKind: "personal",
              billingOwner: { kind: "personal" },
            },
            {
              nodeKey: "qa_check",
              roleKey: "qa",
              kind: "direct_llm_api",
              model: "claude-sonnet-4-5",
              dataBoundary: "org_approved_cloud",
              billingKind: "workspace",
              billingOwner: { kind: "workspace", workspaceId: "ws-1" },
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("v2-preview-project-id")).toHaveTextContent(
      "proj-uuid-9988",
    );
    expect(screen.getByTestId("v2-preview-human-gate")).toHaveTextContent(
      /human_accept/,
    );
    const redactedLabels = screen.getAllByText(
      /Personal billing \(another member\)/i,
    );
    expect(redactedLabels.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/ws-1/)).toBeInTheDocument();
  });

  it("#4: keeps V2ProjectBindingsPage configure buttons disabled on error and disables checking unpublished draft docs", async () => {
    // Error branch -> Configure button MUST remain disabled
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/role-bindings")) {
          return makeJsonResponse({ code: "INTERNAL", message: "boom" }, 500);
        }
        return makeJsonResponse({ roles: [], profiles: [], documents: [] });
      }),
    );
    renderWithQuery(
      <V2ProjectBindingsPage workspaceId="ws-1" projectId="proj-a" />,
    );
    await screen.findByTestId("v2-bindings-list-error");
    expect(screen.getByTestId("v2-bindings-set-btn")).toBeDisabled();
    cleanup();

    // Success branch -> unpublished draft cannot be checked & shows clear badge
    const role: V2Role = {
      id: "r-pm",
      workspaceId: "ws-1",
      key: "product_manager",
      displayName: "PM",
      isBuiltin: true,
      hardCapabilityCeiling: ["doc_read"],
      currentRevisionId: "rr-1",
      revokedAt: null,
      createdBy: null,
      createdAt: relIso(-30),
      updatedAt: relIso(-30),
      currentRevision: null,
      revisions: [
        {
          id: "rr-1",
          version: 1,
          contentSha256: "aaa",
          changeNote: null,
          createdAt: relIso(-30),
          publishedBy: "user-self",
        },
      ],
    };
    const backend: V2BackendProfile = {
      id: "bp-1",
      workspaceId: "ws-1",
      profileKey: "team-direct",
      displayName: "Team Direct",
      version: 1,
      kind: "direct_llm_api",
      model: "claude-sonnet-4-5",
      chatModelConfigId: "cfg-1",
      runtimeNodeId: null,
      managedPoolKey: null,
      billingKind: "workspace",
      ownerUserId: null,
      dataBoundary: "org_approved_cloud",
      capabilities: ["doc_read"],
      strengthTags: [],
      endpointPolicy: {},
      disabledAt: null,
      disabledReason: null,
      createdBy: "user-self",
      createdAt: relIso(-30),
    };
    const docs: V2LibraryDocumentListItem[] = [
      {
        id: "doc-pub",
        workspaceId: "ws-1",
        artifactId: "art-pub",
        projectId: null,
        libraryKind: "knowledge",
        authority: "platform",
        key: "pub-doc",
        title: "Published Guide",
        scope: "workspace",
        lifecycleState: "published",
        verifiedAt: relIso(-20),
        verifiedBy: "user-self",
        publishedRevisionId: "lrev-1",
        latestRevisionId: "lrev-1",
        mirrorStatus: "none",
        createdBy: "user-self",
        createdAt: relIso(-20),
        updatedAt: relIso(-20),
      },
      {
        id: "doc-draft",
        workspaceId: "ws-1",
        artifactId: "art-draft",
        projectId: null,
        libraryKind: "knowledge",
        authority: "platform",
        key: "draft-doc",
        title: "WIP Draft Note",
        scope: "workspace",
        lifecycleState: "draft",
        verifiedAt: null,
        verifiedBy: null,
        publishedRevisionId: null,
        latestRevisionId: "lrev-2",
        mirrorStatus: "none",
        createdBy: "user-self",
        createdAt: relIso(-10),
        updatedAt: relIso(-10),
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/role-bindings")) {
          return makeJsonResponse({ active: [], history: [] });
        }
        if (url.includes("/roles")) return makeJsonResponse({ roles: [role] });
        if (url.includes("/backends")) {
          return makeJsonResponse({ profiles: [backend] });
        }
        if (url.includes("/libraries")) {
          return makeJsonResponse({ documents: docs });
        }
        return makeJsonResponse({});
      }),
    );

    renderWithQuery(
      <V2ProjectBindingsPage workspaceId="ws-1" projectId="proj-a" />,
    );
    const setBtn = screen.getByTestId("v2-bindings-set-btn");
    await waitFor(() => expect(setBtn).not.toBeDisabled());
    fireEvent.click(setBtn);
    await screen.findByTestId("v2-binding-dialog");
    expect(screen.getByTestId("v2-bind-doc-doc-draft")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByText(/Unpublished draft — cannot dispatch/i),
    ).toBeInTheDocument();
  });

  it("#5 & #6b: freezes library target document while Append dialog is open, blocks submit if dropped, and hides stale detail on 403/500", async () => {
    const docA: V2LibraryDocumentListItem = {
      id: "doc-a",
      workspaceId: "ws-1",
      artifactId: "art-a",
      projectId: null,
      libraryKind: "standard",
      authority: "platform",
      key: "std-a",
      title: "Standard Alpha",
      scope: "workspace",
      lifecycleState: "published",
      verifiedAt: relIso(-40),
      verifiedBy: "user-self",
      publishedRevisionId: "rev-a1",
      latestRevisionId: "rev-a1",
      mirrorStatus: "none",
      createdBy: "user-self",
      createdAt: relIso(-40),
      updatedAt: relIso(-40),
    };
    const docB: V2LibraryDocumentListItem = {
      ...docA,
      id: "doc-b",
      artifactId: "art-b",
      key: "std-b",
      title: "Standard Beta",
      publishedRevisionId: "rev-b1",
      latestRevisionId: "rev-b1",
    };
    const detailA: V2LibraryDocumentDetail = {
      document: docA,
      revisions: [
        {
          id: "rev-a1",
          revisionNo: 1,
          parentRevisionId: null,
          mimeType: "text/markdown",
          schemaId: null,
          schemaVersion: null,
          sha256: "aaaa11112222",
          bytes: "120",
          extractionStatus: "succeeded",
          extractedLineCount: 1,
          createdBy: "user-self",
          createdAt: relIso(-40),
        },
      ],
      currentPublishedRevision: {
        id: "rev-a1",
        content: "CONFIDENTIAL ALPHA STANDARD",
      },
      latestRevision: {
        id: "rev-a1",
        content: "CONFIDENTIAL ALPHA STANDARD",
      },
      publications: [],
    };

    let dropDocA = false;
    let detailStatus: 200 | 403 | 500 = 200;
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/libraries/doc-a")) {
          if (detailStatus === 403) {
            return makeJsonResponse({ code: "PROJECT_SCOPE_DENIED" }, 403);
          }
          if (detailStatus === 500) {
            return makeJsonResponse({ code: "INTERNAL" }, 500);
          }
          return makeJsonResponse(detailA);
        }
        if (url.includes("/libraries/doc-b")) {
          return makeJsonResponse({
            document: docB,
            revisions: [],
            currentPublishedRevision: null,
            latestRevision: null,
            publications: [],
          });
        }
        if (url.includes("/libraries")) {
          return makeJsonResponse({ documents: dropDocA ? [docB] : [docA, docB] });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    const { queryClient } = renderWithQuery(
      <V2LibrariesWorkbenchPage workspaceId="ws-1" libraryKind="standard" />,
    );
    await screen.findByText("CONFIDENTIAL ALPHA STANDARD");

    // Open Append dialog -> freezes Standard Alpha (doc-a)
    fireEvent.click(screen.getByTestId("v2-library-append-btn"));
    const dialog = await screen.findByTestId("v2-library-append-dialog");
    expect(
      within(dialog).getByTestId("v2-library-frozen-target"),
    ).toHaveTextContent(/Standard Alpha/);
    expect(
      within(dialog).getByTestId("v2-library-frozen-target"),
    ).toHaveTextContent(/doc-a/);

    // List refreshes and doc-a is removed -> warns and disables submit (never redirects to doc-b)
    dropDocA = true;
    await queryClient.invalidateQueries();
    expect(
      await within(dialog).findByTestId("v2-library-frozen-target-missing"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("v2-library-append-submit-btn"),
    ).toBeDisabled();
    cleanup();

    // Terminal 403 on detail hides cached body
    dropDocA = false;
    detailStatus = 403;
    renderWithQuery(
      <V2LibrariesWorkbenchPage workspaceId="ws-1" libraryKind="standard" />,
    );
    expect(
      await screen.findByTestId("v2-library-detail-unavailable"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("CONFIDENTIAL ALPHA STANDARD"),
    ).not.toBeInTheDocument();
    cleanup();

    // 500 on detail renders error alert with Retry (not "Select a document")
    detailStatus = 500;
    renderWithQuery(
      <V2LibrariesWorkbenchPage workspaceId="ws-1" libraryKind="standard" />,
    );
    expect(
      await screen.findByTestId("v2-library-detail-error"),
    ).toBeInTheDocument();
  });

  it("#6a: hides stale card.previewSummary on terminal 403 in V2StewardActionCard and shows Retry on 500", async () => {
    const card = {
      kind: "v2_pending_action" as const,
      actionId: "act-secret",
      reviewUrl: "/inbox/actions/act-secret",
      previewSummary: { title: "SECRET REVOKED PROPOSAL TITLE" },
      status: "pending",
      expiresAt: relIso(30),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeJsonResponse({ code: "PROJECT_SCOPE_DENIED" }, 403),
      ),
    );
    renderWithQuery(<V2StewardActionCard workspaceId="ws-1" card={card} />);
    expect(
      await screen.findByTestId("v2-steward-action-hidden-act-secret"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/SECRET REVOKED PROPOSAL TITLE/),
    ).not.toBeInTheDocument();
    cleanup();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeJsonResponse({ code: "INTERNAL" }, 500)),
    );
    renderWithQuery(<V2StewardActionCard workspaceId="ws-1" card={card} />);
    expect(
      await screen.findByTestId("v2-steward-retry-detail-act-secret"),
    ).toBeInTheDocument();
  });

  it("#7a: isolates concurrent interleaved idempotencyKey slots and rotates exact key on terminal error code", async () => {
    const seenKeys: Array<{ title: string; key: string }> = [];
    let resolveA!: (res: Response) => void;
    let resolveB1!: (res: Response) => void;
    let callCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        seenKeys.push({
          title: String(body.payload?.title),
          key: String(body.idempotencyKey),
        });
        callCount += 1;
        if (callCount === 1) {
          return new Promise<Response>((r) => {
            resolveA = r;
          });
        }
        if (callCount === 2) {
          return new Promise<Response>((r) => {
            resolveB1 = r;
          });
        }
        if (callCount === 3) {
          return Promise.resolve(
            makeJsonResponse({ code: "ACTION_EXPIRED", message: "expired" }, 409),
          );
        }
        return Promise.resolve(
          makeJsonResponse({
            status: "executed",
            receipt: {
              id: "rcpt-ok",
              command: "task.delivery.start",
              resultRef: {},
              committedAt: relIso(0),
            },
            result: {},
          }),
        );
      }),
    );

    const reqA = invokeV2Command("task.delivery.start", {
      workspaceId: "ws-1",
      projectId: "proj-a",
      payload: { title: "Payload A" },
    });
    const reqB1 = invokeV2Command("task.delivery.start", {
      workspaceId: "ws-1",
      projectId: "proj-a",
      payload: { title: "Payload B" },
    });

    // Resolve A while B is still in flight; B fails transiently with 500
    resolveA(
      makeJsonResponse({
        status: "executed",
        receipt: {
          id: "rcpt-a",
          command: "task.delivery.start",
          resultRef: {},
          committedAt: relIso(0),
        },
        result: {},
      }),
    );
    await reqA;
    resolveB1(makeJsonResponse({ code: "TEMP_ERROR", message: "retry" }, 500));
    await expect(reqB1).rejects.toThrow();

    // Retry B: MUST reuse B's original idempotencyKey despite A resolving!
    await expect(
      invokeV2Command("task.delivery.start", {
        workspaceId: "ws-1",
        projectId: "proj-a",
        payload: { title: "Payload B" },
      }),
    ).rejects.toThrow();

    // Next attempt after terminal ACTION_EXPIRED: MUST rotate to a brand-new key
    await invokeV2Command("task.delivery.start", {
      workspaceId: "ws-1",
      projectId: "proj-a",
      payload: { title: "Payload B" },
    });

    expect(seenKeys).toHaveLength(4);
    expect(seenKeys[0]!.key).not.toBe(seenKeys[1]!.key);
    expect(seenKeys[2]!.key).toBe(seenKeys[1]!.key);
    expect(seenKeys[3]!.key).not.toBe(seenKeys[2]!.key);
  });

  it("#7b & #8: handles confirmed union responses in modals and ToolResultCard, and enforces server canConfirm/canCancel in start modal and inbox", async () => {
    // ToolResultCard confirmed receipt for v2_propose_start_delivery
    renderWithQuery(
      <ToolResultCard
        workspaceId="ws-1"
        event={
          {
            type: "tool_result",
            callId: "call-conf-1",
            result: {
              name: "v2_propose_start_delivery",
              data: {
                status: "confirmed",
                receipt: { id: "rcpt-1234567890" },
                result: { taskId: "task-created-7" },
              },
            },
          } as unknown as ToolResultEvent
        }
      />,
    );
    expect(
      screen.getByTestId("tool-result-v2-confirmed-call-conf-1"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("tool-result-v2-confirmed-link-call-conf-1"),
    ).toHaveAttribute(
      "href",
      "/dashboard/workspace/ws-1/deliveries?taskId=task-created-7",
    );
    cleanup();

    // V2StartDeliveryModal receives immediate 200 confirmed
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeJsonResponse({
          status: "confirmed",
          receipt: {
            id: "rcpt-start-1",
            command: "task.delivery.start",
            resultRef: { taskId: "task-fast-1" },
            committedAt: relIso(0),
          },
          result: { taskId: "task-fast-1" },
        }),
      ),
    );
    renderWithQuery(
      <V2StartDeliveryModal
        open
        workspaceId="ws-1"
        defaultProjectId="proj-a"
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Delivery title/i), {
      target: { value: "Immediate Confirmed PRD" },
    });
    fireEvent.change(screen.getByLabelText(/Goal & context/i), {
      target: { value: "Immediate goal context" },
    });
    fireEvent.change(screen.getByLabelText(/Acceptance criteria/i), {
      target: { value: "Criterion one" },
    });
    fireEvent.click(screen.getByTestId("v2-start-delivery-submit-btn"));
    expect(
      await screen.findByTestId("v2-start-delivery-confirmed"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("v2-start-delivery-confirmed-link"),
    ).toHaveAttribute(
      "href",
      "/dashboard/workspace/ws-1/deliveries?taskId=task-fast-1",
    );
    cleanup();

    // V2StartDeliveryModal pending_approval enforces detail.canConfirm = false
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/task.delivery.start")) {
          return makeJsonResponse({
            status: "pending_approval",
            actionId: "act-no-perm",
            reviewUrl: "/inbox/actions/act-no-perm",
            expiresAt: relIso(30),
            targetFingerprint: "proj:proj-a",
            previewSummary: { title: "Needs Approver" },
          });
        }
        return makeJsonResponse({
          action: makeInboxAction({ id: "act-no-perm" }),
          canConfirm: false,
          canCancel: true,
          blockedReason: "PROJECT_SCOPE_DENIED",
          receipt: null,
        });
      }),
    );
    renderWithQuery(
      <V2StartDeliveryModal
        open
        workspaceId="ws-1"
        defaultProjectId="proj-a"
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Delivery title/i), {
      target: { value: "Needs Approver" },
    });
    fireEvent.change(screen.getByLabelText(/Goal & context/i), {
      target: { value: "Needs approval context" },
    });
    fireEvent.change(screen.getByLabelText(/Acceptance criteria/i), {
      target: { value: "Approved by lead" },
    });
    fireEvent.click(screen.getByTestId("v2-start-delivery-submit-btn"));
    expect(
      await screen.findByTestId("v2-start-delivery-blocked-reason"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("v2-start-delivery-confirm-btn")).toBeNull();
    cleanup();

    // V2SwitchBackendDialog receives immediate 200 confirmed
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeJsonResponse({
          status: "confirmed",
          receipt: {
            id: "rcpt-sw-1",
            command: "task.delivery.switch_backend",
            resultRef: { taskId: "task-a" },
            committedAt: relIso(0),
          },
          result: { taskId: "task-a" },
        }),
      ),
    );
    const report = makeReport();
    renderWithQuery(
      <V2SwitchBackendDialog
        open
        workspaceId="ws-1"
        projectId="proj-a"
        taskId="task-a"
        instanceId="inst-a"
        nodeKey="prd_author"
        revisions={report.revisions}
        availableBackends={report.availableBackendsForSwitch}
        onClose={vi.fn()}
      />,
    );
    const dialog = await screen.findByTestId("v2-switch-backend-dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Switch immediately" },
    });
    fireEvent.click(screen.getByTestId("v2-switch-backend-submit"));
    expect(
      await screen.findByTestId("v2-switch-backend-confirmed"),
    ).toBeInTheDocument();
    cleanup();

    // V2DecisionsInboxPage gates Confirm/Cancel individually on canConfirm/canCancel
    const inbox: V2InboxDTO = {
      counts: { pendingActions: 1, waitingAcceptance: 0, blocked: 0, total: 1 },
      pendingActions: [
        makeInboxAction({
          id: "act-gated",
          canConfirm: false,
          canCancel: true,
          blockedReason: "INITIATOR_ONLY",
        }),
      ],
      recentActions: [],
      waitingAcceptance: [],
      blockedAlerts: [],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeJsonResponse(inbox)));
    renderWithQuery(<V2DecisionsInboxPage workspaceId="ws-1" />);
    await screen.findByTestId("v2-inbox-pending-action-act-gated");
    expect(screen.queryByTestId("v2-inbox-confirm-act-gated")).toBeNull();
    expect(
      screen.getByTestId("v2-inbox-cancel-act-gated"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("v2-inbox-blocked-reason-act-gated"),
    ).toBeInTheDocument();
  });

  it("#9: filters workspace deliveries using /v2/projects only and clears right-pane report when user changes filter", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/enoia/v2/workspaces/ws-1/projects")) {
          return makeJsonResponse({
            projects: [
              {
                id: "proj-a",
                name: "Alpha Delivery",
                slug: "ALP",
                defaultWorkflowKey: "prd_delivery",
                writerEpoch: 1,
              },
              {
                id: "proj-b",
                name: "Beta Delivery",
                slug: "BET",
                defaultWorkflowKey: "prd_delivery",
                writerEpoch: 1,
              },
            ],
          });
        }
        if (url.includes("/deliveries?projectId=proj-b")) {
          return makeJsonResponse({ deliveries: [] });
        }
        if (url.includes("/deliveries")) {
          return makeJsonResponse({
            deliveries: [
              {
                taskId: "task-a",
                projectId: "proj-a",
                title: "Alpha Checkout PRD",
                stage: "waiting_acceptance",
                disposition: "normal",
                dispositionReason: null,
                currentCandidateRevisionId: "rev-1",
                latestBackend: null,
                latestReview: null,
                updatedAt: relIso(-5),
              },
            ],
          });
        }
        if (url.includes("/tasks/task-a/delivery-report")) {
          return makeJsonResponse(makeReport());
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2DeliveriesPage workspaceId="ws-1" initialTaskId="task-a" />,
    );
    await screen.findByTestId("v2-delivery-report-panel");

    // Open workspace project filter: legacy-only project must NOT appear
    const trigger = screen.getByTestId("v2-deliveries-project-filter");
    fireEvent.click(trigger, { detail: 1 });
    await screen.findByRole("option", { name: /Beta Delivery/i });
    expect(
      screen.queryByRole("option", { name: /Legacy Only Repo/i }),
    ).toBeNull();
    const betaOpt = screen.getByRole("option", { name: /Beta Delivery/i });
    fireEvent.pointerDown(betaOpt);
    fireEvent.mouseDown(betaOpt);
    fireEvent.pointerUp(betaOpt);
    fireEvent.click(betaOpt);

    // Right pane clears immediately; Alpha Delivery report & accept button are gone
    expect(
      await screen.findByTestId("v2-deliveries-empty-pane"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("v2-delivery-report-panel")).toBeNull();
    expect(screen.queryByTestId("v2-approve-acceptance-btn")).toBeNull();
  });

  it("#10, #11, #13b: shows budget.maxTotalTokens + reserved output, non-executable resumeBlockedReason, and orders reversed graphNodes via report.workflow.graphEdges", async () => {
    const edges: V2GraphEdge[] = [
      {
        key: "e1",
        from: { node: "human_entry", port: "out" },
        to: { node: "prd_author", port: "in" },
      },
      {
        key: "e2",
        from: { node: "prd_author", port: "out" },
        to: { node: "human_accept", port: "in" },
      },
    ];
    const reversedReport = makeReport({
      workflow: {
        instanceId: "inst-a",
        workflowRevisionId: "wrev-1",
        workflowKey: "prd_delivery",
        workflowVersion: 1,
        currentNodeKey: "human_accept",
        reworkCounts: { human: 0 },
        closedAt: null,
        graphNodes: [
          makeNode("human_accept", "human_gate", { humanPolicyId: "accept" }),
          makeNode("prd_author", "produce", { roleRevisionId: "rr-pm" }),
          makeNode("human_entry", "human_gate", { humanPolicyId: "start" }),
        ],
        graphEdges: edges,
      },
    });
    renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-a"
        initialReport={reversedReport}
      />,
    );

    // #11: reversed nodes sorted via graphEdges forwarded from report.workflow
    const strip = screen.getByTestId("v2-workflow-graph-strip");
    expect(
      within(strip)
        .getAllByTestId(/^v2-graph-node-/)
        .map((el) => el.getAttribute("data-testid")),
    ).toEqual([
      "v2-graph-node-human_entry",
      "v2-graph-node-prd_author",
      "v2-graph-node-human_accept",
    ]);

    // #13b: resumeBlockedReason displayed even on non-executable human_gate
    expect(
      screen.getByTestId("v2-resume-blocked-reason"),
    ).toBeInTheDocument();

    // #10: runtime tab renders used / maxTotalTokens / reservedOutputTokens
    fireEvent.click(screen.getByTestId("v2-tab-runtime"));
    const budgetEl = await screen.findByTestId("v2-manifest-budget-estimate");
    expect(budgetEl).toHaveTextContent(/420/);
    expect(budgetEl).toHaveTextContent(/8,000/);
    expect(budgetEl).toHaveTextContent(/2,000/);
  });

  it("#13a & #13c: filters allowed dataBoundary per (kind, billingKind), shows ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS hint for local_only, and requires QueryClientProvider in V2TaskDeliverySection", async () => {
    expect(getAllowedDataBoundaries("direct_llm_api", "personal")).toEqual([
      "personal_cloud",
    ]);
    expect(getAllowedDataBoundaries("acp_runtime", "personal")).toEqual([
      "personal_cloud",
    ]);
    expect(getAllowedDataBoundaries("acp_runtime", "workspace")).toEqual([
      "org_approved_cloud",
      "personal_cloud",
    ]);
    expect(getAllowedDataBoundaries("direct_llm_api", "workspace")).toEqual([
      "org_approved_cloud",
      "local_only",
      "personal_cloud",
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeJsonResponse({ profiles: [] })),
    );
    renderWithQuery(<V2BackendsGovernancePage workspaceId="ws-1" />);
    await waitFor(() =>
      expect(screen.getByTestId("v2-backends-create-btn")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("v2-backends-create-btn"));
    await screen.findByTestId("v2-backend-create-dialog");

    await chooseSelectOption(
      screen.getByTestId("v2-backend-boundary-select"),
      /local/i,
    );
    expect(
      screen.getByTestId("v2-backend-local-only-checkbox"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS/),
    ).toBeInTheDocument();
    await chooseSelectOption(
      screen.getByTestId("v2-backend-boundary-select"),
      /personal/i,
    );
    expect(screen.getByTestId("v2-backend-boundary-select")).toHaveTextContent(
      /personal/i,
    );
    expect(screen.getByTestId("v2-backend-billing-select")).toHaveTextContent(
      /workspace/i,
    );
    expect(
      screen.queryByTestId("v2-backend-local-only-checkbox"),
    ).not.toBeInTheDocument();
    cleanup();

    // #13c: no production QueryClient bypass remains
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(
        <V2TaskDeliverySection
          workspaceId="ws-1"
          projectId="proj-a"
          taskId="task-a"
        />,
      ),
    ).toThrow(/QueryClient/i);
    errSpy.mockRestore();
  });

  it("does not carry the personal cloud default over to workspace billing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeJsonResponse({ profiles: [] })),
    );
    renderWithQuery(<V2BackendsGovernancePage workspaceId="ws-1" />);
    fireEvent.click(await screen.findByTestId("v2-backends-create-btn"));
    const billing = await screen.findByTestId("v2-backend-billing-select");
    const boundary = screen.getByTestId("v2-backend-boundary-select");
    await chooseSelectOption(billing, /personal/i);
    expect(boundary).toHaveTextContent(/personal cloud/i);
    await chooseSelectOption(billing, /workspace/i);
    expect(boundary).toHaveTextContent(/org-approved cloud/i);
  });
});
