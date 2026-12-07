import { useParams } from "@tanstack/react-router";
import { FileCode2Icon, LockIcon, WorkflowIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import PageTitle from "@/components/page-title";
import { SettingsNote } from "@/components/settings/settings-note";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsRowsSkeleton } from "@/components/settings/settings-rows-skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isWorkspaceManagerRole } from "@/hooks/queries/chat/use-ai-models-workspace";
import useGetProject from "@/hooks/queries/project/use-get-project";
import useActiveWorkspace from "@/hooks/queries/workspace/use-active-workspace";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { RoleTemplateManager } from "./role-template-manager";
import { WorkflowRulesPanel } from "./workflow-rules-panel";

export type OrbytWorkflowTab = "workflow" | "templates";

export function OrbytWorkflowSettingsPage({
  projectId: explicitProjectId,
  initialTab = "workflow",
}: {
  projectId?: string;
  initialTab?: OrbytWorkflowTab;
} = {}) {
  const { t } = useTranslation();
  const { projectId: routeProjectId } = useParams({ strict: false });
  const projectId = explicitProjectId ?? routeProjectId ?? "";

  const { data: workspace, isLoading: isWorkspaceLoading } =
    useActiveWorkspace();
  const workspaceId = workspace?.id ?? "";
  const { data: project } = useGetProject({ id: projectId, workspaceId });

  const { canUpdateProjects, role } = useWorkspacePermission();
  const canEdit = canUpdateProjects() || isWorkspaceManagerRole(role);

  const [activeTab, setActiveTab] = useState<OrbytWorkflowTab>(initialTab);

  return (
    <>
      <PageTitle
        title={t("settings:orbytWorkflow.pageTitle", {
          defaultValue: "Orbyt Workflow & Role Templates",
        })}
      />
      <SettingsPage
        title={t("settings:orbytWorkflow.title", {
          defaultValue: "Orbyt Workflow & Role Templates",
        })}
        description={
          project?.name
            ? t("settings:orbytWorkflow.subtitleWithProject", {
                name: project.name,
                defaultValue: `Configure workflow presets, human approval gates, dependency locks, and role template overrides for ${project.name}.`,
              })
            : t("settings:orbytWorkflow.subtitle", {
                defaultValue:
                  "Configure workflow presets, human approval gates, dependency locks, and role template overrides for this project.",
              })
        }
      >
        {!canEdit ? (
          <SettingsNote icon={LockIcon}>
            {t("settings:orbytWorkflow.readOnlyNote", {
              defaultValue:
                "You have read-only access to this project's Orbyt workflow and role templates. Ask a workspace owner, admin, or project manager to update them.",
            })}
          </SettingsNote>
        ) : null}

        {isWorkspaceLoading ? (
          <SettingsRowsSkeleton rows={5} />
        ) : (
          <Tabs
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as OrbytWorkflowTab)}
          >
            <div className="border-b border-border">
              <TabsList
                variant="underline"
                className="w-full justify-start sm:w-fit"
              >
                <TabsTrigger
                  value="workflow"
                  data-testid="orbyt-workflow-tab-rules"
                  className="grow-0"
                >
                  <WorkflowIcon aria-hidden="true" className="size-4" />
                  <span>
                    {t("settings:orbytWorkflow.tabs.workflow", {
                      defaultValue: "Workflow & Approval Gates",
                    })}
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="templates"
                  data-testid="orbyt-workflow-tab-templates"
                  className="grow-0"
                >
                  <FileCode2Icon aria-hidden="true" className="size-4" />
                  <span>
                    {t("settings:orbytWorkflow.tabs.templates", {
                      defaultValue: "Role Templates",
                    })}
                  </span>
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="workflow" className="pt-6">
              <WorkflowRulesPanel
                key={`${workspaceId}:${projectId}`}
                workspaceId={workspaceId}
                projectId={projectId}
                canEdit={canEdit}
              />
            </TabsContent>

            <TabsContent value="templates" className="pt-6">
              <RoleTemplateManager
                key={`project:${workspaceId}:${projectId}`}
                scope="project"
                workspaceId={workspaceId}
                projectId={projectId}
                canEdit={canEdit}
              />
            </TabsContent>
          </Tabs>
        )}
      </SettingsPage>
    </>
  );
}
