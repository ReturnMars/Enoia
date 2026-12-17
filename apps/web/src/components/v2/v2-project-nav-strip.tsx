import { QueryClientContext } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  KanbanSquareIcon,
  Link2Icon,
  PackageCheckIcon,
  WorkflowIcon,
} from "lucide-react";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { useV2ProjectInspect } from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";

type V2ProjectNavStripProps = {
  workspaceId: string;
  projectId: string;
};

function V2ProjectNavStripInner({
  workspaceId,
  projectId,
}: V2ProjectNavStripProps) {
  const { t } = useTranslation();
  const pathname = useLocation({
    select: (loc) => loc.pathname.replace(/\/+$/, ""),
  });
  const inspectQuery = useV2ProjectInspect(workspaceId, projectId);

  if (inspectQuery.data?.writerMode !== "v2") {
    return null;
  }

  const base = `/dashboard/workspace/${workspaceId}/project/${projectId}`;
  const tabs = [
    {
      id: "deliveries",
      label: t("workspace:v2.projectNav.deliveries", {
        defaultValue: "Deliveries",
      }),
      icon: PackageCheckIcon,
      to: "/dashboard/workspace/$workspaceId/project/$projectId/deliveries" as const,
      active: pathname === `${base}/deliveries`,
    },
    {
      id: "workflow",
      label: t("workspace:v2.projectNav.workflow", {
        defaultValue: "Workflow",
      }),
      icon: WorkflowIcon,
      to: "/dashboard/workspace/$workspaceId/project/$projectId/workflow" as const,
      active: pathname === `${base}/workflow`,
    },
    {
      id: "bindings",
      label: t("workspace:v2.projectNav.bindings", {
        defaultValue: "Roles & Libraries",
      }),
      icon: Link2Icon,
      to: "/dashboard/workspace/$workspaceId/project/$projectId/bindings" as const,
      active: pathname === `${base}/bindings`,
    },
    {
      id: "board",
      label: t("workspace:v2.projectNav.board", {
        defaultValue: "Board",
      }),
      icon: KanbanSquareIcon,
      to: "/dashboard/workspace/$workspaceId/project/$projectId/board" as const,
      active:
        pathname === `${base}/board` ||
        pathname === `${base}/backlog` ||
        pathname === `${base}/calendar`,
    },
  ];

  return (
    <div
      data-testid="v2-project-nav-strip"
      className="flex items-center gap-2 overflow-x-auto border-b border-border/80 bg-muted/20 px-3 py-1.5"
    >
      <Badge variant="secondary" size="sm" className="shrink-0">
        {t("workspace:v2.projectNav.repoLessBadge", {
          defaultValue: "AI-Native project",
        })}
      </Badge>
      <nav
        aria-label={t("workspace:v2.projectNav.ariaLabel", {
          defaultValue: "AI-Native project views",
        })}
        className="flex items-center gap-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <Link
              key={tab.id}
              to={tab.to}
              params={{ workspaceId, projectId }}
              aria-current={tab.active ? "page" : undefined}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                tab.active
                  ? "bg-background text-foreground shadow-xs/5 ring-1 ring-border"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" className="size-3.5" />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function V2ProjectNavStrip(props: V2ProjectNavStripProps) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return null;
  return <V2ProjectNavStripInner {...props} />;
}
