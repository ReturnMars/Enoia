import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import WorkspaceLayout from "@/components/common/workspace-layout";
import PageTitle from "@/components/page-title";
import { V2LibrariesWorkbenchPage } from "@/components/v2/v2-libraries-workbench-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/libraries/standard",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useParams();
  const title = t("navigation:sidebar.standardLibrary", {
    defaultValue: "Standards Library",
  });

  return (
    <>
      <PageTitle title={title} />
      <WorkspaceLayout title={title}>
        <V2LibrariesWorkbenchPage
          key={`${workspaceId}:standard`}
          workspaceId={workspaceId}
          libraryKind="standard"
        />
      </WorkspaceLayout>
    </>
  );
}
