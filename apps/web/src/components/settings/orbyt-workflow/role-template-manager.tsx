import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  Code2Icon,
  CompassIcon,
  EyeIcon,
  HistoryIcon,
  InfoIcon,
  LockIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldCheckIcon,
  TestTube2Icon,
  Undo2Icon,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  extractRuntimeErrorInfo,
  resolveWorkflowSettingsErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import {
  useRollbackRoleTemplate,
  useUpdateRoleTemplate,
} from "@/hooks/mutations/runtime/use-workflow-mutations";
import { useGetRoleTemplates } from "@/hooks/queries/runtime/use-role-templates";
import { useGetActiveWorkspaceUsers } from "@/hooks/queries/workspace-users/use-get-active-workspace-users";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import {
  type RoleTemplateEntry,
  type RoleTemplateScope,
  type RoleTemplateSource,
  type RunRole,
  WORKFLOW_ROLES,
} from "@/types/runtime";

type RoleTemplateManagerProps = {
  scope: RoleTemplateScope;
  workspaceId: string;
  projectId?: string;
  canEdit: boolean;
};

type WorkspaceMemberLike = {
  userId: string;
  user?: {
    name?: string | null;
    email?: string | null;
  } | null;
};

const MAX_CONTENT_LENGTH = 24_000;
const MAX_NOTE_LENGTH = 1_000;

const ROLE_META: Record<
  RunRole,
  {
    icon: typeof CompassIcon;
    labelKey: string;
    defaultLabel: string;
    descKey: string;
    defaultDesc: string;
  }
> = {
  architect: {
    icon: CompassIcon,
    labelKey: "settings:roleTemplates.roles.architect.name",
    defaultLabel: "Architect",
    descKey: "settings:roleTemplates.roles.architect.description",
    defaultDesc: "Blueprints, contracts, and initial repository skeleton.",
  },
  developer: {
    icon: Code2Icon,
    labelKey: "settings:roleTemplates.roles.developer.name",
    defaultLabel: "Developer",
    descKey: "settings:roleTemplates.roles.developer.description",
    defaultDesc: "Implements scoped changes and targeted tests in a worktree.",
  },
  reviewer: {
    icon: EyeIcon,
    labelKey: "settings:roleTemplates.roles.reviewer.name",
    defaultLabel: "Reviewer",
    descKey: "settings:roleTemplates.roles.reviewer.description",
    defaultDesc: "Clean read-only code review reporting P0/P1/P2 findings.",
  },
  qa: {
    icon: TestTube2Icon,
    labelKey: "settings:roleTemplates.roles.qa.name",
    defaultLabel: "QA",
    descKey: "settings:roleTemplates.roles.qa.description",
    defaultDesc: "Read-only code verification with controlled test commands.",
  },
};

function sourceBadgeVariant(source: RoleTemplateSource) {
  switch (source) {
    case "project":
      return "success" as const;
    case "workspace":
      return "info" as const;
    default:
      return "secondary" as const;
  }
}

function shortDigest(sha256: string): string {
  return `sha256:${sha256.slice(0, 16)}`;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function normalizeMembers(raw: unknown): WorkspaceMemberLike[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as WorkspaceMemberLike[];
  if (
    typeof raw === "object" &&
    "members" in raw &&
    Array.isArray((raw as { members: unknown }).members)
  ) {
    return (raw as { members: WorkspaceMemberLike[] }).members;
  }
  return [];
}

export function RoleTemplateManager({
  scope,
  workspaceId,
  projectId,
  canEdit,
}: RoleTemplateManagerProps) {
  const { t } = useTranslation();
  const templatesQuery = useGetRoleTemplates({
    scope,
    workspaceId,
    projectId,
  });
  const updateMutation = useUpdateRoleTemplate();
  const rollbackMutation = useRollbackRoleTemplate();
  const membersQuery = useGetActiveWorkspaceUsers(workspaceId);

  const [selectedRole, setSelectedRole] = useState<RunRole>("architect");
  const [contentDraft, setContentDraft] = useState("");
  const [changeNote, setChangeNote] = useState("");
  const [contentError, setContentError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [hydratedSyncKey, setHydratedSyncKey] = useState("");
  const [rollingBackRevisionId, setRollingBackRevisionId] = useState<
    string | null
  >(null);

  const editorId = useId();
  const editorHintId = useId();
  const editorErrorId = useId();
  const noteId = useId();

  const membersById = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of normalizeMembers(membersQuery.data)) {
      const display = member.user?.name?.trim() || member.user?.email?.trim();
      if (member.userId && display) {
        map.set(member.userId, display);
      }
    }
    return map;
  }, [membersQuery.data]);

  const templatesByRole = useMemo(() => {
    const map = new Map<RunRole, RoleTemplateEntry>();
    for (const entry of templatesQuery.data?.templates ?? []) {
      map.set(entry.role, entry);
    }
    return map;
  }, [templatesQuery.data?.templates]);

  const currentEntry = templatesByRole.get(selectedRole) ?? null;

  // Reset transient feedback when switching scope or project
  useEffect(() => {
    setHydratedSyncKey("");
    setContentError(null);
    setActionError(null);
    setStatusMessage(null);
    setChangeNote("");
    setRollingBackRevisionId(null);
  }, [scope, workspaceId, projectId]);

  // Synchronize editor draft when role changes or server revision changes
  useEffect(() => {
    if (!currentEntry) return;
    const syncKey = [
      scope,
      workspaceId,
      projectId ?? "",
      currentEntry.role,
      currentEntry.active?.revisionId ?? "none",
      currentEntry.active?.version ?? 0,
      currentEntry.effective.templateSource,
      currentEntry.effective.contentSha256,
    ].join(":");

    if (hydratedSyncKey === syncKey) return;
    setContentDraft(currentEntry.effective.content);
    setChangeNote("");
    setContentError(null);
    setActionError(null);
    setHydratedSyncKey(syncKey);
  }, [currentEntry, hydratedSyncKey, projectId, scope, workspaceId]);

  const isBusy = updateMutation.isPending || rollbackMutation.isPending;

  const isInheriting =
    !currentEntry?.active || currentEntry.active.overrideMode === "inherit";

  const sourceLabel = (source: RoleTemplateSource) =>
    t(`settings:roleTemplates.sources.${source}`, {
      defaultValue:
        source === "project"
          ? "Project"
          : source === "workspace"
            ? "Workspace"
            : "Built-in",
    });

  const handleSaveOverride = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || isBusy || !currentEntry) return;

    const trimmed = contentDraft.trim();
    if (!trimmed) {
      setContentError(
        t("settings:roleTemplates.validation.contentRequired", {
          defaultValue: "Template Markdown content cannot be empty.",
        }),
      );
      return;
    }
    if (contentDraft.length > MAX_CONTENT_LENGTH) {
      setContentError(
        t("settings:roleTemplates.validation.contentTooLong", {
          max: MAX_CONTENT_LENGTH,
          defaultValue: `Template content cannot exceed ${MAX_CONTENT_LENGTH} characters.`,
        }),
      );
      return;
    }

    setContentError(null);
    setActionError(null);
    setStatusMessage(null);

    try {
      const trimmedNote = changeNote.trim();
      const { revision } = await updateMutation.mutateAsync({
        scope,
        workspaceId,
        projectId,
        role: selectedRole,
        body: {
          overrideMode: "override",
          content: contentDraft,
          ...(trimmedNote ? { changeNote: trimmedNote } : {}),
        },
      });
      const msg = t("settings:roleTemplates.toasts.savedOverride", {
        role: t(ROLE_META[selectedRole].labelKey, {
          defaultValue: ROLE_META[selectedRole].defaultLabel,
        }),
        version: revision.version,
        defaultValue: `Saved ${ROLE_META[selectedRole].defaultLabel} override as v${revision.version}.`,
      });
      setStatusMessage(msg);
      toast.success(msg);
      setChangeNote("");
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setActionError({
        code: info.code,
        message: resolveWorkflowSettingsErrorMessage(
          error,
          "settings:roleTemplates.toasts.saveFailed",
          "Could not save role template.",
          t,
        ),
      });
    }
  };

  const handleResetToInherit = async () => {
    if (!canEdit || isBusy || !currentEntry || isInheriting) return;

    setContentError(null);
    setActionError(null);
    setStatusMessage(null);

    try {
      const trimmedNote = changeNote.trim();
      const { revision } = await updateMutation.mutateAsync({
        scope,
        workspaceId,
        projectId,
        role: selectedRole,
        body: {
          overrideMode: "inherit",
          ...(trimmedNote ? { changeNote: trimmedNote } : {}),
        },
      });
      const msg = t("settings:roleTemplates.toasts.resetInherit", {
        role: t(ROLE_META[selectedRole].labelKey, {
          defaultValue: ROLE_META[selectedRole].defaultLabel,
        }),
        version: revision.version,
        defaultValue: `${ROLE_META[selectedRole].defaultLabel} reset to inherit (recorded as v${revision.version}).`,
      });
      setStatusMessage(msg);
      toast.success(msg);
      setChangeNote("");
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setActionError({
        code: info.code,
        message: resolveWorkflowSettingsErrorMessage(
          error,
          "settings:roleTemplates.toasts.resetFailed",
          "Could not reset role template to inherit.",
          t,
        ),
      });
    }
  };

  const handleRollback = async (revisionId: string, targetVersion: number) => {
    if (!canEdit || isBusy) return;

    setActionError(null);
    setStatusMessage(null);
    setRollingBackRevisionId(revisionId);

    try {
      const { revision } = await rollbackMutation.mutateAsync({
        scope,
        workspaceId,
        projectId,
        role: selectedRole,
        body: {
          revisionId,
          changeNote: t("settings:roleTemplates.history.rollbackNote", {
            version: targetVersion,
            defaultValue: `Rollback to v${targetVersion}`,
          }),
        },
      });
      const msg = t("settings:roleTemplates.toasts.rolledBack", {
        fromVersion: targetVersion,
        newVersion: revision.version,
        defaultValue: `Rolled back to v${targetVersion} (saved as v${revision.version}).`,
      });
      setStatusMessage(msg);
      toast.success(msg);
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setActionError({
        code: info.code,
        message: resolveWorkflowSettingsErrorMessage(
          error,
          "settings:roleTemplates.toasts.rollbackFailed",
          "Could not roll back role template.",
          t,
        ),
      });
    } finally {
      setRollingBackRevisionId(null);
    }
  };

  if (templatesQuery.isLoading) {
    return (
      <div
        data-testid="role-templates-loading"
        className="rounded-xl border border-border bg-muted/20 px-4 py-6 text-xs text-muted-foreground"
      >
        {t("common:empty.loading", { defaultValue: "Loading…" })}
      </div>
    );
  }

  if (templatesQuery.isError) {
    return (
      <Alert variant="error" data-testid="role-templates-load-error">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {t("settings:roleTemplates.errors.loadTitle", {
            defaultValue: "Could not load role templates",
          })}
        </AlertTitle>
        <AlertDescription className="text-xs">
          <span className="text-destructive-foreground">
            {resolveWorkflowSettingsErrorMessage(
              templatesQuery.error,
              "settings:roleTemplates.errors.loadFailed",
              "Failed to load role templates for this scope.",
              t,
            )}
          </span>
          <div className="pt-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={templatesQuery.isFetching}
              onClick={() => void templatesQuery.refetch()}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn(
                  "size-3",
                  templatesQuery.isFetching && "animate-spin",
                )}
              />
              {t("settings:roleTemplates.actions.retry", {
                defaultValue: "Retry",
              })}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  const effective = currentEntry?.effective ?? null;
  const active = currentEntry?.active ?? null;
  const history = currentEntry?.history ?? [];

  return (
    <div className="space-y-6" data-testid="role-template-manager">
      {/* Role Selector Tabs */}
      <Tabs
        value={selectedRole}
        onValueChange={(value) => {
          setSelectedRole(value as RunRole);
          setStatusMessage(null);
          setActionError(null);
          setContentError(null);
        }}
      >
        <TabsList
          variant="default"
          className="grid h-auto w-full grid-cols-2 gap-1.5 bg-transparent p-0 sm:grid-cols-4"
        >
          {WORKFLOW_ROLES.map((role) => {
            const meta = ROLE_META[role];
            const Icon = meta.icon;
            const entry = templatesByRole.get(role);
            const effectiveSource =
              entry?.effective.templateSource ?? "builtin";
            const effectiveVersion = entry?.effective.templateVersion ?? 1;
            const isSelected = selectedRole === role;

            return (
              <TabsTrigger
                key={role}
                value={role}
                data-testid={`role-tab-${role}`}
                className={cn(
                  "flex h-auto flex-col items-start justify-between gap-2 rounded-xl border p-3 text-left transition-colors",
                  isSelected
                    ? "border-primary bg-primary/5 text-foreground shadow-xs/5"
                    : "border-border bg-card text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                )}
              >
                <div className="flex w-full items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>
                      {t(meta.labelKey, { defaultValue: meta.defaultLabel })}
                    </span>
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    v{effectiveVersion}
                  </span>
                </div>
                <Badge
                  variant={sourceBadgeVariant(effectiveSource)}
                  size="sm"
                  data-testid={`role-source-badge-${role}`}
                >
                  {sourceLabel(effectiveSource)}
                </Badge>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      {currentEntry && effective ? (
        <>
          {/* Effective Metadata & Security Constraints */}
          <SettingsSection
            title={t(ROLE_META[selectedRole].labelKey, {
              defaultValue: ROLE_META[selectedRole].defaultLabel,
            })}
            description={t(ROLE_META[selectedRole].descKey, {
              defaultValue: ROLE_META[selectedRole].defaultDesc,
            })}
          >
            <SettingsCard className="divide-y divide-border">
              {/* Active Resolution Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">
                    {t("settings:roleTemplates.meta.effectiveSource", {
                      defaultValue: "Effective source:",
                    })}
                  </span>
                  <Badge
                    variant={sourceBadgeVariant(effective.templateSource)}
                    size="sm"
                    data-testid="active-role-effective-source"
                  >
                    {sourceLabel(effective.templateSource)}
                  </Badge>
                  <Badge
                    variant="outline"
                    size="sm"
                    className="font-mono tabular-nums"
                    data-testid="active-role-version"
                  >
                    {effective.templateSource === "builtin"
                      ? t("settings:roleTemplates.meta.baselineVersion", {
                          version: effective.templateVersion,
                          defaultValue: `Baseline v${effective.templateVersion}`,
                        })
                      : `v${effective.templateVersion}`}
                  </Badge>
                  <code
                    data-testid="active-role-digest"
                    className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                  >
                    {shortDigest(effective.contentSha256)}
                  </code>
                </div>

                <div className="text-[11px] text-muted-foreground">
                  {active?.overrideMode === "override"
                    ? t("settings:roleTemplates.meta.overriddenAtScope", {
                        scope:
                          scope === "project"
                            ? t("settings:roleTemplates.sources.project", {
                                defaultValue: "Project",
                              })
                            : t("settings:roleTemplates.sources.workspace", {
                                defaultValue: "Workspace",
                              }),
                        version: active.version,
                        defaultValue: `Overridden at this scope (v${active.version})`,
                      })
                    : t("settings:roleTemplates.meta.inheritingFrom", {
                        source: sourceLabel(effective.templateSource),
                        defaultValue: `Inheriting from ${sourceLabel(effective.templateSource)}`,
                      })}
                </div>
              </div>

              {/* Enforced Security Constraints (Read-Only) */}
              <div
                data-testid="role-constraints-panel"
                className="space-y-2.5 bg-info/5 px-4 py-3.5"
              >
                <div className="flex items-start gap-2">
                  <ShieldCheckIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-info"
                  />
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-foreground">
                      {t("settings:roleTemplates.constraints.title", {
                        defaultValue:
                          "Enforced tool-level security constraints",
                      })}
                    </p>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("settings:roleTemplates.constraints.notice", {
                        defaultValue:
                          "Enforced by the Orbyt control plane and Runtime. Role template Markdown cannot override, weaken, or bypass these boundaries.",
                      })}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 pt-0.5">
                  <Badge
                    variant={
                      effective.constraints.readOnly ? "warning" : "outline"
                    }
                    size="sm"
                    data-testid="constraint-read-only"
                  >
                    {effective.constraints.readOnly
                      ? t("settings:roleTemplates.constraints.readOnlyYes", {
                          defaultValue: "Workspace: Read-only",
                        })
                      : t("settings:roleTemplates.constraints.readOnlyNo", {
                          defaultValue: "Workspace: Read & write",
                        })}
                  </Badge>
                  <Badge
                    variant={
                      effective.constraints.allowTestCommand
                        ? "outline"
                        : "error"
                    }
                    size="sm"
                    data-testid="constraint-test-command"
                  >
                    {effective.constraints.allowTestCommand
                      ? t("settings:roleTemplates.constraints.testAllowed", {
                          defaultValue: "Test commands: Allowed",
                        })
                      : t("settings:roleTemplates.constraints.testForbidden", {
                          defaultValue: "Test commands: Forbidden",
                        })}
                  </Badge>
                  <Badge
                    variant={
                      effective.constraints.allowDelivery
                        ? "outline"
                        : "secondary"
                    }
                    size="sm"
                    data-testid="constraint-delivery"
                  >
                    {effective.constraints.allowDelivery
                      ? t(
                          "settings:roleTemplates.constraints.deliveryAllowed",
                          {
                            defaultValue: "Branch / PR delivery: Allowed",
                          },
                        )
                      : t(
                          "settings:roleTemplates.constraints.deliveryForbidden",
                          {
                            defaultValue: "Branch / PR delivery: Disabled",
                          },
                        )}
                  </Badge>
                  <Badge
                    variant="error"
                    size="sm"
                    data-testid="constraint-merge"
                  >
                    <LockIcon aria-hidden="true" className="size-3" />
                    {t("settings:roleTemplates.constraints.mergeForbidden", {
                      defaultValue: "Auto-merge PRs: Forbidden",
                    })}
                  </Badge>
                </div>
              </div>

              {/* Editor Form */}
              <form
                onSubmit={(event) => void handleSaveOverride(event)}
                noValidate
                className="space-y-4 p-4"
              >
                {actionError ? (
                  <Alert
                    variant="error"
                    data-testid="role-template-action-error"
                    data-error-code={actionError.code}
                  >
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {actionError.message}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {statusMessage ? (
                  <div
                    role="status"
                    data-testid="role-template-status-message"
                    className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/8 px-3 py-2 text-xs text-success-foreground"
                  >
                    <CheckCircle2Icon
                      aria-hidden="true"
                      className="size-4 shrink-0"
                    />
                    <span>{statusMessage}</span>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={editorId}>
                      {t("settings:roleTemplates.editor.contentLabel", {
                        defaultValue: "Role contract Markdown",
                      })}
                    </Label>
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {contentDraft.length.toLocaleString()} /{" "}
                      {MAX_CONTENT_LENGTH.toLocaleString()}
                    </span>
                  </div>
                  <p
                    id={editorHintId}
                    className="text-[11px] text-muted-foreground"
                  >
                    {scope === "project"
                      ? t("settings:roleTemplates.editor.projectHint", {
                          defaultValue:
                            "Saving creates a new immutable project-level revision that overrides workspace and built-in defaults for this role.",
                        })
                      : t("settings:roleTemplates.editor.workspaceHint", {
                          defaultValue:
                            "Saving creates a new immutable workspace-level revision inherited by all projects unless overridden per project.",
                        })}
                  </p>
                  <Textarea
                    id={editorId}
                    name="roleTemplateContent"
                    value={contentDraft}
                    disabled={!canEdit || isBusy}
                    maxLength={MAX_CONTENT_LENGTH}
                    rows={14}
                    aria-invalid={Boolean(contentError)}
                    aria-describedby={
                      contentError
                        ? `${editorHintId} ${editorErrorId}`
                        : editorHintId
                    }
                    className="font-mono text-xs leading-relaxed"
                    onChange={(event) => {
                      setContentDraft(event.target.value);
                      if (contentError) setContentError(null);
                      if (actionError) setActionError(null);
                    }}
                  />
                  {contentError ? (
                    <p
                      id={editorErrorId}
                      role="alert"
                      className="text-xs text-destructive-foreground"
                    >
                      {contentError}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={noteId}>
                    {t("settings:roleTemplates.editor.changeNoteLabel", {
                      defaultValue: "Change note (optional)",
                    })}
                  </Label>
                  <Input
                    id={noteId}
                    name="changeNote"
                    value={changeNote}
                    disabled={!canEdit || isBusy}
                    maxLength={MAX_NOTE_LENGTH}
                    placeholder={t(
                      "settings:roleTemplates.editor.changeNotePlaceholder",
                      {
                        defaultValue:
                          "Summarize why this revision is being saved or reset",
                      },
                    )}
                    onChange={(event) => setChangeNote(event.target.value)}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="reset-to-inherit-button"
                    disabled={!canEdit || isBusy || isInheriting}
                    onClick={() => void handleResetToInherit()}
                  >
                    <Undo2Icon aria-hidden="true" className="size-3.5" />
                    <span>
                      {t("settings:roleTemplates.actions.resetToInherit", {
                        defaultValue: "Reset to inherit",
                      })}
                    </span>
                  </Button>

                  <Button
                    type="submit"
                    size="sm"
                    data-testid="save-role-override-button"
                    loading={updateMutation.isPending}
                    disabled={!canEdit || isBusy}
                  >
                    <SaveIcon aria-hidden="true" className="size-3.5" />
                    <span>
                      {t("settings:roleTemplates.actions.saveOverride", {
                        defaultValue: "Save override",
                      })}
                    </span>
                  </Button>
                </div>
              </form>
            </SettingsCard>
          </SettingsSection>

          {/* Immutable Version History */}
          <SettingsSection
            title={t("settings:roleTemplates.history.title", {
              defaultValue: "Version history",
            })}
            description={t("settings:roleTemplates.history.description", {
              defaultValue:
                "Revisions are append-only and immutable. Rolling back creates a new monotonic version copying that revision.",
            })}
          >
            <SettingsCard>
              {history.length === 0 ? (
                <div
                  data-testid="role-history-empty"
                  className="flex items-center gap-2 px-4 py-5 text-xs text-muted-foreground"
                >
                  <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
                  <span>
                    {t("settings:roleTemplates.history.empty", {
                      defaultValue:
                        "No revisions saved at this scope yet. Save an override to create v1.",
                    })}
                  </span>
                </div>
              ) : (
                <ol
                  data-testid="role-history-list"
                  className="divide-y divide-border"
                >
                  {history.map((entry) => {
                    const author =
                      membersById.get(entry.createdBy) ?? entry.createdBy;
                    const isRollingThis =
                      rollbackMutation.isPending &&
                      rollingBackRevisionId === entry.revisionId;

                    return (
                      <li
                        key={entry.revisionId}
                        data-testid={`role-history-item-v${entry.version}`}
                        className="flex flex-col gap-2 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 font-mono font-semibold text-foreground tabular-nums">
                              <HistoryIcon
                                aria-hidden="true"
                                className="size-3 text-muted-foreground"
                              />
                              v{entry.version}
                            </span>
                            {entry.isActive ? (
                              <Badge variant="success" size="sm">
                                {t("settings:roleTemplates.history.active", {
                                  defaultValue: "Active",
                                })}
                              </Badge>
                            ) : null}
                            <Badge
                              variant={
                                entry.overrideMode === "override"
                                  ? "info"
                                  : "secondary"
                              }
                              size="sm"
                            >
                              {entry.overrideMode === "override"
                                ? t(
                                    "settings:roleTemplates.history.modeOverride",
                                    { defaultValue: "Override" },
                                  )
                                : t(
                                    "settings:roleTemplates.history.modeInherit",
                                    { defaultValue: "Inherit" },
                                  )}
                            </Badge>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {entry.contentSha256.slice(0, 12)}
                            </code>
                          </div>

                          {entry.changeNote ? (
                            <p className="break-words text-foreground/90">
                              {entry.changeNote}
                            </p>
                          ) : null}

                          <p className="text-[11px] text-muted-foreground">
                            {author} · {formatDateTime(entry.createdAt)}
                          </p>
                        </div>

                        <div className="shrink-0">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid={`rollback-v${entry.version}`}
                            loading={isRollingThis}
                            disabled={!canEdit || isBusy || entry.isActive}
                            onClick={() =>
                              void handleRollback(
                                entry.revisionId,
                                entry.version,
                              )
                            }
                          >
                            <RotateCcwIcon
                              aria-hidden="true"
                              className="size-3"
                            />
                            <span>
                              {t("settings:roleTemplates.history.rollbackTo", {
                                version: entry.version,
                                defaultValue: `Rollback to v${entry.version}`,
                              })}
                            </span>
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </SettingsCard>
          </SettingsSection>
        </>
      ) : null}
    </div>
  );
}
