import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  Bell,
  BookOpen,
  CircleCheck,
  ClipboardCheck,
  Cpu,
  FolderKanban,
  Mail,
  PackageCheck,
  Puzzle,
  Scale,
  Server,
  UserCog,
  Users,
  Workflow,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { usePendingInvitations } from "@/hooks/queries/invitation/use-pending-invitations";
import useGetNotifications from "@/hooks/queries/notification/use-get-notifications";
import useGetAssignedTasks from "@/hooks/queries/task/use-get-assigned-tasks";
import { useV2Inbox } from "@/hooks/queries/v2";
import useActiveWorkspace from "@/hooks/queries/workspace/use-active-workspace";
import { cn } from "@/lib/cn";
import { usePlugins } from "@/lib/plugins/runtime/plugins-context";
import { selectContributions } from "@/lib/plugins/runtime/select-contributions";
import { usePluginLabel } from "@/lib/plugins/runtime/use-plugin-label";

type NavItem = {
  title: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: true }>;
  url: string;
  count?: number;
  emphasizeCount?: boolean;
  testId?: string;
};

type NavMainProps = {
  projectsSlot?: ReactNode;
};

export function NavMain({ projectsSlot }: NavMainProps) {
  const { t } = useTranslation();
  const { data: workspace } = useActiveWorkspace();
  const navigate = useNavigate();
  const pathname = useLocation({
    select: (location) => location.pathname.replace(/\/+$/, ""),
  });
  const { data: invitations = [] } = usePendingInvitations();
  const { data: notifications = [] } = useGetNotifications(workspace?.id);
  const { data: assignedTasks } = useGetAssignedTasks(workspace?.id, true);
  const { data: v2Inbox } = useV2Inbox(workspace?.id);

  const { plugins, workspaceId: pluginWorkspaceId } = usePlugins();
  const pluginLabel = usePluginLabel();

  if (!workspace) return null;

  const homeUrl = `/dashboard/workspace/${workspace.id}`;
  const unreadCount = notifications.filter(
    (notification) => !notification.isRead,
  ).length;
  const decisionsCount = v2Inbox?.counts.total ?? 0;

  const workbenchItems: NavItem[] = [
    {
      title: t("navigation:sidebar.decisions", { defaultValue: "Decisions" }),
      icon: ClipboardCheck,
      url: homeUrl,
      count: decisionsCount,
      emphasizeCount: true,
      testId: "nav-decisions",
    },
    {
      title: t("navigation:sidebar.deliveries", {
        defaultValue: "My Deliveries",
      }),
      icon: PackageCheck,
      url: `${homeUrl}/deliveries`,
      testId: "nav-deliveries",
    },
    {
      title: t("navigation:sidebar.inbox"),
      icon: Bell,
      url: `${homeUrl}/inbox`,
      count: unreadCount,
      emphasizeCount: true,
      testId: "nav-notifications",
    },
    {
      title: t("navigation:sidebar.myTasks"),
      icon: CircleCheck,
      url: `${homeUrl}/my-tasks`,
      count: assignedTasks?.total,
      testId: "nav-my-tasks",
    },
    ...(pluginWorkspaceId === workspace.id
      ? selectContributions(plugins, "pages").map(({ scope, item }) => ({
          title: pluginLabel(scope.id, item.title),
          icon: item.icon ?? Puzzle,
          url: `/dashboard/workspace/${workspace.id}/plugin/${encodeURIComponent(scope.id)}/${encodeURIComponent(item.id)}`,
        }))
      : []),
    ...(invitations.length > 0
      ? [
          {
            title: t("navigation:sidebar.invitations"),
            icon: Mail,
            url: "/dashboard/invitations",
            count: invitations.length,
            emphasizeCount: true,
          },
        ]
      : []),
  ];

  const collaborationItems: NavItem[] = [
    {
      title: t("navigation:sidebar.projects"),
      icon: FolderKanban,
      url: `${homeUrl}/projects`,
      testId: "nav-projects",
    },
    {
      title: t("navigation:sidebar.members"),
      icon: Users,
      url: `${homeUrl}/members`,
      testId: "nav-members",
    },
  ];

  const libraryItems: NavItem[] = [
    {
      title: t("navigation:sidebar.knowledgeLibrary", {
        defaultValue: "Knowledge",
      }),
      icon: BookOpen,
      url: `${homeUrl}/libraries/knowledge`,
      testId: "nav-library-knowledge",
    },
    {
      title: t("navigation:sidebar.standardLibrary", {
        defaultValue: "Standards",
      }),
      icon: Scale,
      url: `${homeUrl}/libraries/standard`,
      testId: "nav-library-standard",
    },
    {
      title: t("navigation:sidebar.processLibrary", {
        defaultValue: "Processes",
      }),
      icon: Workflow,
      url: `${homeUrl}/libraries/process`,
      testId: "nav-library-process",
    },
  ];

  const governanceItems: NavItem[] = [
    {
      title: t("navigation:sidebar.roles", { defaultValue: "Roles" }),
      icon: UserCog,
      url: `${homeUrl}/governance/roles`,
      testId: "nav-governance-roles",
    },
    {
      title: t("navigation:sidebar.backends", {
        defaultValue: "Backends & Models",
      }),
      icon: Cpu,
      url: `${homeUrl}/governance/backends`,
      testId: "nav-governance-backends",
    },
    {
      title: t("navigation:sidebar.runtimes"),
      icon: Server,
      url: `${homeUrl}/runtimes`,
      testId: "nav-runtimes",
    },
  ];

  const renderMenu = (items: NavItem[]) => (
    <SidebarMenu className="gap-0.5">
      {items.map((item) => (
        <SidebarMenuItem key={item.url}>
          <SidebarMenuButton
            tooltip={item.title}
            isActive={pathname === item.url}
            size="default"
            data-testid={item.testId}
            className="h-8 text-sm"
            onClick={() => navigate({ to: item.url })}
          >
            <item.icon aria-hidden />
            <span>{item.title}</span>
            {item.count ? (
              <span
                data-testid={item.testId ? `${item.testId}-badge` : undefined}
                className={cn(
                  "ml-auto flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-[11px] tabular-nums",
                  item.emphasizeCount
                    ? "bg-foreground font-semibold text-background"
                    : "font-medium text-muted-foreground",
                )}
              >
                {item.count > 99 ? "99+" : item.count}
              </span>
            ) : null}
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );

  return (
    <>
      <SidebarGroup className="gap-1 p-2 pb-1">
        <SidebarGroupLabel className="h-6 px-2 text-[11px] font-medium text-sidebar-foreground/60">
          {t("navigation:sidebar.groups.workbench", {
            defaultValue: "Workbench",
          })}
        </SidebarGroupLabel>
        <SidebarGroupContent>{renderMenu(workbenchItems)}</SidebarGroupContent>
      </SidebarGroup>

      <SidebarGroup className="gap-1 p-2 py-1">
        <SidebarGroupLabel className="h-6 px-2 text-[11px] font-medium text-sidebar-foreground/60">
          {t("navigation:sidebar.groups.collaboration", {
            defaultValue: "Collaboration",
          })}
        </SidebarGroupLabel>
        <SidebarGroupContent>
          {renderMenu(collaborationItems)}
        </SidebarGroupContent>
      </SidebarGroup>

      {projectsSlot}

      <SidebarGroup className="gap-1 p-2 py-1">
        <SidebarGroupLabel className="h-6 px-2 text-[11px] font-medium text-sidebar-foreground/60">
          {t("navigation:sidebar.groups.libraries", {
            defaultValue: "Libraries",
          })}
        </SidebarGroupLabel>
        <SidebarGroupContent>{renderMenu(libraryItems)}</SidebarGroupContent>
      </SidebarGroup>

      <SidebarGroup className="gap-1 p-2 pt-1">
        <SidebarGroupLabel className="h-6 px-2 text-[11px] font-medium text-sidebar-foreground/60">
          {t("navigation:sidebar.groups.aiGovernance", {
            defaultValue: "AI Governance",
          })}
        </SidebarGroupLabel>
        <SidebarGroupContent>{renderMenu(governanceItems)}</SidebarGroupContent>
      </SidebarGroup>
    </>
  );
}
