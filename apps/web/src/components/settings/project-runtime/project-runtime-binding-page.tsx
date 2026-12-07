import { Link, useParams } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  KeyRoundIcon,
  LockIcon,
  PlugZapIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import PageTitle from "@/components/page-title";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsNote } from "@/components/settings/settings-note";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsRowsSkeleton } from "@/components/settings/settings-rows-skeleton";
import { SettingsSection } from "@/components/settings/settings-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { normalizeGitHubRepoUrlForComparison } from "@/fetchers/runtime/runtime-http";
import {
  extractRuntimeErrorInfo,
  resolveProjectBindingErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import { useTestProjectBindingGit } from "@/hooks/mutations/runtime/use-test-project-binding-git";
import { useUpdateProjectBinding } from "@/hooks/mutations/runtime/use-update-project-binding";
import { useGetColumns } from "@/hooks/queries/column/use-get-columns";
import useGetProject from "@/hooks/queries/project/use-get-project";
import { useGetProjectBinding } from "@/hooks/queries/runtime/use-get-project-binding";
import useActiveWorkspace from "@/hooks/queries/workspace/use-active-workspace";
import { isWorkspaceManagerRole } from "@/hooks/queries/chat/use-ai-models-workspace";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type { GitAuthMode, ProjectOrbytBinding } from "@/types/runtime";

type ColumnStageKey =
  | "backlogColumnId"
  | "readyColumnId"
  | "inProgressColumnId"
  | "inReviewColumnId"
  | "humanAcceptanceColumnId"
  | "doneColumnId"
  | "blockedColumnId";

type AuthModeSelection = "none" | GitAuthMode;

const UNMAPPED_COLUMN_VALUE = "__orbyt_unmapped__";

const COLUMN_STAGES: readonly {
  key: ColumnStageKey;
  required: boolean;
  labelKey: string;
  defaultLabel: string;
  hintKey: string;
  defaultHint: string;
  slugHints: readonly string[];
}[] = [
  {
    key: "backlogColumnId",
    required: false,
    labelKey: "settings:projectRuntime.columns.backlog",
    defaultLabel: "Backlog",
    hintKey: "settings:projectRuntime.columns.backlogHint",
    defaultHint:
      "Optional triage column before Ready. Enables Backlog → Ready approval gate tracking.",
    slugHints: ["backlog", "planned", "triage"],
  },
  {
    key: "readyColumnId",
    required: true,
    labelKey: "settings:projectRuntime.columns.ready",
    defaultLabel: "Ready",
    hintKey: "settings:projectRuntime.columns.readyHint",
    defaultHint: "Tasks in this column can be dispatched to Runtime.",
    slugHints: ["ready", "to-do", "todo"],
  },
  {
    key: "inProgressColumnId",
    required: true,
    labelKey: "settings:projectRuntime.columns.inProgress",
    defaultLabel: "In Progress",
    hintKey: "settings:projectRuntime.columns.inProgressHint",
    defaultHint: "Tasks move here while an agent run is executing.",
    slugHints: ["in-progress", "progress", "doing", "active"],
  },
  {
    key: "inReviewColumnId",
    required: true,
    labelKey: "settings:projectRuntime.columns.inReview",
    defaultLabel: "In Review",
    hintKey: "settings:projectRuntime.columns.inReviewHint",
    defaultHint: "Tasks move here after PR creation or completed review.",
    slugHints: ["in-review", "review", "pr"],
  },
  {
    key: "humanAcceptanceColumnId",
    required: false,
    labelKey: "settings:projectRuntime.columns.humanAcceptance",
    defaultLabel: "Human Acceptance",
    hintKey: "settings:projectRuntime.columns.humanAcceptanceHint",
    defaultHint:
      "Optional sign-off column before Done. Even when unmapped, the Done approval gate stays fail-closed.",
    slugHints: ["human-acceptance", "acceptance", "uat", "sign-off"],
  },
  {
    key: "doneColumnId",
    required: true,
    labelKey: "settings:projectRuntime.columns.done",
    defaultLabel: "Done",
    hintKey: "settings:projectRuntime.columns.doneHint",
    defaultHint: "Terminal completion column (tasks here are not dispatched).",
    slugHints: ["done", "completed", "closed"],
  },
  {
    key: "blockedColumnId",
    required: true,
    labelKey: "settings:projectRuntime.columns.blocked",
    defaultLabel: "Blocked",
    hintKey: "settings:projectRuntime.columns.blockedHint",
    defaultHint: "Tasks move here if execution or GitHub delivery fails.",
    slugHints: ["blocked", "failed", "on-hold"],
  },
];

const PRINTABLE_ASCII_NO_SPACE = /^[\x21-\x7e]{1,4096}$/;
const NO_COLUMNS: Array<{
  id: string;
  name: string;
  slug: string;
  isFinal?: boolean;
}> = [];

function isLikelyHostAbsolutePath(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    /^file:\/\//i.test(trimmed)
  );
}

function findDuplicateColumnStages(
  mapping: Record<ColumnStageKey, string>,
): Set<ColumnStageKey> {
  const seen = new Map<string, ColumnStageKey[]>();
  for (const stage of COLUMN_STAGES) {
    const colId = mapping[stage.key];
    if (!colId) continue;
    const list = seen.get(colId) ?? [];
    list.push(stage.key);
    seen.set(colId, list);
  }
  const duplicates = new Set<ColumnStageKey>();
  for (const stages of seen.values()) {
    if (stages.length > 1) {
      for (const stage of stages) {
        duplicates.add(stage);
      }
    }
  }
  return duplicates;
}

type TestGitState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "success"; repoUrl: string; baseBranch: string }
  | { status: "error"; code?: string; message: string };

export function ProjectRuntimeBindingPage({
  projectId: explicitProjectId,
}: {
  projectId?: string;
} = {}) {
  const { projectId: routeProjectId } = useParams({ strict: false });
  const projectId = explicitProjectId ?? routeProjectId ?? "";

  const { data: workspace, isLoading: isWorkspaceLoading } =
    useActiveWorkspace();
  const workspaceId = workspace?.id ?? "";

  return (
    <ProjectRuntimeBindingPageInner
      key={`${workspaceId}:${projectId}`}
      workspaceId={workspaceId}
      projectId={projectId}
      isWorkspaceLoading={isWorkspaceLoading}
    />
  );
}

function ProjectRuntimeBindingPageInner({
  workspaceId,
  projectId,
  isWorkspaceLoading,
}: {
  workspaceId: string;
  projectId: string;
  isWorkspaceLoading: boolean;
}) {
  const { t } = useTranslation();

  const { data: project } = useGetProject({ id: projectId, workspaceId });
  const columnsQuery = useGetColumns(projectId);
  const columns = columnsQuery.data ?? NO_COLUMNS;
  const isColumnsLoading = columnsQuery.isLoading;
  const bindingQuery = useGetProjectBinding(workspaceId, projectId);
  const updateBinding = useUpdateProjectBinding(workspaceId, projectId);
  const testGit = useTestProjectBindingGit(workspaceId, projectId);

  const { canUpdateProjects, role } = useWorkspacePermission();
  const canEdit = canUpdateProjects() || isWorkspaceManagerRole(role);

  const existingBinding: ProjectOrbytBinding | null =
    bindingQuery.data?.binding ?? null;

  const [repoId, setRepoId] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [columnMap, setColumnMap] = useState<Record<ColumnStageKey, string>>({
    backlogColumnId: "",
    readyColumnId: "",
    inProgressColumnId: "",
    inReviewColumnId: "",
    humanAcceptanceColumnId: "",
    doneColumnId: "",
    blockedColumnId: "",
  });
  const [authMode, setAuthMode] = useState<AuthModeSelection>("none");
  const [clearGitCredential, setClearGitCredential] = useState(false);
  const [gitPrDraft, setGitPrDraft] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    repoId?: string;
    repoUrl?: string;
    baseBranch?: string;
    columns?: string;
    gitAuthToken?: string;
  }>({});
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [testState, setTestState] = useState<TestGitState>({ status: "idle" });
  const [hydratedKey, setHydratedKey] = useState<string>("");

  // Uncontrolled native password input refs: plaintext GitHub PAT NEVER enters
  // React state, DOM attributes, QueryCache, MutationCache, URL, or localStorage.
  // Tracking the last mounted real DOM node via a callback ref guarantees that
  // even after a cold-load skeleton -> mount -> unmount lifecycle, the detached
  // `<input>` element's `.value` is synchronously wiped to `""` on detachment.
  const patInputRef = useRef<HTMLInputElement | null>(null);
  const lastMountedPatInputRef = useRef<HTMLInputElement | null>(null);
  const testGenRef = useRef(0);

  const repoIdInputId = useId();
  const repoUrlInputId = useId();
  const baseBranchInputId = useId();
  const authModeLegendId = useId();
  const authModePatId = useId();
  const authModeNoneId = useId();
  const patInputId = useId();
  const clearCredId = useId();
  const draftPrId = useId();

  const clearPatInput = useCallback(() => {
    if (patInputRef.current) {
      patInputRef.current.value = "";
    }
    if (lastMountedPatInputRef.current) {
      lastMountedPatInputRef.current.value = "";
    }
  }, []);

  const setPatInputRef = useCallback((el: HTMLInputElement | null) => {
    if (el) {
      lastMountedPatInputRef.current = el;
      patInputRef.current = el;
    } else {
      if (lastMountedPatInputRef.current) {
        lastMountedPatInputRef.current.value = "";
        lastMountedPatInputRef.current = null;
      }
      patInputRef.current = null;
    }
  }, []);

  const invalidateTest = useCallback(() => {
    testGenRef.current += 1;
    testGit.invalidatePending();
    setTestState({ status: "idle" });
  }, [testGit]);

  // Always wipe password input & invalidate in-flight tests when switching projects/workspaces or unmounting
  useEffect(() => {
    clearPatInput();
    testGenRef.current += 1;
    setHydratedKey("");
    setFieldErrors({});
    setSubmitError(null);
    setTestState({ status: "idle" });
    setClearGitCredential(false);

    return () => {
      testGenRef.current += 1;
      clearPatInput();
    };
  }, [projectId, workspaceId, clearPatInput]);

  // Hydrate form from fetched binding or initial project columns
  useEffect(() => {
    if (
      !projectId ||
      !workspaceId ||
      bindingQuery.isLoading ||
      bindingQuery.isError ||
      columnsQuery.isError
    ) {
      return;
    }
    const nextKey = `${workspaceId}:${projectId}:${existingBinding?.updatedAt ?? "unbound"}:${columns.length}`;
    if (hydratedKey === nextKey) return;

    if (existingBinding) {
      setRepoId(existingBinding.repoId);
      setRepoUrl(existingBinding.repoUrl ?? "");
      setBaseBranch(existingBinding.baseBranch || "main");
      setColumnMap({
        backlogColumnId: existingBinding.backlogColumnId ?? "",
        readyColumnId: existingBinding.readyColumnId,
        inProgressColumnId: existingBinding.inProgressColumnId,
        inReviewColumnId: existingBinding.inReviewColumnId,
        humanAcceptanceColumnId: existingBinding.humanAcceptanceColumnId ?? "",
        doneColumnId: existingBinding.doneColumnId,
        blockedColumnId: existingBinding.blockedColumnId,
      });
      setAuthMode(existingBinding.gitAuthMode ?? "none");
      setGitPrDraft(existingBinding.gitPrDraft);
      setClearGitCredential(false);
      clearPatInput();
      setHydratedKey(nextKey);
      return;
    }

    if (!isColumnsLoading) {
      const used = new Set<string>();
      const pickColumn = (
        slugHints: readonly string[],
        allowFallback: boolean,
      ) => {
        const matched = columns.find(
          (col) =>
            !used.has(col.id) &&
            slugHints.some((hint) =>
              `${col.slug} ${col.name}`.toLowerCase().includes(hint),
            ),
        );
        if (matched) {
          used.add(matched.id);
          return matched.id;
        }
        if (!allowFallback) {
          return "";
        }
        const fallback = columns.find((col) => !used.has(col.id));
        if (fallback) {
          used.add(fallback.id);
          return fallback.id;
        }
        return "";
      };

      const stageByKey = new Map(
        COLUMN_STAGES.map((stage) => [stage.key, stage]),
      );
      // Assign required stages first so 5-column boards never lose a required slot to an optional stage
      const readyColumnId = pickColumn(
        stageByKey.get("readyColumnId")!.slugHints,
        true,
      );
      const inProgressColumnId = pickColumn(
        stageByKey.get("inProgressColumnId")!.slugHints,
        true,
      );
      const inReviewColumnId = pickColumn(
        stageByKey.get("inReviewColumnId")!.slugHints,
        true,
      );
      const doneColumnId = pickColumn(
        stageByKey.get("doneColumnId")!.slugHints,
        true,
      );
      const blockedColumnId = pickColumn(
        stageByKey.get("blockedColumnId")!.slugHints,
        true,
      );
      const backlogColumnId = pickColumn(
        stageByKey.get("backlogColumnId")!.slugHints,
        false,
      );
      const humanAcceptanceColumnId = pickColumn(
        stageByKey.get("humanAcceptanceColumnId")!.slugHints,
        false,
      );

      setRepoId("");
      setRepoUrl("");
      setBaseBranch("main");
      setColumnMap({
        backlogColumnId,
        readyColumnId,
        inProgressColumnId,
        inReviewColumnId,
        humanAcceptanceColumnId,
        doneColumnId,
        blockedColumnId,
      });
      setAuthMode("none");
      setGitPrDraft(false);
      setClearGitCredential(false);
      clearPatInput();
      setHydratedKey(nextKey);
    }
  }, [
    bindingQuery.isError,
    bindingQuery.isLoading,
    clearPatInput,
    columns,
    columnsQuery.isError,
    existingBinding,
    hydratedKey,
    isColumnsLoading,
    projectId,
    workspaceId,
  ]);

  const duplicateStages = useMemo(
    () => findDuplicateColumnStages(columnMap),
    [columnMap],
  );
  const hasDuplicateColumns = duplicateStages.size > 0;

  const existingNormalizedRepoUrl = useMemo(
    () => normalizeGitHubRepoUrlForComparison(existingBinding?.repoUrl),
    [existingBinding?.repoUrl],
  );
  const currentNormalizedRepoUrl = useMemo(
    () => normalizeGitHubRepoUrlForComparison(repoUrl),
    [repoUrl],
  );

  const hasSavedCredential = Boolean(existingBinding?.hasGitCredential);
  const repoUrlChangedWithSavedCredential = Boolean(
    hasSavedCredential &&
    existingNormalizedRepoUrl !== currentNormalizedRepoUrl,
  );
  const authModeChangedWithSavedCredential = Boolean(
    hasSavedCredential && (existingBinding?.gitAuthMode ?? "none") !== authMode,
  );
  const credentialActionRequiredOnChange =
    repoUrlChangedWithSavedCredential || authModeChangedWithSavedCredential;

  const columnById = useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns],
  );

  const handleColumnChange = (stage: ColumnStageKey, value: string | null) => {
    if (value === null) return;
    const normalized = value === UNMAPPED_COLUMN_VALUE ? "" : value;
    setColumnMap((prev) => ({ ...prev, [stage]: normalized }));
    setFieldErrors((prev) => ({ ...prev, columns: undefined }));
    setSubmitError(null);
  };

  const handleAuthModeChange = (nextMode: AuthModeSelection) => {
    setAuthMode(nextMode);
    if (nextMode === "none") {
      clearPatInput();
      setFieldErrors((prev) => ({ ...prev, gitAuthToken: undefined }));
    }
    invalidateTest();
    setSubmitError(null);
  };

  const handleClearCredentialToggle = (checked: boolean) => {
    setClearGitCredential(checked);
    if (checked) {
      clearPatInput();
      setFieldErrors((prev) => ({ ...prev, gitAuthToken: undefined }));
    }
    invalidateTest();
    setSubmitError(null);
  };

  const handleTestGit = async () => {
    if (
      testGit.isPending ||
      !canEdit ||
      authMode !== "pat" ||
      clearGitCredential
    ) {
      return;
    }

    const trimmedRepoUrl = repoUrl.trim();
    const trimmedBranch = baseBranch.trim() || "main";
    const rawToken = (patInputRef.current?.value ?? "").trim();

    if (rawToken && !PRINTABLE_ASCII_NO_SPACE.test(rawToken)) {
      setFieldErrors((prev) => ({
        ...prev,
        gitAuthToken: t("settings:projectRuntime.validation.tokenInvalid", {
          defaultValue:
            "GitHub PAT must contain printable ASCII characters without spaces.",
        }),
      }));
      return;
    }

    if (repoUrlChangedWithSavedCredential && !rawToken) {
      setTestState({
        status: "error",
        code: "GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE",
        message: t(
          "settings:projectRuntime.errors.credentialRequiredOnRepoChange",
          {
            defaultValue:
              "Changing the GitHub repository URL requires entering a new PAT or clearing the saved credential.",
          },
        ),
      });
      return;
    }

    const requestGen = testGenRef.current + 1;
    testGenRef.current = requestGen;
    setTestState({ status: "testing" });

    const payload: {
      repoUrl?: string;
      baseBranch?: string;
      gitAuthMode?: GitAuthMode;
      gitAuthToken?: string;
    } = {};

    if (trimmedRepoUrl) {
      payload.repoUrl = trimmedRepoUrl;
    }
    if (trimmedBranch) {
      payload.baseBranch = trimmedBranch;
    }
    if (authMode === "pat") {
      payload.gitAuthMode = "pat";
    }
    if (rawToken) {
      payload.gitAuthToken = rawToken;
    }

    // Clear the uncontrolled DOM password field synchronously before network I/O
    // so plaintext PAT never lingers in live DOM `.value` on success or error paths.
    clearPatInput();

    try {
      const outcome = await testGit.submitTest(payload);
      if (
        outcome.stale ||
        testGenRef.current !== requestGen ||
        !outcome.response
      ) {
        return;
      }
      setTestState({
        status: "success",
        repoUrl: outcome.response.repoUrl,
        baseBranch: outcome.response.baseBranch,
      });
    } catch (error) {
      if (testGenRef.current !== requestGen) return;
      const info = extractRuntimeErrorInfo(error);
      setTestState({
        status: "error",
        code: info.code,
        message: resolveProjectBindingErrorMessage(
          error,
          "settings:projectRuntime.toasts.testFailed",
          "GitHub connectivity test failed.",
          t,
        ),
      });
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || updateBinding.isPending) return;

    const trimmedRepoId = repoId.trim();
    const trimmedRepoUrl = repoUrl.trim();
    const trimmedBranch = baseBranch.trim() || "main";
    const rawToken =
      authMode === "none" ? "" : (patInputRef.current?.value ?? "").trim();

    const nextErrors: typeof fieldErrors = {};

    if (!trimmedRepoId) {
      nextErrors.repoId = t(
        "settings:projectRuntime.validation.repoIdRequired",
        {
          defaultValue: "Enter a logical repository ID.",
        },
      );
    } else if (isLikelyHostAbsolutePath(trimmedRepoId)) {
      nextErrors.repoId = t(
        "settings:projectRuntime.validation.repoIdNoAbsolutePath",
        {
          defaultValue:
            "Use a logical allowlist identifier (e.g. orbyt-web), never a host absolute path.",
        },
      );
    }

    if (trimmedRepoUrl) {
      try {
        const parsed = new URL(trimmedRepoUrl);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          nextErrors.repoUrl = t(
            "settings:projectRuntime.validation.repoUrlInvalid",
            {
              defaultValue: "Enter a valid GitHub repository URL.",
            },
          );
        }
      } catch {
        nextErrors.repoUrl = t(
          "settings:projectRuntime.validation.repoUrlInvalid",
          {
            defaultValue: "Enter a valid GitHub repository URL.",
          },
        );
      }
    }

    if (!trimmedBranch) {
      nextErrors.baseBranch = t(
        "settings:projectRuntime.validation.baseBranchRequired",
        {
          defaultValue: "Enter a base branch name (e.g. main).",
        },
      );
    }

    const missingColumn = COLUMN_STAGES.some(
      (stage) => stage.required && !columnMap[stage.key],
    );
    if (missingColumn) {
      nextErrors.columns = t(
        "settings:projectRuntime.validation.columnsRequired",
        {
          defaultValue:
            "Select a column for all five required workflow stages.",
        },
      );
    } else if (hasDuplicateColumns) {
      nextErrors.columns = t(
        "settings:projectRuntime.errors.columnsDuplicate",
        {
          defaultValue: "All mapped workflow stages must use distinct columns.",
        },
      );
    }

    if (rawToken && !PRINTABLE_ASCII_NO_SPACE.test(rawToken)) {
      nextErrors.gitAuthToken = t(
        "settings:projectRuntime.validation.tokenInvalid",
        {
          defaultValue:
            "GitHub PAT must contain printable ASCII characters without spaces.",
        },
      );
    } else if (rawToken && !trimmedRepoUrl) {
      nextErrors.repoUrl = t(
        "settings:projectRuntime.errors.repositoryRequired",
        {
          defaultValue:
            "Enter a GitHub repository URL before saving GitHub credentials.",
        },
      );
    } else if (
      credentialActionRequiredOnChange &&
      !rawToken &&
      !clearGitCredential
    ) {
      nextErrors.gitAuthToken = repoUrlChangedWithSavedCredential
        ? t("settings:projectRuntime.errors.credentialRequiredOnRepoChange", {
            defaultValue:
              "Changing the GitHub repository URL requires entering a new PAT or clearing the saved credential.",
          })
        : t(
            "settings:projectRuntime.errors.credentialRequiredOnAuthModeChange",
            {
              defaultValue:
                "Changing the authentication mode requires entering a new credential or clearing the saved credential.",
            },
          );
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitError(null);

    // Clear the uncontrolled DOM password field synchronously before network I/O
    const ephemeralToken =
      clearGitCredential || authMode === "none" ? "" : rawToken;
    clearPatInput();
    invalidateTest();

    const effectiveAuthMode: GitAuthMode | null =
      !trimmedRepoUrl || clearGitCredential || authMode === "none"
        ? null
        : authMode;

    try {
      const outcome = await updateBinding.submitUpdate({
        workspaceId,
        projectId,
        body: {
          repoId: trimmedRepoId,
          repoUrl: trimmedRepoUrl ? trimmedRepoUrl : null,
          baseBranch: trimmedBranch,
          backlogColumnId: columnMap.backlogColumnId || null,
          readyColumnId: columnMap.readyColumnId,
          inProgressColumnId: columnMap.inProgressColumnId,
          inReviewColumnId: columnMap.inReviewColumnId,
          humanAcceptanceColumnId: columnMap.humanAcceptanceColumnId || null,
          doneColumnId: columnMap.doneColumnId,
          blockedColumnId: columnMap.blockedColumnId,
          gitAuthMode: effectiveAuthMode,
          ...(ephemeralToken ? { gitAuthToken: ephemeralToken } : {}),
          ...(clearGitCredential ? { clearGitCredential: true } : {}),
          gitPrDraft,
        },
      });

      if (outcome.stale) return;

      setClearGitCredential(false);
      toast.success(
        t("settings:projectRuntime.toasts.saved", {
          defaultValue: "Project Runtime binding saved.",
        }),
      );
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setSubmitError({
        code: info.code,
        message: resolveProjectBindingErrorMessage(
          error,
          "settings:projectRuntime.toasts.saveFailed",
          "Could not save project Runtime binding.",
          t,
        ),
      });
    }
  };

  const isLoading =
    isWorkspaceLoading || bindingQuery.isLoading || isColumnsLoading;
  const hasLoadError = bindingQuery.isError || columnsQuery.isError;
  const loadErrorObj = bindingQuery.error ?? columnsQuery.error;
  const isRetryingLoad = bindingQuery.isFetching || columnsQuery.isFetching;
  const isTestDisabled =
    !canEdit ||
    authMode !== "pat" ||
    clearGitCredential ||
    testState.status === "testing" ||
    updateBinding.isPending;

  return (
    <>
      <PageTitle
        title={t("settings:projectRuntime.pageTitle", {
          defaultValue: "Runtime Execution",
        })}
      />
      <SettingsPage
        title={t("settings:projectRuntime.title", {
          defaultValue: "Runtime Execution",
        })}
        description={
          project?.name
            ? t("settings:projectRuntime.subtitleWithProject", {
                name: project.name,
                defaultValue: `Bind ${project.name} to a Runtime repository allowlist, workflow columns, and controlled GitHub PR delivery.`,
              })
            : t("settings:projectRuntime.subtitle", {
                defaultValue:
                  "Bind this project to a Runtime repository allowlist, workflow columns, and controlled GitHub PR delivery.",
              })
        }
      >
        {!canEdit ? (
          <SettingsNote icon={LockIcon}>
            {t("settings:projectRuntime.readOnlyNote", {
              defaultValue:
                "You have read-only access to this project's Runtime binding. Ask a workspace manager or project admin to update it.",
            })}
          </SettingsNote>
        ) : null}

        {isLoading ? (
          <SettingsRowsSkeleton rows={5} />
        ) : hasLoadError ? (
          <Alert variant="error" data-testid="project-binding-load-error">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>
              {t("settings:projectRuntime.errors.loadTitle", {
                defaultValue: "Could not load Runtime binding settings",
              })}
            </AlertTitle>
            <AlertDescription className="text-xs">
              <span className="text-destructive-foreground">
                {resolveProjectBindingErrorMessage(
                  loadErrorObj,
                  "settings:projectRuntime.errors.loadFailed",
                  "Failed to load this project's Runtime binding or workflow columns.",
                  t,
                )}
              </span>
              <div className="pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isRetryingLoad}
                  onClick={() => {
                    if (bindingQuery.isError) void bindingQuery.refetch();
                    if (columnsQuery.isError) void columnsQuery.refetch();
                  }}
                >
                  <RefreshCwIcon
                    aria-hidden="true"
                    className={cn("size-3.5", isRetryingLoad && "animate-spin")}
                  />
                  {t("settings:projectRuntime.actions.retryLoad", {
                    defaultValue: "Retry",
                  })}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-8">
            {submitError ? (
              <Alert
                variant="error"
                data-testid="project-binding-submit-error"
                data-error-code={submitError.code}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-destructive-foreground">
                  {submitError.message}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* 1. Repository & Branch Binding */}
            <SettingsSection
              title={t("settings:projectRuntime.repositorySection.title", {
                defaultValue: "Repository & branch binding",
              })}
              description={t(
                "settings:projectRuntime.repositorySection.description",
                {
                  defaultValue:
                    "Identify which allowlisted repository Runtime nodes should mount and which base branch to target.",
                },
              )}
            >
              <SettingsCard className="divide-y-0 space-y-4 p-4">
                <div className="space-y-1.5">
                  <Label htmlFor={repoIdInputId}>
                    {t("settings:projectRuntime.fields.repoIdLabel", {
                      defaultValue: "Logical Repository ID (repoId)",
                    })}
                  </Label>
                  <Input
                    id={repoIdInputId}
                    name="repoId"
                    required
                    value={repoId}
                    disabled={!canEdit || updateBinding.isPending}
                    aria-invalid={Boolean(fieldErrors.repoId)}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="font-mono text-xs"
                    placeholder={t(
                      "settings:projectRuntime.fields.repoIdPlaceholder",
                      { defaultValue: "e.g. orbyt-core" },
                    )}
                    onChange={(event) => {
                      setRepoId(event.target.value);
                      if (fieldErrors.repoId) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          repoId: undefined,
                        }));
                      }
                      setSubmitError(null);
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("settings:projectRuntime.fields.repoIdHint", {
                      defaultValue:
                        "Must match the logical repoId mapped in the Runtime node's local allowlist. Do not enter a host filesystem absolute path.",
                    })}
                  </p>
                  {fieldErrors.repoId ? (
                    <p
                      role="alert"
                      className="text-xs text-destructive-foreground"
                    >
                      {fieldErrors.repoId}
                    </p>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor={repoUrlInputId}>
                      {t("settings:projectRuntime.fields.repoUrlLabel", {
                        defaultValue: "GitHub Repository URL",
                      })}
                    </Label>
                    <Input
                      id={repoUrlInputId}
                      name="repoUrl"
                      type="url"
                      value={repoUrl}
                      disabled={!canEdit || updateBinding.isPending}
                      aria-invalid={Boolean(fieldErrors.repoUrl)}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="font-mono text-xs"
                      placeholder="https://github.com/org/repository"
                      onChange={(event) => {
                        setRepoUrl(event.target.value);
                        if (fieldErrors.repoUrl) {
                          setFieldErrors((prev) => ({
                            ...prev,
                            repoUrl: undefined,
                          }));
                        }
                        setSubmitError(null);
                        invalidateTest();
                      }}
                    />
                    {fieldErrors.repoUrl ? (
                      <p
                        role="alert"
                        className="text-xs text-destructive-foreground"
                      >
                        {fieldErrors.repoUrl}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor={baseBranchInputId}>
                      {t("settings:projectRuntime.fields.baseBranchLabel", {
                        defaultValue: "Base branch",
                      })}
                    </Label>
                    <Input
                      id={baseBranchInputId}
                      name="baseBranch"
                      value={baseBranch}
                      disabled={!canEdit || updateBinding.isPending}
                      aria-invalid={Boolean(fieldErrors.baseBranch)}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="font-mono text-xs"
                      placeholder="main"
                      onChange={(event) => {
                        setBaseBranch(event.target.value);
                        if (fieldErrors.baseBranch) {
                          setFieldErrors((prev) => ({
                            ...prev,
                            baseBranch: undefined,
                          }));
                        }
                        setSubmitError(null);
                        invalidateTest();
                      }}
                    />
                    {fieldErrors.baseBranch ? (
                      <p
                        role="alert"
                        className="text-xs text-destructive-foreground"
                      >
                        {fieldErrors.baseBranch}
                      </p>
                    ) : null}
                  </div>
                </div>
              </SettingsCard>
            </SettingsSection>

            {/* 2. Workflow Stage Column Mapping */}
            <SettingsSection
              title={t("settings:projectRuntime.columnsSection.title", {
                defaultValue: "Workflow column mapping",
              })}
              description={t(
                "settings:projectRuntime.columnsSection.description",
                {
                  defaultValue:
                    "Map the five required execution stages and optional Backlog / Human Acceptance stages to distinct columns in this project.",
                },
              )}
              action={
                projectId ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={
                      <Link
                        to="/dashboard/settings/projects/$projectId/orbyt-workflow"
                        params={{ projectId }}
                      />
                    }
                  >
                    {t("settings:projectRuntime.columnsSection.workflowLink", {
                      defaultValue: "Workflow & Gates",
                    })}
                  </Button>
                ) : null
              }
            >
              <SettingsCard className="divide-y-0 space-y-4 p-4">
                {columns.length < 5 ? (
                  <Alert variant="warning">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs">
                      {t(
                        "settings:projectRuntime.columnsSection.needFiveColumns",
                        {
                          count: columns.length,
                          defaultValue: `This project currently has ${columns.length} column(s). Create at least 5 distinct columns in Project Workflow settings before saving.`,
                        },
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {hasDuplicateColumns ? (
                  <Alert variant="error" data-testid="duplicate-columns-alert">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {t("settings:projectRuntime.errors.columnsDuplicate", {
                        defaultValue:
                          "All mapped workflow stages must use distinct columns.",
                      })}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {fieldErrors.columns && !hasDuplicateColumns ? (
                  <Alert variant="error">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {fieldErrors.columns}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {COLUMN_STAGES.map((stage) => {
                    const value = columnMap[stage.key];
                    const isDuplicate = duplicateStages.has(stage.key);
                    const selectedCol = value
                      ? columnById.get(value)
                      : undefined;
                    const selectId = `binding-col-${stage.key}`;
                    const stageLabel = t(stage.labelKey, {
                      defaultValue: stage.defaultLabel,
                    });
                    const unmappedLabel = t(
                      "settings:projectRuntime.columns.unmappedOption",
                      { defaultValue: "Unmapped / None" },
                    );
                    const selectValue = stage.required
                      ? value
                      : value || UNMAPPED_COLUMN_VALUE;

                    return (
                      <div key={stage.key} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor={selectId}>{stageLabel}</Label>
                          {!stage.required ? (
                            <Badge variant="outline" size="sm">
                              {t(
                                "settings:projectRuntime.columns.optionalTag",
                                {
                                  defaultValue: "Optional",
                                },
                              )}
                            </Badge>
                          ) : null}
                        </div>
                        <Select
                          value={selectValue}
                          onValueChange={(next) =>
                            handleColumnChange(stage.key, next)
                          }
                          disabled={!canEdit || updateBinding.isPending}
                        >
                          <SelectTrigger
                            id={selectId}
                            aria-invalid={isDuplicate}
                            aria-label={stageLabel}
                          >
                            <SelectValue
                              placeholder={
                                stage.required
                                  ? t(
                                      "settings:projectRuntime.columns.selectPlaceholder",
                                      { defaultValue: "Select column" },
                                    )
                                  : unmappedLabel
                              }
                            >
                              {selectedCol?.name ??
                                (!stage.required ? unmappedLabel : undefined)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {!stage.required ? (
                              <SelectItem value={UNMAPPED_COLUMN_VALUE}>
                                {unmappedLabel}
                              </SelectItem>
                            ) : null}
                            {columns.map((column) => (
                              <SelectItem key={column.id} value={column.id}>
                                {column.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[11px] text-muted-foreground">
                          {t(stage.hintKey, {
                            defaultValue: stage.defaultHint,
                          })}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </SettingsCard>
            </SettingsSection>

            {/* 3. Controlled GitHub Delivery Credentials (Security Isolation Zone) */}
            <SettingsSection
              title={t("settings:projectRuntime.gitSection.title", {
                defaultValue: "Controlled GitHub delivery credentials",
              })}
              description={t("settings:projectRuntime.gitSection.description", {
                defaultValue:
                  "Security-isolated credentials owned exclusively by the Orbyt control plane for pushing task branches and opening PRs.",
              })}
            >
              <SettingsCard className="divide-y-0 space-y-4 p-4">
                <div
                  data-testid="git-security-isolation-banner"
                  className="flex items-start gap-2.5 rounded-xl border border-info/25 bg-info/6 px-3.5 py-3 text-xs text-foreground"
                >
                  <ShieldCheckIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-info"
                  />
                  <div className="space-y-1">
                    <p className="font-medium">
                      {t("settings:projectRuntime.gitSection.isolationTitle", {
                        defaultValue:
                          "Control-plane isolated & guardrailed GitHub delivery",
                      })}
                    </p>
                    <p className="leading-relaxed text-muted-foreground">
                      {t("settings:projectRuntime.gitSection.isolationBody", {
                        defaultValue:
                          "Credentials are encrypted at rest on the control plane and never sent to Runtime nodes or coding agents. Orbyt only pushes to isolated orbyt/* branches — force-pushing, pushing to the base branch, and auto-merging PRs are strictly forbidden.",
                      })}
                    </p>
                  </div>
                </div>

                <fieldset className="space-y-2 border-0 p-0">
                  <legend
                    id={authModeLegendId}
                    className="text-sm font-medium text-foreground"
                  >
                    {t("settings:projectRuntime.gitSection.authModeLabel", {
                      defaultValue: "Authentication mode",
                    })}
                  </legend>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label
                      htmlFor={authModePatId}
                      aria-label={t(
                        "settings:projectRuntime.gitSection.modePat",
                        {
                          defaultValue: "GitHub PAT",
                        },
                      )}
                      className={cn(
                        "relative flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                        authMode === "pat"
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-accent/50",
                      )}
                    >
                      <input
                        id={authModePatId}
                        type="radio"
                        name={authModeLegendId}
                        value="pat"
                        checked={authMode === "pat"}
                        disabled={!canEdit || updateBinding.isPending}
                        onChange={() => handleAuthModeChange("pat")}
                        className="sr-only"
                      />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-xs font-semibold text-foreground">
                          {t("settings:projectRuntime.gitSection.modePat", {
                            defaultValue: "GitHub PAT",
                          })}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {t("settings:projectRuntime.gitSection.modePatHint", {
                            defaultValue: "Fine-grained single-repo token",
                          })}
                        </span>
                      </span>
                    </label>

                    <label
                      htmlFor={authModeNoneId}
                      aria-label={t(
                        "settings:projectRuntime.gitSection.modeNone",
                        {
                          defaultValue: "Not configured",
                        },
                      )}
                      className={cn(
                        "relative flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                        authMode === "none"
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-accent/50",
                      )}
                    >
                      <input
                        id={authModeNoneId}
                        type="radio"
                        name={authModeLegendId}
                        value="none"
                        checked={authMode === "none"}
                        disabled={!canEdit || updateBinding.isPending}
                        onChange={() => handleAuthModeChange("none")}
                        className="sr-only"
                      />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-xs font-semibold text-foreground">
                          {t("settings:projectRuntime.gitSection.modeNone", {
                            defaultValue: "Not configured",
                          })}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {t(
                            "settings:projectRuntime.gitSection.modeNoneHint",
                            { defaultValue: "Skip automatic PR delivery" },
                          )}
                        </span>
                      </span>
                    </label>

                    <div
                      aria-disabled="true"
                      className="flex cursor-not-allowed items-start gap-2.5 rounded-lg border border-dashed border-border bg-muted/25 p-3 opacity-70"
                    >
                      <span className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                          <span>
                            {t(
                              "settings:projectRuntime.gitSection.modeGitHubApp",
                              { defaultValue: "GitHub App" },
                            )}
                          </span>
                          <Badge variant="outline" size="sm">
                            {t("settings:projectRuntime.gitSection.reserved", {
                              defaultValue: "Reserved",
                            })}
                          </Badge>
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {t(
                            "settings:projectRuntime.gitSection.modeGitHubAppHint",
                            {
                              defaultValue:
                                "Reserved for a future release; use Fine-grained PAT today.",
                            },
                          )}
                        </span>
                      </span>
                    </div>
                  </div>
                </fieldset>

                {credentialActionRequiredOnChange ? (
                  <Alert
                    variant="warning"
                    data-testid="repo-change-credential-warning"
                  >
                    <ShieldAlertIcon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("settings:projectRuntime.gitSection.repoChangeTitle", {
                        defaultValue:
                          "Credential confirmation required for repository change",
                      })}
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      {t("settings:projectRuntime.gitSection.repoChangeBody", {
                        defaultValue:
                          'You changed the repository URL or auth mode while a credential is saved. Enter a new PAT for the target repository or check "Clear saved credential" before saving.',
                      })}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={patInputId}>
                      {t("settings:projectRuntime.gitSection.patLabel", {
                        defaultValue: "Fine-grained GitHub PAT",
                      })}
                    </Label>
                    {hasSavedCredential &&
                    existingBinding?.gitCredentialMask ? (
                      <Badge
                        variant="outline"
                        size="sm"
                        data-testid="saved-credential-mask-badge"
                        className="font-mono"
                      >
                        <KeyRoundIcon aria-hidden="true" className="size-3" />
                        {existingBinding.gitCredentialMask}
                      </Badge>
                    ) : null}
                  </div>

                  <Input
                    key={`${workspaceId}:${projectId}`}
                    nativeInput
                    ref={setPatInputRef}
                    id={patInputId}
                    name="gitAuthToken"
                    type="password"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={
                      !canEdit ||
                      updateBinding.isPending ||
                      clearGitCredential ||
                      authMode === "none"
                    }
                    aria-invalid={Boolean(fieldErrors.gitAuthToken)}
                    placeholder={
                      hasSavedCredential
                        ? t(
                            "settings:projectRuntime.gitSection.patReplacePlaceholder",
                            {
                              defaultValue:
                                "Leave blank to keep saved PAT, or paste a new token",
                            },
                          )
                        : "github_pat_..."
                    }
                    onChange={() => {
                      if (fieldErrors.gitAuthToken) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          gitAuthToken: undefined,
                        }));
                      }
                      setSubmitError(null);
                      invalidateTest();
                    }}
                  />

                  <p className="text-[11px] text-muted-foreground">
                    {t("settings:projectRuntime.gitSection.patScopeHint", {
                      defaultValue:
                        "Use a Fine-grained PAT scoped strictly to this single repository with Contents (Read & write) and Pull requests (Read & write).",
                    })}
                  </p>

                  {fieldErrors.gitAuthToken ? (
                    <p
                      role="alert"
                      data-testid="pat-field-error"
                      className="text-xs text-destructive-foreground"
                    >
                      {fieldErrors.gitAuthToken}
                    </p>
                  ) : null}

                  {hasSavedCredential ? (
                    <div className="flex items-center gap-2 pt-1">
                      <Checkbox
                        id={clearCredId}
                        checked={clearGitCredential}
                        disabled={!canEdit || updateBinding.isPending}
                        onCheckedChange={(checked) =>
                          handleClearCredentialToggle(Boolean(checked))
                        }
                      />
                      <Label
                        htmlFor={clearCredId}
                        className="cursor-pointer text-xs font-normal text-foreground"
                      >
                        {t(
                          "settings:projectRuntime.gitSection.clearCredentialLabel",
                          {
                            defaultValue:
                              "Clear saved GitHub credential when saving",
                          },
                        )}
                      </Label>
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5">
                  <div className="space-y-0.5">
                    <Label
                      htmlFor={draftPrId}
                      className="text-xs font-medium text-foreground"
                    >
                      {t("settings:projectRuntime.gitSection.draftPrLabel", {
                        defaultValue: "Open pull requests as Draft",
                      })}
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      {t("settings:projectRuntime.gitSection.draftPrHint", {
                        defaultValue:
                          "When enabled, Orbyt creates GitHub PRs in draft status so reviewers can opt in before CI or reviewers are pinged.",
                      })}
                    </p>
                  </div>
                  <Switch
                    id={draftPrId}
                    checked={gitPrDraft}
                    disabled={!canEdit || updateBinding.isPending}
                    onCheckedChange={(checked) =>
                      setGitPrDraft(Boolean(checked))
                    }
                  />
                </div>

                {/* Connectivity Verification */}
                <div className="flex flex-col gap-2.5 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    loading={testState.status === "testing"}
                    disabled={isTestDisabled}
                    onClick={() => void handleTestGit()}
                  >
                    <PlugZapIcon aria-hidden="true" className="size-3.5" />
                    <span>
                      {t("settings:projectRuntime.gitSection.testButton", {
                        defaultValue: "Test GitHub connectivity",
                      })}
                    </span>
                  </Button>

                  {testState.status === "success" ? (
                    <div
                      role="status"
                      data-testid="test-git-success"
                      className="flex min-w-0 items-center gap-1.5 text-xs text-success-foreground"
                    >
                      <CheckCircle2Icon
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                      <span className="truncate">
                        {t("settings:projectRuntime.gitSection.testSuccess", {
                          branch: testState.baseBranch,
                          defaultValue: `Push access and base branch "${testState.baseBranch}" verified.`,
                        })}
                      </span>
                    </div>
                  ) : null}
                </div>

                {testState.status === "error" ? (
                  <Alert
                    variant="error"
                    data-testid="test-git-error"
                    data-error-code={testState.code}
                  >
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {testState.message}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </SettingsCard>
            </SettingsSection>

            <div className="flex items-center justify-end gap-3 border-t border-border pt-4">
              <Button
                type="submit"
                loading={updateBinding.isPending}
                disabled={!canEdit || updateBinding.isPending}
              >
                <GitBranchIcon aria-hidden="true" className="size-4" />
                {t("settings:projectRuntime.actions.save", {
                  defaultValue: "Save Runtime binding",
                })}
              </Button>
            </div>
          </form>
        )}
      </SettingsPage>
    </>
  );
}
