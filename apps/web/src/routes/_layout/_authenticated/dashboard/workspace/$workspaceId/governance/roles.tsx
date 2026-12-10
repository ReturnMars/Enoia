import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2RolesGovernancePage } from "@/components/v2/v2-roles-governance-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/governance/roles",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();
  const title = t("navigation:sidebar.roles", { defaultValue: "Roles" });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <div className="h-full overflow-y-auto">
          <V2RolesGovernancePage key={workspaceId} workspaceId={workspaceId} />
        </div>
      </WorkspaceLayout>
    </>
  );
}
