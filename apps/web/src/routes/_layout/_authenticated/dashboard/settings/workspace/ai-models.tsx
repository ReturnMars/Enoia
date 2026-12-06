import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import PageTitle from "@/components/page-title";
import { AiModelSettingsPanel } from "@/components/settings/ai-models/ai-model-settings-panel";

type AiModelsSearch = {
  workspaceId?: string;
};

export const Route = createFileRoute(
  "/_layout/_authenticated/dashboard/settings/workspace/ai-models",
)({
  validateSearch: (search: Record<string, unknown>): AiModelsSearch => ({
    workspaceId:
      typeof search.workspaceId === "string" && search.workspaceId.trim()
        ? search.workspaceId.trim()
        : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { workspaceId } = Route.useSearch();

  return (
    <>
      <PageTitle
        title={t("settings:aiModels.workspace.pageTitle", {
          defaultValue: "AI Models",
        })}
      />
      <AiModelSettingsPanel scope="team" requestedWorkspaceId={workspaceId} />
    </>
  );
}
