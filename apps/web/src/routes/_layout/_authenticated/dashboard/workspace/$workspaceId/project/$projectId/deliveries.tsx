import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import ProjectLayout from "@/components/common/project-layout";
import PageTitle from "@/components/page-title";
import { V2DeliveriesPage } from "@/components/v2/v2-deliveries-page";

type ProjectDeliveriesSearch = {
  taskId?: string;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/project/$projectId/deliveries",
)({
  validateSearch: (
    search: Record<string, unknown>,
  ): ProjectDeliveriesSearch => ({
    taskId: typeof search.taskId === "string" ? search.taskId : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId, projectId } = Route.useParams();
  const { taskId } = Route.useSearch();

  return (
    <ProjectLayout
      workspaceId={workspaceId}
      projectId={projectId}
      showViewSwitcher={false}
    >
      <PageTitle
        title={t("workspace:v2.projectNav.deliveries", {
          defaultValue: "Project Deliveries",
        })}
      />
      <V2DeliveriesPage
        key={`${workspaceId}:${projectId}`}
        workspaceId={workspaceId}
        fixedProjectId={projectId}
        initialTaskId={taskId}
      />
    </ProjectLayout>
  );
}
