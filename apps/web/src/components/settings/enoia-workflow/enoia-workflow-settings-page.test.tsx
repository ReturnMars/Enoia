import enUS from "@i18n/en-US.json";
import {
  onlineManager,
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
import { RuntimeApiError } from "@/fetchers/runtime/runtime-http";
import {
  projectRoleTemplatesQueryKey,
  projectWorkflowQueryKey,
  workspaceRoleTemplatesQueryKey,
} from "@/hooks/queries/runtime/workflow-cache";
import {
  type GetProjectWorkflowResponse,
  getPresetWorkflowConfig,
  type ListRoleTemplatesResponse,
  type RoleTemplateEntry,
} from "@/types/runtime";
import { EnoiaWorkflowSettingsPage } from "./enoia-workflow-settings-page";
import { WorkspaceRoleTemplatesPage } from "./workspace-role-templates-page";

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

const DEFAULT_MEMBERS = [
  {
    userId: "user-alice",
    role: "owner",
    user: {
      id: "user-alice",
      name: "Alice Owner",
      email: "alice@enoia.dev",
    },
  },
  {
    userId: "user-bob",
    role: "member",
    user: {
      id: "user-bob",
      name: "Bob Maintainer",
      email: "bob@enoia.dev",
    },
  },
];

const mocks = vi.hoisted(() => ({
  getProjectWorkflow: vi.fn(),
  updateProjectWorkflow: vi.fn(),
  getProjectRoleTemplates: vi.fn(),
  updateProjectRoleTemplate: vi.fn(),
  rollbackProjectRoleTemplate: vi.fn(),
  getWorkspaceRoleTemplates: vi.fn(),
  updateWorkspaceRoleTemplate: vi.fn(),
  rollbackWorkspaceRoleTemplate: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  canUpdateProjects: true,
  workspaceRole: "admin" as string | undefined,
  aiWorkspaceIsAdmin: true,
  activeWorkspaceId: "ws-1",
  aiWorkspaceId: "ws-1",
  members: [] as Array<{
    userId: string;
    role: string;
    user: { id: string; name: string; email: string };
  }>,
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
    data: { id: mocks.activeWorkspaceId, name: "Enoia Core" },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/queries/project/use-get-project", () => ({
  default: () => ({
    data: { id: "proj-1", name: "Enoia Web" },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/column/use-get-columns", () => ({
  useGetColumns: () => ({
    data: [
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
      { id: "col-done", name: "Done", slug: "done", isFinal: true },
      { id: "col-blocked", name: "Blocked", slug: "blocked", isFinal: false },
    ],
    isLoading: false,
  }),
}));

vi.mock(
  "@/hooks/queries/workspace-users/use-get-active-workspace-users",
  () => ({
    useGetActiveWorkspaceUsers: () => ({
      data: {
        members: mocks.members,
      },
      isLoading: false,
    }),
  }),
);

vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canUpdateProjects: () => mocks.canUpdateProjects,
    role: mocks.workspaceRole,
  }),
}));

vi.mock("@/hooks/queries/chat/use-ai-models-workspace", () => ({
  isWorkspaceManagerRole: (role?: string) =>
    role === "owner" || role === "admin",
  useAiModelsWorkspace: () => ({
    workspaceId: mocks.aiWorkspaceId,
    workspaceName: "Enoia Core",
    isWorkspaceLoading: false,
    isWorkspaceError: false,
    refetchWorkspace: vi.fn(),
    isAdmin: mocks.aiWorkspaceIsAdmin,
    isCheckingRole: false,
    isRoleError: false,
    refetchRole: vi.fn(),
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

vi.mock("@/fetchers/runtime/get-project-workflow", () => ({
  getProjectWorkflow: (...args: unknown[]) => mocks.getProjectWorkflow(...args),
  default: (...args: unknown[]) => mocks.getProjectWorkflow(...args),
}));

vi.mock("@/fetchers/runtime/update-project-workflow", () => ({
  updateProjectWorkflow: (...args: unknown[]) =>
    mocks.updateProjectWorkflow(...args),
  default: (...args: unknown[]) => mocks.updateProjectWorkflow(...args),
}));

vi.mock("@/fetchers/runtime/role-templates", () => ({
  getProjectRoleTemplates: (...args: unknown[]) =>
    mocks.getProjectRoleTemplates(...args),
  updateProjectRoleTemplate: (...args: unknown[]) =>
    mocks.updateProjectRoleTemplate(...args),
  rollbackProjectRoleTemplate: (...args: unknown[]) =>
    mocks.rollbackProjectRoleTemplate(...args),
  getWorkspaceRoleTemplates: (...args: unknown[]) =>
    mocks.getWorkspaceRoleTemplates(...args),
  updateWorkspaceRoleTemplate: (...args: unknown[]) =>
    mocks.updateWorkspaceRoleTemplate(...args),
  rollbackWorkspaceRoleTemplate: (...args: unknown[]) =>
    mocks.rollbackWorkspaceRoleTemplate(...args),
}));

function makeTemplatesResponse(
  overrides: Partial<
    Record<RoleTemplateEntry["role"], Partial<RoleTemplateEntry>>
  > = {},
): ListRoleTemplatesResponse {
  const base: RoleTemplateEntry[] = [
    {
      role: "architect",
      active: null,
      effective: {
        templateSource: "builtin",
        templateVersion: 1,
        templateRevisionId: null,
        content: "# Built-in Architect Contract",
        contentSha256:
          "aaaaaaaaaaaaaaaa1111111111111111bbbbbbbbbbbbbbbb2222222222222222",
        constraints: {
          readOnly: false,
          allowTestCommand: true,
          allowDelivery: true,
          allowMerge: false,
        },
      },
      history: [],
    },
    {
      role: "developer",
      active: null,
      effective: {
        templateSource: "workspace",
        templateVersion: 2,
        templateRevisionId: "rev-ws-dev-2",
        content: "# Workspace Developer Contract",
        contentSha256:
          "bbbbbbbbbbbbbbbb1111111111111111cccccccccccccccc2222222222222222",
        constraints: {
          readOnly: false,
          allowTestCommand: true,
          allowDelivery: true,
          allowMerge: false,
        },
      },
      history: [],
    },
    {
      role: "reviewer",
      active: {
        revisionId: "rev-proj-rev-2",
        workspaceId: "ws-1",
        projectId: "proj-1",
        scope: "project",
        role: "reviewer",
        version: 2,
        overrideMode: "override",
        isActive: true,
        content: "# Project Reviewer Strict Checklist v2",
        contentSha256:
          "cccccccccccccccc1111111111111111dddddddddddddddd2222222222222222",
        changeNote: "Require migration rollback check",
        createdBy: "user-alice",
        createdAt: "2026-12-07T08:00:00.000Z",
      },
      effective: {
        templateSource: "project",
        templateVersion: 2,
        templateRevisionId: "rev-proj-rev-2",
        content: "# Project Reviewer Strict Checklist v2",
        contentSha256:
          "cccccccccccccccc1111111111111111dddddddddddddddd2222222222222222",
        constraints: {
          readOnly: true,
          allowTestCommand: false,
          allowDelivery: false,
          allowMerge: false,
        },
      },
      history: [
        {
          revisionId: "rev-proj-rev-2",
          role: "reviewer",
          version: 2,
          overrideMode: "override",
          isActive: true,
          contentSha256:
            "cccccccccccccccc1111111111111111dddddddddddddddd2222222222222222",
          changeNote: "Require migration rollback check",
          createdBy: "user-alice",
          createdAt: "2026-12-07T08:00:00.000Z",
        },
        {
          revisionId: "rev-proj-rev-1",
          role: "reviewer",
          version: 1,
          overrideMode: "override",
          isActive: false,
          contentSha256:
            "1111111111111111aaaaaaaaaaaaaaaa2222222222222222bbbbbbbbbbbbbbbb",
          changeNote: "Initial project reviewer checklist",
          createdBy: "user-bob",
          createdAt: "2026-12-06T08:00:00.000Z",
        },
      ],
    },
    {
      role: "qa",
      active: null,
      effective: {
        templateSource: "builtin",
        templateVersion: 1,
        templateRevisionId: null,
        content: "# Built-in QA Contract",
        contentSha256:
          "dddddddddddddddd1111111111111111eeeeeeeeeeeeeeee2222222222222222",
        constraints: {
          readOnly: true,
          allowTestCommand: true,
          allowDelivery: false,
          allowMerge: false,
        },
      },
      history: [],
    },
  ];

  return {
    templates: base.map((item) => ({
      ...item,
      ...overrides[item.role],
    })),
  };
}

function makeWorkflowResponse(
  overrides: Partial<GetProjectWorkflowResponse> = {},
): GetProjectWorkflowResponse {
  return {
    workflow: {
      projectId: "proj-1",
      workspaceId: "ws-1",
      templateKey: "standard",
      version: 2,
      config: getPresetWorkflowConfig("standard"),
      updatedBy: "user-alice",
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
    },
    columns: {
      backlog: "col-backlog",
      ready: "col-ready",
      in_progress: "col-progress",
      in_review: "col-review",
      human_acceptance: null,
      done: "col-done",
      blocked: "col-blocked",
    },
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
  onlineManager.setOnline(true);
  mocks.canUpdateProjects = true;
  mocks.workspaceRole = "admin";
  mocks.aiWorkspaceIsAdmin = true;
  mocks.activeWorkspaceId = "ws-1";
  mocks.aiWorkspaceId = "ws-1";
  mocks.members = [...DEFAULT_MEMBERS];
  mocks.getProjectWorkflow.mockResolvedValue(makeWorkflowResponse());
  mocks.updateProjectWorkflow.mockResolvedValue({
    workflow: {
      ...makeWorkflowResponse().workflow!,
      version: 3,
    },
  });
  mocks.getProjectRoleTemplates.mockResolvedValue(makeTemplatesResponse());
  mocks.getWorkspaceRoleTemplates.mockResolvedValue(makeTemplatesResponse());
});

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
  vi.clearAllMocks();
});

describe("EnoiaWorkflowSettingsPage — Workflow & Approval Gates", () => {
  it("shows unbound callout linking to runtime settings when project binding is absent and sends expectedVersion: 0 on first save", async () => {
    mocks.getProjectWorkflow.mockResolvedValueOnce({
      workflow: null,
      columns: null,
    });
    mocks.updateProjectWorkflow.mockResolvedValueOnce({
      workflow: {
        projectId: "proj-1",
        workspaceId: "ws-1",
        templateKey: "fast",
        version: 1,
        config: getPresetWorkflowConfig("fast"),
        updatedBy: "user-alice",
        createdAt: "2026-12-07T08:00:00.000Z",
        updatedAt: "2026-12-07T08:00:00.000Z",
      },
    });

    renderWithQuery(<EnoiaWorkflowSettingsPage projectId="proj-1" />);

    const callout = await screen.findByTestId("workflow-unbound-callout");
    expect(callout).toBeInTheDocument();
    expect(
      within(callout).getByRole("link", { name: /Configure Runtime binding/i }),
    ).toHaveAttribute("href", "/dashboard/settings/projects/proj-1/runtime");
    expect(screen.getByTestId("step6-policy-notice")).toBeInTheDocument();

    // Choose Fast preset and save -> expectedVersion must be 0
    fireEvent.click(screen.getByTestId("preset-option-fast"));
    fireEvent.click(screen.getByTestId("save-workflow-button"));

    await waitFor(() => {
      expect(mocks.updateProjectWorkflow).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        {
          templateKey: "fast",
          expectedVersion: 0,
        },
      );
    });
  });

  it("shows partial mapping fail-closed Done hint, handles 409 WORKFLOW_VERSION_CONFLICT with one-click Reload Latest, and surfaces WORKFLOW_APPROVER_NOT_MEMBER", async () => {
    renderWithQuery(<EnoiaWorkflowSettingsPage projectId="proj-1" />);

    expect(
      await screen.findByTestId("workflow-partial-mapping-hint"),
    ).toHaveTextContent(/fail-closed/i);
    expect(screen.getByTestId("workflow-current-version")).toHaveTextContent(
      "v2",
    );

    // 1. Optimistic concurrency conflict on save
    mocks.updateProjectWorkflow.mockRejectedValueOnce(
      new RuntimeApiError(409, "Conflict", {
        code: "WORKFLOW_VERSION_CONFLICT",
      }),
    );

    fireEvent.click(screen.getByTestId("save-workflow-button"));

    const conflictBanner = await screen.findByTestId(
      "workflow-version-conflict-banner",
    );
    expect(conflictBanner).toHaveAttribute(
      "data-error-code",
      "WORKFLOW_VERSION_CONFLICT",
    );

    // Clicking Reload latest refetches workflow and clears banner
    mocks.getProjectWorkflow.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflow: {
          ...makeWorkflowResponse().workflow!,
          templateKey: "fast",
          version: 4,
          updatedAt: "2026-12-07T09:00:00.000Z",
        },
      }),
    );
    fireEvent.click(screen.getByTestId("workflow-reload-latest-button"));

    await waitFor(() => {
      expect(screen.getByTestId("workflow-current-version")).toHaveTextContent(
        "v4",
      );
    });
    expect(screen.queryByTestId("workflow-version-conflict-banner")).toBeNull();

    // 2. Switch to Custom, select Bob as explicit approver, and simulate 400 WORKFLOW_APPROVER_NOT_MEMBER
    fireEvent.click(screen.getByTestId("preset-option-custom"));
    fireEvent.click(screen.getByTestId("gate-backlog_to_ready-user-user-bob"));

    mocks.updateProjectWorkflow.mockRejectedValueOnce(
      new RuntimeApiError(400, "Approver not member", {
        code: "WORKFLOW_APPROVER_NOT_MEMBER",
      }),
    );
    fireEvent.click(screen.getByTestId("save-workflow-button"));

    const errBanner = await screen.findByTestId("workflow-submit-error");
    expect(errBanner).toHaveAttribute(
      "data-error-code",
      "WORKFLOW_APPROVER_NOT_MEMBER",
    );
  });

  it("enforces read-only mode when user lacks owner/admin/project:update", async () => {
    mocks.canUpdateProjects = false;
    mocks.workspaceRole = "member";

    renderWithQuery(<EnoiaWorkflowSettingsPage projectId="proj-1" />);

    expect(await screen.findByTestId("save-workflow-button")).toBeDisabled();
    expect(
      screen.getByText(/read-only access to this project's Enoia workflow/i),
    ).toBeInTheDocument();
  });
});

describe("EnoiaWorkflowSettingsPage & WorkspaceRoleTemplatesPage — 3-Layer Role Templates", () => {
  it("displays 3-layer effective source badges, immutable security constraints, override save, reset to inherit, and one-click rollback", async () => {
    renderWithQuery(
      <EnoiaWorkflowSettingsPage projectId="proj-1" initialTab="templates" />,
    );

    // Architect defaults to builtin -> Reset to inherit disabled
    expect(
      await screen.findByTestId("role-source-badge-architect"),
    ).toHaveTextContent("Built-in");
    expect(screen.getByTestId("role-source-badge-developer")).toHaveTextContent(
      "Workspace",
    );
    expect(screen.getByTestId("role-source-badge-reviewer")).toHaveTextContent(
      "Project",
    );
    expect(screen.getByTestId("reset-to-inherit-button")).toBeDisabled();

    // Switch to Reviewer (project override v2, strictly read-only & forbidden test command)
    fireEvent.click(screen.getByTestId("role-tab-reviewer"));

    expect(
      await screen.findByTestId("active-role-effective-source"),
    ).toHaveTextContent("Project");
    expect(screen.getByTestId("active-role-version")).toHaveTextContent("v2");
    expect(screen.getByTestId("active-role-digest")).toHaveTextContent(
      "sha256:cccccccccccccccc",
    );

    const constraints = screen.getByTestId("role-constraints-panel");
    expect(constraints).toHaveTextContent(/cannot override/i);
    expect(screen.getByTestId("constraint-read-only")).toHaveTextContent(
      /Read-only/i,
    );
    expect(screen.getByTestId("constraint-test-command")).toHaveTextContent(
      /Forbidden/i,
    );
    expect(screen.getByTestId("constraint-merge")).toHaveTextContent(
      /Forbidden/i,
    );

    // Save override v3 with changeNote
    mocks.updateProjectRoleTemplate.mockResolvedValueOnce({
      revision: {
        revisionId: "rev-proj-rev-3",
        workspaceId: "ws-1",
        projectId: "proj-1",
        scope: "project",
        role: "reviewer",
        version: 3,
        overrideMode: "override",
        isActive: true,
        content: "# Updated Reviewer Checklist v3",
        contentSha256: "eeeeeeeeeeeeeeee1111111111111111",
        changeNote: "Check XSS sanitization",
        createdBy: "user-alice",
        createdAt: "2026-12-07T09:00:00.000Z",
      },
    });
    const editor = screen.getByLabelText(/Role contract Markdown/i);
    fireEvent.change(editor, {
      target: { value: "# Updated Reviewer Checklist v3" },
    });
    fireEvent.change(screen.getByLabelText(/Change note/i), {
      target: { value: "Check XSS sanitization" },
    });
    fireEvent.click(screen.getByTestId("save-role-override-button"));

    await waitFor(() => {
      expect(mocks.updateProjectRoleTemplate).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        "reviewer",
        {
          overrideMode: "override",
          content: "# Updated Reviewer Checklist v3",
          changeNote: "Check XSS sanitization",
        },
      );
    });

    // Reset to inherit button is enabled for overridden role -> calls overrideMode: "inherit"
    mocks.updateProjectRoleTemplate.mockResolvedValueOnce({
      revision: {
        revisionId: "rev-proj-rev-4",
        workspaceId: "ws-1",
        projectId: "proj-1",
        scope: "project",
        role: "reviewer",
        version: 4,
        overrideMode: "inherit",
        isActive: true,
        content: "",
        contentSha256: "e3b0c44298fc1c149afbf4c8996fb924",
        changeNote: null,
        createdBy: "user-alice",
        createdAt: "2026-12-07T09:05:00.000Z",
      },
    });
    const resetBtn = screen.getByTestId("reset-to-inherit-button");
    expect(resetBtn).toBeEnabled();
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(mocks.updateProjectRoleTemplate).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        "reviewer",
        { overrideMode: "inherit" },
      );
    });

    // Version history descending: v2 is active (disabled), v1 is rollback-able (one-click)
    expect(screen.getByTestId("rollback-v2")).toBeDisabled();
    const rollbackV1 = screen.getByTestId("rollback-v1");
    expect(rollbackV1).toBeEnabled();

    mocks.rollbackProjectRoleTemplate.mockResolvedValueOnce({
      revision: {
        revisionId: "rev-proj-rev-5",
        workspaceId: "ws-1",
        projectId: "proj-1",
        scope: "project",
        role: "reviewer",
        version: 5,
        overrideMode: "override",
        isActive: true,
        content: "# Initial Reviewer v1",
        contentSha256: "1111111111111111aaaaaaaaaaaaaaaa",
        changeNote: "Rollback to v1",
        createdBy: "user-alice",
        createdAt: "2026-12-07T09:10:00.000Z",
      },
    });
    fireEvent.click(rollbackV1);

    await waitFor(() => {
      expect(mocks.rollbackProjectRoleTemplate).toHaveBeenCalledWith(
        "ws-1",
        "proj-1",
        "reviewer",
        {
          revisionId: "rev-proj-rev-1",
          changeNote: "Rollback to v1",
        },
      );
    });
    expect(
      await screen.findByTestId("role-template-status-message"),
    ).toHaveTextContent(/Rolled back to v1 \(saved as v5\)/i);
  });

  it("renders WorkspaceRoleTemplatesPage in read-only mode for regular members and allows editing for workspace admins", async () => {
    mocks.aiWorkspaceIsAdmin = false;

    const { unmount } = renderWithQuery(<WorkspaceRoleTemplatesPage />);

    expect(
      await screen.findByText(/Only workspace owners and admins can edit/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByTestId("save-role-override-button"),
    ).toBeDisabled();
    unmount();

    mocks.aiWorkspaceIsAdmin = true;
    mocks.updateWorkspaceRoleTemplate.mockResolvedValueOnce({
      revision: {
        revisionId: "rev-ws-arch-1",
        workspaceId: "ws-1",
        projectId: null,
        scope: "workspace",
        role: "architect",
        version: 1,
        overrideMode: "override",
        isActive: true,
        content: "# Workspace Architect Baseline",
        contentSha256: "ffffffffffffffff1111111111111111",
        changeNote: "Workspace baseline",
        createdBy: "user-alice",
        createdAt: "2026-12-07T09:15:00.000Z",
      },
    });

    renderWithQuery(<WorkspaceRoleTemplatesPage />);
    const saveBtn = await screen.findByTestId("save-role-override-button");
    expect(saveBtn).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Role contract Markdown/i), {
      target: { value: "# Workspace Architect Baseline" },
    });
    fireEvent.change(screen.getByLabelText(/Change note/i), {
      target: { value: "Workspace baseline" },
    });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mocks.updateWorkspaceRoleTemplate).toHaveBeenCalledWith(
        "ws-1",
        "architect",
        {
          overrideMode: "override",
          content: "# Workspace Architect Baseline",
          changeNote: "Workspace baseline",
        },
      );
    });
  });

  it("P0-2: offline-paused role-template and workflow mutations queued on workspace A still target workspace A when resumed after switching to workspace B", async () => {
    mocks.aiWorkspaceId = "ws-a";
    mocks.activeWorkspaceId = "ws-a";
    mocks.getWorkspaceRoleTemplates.mockImplementation((wsId: string) =>
      Promise.resolve(
        makeTemplatesResponse({
          architect: {
            effective: {
              templateSource: "builtin",
              templateVersion: 1,
              templateRevisionId: null,
              content: `# Baseline for ${wsId}`,
              contentSha256:
                "aaaaaaaaaaaaaaaa1111111111111111bbbbbbbbbbbbbbbb2222222222222222",
              constraints: {
                readOnly: false,
                allowTestCommand: true,
                allowDelivery: true,
                allowMerge: false,
              },
            },
          },
        }),
      ),
    );
    mocks.getProjectWorkflow.mockImplementation(
      (wsId: string, projId: string) =>
        Promise.resolve(
          makeWorkflowResponse({
            workflow: {
              ...makeWorkflowResponse().workflow!,
              workspaceId: wsId,
              projectId: projId,
            },
          }),
        ),
    );
    mocks.updateWorkspaceRoleTemplate.mockResolvedValue({
      revision: {
        revisionId: "rev-ws-a-1",
        workspaceId: "ws-a",
        projectId: null,
        scope: "workspace",
        role: "architect",
        version: 1,
        overrideMode: "override",
        isActive: true,
        content: "# Saved for WS-A only",
        contentSha256: "aaaaaaaaaaaaaaaa1111111111111111",
        changeNote: null,
        createdBy: "user-alice",
        createdAt: "2026-12-07T10:00:00.000Z",
      },
    });
    mocks.updateProjectWorkflow.mockResolvedValue({
      workflow: {
        ...makeWorkflowResponse().workflow!,
        workspaceId: "ws-a",
        projectId: "proj-a",
        templateKey: "fast",
        version: 3,
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    // Pre-seed ws-b and ws-b/proj-b cache so switching to ws-b while offline renders ws-b immediately
    queryClient.setQueryData(
      workspaceRoleTemplatesQueryKey("ws-b"),
      makeTemplatesResponse({
        architect: {
          effective: {
            templateSource: "builtin",
            templateVersion: 1,
            templateRevisionId: null,
            content: "# Baseline for ws-b",
            contentSha256:
              "aaaaaaaaaaaaaaaa1111111111111111bbbbbbbbbbbbbbbb2222222222222222",
            constraints: {
              readOnly: false,
              allowTestCommand: true,
              allowDelivery: true,
              allowMerge: false,
            },
          },
        },
      }),
    );
    queryClient.setQueryData(
      projectWorkflowQueryKey("ws-b", "proj-b"),
      makeWorkflowResponse({
        workflow: {
          ...makeWorkflowResponse().workflow!,
          workspaceId: "ws-b",
          projectId: "proj-b",
        },
      }),
    );

    // 1. Mount WorkspaceRoleTemplatesPage on ws-a and pause offline
    const wsView = render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRoleTemplatesPage />
      </QueryClientProvider>,
    );
    const editor = await screen.findByLabelText(/Role contract Markdown/i);
    expect(editor).toHaveValue("# Baseline for ws-a");

    fireEvent.change(editor, { target: { value: "# Saved for WS-A only" } });

    onlineManager.setOnline(false);
    fireEvent.click(screen.getByTestId("save-role-override-button"));

    // While offline, PUT has not fired yet
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.updateWorkspaceRoleTemplate).not.toHaveBeenCalled();

    // Switch to ws-b while mutation is paused -> keyed remount must clear ws-a draft
    mocks.aiWorkspaceId = "ws-b";
    wsView.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRoleTemplatesPage />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByDisplayValue("# Baseline for ws-b"),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue("# Saved for WS-A only")).toBeNull();

    // Resume network -> paused mutation MUST still fire against ws-a, NEVER ws-b!
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(mocks.updateWorkspaceRoleTemplate).toHaveBeenCalledTimes(1);
    });
    expect(mocks.updateWorkspaceRoleTemplate).toHaveBeenCalledWith(
      "ws-a",
      "architect",
      {
        overrideMode: "override",
        content: "# Saved for WS-A only",
      },
    );
    wsView.unmount();

    // 2. Also verify project workflow mutation queued offline on ws-a/proj-a -> switch to ws-b/proj-b -> resume
    const projView = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-a" />
      </QueryClientProvider>,
    );
    await screen.findByTestId("save-workflow-button");
    fireEvent.click(screen.getByTestId("preset-option-fast"));

    onlineManager.setOnline(false);
    fireEvent.click(screen.getByTestId("save-workflow-button"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.updateProjectWorkflow).not.toHaveBeenCalled();

    mocks.activeWorkspaceId = "ws-b";
    projView.rerender(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-b" />
      </QueryClientProvider>,
    );
    await screen.findByTestId("save-workflow-button");

    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(mocks.updateProjectWorkflow).toHaveBeenCalledTimes(1);
    });
    expect(mocks.updateProjectWorkflow).toHaveBeenCalledWith("ws-a", "proj-a", {
      templateKey: "fast",
      expectedVersion: 2,
    });
  });

  it("P1-1: invalidated workflow and role-template queries refetch fresh data on remount despite global refetchOnMount: false", async () => {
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

    // 1. Project workflow
    const wfFirst = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-1" initialTab="workflow" />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByTestId("workflow-current-version"),
    ).toHaveTextContent("v2");
    expect(mocks.getProjectWorkflow).toHaveBeenCalledTimes(1);
    wfFirst.unmount();

    mocks.getProjectWorkflow.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflow: {
          ...makeWorkflowResponse().workflow!,
          version: 7,
          updatedAt: "2026-12-07T11:00:00.000Z",
        },
      }),
    );
    await queryClient.invalidateQueries({
      queryKey: projectWorkflowQueryKey("ws-1", "proj-1"),
    });

    const wfSecond = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-1" initialTab="workflow" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(mocks.getProjectWorkflow).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByTestId("workflow-current-version"),
    ).toHaveTextContent("v7");
    wfSecond.unmount();

    // 2. Project role templates
    const ptFirst = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-1" initialTab="templates" />
      </QueryClientProvider>,
    );
    await screen.findByTestId("role-template-manager");
    expect(mocks.getProjectRoleTemplates).toHaveBeenCalledTimes(1);
    ptFirst.unmount();

    await queryClient.invalidateQueries({
      queryKey: projectRoleTemplatesQueryKey("ws-1", "proj-1"),
    });
    const ptSecond = render(
      <QueryClientProvider client={queryClient}>
        <EnoiaWorkflowSettingsPage projectId="proj-1" initialTab="templates" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(mocks.getProjectRoleTemplates).toHaveBeenCalledTimes(2);
    });
    ptSecond.unmount();

    // 3. Workspace role templates
    const wtFirst = render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRoleTemplatesPage />
      </QueryClientProvider>,
    );
    await screen.findByTestId("role-template-manager");
    expect(mocks.getWorkspaceRoleTemplates).toHaveBeenCalledTimes(1);
    wtFirst.unmount();

    await queryClient.invalidateQueries({
      queryKey: workspaceRoleTemplatesQueryKey("ws-1"),
    });
    const wtSecond = render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRoleTemplatesPage />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(mocks.getWorkspaceRoleTemplates).toHaveBeenCalledTimes(2);
    });
    wtSecond.unmount();
  });

  it("P1-2: enforces maximum of 100 explicit approverUserIds per gate matching backend", async () => {
    const manyMembers = Array.from({ length: 101 }, (_, idx) => ({
      userId: `user-${idx + 1}`,
      role: "member",
      user: {
        id: `user-${idx + 1}`,
        name: `Member ${idx + 1}`,
        email: `member${idx + 1}@enoia.dev`,
      },
    }));
    mocks.members = manyMembers;

    const hundredIds = manyMembers.slice(0, 100).map((m) => m.userId);
    mocks.getProjectWorkflow.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflow: {
          ...makeWorkflowResponse().workflow!,
          templateKey: "custom",
          config: {
            ...getPresetWorkflowConfig("standard"),
            approvalGates: [
              {
                transition: "backlog_to_ready",
                approverRoles: ["owner"],
                approverUserIds: hundredIds,
              },
            ],
          },
        },
      }),
    );

    const { unmount } = renderWithQuery(
      <EnoiaWorkflowSettingsPage projectId="proj-1" />,
    );

    expect(
      await screen.findByTestId("gate-approvers-limit-backlog_to_ready"),
    ).toHaveTextContent(/at most 100 explicit approver members/i);

    // The 101st member checkbox MUST be disabled so user cannot exceed 100
    const member101Checkbox = screen.getByTestId(
      "gate-backlog_to_ready-user-user-101",
    );
    expect(member101Checkbox).toHaveAttribute("aria-disabled", "true");
    // Existing selected member remains enabled so user can remove approvers
    const member1Checkbox = screen.getByTestId(
      "gate-backlog_to_ready-user-user-1",
    );
    expect(member1Checkbox).not.toHaveAttribute("aria-disabled", "true");
    unmount();

    // Also verify submit validation blocks >100 approvers if hydrated with >100
    const hundredAndOneIds = manyMembers.map((m) => m.userId);
    mocks.getProjectWorkflow.mockResolvedValueOnce(
      makeWorkflowResponse({
        workflow: {
          ...makeWorkflowResponse().workflow!,
          templateKey: "custom",
          config: {
            ...getPresetWorkflowConfig("standard"),
            approvalGates: [
              {
                transition: "backlog_to_ready",
                approverRoles: ["owner"],
                approverUserIds: hundredAndOneIds,
              },
            ],
          },
        },
      }),
    );

    renderWithQuery(<EnoiaWorkflowSettingsPage projectId="proj-1" />);
    await screen.findByTestId("save-workflow-button");
    fireEvent.click(screen.getByTestId("save-workflow-button"));

    expect(
      await screen.findByTestId("gate-error-backlog_to_ready"),
    ).toHaveTextContent(/at most 100 explicit approver members/i);
    expect(mocks.updateProjectWorkflow).not.toHaveBeenCalled();
  });
});
