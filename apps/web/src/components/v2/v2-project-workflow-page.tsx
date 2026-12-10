import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  WorkflowIcon,
} from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useV2ProjectInspect,
  useV2WorkflowDetail,
  useV2Workflows,
} from "@/hooks/queries/v2";
import {
  formatTimestamp,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";
import { V2WorkflowGraphStrip } from "./v2-workflow-graph-strip";

type V2ProjectWorkflowPageProps = {
  workspaceId: string;
  projectId: string;
};

export function V2ProjectWorkflowPage({
  workspaceId,
  projectId,
}: V2ProjectWorkflowPageProps) {
  const { t } = useTranslation();
  const inspectQuery = useV2ProjectInspect(workspaceId, projectId);
  const workflowsQuery = useV2Workflows(workspaceId);

  const defaultKey = inspectQuery.data?.row?.defaultWorkflowKey ?? null;

  // Strictly match the project's defaultWorkflowKey; never fall back to an unrelated workflow.
  const pinnedSummary = useMemo(() => {
    if (!defaultKey) return null;
    const all = workflowsQuery.data?.workflows ?? [];
    return all.find((wf) => wf.workflowKey === defaultKey) ?? null;
  }, [workflowsQuery.data?.workflows, defaultKey]);

  const detailQuery = useV2WorkflowDetail(workspaceId, pinnedSummary?.id);
  const workflow = detailQuery.data?.workflow ?? null;

  const listError = inspectQuery.isError
    ? inspectQuery.error
    : workflowsQuery.isError
      ? workflowsQuery.error
      : null;

  return (
    <div
      data-testid="v2-project-workflow-page"
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
    >
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold text-foreground">
            {t("workspace:v2.projectWorkflow.title", {
              defaultValue: "Project delivery workflow",
            })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.projectWorkflow.subtitle", {
              defaultValue:
                "Every delivery instance pins the published workflow version at confirmation time with head/tail human gates.",
            })}
          </p>
        </div>

        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/dashboard/workspace/$workspaceId/libraries/process"
              params={{ workspaceId }}
            />
          }
        >
          <WorkflowIcon aria-hidden="true" className="size-3.5" />
          {t("workspace:v2.projectWorkflow.openProcessLibrary", {
            defaultValue: "Open Process Library",
          })}
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </Button>
      </header>

      {listError ? (
        <Alert variant="error" data-testid="v2-project-workflow-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {resolveV2ErrorMessage(
                listError,
                "workspace:v2.projectWorkflow.loadFailed",
                "Could not load project delivery workflow.",
                t,
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                void inspectQuery.refetch();
                void workflowsQuery.refetch();
              }}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : inspectQuery.isPending || workflowsQuery.isPending ? (
        <Skeleton
          data-testid="v2-project-workflow-loading"
          className="h-44 w-full"
        />
      ) : !pinnedSummary ? (
        <div
          data-testid="v2-project-workflow-empty"
          className="rounded-xl border border-dashed border-border p-6 text-xs text-muted-foreground"
        >
          {t("workspace:v2.projectWorkflow.empty", {
            defaultValue:
              "No published workflow matched this project's default workflow key.",
          })}
          {defaultKey ? (
            <span className="ms-1.5 font-mono text-foreground">
              ({defaultKey})
            </span>
          ) : null}
        </div>
      ) : detailQuery.isError ? (
        <Alert variant="error" data-testid="v2-project-workflow-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {resolveV2ErrorMessage(
                detailQuery.error,
                "workspace:v2.projectWorkflow.loadFailed",
                "Could not load project delivery workflow.",
                t,
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void detailQuery.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : detailQuery.isPending || !workflow ? (
        <Skeleton
          data-testid="v2-project-workflow-loading"
          className="h-44 w-full"
        />
      ) : (
        <section className="space-y-4 rounded-xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="info" size="sm" className="font-mono">
                {workflow.workflowKey} v{workflow.version}
              </Badge>
              <Badge variant="outline" size="sm" className="font-mono">
                schema v{workflow.schemaVersion}
              </Badge>
              <span className="font-mono text-xs text-muted-foreground">
                digest {shortSha256(workflow.digest)}
              </span>
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              {formatTimestamp(workflow.createdAt)}
            </span>
          </div>

          <V2WorkflowGraphStrip
            nodes={workflow.graph.nodes}
            edges={workflow.graph.edges}
          />

          <div className="space-y-2 border-t border-border pt-4">
            <h2 className="text-xs font-semibold text-foreground">
              {t("workspace:v2.projectWorkflow.nodeDetailsTitle", {
                defaultValue: "Node contracts & gates",
              })}
            </h2>
            <ul className="space-y-2">
              {workflow.graph.nodes.map((node) => (
                <li
                  key={node.key}
                  className="space-y-1.5 rounded-lg border border-border bg-background/70 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-foreground">
                      {node.key}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {node.entryGates.map((g, idx) => (
                        <Badge key={`in-${idx}`} variant="outline" size="sm">
                          entry:{g.kind}
                        </Badge>
                      ))}
                      {node.exitGates.map((g, idx) => (
                        <Badge key={`out-${idx}`} variant="secondary" size="sm">
                          exit:{g.kind}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                    <span>
                      inputs:{" "}
                      {node.inputs
                        .map((p) => `${p.key}:${p.artifactKind}`)
                        .join(", ") || "—"}
                    </span>
                    <span>
                      outputs:{" "}
                      {node.outputs
                        .map((p) => `${p.key}:${p.artifactKind}`)
                        .join(", ") || "—"}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
