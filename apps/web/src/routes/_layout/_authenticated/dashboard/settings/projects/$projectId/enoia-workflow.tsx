import { createFileRoute } from "@tanstack/react-router";
import {
  EnoiaWorkflowSettingsPage,
  type EnoiaWorkflowTab,
} from "@/components/settings/enoia-workflow/enoia-workflow-settings-page";

type EnoiaWorkflowSearch = {
  tab?: EnoiaWorkflowTab;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/settings/projects/$projectId/enoia-workflow",
)({
  validateSearch: (search: Record<string, unknown>): EnoiaWorkflowSearch => ({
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
    <EnoiaWorkflowSettingsPage
      key={projectId}
      projectId={projectId}
      initialTab={tab ?? "workflow"}
    />
  );
}
