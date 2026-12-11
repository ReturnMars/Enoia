import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  Building2Icon,
  CpuIcon,
  InfoIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsEmpty } from "@/components/settings/settings-empty";
import { SettingsNote } from "@/components/settings/settings-note";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsRowsSkeleton } from "@/components/settings/settings-rows-skeleton";
import { SettingsSection } from "@/components/settings/settings-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  extractChatErrorInfo,
  resolveChatErrorMessage,
} from "@/hooks/mutations/chat/chat-error";
import {
  useDeleteModelConfig,
  usePatchModelConfig,
  useTestModelConfig,
} from "@/hooks/mutations/chat/use-model-config-mutations";
import { useAiModelsWorkspace } from "@/hooks/queries/chat/use-ai-models-workspace";
import useModelConfigs from "@/hooks/queries/chat/use-model-configs";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type { ModelConfig, ModelSource } from "@/types/chat";
import { ModelConfigFormDialog } from "./model-config-form-dialog";
import { ModelConfigRow, type ModelConfigTestState } from "./model-config-row";

type AiModelSettingsPanelProps = {
  scope: ModelSource;
  requestedWorkspaceId?: string;
};

export function AiModelSettingsPanel({
  scope,
  requestedWorkspaceId,
}: AiModelSettingsPanelProps) {
  const { t } = useTranslation();
  const {
    workspaceId,
    workspaceName,
    isWorkspaceLoading,
    isWorkspaceError,
    refetchWorkspace,
    isAdmin,
    isCheckingRole,
    isRoleError,
    refetchRole,
  } = useAiModelsWorkspace(requestedWorkspaceId);

  const canManage =
    scope === "personal"
      ? Boolean(workspaceId)
      : Boolean(workspaceId) && !isRoleError && isAdmin;

  const configsQuery = useModelConfigs(workspaceId || undefined, "default");
  const { submitPatch } = usePatchModelConfig(workspaceId);
  const deleteMutation = useDeleteModelConfig(workspaceId);
  const testMutation = useTestModelConfig(workspaceId);

  const [formOpen, setFormOpen] = useState(false);
  const [editingConfig, setEditingConfig] = useState<ModelConfig | null>(null);
  const [configToDelete, setConfigToDelete] = useState<ModelConfig | null>(
    null,
  );
  const [togglingById, setTogglingById] = useState<Record<string, boolean>>({});
  const [testStateById, setTestStateById] = useState<
    Record<string, ModelConfigTestState>
  >({});

  useEffect(() => {
    setFormOpen(false);
    setEditingConfig(null);
    setConfigToDelete(null);
    setTogglingById({});
    setTestStateById({});
  }, [workspaceId, scope]);

  const scopedConfigs = useMemo(() => {
    const all = configsQuery.data?.configs ?? [];
    return all.filter((item) => item.scope === scope);
  }, [configsQuery.data?.configs, scope]);

  const effective = configsQuery.data?.effective ?? null;
  const queryErrorInfo = configsQuery.isError
    ? extractChatErrorInfo(configsQuery.error)
    : null;
  const isMasterKeyUnavailable =
    queryErrorInfo?.code === "CHAT_KEY_UNAVAILABLE";

  const openCreateDialog = () => {
    setEditingConfig(null);
    setFormOpen(true);
  };

  const openEditDialog = (config: ModelConfig) => {
    setEditingConfig(config);
    setFormOpen(true);
  };

  const handleToggleEnabled = async (
    config: ModelConfig,
    nextEnabled: boolean,
  ) => {
    setTogglingById((prev) => ({ ...prev, [config.configId]: true }));
    try {
      await submitPatch(config.configId, { enabled: nextEnabled });
      toast.success(
        nextEnabled
          ? t("settings:aiModels.toasts.enabled", {
              model: config.model,
              defaultValue: `Enabled "${config.model}"`,
            })
          : t("settings:aiModels.toasts.disabled", {
              model: config.model,
              defaultValue: `Disabled "${config.model}"`,
            }),
      );
    } catch (error) {
      toast.error(
        resolveChatErrorMessage(error, {
          fallbackKey: "settings:aiModels.toasts.toggleFailed",
          fallbackDefault: "Could not update model state.",
          t,
        }),
      );
    } finally {
      setTogglingById((prev) => {
        const next = { ...prev };
        delete next[config.configId];
        return next;
      });
    }
  };

  const handleTest = async (config: ModelConfig) => {
    setTestStateById((prev) => ({
      ...prev,
      [config.configId]: { status: "testing" },
    }));
    try {
      const result = await testMutation.mutateAsync(config.configId);
      setTestStateById((prev) => ({
        ...prev,
        [config.configId]: { status: "success", latencyMs: result.latencyMs },
      }));
    } catch (error) {
      const info = extractChatErrorInfo(error);
      setTestStateById((prev) => ({
        ...prev,
        [config.configId]: {
          status: "error",
          code: info.code,
          httpStatus: info.httpStatus,
          detailCode: info.detailCode,
          message: resolveChatErrorMessage(error, {
            fallbackKey: "settings:aiModels.toasts.testFailed",
            fallbackDefault: "Connectivity test failed.",
            t,
          }),
        },
      }));
    }
  };

  const handleConfirmDelete = async () => {
    if (!configToDelete) return;
    const target = configToDelete;
    try {
      await deleteMutation.mutateAsync(target.configId);
      toast.success(
        t("settings:aiModels.toasts.deleted", {
          model: target.model,
          defaultValue: `Deleted "${target.model}"`,
        }),
      );
      setConfigToDelete(null);
    } catch (error) {
      toast.error(
        resolveChatErrorMessage(error, {
          fallbackKey: "settings:aiModels.toasts.deleteFailed",
          fallbackDefault: "Could not delete model configuration.",
          t,
        }),
      );
    }
  };

  const displayWorkspaceLabel = workspaceName || workspaceId;

  const pageTitle =
    scope === "team"
      ? t("settings:aiModels.workspace.title", { defaultValue: "AI Models" })
      : t("settings:aiModels.personal.title", {
          defaultValue: "My AI Models",
        });

  const pageDescription =
    scope === "team"
      ? t("settings:aiModels.workspace.subtitle", {
          name: displayWorkspaceLabel,
          defaultValue: displayWorkspaceLabel
            ? `Configure default AI models shared across ${displayWorkspaceLabel}.`
            : "Configure default AI models shared across this workspace.",
        })
      : t("settings:aiModels.personal.subtitle", {
          defaultValue:
            "Use your own encrypted API key in the active workspace without exposing it to other members.",
        });

  const addButton =
    canManage && !configsQuery.isError ? (
      <Button
        type="button"
        size="sm"
        disabled={!workspaceId || (scope === "team" && isCheckingRole)}
        onClick={openCreateDialog}
      >
        <PlusIcon aria-hidden="true" />
        {t("settings:aiModels.actions.add", { defaultValue: "Add model" })}
      </Button>
    ) : undefined;

  if (!isWorkspaceLoading && isWorkspaceError) {
    return (
      <SettingsPage title={pageTitle} description={pageDescription}>
        <Alert variant="error" data-testid="ai-models-workspace-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>
            {t("settings:aiModels.errors.workspaceLoadTitle", {
              defaultValue: "Could not load active workspace",
            })}
          </AlertTitle>
          <AlertDescription className="space-y-2 text-xs text-destructive-foreground">
            <p>
              {t("settings:aiModels.errors.workspaceLoadDescription", {
                defaultValue:
                  "Failed to load your workspace context. Retry to configure AI models.",
              })}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={refetchWorkspace}
              >
                <RefreshCwIcon aria-hidden="true" />
                {t("settings:aiModels.actions.retry", {
                  defaultValue: "Retry",
                })}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </SettingsPage>
    );
  }

  if (!isWorkspaceLoading && !workspaceId) {
    return (
      <SettingsPage title={pageTitle} description={pageDescription}>
        <SettingsCard data-testid="ai-models-no-workspace">
          <SettingsEmpty
            icon={<Building2Icon />}
            title={t("settings:aiModels.noWorkspace.title", {
              defaultValue: "No active workspace selected",
            })}
            description={t("settings:aiModels.noWorkspace.description", {
              defaultValue:
                "Select or create a workspace before configuring AI models.",
            })}
          />
        </SettingsCard>
      </SettingsPage>
    );
  }

  const normalizedRequestedWorkspaceId = requestedWorkspaceId?.trim();

  return (
    <>
      <SettingsPage
        title={pageTitle}
        description={pageDescription}
        actions={addButton}
      >
        <div className="space-y-3">
          {/* Preserve explicit ?workspaceId= context when switching between Team and Personal tabs */}
          {normalizedRequestedWorkspaceId ? (
            <div
              data-testid="ai-models-scope-switcher"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/35 px-3.5 py-2 text-xs"
            >
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Building2Icon aria-hidden="true" className="size-3.5" />
                <span className="font-medium text-foreground">
                  {displayWorkspaceLabel}
                </span>
              </span>
              <nav
                aria-label={t("settings:aiModels.scopeSwitcher.ariaLabel", {
                  defaultValue: "Switch AI model scope",
                })}
                className="inline-flex items-center gap-1 rounded-lg bg-muted p-0.5"
              >
                <Link
                  to="/dashboard/settings/workspace/ai-models"
                  search={{ workspaceId: normalizedRequestedWorkspaceId }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    scope === "team"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("settings:aiModels.workspace.title", {
                    defaultValue: "AI Models",
                  })}
                </Link>
                <Link
                  to="/dashboard/settings/account/ai-models"
                  search={{ workspaceId: normalizedRequestedWorkspaceId }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    scope === "personal"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("settings:aiModels.personal.title", {
                    defaultValue: "My AI Models",
                  })}
                </Link>
              </nav>
            </div>
          ) : null}

          {scope === "personal" && displayWorkspaceLabel ? (
            <div
              data-testid="personal-active-workspace-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/35 px-4 py-2.5 text-xs"
            >
              <div className="flex items-center gap-2 text-muted-foreground">
                <Building2Icon aria-hidden="true" className="size-3.5" />
                <span>
                  {t("settings:aiModels.personal.activeWorkspaceLabel", {
                    defaultValue: "Applies to active workspace:",
                  })}
                </span>
                <span className="font-medium text-foreground">
                  {displayWorkspaceLabel}
                </span>
              </div>
              {effective ? (
                <Badge
                  variant={effective.source === "personal" ? "info" : "outline"}
                  size="sm"
                >
                  {effective.source === "personal"
                    ? t("settings:aiModels.effectiveSummary.personal", {
                        model: effective.model,
                        defaultValue: `Effective: Personal · ${effective.model}`,
                      })
                    : t("settings:aiModels.effectiveSummary.team", {
                        model: effective.model,
                        defaultValue: `Effective: Team default · ${effective.model}`,
                      })}
                </Badge>
              ) : (
                <Badge variant="secondary" size="sm">
                  {t("settings:aiModels.effectiveSummary.none", {
                    defaultValue: "No active default model",
                  })}
                </Badge>
              )}
            </div>
          ) : null}

          <Alert variant="info" data-testid="model-priority-notice">
            <InfoIcon aria-hidden="true" />
            <AlertTitle>
              {t("settings:aiModels.priorityRule.title", {
                defaultValue: "Model priority & isolation rule",
              })}
            </AlertTitle>
            <AlertDescription className="text-xs">
              {t("settings:aiModels.priorityRule.description", {
                defaultValue:
                  "Enabled personal config > Workspace default config. When your personal model fails, Enoia reports the error directly and never silently falls back to team quota.",
              })}
            </AlertDescription>
          </Alert>

          {scope === "team" && isRoleError ? (
            <Alert variant="error" data-testid="ai-models-role-error">
              <AlertTriangleIcon aria-hidden="true" />
              <AlertTitle>
                {t("settings:aiModels.errors.roleCheckTitle", {
                  defaultValue: "Could not verify workspace permissions",
                })}
              </AlertTitle>
              <AlertDescription className="space-y-2 text-xs text-destructive-foreground">
                <p>
                  {t("settings:aiModels.errors.roleCheckDescription", {
                    defaultValue:
                      "Unable to confirm whether you can edit workspace default models. Retry to check permissions.",
                  })}
                </p>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void refetchRole()}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("settings:aiModels.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : scope === "team" &&
            !isWorkspaceLoading &&
            !isCheckingRole &&
            !isAdmin ? (
            <Alert
              variant="warning"
              data-testid="workspace-models-readonly-notice"
            >
              <LockIcon aria-hidden="true" />
              <AlertTitle>
                {t("settings:aiModels.readOnlyNotice.title", {
                  defaultValue: "Read-only workspace model settings",
                })}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {t("settings:aiModels.readOnlyNotice.description", {
                  defaultValue:
                    "Only workspace admins and owners can add, edit, test, or remove workspace default models. You can still configure a personal override under My AI Models.",
                })}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <SettingsSection
          title={
            scope === "team"
              ? t("settings:aiModels.workspace.sectionTitle", {
                  defaultValue: "Workspace default models",
                })
              : t("settings:aiModels.personal.sectionTitle", {
                  defaultValue: "Personal model overrides",
                })
          }
          description={
            scope === "team"
              ? t("settings:aiModels.workspace.sectionDescription", {
                  defaultValue:
                    "Shared model configurations used when a member does not have an enabled personal override.",
                })
              : t("settings:aiModels.personal.sectionDescription", {
                  defaultValue:
                    "Visible and usable only by you inside this workspace.",
                })
          }
        >
          {configsQuery.isError ? (
            isMasterKeyUnavailable ? (
              <Alert variant="error" data-testid="master-key-unavailable-alert">
                <ShieldAlertIcon aria-hidden="true" />
                <AlertTitle>
                  {t("settings:aiModels.errors.masterKeyTitle", {
                    defaultValue: "Model encryption key unavailable",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-xs text-destructive-foreground">
                  <p>
                    {t("settings:aiModels.errors.masterKeyDescription", {
                      defaultValue:
                        "The server cannot encrypt or decrypt API keys until an administrator configures ENOIA_CHAT_MASTER_KEY.",
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void configsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("settings:aiModels.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : (
              <SettingsCard>
                <div
                  role="alert"
                  data-testid="ai-models-load-error"
                  className="flex flex-col items-start gap-3 px-4 py-5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-2.5 text-sm text-destructive-foreground">
                    <AlertTriangleIcon
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span>
                      {resolveChatErrorMessage(configsQuery.error, {
                        fallbackKey: "settings:aiModels.errors.loadFailed",
                        fallbackDefault:
                          "Could not load AI model configurations.",
                        t,
                      })}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void configsQuery.refetch()}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("settings:aiModels.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                </div>
              </SettingsCard>
            )
          ) : (
            <SettingsCard>
              {isWorkspaceLoading || configsQuery.isPending ? (
                <SettingsRowsSkeleton rows={2} withDescription />
              ) : scopedConfigs.length === 0 ? (
                <SettingsEmpty
                  icon={<CpuIcon />}
                  title={
                    scope === "team"
                      ? t("settings:aiModels.workspace.emptyTitle", {
                          defaultValue: "No workspace AI models configured",
                        })
                      : t("settings:aiModels.personal.emptyTitle", {
                          defaultValue: "No personal AI models configured",
                        })
                  }
                  description={
                    scope === "team"
                      ? t("settings:aiModels.workspace.emptyDescription", {
                          defaultValue:
                            "Add an OpenAI-compatible or Anthropic model so workspace members can use Enoia Chat.",
                        })
                      : t("settings:aiModels.personal.emptyDescription", {
                          defaultValue:
                            "Add your own API key to override the workspace default model.",
                        })
                  }
                  action={addButton}
                />
              ) : (
                scopedConfigs.map((config) => (
                  <ModelConfigRow
                    key={config.configId}
                    config={config}
                    isEffective={effective?.configId === config.configId}
                    canManage={canManage}
                    isToggling={Boolean(togglingById[config.configId])}
                    testState={
                      testStateById[config.configId] ?? { status: "idle" }
                    }
                    onToggleEnabled={handleToggleEnabled}
                    onTest={handleTest}
                    onEdit={openEditDialog}
                    onRequestDelete={setConfigToDelete}
                  />
                ))
              )}
            </SettingsCard>
          )}

          <SettingsNote icon={LockIcon}>
            {t("settings:aiModels.securityNote", {
              defaultValue:
                "API keys are encrypted on the server with AES-256-GCM and masked in all API responses. Plaintext keys are never stored in browser storage.",
            })}
          </SettingsNote>
        </SettingsSection>
      </SettingsPage>

      {workspaceId ? (
        <ModelConfigFormDialog
          workspaceId={workspaceId}
          scope={scope}
          open={formOpen}
          editingConfig={editingConfig}
          onOpenChange={(nextOpen) => {
            setFormOpen(nextOpen);
            if (!nextOpen) {
              setEditingConfig(null);
            }
          }}
        />
      ) : null}

      <AlertDialog
        open={Boolean(configToDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteMutation.isPending) {
            setConfigToDelete(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings:aiModels.deleteDialog.title", {
                defaultValue: "Delete AI model configuration?",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings:aiModels.deleteDialog.description", {
                model: configToDelete?.model ?? "",
                defaultValue: `This permanently deletes "${configToDelete?.model ?? ""}" and its encrypted API key.`,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleteMutation.isPending}
              onClick={() => setConfigToDelete(null)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              loading={deleteMutation.isPending}
              disabled={deleteMutation.isPending}
              onClick={handleConfirmDelete}
            >
              {t("settings:aiModels.actions.confirmDelete", {
                defaultValue: "Delete model",
              })}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
