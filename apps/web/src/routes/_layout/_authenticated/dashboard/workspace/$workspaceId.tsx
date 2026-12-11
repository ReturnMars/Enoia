import { createFileRoute, Outlet } from "@tanstack/react-router";
import { EnoiaChatDock } from "@/components/chat/enoia-chat-dock";
import Layout from "@/components/common/layout";
import WorkspaceArchived from "@/components/common/workspace-archived";
import useWorkspaceArchived from "@/hooks/queries/workspace/use-workspace-archived";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/workspace/$workspaceId",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { workspaceId } = Route.useParams();
  const isArchived = useWorkspaceArchived(workspaceId);

  if (isArchived) return <WorkspaceArchived />;

  return (
    <Layout rightPanel={<EnoiaChatDock workspaceId={workspaceId} />}>
      <Outlet />
    </Layout>
  );
}
