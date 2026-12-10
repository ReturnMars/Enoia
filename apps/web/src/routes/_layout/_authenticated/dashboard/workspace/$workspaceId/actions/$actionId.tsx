import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2ActionDetailPage } from "@/components/v2/v2-action-detail-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/actions/$actionId",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId, actionId } = Route.useParams();
  const title = t("workspace:v2.actions.pageTitle", {
    defaultValue: "Action approval",
  });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <div className="h-full overflow-y-auto">
          <V2ActionDetailPage workspaceId={workspaceId} actionId={actionId} />
        </div>
      </WorkspaceLayout>
    </>
  );
}
