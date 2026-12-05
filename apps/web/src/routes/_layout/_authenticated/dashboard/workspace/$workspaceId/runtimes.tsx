import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { RuntimesPage } from "@/components/runtime/runtimes-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/runtimes",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();

  return (
    <>
      <PageTitle title={t("workspace:runtimes.pageTitle")} />
      <WorkspaceLayout title={t("workspace:runtimes.pageTitle")}>
        <RuntimesPage key={workspaceId} workspaceId={workspaceId} />
      </WorkspaceLayout>
    </>
  );
}
