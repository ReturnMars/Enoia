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
import { AiModelSettingsPanel } from "@/components/settings/ai-models/ai-model-settings-panel";
import { ChatApiError } from "@/fetchers/chat/chat-http";
import { isWorkspaceManagerRole } from "@/hooks/queries/chat/use-ai-models-workspace";
import type {
  ModelConfig,
  ModelConfigsResponse,
  ModelSource,
} from "@/types/chat";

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
  createModelConfig: vi.fn(),
  patchModelConfig: vi.fn(),
  deleteModelConfig: vi.fn(),
  testModelConfig: vi.fn(),
  getActiveMemberRole: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  activeOrg: { id: "ws-ai-1", name: "Enoia Core" } as {
    id: string;
    name: string;
  } | null,
  activeOrgPending: false,
  activeOrgError: null as Error | null,
  organizations: [
    { id: "ws-ai-1", name: "Enoia Core" },
    { id: "ws-ai-2", name: "Workspace Beta" },
  ] as Array<{ id: string; name: string }>,
  organizationsPending: false,
  organizationsError: null as Error | null,
  refetchActiveOrg: vi.fn(),
  refetchOrganizations: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
    className,
    ...rest
  }: {
    to: string;
    search?: Record<string, string | undefined>;
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) => {
    let href = to;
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

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useActiveOrganization: () => ({
      data: mocks.activeOrg,
      isPending: mocks.activeOrgPending,
      error: mocks.activeOrgError,
      refetch: mocks.refetchActiveOrg,
    }),
    useListOrganizations: () => ({
      data: mocks.organizations,
      isPending: mocks.organizationsPending,
      error: mocks.organizationsError,
      refetch: mocks.refetchOrganizations,
    }),
    organization: {
      getActiveMemberRole: (...args: unknown[]) =>
        mocks.getActiveMemberRole(...args),
    },
  },
}));

vi.mock("@/fetchers/chat/model-configs", () => ({
  getModelConfigs: (...args: unknown[]) => mocks.getModelConfigs(...args),
  createModelConfig: (...args: unknown[]) => mocks.createModelConfig(...args),
  patchModelConfig: (...args: unknown[]) => mocks.patchModelConfig(...args),
  deleteModelConfig: (...args: unknown[]) => mocks.deleteModelConfig(...args),
  testModelConfig: (...args: unknown[]) => mocks.testModelConfig(...args),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

const WORKSPACE_ID = "ws-ai-1";

const TEAM_CONFIG: ModelConfig = {
  configId: "cfg-team-1",
  workspaceId: WORKSPACE_ID,
  ownerUserId: null,
  scope: "team",
  scene: "default",
  provider: "openai_compatible",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  enabled: true,
  keyMask: "sk-t****4321",
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
};

const PERSONAL_CONFIG: ModelConfig = {
  configId: "cfg-personal-1",
  workspaceId: WORKSPACE_ID,
  ownerUserId: "user-alice",
  scope: "personal",
  scene: "default",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  model: "claude-3-7-sonnet-latest",
  enabled: true,
  keyMask: "sk-a****9876",
  createdAt: "2026-12-05T10:05:00.000Z",
  updatedAt: "2026-12-05T10:05:00.000Z",
};

function serializeAllCaches(queryClient: QueryClient): string {
  const queries = queryClient
    .getQueryCache()
    .getAll()
    .map((q) => ({ key: q.queryKey, data: q.state.data }));
  const mutations = queryClient
    .getMutationCache()
    .getAll()
    .map((m) => ({ variables: m.state.variables, data: m.state.data }));
  return JSON.stringify({ queries, mutations });
}

function renderPanel(scope: ModelSource, requestedWorkspaceId?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  return {
    queryClient,
    ...render(
      <AiModelSettingsPanel
        scope={scope}
        requestedWorkspaceId={requestedWorkspaceId}
      />,
      { wrapper: Wrapper },
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.activeOrg = { id: WORKSPACE_ID, name: "Enoia Core" };
  mocks.activeOrgPending = false;
  mocks.activeOrgError = null;
  mocks.organizations = [
    { id: WORKSPACE_ID, name: "Enoia Core" },
    { id: "ws-ai-2", name: "Workspace Beta" },
  ];
  mocks.organizationsPending = false;
  mocks.organizationsError = null;
  mocks.getActiveMemberRole.mockResolvedValue({
    data: { role: "owner" },
    error: null,
  });
  mocks.getModelConfigs.mockResolvedValue({
    configs: [TEAM_CONFIG, PERSONAL_CONFIG],
    effective: {
      configId: PERSONAL_CONFIG.configId,
      scene: "default",
      provider: PERSONAL_CONFIG.provider,
      model: PERSONAL_CONFIG.model,
      source: "personal",
    },
  } satisfies ModelConfigsResponse);
  localStorage.clear();
  sessionStorage.clear();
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
  vi.unstubAllGlobals();
});

describe("AiModelSettingsPanel", () => {
  it("never reflects plaintext apiKey into DOM attributes while typing OR in DOM/storage/React Query caches after save (P0-1)", async () => {
    const secretApiKey = "sk-live-never-persist-this-secret-9999";
    const createdConfig: ModelConfig = {
      configId: "cfg-personal-new",
      workspaceId: WORKSPACE_ID,
      ownerUserId: "user-alice",
      scope: "personal",
      scene: "default",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4",
      enabled: true,
      keyMask: "sk-l****9999",
      createdAt: "2026-12-05T11:00:00.000Z",
      updatedAt: "2026-12-05T11:00:00.000Z",
    };

    let currentConfigs = [TEAM_CONFIG, PERSONAL_CONFIG];
    mocks.getModelConfigs.mockImplementation(async () => ({
      configs: currentConfigs,
      effective: {
        configId: currentConfigs[currentConfigs.length - 1].configId,
        scene: "default",
        provider: currentConfigs[currentConfigs.length - 1].provider,
        model: currentConfigs[currentConfigs.length - 1].model,
        source: "personal",
      },
    }));
    mocks.createModelConfig.mockImplementation(async () => {
      currentConfigs = [...currentConfigs, createdConfig];
      return createdConfig;
    });

    const { queryClient, container } = renderPanel("personal");
    await screen.findByTestId("model-config-cfg-personal-1");
    expect(
      screen.getByTestId("personal-active-workspace-banner"),
    ).toHaveTextContent("Enoia Core");

    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("radio", { name: /Anthropic Native/i }),
    );
    expect(within(dialog).getByLabelText("Base URL")).toHaveValue(
      "https://api.anthropic.com",
    );

    fireEvent.change(within(dialog).getByLabelText("Model name"), {
      target: { value: "claude-sonnet-4" },
    });
    const keyInput = within(dialog).getByLabelText(
      "API Key",
    ) as HTMLInputElement;
    expect(keyInput).toHaveAttribute("type", "password");
    expect(keyInput).toHaveAttribute("autocomplete", "off");
    fireEvent.change(keyInput, { target: { value: secretApiKey } });

    // P0-1: WHILE dialog is STILL OPEN and user has typed the secret,
    // DOM `value` attribute and `innerHTML` / `outerHTML` MUST NOT contain plaintext apiKey!
    expect(keyInput.getAttribute("value") || "").toBe("");
    expect(keyInput.outerHTML).not.toContain(secretApiKey);
    expect(container.innerHTML).not.toContain(secretApiKey);
    expect(document.body.innerHTML).not.toContain(secretApiKey);

    fireEvent.click(within(dialog).getByRole("button", { name: "Save model" }));

    await waitFor(() =>
      expect(mocks.createModelConfig).toHaveBeenCalledWith(WORKSPACE_ID, {
        scope: "personal",
        scene: "default",
        provider: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4",
        apiKey: secretApiKey,
        enabled: true,
      }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    expect(
      await screen.findByTestId("model-key-mask-cfg-personal-new"),
    ).toHaveTextContent("sk-l****9999");

    // Plaintext API Key must NOT exist anywhere in DOM, storage, QueryCache, or MutationCache
    expect(container.innerHTML).not.toContain(secretApiKey);
    expect(document.body.innerHTML).not.toContain(secretApiKey);
    expect(serializeAllCaches(queryClient)).not.toContain(secretApiKey);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("requires replacement apiKey when changing baseUrl or provider on edit, but allows omitting apiKey when only model changes (P0-2)", async () => {
    mocks.patchModelConfig.mockResolvedValue({
      ...TEAM_CONFIG,
      model: "gpt-4.1",
    });

    renderPanel("team");
    const row = await screen.findByTestId("model-config-cfg-team-1");

    // 1. Changing Base URL without re-entering API key -> blocked with explicit notice
    fireEvent.click(within(row).getByRole("button", { name: "Edit gpt-4o" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("Base URL"), {
      target: { value: "https://evil-or-other.example/v1" },
    });
    expect(
      within(dialog).getByTestId("endpoint-change-key-notice"),
    ).toHaveTextContent("requires re-entering the API key");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    expect(mocks.patchModelConfig).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Re-enter the API key",
    );

    // 2. Providing replacement key allows updating Base URL cleanly
    const replacementKey = "sk-replacement-endpoint-key-8888";
    fireEvent.change(within(dialog).getByLabelText("API Key"), {
      target: { value: replacementKey },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() =>
      expect(mocks.patchModelConfig).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "cfg-team-1",
        {
          baseUrl: "https://evil-or-other.example/v1",
          apiKey: replacementKey,
        },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // 3. Reopen and edit ONLY model name -> omits apiKey cleanly
    mocks.patchModelConfig.mockClear();
    fireEvent.click(within(row).getByRole("button", { name: "Edit gpt-4o" }));
    const dialog2 = await screen.findByRole("dialog");
    expect(within(dialog2).getByLabelText("API Key")).toHaveValue("");
    fireEvent.change(within(dialog2).getByLabelText("Model name"), {
      target: { value: "gpt-4.1" },
    });
    fireEvent.click(
      within(dialog2).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() =>
      expect(mocks.patchModelConfig).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "cfg-team-1",
        { model: "gpt-4.1" },
      ),
    );
    const patchPayload = mocks.patchModelConfig.mock.calls[0]?.[2] as Record<
      string,
      unknown
    >;
    expect("apiKey" in patchPayload).toBe(false);

    // 4. P1-1: Trailing slash normalization (`/v1` -> `/v1/`) does NOT require apiKey
    mocks.patchModelConfig.mockClear();
    fireEvent.click(within(row).getByRole("button", { name: "Edit gpt-4o" }));
    const dialog3 = await screen.findByRole("dialog");
    fireEvent.change(within(dialog3).getByLabelText("Base URL"), {
      target: { value: "https://api.openai.com/v1/" },
    });
    expect(
      within(dialog3).queryByTestId("endpoint-change-key-notice"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(dialog3).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(mocks.patchModelConfig).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "cfg-team-1",
        { baseUrl: "https://api.openai.com/v1/" },
      ),
    );
  });

  it("tests connectivity (success + SSRF), toggles enabled, and deletes with confirmation", async () => {
    mocks.patchModelConfig.mockResolvedValue({
      ...TEAM_CONFIG,
      enabled: false,
    });
    mocks.testModelConfig
      .mockResolvedValueOnce({
        ok: true,
        latencyMs: 142,
        provider: "openai_compatible",
        model: "gpt-4o",
      })
      .mockRejectedValueOnce(
        new ChatApiError(422, "Blocked destination", {
          code: "MODEL_DESTINATION_FORBIDDEN",
        }),
      );
    mocks.deleteModelConfig.mockResolvedValue({ ok: true });

    renderPanel("team");
    const row = await screen.findByTestId("model-config-cfg-team-1");

    // Test connectivity -> success latency
    fireEvent.click(within(row).getByRole("button", { name: "Test" }));
    expect(
      await within(row).findByTestId("model-test-success-cfg-team-1"),
    ).toHaveTextContent("142 ms");

    // Test connectivity -> SSRF 422 MODEL_DESTINATION_FORBIDDEN
    fireEvent.click(within(row).getByRole("button", { name: "Test" }));
    const ssrfError = await within(row).findByTestId(
      "model-test-error-cfg-team-1",
    );
    expect(ssrfError).toHaveAttribute(
      "data-error-code",
      "MODEL_DESTINATION_FORBIDDEN",
    );
    expect(ssrfError).toHaveTextContent("outbound security policy");

    // Toggle enabled
    fireEvent.click(within(row).getByRole("switch", { name: "Toggle gpt-4o" }));
    await waitFor(() =>
      expect(mocks.patchModelConfig).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "cfg-team-1",
        { enabled: false },
      ),
    );

    // Delete with confirmation dialog
    fireEvent.click(within(row).getByRole("button", { name: "Delete gpt-4o" }));
    const alertDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(alertDialog).getByRole("button", { name: "Delete model" }),
    );
    await waitFor(() =>
      expect(mocks.deleteModelConfig).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "cfg-team-1",
      ),
    );
  });

  it("recognizes composite comma-separated admin roles, renders read-only for member, supports ?workspaceId= override, and handles no active workspace cleanly (P1-7)", async () => {
    expect(isWorkspaceManagerRole("member, admin")).toBe(true);
    expect(isWorkspaceManagerRole("owner,custom")).toBe(true);
    expect(isWorkspaceManagerRole(" owner")).toBe(false);
    expect(isWorkspaceManagerRole("member,viewer")).toBe(false);

    // Composite role "member, admin" has write access on team scope
    mocks.getActiveMemberRole.mockResolvedValue({
      data: { role: "member, admin" },
      error: null,
    });
    const first = renderPanel("team", "ws-ai-2");
    await waitFor(() =>
      expect(mocks.getModelConfigs).toHaveBeenCalledWith("ws-ai-2", "default"),
    );
    expect(mocks.getActiveMemberRole).toHaveBeenCalledWith({
      query: { organizationId: "ws-ai-2" },
    });
    expect(
      await screen.findByRole("button", { name: "Add model" }),
    ).toBeEnabled();
    // P1-6: Inline scope switcher preserves ?workspaceId=ws-ai-2 across Team <-> Personal links
    const switcher = screen.getByTestId("ai-models-scope-switcher");
    expect(
      within(switcher).getByRole("link", { name: "My AI Models" }),
    ).toHaveAttribute(
      "href",
      "/dashboard/settings/account/ai-models?workspaceId=ws-ai-2",
    );
    first.unmount();

    // Non-admin member sees read-only masked workspace list
    mocks.getActiveMemberRole.mockResolvedValue({
      data: { role: "member" },
      error: null,
    });
    const second = renderPanel("team");
    const row = await screen.findByTestId("model-config-cfg-team-1");
    expect(
      screen.getByTestId("workspace-models-readonly-notice"),
    ).toBeInTheDocument();
    expect(within(row).getByText("sk-t****4321")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add model" }),
    ).not.toBeInTheDocument();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
    second.unmount();

    // No active workspace renders clean empty state (never infinite skeleton!)
    mocks.activeOrg = null;
    mocks.activeOrgPending = false;
    renderPanel("personal");
    expect(screen.getByTestId("ai-models-no-workspace")).toHaveTextContent(
      "No active workspace selected",
    );
  });

  it("displays explicit error + Retry without empty-state fallback on 503, role error, and workspace error, and guards stale dialog saves (P1-6, P1-7)", async () => {
    // 1. 503 CHAT_KEY_UNAVAILABLE shows alert + Retry and does NOT show "No workspace AI models configured"
    mocks.getModelConfigs.mockRejectedValueOnce(
      new ChatApiError(503, "Key missing", { code: "CHAT_KEY_UNAVAILABLE" }),
    );
    const first = renderPanel("team");
    const alert = await screen.findByTestId("master-key-unavailable-alert");
    expect(alert).toHaveTextContent("ENOIA_CHAT_MASTER_KEY");
    expect(
      within(alert).getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No workspace AI models configured"),
    ).not.toBeInTheDocument();
    first.unmount();

    // 2. Role query failure shows role-error alert instead of misreporting read-only member
    mocks.getActiveMemberRole.mockResolvedValueOnce({
      data: null,
      error: { message: "Network failure" },
    });
    const second = renderPanel("team");
    expect(
      await screen.findByTestId("ai-models-role-error"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("workspace-models-readonly-notice"),
    ).not.toBeInTheDocument();
    second.unmount();

    // 3. Active workspace error shows workspace-error alert instead of "No active workspace"
    mocks.activeOrg = null;
    mocks.activeOrgError = new Error("Session fetch failed");
    const third = renderPanel("personal");
    expect(screen.getByTestId("ai-models-workspace-error")).toBeInTheDocument();
    expect(
      screen.queryByTestId("ai-models-no-workspace"),
    ).not.toBeInTheDocument();
    third.unmount();

    // 4. P1-7: Stale save response from Config A cannot close or corrupt Config B's dialog
    mocks.activeOrg = { id: WORKSPACE_ID, name: "Enoia Core" };
    mocks.activeOrgError = null;
    const secondTeamConfig: ModelConfig = {
      ...TEAM_CONFIG,
      configId: "cfg-team-2",
      model: "gpt-4o-mini",
      enabled: false,
    };
    mocks.getModelConfigs.mockResolvedValue({
      configs: [TEAM_CONFIG, secondTeamConfig],
      effective: null,
    });
    let rejectFirstPatch: ((err: Error) => void) | null = null;
    mocks.patchModelConfig.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirstPatch = reject;
        }),
    );

    renderPanel("team");
    const rowA = await screen.findByTestId("model-config-cfg-team-1");
    const rowB = screen.getByTestId("model-config-cfg-team-2");

    fireEvent.click(within(rowA).getByRole("button", { name: "Edit gpt-4o" }));
    const dialogA = await screen.findByRole("dialog");
    fireEvent.change(within(dialogA).getByLabelText("Model name"), {
      target: { value: "gpt-4o-updated" },
    });
    fireEvent.click(
      within(dialogA).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(rejectFirstPatch).not.toBeNull());

    // Close dialog A while PATCH is in flight, then open Edit on Config B
    fireEvent.keyDown(dialogA, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    fireEvent.click(
      within(rowB).getByRole("button", { name: "Edit gpt-4o-mini" }),
    );
    const dialogB = await screen.findByRole("dialog");
    expect(within(dialogB).getByLabelText("Model name")).toHaveValue(
      "gpt-4o-mini",
    );

    // Now Config A's stale PATCH rejects -> Config B MUST stay clean with no leaked error!
    await act(async () => {
      rejectFirstPatch?.(
        new ChatApiError(502, "Provider error", {
          code: "MODEL_PROVIDER_ERROR",
        }),
      );
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      within(dialogB).queryByTestId("model-form-error"),
    ).not.toBeInTheDocument();
    expect(within(dialogB).getByLabelText("Model name")).toHaveValue(
      "gpt-4o-mini",
    );
  });

  it("surfaces workspace error + Retry when ?workspaceId= is provided and organizations list fails (P1-6)", async () => {
    mocks.organizations = [];
    mocks.organizationsError = new Error("Failed to list organizations");

    renderPanel("team", "ws-ai-2");

    const wsErr = screen.getByTestId("ai-models-workspace-error");
    expect(wsErr).toBeInTheDocument();
    expect(mocks.getModelConfigs).not.toHaveBeenCalled();

    fireEvent.click(within(wsErr).getByRole("button", { name: "Retry" }));
    expect(mocks.refetchOrganizations).toHaveBeenCalledTimes(1);
  });

  it("renders accurate localized diagnostics and sanitized HTTP status pills for connectivity test failures", async () => {
    mocks.testModelConfig
      .mockRejectedValueOnce(
        new ChatApiError(502, "Unauthorized", {
          code: "MODEL_AUTH_FAILED",
          httpStatus: 401,
          detailCode: "upstream_http_error",
        }),
      )
      .mockRejectedValueOnce(
        new ChatApiError(502, "Rate limited", {
          code: "MODEL_RATE_LIMITED",
          httpStatus: 429,
          detailCode: "upstream_http_error",
        }),
      )
      .mockRejectedValueOnce(
        new ChatApiError(502, "Network failed", {
          code: "MODEL_PROVIDER_ERROR",
          detailCode: "network_error",
        }),
      )
      .mockRejectedValueOnce(
        new ChatApiError(504, "Timed out", {
          code: "MODEL_TIMEOUT",
        }),
      );

    renderPanel("team");
    const row = await screen.findByTestId("model-config-cfg-team-1");
    const testBtn = within(row).getByRole("button", { name: "Test" });

    // 1. MODEL_AUTH_FAILED + HTTP 401
    fireEvent.click(testBtn);
    const authErr = await within(row).findByTestId(
      "model-test-error-cfg-team-1",
    );
    expect(authErr).toHaveAttribute("data-error-code", "MODEL_AUTH_FAILED");
    expect(authErr).toHaveTextContent("MODEL_AUTH_FAILED");
    expect(
      within(authErr).getByTestId("model-test-http-status-cfg-team-1"),
    ).toHaveTextContent("HTTP 401");
    expect(authErr).toHaveTextContent(/authentication or permission/i);

    // 2. MODEL_RATE_LIMITED + HTTP 429
    fireEvent.click(testBtn);
    await waitFor(() =>
      expect(
        within(row).getByTestId("model-test-error-cfg-team-1"),
      ).toHaveAttribute("data-error-code", "MODEL_RATE_LIMITED"),
    );
    const rateErr = within(row).getByTestId("model-test-error-cfg-team-1");
    expect(
      within(rateErr).getByTestId("model-test-http-status-cfg-team-1"),
    ).toHaveTextContent("HTTP 429");
    expect(rateErr).toHaveTextContent(/rate-limited|quota/i);
    expect(rateErr.textContent).not.toMatch(/base url|api key/i);

    // 3. MODEL_PROVIDER_ERROR + detailCode network_error (no HTTP status pill)
    fireEvent.click(testBtn);
    await waitFor(() =>
      expect(
        within(row).getByTestId("model-test-error-cfg-team-1"),
      ).toHaveAttribute("data-detail-code", "network_error"),
    );
    const netErr = within(row).getByTestId("model-test-error-cfg-team-1");
    expect(
      within(netErr).queryByTestId("model-test-http-status-cfg-team-1"),
    ).not.toBeInTheDocument();
    expect(netErr).toHaveTextContent(/unable to reach the model gateway/i);

    // 4. MODEL_TIMEOUT
    fireEvent.click(testBtn);
    await waitFor(() =>
      expect(
        within(row).getByTestId("model-test-error-cfg-team-1"),
      ).toHaveAttribute("data-error-code", "MODEL_TIMEOUT"),
    );
    expect(
      within(row).getByTestId("model-test-error-cfg-team-1"),
    ).toHaveTextContent(/timed out/i);
  });
});
