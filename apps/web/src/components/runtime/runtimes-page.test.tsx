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
import {
  isInsecureCrossHostHttp,
  shellSingleQuote,
} from "@/fetchers/runtime/runtime-urls";
import {
  isRuntimeNodeSummary,
  resetRuntimeCacheTrackingForTests,
} from "@/hooks/queries/runtime/runtime-cache";
import { HttpError } from "@/lib/http-error";
import type { RuntimeNodeSummary } from "@/types/runtime";
import { formatRuntimeLastSeen } from "./runtime-filters";
import { RuntimesPage } from "./runtimes-page";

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
  getRuntimes: vi.fn(),
  createRuntime: vi.fn(),
  drainRuntime: vi.fn(),
  resumeRuntime: vi.fn(),
  revokeRuntime: vi.fn(),
  copyToClipboard: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  isAdmin: true,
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
    isAdmin: mocks.isAdmin,
    isOwner: mocks.isAdmin,
  }),
}));

vi.mock("@/fetchers/runtime/get-runtimes", () => ({
  default: (...args: unknown[]) => mocks.getRuntimes(...args),
}));

vi.mock("@/fetchers/runtime/create-runtime", () => ({
  default: (...args: unknown[]) => mocks.createRuntime(...args),
}));

vi.mock("@/fetchers/runtime/drain-runtime", () => ({
  default: (...args: unknown[]) => mocks.drainRuntime(...args),
}));

vi.mock("@/fetchers/runtime/resume-runtime", () => ({
  default: (...args: unknown[]) => mocks.resumeRuntime(...args),
}));

vi.mock("@/fetchers/runtime/revoke-runtime", () => ({
  default: (...args: unknown[]) => mocks.revokeRuntime(...args),
}));

vi.mock("@/lib/copy-to-clipboard", () => ({
  copyToClipboard: (text: string) => mocks.copyToClipboard(text),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly url: string;
  readonly withCredentials: boolean;
  readyState = MockEventSource.CONNECTING;
  private listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(url: string | URL, init?: EventSourceInit) {
    this.url = String(url);
    this.withCredentials = Boolean(init?.withCredentials);
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    const fn =
      typeof listener === "function"
        ? listener
        : (event: Event) => listener.handleEvent(event);
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ) {
    if (typeof listener === "function") {
      this.listeners.get(type)?.delete(listener);
    }
  }

  emitOpen() {
    this.readyState = MockEventSource.OPEN;
    const event = new Event("open");
    for (const fn of this.listeners.get("open") ?? []) {
      fn(event);
    }
  }

  emitError() {
    const event = new Event("error");
    for (const fn of this.listeners.get("error") ?? []) {
      fn(event);
    }
  }

  emitRawRuntimeUpdated(rawPayload: unknown) {
    const event = new MessageEvent("runtime_updated", {
      data: JSON.stringify(rawPayload),
    });
    for (const fn of this.listeners.get("runtime_updated") ?? []) {
      fn(event);
    }
  }

  emitRuntimeUpdated(payload: RuntimeNodeSummary) {
    this.emitRawRuntimeUpdated(payload);
  }

  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

const WORKSPACE_ID = "ws-enoia-1";
const OTHER_WORKSPACE_ID = "ws-enoia-2";

const ONLINE_NODE: RuntimeNodeSummary = {
  nodeId: "node-online",
  workspaceId: WORKSPACE_ID,
  ownerUserId: "user-alice",
  ownerName: "Alice Chen",
  name: "mac-studio-dev",
  visibility: "personal",
  deploymentKind: "local",
  status: "online",
  platformOs: "darwin",
  platformArch: "arm64",
  agents: ["codex", "claude"],
  repoIds: ["repo-enoia"],
  maxConcurrency: 4,
  activeRunCount: 2,
  sessionEpoch: 3,
  lastSeenAt: "2026-12-05T10:00:00.000Z",
  createdAt: "2026-12-01T10:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

const DRAINING_NODE: RuntimeNodeSummary = {
  nodeId: "node-draining",
  workspaceId: WORKSPACE_ID,
  ownerUserId: "user-bob",
  ownerName: "Bob Lin",
  name: "ci-runner-01",
  visibility: "team",
  deploymentKind: "managed",
  status: "draining",
  platformOs: "linux",
  platformArch: "x64",
  agents: ["opencode"],
  repoIds: ["repo-api", "repo-web"],
  maxConcurrency: 2,
  activeRunCount: 1,
  sessionEpoch: 7,
  lastSeenAt: "2026-12-05T09:55:00.000Z",
  createdAt: "2026-12-01T11:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

const OFFLINE_UNMANAGED_NODE: RuntimeNodeSummary = {
  nodeId: "node-offline",
  workspaceId: WORKSPACE_ID,
  ownerUserId: "user-carol",
  ownerName: "Carol Wu",
  name: "shared-workstation",
  visibility: "shared",
  deploymentKind: "local",
  status: "offline",
  platformOs: null,
  platformArch: null,
  agents: [],
  repoIds: [],
  maxConcurrency: 2,
  activeRunCount: 0,
  sessionEpoch: 0,
  lastSeenAt: null,
  createdAt: "2026-12-02T09:00:00.000Z",
  revokedAt: null,
  canManage: false,
};

const REVOKED_NODE: RuntimeNodeSummary = {
  nodeId: "node-revoked",
  workspaceId: WORKSPACE_ID,
  ownerUserId: "user-alice",
  ownerName: "Alice Chen",
  name: "retired-runner",
  visibility: "team",
  deploymentKind: "managed",
  status: "revoked",
  platformOs: "linux",
  platformArch: "amd64",
  agents: ["codex"],
  repoIds: ["repo-legacy"],
  maxConcurrency: 4,
  activeRunCount: 0,
  sessionEpoch: 9,
  lastSeenAt: "2026-12-02T08:00:00.000Z",
  createdAt: "2026-11-28T08:00:00.000Z",
  revokedAt: "2026-12-03T12:00:00.000Z",
  canManage: true,
};

const ALL_FIXTURE_NODES = [
  ONLINE_NODE,
  DRAINING_NODE,
  OFFLINE_UNMANAGED_NODE,
  REVOKED_NODE,
];

function serializeMutationCache(queryClient: QueryClient): string {
  return JSON.stringify(
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => ({
        data: mutation.state.data,
        variables: mutation.state.variables,
      })),
  );
}

function renderRuntimesPage(workspaceId = WORKSPACE_ID) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  return {
    queryClient,
    ...render(<RuntimesPage workspaceId={workspaceId} />, { wrapper: Wrapper }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRuntimeCacheTrackingForTests();
  MockEventSource.instances = [];
  mocks.isAdmin = true;
  mocks.getRuntimes.mockResolvedValue(ALL_FIXTURE_NODES);
  mocks.copyToClipboard.mockResolvedValue(true);

  localStorage.clear();
  sessionStorage.clear();

  vi.stubGlobal("EventSource", MockEventSource);
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("RuntimesPage", () => {
  it("renders online, draining, offline, and revoked nodes with slots, agents, repoIds, and strict canManage gating", async () => {
    renderRuntimesPage();

    const onlineCard = await screen.findByTestId("runtime-node-node-online");
    expect(within(onlineCard).getByText("mac-studio-dev")).toBeInTheDocument();
    expect(within(onlineCard).getByText("Online")).toBeInTheDocument();
    expect(within(onlineCard).getByText("Local")).toBeInTheDocument();
    expect(within(onlineCard).getByText("Personal")).toBeInTheDocument();
    expect(within(onlineCard).getByText("Alice Chen")).toBeInTheDocument();
    expect(within(onlineCard).getByText("darwin / arm64")).toBeInTheDocument();
    expect(within(onlineCard).getByText("epoch #3")).toBeInTheDocument();
    expect(within(onlineCard).getByText("2 / 4")).toBeInTheDocument();
    expect(within(onlineCard).getByText("codex")).toBeInTheDocument();
    expect(within(onlineCard).getByText("claude")).toBeInTheDocument();
    expect(within(onlineCard).getByText("repo-enoia")).toBeInTheDocument();
    expect(
      within(onlineCard).getByRole("button", { name: /Pause accepting/i }),
    ).toBeInTheDocument();
    expect(
      within(onlineCard).getByRole("button", { name: /Revoke token/i }),
    ).toBeInTheDocument();
    expect(
      within(onlineCard).queryByRole("button", { name: /Resume accepting/i }),
    ).not.toBeInTheDocument();

    const drainingCard = screen.getByTestId("runtime-node-node-draining");
    expect(within(drainingCard).getByText("ci-runner-01")).toBeInTheDocument();
    expect(within(drainingCard).getByText("Draining")).toBeInTheDocument();
    expect(within(drainingCard).getByText("Managed")).toBeInTheDocument();
    expect(within(drainingCard).getByText("Team")).toBeInTheDocument();
    expect(within(drainingCard).getByText("1 / 2")).toBeInTheDocument();
    expect(within(drainingCard).getByText("opencode")).toBeInTheDocument();
    expect(within(drainingCard).getByText("repo-api")).toBeInTheDocument();
    expect(within(drainingCard).getByText("repo-web")).toBeInTheDocument();
    expect(
      within(drainingCard).getByRole("button", { name: /Resume accepting/i }),
    ).toBeInTheDocument();
    expect(
      within(drainingCard).getByRole("button", { name: /Revoke token/i }),
    ).toBeInTheDocument();
    expect(
      within(drainingCard).queryByRole("button", { name: /Pause accepting/i }),
    ).not.toBeInTheDocument();

    const offlineCard = screen.getByTestId("runtime-node-node-offline");
    expect(
      within(offlineCard).getByText("shared-workstation"),
    ).toBeInTheDocument();
    expect(
      within(offlineCard).getByText("Awaiting connection"),
    ).toBeInTheDocument();
    expect(
      within(offlineCard).getByText("Never connected"),
    ).toBeInTheDocument();
    expect(within(offlineCard).getByText("None reported")).toBeInTheDocument();
    expect(
      within(offlineCard).getByText("No repositories mapped"),
    ).toBeInTheDocument();
    expect(within(offlineCard).queryAllByRole("button")).toHaveLength(0);

    const revokedCard = screen.getByTestId("runtime-node-node-revoked");
    expect(within(revokedCard).getByText("retired-runner")).toBeInTheDocument();
    expect(within(revokedCard).getByText("Revoked")).toBeInTheDocument();
    expect(within(revokedCard).queryAllByRole("button")).toHaveLength(0);

    const kpiGrid = screen.getByTestId("runtime-kpi-grid");
    expect(within(kpiGrid).getByText("of 4 registered")).toBeInTheDocument();
    expect(
      within(kpiGrid).getByText("1 offline, 1 revoked"),
    ).toBeInTheDocument();
  });

  it("filters runtimes via accessible filter button group and search across name, owner, agent, repoId, and platform", async () => {
    renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    const filterGroup = screen.getByRole("group", {
      name: "Filter runtimes by status",
    });
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    // Regression: filter pill group wraps cleanly instead of clipping the 5th ("Revoked") pill
    expect(filterGroup.className).toContain("flex-wrap");
    expect(filterGroup.className).not.toContain("overflow-x-auto");
    expect(filterGroup.className).not.toContain("overflow-hidden");
    expect(within(filterGroup).getAllByRole("button")).toHaveLength(5);

    const allButton = within(filterGroup).getByRole("button", {
      name: /^All/i,
    });
    const drainingButton = within(filterGroup).getByRole("button", {
      name: /^Draining/i,
    });
    const revokedButton = within(filterGroup).getByRole("button", {
      name: /^Revoked/i,
    });

    expect(allButton).toHaveAttribute("aria-pressed", "true");
    expect(drainingButton).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(drainingButton);
    expect(drainingButton).toHaveAttribute("aria-pressed", "true");
    expect(allButton).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByTestId("runtime-node-node-draining"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("runtime-node-node-online"),
    ).not.toBeInTheDocument();

    fireEvent.click(revokedButton);
    expect(screen.getByTestId("runtime-node-node-revoked")).toBeInTheDocument();
    expect(
      screen.queryByTestId("runtime-node-node-draining"),
    ).not.toBeInTheDocument();

    fireEvent.click(allButton);
    expect(screen.getByTestId("runtime-node-node-online")).toBeInTheDocument();
    expect(screen.getByTestId("runtime-node-node-revoked")).toBeInTheDocument();

    const searchInput = screen.getByRole("searchbox", {
      name: "Filter runtimes",
    });
    fireEvent.change(searchInput, { target: { value: "opencode" } });
    expect(
      screen.getByTestId("runtime-node-node-draining"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("runtime-node-node-online"),
    ).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "Carol Wu" } });
    expect(screen.getByTestId("runtime-node-node-offline")).toBeInTheDocument();
    expect(
      screen.queryByTestId("runtime-node-node-draining"),
    ).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "repo-enoia" } });
    expect(screen.getByTestId("runtime-node-node-online")).toBeInTheDocument();
    expect(
      screen.queryByTestId("runtime-node-node-offline"),
    ).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "darwin" } });
    expect(screen.getByTestId("runtime-node-node-online")).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "non-existent-host" } });
    expect(screen.getByText("No matching runtimes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByTestId("runtime-node-node-online")).toBeInTheDocument();
    expect(
      screen.getByTestId("runtime-node-node-draining"),
    ).toBeInTheDocument();
  });

  it("registers a runtime, emits CLI-compatible wss:// snippet with safe shell quoting, keeps token out of MutationCache, and clears on close", async () => {
    // Include shell metacharacters ($ and ') to verify POSIX single-quote safety.
    const issuedToken = "orb_rt_tok88.sec$HOME'quote";
    const createdNode: RuntimeNodeSummary = {
      nodeId: "node-new",
      workspaceId: WORKSPACE_ID,
      ownerUserId: "user-alice",
      ownerName: "Alice Chen",
      name: "build-node-02",
      visibility: "shared",
      deploymentKind: "local",
      status: "offline",
      platformOs: null,
      platformArch: null,
      agents: [],
      repoIds: [],
      maxConcurrency: 2,
      activeRunCount: 0,
      sessionEpoch: 0,
      lastSeenAt: null,
      createdAt: "2026-12-05T10:00:00.000Z",
      revokedAt: null,
      canManage: true,
    };
    mocks.createRuntime.mockResolvedValue({
      node: createdNode,
      token: issuedToken,
    });

    const { queryClient, unmount } = renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );
    expect(
      await within(dialog).findByText("Enter a runtime name."),
    ).toBeInTheDocument();
    expect(mocks.createRuntime).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText("Runtime name"), {
      target: { value: "build-node-02" },
    });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Shared" }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );

    await waitFor(() =>
      expect(mocks.createRuntime).toHaveBeenCalledWith(WORKSPACE_ID, {
        name: "build-node-02",
        visibility: "shared",
        deploymentKind: "local",
      }),
    );

    expect(
      await within(dialog).findByText(
        "Shown once — stored as irreversible hash",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("issued-runtime-token"),
    ).toHaveTextContent(issuedToken);

    // P0-F1: Verify plaintext token NEVER appears in TanStack MutationCache (neither data nor variables)
    expect(serializeMutationCache(queryClient)).not.toContain(issuedToken);
    expect(serializeMutationCache(queryClient)).not.toContain("orb_rt_");

    // P0-F2: Verify exact CLI env vars, wss:// endpoint, positional settings path, and POSIX single-quoting
    const snippetEl = within(dialog).getByTestId("daemon-startup-snippet");
    const expectedQuotedToken = shellSingleQuote(issuedToken);
    expect(snippetEl.textContent).toContain(
      `export ENOIA_RUNTIME_NODE_TOKEN=${expectedQuotedToken}`,
    );
    expect(snippetEl.textContent).toMatch(
      /export ENOIA_RUNTIME_WS_URL='wss:\/\/[^']+\/api\/runtime\/v1\/ws'/,
    );
    expect(snippetEl.textContent).toContain(
      "node packages/runtime-daemon/dist/cli.js /path/to/runtime-settings.json",
    );
    expect(snippetEl.textContent).not.toContain("ENOIA_RUNTIME_TOKEN=");
    expect(snippetEl.textContent).not.toContain("ws://");
    expect(
      within(dialog).getByText(/Avoid leaving tokens in shell history/i),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Copy token" }));
    await waitFor(() =>
      expect(mocks.copyToClipboard).toHaveBeenCalledWith(issuedToken),
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy snippet" }),
    );
    await waitFor(() =>
      expect(mocks.copyToClipboard).toHaveBeenCalledWith(
        expect.stringContaining(
          `export ENOIA_RUNTIME_NODE_TOKEN=${expectedQuotedToken}`,
        ),
      ),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Hide token" }));
    expect(
      within(dialog).getByTestId("issued-runtime-token"),
    ).not.toHaveTextContent(issuedToken);
    expect(
      within(dialog).getByTestId("daemon-startup-snippet"),
    ).not.toHaveTextContent(issuedToken);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Reveal token" }),
    );
    expect(
      within(dialog).getByTestId("issued-runtime-token"),
    ).toHaveTextContent(issuedToken);

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Close via Done clears token from DOM, state, and MutationCache
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(issuedToken)).not.toBeInTheDocument();
    expect(serializeMutationCache(queryClient)).not.toContain(issuedToken);

    expect(screen.getByTestId("runtime-node-node-new")).toBeInTheDocument();

    // Reopen, issue another token, close via Escape -> token wiped cleanly
    const secondToken = "orb_rt_tok99.escapeSecret";
    mocks.createRuntime.mockResolvedValueOnce({
      node: { ...createdNode, nodeId: "node-new-2", name: "build-node-03" },
      token: secondToken,
    });
    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const dialog2 = await screen.findByRole("dialog");
    expect(within(dialog2).getByLabelText("Runtime name")).toHaveValue("");
    fireEvent.change(within(dialog2).getByLabelText("Runtime name"), {
      target: { value: "build-node-03" },
    });
    fireEvent.click(
      within(dialog2).getByRole("button", { name: "Register runtime" }),
    );
    expect(
      await within(dialog2).findByTestId("issued-runtime-token"),
    ).toHaveTextContent(secondToken);
    expect(serializeMutationCache(queryClient)).not.toContain(secondToken);

    fireEvent.keyDown(dialog2, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(secondToken)).not.toBeInTheDocument();
    expect(serializeMutationCache(queryClient)).not.toContain(secondToken);

    unmount();
    expect(serializeMutationCache(queryClient)).not.toContain(issuedToken);
    expect(serializeMutationCache(queryClient)).not.toContain(secondToken);
  });

  it("discards late-arriving token and never caches it if dialog closes while registration is in flight", async () => {
    let resolveCreate:
      | ((value: { node: RuntimeNodeSummary; token: string }) => void)
      | null = null;
    mocks.createRuntime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const { queryClient } = renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Runtime name"), {
      target: { value: "inflight-node" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );
    await waitFor(() => expect(resolveCreate).not.toBeNull());

    // Close dialog before server responds
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    const lateToken = "orb_rt_late.mustBeDiscarded";
    await act(async () => {
      resolveCreate?.({
        node: {
          ...ONLINE_NODE,
          nodeId: "node-inflight",
          name: "inflight-node",
          status: "offline",
        },
        token: lateToken,
      });
    });

    expect(
      await screen.findByTestId("runtime-node-node-inflight"),
    ).toBeInTheDocument();
    expect(screen.queryByText(lateToken)).not.toBeInTheDocument();
    expect(serializeMutationCache(queryClient)).not.toContain(lateToken);

    // Reopening dialog must show blank Step 1 form, never the discarded token
    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const reopened = await screen.findByRole("dialog");
    expect(
      within(reopened).queryByTestId("issued-runtime-token"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(lateToken)).not.toBeInTheDocument();
  });

  it("never leaks a stale token into an immediately reopened dialog on the same workspace (close-then-reopen race)", async () => {
    let resolveFirstCreate:
      | ((value: { node: RuntimeNodeSummary; token: string }) => void)
      | null = null;
    mocks.createRuntime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstCreate = resolve;
        }),
    );

    const { queryClient } = renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    // 1. Open dialog and submit POST (kept pending)
    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const firstDialog = await screen.findByRole("dialog");
    fireEvent.change(within(firstDialog).getByLabelText("Runtime name"), {
      target: { value: "race-node-1" },
    });
    fireEvent.click(
      within(firstDialog).getByRole("button", { name: "Register runtime" }),
    );
    await waitFor(() => expect(resolveFirstCreate).not.toBeNull());

    // 2. Close dialog via Escape while POST is still pending
    fireEvent.keyDown(firstDialog, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // 3. IMMEDIATELY reopen dialog on the SAME workspace before old POST resolves
    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const reopenedDialog = await screen.findByRole("dialog");
    expect(within(reopenedDialog).getByLabelText("Runtime name")).toHaveValue(
      "",
    );
    expect(
      within(reopenedDialog).getByRole("button", { name: "Register runtime" }),
    ).toBeEnabled();

    // 4. Old POST resolves now -> reopened dialog MUST remain on empty form and NEVER display stale token
    const staleToken = "orb_rt_race.mustNeverLeakOnReopen";
    await act(async () => {
      resolveFirstCreate?.({
        node: {
          ...ONLINE_NODE,
          nodeId: "node-race-1",
          name: "race-node-1",
          status: "offline",
        },
        token: staleToken,
      });
    });

    expect(
      await screen.findByTestId("runtime-node-node-race-1"),
    ).toBeInTheDocument();
    expect(
      within(reopenedDialog).queryByTestId("issued-runtime-token"),
    ).not.toBeInTheDocument();
    expect(within(reopenedDialog).getByLabelText("Runtime name")).toHaveValue(
      "",
    );
    expect(screen.queryByText(staleToken)).not.toBeInTheDocument();
    expect(serializeMutationCache(queryClient)).not.toContain(staleToken);
  });

  it("suppresses global error toast and form alert when a stale POST fails after close-and-reopen", async () => {
    let rejectFirstCreate: ((error: Error) => void) | null = null;
    mocks.createRuntime.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirstCreate = reject;
        }),
    );

    renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const firstDialog = await screen.findByRole("dialog");
    fireEvent.change(within(firstDialog).getByLabelText("Runtime name"), {
      target: { value: "abandoned-node" },
    });
    fireEvent.click(
      within(firstDialog).getByRole("button", { name: "Register runtime" }),
    );
    await waitFor(() => expect(rejectFirstCreate).not.toBeNull());

    // Close and immediately reopen on the same workspace
    fireEvent.keyDown(firstDialog, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const reopenedDialog = await screen.findByRole("dialog");

    // Stale POST fails -> must NOT fire global toast or show error in reopened dialog
    await act(async () => {
      rejectFirstCreate?.(new HttpError(500, "Stale server failure"));
    });

    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(
      within(reopenedDialog).queryByText("Stale server failure"),
    ).not.toBeInTheDocument();
  });

  it("blocks plaintext token issuance over cross-host plain HTTP before calling POST and maps backend HTTPS_REQUIRED", async () => {
    // Unit verification of strict loopback / HTTPS rules
    expect(
      isInsecureCrossHostHttp(
        "http://remote.example.test/dashboard",
        "https://api.example.test/api",
      ),
    ).toBe(true);
    expect(
      isInsecureCrossHostHttp(
        "https://app.example.test/dashboard",
        "http://remote.example.test/api",
      ),
    ).toBe(true);
    expect(
      isInsecureCrossHostHttp(
        "http://127.0.0.1:5173/dashboard",
        "http://127.0.0.1:1337/api",
      ),
    ).toBe(false);
    expect(
      isInsecureCrossHostHttp(
        "http://localhost:5173/dashboard",
        "http://localhost:1337/api",
      ),
    ).toBe(false);
    expect(
      isInsecureCrossHostHttp(
        "http://[::1]:5173/dashboard",
        "http://[::1]:1337/api",
      ),
    ).toBe(false);
    expect(
      isInsecureCrossHostHttp(
        "https://enoia.example.test/dashboard",
        "https://enoia.example.test/api",
      ),
    ).toBe(false);

    // Cross-host plain HTTP API blocks POST completely in RegisterRuntimeDialog
    vi.stubEnv("VITE_API_URL", "http://remote.example.test");
    const blockedRender = renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const blockedDialog = await screen.findByRole("dialog");
    expect(
      within(blockedDialog).getByTestId("https-required-alert"),
    ).toBeInTheDocument();
    expect(
      within(blockedDialog).getByRole("button", { name: "Register runtime" }),
    ).toBeDisabled();

    // Even direct form submit is blocked before calling POST /runtimes
    const form = blockedDialog.querySelector("form");
    expect(form).not.toBeNull();
    if (form) {
      fireEvent.submit(form);
    }
    expect(mocks.createRuntime).not.toHaveBeenCalled();
    blockedRender.unmount();

    // Loopback HTTP allows submission and maps backend HTTPS_REQUIRED 403 cleanly
    vi.stubEnv("VITE_API_URL", "http://127.0.0.1:1337");
    mocks.createRuntime.mockRejectedValueOnce(
      new HttpError(403, "HTTPS is required", { code: "HTTPS_REQUIRED" }),
    );
    renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const loopbackDialog = await screen.findByRole("dialog");
    expect(
      within(loopbackDialog).queryByTestId("https-required-alert"),
    ).not.toBeInTheDocument();
    fireEvent.change(within(loopbackDialog).getByLabelText("Runtime name"), {
      target: { value: "local-dev-node" },
    });
    fireEvent.click(
      within(loopbackDialog).getByRole("button", { name: "Register runtime" }),
    );
    await waitFor(() => expect(mocks.createRuntime).toHaveBeenCalledTimes(1));
    expect(
      await within(loopbackDialog).findByText(
        /HTTPS is required to issue plaintext runtime tokens across hosts/i,
      ),
    ).toBeInTheDocument();
  });

  it("maps generic 403 FORBIDDEN to friendly localized guidance and preserves descriptive 403 errors", async () => {
    mocks.isAdmin = false;
    mocks.createRuntime.mockRejectedValueOnce(new HttpError(403, "FORBIDDEN"));

    renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Runtime name"), {
      target: { value: "team-pool-1" },
    });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Team" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "Managed" }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );

    expect(
      await within(dialog).findByText(
        "Only workspace admins or owners can register Team visibility or Managed runtimes.",
      ),
    ).toBeInTheDocument();

    // Descriptive backend 403 message is preserved verbatim
    mocks.createRuntime.mockRejectedValueOnce(
      new HttpError(403, "Workspace admin or owner permission required."),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );
    expect(
      await within(dialog).findByText(
        "Workspace admin or owner permission required.",
      ),
    ).toBeInTheDocument();
  });

  it("tracks concurrent per-node pending states independently and does not wipe sibling updates on error", async () => {
    let resolveDrain: ((value: { node: RuntimeNodeSummary }) => void) | null =
      null;
    let rejectResume: ((error: Error) => void) | null = null;

    mocks.drainRuntime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDrain = resolve;
        }),
    );
    mocks.resumeRuntime.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectResume = reject;
        }),
    );

    renderRuntimesPage();
    const onlineCard = await screen.findByTestId("runtime-node-node-online");
    const drainingCard = screen.getByTestId("runtime-node-node-draining");

    // Start Drain on node-online and Resume on node-draining concurrently
    fireEvent.click(
      within(onlineCard).getByRole("button", { name: /Pause accepting/i }),
    );
    fireEvent.click(
      within(drainingCard).getByRole("button", { name: /Resume accepting/i }),
    );

    // Both cards independently disable their own controls while pending
    expect(
      within(onlineCard).getByRole("button", { name: /Pause accepting/i }),
    ).toBeDisabled();
    expect(
      within(drainingCard).getByRole("button", { name: /Resume accepting/i }),
    ).toBeDisabled();
    // Resume must NOT optimistically fake "Online" status before server responds
    expect(within(drainingCard).getByText("Draining")).toBeInTheDocument();

    await waitFor(() => {
      expect(resolveDrain).not.toBeNull();
      expect(rejectResume).not.toBeNull();
    });

    // Drain succeeds on node-online
    const drainedOnlineNode: RuntimeNodeSummary = {
      ...ONLINE_NODE,
      status: "draining",
    };
    mocks.getRuntimes.mockResolvedValue([
      drainedOnlineNode,
      DRAINING_NODE,
      OFFLINE_UNMANAGED_NODE,
      REVOKED_NODE,
    ]);
    await act(async () => {
      resolveDrain?.({ node: drainedOnlineNode });
    });

    await waitFor(() =>
      expect(within(onlineCard).getByText("Draining")).toBeInTheDocument(),
    );
    // node-draining is STILL independently pending while node-online has already re-enabled!
    expect(
      within(onlineCard).getByRole("button", { name: /Resume accepting/i }),
    ).toBeEnabled();
    expect(
      within(drainingCard).getByRole("button", { name: /Resume accepting/i }),
    ).toBeDisabled();

    // Resume fails on node-draining -> must NOT rollback node-online's draining status
    await act(async () => {
      rejectResume?.(new HttpError(409, "Node already revoked"));
    });
    await waitFor(() =>
      expect(
        within(drainingCard).getByRole("button", { name: /Resume accepting/i }),
      ).toBeEnabled(),
    );
    expect(within(onlineCard).getByText("Draining")).toBeInTheDocument();
  });

  it("triggers confirmed revoke mutation and hides controls after revocation", async () => {
    mocks.revokeRuntime.mockResolvedValue({
      node: {
        ...ONLINE_NODE,
        status: "revoked",
        revokedAt: "2026-12-05T10:30:00.000Z",
      },
    });

    renderRuntimesPage();
    const onlineCard = await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(
      within(onlineCard).getByRole("button", { name: /Revoke token/i }),
    );
    const alertDialog = await screen.findByRole("alertdialog");
    expect(mocks.revokeRuntime).not.toHaveBeenCalled();
    expect(
      within(alertDialog).getByText(/disconnected immediately/i),
    ).toBeInTheDocument();
    expect(
      within(alertDialog).getByText(/permanently invalidated/i),
    ).toBeInTheDocument();
    expect(
      within(alertDialog).getByText(/active run locks remain preserved/i),
    ).toBeInTheDocument();

    fireEvent.click(
      within(alertDialog).getByRole("button", { name: "Revoke token" }),
    );
    await waitFor(() =>
      expect(mocks.revokeRuntime).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "node-online",
      ),
    );
    await waitFor(() =>
      expect(within(onlineCard).getByText("Revoked")).toBeInTheDocument(),
    );
    expect(within(onlineCard).queryAllByRole("button")).toHaveLength(0);
  });

  it("shows only Revoke token (not Pause or Resume) for an offline node when canManage is true", async () => {
    mocks.getRuntimes.mockResolvedValueOnce([
      {
        ...OFFLINE_UNMANAGED_NODE,
        canManage: true,
      },
    ]);

    renderRuntimesPage();
    const offlineCard = await screen.findByTestId("runtime-node-node-offline");
    expect(
      within(offlineCard).getByRole("button", { name: /Revoke token/i }),
    ).toBeInTheDocument();
    expect(
      within(offlineCard).queryByRole("button", { name: /Pause accepting/i }),
    ).not.toBeInTheDocument();
    expect(
      within(offlineCard).queryByRole("button", { name: /Resume accepting/i }),
    ).not.toBeInTheDocument();
  });

  it("applies live SSE updates, reconciles on open/reconnect, rejects stale/malformed payloads, and protects against stale GETs", async () => {
    renderRuntimesPage();
    const offlineCard = await screen.findByTestId("runtime-node-node-offline");
    expect(within(offlineCard).getByText("Offline")).toBeInTheDocument();
    expect(within(offlineCard).getByText("0 / 2")).toBeInTheDocument();

    expect(MockEventSource.instances).toHaveLength(1);
    const stream = MockEventSource.instances[0];
    expect(stream.withCredentials).toBe(true);
    expect(stream.url).toContain(
      `/api/enoia/v1/workspaces/${WORKSPACE_ID}/runtimes/stream`,
    );

    const callsBeforeOpen = mocks.getRuntimes.mock.calls.length;

    // SSE open triggers immediate list reconciliation
    act(() => {
      stream.emitOpen();
    });
    expect(screen.getByRole("status")).toHaveAttribute(
      "data-stream-state",
      "live",
    );
    await waitFor(() =>
      expect(mocks.getRuntimes.mock.calls.length).toBeGreaterThan(
        callsBeforeOpen,
      ),
    );

    // Live SSE payload updates offline node immediately
    const liveNodeUpdate: RuntimeNodeSummary = {
      ...OFFLINE_UNMANAGED_NODE,
      status: "online",
      platformOs: "linux",
      platformArch: "arm64",
      agents: ["codex", "gemini"],
      repoIds: ["repo-enoia"],
      activeRunCount: 2,
      maxConcurrency: 4,
      sessionEpoch: 2,
      lastSeenAt: "2026-12-05T10:15:00.000Z",
    };
    act(() => {
      stream.emitRuntimeUpdated(liveNodeUpdate);
    });

    await waitFor(() =>
      expect(within(offlineCard).getByText("Online")).toBeInTheDocument(),
    );
    expect(within(offlineCard).getByText("linux / arm64")).toBeInTheDocument();
    expect(within(offlineCard).getByText("codex")).toBeInTheDocument();
    expect(within(offlineCard).getByText("gemini")).toBeInTheDocument();
    expect(within(offlineCard).getByText("repo-enoia")).toBeInTheDocument();
    expect(within(offlineCard).getByText("2 / 4")).toBeInTheDocument();
    expect(within(offlineCard).getByText("epoch #2")).toBeInTheDocument();

    // P1-F1: Out-of-order stale SSE (lower epoch) must be ignored
    act(() => {
      stream.emitRuntimeUpdated({
        ...liveNodeUpdate,
        status: "offline",
        sessionEpoch: 1,
        activeRunCount: 0,
      });
    });
    expect(within(offlineCard).getByText("Online")).toBeInTheDocument();
    expect(within(offlineCard).getByText("epoch #2")).toBeInTheDocument();

    // P1-F1: Non-revoked SSE must NEVER overwrite a revoked node
    const revokedCard = screen.getByTestId("runtime-node-node-revoked");
    act(() => {
      stream.emitRuntimeUpdated({
        ...REVOKED_NODE,
        status: "online",
        sessionEpoch: 99,
      });
    });
    expect(within(revokedCard).getByText("Revoked")).toBeInTheDocument();

    // P2-F3: Malformed SSE payload with non-string agents/repoIds must be rejected cleanly
    expect(
      isRuntimeNodeSummary({
        ...liveNodeUpdate,
        agents: ["codex", 123],
      }),
    ).toBe(false);
    act(() => {
      stream.emitRawRuntimeUpdated({
        ...liveNodeUpdate,
        name: "corrupted-frame",
        agents: [null, 42],
        repoIds: [{}],
      });
    });
    expect(screen.queryByText("corrupted-frame")).not.toBeInTheDocument();

    // P1-F1: In-flight stale GET started BEFORE a newer SSE event must not revert newer state
    let resolveStaleGet: ((nodes: RuntimeNodeSummary[]) => void) | null = null;
    mocks.getRuntimes.mockImplementationOnce(
      () =>
        new Promise<RuntimeNodeSummary[]>((resolve) => {
          resolveStaleGet = resolve;
        }),
    );

    // Reconnect triggers a fresh GET
    act(() => {
      stream.emitError();
    });
    expect(screen.getByRole("status")).toHaveAttribute(
      "data-stream-state",
      "reconnecting",
    );
    act(() => {
      stream.emitOpen();
    });
    await waitFor(() => expect(resolveStaleGet).not.toBeNull());

    // While that GET is still in flight, SSE delivers a same-epoch draining transition on node-online
    // AND a brand-new node created in another tab!
    const onlineCard = screen.getByTestId("runtime-node-node-online");
    act(() => {
      stream.emitRuntimeUpdated({
        ...ONLINE_NODE,
        status: "draining",
      });
      stream.emitRuntimeUpdated({
        ...ONLINE_NODE,
        nodeId: "node-other-tab",
        name: "other-tab-runner",
        status: "online",
      });
    });
    expect(within(onlineCard).getByText("Draining")).toBeInTheDocument();
    expect(
      screen.getByTestId("runtime-node-node-other-tab"),
    ).toBeInTheDocument();

    // Now the earlier GET finishes with older "online" status AND omits both node-revoked and node-other-tab
    await act(async () => {
      resolveStaleGet?.([ONLINE_NODE, DRAINING_NODE, liveNodeUpdate]);
    });

    // Newer SSE "draining" state on node-online AND newer SSE-created node-other-tab are BOTH preserved,
    // while older absent node-revoked is reconciled out!
    expect(within(onlineCard).getByText("Draining")).toBeInTheDocument();
    expect(
      screen.getByTestId("runtime-node-node-other-tab"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByTestId("runtime-node-node-revoked"),
      ).not.toBeInTheDocument(),
    );
  });

  it("avoids duplicate GET when SSE open fires while a cached query is already fetching", async () => {
    const { queryClient } = renderRuntimesPage();
    await screen.findByTestId("runtime-node-node-online");

    const stream = MockEventSource.instances[0];
    let resolveInFlight: ((nodes: RuntimeNodeSummary[]) => void) | null = null;
    mocks.getRuntimes.mockImplementationOnce(
      () =>
        new Promise<RuntimeNodeSummary[]>((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    // Kick off an active refresh while cached data already exists
    const callsBeforeRefresh = mocks.getRuntimes.mock.calls.length;
    void queryClient.invalidateQueries({
      queryKey: ["runtimes", WORKSPACE_ID],
      refetchType: "active",
    });
    await waitFor(() => expect(resolveInFlight).not.toBeNull());
    expect(mocks.getRuntimes).toHaveBeenCalledTimes(callsBeforeRefresh + 1);

    // SSE open fires while that refresh is already in-flight -> must NOT fire a duplicate GET
    act(() => {
      stream.emitOpen();
    });
    expect(mocks.getRuntimes).toHaveBeenCalledTimes(callsBeforeRefresh + 1);

    await act(async () => {
      resolveInFlight?.(ALL_FIXTURE_NODES);
    });
    expect(mocks.getRuntimes).toHaveBeenCalledTimes(callsBeforeRefresh + 1);
  });

  it("formats past heartbeats in past tense and clamps future clock skew to non-future 'now'", () => {
    const now = new Date("2026-12-05T10:00:20.000Z");
    const eightSecondsAgo = "2026-12-05T10:00:12.000Z";
    const twoSecondsAhead = "2026-12-05T10:00:22.000Z";

    const enPast = formatRuntimeLastSeen(eightSecondsAgo, "en-US", now);
    expect(enPast).toBe("8 seconds ago");
    expect(enPast).not.toMatch(/^in\s/i);

    const zhPast = formatRuntimeLastSeen(eightSecondsAgo, "zh-CN", now);
    expect(zhPast).toBe("8秒钟前");
    expect(zhPast).not.toContain("后");

    const enSkew = formatRuntimeLastSeen(twoSecondsAhead, "en-US", now);
    expect(enSkew).toBe("now");
    expect(enSkew).not.toMatch(/^in\s/i);

    const zhSkew = formatRuntimeLastSeen(twoSecondsAhead, "zh-CN", now);
    expect(zhSkew).toBe("现在");
    expect(zhSkew).not.toContain("后");
  });

  it("maps generic 403 FORBIDDEN on drain/resume/revoke and preserves descriptive backend 403 details", async () => {
    mocks.drainRuntime.mockRejectedValueOnce(new HttpError(403, "FORBIDDEN"));
    mocks.revokeRuntime.mockRejectedValueOnce(
      new HttpError(403, "Only runtime owner or workspace admin can revoke"),
    );

    renderRuntimesPage();
    const onlineCard = await screen.findByTestId("runtime-node-node-online");

    fireEvent.click(
      within(onlineCard).getByRole("button", { name: /Pause accepting/i }),
    );
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "You do not have permission to manage this runtime node.",
      ),
    );

    fireEvent.click(
      within(onlineCard).getByRole("button", { name: /Revoke token/i }),
    );
    const alertDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(alertDialog).getByRole("button", { name: "Revoke token" }),
    );
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Only runtime owner or workspace admin can revoke",
      ),
    );
  });

  it("isolates dialogs, tokens, filters, and SSE stream across workspace switches", async () => {
    const issuedToken = "orb_rt_ws1.secretToken";
    mocks.createRuntime.mockResolvedValueOnce({
      node: { ...ONLINE_NODE, nodeId: "node-ws1-new", name: "ws1-new" },
      token: issuedToken,
    });
    const ws2Node: RuntimeNodeSummary = {
      ...ONLINE_NODE,
      nodeId: "node-ws2",
      workspaceId: OTHER_WORKSPACE_ID,
      name: "ws2-runner",
    };

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <RuntimesPage workspaceId={WORKSPACE_ID} />
      </QueryClientProvider>,
    );
    await screen.findByTestId("runtime-node-node-online");

    // Set a search filter and open Register Runtime -> reveal token
    const searchInput = screen.getByRole("searchbox", {
      name: "Filter runtimes",
    });
    fireEvent.change(searchInput, { target: { value: "mac-studio" } });

    fireEvent.click(screen.getByRole("button", { name: "Register runtime" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Runtime name"), {
      target: { value: "ws1-new" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Register runtime" }),
    );
    expect(
      await within(dialog).findByTestId("issued-runtime-token"),
    ).toHaveTextContent(issuedToken);

    // Switch workspace while token dialog is open
    mocks.getRuntimes.mockResolvedValue([ws2Node]);
    rerender(
      <QueryClientProvider client={queryClient}>
        <RuntimesPage workspaceId={OTHER_WORKSPACE_ID} />
      </QueryClientProvider>,
    );

    // Dialog closes, token wiped, filter cleared, new workspace data loaded & new SSE opened
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(issuedToken)).not.toBeInTheDocument();
    expect(
      await screen.findByTestId("runtime-node-node-ws2"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Filter runtimes" }),
    ).toHaveValue("");
    expect(MockEventSource.instances.at(-1)?.url).toContain(
      `/api/enoia/v1/workspaces/${OTHER_WORKSPACE_ID}/runtimes/stream`,
    );
  });

  it("renders loading skeleton, empty state with CTA, and error state with retry", async () => {
    let resolveLoad: ((nodes: RuntimeNodeSummary[]) => void) | null = null;
    mocks.getRuntimes.mockImplementationOnce(
      () =>
        new Promise<RuntimeNodeSummary[]>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const first = renderRuntimesPage();
    expect(screen.getByTestId("runtimes-loading-skeleton")).toBeInTheDocument();

    act(() => {
      resolveLoad?.([]);
    });
    expect(
      await screen.findByText("No runtimes registered yet"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "Register runtime" }).length,
    ).toBeGreaterThanOrEqual(2);
    first.unmount();

    mocks.getRuntimes.mockRejectedValueOnce(new Error("Network down"));
    renderRuntimesPage();
    expect(
      await screen.findByText("Could not load runtimes"),
    ).toBeInTheDocument();

    mocks.getRuntimes.mockResolvedValueOnce([ONLINE_NODE]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByTestId("runtime-node-node-online"),
    ).toBeInTheDocument();
  });
});
