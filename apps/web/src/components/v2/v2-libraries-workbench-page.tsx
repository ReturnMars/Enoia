import {
  AlertTriangleIcon,
  ArchiveIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  FilePlus2Icon,
  FileTextIcon,
  GitCommitHorizontalIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { V2ApiError } from "@/fetchers/v2/v2-http";
import {
  useAppendLibraryRevision,
  useArchiveLibraryDocument,
  useCreateLibraryDraft,
  usePublishLibraryDocument,
} from "@/hooks/mutations/v2";
import useGetProjects from "@/hooks/queries/project/use-get-projects";
import {
  useV2Libraries,
  useV2LibraryDetail,
  useV2WorkflowDetail,
  useV2Workflows,
} from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import {
  V2_LIBRARY_LIFECYCLE_STATES,
  type V2LibraryKind,
  type V2LibraryLifecycleState,
  type V2LibraryRevisionItem,
  type V2LibraryScope,
} from "@/types/v2";
import {
  formatBytes,
  formatTimestamp,
  libraryKindLabel,
  libraryStateBadgeTone,
  libraryStateLabel,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";
import { V2WorkflowGraphStrip } from "./v2-workflow-graph-strip";

type FrozenLibraryDocTarget = {
  documentId: string;
  title: string;
  scope: V2LibraryScope;
  projectId: string | null;
  revisions: V2LibraryRevisionItem[];
};

type V2LibrariesWorkbenchPageProps = {
  workspaceId: string;
  libraryKind: V2LibraryKind;
};

export function V2LibrariesWorkbenchPage({
  workspaceId,
  libraryKind,
}: V2LibrariesWorkbenchPageProps) {
  const { t } = useTranslation();
  const { data: projects = [] } = useGetProjects({ workspaceId }, true);
  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const [scopeFilter, setScopeFilter] = useState<string>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(
    null,
  );

  // Dialog states — write dialogs freeze target document metadata at open time
  // so background list/selection changes can never silently redirect a write.
  const [createOpen, setCreateOpen] = useState(false);
  const [appendTarget, setAppendTarget] =
    useState<FrozenLibraryDocTarget | null>(null);
  const [publishTarget, setPublishTarget] =
    useState<FrozenLibraryDocTarget | null>(null);
  const [archiveTarget, setArchiveTarget] =
    useState<FrozenLibraryDocTarget | null>(null);

  // Form states
  const [draftScope, setDraftScope] = useState<V2LibraryScope>("workspace");
  const [draftProjectId, setDraftProjectId] = useState("");
  const [draftKey, setDraftKey] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftMime, setDraftMime] = useState<
    "text/markdown" | "text/plain" | "application/json"
  >(libraryKind === "process" ? "application/json" : "text/markdown");
  const [draftContent, setDraftContent] = useState("");

  const [appendContent, setAppendContent] = useState("");
  const [appendNote, setAppendNote] = useState("");

  const [publishRevId, setPublishRevId] = useState("");
  const [publishReason, setPublishReason] = useState("");
  const [publishSourceRevId, setPublishSourceRevId] = useState("");
  const [publishWorkflowKey, setPublishWorkflowKey] = useState("");

  const [archiveReason, setArchiveReason] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);

  const searchId = useId();
  const keyId = useId();
  const titleId = useId();
  const contentId = useId();
  const appendContentId = useId();
  const appendNoteId = useId();
  const publishReasonId = useId();
  const publishSourceId = useId();
  const publishWfKeyId = useId();
  const archiveReasonId = useId();

  useEffect(() => {
    setSelectedDocId(null);
    setDraftMime(
      libraryKind === "process" ? "application/json" : "text/markdown",
    );
  }, [libraryKind]);

  const listQuery = useV2Libraries(workspaceId, {
    libraryKind,
    scope: scopeFilter !== "all" ? (scopeFilter as V2LibraryScope) : undefined,
    projectId: projectFilter !== "all" ? projectFilter : undefined,
    lifecycleState:
      stateFilter !== "all"
        ? (stateFilter as V2LibraryLifecycleState)
        : undefined,
    q: searchQuery.trim() || undefined,
  });

  const documents = listQuery.data?.documents ?? [];

  useEffect(() => {
    if (documents.length === 0) {
      setSelectedDocId(null);
      return;
    }
    if (!selectedDocId || !documents.some((d) => d.id === selectedDocId)) {
      setSelectedDocId(documents[0]!.id);
    }
  }, [documents, selectedDocId]);

  const detailQuery = useV2LibraryDetail(
    workspaceId,
    selectedDocId ?? undefined,
  );
  const isDetailTerminalError =
    Boolean(selectedDocId) &&
    detailQuery.isError &&
    detailQuery.error instanceof V2ApiError &&
    (detailQuery.error.status === 403 || detailQuery.error.status === 404);
  const detail =
    !selectedDocId || isDetailTerminalError
      ? null
      : detailQuery.data?.document.id === selectedDocId
        ? detailQuery.data
        : null;

  const isTargetRevokedOrMissing = (target: FrozenLibraryDocTarget | null) => {
    if (!target) return false;
    if (isDetailTerminalError && selectedDocId === target.documentId) {
      return true;
    }
    if (
      listQuery.isSuccess &&
      !listQuery.isFetching &&
      !documents.some((d) => d.id === target.documentId)
    ) {
      return true;
    }
    return false;
  };

  const renderFrozenTargetBanner = (target: FrozenLibraryDocTarget) => {
    const scopeText =
      target.scope === "project" && target.projectId
        ? `${t("workspace:v2.libraries.scopes.project", { defaultValue: "Project" })}: ${projectNames.get(target.projectId) ?? target.projectId}`
        : t("workspace:v2.libraries.scopes.workspace", {
            defaultValue: "Workspace",
          });
    const unavailable = isTargetRevokedOrMissing(target);
    return (
      <div className="space-y-1.5">
        <div
          data-testid="v2-library-frozen-target"
          className="rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs"
        >
          <div className="font-medium text-foreground">{target.title}</div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
            <span>{target.documentId}</span>
            <span>·</span>
            <span>{scopeText}</span>
          </div>
        </div>
        {unavailable ? (
          <Alert
            variant="warning"
            data-testid="v2-library-frozen-target-missing"
          >
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription className="text-xs">
              {t("workspace:v2.libraries.frozenTargetUnavailable", {
                defaultValue:
                  "This locked target document is no longer in the current accessible list. Your draft will NOT be redirected to another document.",
              })}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    );
  };

  const workflowsQuery = useV2Workflows(workspaceId, {
    enabled: libraryKind === "process",
  });
  const workflows = workflowsQuery.data?.workflows ?? [];

  useEffect(() => {
    if (libraryKind !== "process") return;
    if (workflows.length > 0 && !selectedWorkflowId) {
      setSelectedWorkflowId(workflows[0]!.id);
    }
  }, [libraryKind, workflows, selectedWorkflowId]);

  const workflowDetailQuery = useV2WorkflowDetail(
    workspaceId,
    libraryKind === "process" ? (selectedWorkflowId ?? undefined) : undefined,
    { enabled: libraryKind === "process" && Boolean(selectedWorkflowId) },
  );

  const createDraftMutation = useCreateLibraryDraft(workspaceId);
  const appendMutation = useAppendLibraryRevision(workspaceId);
  const publishMutation = usePublishLibraryDocument(workspaceId);
  const archiveMutation = useArchiveLibraryDocument(workspaceId);

  const openCreateDialog = () => {
    setDialogError(null);
    setDraftScope("workspace");
    setDraftProjectId(projects[0]?.id ?? "");
    setDraftKey("");
    setDraftTitle("");
    setDraftMime(
      libraryKind === "process" ? "application/json" : "text/markdown",
    );
    setDraftContent("");
    setCreateOpen(true);
  };

  const freezeCurrentDetail = (): FrozenLibraryDocTarget | null => {
    if (!detail) return null;
    return {
      documentId: detail.document.id,
      title: detail.document.title,
      scope: detail.document.scope,
      projectId: detail.document.projectId,
      revisions: [...detail.revisions],
    };
  };

  const openAppendDialog = () => {
    const frozen = freezeCurrentDetail();
    if (!frozen) return;
    setDialogError(null);
    setAppendContent(
      detail?.latestRevision?.content ??
        detail?.currentPublishedRevision?.content ??
        "",
    );
    setAppendNote("");
    setAppendTarget(frozen);
  };

  const openPublishDialog = () => {
    const frozen = freezeCurrentDetail();
    if (!frozen) return;
    setDialogError(null);
    setPublishRevId(frozen.revisions[0]?.id ?? "");
    setPublishReason("");
    setPublishSourceRevId("");
    setPublishWorkflowKey(
      libraryKind === "process" ? (detail?.document.key ?? "") : "",
    );
    setPublishTarget(frozen);
  };

  const openArchiveDialog = () => {
    const frozen = freezeCurrentDetail();
    if (!frozen) return;
    setDialogError(null);
    setArchiveReason("");
    setArchiveTarget(frozen);
  };

  const handleCreateDraft = async (event: React.FormEvent) => {
    event.preventDefault();
    setDialogError(null);
    try {
      const res = await createDraftMutation.mutateAsync({
        libraryKind,
        scope: draftScope,
        projectId: draftScope === "project" ? draftProjectId : undefined,
        key: draftKey,
        title: draftTitle,
        content: draftContent,
        mimeType: draftMime,
      });
      toast.success(
        t("workspace:v2.libraries.draftCreatedToast", {
          defaultValue: "Draft document created.",
        }),
      );
      setSelectedDocId(res.result.documentId);
      setCreateOpen(false);
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.libraries.createFailed",
          "Could not create draft document.",
          t,
        ),
      );
    }
  };

  const handleAppendRevision = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!appendTarget) return;
    const lockedId = appendTarget.documentId;
    setDialogError(null);
    try {
      await appendMutation.mutateAsync({
        documentId: lockedId,
        content: appendContent,
        changeNote: appendNote || undefined,
      });
      toast.success(
        t("workspace:v2.libraries.revisionAppendedToast", {
          defaultValue: "New immutable revision appended.",
        }),
      );
      setAppendTarget((cur) => (cur?.documentId === lockedId ? null : cur));
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.libraries.appendFailed",
          "Could not append revision.",
          t,
        ),
      );
    }
  };

  const handlePublish = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!publishTarget || !publishRevId || !publishReason.trim()) return;
    const lockedId = publishTarget.documentId;
    setDialogError(null);
    try {
      await publishMutation.mutateAsync({
        documentId: lockedId,
        revisionId: publishRevId,
        reason: publishReason,
        sourceRevisionId: publishSourceRevId.trim() || undefined,
        workflowKey:
          libraryKind === "process" && publishWorkflowKey.trim()
            ? publishWorkflowKey.trim()
            : undefined,
      });
      toast.success(
        t("workspace:v2.libraries.publishedToast", {
          defaultValue: "Document revision published.",
        }),
      );
      setPublishTarget((cur) => (cur?.documentId === lockedId ? null : cur));
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.libraries.publishFailed",
          "Could not publish document revision.",
          t,
        ),
      );
    }
  };

  const handleArchive = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!archiveTarget || !archiveReason.trim()) return;
    const lockedId = archiveTarget.documentId;
    setDialogError(null);
    try {
      await archiveMutation.mutateAsync({
        documentId: lockedId,
        reason: archiveReason,
      });
      toast.success(
        t("workspace:v2.libraries.archivedToast", {
          defaultValue: "Document archived.",
        }),
      );
      setArchiveTarget((cur) => (cur?.documentId === lockedId ? null : cur));
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.libraries.archiveFailed",
          "Could not archive document.",
          t,
        ),
      );
    }
  };

  const isEditable =
    detail &&
    detail.document.authority === "platform" &&
    detail.document.lifecycleState !== "archived";

  return (
    <div
      data-testid={`v2-library-page-${libraryKind}`}
      className="flex h-full min-h-0 flex-col"
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div className="space-y-0.5">
          <h1 className="text-base font-semibold text-foreground">
            {libraryKindLabel(libraryKind, t)}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t(`workspace:v2.libraries.descriptions.${libraryKind}`, {
              defaultValue:
                "Versioned context assets with immutable revisions and human-authorized publication.",
            })}
          </p>
        </div>

        <Button
          type="button"
          size="sm"
          data-testid="v2-library-create-draft-btn"
          onClick={openCreateDialog}
        >
          <FilePlus2Icon aria-hidden="true" className="size-3.5" />
          {t("workspace:v2.libraries.newDraftButton", {
            defaultValue: "New draft",
          })}
        </Button>
      </div>

      {/* Main Split Area */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left List + Filters */}
        <aside className="flex w-full shrink-0 flex-col border-b border-border lg:w-96 lg:border-r lg:border-b-0">
          <div className="space-y-2 border-b border-border p-3">
            <div className="relative">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground"
              />
              <Input
                id={searchId}
                aria-label={t("workspace:v2.libraries.searchPlaceholder", {
                  defaultValue: "Search title, key, or text",
                })}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("workspace:v2.libraries.searchPlaceholder", {
                  defaultValue: "Search title, key, or text...",
                })}
                className="h-8 pl-8 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Select
                value={scopeFilter}
                onValueChange={(v) => setScopeFilter(v ?? "all")}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("workspace:v2.libraries.allScopes", {
                      defaultValue: "All scopes",
                    })}
                  </SelectItem>
                  <SelectItem value="workspace">
                    {t("workspace:v2.libraries.scopes.workspace", {
                      defaultValue: "Workspace",
                    })}
                  </SelectItem>
                  <SelectItem value="project">
                    {t("workspace:v2.libraries.scopes.project", {
                      defaultValue: "Project",
                    })}
                  </SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={stateFilter}
                onValueChange={(v) => setStateFilter(v ?? "all")}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("workspace:v2.libraries.allStates", {
                      defaultValue: "All states",
                    })}
                  </SelectItem>
                  {V2_LIBRARY_LIFECYCLE_STATES.map((st) => (
                    <SelectItem key={st} value={st}>
                      {libraryStateLabel(st, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {scopeFilter !== "workspace" && projects.length > 0 ? (
                <Select
                  value={projectFilter}
                  onValueChange={(v) => setProjectFilter(v ?? "all")}
                >
                  <SelectTrigger size="sm" className="col-span-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      {t("workspace:v2.deliveries.allProjects", {
                        defaultValue: "All projects",
                      })}
                    </SelectItem>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {listQuery.isPending ? (
              <div className="space-y-2 p-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : listQuery.isError ? (
              <div className="p-2">
                <Alert variant="error" data-testid="v2-libraries-list-error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="space-y-2 text-xs">
                    <p>
                      {resolveV2ErrorMessage(
                        listQuery.error,
                        "workspace:v2.libraries.loadFailed",
                        "Could not load library documents.",
                        t,
                      )}
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void listQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" className="size-3" />
                      {t("common:error.tryAgain")}
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : documents.length === 0 ? (
              <div className="p-4 text-xs text-muted-foreground">
                {t("workspace:v2.libraries.emptyList", {
                  defaultValue:
                    "No documents found in this library. Create a draft to start governing context assets.",
                })}
              </div>
            ) : (
              <ul className="space-y-1">
                {documents.map((doc) => {
                  const selected = doc.id === selectedDocId;
                  return (
                    <li key={doc.id}>
                      <button
                        type="button"
                        data-testid={`v2-library-doc-${doc.id}`}
                        onClick={() => setSelectedDocId(doc.id)}
                        className={cn(
                          "flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                          selected
                            ? "border-foreground/40 bg-accent/55"
                            : "border-transparent hover:border-border hover:bg-accent/25",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="line-clamp-1 font-medium text-foreground">
                            {doc.title}
                          </span>
                          <Badge
                            variant={libraryStateBadgeTone(doc.lifecycleState)}
                            size="sm"
                          >
                            {libraryStateLabel(doc.lifecycleState, t)}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                          <span className="truncate">{doc.key}</span>
                          <span>·</span>
                          <span>
                            {doc.scope === "project" && doc.projectId
                              ? projectNames.get(doc.projectId) ?? doc.projectId
                              : t("workspace:v2.libraries.scopes.workspace", {
                                  defaultValue: "Workspace",
                                })}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* Right Detail & (for Process) Published Workflow Revisions */}
        <div className="min-w-0 flex-1 space-y-6 overflow-y-auto p-4 lg:p-6">
          {selectedDocId && detailQuery.isPending ? (
            <Skeleton className="h-48 w-full" />
          ) : isDetailTerminalError ? (
            <Alert variant="error" data-testid="v2-library-detail-unavailable">
              <LockIcon aria-hidden="true" />
              <AlertDescription className="text-xs">
                {resolveV2ErrorMessage(
                  detailQuery.error,
                  "workspace:v2.libraries.detailUnavailable",
                  "This library document no longer exists or you no longer have permission to view it.",
                  t,
                )}
              </AlertDescription>
            </Alert>
          ) : selectedDocId && detailQuery.isError ? (
            <Alert variant="error" data-testid="v2-library-detail-error">
              <AlertTriangleIcon aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  {resolveV2ErrorMessage(
                    detailQuery.error,
                    "workspace:v2.libraries.detailLoadFailed",
                    "Could not load library document detail.",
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
          ) : detail ? (
            <section
              data-testid="v2-library-doc-detail"
              className="space-y-4 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-base font-semibold text-foreground">
                      {detail.document.title}
                    </h2>
                    <Badge
                      variant={libraryStateBadgeTone(
                        detail.document.lifecycleState,
                      )}
                      size="sm"
                    >
                      {libraryStateLabel(detail.document.lifecycleState, t)}
                    </Badge>
                    <Badge variant="outline" size="sm" className="font-mono">
                      {detail.document.key}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {detail.document.scope === "project" &&
                    detail.document.projectId
                      ? `${t("workspace:v2.libraries.scopes.project", { defaultValue: "Project" })}: ${projectNames.get(detail.document.projectId) ?? detail.document.projectId}`
                      : t("workspace:v2.libraries.scopes.workspace", {
                          defaultValue: "Workspace scope",
                        })}
                  </p>
                </div>

                {isEditable ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="v2-library-append-btn"
                      onClick={openAppendDialog}
                    >
                      <PlusIcon aria-hidden="true" className="size-3" />
                      {t("workspace:v2.libraries.appendRevisionButton", {
                        defaultValue: "Append revision",
                      })}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      data-testid="v2-library-publish-btn"
                      onClick={openPublishDialog}
                    >
                      <CheckCircle2Icon aria-hidden="true" className="size-3" />
                      {t("workspace:v2.libraries.publishButton", {
                        defaultValue: "Publish",
                      })}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      data-testid="v2-library-archive-btn"
                      onClick={openArchiveDialog}
                    >
                      <ArchiveIcon aria-hidden="true" className="size-3" />
                      {t("workspace:v2.libraries.archiveButton", {
                        defaultValue: "Archive",
                      })}
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Latest / Published Content Preview */}
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-foreground">
                  {t("workspace:v2.libraries.contentPreviewTitle", {
                    defaultValue: "Latest revision content",
                  })}
                </h3>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/25 p-3 font-mono text-xs leading-relaxed text-foreground">
                  {detail.latestRevision?.content ??
                    detail.currentPublishedRevision?.content ??
                    ""}
                </pre>
              </div>

              {/* Immutable Revisions Table */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-foreground">
                  {t("workspace:v2.libraries.revisionsTitle", {
                    defaultValue: "Immutable revisions",
                  })}
                </h3>
                <ul className="divide-y divide-border rounded-lg border border-border text-xs">
                  {detail.revisions.map((rev) => {
                    const isPublished =
                      detail.document.publishedRevisionId === rev.id;
                    return (
                      <li
                        key={rev.id}
                        data-testid={`v2-library-rev-${rev.revisionNo}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                          <GitCommitHorizontalIcon
                            aria-hidden="true"
                            className="size-3.5 text-muted-foreground"
                          />
                          <span className="font-semibold text-foreground">
                            v{rev.revisionNo}
                          </span>
                          <span>{shortSha256(rev.sha256)}</span>
                          <span className="text-muted-foreground">
                            {formatBytes(rev.bytes)}
                          </span>
                          <Badge variant="outline" size="sm">
                            {rev.extractionStatus}
                          </Badge>
                          {isPublished ? (
                            <Badge variant="success" size="sm">
                              {t("workspace:v2.libraries.states.published", {
                                defaultValue: "Published",
                              })}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatTimestamp(rev.createdAt)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Publication Ledger */}
              {detail.publications.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-foreground">
                    {t("workspace:v2.libraries.publicationsTitle", {
                      defaultValue: "Publication audit ledger",
                    })}
                  </h3>
                  <ul className="space-y-1 text-xs">
                    {detail.publications.map((pub) => (
                      <li
                        key={pub.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/25 px-3 py-1.5"
                      >
                        <span className="font-mono text-[11px]">
                          #{pub.seq} {pub.fromState ?? "new"} → {pub.toState}
                          {pub.reason ? ` · ${pub.reason}` : ""}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatTimestamp(pub.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : (
            <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-6 text-center">
              <BookOpenIcon
                aria-hidden="true"
                className="size-6 text-muted-foreground/60"
              />
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.libraries.selectPrompt", {
                  defaultValue: "Select a document or create a new draft.",
                })}
              </p>
            </div>
          )}

          {/* Process Library Extra: Published Workflow Revisions & Node Graph */}
          {libraryKind === "process" ? (
            <section
              data-testid="v2-process-published-workflows"
              className="space-y-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex items-center gap-2">
                <WorkflowIcon
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
                <h2 className="text-sm font-semibold text-foreground">
                  {t("workspace:v2.libraries.publishedWorkflowsTitle", {
                    defaultValue:
                      "Published workflow revisions (head/tail human gates)",
                  })}
                </h2>
              </div>

              {workflowsQuery.isError ? (
                <Alert variant="error" data-testid="v2-process-workflows-error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {resolveV2ErrorMessage(
                        workflowsQuery.error,
                        "workspace:v2.projectWorkflow.loadFailed",
                        "Could not load published workflow revisions.",
                        t,
                      )}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void workflowsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" className="size-3" />
                      {t("common:error.tryAgain")}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : workflows.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("workspace:v2.libraries.noPublishedWorkflows", {
                    defaultValue:
                      "No published workflow revisions yet. Initialize workspace defaults from Roles governance or publish a valid v2 process graph.",
                  })}
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {workflows.map((wf) => (
                      <Button
                        key={wf.id}
                        type="button"
                        size="xs"
                        variant={
                          selectedWorkflowId === wf.id ? "default" : "outline"
                        }
                        onClick={() => setSelectedWorkflowId(wf.id)}
                      >
                        <span className="font-mono">
                          {wf.workflowKey} v{wf.version}
                        </span>
                      </Button>
                    ))}
                  </div>

                  {workflowDetailQuery.data?.workflow ? (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                        <span>
                          digest:{" "}
                          {shortSha256(workflowDetailQuery.data.workflow.digest)}
                        </span>
                        <span>·</span>
                        <span>
                          {formatTimestamp(
                            workflowDetailQuery.data.workflow.createdAt,
                          )}
                        </span>
                      </div>
                      <V2WorkflowGraphStrip
                        nodes={workflowDetailQuery.data.workflow.graph.nodes}
                        edges={workflowDetailQuery.data.workflow.graph.edges}
                      />
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}
        </div>
      </div>

      {/* Create Draft Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg" data-testid="v2-library-create-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileTextIcon aria-hidden="true" className="size-4" />
              {t("workspace:v2.libraries.newDraftTitle", {
                kind: libraryKindLabel(libraryKind, t),
                defaultValue: `New ${libraryKindLabel(libraryKind, t)} draft`,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.libraries.newDraftDescription", {
                defaultValue:
                  "Drafts start unpublished until an authorized human publishes a specific revision.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateDraft}>
            <DialogPanel className="space-y-3">
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.libraries.scopeLabel", {
                      defaultValue: "Scope",
                    })}
                  </Label>
                  <Select
                    value={draftScope}
                    onValueChange={(v) =>
                      setDraftScope((v as V2LibraryScope) ?? "workspace")
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="workspace">
                        {t("workspace:v2.libraries.scopes.workspace", {
                          defaultValue: "Workspace",
                        })}
                      </SelectItem>
                      <SelectItem value="project">
                        {t("workspace:v2.libraries.scopes.project", {
                          defaultValue: "Project",
                        })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">MIME</Label>
                  <Select
                    value={draftMime}
                    onValueChange={(v) =>
                      setDraftMime(
                        (v as
                          | "text/markdown"
                          | "text/plain"
                          | "application/json") ?? "text/markdown",
                      )
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="text/markdown">text/markdown</SelectItem>
                      <SelectItem value="text/plain">text/plain</SelectItem>
                      <SelectItem value="application/json">
                        application/json
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {draftScope === "project" ? (
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.startDelivery.projectLabel", {
                      defaultValue: "Project",
                    })}
                  </Label>
                  <Select
                    value={draftProjectId}
                    onValueChange={(v) => setDraftProjectId(v ?? "")}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor={keyId} className="text-xs">
                    {t("workspace:v2.libraries.keyLabel", {
                      defaultValue: "Key",
                    })}
                  </Label>
                  <Input
                    id={keyId}
                    required
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    placeholder="prd_template_v1"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={titleId} className="text-xs">
                    {t("workspace:v2.libraries.titleLabel", {
                      defaultValue: "Title",
                    })}
                  </Label>
                  <Input
                    id={titleId}
                    required
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="PRD writing standard"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor={contentId} className="text-xs">
                  {t("workspace:v2.libraries.contentLabel", {
                    defaultValue: "Content",
                  })}
                </Label>
                <Textarea
                  id={contentId}
                  rows={7}
                  required
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                loading={createDraftMutation.isPending}
                disabled={
                  !draftKey.trim() ||
                  !draftTitle.trim() ||
                  !draftContent.trim() ||
                  (draftScope === "project" && !draftProjectId)
                }
              >
                {t("workspace:v2.libraries.createDraftSubmit", {
                  defaultValue: "Create draft",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Append Revision Dialog (target document frozen on open) */}
      <Dialog
        open={Boolean(appendTarget)}
        onOpenChange={(next) => !next && setAppendTarget(null)}
      >
        <DialogContent className="max-w-lg" data-testid="v2-library-append-dialog">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.libraries.appendRevisionButton", {
                defaultValue: "Append immutable revision",
              })}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAppendRevision}>
            <DialogPanel className="space-y-3">
              {appendTarget ? renderFrozenTargetBanner(appendTarget) : null}
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={appendContentId} className="text-xs">
                  {t("workspace:v2.libraries.contentLabel", {
                    defaultValue: "Content",
                  })}
                </Label>
                <Textarea
                  id={appendContentId}
                  rows={8}
                  required
                  value={appendContent}
                  onChange={(e) => setAppendContent(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={appendNoteId} className="text-xs">
                  {t("workspace:v2.libraries.changeNoteLabel", {
                    defaultValue: "Change note (optional)",
                  })}
                </Label>
                <Input
                  id={appendNoteId}
                  value={appendNote}
                  onChange={(e) => setAppendNote(e.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAppendTarget(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="v2-library-append-submit-btn"
                loading={appendMutation.isPending}
                disabled={
                  !appendTarget ||
                  !appendContent.trim() ||
                  isTargetRevokedOrMissing(appendTarget)
                }
              >
                {t("workspace:v2.libraries.appendSubmit", {
                  defaultValue: "Save revision",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Publish Dialog (target document frozen on open) */}
      <Dialog
        open={Boolean(publishTarget)}
        onOpenChange={(next) => !next && setPublishTarget(null)}
      >
        <DialogContent className="max-w-md" data-testid="v2-library-publish-dialog">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.libraries.publishTitle", {
                defaultValue: "Authorize & publish revision",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.libraries.publishDescription", {
                defaultValue:
                  "Publishing promotes an immutable revision into active context compilation.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePublish}>
            <DialogPanel className="space-y-3">
              {publishTarget ? renderFrozenTargetBanner(publishTarget) : null}
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="space-y-1">
                <Label className="text-xs">
                  {t("workspace:v2.libraries.selectRevisionLabel", {
                    defaultValue: "Revision to publish",
                  })}
                </Label>
                <Select
                  value={publishRevId}
                  onValueChange={(v) => setPublishRevId(v ?? "")}
                >
                  <SelectTrigger size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(publishTarget?.revisions ?? []).map((rev) => (
                      <SelectItem key={rev.id} value={rev.id}>
                        v{rev.revisionNo} · {shortSha256(rev.sha256, 10)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label htmlFor={publishReasonId} className="text-xs">
                  {t("workspace:v2.libraries.publishReasonLabel", {
                    defaultValue: "Publication reason (required)",
                  })}
                </Label>
                <Textarea
                  id={publishReasonId}
                  rows={3}
                  required
                  value={publishReason}
                  onChange={(e) => setPublishReason(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={publishSourceId} className="text-xs">
                  {t("workspace:v2.libraries.sourceRevisionLabel", {
                    defaultValue: "Source revision ID (optional)",
                  })}
                </Label>
                <Input
                  id={publishSourceId}
                  value={publishSourceRevId}
                  onChange={(e) => setPublishSourceRevId(e.target.value)}
                />
              </div>

              {libraryKind === "process" ? (
                <div className="space-y-1">
                  <Label htmlFor={publishWfKeyId} className="text-xs">
                    {t("workspace:v2.libraries.workflowKeyLabel", {
                      defaultValue: "Workflow key (optional)",
                    })}
                  </Label>
                  <Input
                    id={publishWfKeyId}
                    value={publishWorkflowKey}
                    onChange={(e) => setPublishWorkflowKey(e.target.value)}
                  />
                </div>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPublishTarget(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="v2-library-publish-submit-btn"
                loading={publishMutation.isPending}
                disabled={
                  !publishTarget ||
                  !publishRevId ||
                  !publishReason.trim() ||
                  isTargetRevokedOrMissing(publishTarget)
                }
              >
                {t("workspace:v2.libraries.publishButton", {
                  defaultValue: "Publish",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Archive Dialog (target document frozen on open) */}
      <Dialog
        open={Boolean(archiveTarget)}
        onOpenChange={(next) => !next && setArchiveTarget(null)}
      >
        <DialogContent className="max-w-md" data-testid="v2-library-archive-dialog">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.libraries.archiveTitle", {
                defaultValue: "Archive library document",
              })}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleArchive}>
            <DialogPanel className="space-y-3">
              {archiveTarget ? renderFrozenTargetBanner(archiveTarget) : null}
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={archiveReasonId} className="text-xs">
                  {t("workspace:v2.libraries.archiveReasonLabel", {
                    defaultValue: "Archive reason (required)",
                  })}
                </Label>
                <Textarea
                  id={archiveReasonId}
                  rows={3}
                  required
                  value={archiveReason}
                  onChange={(e) => setArchiveReason(e.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setArchiveTarget(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                data-testid="v2-library-archive-submit-btn"
                loading={archiveMutation.isPending}
                disabled={
                  !archiveTarget ||
                  !archiveReason.trim() ||
                  isTargetRevokedOrMissing(archiveTarget)
                }
              >
                {t("workspace:v2.libraries.archiveButton", {
                  defaultValue: "Archive",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
