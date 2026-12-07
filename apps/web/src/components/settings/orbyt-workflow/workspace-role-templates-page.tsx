import { AlertTriangleIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import PageTitle from "@/components/page-title";
import { SettingsNote } from "@/components/settings/settings-note";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsRowsSkeleton } from "@/components/settings/settings-rows-skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAiModelsWorkspace } from "@/hooks/queries/chat/use-ai-models-workspace";
import { RoleTemplateManager } from "./role-template-manager";

export function WorkspaceRoleTemplatesPage({
  requestedWorkspaceId,
}: {
  requestedWorkspaceId?: string;
} = {}) {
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

  const canEdit = Boolean(workspaceId) && !isRoleError && isAdmin;

  return (
    <>
      <PageTitle
        title={t("settings:roleTemplates.workspace.pageTitle", {
          defaultValue: "Role Templates",
        })}
      />
      <SettingsPage
        title={t("settings:roleTemplates.workspace.title", {
          defaultValue: "Workspace Role Templates",
        })}
        description={
          workspaceName
            ? t("settings:roleTemplates.workspace.subtitleWithWorkspace", {
                name: workspaceName,
                defaultValue: `Define workspace-level role contract overrides for ${workspaceName}. Projects inherit these templates unless overridden per project.`,
              })
            : t("settings:roleTemplates.workspace.subtitle", {
                defaultValue:
                  "Define workspace-level role contract overrides inherited by all projects unless overridden per project.",
              })
        }
      >
        {!isWorkspaceLoading && !isCheckingRole && !canEdit && !isRoleError ? (
          <SettingsNote icon={LockIcon}>
            {t("settings:roleTemplates.workspace.readOnlyNote", {
              defaultValue:
                "Only workspace owners and admins can edit workspace-level role templates. You have read-only access.",
            })}
          </SettingsNote>
        ) : null}

        {isWorkspaceLoading || isCheckingRole ? (
          <SettingsRowsSkeleton rows={5} />
        ) : isWorkspaceError ? (
          <Alert variant="error">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle className="text-xs">
              {t("settings:roleTemplates.workspace.loadWorkspaceErrorTitle", {
                defaultValue: "Could not resolve active workspace",
              })}
            </AlertTitle>
            <AlertDescription className="text-xs">
              <div className="pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={refetchWorkspace}
                >
                  <RefreshCwIcon aria-hidden="true" className="size-3" />
                  {t("settings:roleTemplates.actions.retry", {
                    defaultValue: "Retry",
                  })}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : (
          <>
            {isRoleError ? (
              <Alert variant="warning">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    {t("settings:roleTemplates.workspace.roleCheckError", {
                      defaultValue:
                        "Could not verify your workspace role. Editing is disabled until your role is confirmed.",
                    })}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void refetchRole()}
                  >
                    <RefreshCwIcon aria-hidden="true" className="size-3" />
                    {t("settings:roleTemplates.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            <RoleTemplateManager
              key={`workspace:${workspaceId}`}
              scope="workspace"
              workspaceId={workspaceId}
              canEdit={canEdit}
            />
          </>
        )}
      </SettingsPage>
    </>
  );
}
