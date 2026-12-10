import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2DeliveriesPage } from "@/components/v2/v2-deliveries-page";

type DeliveriesSearch = {
  taskId?: string;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/deliveries",
)({
  validateSearch: (search: Record<string, unknown>): DeliveriesSearch => ({
    taskId: typeof search.taskId === "string" ? search.taskId : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();
  const { taskId } = Route.useSearch();
  const title = t("navigation:sidebar.deliveries", {
    defaultValue: "My Deliveries",
  });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <V2DeliveriesPage
          key={workspaceId}
          workspaceId={workspaceId}
          initialTaskId={taskId}
        />
      </WorkspaceLayout>
    </>
  );
}
