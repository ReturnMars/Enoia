import { createFileRoute } from "@tanstack/react-router";
import {
  OrbytWorkflowSettingsPage,
  type OrbytWorkflowTab,
} from "@/components/settings/orbyt-workflow/orbyt-workflow-settings-page";

type OrbytWorkflowSearch = {
  tab?: OrbytWorkflowTab;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/settings/projects/$projectId/orbyt-workflow",
)({
  validateSearch: (search: Record<string, unknown>): OrbytWorkflowSearch => ({
    tab:
      search.tab === "workflow" || search.tab === "templates"
        ? search.tab
        : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { projectId } = Route.useParams();
  const { tab } = Route.useSearch();

  return (
    <OrbytWorkflowSettingsPage
      key={projectId}
      projectId={projectId}
      initialTab={tab ?? "workflow"}
    />
  );
}
