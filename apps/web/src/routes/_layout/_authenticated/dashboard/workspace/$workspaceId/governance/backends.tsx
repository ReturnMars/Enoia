import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2BackendsGovernancePage } from "@/components/v2/v2-backends-governance-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/governance/backends",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();
  const title = t("navigation:sidebar.backends", {
    defaultValue: "Backends & Models",
  });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <div className="h-full overflow-y-auto">
          <V2BackendsGovernancePage
            key={workspaceId}
            workspaceId={workspaceId}
          />
        </div>
      </WorkspaceLayout>
    </>
  );
}
