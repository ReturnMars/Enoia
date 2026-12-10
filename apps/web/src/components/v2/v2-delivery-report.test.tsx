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
import type { V2DeliveryReportDTO, V2GraphNode } from "@/types/v2";
import { V2DeliveryReportPanel } from "./v2-delivery-report-panel";
import { V2SwitchBackendDialog } from "./v2-switch-backend-dialog";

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

const BASE_NOW_MS = Date.now();
const relIso = (offsetMin: number) =>
  new Date(BASE_NOW_MS + offsetMin * 60_000).toISOString();

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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

function makeReport(
  overrides: Partial<V2DeliveryReportDTO> = {},
): V2DeliveryReportDTO {
  const rev1 = {
    artifactId: "art-1",
    revisionId: "rev-1",
    revisionNo: 1,
    sha256: "00001111222233334444555566667777",
    bytes: 2048,
    contentText: "# Checkout PRD\n\nInitial draft line.",
    createdAt: relIso(-55),
    producerAttemptId: "att-1",
  };
  const rev2 = {
    artifactId: "art-1",
    revisionId: "rev-2",
    revisionNo: 2,
    sha256: "abcdef1234567890fedcba0987654321",
    bytes: 4096,
    contentText: "# Checkout PRD\n\n## Goals\nReduce checkout friction.",
    createdAt: relIso(-42),
    producerAttemptId: "att-3",
  };
  const producerAttempt: V2DeliveryReportDTO["attempts"][number] = {
    id: "att-3",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    instanceId: "inst-1",
    roleRevisionId: "rrev-pm-1",
    backendProfileId: "bp-1",
    nodeKey: "prd_author",
    attemptNo: 2,
    fence: 2,
    state: "succeeded",
    actualBackendSnapshot: {
      profileId: "bp-1",
      kind: "direct_llm_api",
      model: "claude-sonnet-4-5",
      billingKind: "workspace",
      dataBoundary: "org_approved_cloud",
    },
    billingOwner: { kind: "workspace", workspaceId: "ws-1" },
    grantedCapabilities: ["doc_read", "doc_write_draft"],
    dataBoundary: "org_approved_cloud",
    executionRef: "req-author-3",
    leaseExpiresAt: null,
    releasedAt: relIso(-42),
    releaseEvidence: null,
    usage: null,
    errorCode: null,
    errorMessage: null,
    initiatedBy: "user-1",
    createdAt: relIso(-45),
    updatedAt: relIso(-42),
    reconcileRequired: false,
    pauseReason: null,
  };

  return {
    project: {
      id: "proj-1",
      name: "Checkout Initiative",
      writerMode: "v2",
      hasRepoBinding: false,
    },
    task: {
      id: "task-1",
      title: "Checkout Redesign PRD",
      description: "Define the 1-step checkout flow without a Git repo.",
      columnId: "col-accept",
      stage: "waiting_acceptance",
      disposition: "normal",
      dispositionReason: null,
      statusRevision: 7,
    },
    workflow: {
      instanceId: "inst-1",
      workflowRevisionId: "wrev-1",
      workflowKey: "prd_delivery",
      workflowVersion: 1,
      currentNodeKey: "human_accept",
      reworkCounts: { prd_author: 1 },
      closedAt: null,
      graphNodes: [
        makeGraphNode("human_entry", "human_gate", {
          humanPolicyId: "human_start",
        }),
        makeGraphNode("prd_author", "produce", {
          roleRevisionId: "rrev-pm-1",
        }),
        makeGraphNode("independent_review", "review", {
          roleRevisionId: "rrev-rev-1",
        }),
        makeGraphNode("human_accept", "human_gate", {
          humanPolicyId: "human_accept",
        }),
      ],
    },
    acceptanceCriteria: [
      "Covers desktop and mobile checkout flow",
      "Specifies error recovery and payment retry limits",
    ],
    currentCandidate: rev2,
    revisions: [rev2, rev1],
    diffFromPrevious: {
      startLine: 1,
      removed: ["Initial draft line."],
      added: ["## Goals", "Reduce checkout friction."],
    },
    provenance: {
      producerAttempt,
      actualBackendSnapshot: producerAttempt.actualBackendSnapshot,
      billingOwner: { kind: "workspace", workspaceId: "ws-1" },
      dataBoundary: "org_approved_cloud",
      usage: {},
      contextManifest: {
        id: "cm-1",
        workspaceId: "ws-1",
        roleRevisionId: "rrev-pm-1",
        backendProfileId: "bp-1",
        attemptId: "att-3",
        sessionId: null,
        turnNo: null,
        manifestDigest: "feedbeef1234567890",
        policyVersion: 1,
        budget: {
          maxTotalTokens: 32000,
          usedTokens: 3200,
          reservedOutputTokens: 4096,
          estimator: "utf8_bytes_upper_bound_v1",
        },
        orderedEntries: [
          {
            layer: "L1_system_rules",
            key: "standard:prd-quality",
            artifactRevisionId: "lrev-3",
            required: true,
            bytes: 1200,
            sha256: "11223344556677889900aabbccddeeff",
            included: true,
          },
          {
            layer: "L2_human_confirmed_plan",
            key: "plan:confirmed",
            required: true,
            bytes: 2000,
            included: true,
          },
        ],
        permittedRevisionIds: ["lrev-3"],
        dataDestination: "org_approved_cloud",
        createdAt: relIso(-45),
      },
      libraryVersions: [
        {
          documentId: "doc-std-1",
          title: "PRD Quality Standard",
          libraryKind: "standard",
          revisionId: "lrev-3",
          revisionNo: 3,
          sha256: "11223344556677889900aabbccddeeff",
        },
      ],
      contextReads: [
        {
          workspaceId: "ws-1",
          manifestId: "cm-1",
          seq: 1,
          artifactRevisionId: "lrev-3",
          section: "SLA Checklist",
          fragmentSha256: "aaaa1111bbbb2222cccc3333",
          bytes: 1200,
          deliveredAt: relIso(-44),
        },
      ],
    },
    review: {
      currentRevisionReviews: [
        {
          id: "rrev-2",
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          attemptId: "att-4",
          subjectArtifactId: "art-1",
          subjectRevisionId: "rev-2",
          kind: "review",
          verdict: "approve",
          p0Count: 0,
          p1Count: 1,
          p2Count: 0,
          findings: {
            summary:
              "All acceptance criteria addressed with clear error bounds.",
            p0: [],
            p1: [
              {
                location: "Retry Policy",
                scenario: "Clarify guest retry backoff",
                impact: "Add explicit jitter interval for retries.",
              },
            ],
            p2: [],
          },
          isolationProof: {
            mode: "direct_llm_api",
            freshRequestChain: true,
            requestId: "req-chain-9988",
            readOnlyCapabilities: true,
          },
          evidenceRefs: [],
          isIndependent: true,
          createdAt: relIso(-40),
        },
      ],
      historicalReviews: [
        {
          id: "rrev-1",
          workspaceId: "ws-1",
          projectId: "proj-1",
          taskId: "task-1",
          attemptId: "att-2",
          subjectArtifactId: "art-1",
          subjectRevisionId: "rev-1",
          kind: "review",
          verdict: "request_changes",
          p0Count: 1,
          p1Count: 0,
          p2Count: 0,
          findings: {
            summary: "Old v1 review — missing payment retry bounds.",
            p0: [
              {
                location: "Payment Retry",
                scenario: "Missing payment retry SLA",
                impact: "Must define max attempts.",
              },
            ],
            p1: [],
            p2: [],
          },
          isolationProof: {
            mode: "acp_runtime",
            acpSessionId: "acp-sess-old-1",
            runtimeNodeId: "node-mac-1",
            readOnlyCapabilities: true,
          },
          evidenceRefs: [],
          isIndependent: true,
          createdAt: relIso(-52),
        },
      ],
      qualifiedForAcceptance: true,
      qualificationReason: null,
      unverifiedItems: [
        "Load-test confirmation against production payment gateway",
        "Legal copy sign-off for EU VAT disclosure",
      ],
    },
    acceptance: {
      canResume: false,
      resumeBlockedReason: "NODE_NOT_EXECUTABLE",
      canApprove: true,
      canReject: true,
      blockedReason: null,
      decisions: [],
    },
    attempts: [
      producerAttempt,
      {
        ...producerAttempt,
        id: "att-4",
        nodeKey: "independent_review",
        attemptNo: 1,
        fence: 1,
        executionRef: "req-review-4",
      },
    ],
    availableBackendsForSwitch: [
      {
        profileId: "bp-2",
        kind: "acp_runtime",
        model: "claude-sonnet-4-5",
        billingKind: "personal",
        dataBoundary: "local_only",
        online: true,
      },
      {
        profileId: "bp-3",
        kind: "acp_runtime",
        model: "gpt-5.4",
        billingKind: "workspace",
        dataBoundary: "org_approved_cloud",
        online: false,
      },
    ],
    dependencies: [
      {
        id: "dep-1",
        workspaceId: "ws-1",
        projectId: "proj-1",
        upstreamTaskId: "task-0",
        downstreamTaskId: "task-1",
        outputPort: "prd",
        unlockOn: "artifact_accepted",
        repoId: null,
        targetRef: null,
        status: "satisfied",
        satisfiedRevisionId: "rev-0-final-sha",
        satisfiedAt: relIso(-120),
        createdBy: "user-1",
        createdAt: relIso(-130),
      },
    ],
    timeline: [
      {
        at: relIso(-60),
        type: "delivery_started",
        data: { workflowKey: "prd_delivery", version: 1 },
      },
      {
        at: relIso(-40),
        type: "review_recorded",
        data: { verdict: "approve", revisionNo: 2 },
      },
    ],
    ...overrides,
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

describe("V2DeliveryReportPanel", () => {
  it("renders server-locked provenance, never displays 0 for unreported token usage, separates historical disqualified reviews, and renders server unverified items", async () => {
    const report = makeReport();
    renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-1"
        initialReport={report}
      />,
    );

    expect(screen.getByTestId("v2-delivery-report-panel")).toBeInTheDocument();
    expect(screen.getByText("Repo-less delivery")).toBeInTheDocument();
    expect(screen.getByText("prd_delivery v1")).toBeInTheDocument();

    // Server-locked provenance card
    const provenance = screen.getByTestId("v2-provenance-evidence-card");
    expect(within(provenance).getByText("Server-locked")).toBeInTheDocument();
    expect(
      within(provenance).getByTestId("v2-provenance-candidate"),
    ).toHaveTextContent(/v2.*abcdef123456.*4\.0 KiB/);
    expect(within(provenance).getByText(/Direct LLM API/)).toBeInTheDocument();
    expect(
      within(provenance).getByText(/claude-sonnet-4-5/),
    ).toBeInTheDocument();
    expect(within(provenance).getByText("Workspace")).toBeInTheDocument();
    expect(
      within(provenance).getByText("Org-approved cloud"),
    ).toBeInTheDocument();
    expect(
      within(provenance).getByText(/PRD Quality Standard/),
    ).toBeInTheDocument();
    // Critical: unreported token usage MUST display "Not reported", never "0"
    expect(within(provenance).getByText("Not reported")).toBeInTheDocument();
    expect(within(provenance).queryByText(/^0$/)).not.toBeInTheDocument();

    // Server unverified items always displayed
    const unverified = screen.getByTestId("v2-unverified-items");
    expect(
      within(unverified).getByText(
        "Load-test confirmation against production payment gateway",
      ),
    ).toBeInTheDocument();
    expect(
      within(unverified).getByText("Legal copy sign-off for EU VAT disclosure"),
    ).toBeInTheDocument();

    // Current revision review + Direct API isolation proof
    expect(
      screen.getByText(
        "All acceptance criteria addressed with clear error bounds.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Clarify guest retry backoff/),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("v2-isolation-proof-rrev-2"),
    ).toHaveTextContent(/Direct API fresh request chain/);

    // Historical review is collapsed and separated as superseded/disqualified
    expect(
      screen.queryByText("Old v1 review — missing payment retry bounds."),
    ).not.toBeInTheDocument();
    const historicalSection = screen.getByTestId(
      "v2-historical-reviews-section",
    );
    fireEvent.click(within(historicalSection).getByRole("button"));
    expect(
      await screen.findByText("Old v1 review — missing payment retry bounds."),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("v2-isolation-proof-rrev-1"),
    ).toHaveTextContent(/ACP isolated session/);

    // Switch to Revisions & Diff tab
    fireEvent.click(screen.getByTestId("v2-tab-revisions"));
    expect(await screen.findByText(/Initial draft line\./)).toBeInTheDocument();
    expect(
      screen.getAllByText(/Reduce checkout friction\./).length,
    ).toBeGreaterThanOrEqual(2);

    // Switch to Runs, Context & Dependencies tab
    fireEvent.click(screen.getByTestId("v2-tab-runtime"));
    expect(await screen.findByText(/task-0/)).toBeInTheDocument();
    expect(screen.getByText(/artifact_accepted/)).toBeInTheDocument();
    expect(screen.getByText(/rev-0-fina/)).toBeInTheDocument();
    expect(screen.getByText(/SLA Checklist/)).toBeInTheDocument();

    // Switch to Timeline tab
    fireEvent.click(screen.getByTestId("v2-tab-timeline"));
    expect(await screen.findByText(/delivery_started/)).toBeInTheDocument();
  });

  it("freezes candidateRevisionId and expectedStatusRevision at dialog open time even if report updates underneath, and sends compliant JSON POST", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/task.acceptance.approve")) {
          return makeJsonResponse({
            mode: "executed",
            commandId: "task.acceptance.approve",
            result: { decisionId: "dec-1", stage: "done" },
          });
        }
        return makeJsonResponse(makeReport());
      });
    vi.stubGlobal("fetch", fetchMock);

    const initial = makeReport();
    const { rerender, queryClient } = renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-1"
        initialReport={initial}
      />,
    );

    // Open Approve modal -> freezes candidateRevisionId="rev-2", expectedStatusRevision=7
    fireEvent.click(screen.getByTestId("v2-approve-acceptance-btn"));
    const dialog = await screen.findByTestId("v2-acceptance-dialog-approve");
    expect(
      within(dialog).getByTestId("v2-acceptance-frozen-snapshot"),
    ).toHaveTextContent("v2 · rev#7");

    // Simulate upstream report drifting to v3 / statusRevision 8 while modal stays open
    const rev3 = {
      ...initial.currentCandidate!,
      revisionId: "rev-3",
      revisionNo: 3,
      sha256: "99998888777766665555444433332222",
    };
    const drifted = makeReport({
      task: { ...initial.task, statusRevision: 8 },
      currentCandidate: rev3,
      revisions: [rev3, ...initial.revisions],
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <V2DeliveryReportPanel
          workspaceId="ws-1"
          taskId="task-1"
          initialReport={drifted}
        />
      </QueryClientProvider>,
    );

    // Frozen snapshot inside open dialog MUST remain v2 · rev#7
    expect(
      within(dialog).getByTestId("v2-acceptance-frozen-snapshot"),
    ).toHaveTextContent("v2 · rev#7");

    // Submit approval -> MUST send frozen rev-2 & statusRevision 7!
    fireEvent.click(screen.getByTestId("v2-acceptance-submit-approve"));

    await waitFor(() => {
      const approveCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes(
          "/api/orbyt/v2/commands/task.acceptance.approve",
        ),
      );
      expect(approveCall).toBeDefined();
      const init = approveCall?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
        "application/json",
      );
      const parsed = JSON.parse(String(init.body));
      expect(parsed.workspaceId).toBe("ws-1");
      expect(parsed.projectId).toBe("proj-1");
      expect(typeof parsed.idempotencyKey).toBe("string");
      expect(parsed.idempotencyKey.length).toBeGreaterThan(8);
      expect(parsed.payload).toMatchObject({
        taskId: "task-1",
        instanceId: "inst-1",
        candidateRevisionId: "rev-2",
        expectedStatusRevision: 7,
      });
    });
  });

  it("enforces non-empty rejection reason, surfaces 409 STALE_CANDIDATE drift alert with Refresh action, and honors server blockedReason", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/task.acceptance.reject")) {
          return makeJsonResponse(
            {
              code: "STALE_CANDIDATE",
              message: "A newer candidate revision exists.",
            },
            409,
          );
        }
        return makeJsonResponse(makeReport());
      });
    vi.stubGlobal("fetch", fetchMock);

    // First verify disabled state when server blocks acceptance
    const blockedReport = makeReport({
      acceptance: {
        canResume: false,
        resumeBlockedReason: "NODE_NOT_EXECUTABLE",
        canApprove: false,
        canReject: false,
        blockedReason: "REVIEW_EVIDENCE_REQUIRED",
        decisions: [],
      },
    });
    const { rerender, queryClient } = renderWithQuery(
      <V2DeliveryReportPanel
        workspaceId="ws-1"
        taskId="task-1"
        initialReport={blockedReport}
      />,
    );
    expect(screen.getByTestId("v2-approve-acceptance-btn")).toBeDisabled();
    expect(screen.getByTestId("v2-reject-acceptance-btn")).toBeDisabled();
    expect(
      screen.getByTestId("v2-acceptance-blocked-reason"),
    ).toBeInTheDocument();

    // Now render an actionable report and open Reject modal
    rerender(
      <QueryClientProvider client={queryClient}>
        <V2DeliveryReportPanel
          workspaceId="ws-1"
          taskId="task-1"
          initialReport={makeReport()}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("v2-reject-acceptance-btn"));
    const dialog = await screen.findByTestId("v2-acceptance-dialog-reject");

    // Empty reason -> submit disabled
    expect(screen.getByTestId("v2-acceptance-submit-reject")).toBeDisabled();

    const textarea = within(dialog).getByRole("textbox");
    fireEvent.change(textarea, {
      target: { value: "Missing latency SLA table." },
    });
    expect(
      screen.getByTestId("v2-acceptance-submit-reject"),
    ).not.toBeDisabled();
    fireEvent.click(screen.getByTestId("v2-acceptance-submit-reject"));

    // 409 STALE_CANDIDATE -> drift error & refresh CTA shown
    const errorAlert = await screen.findByTestId("v2-acceptance-error-alert");
    expect(errorAlert).toHaveAttribute("data-error-code", "STALE_CANDIDATE");
    expect(
      screen.getByTestId("v2-acceptance-refresh-btn"),
    ).toBeInTheDocument();
  });

  it("defaults carriedRevisionIds to empty [] in V2SwitchBackendDialog, shows handoff isolation warning, submits command, and confirms pending action with {}", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/commands/task.delivery.switch_backend")) {
          return makeJsonResponse({
            status: "pending_approval",
            actionId: "act-switch-1",
            commandId: "task.delivery.switch_backend",
            reviewUrl: "/inbox/actions/act-switch-1",
            expiresAt: relIso(60),
            previewSummary: {
              taskTitle: "Checkout Redesign PRD",
              nodeKey: "prd_author",
              targetBackend: {
                profileId: "bp-2",
                displayName: "Local ACP Claude",
                kind: "acp_runtime",
                model: "claude-sonnet-4-5",
                dataBoundary: "local_only",
                billingKind: "personal",
              },
              fixedStandards: [],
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
              reason: "Primary runner offline; moving to local ACP.",
            },
          });
        }
        if (url.includes("/actions/act-switch-1/confirm")) {
          return makeJsonResponse({
            action: { id: "act-switch-1", status: "confirmed" },
            result: { switched: true },
          });
        }
        if (url.includes("/actions/act-switch-1")) {
          return makeJsonResponse({
            action: {
              id: "act-switch-1",
              workspaceId: "ws-1",
              projectId: "proj-1",
              sessionId: null,
              initiatorUserId: "user-1",
              initiatorAuthKind: "human_interactive",
              idempotencyKey: "idem-switch-1",
              command: "task.delivery.switch_backend",
              policyTier: "ask",
              policyVersion: 1,
              canonicalPayload: {},
              payloadHash: "hash-switch-1",
              targetFingerprint: "task:task-1",
              previewSummary: {},
              status: "pending",
              decidedBy: null,
              decidedAt: null,
              expiresAt: relIso(60),
              resolutionNote: null,
              createdAt: relIso(-1),
              updatedAt: relIso(-1),
            },
            canConfirm: true,
            canCancel: true,
            blockedReason: null,
            receipt: null,
          });
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    const report = makeReport();
    const onClose = vi.fn();
    renderWithQuery(
      <V2SwitchBackendDialog
        open
        workspaceId="ws-1"
        projectId="proj-1"
        taskId="task-1"
        instanceId="inst-1"
        nodeKey="prd_author"
        revisions={report.revisions}
        availableBackends={report.availableBackendsForSwitch}
        onClose={onClose}
      />,
    );

    const dialog = await screen.findByTestId("v2-switch-backend-dialog");
    expect(
      within(dialog).getByTestId("v2-switch-carry-warning"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /Mounted knowledge, project instruction overrides, prior rework feedback, chat history, shell output, project memory, and prior session caches are excluded/i,
      ),
    ).toBeInTheDocument();

    // All revision checkboxes MUST default to UNCHECKED (carriedRevisionIds = [])
    const checkboxes = within(dialog).getAllByRole("checkbox");
    expect(checkboxes.length).toBe(2);
    for (const box of checkboxes) {
      expect(box).not.toBeChecked();
    }

    // Enter reason and propose switch
    const reasonInput = within(dialog).getByRole("textbox");
    fireEvent.change(reasonInput, {
      target: { value: "Primary runner offline; moving to local ACP." },
    });
    fireEvent.click(screen.getByTestId("v2-switch-backend-submit"));

    // Verify command POST payload has carriedRevisionIds: []
    await waitFor(() => {
      const switchCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes(
          "/api/orbyt/v2/commands/task.delivery.switch_backend",
        ),
      );
      expect(switchCall).toBeDefined();
      const init = switchCall?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
        "application/json",
      );
      const body = JSON.parse(String(init.body));
      expect(body.payload).toMatchObject({
        taskId: "task-1",
        instanceId: "inst-1",
        nodeKey: "prd_author",
        targetBackendProfileId: "bp-2",
        carriedRevisionIds: [],
        reason: "Primary runner offline; moving to local ACP.",
      });
    });

    // Confirm generated pending action -> MUST POST {} to /actions/act-switch-1/confirm
    const confirmBtn = await screen.findByTestId("v2-switch-confirm-action");
    await waitFor(() => expect(confirmBtn).not.toBeDisabled());
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      const confirmCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes("/api/orbyt/v2/actions/act-switch-1/confirm"),
      );
      expect(confirmCall).toBeDefined();
      const init = confirmCall?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
        "application/json",
      );
      expect(init.body).toBe("{}");
      expect(onClose).toHaveBeenCalled();
    });
  });
});
