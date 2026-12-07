import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceRoleTemplatesPage } from "@/components/settings/orbyt-workflow/workspace-role-templates-page";

type WorkspaceRoleTemplatesSearch = {
  workspaceId?: string;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/settings/workspace/role-templates",
)({
  validateSearch: (
    search: Record<string, unknown>,
  ): WorkspaceRoleTemplatesSearch => ({
    workspaceId:
      typeof search.workspaceId === "string" && search.workspaceId.trim()
        ? search.workspaceId.trim()
        : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { workspaceId } = Route.useSearch();
  return <WorkspaceRoleTemplatesPage requestedWorkspaceId={workspaceId} />;
}
