import enUS from "@i18n/en-US.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import { projectBindingQueryKey } from "@/hooks/queries/runtime/run-cache";
import type {
  ProjectOrbytBinding,
  TestProjectBindingGitResponse,
  UpdateProjectBindingResponse,
} from "@/types/runtime";
import { ProjectRuntimeBindingPage } from "./project-runtime-binding-page";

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
  updateProjectBinding: vi.fn(),
  testProjectBindingGit: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  canUpdateProjects: true,
  columns: [
    { id: "col-ready", name: "Ready", slug: "ready", isFinal: false },
    {
      id: "col-progress",
      name: "In Progress",
      slug: "in-progress",
      isFinal: false,
    },
    {
      id: "col-review",
      name: "In Review",
      slug: "in-review",
      isFinal: false,
    },
    { id: "col-done", name: "Done", slug: "done", isFinal: true },
    { id: "col-blocked", name: "Blocked", slug: "blocked", isFinal: false },
  ] as Array<{ id: string; name: string; slug: string; isFinal: boolean }>,
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ projectId: "proj-1" }),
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

vi.mock("@/components/page-title", () => ({
  default: () => null,
}));

vi.mock("@/hooks/queries/workspace/use-active-workspace", () => ({
  default: () => ({
    data: { id: "ws-1", name: "Orbyt Core" },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/queries/project/use-get-project", () => ({
  default: () => ({
    data: { id: "proj-1", name: "Orbyt Web" },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/column/use-get-columns", () => ({
  useGetColumns: () => ({
    data: mocks.columns,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canUpdateProjects: () => mocks.canUpdateProjects,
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

vi.mock("@/fetchers/runtime/update-project-binding", () => ({
  updateProjectBinding: (...args: unknown[]) =>
    mocks.updateProjectBinding(...args),
  default: (...args: unknown[]) => mocks.updateProjectBinding(...args),
}));

vi.mock("@/fetchers/runtime/test-project-binding-git", () => ({
  testProjectBindingGit: (...args: unknown[]) =>
    mocks.testProjectBindingGit(...args),
  default: (...args: unknown[]) => mocks.testProjectBindingGit(...args),
}));

const EXISTING_BINDING: ProjectOrbytBinding = {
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
  gitCredentialMask: "github_pat_••••9999",
  hasGitCredential: true,
  gitPrDraft: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function renderPage(projectId = "proj-1", providedQueryClient?: QueryClient) {
  const queryClient =
    providedQueryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ProjectRuntimeBindingPage key={projectId} projectId={projectId} />
    </QueryClientProvider>,
  );
  return { ...utils, queryClient };
}

beforeEach(() => {
  mocks.canUpdateProjects = true;
  mocks.columns = [
    { id: "col-ready", name: "Ready", slug: "ready", isFinal: false },
    {
      id: "col-progress",
      name: "In Progress",
      slug: "in-progress",
      isFinal: false,
    },
    {
      id: "col-review",
      name: "In Review",
      slug: "in-review",
      isFinal: false,
    },
    { id: "col-done", name: "Done", slug: "done", isFinal: true },
    { id: "col-blocked", name: "Blocked", slug: "blocked", isFinal: false },
  ];
  mocks.getProjectBinding.mockResolvedValue({ binding: EXISTING_BINDING });
  mocks.updateProjectBinding.mockResolvedValue({ binding: EXISTING_BINDING });
  mocks.testProjectBindingGit.mockResolvedValue({
    ok: true,
    repoUrl: "https://github.com/acme/orbyt",
    baseBranch: "main",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProjectRuntimeBindingPage", () => {
  it("uses an uncontrolled password input, clears immediately on submit, and NEVER stores PAT in DOM, QueryCache, or MutationCache", async () => {
    const saveSecretToken = "github_pat_SUPER_SECRET_SAVE_TOKEN_123456";
    const testSecretToken = "github_pat_SUPER_SECRET_TEST_TOKEN_987654";
    const { container, queryClient } = renderPage();

    const patInput = (await screen.findByLabelText(
      /Fine-grained GitHub PAT/i,
    )) as HTMLInputElement;
    expect(patInput.type).toBe("password");
    expect(patInput.getAttribute("autocomplete")).toBe("off");

    // 1. Test connectivity with synthetic PAT -> clears input synchronously & never enters MutationCache or QueryCache
    fireEvent.change(patInput, { target: { value: testSecretToken } });
    expect(patInput.value).toBe(testSecretToken);
    fireEvent.click(
      screen.getByRole("button", { name: /Test GitHub connectivity/i }),
    );
    expect(patInput.value).toBe("");
    await screen.findByTestId("test-git-success");
    expect(mocks.testProjectBindingGit).toHaveBeenCalledWith(
      "ws-1",
      "proj-1",
      expect.objectContaining({
        gitAuthMode: "pat",
        gitAuthToken: testSecretToken,
      }),
    );
    expect(patInput.value).toBe("");
    expect(container.innerHTML).not.toContain(testSecretToken);
    expect(
      JSON.stringify(queryClient.getMutationCache().getAll()),
    ).not.toContain(testSecretToken);
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(
      testSecretToken,
    );

    // 2. Populate uncontrolled DOM input with save PAT & submit
    fireEvent.change(patInput, { target: { value: saveSecretToken } });
    expect(patInput.value).toBe(saveSecretToken);
    // Plaintext secret must NEVER appear in DOM outerHTML / value attribute
    expect(patInput.getAttribute("value")).toBeNull();
    expect(container.innerHTML).not.toContain(saveSecretToken);

    // Submit form -> input clears synchronously & token is sent in payload
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    expect(patInput.value).toBe("");
    await waitFor(() => {
      expect(mocks.updateProjectBinding).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        expect.objectContaining({
          repoId: "orbyt-core",
          gitAuthMode: "pat",
          gitAuthToken: saveSecretToken,
        }),
      );
    });
    expect(container.innerHTML).not.toContain(saveSecretToken);
    expect(
      JSON.stringify(queryClient.getMutationCache().getAll()),
    ).not.toContain(saveSecretToken);
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(
      saveSecretToken,
    );
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  });

  it("blocks duplicate workflow column mappings client-side before sending PUT", async () => {
    renderPage();

    await screen.findByDisplayValue("orbyt-core");

    // Change In Progress column to Ready -> duplicates col-ready
    const inProgressTrigger = screen.getByRole("combobox", {
      name: /^In Progress$/i,
    });
    fireEvent.click(inProgressTrigger, { detail: 1 });

    const readyOption = await screen.findByRole("option", { name: /^Ready$/i });
    fireEvent.pointerDown(readyOption);
    fireEvent.mouseDown(readyOption);
    fireEvent.pointerUp(readyOption);
    fireEvent.mouseUp(readyOption);
    fireEvent.click(readyOption, { detail: 1 });

    const duplicateAlert = await screen.findByTestId("duplicate-columns-alert");
    expect(duplicateAlert).toBeInTheDocument();
    expect(inProgressTrigger).toHaveAttribute("aria-invalid", "true");

    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    expect(mocks.updateProjectBinding).not.toHaveBeenCalled();
  });

  it("requires re-entering PAT or checking clear credential when changing repoUrl on an existing binding", async () => {
    renderPage();

    const repoUrlInput = await screen.findByDisplayValue(
      "https://github.com/acme/orbyt",
    );
    expect(
      screen.getByTestId("saved-credential-mask-badge").textContent,
    ).toContain("github_pat_••••9999");

    // Change repository URL
    fireEvent.change(repoUrlInput, {
      target: { value: "https://github.com/acme/other-repo" },
    });

    // Warning banner must appear immediately
    expect(
      await screen.findByTestId("repo-change-credential-warning"),
    ).toBeInTheDocument();

    // Attempt save without new PAT or clear checkbox -> blocked
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );
    expect(await screen.findByTestId("pat-field-error")).toBeInTheDocument();
    expect(mocks.updateProjectBinding).not.toHaveBeenCalled();

    // Check "Clear saved credential" -> now save succeeds with clearGitCredential: true
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Clear saved GitHub credential/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    await waitFor(() => {
      expect(mocks.updateProjectBinding).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        expect.objectContaining({
          repoUrl: "https://github.com/acme/other-repo",
          clearGitCredential: true,
        }),
      );
    });
    const payload = mocks.updateProjectBinding.mock.calls[0]?.[2] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty("gitAuthToken");
  });

  it("tests GitHub connectivity and maps backend errors such as ACTIVE_RUNS_EXIST and GIT_ACCESS_DENIED", async () => {
    renderPage();

    await screen.findByDisplayValue("orbyt-core");

    // 1. Successful connectivity test
    fireEvent.click(
      screen.getByRole("button", { name: /Test GitHub connectivity/i }),
    );
    const successNotice = await screen.findByTestId("test-git-success");
    expect(successNotice.textContent).toContain("main");

    // 2. Failed connectivity test (GIT_ACCESS_DENIED)
    mocks.testProjectBindingGit.mockRejectedValueOnce(
      new RuntimeApiError(403, "Access denied", { code: "GIT_ACCESS_DENIED" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Test GitHub connectivity/i }),
    );
    const testErr = await screen.findByTestId("test-git-error");
    expect(testErr).toHaveAttribute("data-error-code", "GIT_ACCESS_DENIED");

    // 3. Failed save with 409 ACTIVE_RUNS_EXIST
    mocks.updateProjectBinding.mockRejectedValueOnce(
      new RuntimeApiError(409, "Active runs exist", {
        code: "ACTIVE_RUNS_EXIST",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );
    const submitErr = await screen.findByTestId("project-binding-submit-error");
    expect(submitErr).toHaveAttribute("data-error-code", "ACTIVE_RUNS_EXIST");
  });

  it("rejects host absolute paths entered into repoId", async () => {
    renderPage();

    const repoIdInput = await screen.findByDisplayValue("orbyt-core");
    fireEvent.change(repoIdInput, {
      target: { value: "/Users/developer/orbyt" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    expect(
      await screen.findByText(/never a host absolute path/i),
    ).toBeInTheDocument();
    expect(mocks.updateProjectBinding).not.toHaveBeenCalled();
  });

  it("clears PAT when switching authMode to none, disables test when clearGitCredential is checked, and discards stale in-flight test responses", async () => {
    let resolveDeferredTest!: (value: TestProjectBindingGitResponse) => void;
    mocks.testProjectBindingGit.mockImplementationOnce(
      () =>
        new Promise<TestProjectBindingGitResponse>((resolve) => {
          resolveDeferredTest = resolve;
        }),
    );

    renderPage();

    const patInput = (await screen.findByLabelText(
      /Fine-grained GitHub PAT/i,
    )) as HTMLInputElement;
    const testBtn = screen.getByRole("button", {
      name: /Test GitHub connectivity/i,
    });

    // 1. Start in-flight test, then edit baseBranch -> stale response must be ignored
    fireEvent.click(testBtn);
    const branchInput = screen.getByDisplayValue("main");
    fireEvent.change(branchInput, { target: { value: "release" } });
    resolveDeferredTest({
      ok: true,
      repoUrl: "https://github.com/acme/orbyt",
      baseBranch: "main",
    });
    await waitFor(() => {
      expect(screen.queryByTestId("test-git-success")).toBeNull();
    });

    // 2. Checking clearGitCredential disables Test GitHub connectivity button
    const clearCheckbox = screen.getByRole("checkbox", {
      name: /Clear saved GitHub credential/i,
    });
    fireEvent.click(clearCheckbox);
    expect(testBtn).toBeDisabled();

    // Uncheck to test authMode switch
    fireEvent.click(clearCheckbox);
    expect(testBtn).toBeEnabled();

    // 3. Typing a PAT then switching authMode to "Not configured" immediately clears & disables PAT,
    //    disables Test GitHub connectivity, and saving never quietly reverts mode back to "pat"
    fireEvent.change(patInput, { target: { value: "github_pat_TEMP_TOKEN" } });
    expect(patInput.value).toBe("github_pat_TEMP_TOKEN");

    const noneRadio = screen.getByRole("radio", { name: /Not configured/i });
    fireEvent.click(noneRadio);
    expect(patInput.value).toBe("");
    expect(patInput).toBeDisabled();
    expect(testBtn).toBeDisabled();

    fireEvent.click(clearCheckbox);
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    await waitFor(() => {
      expect(mocks.updateProjectBinding).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        expect.objectContaining({
          gitAuthMode: null,
          clearGitCredential: true,
        }),
      );
    });
    const sentPayload = mocks.updateProjectBinding.mock.calls[0]?.[2] as Record<
      string,
      unknown
    >;
    expect(sentPayload).not.toHaveProperty("gitAuthToken");
  });

  it("does not cross-contaminate Project B cache or view when Project A save settles after switching projects", async () => {
    const bindingA: ProjectOrbytBinding = {
      ...EXISTING_BINDING,
      projectId: "proj-a",
      repoId: "repo-alpha",
    };
    const bindingB: ProjectOrbytBinding = {
      ...EXISTING_BINDING,
      projectId: "proj-b",
      repoId: "repo-beta",
    };

    mocks.getProjectBinding.mockImplementation((_ws: string, projId: string) =>
      Promise.resolve({
        binding: projId === "proj-a" ? bindingA : bindingB,
      }),
    );

    let resolveSaveA!: (value: UpdateProjectBindingResponse) => void;
    mocks.updateProjectBinding.mockImplementationOnce(
      () =>
        new Promise<UpdateProjectBindingResponse>((resolve) => {
          resolveSaveA = resolve;
        }),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <ProjectRuntimeBindingPage key="proj-a" projectId="proj-a" />
      </QueryClientProvider>,
    );

    await screen.findByDisplayValue("repo-alpha");
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    // Switch to Project B while Project A save is still in-flight
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ProjectRuntimeBindingPage key="proj-b" projectId="proj-b" />
      </QueryClientProvider>,
    );

    await screen.findByDisplayValue("repo-beta");

    // Now settle Project A's save
    resolveSaveA({
      binding: { ...bindingA, repoId: "repo-alpha-saved" },
    });

    await waitFor(() => {
      const cachedA = queryClient.getQueryData<{
        binding: ProjectOrbytBinding | null;
      }>(projectBindingQueryKey("ws-1", "proj-a"));
      expect(cachedA?.binding?.repoId).toBe("repo-alpha-saved");
    });

    // Project B cache & rendered input MUST remain untouched, and no toast from Project A
    const cachedB = queryClient.getQueryData<{
      binding: ProjectOrbytBinding | null;
    }>(projectBindingQueryKey("ws-1", "proj-b"));
    expect(cachedB?.binding?.repoId).toBe("repo-beta");
    expect(screen.getByDisplayValue("repo-beta")).toBeInTheDocument();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("renders a load error state with Retry instead of an empty form when GET binding fails", async () => {
    mocks.getProjectBinding.mockRejectedValueOnce(
      new RuntimeApiError(500, "Database unavailable"),
    );

    renderPage();

    const loadErr = await screen.findByTestId("project-binding-load-error");
    expect(loadErr).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Save Runtime binding/i }),
    ).toBeNull();

    // Retry recovers and renders the form
    mocks.getProjectBinding.mockResolvedValueOnce({
      binding: EXISTING_BINDING,
    });
    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));
    expect(await screen.findByDisplayValue("orbyt-core")).toBeInTheDocument();
  });

  it("wipes detached PAT input value on unmount even after a cold-load skeleton render", async () => {
    let resolveBinding!: (value: {
      binding: ProjectOrbytBinding | null;
    }) => void;
    mocks.getProjectBinding.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBinding = resolve;
        }),
    );

    const view = renderPage();
    // Initial cold-load state renders skeleton with NO password input mounted yet
    expect(screen.queryByLabelText(/Fine-grained GitHub PAT/i)).toBeNull();

    // Resolve binding -> password input mounts
    resolveBinding({ binding: EXISTING_BINDING });
    const patInput = (await screen.findByLabelText(
      /Fine-grained GitHub PAT/i,
    )) as HTMLInputElement;

    const coldSecret = "github_pat_COLD_LOAD_DETACHED_SECRET";
    fireEvent.change(patInput, { target: { value: coldSecret } });
    expect(patInput.value).toBe(coldSecret);

    // Unmount page -> detached DOM node's .value MUST be actively wiped to ""
    view.unmount();
    expect(patInput.value).toBe("");
  });

  it("prevents A -> B -> A cross-instance out-of-order save from rolling back newer Project A cache", async () => {
    const bindingA: ProjectOrbytBinding = {
      ...EXISTING_BINDING,
      projectId: "proj-a",
      repoId: "repo-a-initial",
    };
    const bindingB: ProjectOrbytBinding = {
      ...EXISTING_BINDING,
      projectId: "proj-b",
      repoId: "repo-b-initial",
    };

    mocks.getProjectBinding.mockImplementation((_ws: string, projId: string) =>
      Promise.resolve({
        binding: projId === "proj-a" ? bindingA : bindingB,
      }),
    );

    let resolveSave1!: (value: UpdateProjectBindingResponse) => void;
    let resolveSave2!: (value: UpdateProjectBindingResponse) => void;
    const save1Promise = new Promise<UpdateProjectBindingResponse>(
      (resolve) => {
        resolveSave1 = resolve;
      },
    );
    const save2Promise = new Promise<UpdateProjectBindingResponse>(
      (resolve) => {
        resolveSave2 = resolve;
      },
    );
    mocks.updateProjectBinding
      .mockImplementationOnce(() => save1Promise)
      .mockImplementationOnce(() => save2Promise);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    // 1. Mount Project A, trigger Save #1 (slow)
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ProjectRuntimeBindingPage key="proj-a" projectId="proj-a" />
      </QueryClientProvider>,
    );
    const repoInput1 = await screen.findByDisplayValue("repo-a-initial");
    fireEvent.change(repoInput1, { target: { value: "repo-a-v1" } });
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    // 2. Switch to Project B
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ProjectRuntimeBindingPage key="proj-b" projectId="proj-b" />
      </QueryClientProvider>,
    );
    await screen.findByDisplayValue("repo-b-initial");

    // 3. Switch back to a fresh Project A instance and trigger Save #2
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ProjectRuntimeBindingPage key="proj-a" projectId="proj-a" />
      </QueryClientProvider>,
    );
    const repoInput2 = await screen.findByDisplayValue("repo-a-initial");
    fireEvent.change(repoInput2, { target: { value: "repo-a-v2" } });
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    // 4. Save #2 completes FIRST
    resolveSave2({
      binding: {
        ...bindingA,
        repoId: "repo-a-v2",
        updatedAt: "2026-12-06T12:05:00.000Z",
      },
    });
    await save2Promise;
    await waitFor(() => {
      const cached = queryClient.getQueryData<{
        binding: ProjectOrbytBinding | null;
      }>(projectBindingQueryKey("ws-1", "proj-a"));
      expect(cached?.binding?.repoId).toBe("repo-a-v2");
    });

    // 5. Stale Save #1 completes SECOND -> await full settlement and assert cache stays on repo-a-v2
    resolveSave1({
      binding: {
        ...bindingA,
        repoId: "repo-a-v1",
        updatedAt: "2026-12-06T12:04:00.000Z",
      },
    });
    await save1Promise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const cachedAfterStaleSave = queryClient.getQueryData<{
      binding: ProjectOrbytBinding | null;
    }>(projectBindingQueryKey("ws-1", "proj-a"));
    expect(cachedAfterStaleSave?.binding?.repoId).toBe("repo-a-v2");
  });

  it("cancels in-flight GET before committing PUT so a slow GET cannot overwrite newer saved binding", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    renderPage("proj-1", queryClient);
    const repoInput = await screen.findByDisplayValue("orbyt-core");

    // Start a slow background GET /binding refetch
    let resolveSlowGet!: (value: {
      binding: ProjectOrbytBinding | null;
    }) => void;
    const slowGetPromise = new Promise<{
      binding: ProjectOrbytBinding | null;
    }>((resolve) => {
      resolveSlowGet = resolve;
    });
    mocks.getProjectBinding.mockImplementationOnce(() => slowGetPromise);
    void queryClient.invalidateQueries({
      queryKey: projectBindingQueryKey("ws-1", "proj-1"),
    });
    await waitFor(() =>
      expect(mocks.getProjectBinding).toHaveBeenCalledTimes(2),
    );

    // While slow GET is still in-flight, submit a newer PUT save
    const savedBinding: ProjectOrbytBinding = {
      ...EXISTING_BINDING,
      repoId: "orbyt-saved-newer",
      updatedAt: "2026-12-06T13:00:00.000Z",
    };
    mocks.updateProjectBinding.mockResolvedValueOnce({ binding: savedBinding });

    fireEvent.change(repoInput, { target: { value: "orbyt-saved-newer" } });
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    await waitFor(() => {
      const cached = queryClient.getQueryData<{
        binding: ProjectOrbytBinding | null;
      }>(projectBindingQueryKey("ws-1", "proj-1"));
      expect(cached?.binding?.repoId).toBe("orbyt-saved-newer");
    });

    // Now the stale slow GET finally resolves with the older snapshot -> MUST NOT roll back cache
    resolveSlowGet({ binding: EXISTING_BINDING });
    await slowGetPromise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const cachedAfterSlowGet = queryClient.getQueryData<{
      binding: ProjectOrbytBinding | null;
    }>(projectBindingQueryKey("ws-1", "proj-1"));
    expect(cachedAfterSlowGet?.binding?.repoId).toBe("orbyt-saved-newer");
  });

  it("supports optional Backlog and Human Acceptance 7-column binding, unbinding to null, and duplicate validation", async () => {
    mocks.columns = [
      { id: "col-backlog", name: "Backlog", slug: "backlog", isFinal: false },
      { id: "col-ready", name: "Ready", slug: "ready", isFinal: false },
      {
        id: "col-progress",
        name: "In Progress",
        slug: "in-progress",
        isFinal: false,
      },
      {
        id: "col-review",
        name: "In Review",
        slug: "in-review",
        isFinal: false,
      },
      {
        id: "col-acceptance",
        name: "Human Acceptance",
        slug: "human-acceptance",
        isFinal: false,
      },
      { id: "col-done", name: "Done", slug: "done", isFinal: true },
      { id: "col-blocked", name: "Blocked", slug: "blocked", isFinal: false },
    ];
    mocks.getProjectBinding.mockResolvedValueOnce({
      binding: {
        ...EXISTING_BINDING,
        backlogColumnId: "col-backlog",
        humanAcceptanceColumnId: "col-acceptance",
      },
    });
    mocks.updateProjectBinding.mockResolvedValueOnce({
      binding: {
        ...EXISTING_BINDING,
        backlogColumnId: null,
        humanAcceptanceColumnId: "col-acceptance",
      },
    });

    renderPage();
    await screen.findByDisplayValue("orbyt-core");

    // 1. Selecting Ready for Backlog causes duplicate validation across optional + required stages
    const backlogTrigger = screen.getByRole("combobox", { name: /^Backlog$/i });
    fireEvent.click(backlogTrigger, { detail: 1 });
    const readyOption = await screen.findByRole("option", { name: /^Ready$/i });
    fireEvent.pointerDown(readyOption);
    fireEvent.mouseDown(readyOption);
    fireEvent.pointerUp(readyOption);
    fireEvent.mouseUp(readyOption);
    fireEvent.click(readyOption, { detail: 1 });

    expect(
      await screen.findByTestId("duplicate-columns-alert"),
    ).toBeInTheDocument();
    expect(backlogTrigger).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );
    expect(mocks.updateProjectBinding).not.toHaveBeenCalled();

    // 2. Unbind Backlog by selecting "Unmapped / None" -> sends backlogColumnId: null while keeping humanAcceptanceColumnId
    fireEvent.click(backlogTrigger, { detail: 1 });
    const unmappedOption = await screen.findByRole("option", {
      name: /Unmapped \/ None/i,
    });
    fireEvent.pointerDown(unmappedOption);
    fireEvent.mouseDown(unmappedOption);
    fireEvent.pointerUp(unmappedOption);
    fireEvent.mouseUp(unmappedOption);
    fireEvent.click(unmappedOption, { detail: 1 });

    expect(screen.queryByTestId("duplicate-columns-alert")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );

    await waitFor(() => {
      expect(mocks.updateProjectBinding).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        expect.objectContaining({
          backlogColumnId: null,
          humanAcceptanceColumnId: "col-acceptance",
          readyColumnId: "col-ready",
          doneColumnId: "col-done",
        }),
      );
    });
  });

  it("surfaces HUMAN_SESSION_REQUIRED and BINDING_COLUMNS_INVALID errors cleanly", async () => {
    renderPage();
    await screen.findByDisplayValue("orbyt-core");

    mocks.updateProjectBinding.mockRejectedValueOnce(
      new RuntimeApiError(403, "Human session required", {
        code: "HUMAN_SESSION_REQUIRED",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Save Runtime binding/i }),
    );
    const err = await screen.findByTestId("project-binding-submit-error");
    expect(err).toHaveAttribute("data-error-code", "HUMAN_SESSION_REQUIRED");
    expect(err.textContent).toMatch(/interactive human session/i);
  });

  it("P1-1: refetches invalidated project binding upon remount despite global refetchOnMount: false", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
        },
        mutations: { retry: false },
      },
    });

    const first = renderPage("proj-1", queryClient);
    expect(await screen.findByDisplayValue("orbyt-core")).toBeInTheDocument();
    expect(mocks.getProjectBinding).toHaveBeenCalledTimes(1);
    first.unmount();

    mocks.getProjectBinding.mockResolvedValueOnce({
      binding: {
        ...EXISTING_BINDING,
        repoId: "orbyt-refetched-fresh",
        updatedAt: "2026-12-07T12:00:00.000Z",
      },
    });
    await queryClient.invalidateQueries({
      queryKey: projectBindingQueryKey("ws-1", "proj-1"),
    });

    renderPage("proj-1", queryClient);
    await waitFor(() => {
      expect(mocks.getProjectBinding).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByDisplayValue("orbyt-refetched-fresh"),
    ).toBeInTheDocument();
  });

  it("clears live DOM PAT input immediately on Test GitHub connectivity submit on both success and error paths", async () => {
    const patSuccess = "github_pat_TEST_CLEAR_SUCCESS_111111";
    const patError = "github_pat_TEST_CLEAR_ERROR_222222";
    const { container } = renderPage();

    const patInput = (await screen.findByLabelText(
      /Fine-grained GitHub PAT/i,
    )) as HTMLInputElement;
    const testBtn = screen.getByRole("button", {
      name: /Test GitHub connectivity/i,
    });

    // 1. Success path: live DOM .value clears synchronously upon click and stays "" after resolution
    fireEvent.change(patInput, { target: { value: patSuccess } });
    expect(patInput.value).toBe(patSuccess);

    fireEvent.click(testBtn);
    expect(patInput.value).toBe("");

    await screen.findByTestId("test-git-success");
    expect(mocks.testProjectBindingGit).toHaveBeenNthCalledWith(
      1,
      "ws-1",
      "proj-1",
      expect.objectContaining({
        gitAuthMode: "pat",
        gitAuthToken: patSuccess,
      }),
    );
    expect(patInput.value).toBe("");
    expect(patInput.getAttribute("value")).toBeNull();
    expect(container.innerHTML).not.toContain(patSuccess);

    // 2. Error path: live DOM .value clears synchronously upon click and stays "" after rejection
    mocks.testProjectBindingGit.mockRejectedValueOnce(
      new RuntimeApiError(403, "Access denied", { code: "GIT_ACCESS_DENIED" }),
    );
    fireEvent.change(patInput, { target: { value: patError } });
    expect(patInput.value).toBe(patError);

    fireEvent.click(testBtn);
    expect(patInput.value).toBe("");

    const errBanner = await screen.findByTestId("test-git-error");
    expect(errBanner).toHaveAttribute("data-error-code", "GIT_ACCESS_DENIED");
    expect(mocks.testProjectBindingGit).toHaveBeenNthCalledWith(
      2,
      "ws-1",
      "proj-1",
      expect.objectContaining({
        gitAuthMode: "pat",
        gitAuthToken: patError,
      }),
    );
    expect(patInput.value).toBe("");
    expect(patInput.getAttribute("value")).toBeNull();
    expect(container.innerHTML).not.toContain(patError);
  });
});
