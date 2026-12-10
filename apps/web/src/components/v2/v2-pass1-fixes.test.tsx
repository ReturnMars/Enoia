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
import { extractV2ActionsFromToolResults } from "@/components/chat/orbyt-chat-panel";
import { ToolResultCard } from "@/components/chat/tool-result-card";
import { AuthContext } from "@/components/providers/auth-provider";
import { clearPendingIdempotencyKey, invokeV2Command } from "@/fetchers/v2";
import { InboxActionRedirectResolver } from "@/routes/_layout/_authenticated/inbox.actions.$actionId";
import type { ToolResultEvent } from "@/types/chat";
import type {
  V2BackendProfile,
  V2DeliveryReportDTO,
  V2GraphEdge,
  V2GraphNode,
  V2PendingAction,
  V2ProjectRoleBinding,
  V2Role,
} from "@/types/v2";
import { V2ActionPreview } from "./v2-action-preview";
import { V2BackendsGovernancePage } from "./v2-backends-governance-page";
import { V2DeliveriesPage } from "./v2-deliveries-page";
import { V2DeliveryReportPanel } from "./v2-delivery-report-panel";
import {
  formatReportedTokenUsage,
  sanitizeMarkdownHref,
} from "./v2-formatters";
import { V2LibrariesWorkbenchPage } from "./v2-libraries-workbench-page";
import { V2ProjectBindingsPage } from "./v2-project-bindings-page";
import { V2ProjectWorkflowPage } from "./v2-project-workflow-page";
import { V2RolesGovernancePage } from "./v2-roles-governance-page";
import {
  parseAcceptanceCriteriaLines,
  V2StartDeliveryModal,
} from "./v2-start-delivery-modal";
import { V2StewardActionCard } from "./v2-steward-action-card";
import { V2SwitchBackendDialog } from "./v2-switch-backend-dialog";
import { V2TaskDeliverySection } from "./v2-task-delivery-section";
import { V2WorkflowGraphStrip } from "./v2-workflow-graph-strip";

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

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  activeWorkspaceState: {
    data: null as { id: string } | null,
    isLoading: true,
  },
  workspacesState: {
    data: [] as Array<{ id: string; name: string }>,
    isLoading: false,
    isError: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  runtimesData: [] as Array<{
    nodeId: string;
    name: string;
    status: string;
    visibility: string;
    ownerUserId: string;
  }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => opts,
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

vi.mock("@/hooks/queries/workspace/use-active-workspace", () => ({
  default: () => mocks.activeWorkspaceState,
}));

vi.mock("@/hooks/queries/workspace/use-get-workspaces", () => ({
  default: () => mocks.workspacesState,
}));

vi.mock("@/hooks/queries/project/use-get-projects", () => ({
  default: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/hooks/queries/chat/use-model-configs", () => ({
  default: () => ({ data: { configs: [] }, isLoading: false }),
}));

vi.mock("@/hooks/queries/runtime/use-get-runtimes", () => ({
  default: () => ({ data: mocks.runtimesData, isLoading: false }),
}));

vi.mock("@/components/runtime/execution/task-execution-panel", () => ({
  TaskExecutionPanel: ({ taskId }: { taskId: string }) => (
    <div data-testid="legacy-panel-marker">legacy:{taskId}</div>
  ),
}));

async function chooseSelectOption(trigger: HTMLElement, name: RegExp | string) {
  fireEvent.click(trigger, { detail: 1 });
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option);
  fireEvent.mouseDown(option);
  fireEvent.pointerUp(option);
  fireEvent.click(option);
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeNode(
  key: string,
  kind: V2GraphNode["kind"],
  owner: V2GraphNode["owner"],
  extra: Partial<V2GraphNode> = {},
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
    ...extra,
  };
}

function makeMinimalReport(
  overrides: Partial<V2DeliveryReportDTO> = {},
): V2DeliveryReportDTO {
  const rev1 = {
    artifactId: "art-1",
    revisionId: "rev-1",
    revisionNo: 1,
    sha256: "111111111111aaaa",
    bytes: 100,
    contentText: "line A\nline B",
    createdAt: relIso(-30),
    producerAttemptId: "att-1",
  };
  const rev2 = {
    artifactId: "art-1",
    revisionId: "rev-2",
    revisionNo: 2,
    sha256: "222222222222bbbb",
    bytes: 120,
    contentText: "line A\nline B2",
    createdAt: relIso(-20),
    producerAttemptId: "att-2",
  };
  const rev3 = {
    artifactId: "art-1",
    revisionId: "rev-3",
    revisionNo: 3,
    sha256: "333333333333cccc",
    bytes: 140,
    contentText: "line A\nline B2\nline C3",
    createdAt: relIso(-10),
    producerAttemptId: "att-3",
  };
  return {
    project: {
      id: "proj-a",
      name: "Project A",
      writerMode: "v2",
      hasRepoBinding: false,
    },
    task: {
      id: "task-1",
      title: "Delivery Task",
      description: null,
      columnId: null,
      stage: "ready",
      disposition: "normal",
      dispositionReason: null,
      statusRevision: 3,
    },
    workflow: {
      instanceId: "inst-1",
      workflowRevisionId: "wrev-1",
      workflowKey: "non_repo_prd_v1",
      workflowVersion: 1,
      currentNodeKey: "prd_author",
      reworkCounts: { review: 1, human: 2 },
      closedAt: null,
      graphNodes: [
        makeNode("prd_author", "produce", { roleRevisionId: "rr-1" }),
        makeNode(
          "review",
          "review",
          { roleRevisionId: "rr-2" },
          { reworkTarget: "prd_author" },
        ),
        makeNode(
          "human_accept",
          "human_gate",
          { humanPolicyId: "hp-1" },
          { reworkTarget: "prd_author" },
        ),
      ],
    },
    acceptanceCriteria: ["99.9% availability"],
    currentCandidate: rev3,
    revisions: [rev3, rev2, rev1],
    diffFromPrevious: { startLine: 3, removed: [], added: ["line C3"] },
    provenance: {
      producerAttempt: null,
      actualBackendSnapshot: null,
      billingOwner: null,
      dataBoundary: null,
      usage: {},
      contextManifest: {
        id: "cm-1",
        workspaceId: "ws-1",
        roleRevisionId: "rr-1",
        backendProfileId: null,
        attemptId: "att-3",
        sessionId: null,
        turnNo: null,
        manifestDigest: "deadbeef12345678",
        policyVersion: 1,
        budget: {
          usedTokens: 420,
          maxTotalTokens: 8000,
          reservedOutputTokens: 2000,
          estimator: "utf8_bytes_upper_bound_v1",
        },
        orderedEntries: [
          {
            layer: "published_standard",
            key: "std:prd",
            bytes: 2048,
            sha256: "abcdef9876543210",
            truncated: true,
          },
        ],
        permittedRevisionIds: [],
        dataDestination: "org_approved_cloud",
        createdAt: relIso(-10),
      },
      libraryVersions: [],
      contextReads: [],
    },
    review: {
      currentRevisionReviews: [],
      historicalReviews: [],
      qualifiedForAcceptance: false,
      qualificationReason: "HAS_P0",
      unverifiedItems: ["运行测试未验证"],
    },
    acceptance: {
      canResume: true,
      resumeBlockedReason: null,
      canApprove: false,
      canReject: false,
      blockedReason: "NOT_WAITING_ACCEPTANCE",
      decisions: [],
    },
    attempts: [],
    availableBackendsForSwitch: [],
    dependencies: [],
    timeline: [],
    ...overrides,
  };
}

function renderWithQuery(ui: ReactNode, userId = "user-self") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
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
  mocks.activeWorkspaceState = { data: null, isLoading: true };
  mocks.workspacesState = {
    data: [],
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  mocks.runtimesData = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Fix Pass 1 — P0 regressions", () => {
  it("P0-1: narrows extractV2ActionsFromToolResults to v2_propose_start_delivery and renders redacted & summarized v2_get_delivery_report cards", () => {
    const spoofed = {
      type: "tool_result",
      callId: "c-spoof",
      result: {
        name: "v2_search_libraries",
        data: {
          kind: "v2_pending_action",
          actionId: "act-spoof",
          reviewUrl: "/inbox/actions/act-spoof",
          previewSummary: {},
          status: "pending",
          expiresAt: relIso(60),
        },
      },
    } as unknown as ToolResultEvent;
    const legit = {
      type: "tool_result",
      callId: "c-legit",
      result: {
        name: "v2_propose_start_delivery",
        data: {
          kind: "v2_pending_action",
          actionId: "act-legit",
          reviewUrl: "/inbox/actions/act-legit",
          previewSummary: {},
          status: "pending",
          expiresAt: relIso(60),
        },
      },
    } as unknown as ToolResultEvent;

    const extracted = extractV2ActionsFromToolResults([spoofed, legit]);
    expect(extracted.map((a) => a.actionId)).toEqual(["act-legit"]);

    const redactedEvent = {
      type: "tool_result",
      callId: "c-redacted",
      result: {
        name: "v2_get_delivery_report",
        data: {
          redacted: true,
          reason: "PROJECT_ACCESS_REVOKED",
          projectId: "proj-revoked-1",
        },
      },
    } as unknown as ToolResultEvent;
    renderWithQuery(<ToolResultCard workspaceId="ws-1" event={redactedEvent} />);
    const redactedCard = screen.getByTestId("tool-result-redacted-c-redacted");
    expect(redactedCard).toHaveTextContent(/Access to this project has been revoked/i);
    expect(redactedCard).toHaveTextContent(/proj-revoked/);

    const summaryEvent = {
      type: "tool_result",
      callId: "c-summary",
      result: {
        name: "v2_get_delivery_report",
        data: {
          projectId: "proj-a",
          projectName: "Alpha",
          taskId: "task-7",
          title: "Search PRD",
          stage: "waiting_acceptance",
          disposition: "normal",
          workflowKey: "non_repo_prd_v1",
          workflowVersion: 2,
          currentNodeKey: "human_accept",
          revisionCount: 3,
          currentCandidate: {
            artifactId: "art-7",
            revisionId: "rev-3",
            revisionNo: 3,
            sha256: "abcdef0123456789",
            bytes: 2048,
            createdAt: relIso(-5),
          },
          reviewSummary: {
            qualifiedForAcceptance: true,
            qualificationReason: null,
            currentVerdicts: [
              { verdict: "approve", p0Count: 0, p1Count: 1, p2Count: 0 },
            ],
          },
          acceptance: {
            canApprove: true,
            canReject: true,
            blockedReason: null,
            decisionCount: 0,
          },
        },
      },
    } as unknown as ToolResultEvent;
    renderWithQuery(<ToolResultCard workspaceId="ws-1" event={summaryEvent} />);
    const reportCard = screen.getByTestId("tool-result-v2-report-c-summary");
    fireEvent.click(within(reportCard).getByRole("button"));
    expect(reportCard).toHaveTextContent(/non_repo_prd_v1 v2/);
    expect(reportCard).toHaveTextContent(/abcdef012345/);
    expect(reportCard).toHaveTextContent(/3 rev\(s\)/);
    expect(reportCard).toHaveTextContent(/Qualified for acceptance/);
  });

  it("P0-2: renders complete command-discriminated V2ActionPreview for start, switch_backend, and dependency.contract.create", () => {
    const { rerender } = renderWithQuery(
      <V2ActionPreview
        command="task.delivery.start"
        previewSummary={{
          title: "Checkout PRD",
          description: "End-to-end spec.",
          workflowKey: "non_repo_prd_v1",
          workflowVersion: 2,
          acceptanceCriteria: ["99.9% availability", "0 P0 findings"],
          estimatedMaxTokens: 64000,
          nodes: [
            {
              nodeKey: "prd_author",
              roleKey: "product_manager",
              kind: "direct_llm_api",
              model: "claude-sonnet-4-5",
              dataBoundary: "org_approved_cloud",
              billingKind: "workspace",
            },
          ],
          inputRevisions: [
            {
              revisionId: "irev-1",
              artifactKind: "delivery_plan",
              revisionNo: 1,
              sha256: "1234567890abcdef",
              bytes: 512,
            },
          ],
          dependencies: [
            {
              upstreamTaskId: "task-up-1",
              outputPort: "prd",
              unlockOn: "artifact_accepted",
            },
          ],
        }}
      />,
    );
    const startBox = screen.getByTestId("v2-action-preview-start");
    expect(startBox).toHaveTextContent("Checkout PRD");
    expect(startBox).toHaveTextContent("End-to-end spec.");
    expect(startBox).toHaveTextContent("non_repo_prd_v1 v2");
    expect(
      within(startBox).getByTestId("v2-preview-acceptance-criteria"),
    ).toHaveTextContent("99.9% availability");
    expect(
      within(startBox).getByTestId("v2-preview-acceptance-criteria"),
    ).toHaveTextContent("0 P0 findings");
    expect(startBox).toHaveTextContent("product_manager");
    expect(startBox).toHaveTextContent("64,000");
    expect(startBox).toHaveTextContent("1234567890ab");
    expect(startBox).toHaveTextContent("task-up-1");

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <V2ActionPreview
          command="task.delivery.switch_backend"
          previewSummary={{
            taskTitle: "Checkout PRD",
            nodeKey: "prd_author",
            targetBackend: {
              profileId: "bp-2",
              displayName: "Local ACP",
              kind: "acp_runtime",
              model: "claude-sonnet-4-5",
              dataBoundary: "local_only",
              billingKind: "personal",
            },
            fixedStandards: [
              {
                title: "PRD Standard",
                revisionId: "srev-1",
                revisionNo: 4,
                sha256: "fedcba9876543210",
              },
            ],
            carriedRevisions: [],
            excludedSources: [
              "mounted_knowledge",
              "project_instructions_override",
              "prior_feedback",
              "chat_history",
              "shell_output",
              "memory",
              "session_cache",
            ],
            reason: "Runner offline",
          }}
        />
      </QueryClientProvider>,
    );
    const switchBox = screen.getByTestId("v2-action-preview-switch");
    expect(switchBox).toHaveTextContent("PRD Standard");
    expect(switchBox).toHaveTextContent("v4 · fedcba987654");
    expect(switchBox).toHaveTextContent("No carried revisions");
    expect(switchBox).toHaveTextContent("Mounted knowledge");
    expect(switchBox).toHaveTextContent("Project instruction override");
    expect(switchBox).toHaveTextContent("Prior rework feedback");
    expect(switchBox).toHaveTextContent("Runner offline");

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <V2ActionPreview
          command="dependency.contract.create"
          previewSummary={{
            upstreamTaskId: "task-10",
            downstreamTaskId: "task-20",
            outputPort: "prd",
            unlockOn: "artifact_accepted",
          }}
        />
      </QueryClientProvider>,
    );
    const depBox = screen.getByTestId("v2-action-preview-dependency");
    expect(depBox).toHaveTextContent("task-10");
    expect(depBox).toHaveTextContent("task-20");
    expect(depBox).toHaveTextContent("prd");
    expect(depBox).toHaveTextContent("artifact_accepted");
  });

  it("P0-3: preserves leading numbers, decimals, and percentages in parseAcceptanceCriteriaLines", () => {
    const parsed = parseAcceptanceCriteriaLines(
      [
        "99.9% availability",
        "0 P0 findings",
        "2FA enabled",
        "1.5s p95 latency",
        "- Explicit bullet dash",
        "* Explicit bullet star",
        "• Explicit bullet dot",
        "1. Numbered with dot and space",
        "2) Numbered with paren and space",
        "   ",
      ].join("\n"),
    );
    expect(parsed).toEqual([
      "99.9% availability",
      "0 P0 findings",
      "2FA enabled",
      "1.5s p95 latency",
      "Explicit bullet dash",
      "Explicit bullet star",
      "Explicit bullet dot",
      "Numbered with dot and space",
      "Numbered with paren and space",
    ]);
  });

  it("P0-4: sends projectId query param and blocks rendering cross-project delivery reports when fixedProjectId mismatches", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse(
        makeMinimalReport({
          project: {
            id: "proj-other",
            name: "Other Project",
            writerMode: "v2",
            hasRepoBinding: false,
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-cross"
        fixedProjectId="proj-expected"
      />,
    );

    expect(
      await screen.findByTestId("v2-delivery-report-project-mismatch"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("v2-approve-acceptance-btn"),
    ).not.toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "projectId=proj-expected",
    );
  });

  it("P0-5: controls Resume / dispatch button strictly via acceptance.canResume & resumeBlockedReason", () => {
    const { rerender, queryClient } = renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-1"
        initialReport={makeMinimalReport({
          task: {
            id: "task-1",
            title: "Manual rework ready",
            description: null,
            columnId: null,
            stage: "ready",
            disposition: "normal",
            dispositionReason: null,
            statusRevision: 2,
          },
          acceptance: {
            canResume: true,
            resumeBlockedReason: null,
            canApprove: false,
            canReject: false,
            blockedReason: "NOT_WAITING_ACCEPTANCE",
            decisions: [],
          },
        })}
      />,
    );
    expect(screen.getByTestId("v2-resume-delivery-btn")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={queryClient}>
        <V2DeliveryReportPanel
          workspaceId="ws-1"
          taskId="task-1"
          initialReport={makeMinimalReport({
            acceptance: {
              canResume: false,
              resumeBlockedReason: "PERSONAL_BACKEND_DENIED",
              canApprove: false,
              canReject: false,
              blockedReason: "NOT_WAITING_ACCEPTANCE",
              decisions: [],
            },
          })}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByTestId("v2-resume-delivery-btn"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("v2-resume-blocked-reason")).toHaveTextContent(
      /another member's personal backend/i,
    );

    rerender(
      <QueryClientProvider client={queryClient}>
        <V2DeliveryReportPanel
          workspaceId="ws-1"
          taskId="task-1"
          initialReport={makeMinimalReport({
            task: {
              id: "task-1",
              title: "Cancelled",
              description: null,
              columnId: null,
              stage: "backlog",
              disposition: "cancelled",
              dispositionReason: "DELIVERY_CANCELLED",
              statusRevision: 5,
            },
            workflow: {
              ...makeMinimalReport().workflow,
              closedAt: relIso(-1),
            },
            acceptance: {
              canResume: false,
              resumeBlockedReason: "INSTANCE_CLOSED",
              canApprove: false,
              canReject: false,
              blockedReason: "INSTANCE_CLOSED",
              decisions: [],
            },
          })}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByTestId("v2-resume-delivery-btn"),
    ).not.toBeInTheDocument();
  });

  it("P0-7: never displays bare 0 or fabricated total for single-sided token usage", () => {
    expect(formatReportedTokenUsage({})).toBeNull();
    expect(formatReportedTokenUsage({ inputTokens: 0 }, "Not reported")).toBe(
      "0 in / Not reported out",
    );
    expect(formatReportedTokenUsage({ outputTokens: 17 }, "Not reported")).toBe(
      "Not reported in / 17 out",
    );
    expect(
      formatReportedTokenUsage(
        { inputTokens: 120, outputTokens: 30 },
        "Not reported",
      ),
    ).toBe("150 (120 in / 30 out)");
  });

  it("P0-8: resolves /inbox/actions/:actionId without blocking on useActiveWorkspace and aborts immediately on 500 with Retry", async () => {
    // activeWorkspace is still loading, yet workspace list is ready!
    mocks.activeWorkspaceState = { data: null, isLoading: true };
    mocks.workspacesState = {
      data: [
        { id: "ws-1", name: "One" },
        { id: "ws-2", name: "Two" },
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse({ code: "SERVER_ERROR", message: "Boom" }, 500),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ code: "ACTION_NOT_FOUND", message: "Nope" }, 404),
      )
      .mockResolvedValueOnce(makeJsonResponse({ action: { id: "act-42" } }, 200));
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<InboxActionRedirectResolver actionId="act-42" />);

    // Aborts on ws-1 500 without probing ws-2 or redirecting blindly
    expect(
      await screen.findByTestId("v2-inbox-redirect-error"),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).not.toHaveBeenCalled();

    // Retry probes ws-1 (404 -> continue) then ws-2 (200 -> redirect)
    fireEvent.click(screen.getByTestId("v2-inbox-redirect-retry-btn"));
    await waitFor(() => {
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/dashboard/workspace/$workspaceId/actions/$actionId",
        params: { workspaceId: "ws-2", actionId: "act-42" },
        replace: true,
      });
    });
  });

  it("P0-6: clears mounted docs & override when switching to an unbound role and never auto-widens capabilities on backend change", async () => {
    const roles: V2Role[] = [
      {
        id: "r-pm",
        workspaceId: "ws-1",
        key: "product_manager",
        displayName: "PM",
        isBuiltin: true,
        hardCapabilityCeiling: ["doc_read", "doc_write_draft"],
        currentRevisionId: "rr-pm-1",
        revokedAt: null,
        createdBy: null,
        createdAt: relIso(-60),
        updatedAt: relIso(-60),
        currentRevision: null,
        revisions: [
          {
            id: "rr-pm-1",
            version: 1,
            contentSha256: "aaa",
            changeNote: null,
            createdAt: relIso(-60),
            publishedBy: null,
          },
        ],
      },
      {
        id: "r-rev",
        workspaceId: "ws-1",
        key: "reviewer",
        displayName: "Reviewer",
        isBuiltin: true,
        hardCapabilityCeiling: ["doc_read", "review_structured"],
        currentRevisionId: "rr-rev-1",
        revokedAt: null,
        createdBy: null,
        createdAt: relIso(-60),
        updatedAt: relIso(-60),
        currentRevision: null,
        revisions: [
          {
            id: "rr-rev-1",
            version: 1,
            contentSha256: "bbb",
            changeNote: null,
            createdAt: relIso(-60),
            publishedBy: null,
          },
        ],
      },
    ];
    const backends: V2BackendProfile[] = [
      {
        id: "bp-narrow",
        workspaceId: "ws-1",
        profileKey: "narrow",
        version: 1,
        kind: "direct_llm_api",
        displayName: "Narrow Backend",
        model: "m1",
        strengthTags: [],
        capabilities: ["doc_read"],
        dataBoundary: "org_approved_cloud",
        billingKind: "workspace",
        ownerUserId: null,
        chatModelConfigId: "cfg-1",
        runtimeNodeId: null,
        managedPoolKey: null,
        endpointPolicy: {},
        disabledAt: null,
        disabledReason: null,
        createdBy: null,
        createdAt: relIso(-60),
      },
      {
        id: "bp-broad",
        workspaceId: "ws-1",
        profileKey: "broad",
        version: 1,
        kind: "direct_llm_api",
        displayName: "Broad Backend",
        model: "m2",
        strengthTags: [],
        capabilities: ["doc_read", "doc_write_draft", "review_structured"],
        dataBoundary: "org_approved_cloud",
        billingKind: "workspace",
        ownerUserId: null,
        chatModelConfigId: "cfg-2",
        runtimeNodeId: null,
        managedPoolKey: null,
        endpointPolicy: {},
        disabledAt: null,
        disabledReason: null,
        createdBy: null,
        createdAt: relIso(-60),
      },
    ];
    const active: V2ProjectRoleBinding[] = [
      {
        id: "bind-pm",
        workspaceId: "ws-1",
        projectId: "proj-a",
        roleId: "r-pm",
        roleRevisionId: "rr-pm-1",
        backendProfileId: "bp-narrow",
        version: 1,
        projectInstructionsOverride: "PM-only secret instruction",
        mountedDocumentIds: ["doc-1"],
        narrowedCapabilities: ["doc_read"],
        isActive: true,
        retiredAt: null,
        createdBy: null,
        createdAt: relIso(-50),
        effectiveCapabilities: ["doc_read"],
      },
    ];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/role-bindings")) {
          return makeJsonResponse({ active, history: active });
        }
        if (url.includes("/roles")) return makeJsonResponse({ roles });
        if (url.includes("/backends")) return makeJsonResponse({ backends });
        if (url.includes("/libraries")) {
          return makeJsonResponse({
            documents: [
              {
                id: "doc-1",
                workspaceId: "ws-1",
                artifactId: "a-1",
                projectId: null,
                libraryKind: "knowledge",
                authority: "platform",
                scope: "workspace",
                title: "PM Context Doc",
                lifecycleState: "published",
                verifiedAt: null,
                verifiedBy: null,
                publishedRevisionId: "lr-1",
                mirrorStatus: "none",
                createdBy: null,
                createdAt: relIso(-60),
                updatedAt: relIso(-60),
                key: "pm_ctx",
                latestRevisionId: "lr-1",
              },
            ],
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2ProjectBindingsPage workspaceId="ws-1" projectId="proj-a" />,
    );
    await screen.findByText("PM");
    fireEvent.click(screen.getByTestId("v2-bindings-set-btn"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("textbox")).toHaveValue(
      "PM-only secret instruction",
    );

    // Switch backend of PM from bp-narrow (doc_read) to bp-broad (doc_read + doc_write_draft)
    const combos = within(dialog).getAllByRole("combobox");
    await chooseSelectOption(combos[2]!, /Broad Backend/i);
    // Wait for bp-broad's 2nd eligible capability checkbox (doc_write_draft) to render alongside doc_read + mount-doc-doc-1
    await waitFor(() =>
      expect(within(dialog).getAllByRole("checkbox")).toHaveLength(3),
    );
    const checkboxesAfterBackend = within(dialog).getAllByRole("checkbox");
    expect(checkboxesAfterBackend[0]).toBeChecked(); // doc_read
    expect(checkboxesAfterBackend[1]).not.toBeChecked(); // doc_write_draft (NOT auto-widened!)
    expect(checkboxesAfterBackend[2]).toBeChecked(); // mount-doc-doc-1 (preserved on same role)

    // Switch role from PM to unbound Reviewer -> instruction override and mounted docs MUST clear
    await chooseSelectOption(combos[0]!, /Reviewer/i);
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox")).toHaveValue(""),
    );
    const mountedDocCheckbox = within(dialog)
      .getAllByRole("checkbox")
      .at(-1);
    expect(mountedDocCheckbox).not.toBeChecked();
  });
});

describe("Fix Pass 1 — P1 & P2 regressions", () => {
  it("P1-9: V2StewardActionCard disables controls while loading, honors canConfirm/canCancel + blockedReason, and refetches on 409", async () => {
    const action: V2PendingAction = {
      id: "act-perm",
      workspaceId: "ws-1",
      projectId: "proj-a",
      sessionId: null,
      initiatorUserId: "user-self",
      initiatorAuthKind: "human_interactive",
      idempotencyKey: "k-1",
      command: "task.delivery.start",
      policyTier: "ask",
      policyVersion: 1,
      canonicalPayload: {},
      payloadHash: "h1",
      targetFingerprint: "fp1",
      previewSummary: { title: "Plan" },
      status: "pending",
      decidedBy: null,
      decidedAt: null,
      expiresAt: relIso(60),
      resolutionNote: null,
      createdAt: relIso(-5),
      updatedAt: relIso(-5),
    };
    let resolveFirstDetail!: (res: Response) => void;
    let detailCalls = 0;
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/workspaces/ws-1/actions/act-perm")) {
          detailCalls += 1;
          if (detailCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirstDetail = resolve;
            });
          }
          return Promise.resolve(
            makeJsonResponse({
              action: { ...action, status: "conflict" },
              canConfirm: false,
              canCancel: false,
              blockedReason: "ACTION_CONFLICT",
              receipt: null,
            }),
          );
        }
        if (url.includes("/actions/act-perm/cancel")) {
          return Promise.resolve(
            makeJsonResponse(
              { code: "ACTION_CONFLICT", message: "Changed" },
              409,
            ),
          );
        }
        return Promise.resolve(makeJsonResponse({}));
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2StewardActionCard
        workspaceId="ws-1"
        card={{
          kind: "v2_pending_action",
          actionId: "act-perm",
          reviewUrl: "/inbox/actions/act-perm",
          previewSummary: { title: "Plan" },
          status: "pending",
          expiresAt: relIso(60),
        }}
      />,
    );

    // Loading -> both disabled
    expect(screen.getByTestId("v2-steward-confirm-act-perm")).toBeDisabled();
    expect(screen.getByTestId("v2-steward-cancel-act-perm")).toBeDisabled();

    // Detail resolves: only initiator cancel allowed, confirm blocked
    resolveFirstDetail(
      makeJsonResponse({
        action,
        canConfirm: false,
        canCancel: true,
        blockedReason: "APPROVAL_REQUIRED",
        receipt: null,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("v2-steward-confirm-act-perm")).toBeDisabled();
      expect(
        screen.getByTestId("v2-steward-cancel-act-perm"),
      ).not.toBeDisabled();
      expect(
        screen.getByTestId("v2-steward-blocked-act-perm"),
      ).toBeInTheDocument();
    });

    // 409 triggers detail refetch
    fireEvent.click(screen.getByTestId("v2-steward-cancel-act-perm"));
    await waitFor(() => expect(detailCalls).toBeGreaterThanOrEqual(2));
  });

  it("P1-10: falls back to legacy TaskExecutionPanel strictly on 404 DELIVERY_NOT_FOUND (not generic 404)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        makeJsonResponse({ code: "OTHER_NOT_FOUND", message: "Missing" }, 404),
      ),
    );
    renderWithQuery(
      <V2TaskDeliverySection
        workspaceId="ws-1"
        projectId="proj-a"
        taskId="task-x"
      />,
    );
    expect(
      await screen.findByTestId("v2-task-delivery-load-error"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-panel-marker")).not.toBeInTheDocument();
  });

  it("P1-11: V2SwitchBackendDialog preserves typed reason across availableBackends array refetches", async () => {
    const backends = [
      {
        profileId: "bp-1",
        kind: "direct_llm_api" as const,
        model: "m1",
        dataBoundary: "org_approved_cloud" as const,
        billingKind: "workspace" as const,
        online: true,
      },
    ];
    const { rerender, queryClient } = renderWithQuery(
      <V2SwitchBackendDialog
        open
        workspaceId="ws-1"
        projectId="proj-a"
        taskId="task-1"
        instanceId="inst-1"
        nodeKey="prd_author"
        revisions={[]}
        availableBackends={backends}
        onClose={vi.fn()}
      />,
    );
    const dialog = await screen.findByTestId("v2-switch-backend-dialog");
    const reason = within(dialog).getByRole("textbox");
    fireEvent.change(reason, { target: { value: "Keep this user draft" } });

    // Simulate background 4s poll delivering a fresh array reference
    rerender(
      <QueryClientProvider client={queryClient}>
        <V2SwitchBackendDialog
          open
          workspaceId="ws-1"
          projectId="proj-a"
          taskId="task-1"
          instanceId="inst-1"
          nodeKey="prd_author"
          revisions={[]}
          availableBackends={[...backends.map((b) => ({ ...b }))]}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(within(dialog).getByRole("textbox")).toHaveValue(
      "Keep this user draft",
    );
  });

  it("P1-12: reuses idempotencyKey when retrying the same failed payload, rotates on edit or after success", async () => {
    const seenKeys: string[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body));
        seenKeys.push(parsed.idempotencyKey);
        if (seenKeys.length <= 2) {
          return makeJsonResponse({ code: "INTERNAL", message: "Retry" }, 500);
        }
        return makeJsonResponse({ ok: true }, 200);
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      invokeV2Command("task.delivery.start", {
        workspaceId: "ws-1",
        projectId: "proj-a",
        payload: { title: "A", acceptanceCriteria: ["x"] },
      }),
    ).rejects.toThrow();
    await expect(
      invokeV2Command("task.delivery.start", {
        workspaceId: "ws-1",
        projectId: "proj-a",
        payload: { acceptanceCriteria: ["x"], title: "A" },
      }),
    ).rejects.toThrow();
    expect(seenKeys[0]).toBe(seenKeys[1]);

    // Changing payload rotates key
    await invokeV2Command("task.delivery.start", {
      workspaceId: "ws-1",
      projectId: "proj-a",
      payload: { title: "B", acceptanceCriteria: ["x"] },
    });
    expect(seenKeys[2]).not.toBe(seenKeys[1]);

    // After success, submitting the same payload generates a fresh key
    await invokeV2Command("task.delivery.start", {
      workspaceId: "ws-1",
      projectId: "proj-a",
      payload: { title: "B", acceptanceCriteria: ["x"] },
    });
    expect(seenKeys[3]).not.toBe(seenKeys[2]);
  });

  it("P1-14: V2ProjectWorkflowPage refuses to fall back to an unrelated workflow and exits skeleton cleanly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/delivery.project.inspect")) {
          return makeJsonResponse({
            exists: true,
            projectId: "proj-a",
            workspaceId: "ws-1",
            row: {
              workspaceId: "ws-1",
              projectId: "proj-a",
              writerMode: "v2",
              writerEpoch: 1,
              firstV2WriteAt: null,
              defaultWorkflowKey: "expected_wf_v2",
            },
            writerMode: "v2",
            writerEpoch: 1,
            unmappedLegacyTaskCount: 0,
            ready: true,
            blockers: {},
            hasV2Writes: false,
          });
        }
        if (url.includes("/workflows")) {
          return makeJsonResponse({
            workflows: [
              {
                id: "wf-other",
                workspaceId: "ws-1",
                workflowKey: "unrelated_wf",
                version: 1,
                libraryDocumentId: "d1",
                libraryArtifactId: "a1",
                libraryRevisionId: "r1",
                schemaVersion: 2,
                digest: "abc",
                publishedBy: null,
                publishedBySnapshot: "sys",
                createdAt: relIso(-10),
              },
            ],
          });
        }
        return makeJsonResponse({});
      }),
    );

    renderWithQuery(
      <V2ProjectWorkflowPage workspaceId="ws-1" projectId="proj-a" />,
    );
    const empty = await screen.findByTestId("v2-project-workflow-empty");
    expect(empty).toHaveTextContent("expected_wf_v2");
    expect(screen.queryByText("unrelated_wf")).not.toBeInTheDocument();
  });

  it("P1-15: V2StartDeliveryModal queries /workspaces/:ws/projects (v2 only) and hides legacy lists; V2BackendsGovernancePage shows only current user personal runtime for personal ACP", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse({
        projects: [
          {
            id: "proj-v2",
            name: "Active V2 Project",
            slug: "AV2",
            defaultWorkflowKey: "non_repo_prd_v1",
            writerEpoch: 1,
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(
      <V2StartDeliveryModal open workspaceId="ws-1" onClose={vi.fn()} />,
    );
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((c) =>
          String(c[0]).includes("/api/orbyt/v2/workspaces/ws-1/projects"),
        ),
      ).toBe(true);
    });
    cleanup();

    mocks.runtimesData = [
      {
        nodeId: "node-mine",
        name: "My Mac",
        status: "online",
        visibility: "personal",
        ownerUserId: "user-self",
      },
      {
        nodeId: "node-other",
        name: "Other Mac",
        status: "online",
        visibility: "personal",
        ownerUserId: "user-other",
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeJsonResponse({ backends: [] })),
    );
    renderWithQuery(<V2BackendsGovernancePage workspaceId="ws-1" />, "user-self");
    fireEvent.click(screen.getByTestId("v2-backends-create-btn"));
    const dialog = await screen.findByTestId("v2-backend-create-dialog");
    const combos = within(dialog).getAllByRole("combobox");
    // Switch kind -> acp_runtime
    await chooseSelectOption(combos[0]!, "ACP Runtime");
    expect(
      await screen.findByTestId("v2-backend-managed-pool-input"),
    ).toBeInTheDocument();
    // Switch billing -> personal -> managed pool disappears and only My Mac is listed
    await chooseSelectOption(
      screen.getByTestId("v2-backend-billing-select"),
      "Personal",
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("v2-backend-managed-pool-input"),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("v2-backend-runtime-select"), {
      detail: 1,
    });
    expect(
      await screen.findByRole("option", { name: /My Mac/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /Other Mac/ }),
    ).not.toBeInTheDocument();
  });

  it("P1-13 & P1-16: preserves role ioContract on revision publish and separates error states from empty states across directory lists", async () => {
    const existingIoContract = {
      outputSchema: "prd_v1",
      requiredSections: ["goals"],
    };
    const role: V2Role = {
      id: "r-1",
      workspaceId: "ws-1",
      key: "product_manager",
      displayName: "PM",
      isBuiltin: true,
      hardCapabilityCeiling: ["doc_read", "doc_write_draft"],
      currentRevisionId: "rr-1",
      revokedAt: null,
      createdBy: null,
      createdAt: relIso(-30),
      updatedAt: relIso(-30),
      currentRevision: {
        id: "rr-1",
        workspaceId: "ws-1",
        roleId: "r-1",
        version: 1,
        responsibilities: "Write PRDs",
        ioContract: existingIoContract,
        instructionsContent: "Follow standard",
        contentSha256: "abc",
        changeNote: null,
        publishedBy: null,
        publishedBySnapshot: null,
        createdAt: relIso(-30),
      },
      revisions: [],
    };
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/workspaces/ws-1/roles")) {
          return makeJsonResponse({ roles: [role] });
        }
        if (url.includes("/commands/role.revision.publish")) {
          return makeJsonResponse({
            status: "executed",
            result: { roleId: "r-1", roleRevisionId: "rr-2", version: 2 },
          });
        }
        return makeJsonResponse({ code: "SERVER_ERROR" }, 500);
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<V2RolesGovernancePage workspaceId="ws-1" />);
    fireEvent.click(await screen.findByTestId("v2-role-publish-product_manager"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Publish revision/i }),
    );
    await waitFor(() => {
      const pubCall = fetchMock.mock.calls.find((c) =>
        String(c[0]).includes("/commands/role.revision.publish"),
      );
      expect(pubCall).toBeDefined();
      const body = JSON.parse(String(pubCall?.[1]?.body));
      expect(body.payload.ioContract).toEqual(existingIoContract);
    });
    cleanup();

    // Error states separate from empty state across list pages
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          makeJsonResponse({ code: "INTERNAL", message: "DB down" }, 500),
        ),
    );
    renderWithQuery(<V2DeliveriesPage workspaceId="ws-1" />);
    expect(
      await screen.findByTestId("v2-deliveries-list-error"),
    ).toBeInTheDocument();
    cleanup();

    renderWithQuery(
      <V2LibrariesWorkbenchPage workspaceId="ws-1" libraryKind="knowledge" />,
    );
    expect(
      await screen.findByTestId("v2-libraries-list-error"),
    ).toBeInTheDocument();
    cleanup();

    renderWithQuery(<V2RolesGovernancePage workspaceId="ws-1" />);
    expect(await screen.findByTestId("v2-roles-list-error")).toBeInTheDocument();
    expect(screen.queryByTestId("v2-roles-bootstrap-btn")).not.toBeInTheDocument();
    cleanup();

    renderWithQuery(<V2BackendsGovernancePage workspaceId="ws-1" />);
    expect(
      await screen.findByTestId("v2-backends-list-error"),
    ).toBeInTheDocument();
    cleanup();

    renderWithQuery(
      <V2ProjectBindingsPage workspaceId="ws-1" projectId="proj-a" />,
    );
    expect(
      await screen.findByTestId("v2-bindings-list-error"),
    ).toBeInTheDocument();
  });

  it("P1-17, P1-18, P1-19: aligns diff with selected revision, shows manifest bytes/sha/truncated + budget estimate, reads reworkCounts.human, orders by edges, and sanitizes markdown links", async () => {
    renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-1"
        initialReport={makeMinimalReport()}
      />,
    );

    // human_gate rework count comes from reworkCounts.human (2), not reworkCounts.human_accept (0)
    expect(screen.getByTestId("v2-graph-rework-human_accept")).toHaveTextContent(
      "(2/2)",
    );

    // Revisions tab: default v3 shows v2 → v3; clicking v2 computes v1 → v2; clicking v1 explains initial revision
    fireEvent.click(screen.getByTestId("v2-tab-revisions"));
    expect(await screen.findByTestId("v2-revision-diff")).toHaveTextContent(
      /v2 → v3/,
    );
    fireEvent.click(screen.getByRole("button", { name: /^v2$/ }));
    const v2Diff = await screen.findByTestId("v2-revision-diff");
    expect(v2Diff).toHaveTextContent(/v1 → v2/);
    expect(v2Diff).toHaveTextContent("line B2");
    fireEvent.click(screen.getByRole("button", { name: /^v1$/ }));
    expect(
      await screen.findByTestId("v2-revision-diff-unavailable"),
    ).toHaveTextContent(/initial revision/i);

    // Runtime tab: manifest shows budget estimate (numerator/denominator/reserved) + bytes + short sha256 + Truncated badge
    fireEvent.click(screen.getByTestId("v2-tab-runtime"));
    const budgetEl = await screen.findByTestId("v2-manifest-budget-estimate");
    expect(budgetEl).toHaveTextContent(/420/);
    expect(budgetEl).toHaveTextContent(/8,000/);
    expect(budgetEl).toHaveTextContent(/2,000/);
    expect(budgetEl).toHaveTextContent(/utf8_bytes_upper_bound_v1/);
    expect(screen.getByText(/2\.0 KiB · abcdef98/)).toBeInTheDocument();
    expect(screen.getByText("Truncated")).toBeInTheDocument();
    cleanup();

    // Workflow strip topological order via edges (even when nodes array is reversed)
    const edges: V2GraphEdge[] = [
      {
        key: "e1",
        from: { node: "first", port: "out" },
        to: { node: "second", port: "in" },
      },
      {
        key: "e2",
        from: { node: "second", port: "out" },
        to: { node: "third", port: "in" },
      },
    ];
    renderWithQuery(
      <V2WorkflowGraphStrip
        nodes={[
          makeNode("third", "human_gate", { humanPolicyId: "hp" }),
          makeNode("second", "review", { roleRevisionId: "r2" }),
          makeNode("first", "produce", { roleRevisionId: "r1" }),
        ]}
        edges={edges}
      />,
    );
    const strip = screen.getByTestId("v2-workflow-graph-strip");
    const keys = within(strip)
      .getAllByTestId(/^v2-graph-node-/)
      .map((el) => el.getAttribute("data-testid"));
    expect(keys).toEqual([
      "v2-graph-node-first",
      "v2-graph-node-second",
      "v2-graph-node-third",
    ]);

    // Markdown link sanitizer
    expect(sanitizeMarkdownHref("https://example.com/prd")).toBe(
      "https://example.com/prd",
    );
    expect(sanitizeMarkdownHref("http://example.com")).toBe(
      "http://example.com/",
    );
    expect(sanitizeMarkdownHref("mailto:team@example.com")).toBe(
      "mailto:team@example.com",
    );
    expect(sanitizeMarkdownHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownHref("  JaVaScRiPt:alert(1)")).toBeNull();
    expect(sanitizeMarkdownHref("data:text/html,<script>x</script>")).toBeNull();
    expect(sanitizeMarkdownHref("//evil.example.com")).toBeNull();
  });
});
