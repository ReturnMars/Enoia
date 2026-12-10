import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import ProjectLayout from "@/components/common/project-layout";
import PageTitle from "@/components/page-title";
import { V2ProjectWorkflowPage } from "@/components/v2/v2-project-workflow-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/project/$projectId/workflow",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId, projectId } = Route.useParams();

  return (
    <ProjectLayout
      workspaceId={workspaceId}
      projectId={projectId}
      showViewSwitcher={false}
    >
      <PageTitle
        title={t("workspace:v2.projectWorkflow.title", {
          defaultValue: "Project Workflow",
        })}
      />
      <div className="h-full overflow-y-auto">
        <V2ProjectWorkflowPage
          key={`${workspaceId}:${projectId}`}
          workspaceId={workspaceId}
          projectId={projectId}
        />
      </div>
    </ProjectLayout>
  );
}
