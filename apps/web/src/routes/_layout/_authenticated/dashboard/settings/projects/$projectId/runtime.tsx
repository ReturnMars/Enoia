import { createFileRoute } from "@tanstack/react-router";
import { ProjectRuntimeBindingPage } from "@/components/settings/project-runtime/project-runtime-binding-page";

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/settings/projects/$projectId/runtime",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { projectId } = Route.useParams();
  return <ProjectRuntimeBindingPage key={projectId} projectId={projectId} />;
}
