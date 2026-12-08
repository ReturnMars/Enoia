import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  InfoIcon,
  LockIcon,
  RefreshCwIcon,
  SaveIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  extractRuntimeErrorInfo,
  resolveWorkflowSettingsErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import { useUpdateProjectWorkflow } from "@/hooks/mutations/runtime/use-workflow-mutations";
import { useGetColumns } from "@/hooks/queries/column/use-get-columns";
import { useGetProjectWorkflow } from "@/hooks/queries/runtime/use-project-workflow";
import { useGetActiveWorkspaceUsers } from "@/hooks/queries/workspace-users/use-get-active-workspace-users";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import {
  APPROVAL_GATE_TRANSITIONS,
  APPROVER_ROLES,
  type ApprovalGate,
  type ApprovalGateTransition,
  type ApproverRole,
  getPresetWorkflowConfig,
  WORKFLOW_STAGES,
  type WorkflowConfig,
  type WorkflowStage,
  type WorkflowTemplateKey,
} from "@/types/runtime";

type WorkflowRulesPanelProps = {
  workspaceId: string;
  projectId: string;
  canEdit: boolean;
};

type WorkspaceMemberRecord = {
  userId: string;
  role?: string | null;
  user?: {
    id?: string;
    name?: string | null;
    email?: string | null;
  } | null;
};

const MAX_APPROVER_USER_IDS = 100;

const STAGE_LABEL_DEFAULTS: Record<
  WorkflowStage,
  { key: string; fallback: string; optional?: boolean }
> = {
  backlog: {
    key: "settings:orbytWorkflow.stages.backlog",
    fallback: "Backlog",
    optional: true,
  },
  ready: { key: "settings:orbytWorkflow.stages.ready", fallback: "Ready" },
  in_progress: {
    key: "settings:orbytWorkflow.stages.inProgress",
    fallback: "In Progress",
  },
  in_review: {
    key: "settings:orbytWorkflow.stages.inReview",
    fallback: "In Review",
  },
  human_acceptance: {
    key: "settings:orbytWorkflow.stages.humanAcceptance",
    fallback: "Human Acceptance",
    optional: true,
  },
  done: { key: "settings:orbytWorkflow.stages.done", fallback: "Done" },
  blocked: {
    key: "settings:orbytWorkflow.stages.blocked",
    fallback: "Blocked",
  },
};

const PRESET_OPTIONS: readonly {
  key: WorkflowTemplateKey;
  titleKey: string;
  defaultTitle: string;
  badgeKey: string;
  defaultBadge: string;
  descKey: string;
  defaultDesc: string;
}[] = [
  {
    key: "standard",
    titleKey: "settings:orbytWorkflow.presets.standard.title",
    defaultTitle: "Standard",
    badgeKey: "settings:orbytWorkflow.presets.standard.badge",
    defaultBadge: "0→1 Architecture-first",
    descKey: "settings:orbytWorkflow.presets.standard.description",
    defaultDesc:
      "Serial dependency lock, both human approval gates, auto review, auto QA, and auto rework.",
  },
  {
    key: "fast",
    titleKey: "settings:orbytWorkflow.presets.fast.title",
    defaultTitle: "Fast",
    badgeKey: "settings:orbytWorkflow.presets.fast.badge",
    defaultBadge: "1→100 Quick iteration",
    descKey: "settings:orbytWorkflow.presets.fast.description",
    defaultDesc:
      "Serial dependency lock, both human approval gates, auto review, and auto rework. Skips auto QA.",
  },
  {
    key: "custom",
    titleKey: "settings:orbytWorkflow.presets.custom.title",
    defaultTitle: "Custom",
    badgeKey: "settings:orbytWorkflow.presets.custom.badge",
    defaultBadge: "Tailored rules",
    descKey: "settings:orbytWorkflow.presets.custom.description",
    defaultDesc:
      "Customize dependency lock, human approval gates, explicit approvers, and review thresholds.",
  },
];

function normalizeWorkspaceMembers(raw: unknown): WorkspaceMemberRecord[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as WorkspaceMemberRecord[];
  if (
    typeof raw === "object" &&
    "members" in raw &&
    Array.isArray((raw as { members: unknown }).members)
  ) {
    return (raw as { members: WorkspaceMemberRecord[] }).members;
  }
  return [];
}

function cloneWorkflowConfig(config: WorkflowConfig): WorkflowConfig {
  return {
    ...config,
    approvalGates: config.approvalGates.map((gate) => ({
      transition: gate.transition,
      approverRoles: [...gate.approverRoles],
      approverUserIds: [...gate.approverUserIds],
    })),
  };
}

export function WorkflowRulesPanel({
  workspaceId,
  projectId,
  canEdit,
}: WorkflowRulesPanelProps) {
  const { t } = useTranslation();
  const workflowQuery = useGetProjectWorkflow(workspaceId, projectId);
  const columnsQuery = useGetColumns(projectId);
  const membersQuery = useGetActiveWorkspaceUsers(workspaceId);
  const updateWorkflow = useUpdateProjectWorkflow();

  const [templateKey, setTemplateKey] =
    useState<WorkflowTemplateKey>("standard");
  const [customConfig, setCustomConfig] = useState<WorkflowConfig>(() =>
    getPresetWorkflowConfig("standard"),
  );
  const [maxRejectionsInput, setMaxRejectionsInput] = useState("2");
  const [hydratedKey, setHydratedKey] = useState("");
  const [memberFilterByGate, setMemberFilterByGate] = useState<
    Record<ApprovalGateTransition, string>
  >({
    backlog_to_ready: "",
    human_acceptance_to_done: "",
  });
  const [gateErrors, setGateErrors] = useState<
    Partial<Record<ApprovalGateTransition, string>>
  >({});
  const [maxRejectionsError, setMaxRejectionsError] = useState<string | null>(
    null,
  );
  const [versionConflict, setVersionConflict] = useState(false);
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  const presetGroupName = useId();
  const depLockId = useId();
  const autoReviewId = useId();
  const autoQaId = useId();
  const autoReworkId = useId();
  const maxRejectionsId = useId();
  const heteroReviewId = useId();

  const serverWorkflow = workflowQuery.data?.workflow ?? null;
  const serverColumns = workflowQuery.data?.columns ?? null;

  useEffect(() => {
    setHydratedKey("");
    setGateErrors({});
    setMaxRejectionsError(null);
    setVersionConflict(false);
    setSubmitError(null);
  }, [workspaceId, projectId]);

  useEffect(() => {
    if (workflowQuery.isLoading || workflowQuery.isError || !workflowQuery.data)
      return;
    const nextKey = `${workspaceId}:${projectId}:${serverWorkflow ? `${serverWorkflow.version}:${serverWorkflow.updatedAt}` : "initial"}`;
    if (hydratedKey === nextKey) return;

    if (serverWorkflow) {
      setTemplateKey(serverWorkflow.templateKey);
      setCustomConfig(cloneWorkflowConfig(serverWorkflow.config));
      setMaxRejectionsInput(
        String(serverWorkflow.config.maxAutoReviewRejections),
      );
    } else {
      const defaults = getPresetWorkflowConfig("standard");
      setTemplateKey("standard");
      setCustomConfig(defaults);
      setMaxRejectionsInput(String(defaults.maxAutoReviewRejections));
    }
    setGateErrors({});
    setMaxRejectionsError(null);
    setVersionConflict(false);
    setSubmitError(null);
    setHydratedKey(nextKey);
  }, [
    hydratedKey,
    projectId,
    serverWorkflow,
    workflowQuery.data,
    workflowQuery.isError,
    workflowQuery.isLoading,
    workspaceId,
  ]);

  const columnsById = useMemo(
    () => new Map((columnsQuery.data ?? []).map((col) => [col.id, col])),
    [columnsQuery.data],
  );

  const members = useMemo(
    () => normalizeWorkspaceMembers(membersQuery.data),
    [membersQuery.data],
  );

  const membersById = useMemo(
    () => new Map(members.map((member) => [member.userId, member])),
    [members],
  );

  const isCustom = templateKey === "custom";
  const displayedConfig: WorkflowConfig = isCustom
    ? customConfig
    : getPresetWorkflowConfig(templateKey);
  const rulesEditable = canEdit && isCustom && !updateWorkflow.isPending;

  const missingOptionalStages = useMemo(() => {
    if (!serverColumns) return [];
    const missing: WorkflowStage[] = [];
    if (!serverColumns.backlog) missing.push("backlog");
    if (!serverColumns.human_acceptance) missing.push("human_acceptance");
    return missing;
  }, [serverColumns]);

  const handlePresetChange = (nextKey: WorkflowTemplateKey) => {
    setTemplateKey(nextKey);
    if (nextKey === "custom" && templateKey !== "custom") {
      const seed = getPresetWorkflowConfig(templateKey);
      setCustomConfig(seed);
      setMaxRejectionsInput(String(seed.maxAutoReviewRejections));
    }
    setGateErrors({});
    setMaxRejectionsError(null);
    setSubmitError(null);
  };

  const getGate = (
    config: WorkflowConfig,
    transition: ApprovalGateTransition,
  ): ApprovalGate | undefined =>
    config.approvalGates.find((gate) => gate.transition === transition);

  const toggleGateEnabled = (
    transition: ApprovalGateTransition,
    enabled: boolean,
  ) => {
    setCustomConfig((prev) => {
      const exists = prev.approvalGates.some(
        (gate) => gate.transition === transition,
      );
      if (enabled && !exists) {
        return {
          ...prev,
          approvalGates: [
            ...prev.approvalGates,
            {
              transition,
              approverRoles: ["owner", "admin"],
              approverUserIds: [],
            },
          ],
        };
      }
      if (!enabled && exists) {
        return {
          ...prev,
          approvalGates: prev.approvalGates.filter(
            (gate) => gate.transition !== transition,
          ),
        };
      }
      return prev;
    });
    setGateErrors((prev) => ({ ...prev, [transition]: undefined }));
    setSubmitError(null);
  };

  const toggleGateRole = (
    transition: ApprovalGateTransition,
    role: ApproverRole,
    checked: boolean,
  ) => {
    setCustomConfig((prev) => ({
      ...prev,
      approvalGates: prev.approvalGates.map((gate) => {
        if (gate.transition !== transition) return gate;
        const nextRoles = checked
          ? Array.from(new Set([...gate.approverRoles, role]))
          : gate.approverRoles.filter((item) => item !== role);
        return { ...gate, approverRoles: nextRoles };
      }),
    }));
    setGateErrors((prev) => ({ ...prev, [transition]: undefined }));
    setSubmitError(null);
  };

  const toggleGateUser = (
    transition: ApprovalGateTransition,
    userId: string,
    checked: boolean,
  ) => {
    const existingGate = getGate(customConfig, transition);
    if (
      checked &&
      existingGate &&
      !existingGate.approverUserIds.includes(userId) &&
      existingGate.approverUserIds.length >= MAX_APPROVER_USER_IDS
    ) {
      setGateErrors((prev) => ({
        ...prev,
        [transition]: t("settings:orbytWorkflow.validation.gateApproversMax", {
          max: MAX_APPROVER_USER_IDS,
          defaultValue: `A gate can have at most ${MAX_APPROVER_USER_IDS} explicit approver members.`,
        }),
      }));
      return;
    }

    setCustomConfig((prev) => ({
      ...prev,
      approvalGates: prev.approvalGates.map((gate) => {
        if (gate.transition !== transition) return gate;
        const nextUsers = checked
          ? Array.from(new Set([...gate.approverUserIds, userId]))
          : gate.approverUserIds.filter((item) => item !== userId);
        return { ...gate, approverUserIds: nextUsers };
      }),
    }));
    setGateErrors((prev) => ({ ...prev, [transition]: undefined }));
    setSubmitError(null);
  };

  const handleReloadLatest = async () => {
    setHydratedKey("");
    setVersionConflict(false);
    setSubmitError(null);
    await workflowQuery.refetch();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || updateWorkflow.isPending) return;

    setSubmitError(null);
    setVersionConflict(false);

    if (isCustom) {
      const nextGateErrors: Partial<Record<ApprovalGateTransition, string>> =
        {};
      for (const gate of customConfig.approvalGates) {
        if (
          gate.approverRoles.length === 0 &&
          gate.approverUserIds.length === 0
        ) {
          nextGateErrors[gate.transition] = t(
            "settings:orbytWorkflow.validation.gateApproverRequired",
            {
              defaultValue:
                "Select at least one approver role or workspace member for an enabled gate.",
            },
          );
        } else if (gate.approverUserIds.length > MAX_APPROVER_USER_IDS) {
          nextGateErrors[gate.transition] = t(
            "settings:orbytWorkflow.validation.gateApproversMax",
            {
              max: MAX_APPROVER_USER_IDS,
              defaultValue: `A gate can have at most ${MAX_APPROVER_USER_IDS} explicit approver members.`,
            },
          );
        }
      }

      const parsedRejections = Number(maxRejectionsInput.trim());
      let nextMaxRejectionsError: string | null = null;
      if (
        !maxRejectionsInput.trim() ||
        !Number.isInteger(parsedRejections) ||
        parsedRejections < 0 ||
        parsedRejections > 100
      ) {
        nextMaxRejectionsError = t(
          "settings:orbytWorkflow.validation.maxRejectionsRange",
          {
            defaultValue: "Enter a whole number between 0 and 100.",
          },
        );
      }

      if (Object.keys(nextGateErrors).length > 0 || nextMaxRejectionsError) {
        setGateErrors(nextGateErrors);
        setMaxRejectionsError(nextMaxRejectionsError);
        return;
      }

      const expectedVersion = serverWorkflow ? serverWorkflow.version : 0;
      const finalConfig: WorkflowConfig = {
        ...customConfig,
        maxAutoReviewRejections: parsedRejections,
      };

      try {
        const saved = await updateWorkflow.mutateAsync({
          workspaceId,
          projectId,
          body: {
            templateKey: "custom",
            expectedVersion,
            config: finalConfig,
          },
        });
        toast.success(
          t("settings:orbytWorkflow.toasts.saved", {
            version: saved.workflow.version,
            defaultValue: `Workflow configuration saved (v${saved.workflow.version}).`,
          }),
        );
      } catch (error) {
        const info = extractRuntimeErrorInfo(error);
        if (info.code === "WORKFLOW_VERSION_CONFLICT") {
          setVersionConflict(true);
        }
        setSubmitError({
          code: info.code,
          message: resolveWorkflowSettingsErrorMessage(
            error,
            "settings:orbytWorkflow.toasts.saveFailed",
            "Could not save project workflow configuration.",
            t,
          ),
        });
      }
      return;
    }

    const expectedVersion = serverWorkflow ? serverWorkflow.version : 0;
    try {
      const saved = await updateWorkflow.mutateAsync({
        workspaceId,
        projectId,
        body: {
          templateKey,
          expectedVersion,
        },
      });
      toast.success(
        t("settings:orbytWorkflow.toasts.saved", {
          version: saved.workflow.version,
          defaultValue: `Workflow configuration saved (v${saved.workflow.version}).`,
        }),
      );
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      if (info.code === "WORKFLOW_VERSION_CONFLICT") {
        setVersionConflict(true);
      }
      setSubmitError({
        code: info.code,
        message: resolveWorkflowSettingsErrorMessage(
          error,
          "settings:orbytWorkflow.toasts.saveFailed",
          "Could not save project workflow configuration.",
          t,
        ),
      });
    }
  };

  if (workflowQuery.isLoading) {
    return (
      <div
        data-testid="workflow-rules-loading"
        className="rounded-xl border border-border bg-muted/20 px-4 py-6 text-xs text-muted-foreground"
      >
        {t("common:empty.loading", { defaultValue: "Loading…" })}
      </div>
    );
  }

  if (workflowQuery.isError) {
    return (
      <Alert variant="error" data-testid="workflow-rules-load-error">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {t("settings:orbytWorkflow.errors.loadTitle", {
            defaultValue: "Could not load workflow configuration",
          })}
        </AlertTitle>
        <AlertDescription className="text-xs">
          <span className="text-destructive-foreground">
            {resolveWorkflowSettingsErrorMessage(
              workflowQuery.error,
              "settings:orbytWorkflow.errors.loadFailed",
              "Failed to load this project's Orbyt workflow settings.",
              t,
            )}
          </span>
          <div className="pt-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={workflowQuery.isFetching}
              onClick={() => void workflowQuery.refetch()}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn(
                  "size-3",
                  workflowQuery.isFetching && "animate-spin",
                )}
              />
              {t("settings:orbytWorkflow.actions.retry", {
                defaultValue: "Retry",
              })}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      noValidate
      className="space-y-8"
      data-testid="workflow-rules-form"
    >
      {/* Optimistic Concurrency Conflict Banner */}
      {versionConflict ? (
        <Alert
          variant="error"
          data-testid="workflow-version-conflict-banner"
          data-error-code="WORKFLOW_VERSION_CONFLICT"
        >
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {t("settings:orbytWorkflow.conflict.title", {
              defaultValue: "Workflow version conflict",
            })}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-2 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="text-destructive-foreground">
              {t("settings:orbytWorkflow.errors.versionConflict", {
                defaultValue:
                  "This workflow was updated by another session. Reload the latest configuration before saving again.",
              })}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="workflow-reload-latest-button"
              disabled={workflowQuery.isFetching}
              onClick={() => void handleReloadLatest()}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn(
                  "size-3",
                  workflowQuery.isFetching && "animate-spin",
                )}
              />
              {t("settings:orbytWorkflow.actions.reloadLatest", {
                defaultValue: "Reload latest",
              })}
            </Button>
          </AlertDescription>
        </Alert>
      ) : submitError ? (
        <Alert
          variant="error"
          data-testid="workflow-submit-error"
          data-error-code={submitError.code}
        >
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="text-xs text-destructive-foreground">
            {submitError.message}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* 1. 7-Stage Column Mapping Summary */}
      <SettingsSection
        title={t("settings:orbytWorkflow.mappingSummary.title", {
          defaultValue: "7-stage column mapping",
        })}
        description={t("settings:orbytWorkflow.mappingSummary.description", {
          defaultValue:
            "Workflow gates and dependency locks evaluate against the columns bound in Runtime Execution settings.",
        })}
        action={
          <Button
            size="xs"
            variant="outline"
            render={
              <Link
                to="/dashboard/settings/projects/$projectId/runtime"
                params={{ projectId }}
              />
            }
          >
            {t("settings:orbytWorkflow.mappingSummary.configureBinding", {
              defaultValue: "Edit column mapping",
            })}
          </Button>
        }
      >
        <SettingsCard className="divide-y-0 space-y-3 p-4">
          {serverColumns === null ? (
            <Alert variant="warning" data-testid="workflow-unbound-callout">
              <AlertTriangleIcon aria-hidden="true" />
              <AlertTitle className="text-xs">
                {t("settings:orbytWorkflow.mappingSummary.unboundTitle", {
                  defaultValue: "Project Runtime binding is not configured",
                })}
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-2 text-xs sm:flex-row sm:items-center sm:justify-between">
                <span>
                  {t("settings:orbytWorkflow.mappingSummary.unboundBody", {
                    defaultValue:
                      "You can save workflow rules now, but approval gates and dependency locks only enforce once this project's columns are bound in Runtime Execution settings.",
                  })}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  className="w-fit shrink-0"
                  render={
                    <Link
                      to="/dashboard/settings/projects/$projectId/runtime"
                      params={{ projectId }}
                    />
                  }
                >
                  {t("settings:orbytWorkflow.mappingSummary.goToRuntime", {
                    defaultValue: "Configure Runtime binding",
                  })}
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <ol
                data-testid="workflow-stage-strip"
                className="flex flex-wrap items-center gap-1.5"
              >
                {WORKFLOW_STAGES.map((stage, index) => {
                  const meta = STAGE_LABEL_DEFAULTS[stage];
                  const colId = serverColumns[stage];
                  const col = colId ? columnsById.get(colId) : undefined;
                  const stageTitle = t(meta.key, {
                    defaultValue: meta.fallback,
                  });

                  return (
                    <li
                      key={stage}
                      className="flex items-center gap-1.5"
                      data-testid={`workflow-stage-${stage}`}
                    >
                      <div
                        className={cn(
                          "flex flex-col rounded-lg border px-2.5 py-1.5 text-[11px]",
                          colId
                            ? "border-border bg-background"
                            : "border-dashed border-border bg-muted/30 text-muted-foreground",
                        )}
                      >
                        <span className="font-medium text-foreground">
                          {stageTitle}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {col?.name ??
                            colId ??
                            t(
                              "settings:orbytWorkflow.mappingSummary.unmapped",
                              {
                                defaultValue: "Unmapped",
                              },
                            )}
                        </span>
                      </div>
                      {index < WORKFLOW_STAGES.length - 1 ? (
                        <ArrowRightIcon
                          aria-hidden="true"
                          className="size-3 shrink-0 text-muted-foreground/60"
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ol>

              {missingOptionalStages.length > 0 ? (
                <Alert
                  variant="info"
                  data-testid="workflow-partial-mapping-hint"
                >
                  <InfoIcon aria-hidden="true" />
                  <AlertDescription className="text-xs">
                    {t(
                      "settings:orbytWorkflow.mappingSummary.partialMappingHint",
                      {
                        stages: missingOptionalStages
                          .map((stage) =>
                            t(STAGE_LABEL_DEFAULTS[stage].key, {
                              defaultValue:
                                STAGE_LABEL_DEFAULTS[stage].fallback,
                            }),
                          )
                          .join(", "),
                        defaultValue: `Optional stage(s) (${missingOptionalStages.join(", ")}) are currently unmapped. Even without a Human Acceptance column, the Done approval gate remains fail-closed for any transition entering Done.`,
                      },
                    )}
                  </AlertDescription>
                </Alert>
              ) : null}
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 2. Workflow Preset Selector */}
      <SettingsSection
        title={t("settings:orbytWorkflow.presets.sectionTitle", {
          defaultValue: "Workflow preset",
        })}
        description={t("settings:orbytWorkflow.presets.sectionDescription", {
          defaultValue:
            "Choose a built-in dual-track preset or switch to Custom to tailor every gate and review rule.",
        })}
      >
        <SettingsCard className="divide-y-0 space-y-4 p-4">
          <fieldset className="space-y-2 border-0 p-0">
            <legend className="sr-only">
              {t("settings:orbytWorkflow.presets.sectionTitle", {
                defaultValue: "Workflow preset",
              })}
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {PRESET_OPTIONS.map((option) => {
                const selected = templateKey === option.key;
                const radioId = `${presetGroupName}-${option.key}`;

                return (
                  <label
                    key={option.key}
                    htmlFor={radioId}
                    data-testid={`preset-option-${option.key}`}
                    className={cn(
                      "relative flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                      selected
                        ? "border-primary bg-primary/5"
                        : "border-border bg-background hover:bg-accent/40",
                    )}
                  >
                    <input
                      id={radioId}
                      type="radio"
                      name={presetGroupName}
                      value={option.key}
                      checked={selected}
                      disabled={!canEdit || updateWorkflow.isPending}
                      onChange={() => handlePresetChange(option.key)}
                      className="sr-only"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {t(option.titleKey, {
                          defaultValue: option.defaultTitle,
                        })}
                      </span>
                      <Badge variant={selected ? "info" : "outline"} size="sm">
                        {t(option.badgeKey, {
                          defaultValue: option.defaultBadge,
                        })}
                      </Badge>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {t(option.descKey, { defaultValue: option.defaultDesc })}
                    </p>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {!isCustom ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>
                  {t("settings:orbytWorkflow.presets.readOnlyPreviewNotice", {
                    preset: t(
                      `settings:orbytWorkflow.presets.${templateKey}.title`,
                      {
                        defaultValue:
                          templateKey === "standard" ? "Standard" : "Fast",
                      },
                    ),
                    defaultValue: `Showing read-only rules for the ${templateKey} preset. Switch to Custom to edit individual gates or policies.`,
                  })}
                </span>
              </span>
              {canEdit ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => handlePresetChange("custom")}
                >
                  <SlidersHorizontalIcon
                    aria-hidden="true"
                    className="size-3"
                  />
                  {t("settings:orbytWorkflow.presets.customizeCta", {
                    defaultValue: "Customize rules",
                  })}
                </Button>
              ) : null}
            </div>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {/* 3. Dependency Lock & Human Approval Gates */}
      <SettingsSection
        title={t("settings:orbytWorkflow.gates.sectionTitle", {
          defaultValue: "Dependency lock & human approval gates",
        })}
        description={t("settings:orbytWorkflow.gates.sectionDescription", {
          defaultValue:
            "Enforced synchronously on all task transitions, imports, copies, and chat proposals once columns are bound.",
        })}
      >
        <SettingsCard className="divide-y divide-border">
          {/* Dependency Lock */}
          <div className="flex items-start justify-between gap-4 p-4">
            <div className="space-y-1">
              <Label htmlFor={depLockId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.gates.dependencyLockLabel", {
                  defaultValue: "0→1 Serial dependency lock",
                })}
              </Label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("settings:orbytWorkflow.gates.dependencyLockHint", {
                  defaultValue:
                    "When a Backlog column is bound, blocks entering Ready until blocking dependencies reach Done (or a final column). When no Backlog column is bound, blocked tasks may be staged in Ready. In all layouts, entering In Progress, In Review, Human Acceptance, or Done and Runtime dispatch return 409 DEPENDENCY_BLOCKED until blockers finish (Blocked remains allowed).",
                })}
              </p>
            </div>
            <Switch
              id={depLockId}
              data-testid="switch-enforce-dependency-lock"
              checked={displayedConfig.enforceDependencyLock}
              disabled={!rulesEditable}
              onCheckedChange={(checked) =>
                setCustomConfig((prev) => ({
                  ...prev,
                  enforceDependencyLock: Boolean(checked),
                }))
              }
            />
          </div>

          {/* Approval Gates */}
          {APPROVAL_GATE_TRANSITIONS.map((transition) => {
            const gate = getGate(displayedConfig, transition);
            const isEnabled = Boolean(gate);
            const switchId = `gate-switch-${transition}`;
            const searchId = `gate-member-search-${transition}`;
            const filterText = memberFilterByGate[transition]
              .trim()
              .toLowerCase();
            const filteredMembers = members.filter((member) => {
              if (!filterText) return true;
              const haystack =
                `${member.user?.name ?? ""} ${member.user?.email ?? ""} ${member.userId}`.toLowerCase();
              return haystack.includes(filterText);
            });
            const gateError = gateErrors[transition];

            const title =
              transition === "backlog_to_ready"
                ? t("settings:orbytWorkflow.gates.backlogToReadyTitle", {
                    defaultValue: "Backlog → Ready approval gate",
                  })
                : t("settings:orbytWorkflow.gates.humanAcceptanceToDoneTitle", {
                    defaultValue: "Human Acceptance → Done approval gate",
                  });
            const desc =
              transition === "backlog_to_ready"
                ? t("settings:orbytWorkflow.gates.backlogToReadyHint", {
                    defaultValue:
                      "Require an authorized human approver to promote tasks from Backlog (or creation) into Ready.",
                  })
                : t("settings:orbytWorkflow.gates.humanAcceptanceToDoneHint", {
                    defaultValue:
                      "Require an authorized human approver for final sign-off into Done. AI agents and MCP tokens are always blocked.",
                  });

            return (
              <div
                key={transition}
                data-testid={`approval-gate-${transition}`}
                className="space-y-3.5 p-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <ShieldCheckIcon
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                      <Label htmlFor={switchId} className="text-sm font-medium">
                        {title}
                      </Label>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {desc}
                    </p>
                  </div>
                  <Switch
                    id={switchId}
                    data-testid={`gate-toggle-${transition}`}
                    checked={isEnabled}
                    disabled={!rulesEditable}
                    onCheckedChange={(checked) =>
                      toggleGateEnabled(transition, Boolean(checked))
                    }
                  />
                </div>

                {gate ? (
                  <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3.5">
                    {/* Approver Roles */}
                    <fieldset className="space-y-2 border-0 p-0">
                      <legend className="text-xs font-medium text-foreground">
                        {t("settings:orbytWorkflow.gates.approverRolesLabel", {
                          defaultValue: "Approver roles",
                        })}
                      </legend>
                      <div className="flex flex-wrap gap-4">
                        {APPROVER_ROLES.map((role) => {
                          const checkboxId = `gate-${transition}-role-${role}`;
                          const checked = gate.approverRoles.includes(role);
                          return (
                            <div key={role} className="flex items-center gap-2">
                              <Checkbox
                                id={checkboxId}
                                data-testid={`gate-${transition}-role-${role}`}
                                checked={checked}
                                disabled={!rulesEditable}
                                onCheckedChange={(next) =>
                                  toggleGateRole(
                                    transition,
                                    role,
                                    Boolean(next),
                                  )
                                }
                              />
                              <Label
                                htmlFor={checkboxId}
                                className="cursor-pointer text-xs font-normal"
                              >
                                {t(
                                  `settings:orbytWorkflow.gates.roles.${role}`,
                                  {
                                    defaultValue:
                                      role === "owner"
                                        ? "Workspace Owner"
                                        : "Workspace Admin",
                                  },
                                )}
                              </Label>
                            </div>
                          );
                        })}
                      </div>
                    </fieldset>

                    {/* Explicit Approver Users */}
                    <div className="space-y-2 border-t border-border/70 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Label
                          htmlFor={searchId}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground"
                        >
                          <UsersIcon aria-hidden="true" className="size-3.5" />
                          <span>
                            {t(
                              "settings:orbytWorkflow.gates.approverUsersLabel",
                              {
                                defaultValue:
                                  "Explicit approver members (optional)",
                              },
                            )}
                          </span>
                        </Label>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {t(
                            "settings:orbytWorkflow.gates.selectedCountWithLimit",
                            {
                              count: gate.approverUserIds.length,
                              max: MAX_APPROVER_USER_IDS,
                              defaultValue: `${gate.approverUserIds.length} / ${MAX_APPROVER_USER_IDS} selected`,
                            },
                          )}
                        </span>
                      </div>

                      {gate.approverUserIds.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {gate.approverUserIds.map((userId) => {
                            const member = membersById.get(userId);
                            const label =
                              member?.user?.name ||
                              member?.user?.email ||
                              userId;
                            return (
                              <Badge
                                key={userId}
                                variant="secondary"
                                size="sm"
                                className="gap-1 pr-1"
                              >
                                <span>{label}</span>
                                {rulesEditable ? (
                                  <button
                                    type="button"
                                    aria-label={t(
                                      "settings:orbytWorkflow.gates.removeApprover",
                                      {
                                        name: label,
                                        defaultValue: `Remove ${label}`,
                                      },
                                    )}
                                    className="rounded-sm p-0.5 hover:bg-muted-foreground/20 focus-visible:ring-2 focus-visible:ring-ring"
                                    onClick={() =>
                                      toggleGateUser(transition, userId, false)
                                    }
                                  >
                                    <XIcon
                                      aria-hidden="true"
                                      className="size-3"
                                    />
                                  </button>
                                ) : null}
                              </Badge>
                            );
                          })}
                        </div>
                      ) : null}

                      {rulesEditable ? (
                        <div className="space-y-2">
                          {gate.approverUserIds.length >=
                          MAX_APPROVER_USER_IDS ? (
                            <p
                              role="status"
                              data-testid={`gate-approvers-limit-${transition}`}
                              className="text-[11px] text-warning-foreground"
                            >
                              {t(
                                "settings:orbytWorkflow.validation.gateApproversMax",
                                {
                                  max: MAX_APPROVER_USER_IDS,
                                  defaultValue: `A gate can have at most ${MAX_APPROVER_USER_IDS} explicit approver members.`,
                                },
                              )}
                            </p>
                          ) : null}
                          <Input
                            id={searchId}
                            type="search"
                            size="sm"
                            value={memberFilterByGate[transition]}
                            placeholder={t(
                              "settings:orbytWorkflow.gates.filterMembersPlaceholder",
                              { defaultValue: "Filter workspace members…" },
                            )}
                            onChange={(event) =>
                              setMemberFilterByGate((prev) => ({
                                ...prev,
                                [transition]: event.target.value,
                              }))
                            }
                          />

                          {membersQuery.isLoading ? (
                            <p className="text-[11px] text-muted-foreground">
                              {t("common:empty.loading", {
                                defaultValue: "Loading…",
                              })}
                            </p>
                          ) : filteredMembers.length === 0 ? (
                            <p className="text-[11px] text-muted-foreground">
                              {t(
                                "settings:orbytWorkflow.gates.noMatchingMembers",
                                {
                                  defaultValue:
                                    "No matching workspace members found.",
                                },
                              )}
                            </p>
                          ) : (
                            <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border bg-background p-2">
                              {filteredMembers.map((member) => {
                                const memberCheckboxId = `gate-${transition}-user-${member.userId}`;
                                const selected = gate.approverUserIds.includes(
                                  member.userId,
                                );
                                const atApproverLimit =
                                  gate.approverUserIds.length >=
                                  MAX_APPROVER_USER_IDS;
                                const displayName =
                                  member.user?.name ||
                                  member.user?.email ||
                                  member.userId;

                                return (
                                  <div
                                    key={member.userId}
                                    className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-accent/40"
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <Checkbox
                                        id={memberCheckboxId}
                                        data-testid={`gate-${transition}-user-${member.userId}`}
                                        checked={selected}
                                        disabled={!selected && atApproverLimit}
                                        onCheckedChange={(next) =>
                                          toggleGateUser(
                                            transition,
                                            member.userId,
                                            Boolean(next),
                                          )
                                        }
                                      />
                                      <Label
                                        htmlFor={memberCheckboxId}
                                        className="min-w-0 cursor-pointer truncate text-xs font-normal"
                                      >
                                        {displayName}
                                        {member.user?.email &&
                                        member.user?.name ? (
                                          <span className="ml-1 text-[11px] text-muted-foreground">
                                            ({member.user.email})
                                          </span>
                                        ) : null}
                                      </Label>
                                    </div>
                                    {member.role ? (
                                      <Badge variant="outline" size="sm">
                                        {member.role}
                                      </Badge>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>

                    {gateError ? (
                      <p
                        role="alert"
                        data-testid={`gate-error-${transition}`}
                        className="text-xs text-destructive-foreground"
                      >
                        {gateError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </SettingsCard>
      </SettingsSection>

      {/* 4. Review & Automation Policy */}
      <SettingsSection
        title={t("settings:orbytWorkflow.reviewPolicy.sectionTitle", {
          defaultValue: "Review & automation policy",
        })}
        description={t(
          "settings:orbytWorkflow.reviewPolicy.sectionDescription",
          {
            defaultValue:
              "Configure automated review, QA verification, rework behavior, and rejection circuit-breaker thresholds.",
          },
        )}
      >
        <SettingsCard className="divide-y divide-border">
          <div
            data-testid="step6-policy-notice"
            className="flex items-start gap-2.5 bg-info/5 px-4 py-3 text-xs"
          >
            <InfoIcon
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-info"
            />
            <div className="space-y-0.5">
              <p className="font-medium text-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.step6NoticeTitle", {
                  defaultValue:
                    "Persisted project policy — runtime auto-execution activates in Phase 2 Step 6",
                })}
              </p>
              <p className="leading-relaxed text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.step6NoticeBody", {
                  defaultValue:
                    "Saving these settings persists your project policy now. Automatic review/QA dispatch, automatic rework on rejection, and rejection circuit-breaker enforcement activate in Phase 2 Step 6.",
                })}
              </p>
            </div>
          </div>

          <div className="flex items-start justify-between gap-4 p-4">
            <div className="space-y-1">
              <Label htmlFor={autoReviewId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.reviewPolicy.autoReviewLabel", {
                  defaultValue: "Auto-dispatch independent review on In Review",
                })}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.autoReviewHint", {
                  defaultValue:
                    "Queue a clean read-only Reviewer run when a task enters In Review.",
                })}
              </p>
            </div>
            <Switch
              id={autoReviewId}
              checked={displayedConfig.autoReviewOnInReview}
              disabled={!rulesEditable}
              onCheckedChange={(checked) =>
                setCustomConfig((prev) => ({
                  ...prev,
                  autoReviewOnInReview: Boolean(checked),
                }))
              }
            />
          </div>

          <div className="flex items-start justify-between gap-4 p-4">
            <div className="space-y-1">
              <Label htmlFor={autoQaId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.reviewPolicy.autoQaLabel", {
                  defaultValue: "Auto-dispatch QA after review passes",
                })}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.autoQaHint", {
                  defaultValue:
                    "Enabled in Standard (0→1) and disabled in Fast (1→100) presets.",
                })}
              </p>
            </div>
            <Switch
              id={autoQaId}
              checked={displayedConfig.autoQaAfterReview}
              disabled={!rulesEditable}
              onCheckedChange={(checked) =>
                setCustomConfig((prev) => ({
                  ...prev,
                  autoQaAfterReview: Boolean(checked),
                }))
              }
            />
          </div>

          <div className="flex items-start justify-between gap-4 p-4">
            <div className="space-y-1">
              <Label htmlFor={autoReworkId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.reviewPolicy.autoReworkLabel", {
                  defaultValue: "Auto-rework on P0 rejection",
                })}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.autoReworkHint", {
                  defaultValue:
                    "Automatically return rejected work to Developer until the max rejection threshold is hit.",
                })}
              </p>
            </div>
            <Switch
              id={autoReworkId}
              checked={displayedConfig.autoReworkOnReject}
              disabled={!rulesEditable}
              onCheckedChange={(checked) =>
                setCustomConfig((prev) => ({
                  ...prev,
                  autoReworkOnReject: Boolean(checked),
                }))
              }
            />
          </div>

          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <Label htmlFor={maxRejectionsId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.reviewPolicy.maxRejectionsLabel", {
                  defaultValue:
                    "Max auto-review rejections before circuit break",
                })}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.maxRejectionsHint", {
                  defaultValue:
                    "Whole number 0–100 (default 2). Exceeding this count moves the task to Blocked for human intervention.",
                })}
              </p>
              {maxRejectionsError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {maxRejectionsError}
                </p>
              ) : null}
            </div>
            <div className="w-28 shrink-0">
              <Input
                id={maxRejectionsId}
                name="maxAutoReviewRejections"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                value={
                  isCustom
                    ? maxRejectionsInput
                    : String(displayedConfig.maxAutoReviewRejections)
                }
                disabled={!rulesEditable}
                aria-invalid={Boolean(maxRejectionsError)}
                className="font-mono tabular-nums"
                onChange={(event) => {
                  setMaxRejectionsInput(event.target.value);
                  if (maxRejectionsError) setMaxRejectionsError(null);
                }}
              />
            </div>
          </div>

          <div className="flex items-start justify-between gap-4 p-4">
            <div className="space-y-1">
              <Label htmlFor={heteroReviewId} className="text-sm font-medium">
                {t("settings:orbytWorkflow.reviewPolicy.heterogeneousLabel", {
                  defaultValue: "Require strictly heterogeneous review model",
                })}
              </Label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("settings:orbytWorkflow.reviewPolicy.heterogeneousHint", {
                  defaultValue:
                    "When off, single-model review is allowed with an explicit single-model downgrade badge. When on, same-model review is strictly blocked if no alternative model family is available.",
                })}
              </p>
            </div>
            <Switch
              id={heteroReviewId}
              checked={displayedConfig.requireHeterogeneousReview}
              disabled={!rulesEditable}
              onCheckedChange={(checked) =>
                setCustomConfig((prev) => ({
                  ...prev,
                  requireHeterogeneousReview: Boolean(checked),
                }))
              }
            />
          </div>
        </SettingsCard>
      </SettingsSection>

      {/* Footer Save Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {serverWorkflow ? (
            <>
              <CheckCircle2Icon
                aria-hidden="true"
                className="size-3.5 text-success"
              />
              <span
                data-testid="workflow-current-version"
                className="tabular-nums"
              >
                {t("settings:orbytWorkflow.meta.savedVersion", {
                  version: serverWorkflow.version,
                  defaultValue: `Current version: v${serverWorkflow.version}`,
                })}
              </span>
            </>
          ) : (
            <span data-testid="workflow-current-version">
              {t("settings:orbytWorkflow.meta.notConfigured", {
                defaultValue: "Not saved yet (saving creates v1)",
              })}
            </span>
          )}
        </div>

        <Button
          type="submit"
          data-testid="save-workflow-button"
          loading={updateWorkflow.isPending}
          disabled={!canEdit || updateWorkflow.isPending}
        >
          <SaveIcon aria-hidden="true" className="size-4" />
          <span>
            {t("settings:orbytWorkflow.actions.save", {
              defaultValue: "Save workflow",
            })}
          </span>
        </Button>
      </div>
    </form>
  );
}
