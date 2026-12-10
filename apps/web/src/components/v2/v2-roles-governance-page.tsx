import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  UserCogIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  useBootstrapWorkspaceDelivery,
  useCreateWorkspaceRole,
  usePublishRoleRevision,
  useRevokeWorkspaceRole,
} from "@/hooks/mutations/v2";
import { useV2Roles } from "@/hooks/queries/v2";
import { toast } from "@/lib/toast";
import {
  V2_CAPABILITIES,
  type V2Capability,
  type V2Role,
} from "@/types/v2";
import {
  capabilityLabel,
  formatTimestamp,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";

type V2RolesGovernancePageProps = {
  workspaceId: string;
};

export function V2RolesGovernancePage({
  workspaceId,
}: V2RolesGovernancePageProps) {
  const { t } = useTranslation();
  const rolesQuery = useV2Roles(workspaceId);
  const bootstrapMutation = useBootstrapWorkspaceDelivery(workspaceId);
  const createRoleMutation = useCreateWorkspaceRole(workspaceId);
  const publishRevisionMutation = usePublishRoleRevision(workspaceId);
  const revokeRoleMutation = useRevokeWorkspaceRole(workspaceId);

  const [expandedRoleId, setExpandedRoleId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState<V2Role | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  // Create form state
  const [roleKey, setRoleKey] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [ceiling, setCeiling] = useState<V2Capability[]>(["doc_read"]);
  const [responsibilities, setResponsibilities] = useState("");
  const [instructions, setInstructions] = useState("");
  const [changeNote, setChangeNote] = useState("");

  const keyId = useId();
  const nameId = useId();
  const respId = useId();
  const instId = useId();
  const noteId = useId();

  const roles = rolesQuery.data?.roles ?? [];
  const hasBuiltinSeeds = roles.some((r) => r.isBuiltin);

  const toggleCap = (cap: V2Capability, checked: boolean) => {
    setCeiling((prev) =>
      checked
        ? prev.includes(cap)
          ? prev
          : [...prev, cap]
        : prev.filter((item) => item !== cap),
    );
  };

  const handleBootstrap = async () => {
    try {
      await bootstrapMutation.mutateAsync();
      toast.success(
        t("workspace:v2.roles.bootstrapSuccess", {
          defaultValue:
            "Built-in roles and default repo-less PRD workflow initialized.",
        }),
      );
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.roles.bootstrapFailed",
          "Could not initialize built-in roles.",
          t,
        ),
      );
    }
  };

  const openCreate = () => {
    setDialogError(null);
    setRoleKey("");
    setDisplayName("");
    setCeiling(["doc_read", "doc_write_draft"]);
    setResponsibilities("");
    setInstructions("");
    setChangeNote("");
    setCreateOpen(true);
  };

  const openPublish = (role: V2Role) => {
    setDialogError(null);
    setCeiling([...role.hardCapabilityCeiling]);
    setResponsibilities(role.currentRevision?.responsibilities ?? "");
    setInstructions(role.currentRevision?.instructionsContent ?? "");
    setChangeNote("");
    setPublishTarget(role);
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setDialogError(null);
    try {
      await createRoleMutation.mutateAsync({
        key: roleKey,
        displayName,
        hardCapabilityCeiling: ceiling,
        responsibilities,
        instructionsContent: instructions,
        changeNote: changeNote || undefined,
      });
      toast.success(
        t("workspace:v2.roles.createdToast", {
          defaultValue: "Custom workspace role created.",
        }),
      );
      setCreateOpen(false);
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.roles.createFailed",
          "Could not create role.",
          t,
        ),
      );
    }
  };

  const handlePublishSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!publishTarget) return;
    setDialogError(null);
    try {
      await publishRevisionMutation.mutateAsync({
        roleId: publishTarget.id,
        hardCapabilityCeiling: ceiling,
        responsibilities,
        ioContract: publishTarget.currentRevision?.ioContract ?? {},
        instructionsContent: instructions,
        changeNote: changeNote || undefined,
      });
      toast.success(
        t("workspace:v2.roles.publishedToast", {
          defaultValue: "New role revision published.",
        }),
      );
      setPublishTarget(null);
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.roles.publishFailed",
          "Could not publish role revision.",
          t,
        ),
      );
    }
  };

  const handleRevoke = async (role: V2Role) => {
    try {
      await revokeRoleMutation.mutateAsync(role.id);
      toast.success(
        t("workspace:v2.roles.revokedToast", {
          defaultValue: "Custom role revoked.",
        }),
      );
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.roles.revokeFailed",
          "Could not revoke role.",
          t,
        ),
      );
    }
  };

  return (
    <div
      data-testid="v2-roles-governance-page"
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
    >
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("workspace:v2.roles.title", {
              defaultValue: "Workspace AI roles",
            })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.roles.subtitle", {
              defaultValue:
                "Govern role responsibilities, hard capability ceilings, and immutable role revisions.",
            })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {rolesQuery.isSuccess && !hasBuiltinSeeds ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="v2-roles-bootstrap-btn"
              loading={bootstrapMutation.isPending}
              onClick={() => void handleBootstrap()}
            >
              <SparklesIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.roles.bootstrapButton", {
                defaultValue: "Initialize built-in roles & PRD workflow",
              })}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            data-testid="v2-roles-create-btn"
            onClick={openCreate}
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.roles.createButton", {
              defaultValue: "New custom role",
            })}
          </Button>
        </div>
      </header>

      <Alert variant="info">
        <ShieldCheckIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {t("workspace:v2.roles.reservedKeyTitle", {
            defaultValue: "Built-in & reserved role keys",
          })}
        </AlertTitle>
        <AlertDescription className="text-xs">
          {t("workspace:v2.roles.reservedKeyBody", {
            defaultValue:
              "Built-in roles (product_manager, reviewer, architect, developer, qa) cannot be revoked. The key product_designer is reserved for upcoming built-in templates.",
          })}
        </AlertDescription>
      </Alert>

      {rolesQuery.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : rolesQuery.isError ? (
        <Alert variant="error" data-testid="v2-roles-list-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {resolveV2ErrorMessage(
                rolesQuery.error,
                "workspace:v2.roles.loadFailed",
                "Could not load workspace AI roles.",
                t,
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void rolesQuery.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : roles.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border bg-card/40 p-6">
          <p className="text-sm font-medium text-foreground">
            {t("workspace:v2.roles.emptyTitle", {
              defaultValue: "No roles initialized yet",
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.roles.emptyDescription", {
              defaultValue:
                "Initialize the 5 built-in roles and default repo-less PRD workflow in one click.",
            })}
          </p>
          <Button
            type="button"
            size="sm"
            loading={bootstrapMutation.isPending}
            onClick={() => void handleBootstrap()}
          >
            <SparklesIcon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.roles.bootstrapButton", {
              defaultValue: "Initialize built-in roles & PRD workflow",
            })}
          </Button>
        </div>
      ) : (
        <ul className="space-y-3">
          {roles.map((role) => {
            const isExpanded = expandedRoleId === role.id;
            const isRevoked = Boolean(role.revokedAt);
            return (
              <li
                key={role.id}
                data-testid={`v2-role-card-${role.key}`}
                className="space-y-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <UserCogIcon
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                      <h2 className="text-sm font-semibold text-foreground">
                        {role.displayName}
                      </h2>
                      <Badge variant="outline" size="sm" className="font-mono">
                        {role.key}
                      </Badge>
                      {role.isBuiltin ? (
                        <Badge variant="secondary" size="sm">
                          {t("workspace:v2.roles.builtinBadge", {
                            defaultValue: "Built-in",
                          })}
                        </Badge>
                      ) : null}
                      {role.currentRevision ? (
                        <Badge variant="info" size="sm" className="font-mono">
                          v{role.currentRevision.version}
                        </Badge>
                      ) : null}
                      {isRevoked ? (
                        <Badge variant="error" size="sm">
                          {t("workspace:v2.roles.revokedBadge", {
                            defaultValue: "Revoked",
                          })}
                        </Badge>
                      ) : null}
                    </div>
                    {role.currentRevision ? (
                      <p className="text-xs text-muted-foreground">
                        {role.currentRevision.responsibilities}
                      </p>
                    ) : null}
                  </div>

                  {!isRevoked ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`v2-role-publish-${role.key}`}
                        onClick={() => openPublish(role)}
                      >
                        {t("workspace:v2.roles.publishRevisionButton", {
                          defaultValue: "Publish revision",
                        })}
                      </Button>
                      {!role.isBuiltin ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          data-testid={`v2-role-revoke-${role.key}`}
                          loading={revokeRoleMutation.isPending}
                          onClick={() => void handleRevoke(role)}
                        >
                          <Trash2Icon
                            aria-hidden="true"
                            className="size-3 text-destructive-foreground"
                          />
                          {t("workspace:v2.roles.revokeButton", {
                            defaultValue: "Revoke",
                          })}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Hard Capability Ceiling */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t("workspace:v2.roles.ceilingLabel", {
                      defaultValue: "Hard ceiling:",
                    })}
                  </span>
                  {role.hardCapabilityCeiling.map((cap) => (
                    <Badge key={cap} variant="outline" size="sm">
                      {capabilityLabel(cap, t)}
                    </Badge>
                  ))}
                </div>

                {/* Collapsible Revision History */}
                <Collapsible
                  open={isExpanded}
                  onOpenChange={(open) =>
                    setExpandedRoleId(open ? role.id : null)
                  }
                >
                  <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                    {isExpanded ? (
                      <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                    ) : (
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="size-3.5"
                      />
                    )}
                    <span>
                      {t("workspace:v2.roles.revisionsHistory", {
                        count: role.revisions.length,
                        defaultValue: `Revision history (${role.revisions.length})`,
                      })}
                    </span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-2 space-y-2 border-t border-border pt-2.5">
                    {role.currentRevision ? (
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-muted/30 p-2.5 font-mono text-[11px] text-foreground">
                        {role.currentRevision.instructionsContent}
                      </pre>
                    ) : null}
                    <ul className="divide-y divide-border rounded-md border border-border text-[11px]">
                      {role.revisions.map((rev) => (
                        <li
                          key={rev.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 font-mono"
                        >
                          <span>
                            v{rev.version} · {shortSha256(rev.contentSha256)}
                            {rev.changeNote ? ` · ${rev.changeNote}` : ""}
                          </span>
                          <span className="text-muted-foreground">
                            {formatTimestamp(rev.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            );
          })}
        </ul>
      )}

      {/* Create Custom Role Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg" data-testid="v2-role-create-dialog">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.roles.createButton", {
                defaultValue: "New custom role",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.roles.createDescription", {
                defaultValue:
                  "Define a custom workspace role with an explicit hard capability ceiling.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit}>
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
                  <Label htmlFor={keyId} className="text-xs">
                    {t("workspace:v2.roles.keyLabel", {
                      defaultValue: "Role key",
                    })}
                  </Label>
                  <Input
                    id={keyId}
                    required
                    value={roleKey}
                    onChange={(e) => setRoleKey(e.target.value)}
                    placeholder="security_auditor"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={nameId} className="text-xs">
                    {t("workspace:v2.roles.displayNameLabel", {
                      defaultValue: "Display name",
                    })}
                  </Label>
                  <Input
                    id={nameId}
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Security Auditor"
                  />
                </div>
              </div>

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium">
                  {t("workspace:v2.roles.ceilingLabel", {
                    defaultValue: "Hard capability ceiling",
                  })}
                </legend>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-border p-2.5">
                  {V2_CAPABILITIES.map((cap) => (
                    <div key={cap} className="flex items-center gap-2 text-xs">
                      <Checkbox
                        id={`create-role-cap-${cap}`}
                        checked={ceiling.includes(cap)}
                        onCheckedChange={(checked) =>
                          toggleCap(cap, checked === true)
                        }
                      />
                      <Label
                        htmlFor={`create-role-cap-${cap}`}
                        className="cursor-pointer text-xs font-normal"
                      >
                        {capabilityLabel(cap, t)}
                      </Label>
                    </div>
                  ))}
                </div>
              </fieldset>

              <div className="space-y-1">
                <Label htmlFor={respId} className="text-xs">
                  {t("workspace:v2.roles.responsibilitiesLabel", {
                    defaultValue: "Responsibilities",
                  })}
                </Label>
                <Textarea
                  id={respId}
                  rows={2}
                  required
                  value={responsibilities}
                  onChange={(e) => setResponsibilities(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={instId} className="text-xs">
                  {t("workspace:v2.roles.instructionsLabel", {
                    defaultValue: "Role instructions",
                  })}
                </Label>
                <Textarea
                  id={instId}
                  rows={4}
                  required
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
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
                loading={createRoleMutation.isPending}
                disabled={
                  !roleKey.trim() ||
                  !displayName.trim() ||
                  !responsibilities.trim() ||
                  !instructions.trim()
                }
              >
                {t("workspace:v2.roles.createSubmit", {
                  defaultValue: "Create role",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Publish Role Revision Dialog */}
      <Dialog
        open={Boolean(publishTarget)}
        onOpenChange={(next) => !next && setPublishTarget(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.roles.publishDialogTitle", {
                name: publishTarget?.displayName ?? "",
                defaultValue: `Publish new revision · ${publishTarget?.displayName ?? ""}`,
              })}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handlePublishSubmit}>
            <DialogPanel className="space-y-3">
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium">
                  {t("workspace:v2.roles.ceilingLabel", {
                    defaultValue: "Hard capability ceiling",
                  })}
                </legend>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-border p-2.5">
                  {V2_CAPABILITIES.map((cap) => (
                    <div key={cap} className="flex items-center gap-2 text-xs">
                      <Checkbox
                        id={`pub-role-cap-${cap}`}
                        checked={ceiling.includes(cap)}
                        onCheckedChange={(checked) =>
                          toggleCap(cap, checked === true)
                        }
                      />
                      <Label
                        htmlFor={`pub-role-cap-${cap}`}
                        className="cursor-pointer text-xs font-normal"
                      >
                        {capabilityLabel(cap, t)}
                      </Label>
                    </div>
                  ))}
                </div>
              </fieldset>

              <div className="space-y-1">
                <Label htmlFor={respId} className="text-xs">
                  {t("workspace:v2.roles.responsibilitiesLabel", {
                    defaultValue: "Responsibilities",
                  })}
                </Label>
                <Textarea
                  id={respId}
                  rows={2}
                  required
                  value={responsibilities}
                  onChange={(e) => setResponsibilities(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={instId} className="text-xs">
                  {t("workspace:v2.roles.instructionsLabel", {
                    defaultValue: "Role instructions",
                  })}
                </Label>
                <Textarea
                  id={instId}
                  rows={4}
                  required
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={noteId} className="text-xs">
                  {t("workspace:v2.libraries.changeNoteLabel", {
                    defaultValue: "Change note (optional)",
                  })}
                </Label>
                <Input
                  id={noteId}
                  value={changeNote}
                  onChange={(e) => setChangeNote(e.target.value)}
                />
              </div>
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
                loading={publishRevisionMutation.isPending}
                disabled={!responsibilities.trim() || !instructions.trim()}
              >
                {t("workspace:v2.roles.publishRevisionButton", {
                  defaultValue: "Publish revision",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
