import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { TrialExpiredCallout } from "@/components/billing/trial-expired-callout";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2DecisionsInboxPage } from "@/components/v2/v2-decisions-inbox-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();
  const title = t("navigation:sidebar.decisions", {
    defaultValue: "Decisions",
  });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <div className="h-full overflow-y-auto">
          <TrialExpiredCallout workspaceId={workspaceId} className="m-4" />
          <V2DecisionsInboxPage workspaceId={workspaceId} />
        </div>
      </WorkspaceLayout>
    </>
  );
}
