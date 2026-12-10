import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FolderKanban, Sparkles, SquarePlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { resolveV2ErrorMessage } from "@/components/v2/v2-formatters";
import icons from "@/constants/project-icons";
import useCreateProject from "@/hooks/mutations/project/use-create-project";
import { useCreateV2Project } from "@/hooks/mutations/v2";
import { prefetchBoard } from "@/hooks/queries/task/prefetch-board";
import useActiveWorkspace from "@/hooks/queries/workspace/use-active-workspace";
import { useCanImport } from "@/hooks/use-can-import";
import { cn } from "@/lib/cn";
import generateProjectSlug from "@/lib/generate-project-id";
import { toast } from "@/lib/toast";

type ProjectCreationMode = "v2" | "legacy";

type CreateProjectModalProps = {
  open: boolean;
  onClose: () => void;
};

function CreateProjectModal({ open, onClose }: CreateProjectModalProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<ProjectCreationMode>("v2");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [selectedIcon, setSelectedIcon] = useState("Layout");
  const [iconPopoverOpen, setIconPopoverOpen] = useState(false);
  const [iconSearch, setIconSearch] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const queryClient = useQueryClient();
  const { data: workspace } = useActiveWorkspace();
  const { canImport } = useCanImport();
  const { mutateAsync } = useCreateProject({
    name,
    slug,
    workspaceId: workspace?.id ?? "",
    icon: selectedIcon,
  });
  const createV2ProjectMutation = useCreateV2Project(workspace?.id ?? "");
  const SelectedIcon =
    icons[selectedIcon as keyof typeof icons] || icons.Layout;
  const filteredIcons = Object.entries(icons).filter(([iconName]) =>
    iconName.toLowerCase().includes(iconSearch.trim().toLowerCase()),
  );
  const navigate = useNavigate();

  const handleClose = () => {
    setMode("v2");
    setName("");
    setSlug("");
    setSelectedIcon("Layout");
    setIconPopoverOpen(false);
    setIconSearch("");
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) return;

    setIsSubmitting(true);
    try {
      if (mode === "v2") {
        const response = await createV2ProjectMutation.mutateAsync({
          name: name.trim(),
          slug: slug.trim(),
          icon: selectedIcon,
          defaultWorkflowKey: "non_repo_prd_v1",
        });
        const id = response.result.project.id;
        await queryClient.invalidateQueries({ queryKey: ["projects"] });
        await navigate({
          to: "/dashboard/workspace/$workspaceId/project/$projectId/deliveries",
          params: {
            workspaceId: workspace?.id ?? "",
            projectId: id,
          },
        });
        toast.success(
          t("workspace:v2.createProject.v2CreatedToast", {
            defaultValue: "AI-Native delivery project created",
          }),
          { icon: SquarePlusIcon },
        );
        handleClose();
        return;
      }

      const { id } = await mutateAsync();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        prefetchBoard(queryClient, id),
      ]);

      await navigate({
        to: "/dashboard/workspace/$workspaceId/project/$projectId/board",
        params: {
          workspaceId: workspace?.id ?? "",
          projectId: id,
        },
      });

      toast.success("Project created successfully", { icon: SquarePlusIcon });
      handleClose();
    } catch (error) {
      toast.error(
        mode === "v2"
          ? resolveV2ErrorMessage(
              error,
              "common:modals.createProject.errorToast",
              "Failed to create project",
              t,
            )
          : error instanceof Error
            ? error.message
            : t("common:modals.createProject.errorToast"),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newName = e.target.value;
    setName(newName);
    setSlug(generateProjectSlug(newName));
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md" showCloseButton={false}>
        <DialogHeader className="px-3 pt-4 pb-1 gap-1.5">
          <DialogTitle className="sr-only">
            {t("common:modals.createProject.title")}
          </DialogTitle>
          <Breadcrumb>
            <BreadcrumbList className="gap-1 text-xs">
              <BreadcrumbItem className="text-muted-foreground font-medium tracking-wide">
                {workspace?.name?.toUpperCase() ||
                  t("common:modals.createProject.workspaceFallback")}
              </BreadcrumbItem>
              <BreadcrumbSeparator className="[&>svg]:size-3.5" />
              <BreadcrumbItem className="text-foreground font-medium">
                {t("common:modals.createProject.breadcrumbNew")}
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <DialogDescription className="sr-only">
            {t("common:modals.createProject.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-6 px-3 pt-2">
            <Popover
              open={iconPopoverOpen}
              onOpenChange={(open) => {
                setIconPopoverOpen(open);
                if (!open) setIconSearch("");
              }}
              modal={true}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="h-8 w-8 p-0"
                  title={t("common:modals.createProject.pickIcon")}
                >
                  <SelectedIcon className="h-4 w-4" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-2" align="start">
                <div className="space-y-2">
                  <Input
                    value={iconSearch}
                    onChange={(e) => setIconSearch(e.target.value)}
                    placeholder={t("common:modals.createProject.searchIcons")}
                    className="h-8 text-base sm:text-xs"
                  />
                  <div className="max-h-[280px] overflow-y-auto pr-1">
                    <div className="grid grid-cols-6 gap-1.5">
                      {filteredIcons.map(([iconName, Icon]) => {
                        const isSelected = selectedIcon === iconName;
                        return (
                          <Button
                            key={iconName}
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setSelectedIcon(iconName);
                              setIconPopoverOpen(false);
                              setIconSearch("");
                            }}
                            className={cn(
                              "h-10 items-center justify-center rounded-md p-0",
                              isSelected &&
                                "bg-sidebar-accent text-sidebar-accent-foreground",
                            )}
                            title={iconName}
                          >
                            <Icon className="h-4 w-4" />
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            <Input
              unstyled
              value={name}
              onChange={handleNameChange}
              autoFocus
              placeholder={t("common:modals.createProject.projectName")}
              className="w-full [&_[data-slot=input]]:h-auto [&_[data-slot=input]]:px-0 [&_[data-slot=input]]:py-2 [&_[data-slot=input]]:text-2xl [&_[data-slot=input]]:leading-tight [&_[data-slot=input]]:font-semibold [&_[data-slot=input]]:tracking-tight [&_[data-slot=input]]:text-foreground [&_[data-slot=input]]:placeholder:text-muted-foreground [&_[data-slot=input]]:outline-none"
              required
            />
          </div>

          <div className="space-y-3 px-3">
            {/* Project Delivery Mode Selector */}
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-medium text-muted-foreground">
                {t("workspace:v2.createProject.modeLabel", {
                  defaultValue: "Project mode",
                })}
              </legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  data-testid="project-mode-v2"
                  aria-pressed={mode === "v2"}
                  onClick={() => setMode("v2")}
                  className={cn(
                    "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
                    mode === "v2"
                      ? "border-foreground/50 bg-accent/45"
                      : "border-border bg-background hover:bg-accent/20",
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      {t("workspace:v2.createProject.v2Title", {
                        defaultValue: "Repo-less AI-Native",
                      })}
                    </span>
                    <Badge variant="info" size="sm">
                      {t("workspace:v2.createProject.recommendedBadge", {
                        defaultValue: "Recommended",
                      })}
                    </Badge>
                  </div>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t("workspace:v2.createProject.v2Description", {
                      defaultValue:
                        "No Git repo required. Ships with built-in roles and the PRD delivery loop.",
                    })}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="project-mode-legacy"
                  aria-pressed={mode === "legacy"}
                  onClick={() => setMode("legacy")}
                  className={cn(
                    "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
                    mode === "legacy"
                      ? "border-foreground/50 bg-accent/45"
                      : "border-border bg-background hover:bg-accent/20",
                  )}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <FolderKanban className="size-3.5" aria-hidden="true" />
                    {t("workspace:v2.createProject.legacyTitle", {
                      defaultValue: "Traditional (Legacy)",
                    })}
                  </span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t("workspace:v2.createProject.legacyDescription", {
                      defaultValue:
                        "Standard board with optional legacy Runtime & Git repository bindings.",
                    })}
                  </span>
                </button>
              </div>
            </fieldset>

            <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/50 border border-border">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-muted-foreground">
                  {t("common:modals.createProject.keyLabel")}
                </span>
                <Input
                  id="project-key"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="PRO"
                  maxLength={8}
                  className="w-20 h-8 text-center font-semibold text-base sm:text-sm bg-background border-border rounded-lg transition-colors duration-150"
                  required
                />
              </div>
              <div className="flex-1 text-xs text-muted-foreground opacity-80">
                {t("common:modals.createProject.keyHint", {
                  example: slug || "ABC",
                })}
              </div>
            </div>
            {canImport && (
              <p className="text-muted-foreground text-xs">
                {t("settings:workspaceImport.entry.createProjectPrompt")}{" "}
                <Link
                  to="/dashboard/settings/workspace/import"
                  onClick={handleClose}
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                >
                  {t("settings:workspaceImport.entry.createProjectLink")}
                </Link>
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              onClick={handleClose}
              variant="outline"
              size="sm"
              className="border-border text-foreground hover:bg-accent"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!name.trim() || !slug.trim()}
              loading={isSubmitting}
              size="sm"
              className="bg-primary hover:bg-primary/90  disabled:opacity-50"
            >
              {t("common:modals.createProject.createButton")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default CreateProjectModal;
