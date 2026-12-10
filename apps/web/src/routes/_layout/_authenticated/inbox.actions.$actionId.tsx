import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import PageTitle from "@/components/page-title";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resolveV2ErrorMessage } from "@/components/v2/v2-formatters";
import { getV2ActionDetail } from "@/fetchers/v2";
import { V2ApiError } from "@/fetchers/v2/v2-http";
import useActiveWorkspace from "@/hooks/queries/workspace/use-active-workspace";
import useGetWorkspaces from "@/hooks/queries/workspace/use-get-workspaces";

export const Route = createFileRoute(
  "/_layout/_authenticated/inbox/actions/$actionId",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { actionId } = Route.useParams();
  return <InboxActionRedirectResolver actionId={actionId} />;
}

export function InboxActionRedirectResolver({
  actionId,
}: {
  actionId: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: activeWorkspace } = useActiveWorkspace();
  const {
    data: workspaces,
    isLoading: listLoading,
    isError: listError,
    error: listErrorValue,
  } = useGetWorkspaces();
  const [notFound, setNotFound] = useState(false);
  const [probeError, setProbeError] = useState<unknown>(null);
  const [retryTick, setRetryTick] = useState(0);

  const activeWorkspaceId = activeWorkspace?.id;
  const workspaceIdsKey = (workspaces ?? []).map((ws) => ws.id).join(",");

  useEffect(() => {
    setNotFound(false);
    setProbeError(null);

    if (listLoading || listError) return;

    const candidates: string[] = [];
    if (activeWorkspaceId) candidates.push(activeWorkspaceId);
    for (const id of workspaceIdsKey ? workspaceIdsKey.split(",") : []) {
      if (id && !candidates.includes(id)) {
        candidates.push(id);
      }
    }

    if (candidates.length === 0) {
      setNotFound(true);
      return;
    }

    let cancelled = false;
    void (async () => {
      for (const workspaceId of candidates) {
        try {
          await getV2ActionDetail(workspaceId, actionId);
          if (cancelled) return;
          void navigate({
            to: "/dashboard/workspace/$workspaceId/actions/$actionId",
            params: { workspaceId, actionId },
            replace: true,
          });
          return;
        } catch (error) {
          if (cancelled) return;
          // Continue checking other workspaces ONLY on explicit 403/404.
          // Abort immediately on network or 5xx errors instead of redirecting blindly.
          if (
            error instanceof V2ApiError &&
            (error.status === 403 || error.status === 404)
          ) {
            continue;
          }
          setProbeError(error ?? new Error("Request failed"));
          return;
        }
      }
      if (!cancelled) {
        setNotFound(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    actionId,
    activeWorkspaceId,
    workspaceIdsKey,
    listLoading,
    listError,
    retryTick,
    navigate,
  ]);

  const activeError = listError ? listErrorValue : probeError;

  const handleRetry = () => {
    if (listError) {
      window.location.reload();
    } else {
      setRetryTick((prev) => prev + 1);
    }
  };

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center p-6">
      <PageTitle
        title={t("workspace:v2.actions.pageTitle", {
          defaultValue: "Action approval",
        })}
      />
      {activeError ? (
        <div
          className="max-w-md space-y-3"
          data-testid="v2-inbox-redirect-error"
        >
          <Alert variant="error">
            <AlertTitle className="text-xs">
              {t("workspace:v2.actions.resolveErrorTitle", {
                defaultValue: "Could not open pending action",
              })}
            </AlertTitle>
            <AlertDescription className="text-xs">
              {resolveV2ErrorMessage(
                activeError,
                "workspace:v2.actions.resolveErrorBody",
                "Failed to verify this pending action due to a server or network error.",
                t,
              )}
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="v2-inbox-redirect-retry-btn"
              onClick={handleRetry}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3.5" />
              {t("common:error.tryAgain")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/dashboard" })}
            >
              {t("workspace:v2.actions.backToInbox", {
                defaultValue: "Back to decisions",
              })}
            </Button>
          </div>
        </div>
      ) : notFound ? (
        <div
          className="max-w-md space-y-3"
          data-testid="v2-inbox-redirect-not-found"
        >
          <Alert variant="error">
            <AlertTitle className="text-xs">
              {t("workspace:v2.actions.loadFailedTitle", {
                defaultValue: "Could not load action detail",
              })}
            </AlertTitle>
            <AlertDescription className="text-xs">
              {t("workspace:v2.actions.loadFailedBody", {
                defaultValue:
                  "This pending action was not found or you do not have access.",
              })}
            </AlertDescription>
          </Alert>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/dashboard" })}
          >
            {t("workspace:v2.actions.backToInbox", {
              defaultValue: "Back to decisions",
            })}
          </Button>
        </div>
      ) : (
        <div
          data-testid="v2-inbox-redirect-loading"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner className="size-4" />
          <span>{t("common:empty.loading")}</span>
        </div>
      )}
    </div>
  );
}
