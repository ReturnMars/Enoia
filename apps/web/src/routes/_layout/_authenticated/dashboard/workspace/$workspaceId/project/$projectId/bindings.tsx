import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import ProjectLayout from "@/components/common/project-layout";
import PageTitle from "@/components/page-title";
import { V2ProjectBindingsPage } from "@/components/v2/v2-project-bindings-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId/project/$projectId/bindings",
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
        title={t("workspace:v2.bindings.title", {
          defaultValue: "Roles & Libraries",
        })}
      />
      <div className="h-full overflow-y-auto">
        <V2ProjectBindingsPage
          key={`${workspaceId}:${projectId}`}
          workspaceId={workspaceId}
          projectId={projectId}
        />
      </div>
    </ProjectLayout>
  );
}
