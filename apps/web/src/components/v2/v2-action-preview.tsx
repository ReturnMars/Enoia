import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { V2BackendKind, V2BillingKind, V2DataBoundary } from "@/types/v2";
import {
  backendKindLabel,
  billingKindLabel,
  dataBoundaryLabel,
  formatBytes,
  shortSha256,
} from "./v2-formatters";

type PreviewNode = {
  nodeKey?: string;
  roleKey?: string;
  profileId?: string;
  backendProfileId?: string;
  displayName?: string;
  kind?: V2BackendKind;
  model?: string;
  dataBoundary?: V2DataBoundary;
  billingKind?: V2BillingKind;
  billingOwner?: unknown;
  ownerUserId?: string;
  redactedPersonal: boolean;
};

const REDACTED_MARKER = "[REDACTED_PERSONAL_BACKEND]";

function isRedactedPersonalBackend(rec: Record<string, unknown>): boolean {
  if (
    rec.profileId === REDACTED_MARKER ||
    rec.backendProfileId === REDACTED_MARKER ||
    rec.targetBackendProfileId === REDACTED_MARKER ||
    rec.displayName === REDACTED_MARKER ||
    rec.model === REDACTED_MARKER
  ) {
    return true;
  }
  const owner = rec.billingOwner;
  if (
    owner === REDACTED_MARKER ||
    (owner &&
      typeof owner === "object" &&
      !Array.isArray(owner) &&
      ((owner as Record<string, unknown>).userId === REDACTED_MARKER ||
        ((owner as Record<string, unknown>).kind === "personal" &&
          typeof (owner as Record<string, unknown>).userId !== "string")))
  ) {
    return true;
  }
  if (rec.billingKind === "personal") {
    const hasIdentity = Boolean(
      asString(rec.displayName) ||
        asString(rec.model) ||
        asString(rec.profileId) ||
        asString(rec.backendProfileId) ||
        asString(rec.targetBackendProfileId),
    );
    if (!hasIdentity) return true;
  }
  return false;
}

function formatBillingOwner(
  owner: unknown,
  redactedPersonal: boolean,
  t: ReturnType<typeof useTranslation>["t"],
): string | null {
  if (redactedPersonal) {
    return t("workspace:v2.actions.redactedPersonalBackend", {
      defaultValue: "Personal billing (another member)",
    });
  }
  if (typeof owner === "string" && owner.length > 0) {
    return owner;
  }
  if (owner && typeof owner === "object" && !Array.isArray(owner)) {
    const rec = owner as Record<string, unknown>;
    if (rec.kind === "personal") {
      return typeof rec.userId === "string" && rec.userId.length > 0
        ? `user:${rec.userId}`
        : t("workspace:v2.actions.redactedPersonalBackend", {
            defaultValue: "Personal billing (another member)",
          });
    }
    if (rec.kind === "workspace") {
      return typeof rec.workspaceId === "string" && rec.workspaceId.length > 0
        ? `workspace:${rec.workspaceId}`
        : billingKindLabel("workspace", t);
    }
  }
  return null;
}

function formatHumanGate(raw: unknown): string | null {
  if (typeof raw === "string" && raw.length > 0) return raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.humanPolicyId === "string" && rec.humanPolicyId.length > 0) {
      return rec.humanPolicyId;
    }
  }
  return null;
}

type PreviewRevisionRef = {
  revisionId: string;
  artifactKind?: string;
  revisionNo?: number;
  sha256?: string;
  bytes?: number | string;
};

type PreviewFixedStandard = {
  documentId?: string;
  title: string;
  revisionId: string;
  revisionNo?: number;
  sha256?: string;
};

type PreviewDependency = {
  upstreamTaskId: string;
  downstreamTaskId?: string;
  outputPort: string;
  unlockOn?: string;
  satisfiedRevisionId?: string | null;
};

type PreviewBackendSummary = {
  profileId?: string;
  displayName?: string;
  kind?: V2BackendKind;
  model?: string;
  dataBoundary?: V2DataBoundary;
  billingKind?: V2BillingKind;
};

function asBackendKind(v: unknown): V2BackendKind | undefined {
  return v === "direct_llm_api" || v === "acp_runtime" ? v : undefined;
}

function asDataBoundary(v: unknown): V2DataBoundary | undefined {
  return v === "local_only" ||
    v === "org_approved_cloud" ||
    v === "personal_cloud"
    ? v
    : undefined;
}

function asBillingKind(v: unknown): V2BillingKind | undefined {
  return v === "workspace" || v === "personal" ? v : undefined;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((item): item is string => typeof item === "string")
    : [];
}

function asRevisionRefs(v: unknown): PreviewRevisionRef[] {
  if (!Array.isArray(v)) return [];
  const out: PreviewRevisionRef[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.revisionId !== "string") continue;
    out.push({
      revisionId: rec.revisionId,
      artifactKind:
        typeof rec.artifactKind === "string" ? rec.artifactKind : undefined,
      revisionNo:
        typeof rec.revisionNo === "number" ? rec.revisionNo : undefined,
      sha256: typeof rec.sha256 === "string" ? rec.sha256 : undefined,
      bytes:
        typeof rec.bytes === "number" || typeof rec.bytes === "string"
          ? rec.bytes
          : undefined,
    });
  }
  return out;
}

function asFixedStandards(v: unknown): PreviewFixedStandard[] {
  if (!Array.isArray(v)) return [];
  const out: PreviewFixedStandard[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.revisionId !== "string") continue;
    out.push({
      documentId:
        typeof rec.documentId === "string" ? rec.documentId : undefined,
      title:
        typeof rec.title === "string" && rec.title.length > 0
          ? rec.title
          : shortSha256(rec.revisionId),
      revisionId: rec.revisionId,
      revisionNo:
        typeof rec.revisionNo === "number" ? rec.revisionNo : undefined,
      sha256: typeof rec.sha256 === "string" ? rec.sha256 : undefined,
    });
  }
  return out;
}

function asDependencies(v: unknown): PreviewDependency[] {
  if (!Array.isArray(v)) return [];
  const out: PreviewDependency[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.upstreamTaskId !== "string" ||
      typeof rec.outputPort !== "string"
    ) {
      continue;
    }
    out.push({
      upstreamTaskId: rec.upstreamTaskId,
      downstreamTaskId:
        typeof rec.downstreamTaskId === "string"
          ? rec.downstreamTaskId
          : undefined,
      outputPort: rec.outputPort,
      unlockOn: typeof rec.unlockOn === "string" ? rec.unlockOn : undefined,
      satisfiedRevisionId:
        typeof rec.satisfiedRevisionId === "string"
          ? rec.satisfiedRevisionId
          : null,
    });
  }
  return out;
}

function inferCommandKind(
  command: string | undefined,
  summary: Record<string, unknown>,
  payload: Record<string, unknown>,
): "task.delivery.start" | "task.delivery.switch_backend" | "dependency.contract.create" | "generic" {
  if (
    command === "task.delivery.start" ||
    command === "task.delivery.switch_backend" ||
    command === "dependency.contract.create"
  ) {
    return command;
  }
  if (
    typeof summary.targetBackendProfileId === "string" ||
    (summary.targetBackend && typeof summary.targetBackend === "object") ||
    Array.isArray(summary.fixedStandards) ||
    Array.isArray(summary.excludedSources) ||
    typeof summary.nodeKey === "string"
  ) {
    return "task.delivery.switch_backend";
  }
  if (
    (typeof summary.upstreamTaskId === "string" ||
      typeof payload.upstreamTaskId === "string") &&
    (typeof summary.downstreamTaskId === "string" ||
      typeof payload.downstreamTaskId === "string")
  ) {
    return "dependency.contract.create";
  }
  if (
    typeof summary.workflowKey === "string" ||
    Array.isArray(summary.nodes) ||
    Array.isArray(summary.acceptanceCriteria) ||
    Array.isArray(summary.inputRevisions)
  ) {
    return "task.delivery.start";
  }
  return "generic";
}

function excludedSourceLabel(
  source: string,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  return t(`workspace:v2.actions.excludedSources.${source}`, {
    defaultValue: source,
  });
}

export function V2ActionPreviewSummary({
  command,
  projectId: projectIdProp,
  projectName,
  previewSummary,
  canonicalPayload,
}: {
  command?: string;
  projectId?: string | null;
  projectName?: string | null;
  previewSummary: Record<string, unknown> | null | undefined;
  canonicalPayload?: Record<string, unknown> | null;
}) {
  const { t } = useTranslation();
  const summary =
    previewSummary && typeof previewSummary === "object" ? previewSummary : {};
  const payload =
    canonicalPayload && typeof canonicalPayload === "object"
      ? canonicalPayload
      : {};
  const kind = inferCommandKind(command, summary, payload);

  if (kind === "task.delivery.start") {
    const title = asString(summary.title) ?? asString(payload.title);
    const description =
      asString(summary.description) ?? asString(payload.description);
    const lockedProjectId =
      asString(summary.projectId) ??
      asString(projectIdProp) ??
      asString(payload.projectId);
    const humanGateLabel = formatHumanGate(summary.humanGate);
    const workflowKey =
      asString(summary.workflowKey) ?? asString(payload.workflowKey);
    const workflowVersion =
      typeof summary.workflowVersion === "number"
        ? summary.workflowVersion
        : null;
    const acceptanceCriteria =
      asStringArray(summary.acceptanceCriteria).length > 0
        ? asStringArray(summary.acceptanceCriteria)
        : asStringArray(payload.acceptanceCriteria);
    const estimatedMaxTokens =
      typeof summary.estimatedMaxTokens === "number"
        ? summary.estimatedMaxTokens
        : typeof payload.estimatedMaxTokens === "number"
          ? payload.estimatedMaxTokens
          : null;
    const nodes: PreviewNode[] = Array.isArray(summary.nodes)
      ? summary.nodes
          .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === "object"))
          .map((n) => {
            const redactedPersonal = isRedactedPersonalBackend(n);
            return {
              nodeKey: typeof n.nodeKey === "string" ? n.nodeKey : undefined,
              roleKey: typeof n.roleKey === "string" ? n.roleKey : undefined,
              profileId:
                typeof n.profileId === "string" ? n.profileId : undefined,
              backendProfileId:
                typeof n.backendProfileId === "string"
                  ? n.backendProfileId
                  : undefined,
              displayName:
                !redactedPersonal && typeof n.displayName === "string"
                  ? n.displayName
                  : undefined,
              kind: asBackendKind(n.kind),
              model:
                !redactedPersonal && typeof n.model === "string"
                  ? n.model
                  : undefined,
              dataBoundary: asDataBoundary(n.dataBoundary),
              billingKind: asBillingKind(n.billingKind),
              billingOwner: n.billingOwner,
              ownerUserId:
                typeof n.ownerUserId === "string" ? n.ownerUserId : undefined,
              redactedPersonal,
            };
          })
      : [];
    const inputRevisions = asRevisionRefs(summary.inputRevisions);
    const inputRevisionIds =
      inputRevisions.length === 0
        ? asStringArray(summary.inputRevisionIds ?? payload.inputRevisionIds)
        : [];
    const dependencies = asDependencies(
      summary.dependencies ?? payload.dependencies,
    );
    const topBoundary = nodes.length === 0 ? asDataBoundary(summary.dataBoundary) : undefined;
    const topBilling = nodes.length === 0 ? asBillingKind(summary.billingKind) : undefined;

    return (
      <div
        data-testid="v2-action-preview-start"
        className="space-y-2.5 text-xs"
      >
        {title ? (
          <p className="font-medium text-foreground">{title}</p>
        ) : null}
        {description ? (
          <p className="whitespace-pre-wrap text-muted-foreground leading-relaxed">
            {description}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5">
          {lockedProjectId ? (
            <Badge
              variant="outline"
              size="sm"
              data-testid="v2-preview-project-id"
              className="font-mono"
            >
              {projectName
                ? `${projectName} (${lockedProjectId})`
                : `project:${lockedProjectId}`}
            </Badge>
          ) : null}
          {workflowKey ? (
            <Badge variant="outline" size="sm" className="font-mono">
              {workflowVersion !== null
                ? `${workflowKey} v${workflowVersion}`
                : workflowKey}
            </Badge>
          ) : null}
          {humanGateLabel ? (
            <Badge
              variant="warning"
              size="sm"
              data-testid="v2-preview-human-gate"
              className="font-mono"
            >
              {t("workspace:v2.actions.humanGatePolicy", {
                policy: humanGateLabel,
                defaultValue: `Gate: ${humanGateLabel}`,
              })}
            </Badge>
          ) : null}
          {estimatedMaxTokens !== null ? (
            <Badge variant="outline" size="sm" className="font-mono tabular-nums">
              {t("workspace:v2.actions.estimatedBudget", {
                tokens: estimatedMaxTokens.toLocaleString(),
                defaultValue: `Budget ≤ ${estimatedMaxTokens.toLocaleString()} tok`,
              })}
            </Badge>
          ) : null}
          {topBoundary ? (
            <Badge variant="secondary" size="sm">
              {dataBoundaryLabel(topBoundary, t)}
            </Badge>
          ) : null}
          {topBilling ? (
            <Badge variant="secondary" size="sm">
              {billingKindLabel(topBilling, t)}
            </Badge>
          ) : null}
        </div>

        {acceptanceCriteria.length > 0 ? (
          <div
            data-testid="v2-preview-acceptance-criteria"
            className="space-y-1 rounded-md border border-border/70 bg-muted/25 p-2.5"
          >
            <div className="text-[11px] font-medium text-foreground">
              {t("workspace:v2.actions.criteriaListTitle", {
                count: acceptanceCriteria.length,
                defaultValue: `Acceptance criteria (${acceptanceCriteria.length})`,
              })}
            </div>
            <ol className="space-y-0.5 ps-4 list-decimal text-[11px] text-foreground/90">
              {acceptanceCriteria.map((criterion, idx) => (
                <li key={`${idx}-${criterion}`} className="break-words">
                  {criterion}
                </li>
              ))}
            </ol>
          </div>
        ) : null}

        {nodes.length > 0 ? (
          <div className="space-y-1" data-testid="v2-preview-nodes">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("workspace:v2.actions.nodeAssignmentsTitle", {
                defaultValue: "Node roles & execution backends",
              })}
            </div>
            {nodes.map((node, idx) => {
              const ownerLabel = formatBillingOwner(
                node.billingOwner ?? node.ownerUserId,
                node.redactedPersonal,
                t,
              );
              return (
                <div
                  key={`${node.nodeKey ?? idx}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-[11px]"
                >
                  <span className="font-mono font-medium text-foreground">
                    {node.nodeKey ?? `#${idx + 1}`}
                  </span>
                  {node.roleKey ? (
                    <Badge variant="outline" size="sm" className="font-mono">
                      {node.roleKey}
                    </Badge>
                  ) : null}
                  {node.displayName ? (
                    <span className="text-foreground">{node.displayName}</span>
                  ) : null}
                  {node.kind ? (
                    <Badge variant="outline" size="sm">
                      {backendKindLabel(node.kind, t)}
                    </Badge>
                  ) : null}
                  {node.model ? (
                    <span className="font-mono text-muted-foreground">
                      {node.model}
                    </span>
                  ) : null}
                  {node.dataBoundary ? (
                    <Badge variant="secondary" size="sm">
                      {dataBoundaryLabel(node.dataBoundary, t)}
                    </Badge>
                  ) : null}
                  {node.billingKind && !node.redactedPersonal ? (
                    <Badge variant="secondary" size="sm">
                      {billingKindLabel(node.billingKind, t)}
                    </Badge>
                  ) : null}
                  {ownerLabel ? (
                    <Badge
                      variant={node.redactedPersonal ? "warning" : "outline"}
                      size="sm"
                      className={node.redactedPersonal ? undefined : "font-mono"}
                    >
                      {node.redactedPersonal
                        ? ownerLabel
                        : t("workspace:v2.actions.billingOwnerLabel", {
                            owner: ownerLabel,
                            defaultValue: `payer:${ownerLabel}`,
                          })}
                    </Badge>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {inputRevisions.length > 0 || inputRevisionIds.length > 0 ? (
          <div className="space-y-1" data-testid="v2-preview-input-revisions">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("workspace:v2.actions.inputRevisionsTitle", {
                defaultValue: "Mounted input revisions",
              })}
            </div>
            <ul className="space-y-1">
              {inputRevisions.map((rev) => (
                <li
                  key={rev.revisionId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/35 px-2 py-1 font-mono text-[11px]"
                >
                  <span>
                    {rev.artifactKind ? `${rev.artifactKind} ` : ""}
                    {rev.revisionNo !== undefined ? `v${rev.revisionNo}` : shortSha256(rev.revisionId, 12)}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {rev.sha256 ? shortSha256(rev.sha256, 12) : shortSha256(rev.revisionId, 12)}
                    {rev.bytes !== undefined ? ` · ${formatBytes(rev.bytes)}` : ""}
                  </span>
                </li>
              ))}
              {inputRevisionIds.map((revId) => (
                <li
                  key={revId}
                  className="rounded bg-muted/35 px-2 py-1 font-mono text-[11px]"
                >
                  {shortSha256(revId, 16)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {dependencies.length > 0 ? (
          <div className="space-y-1" data-testid="v2-preview-dependencies">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("workspace:v2.actions.dependenciesTitle", {
                defaultValue: "Upstream dependencies",
              })}
            </div>
            <ul className="space-y-1">
              {dependencies.map((dep) => (
                <li
                  key={`${dep.upstreamTaskId}-${dep.outputPort}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/35 px-2 py-1 font-mono text-[11px]"
                >
                  <span>
                    {dep.upstreamTaskId} · port:{dep.outputPort}
                    {dep.unlockOn ? ` · ${dep.unlockOn}` : ""}
                  </span>
                  {dep.satisfiedRevisionId ? (
                    <Badge variant="success" size="sm" className="font-mono">
                      {shortSha256(dep.satisfiedRevisionId, 10)}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  }

  if (kind === "task.delivery.switch_backend") {
    const taskTitle = asString(summary.taskTitle);
    const nodeKey = asString(summary.nodeKey) ?? asString(payload.nodeKey);
    const rawTarget =
      summary.targetBackend && typeof summary.targetBackend === "object"
        ? (summary.targetBackend as Record<string, unknown>)
        : {};
    const mergedTarget = { ...summary, ...rawTarget };
    const redactedTarget = isRedactedPersonalBackend(mergedTarget);
    const targetBackend: PreviewBackendSummary = {
      profileId: redactedTarget
        ? undefined
        : (asString(rawTarget.profileId) ??
          asString(summary.targetBackendProfileId) ??
          asString(payload.targetBackendProfileId) ??
          undefined),
      displayName: redactedTarget
        ? undefined
        : (asString(rawTarget.displayName) ?? undefined),
      kind: asBackendKind(rawTarget.kind ?? summary.kind),
      model: redactedTarget
        ? undefined
        : (asString(rawTarget.model) ?? asString(summary.model) ?? undefined),
      dataBoundary: asDataBoundary(
        rawTarget.dataBoundary ?? summary.dataBoundary,
      ),
      billingKind: asBillingKind(rawTarget.billingKind ?? summary.billingKind),
    };
    const targetOwnerLabel = formatBillingOwner(
      rawTarget.billingOwner ?? summary.billingOwner ?? summary.ownerUserId,
      redactedTarget,
      t,
    );
    const fixedStandards = asFixedStandards(summary.fixedStandards);
    const carriedRevisions = asRevisionRefs(summary.carriedRevisions);
    const carriedFallbackIds =
      carriedRevisions.length === 0
        ? asStringArray(summary.carriedRevisionIds ?? payload.carriedRevisionIds)
        : [];
    const excludedSources = asStringArray(summary.excludedSources);
    const reason = asString(summary.reason) ?? asString(payload.reason);
    const titleFallback = asString(summary.title);

    return (
      <div
        data-testid="v2-action-preview-switch"
        className="space-y-2.5 text-xs"
      >
        {taskTitle || titleFallback ? (
          <p className="font-medium text-foreground">
            {taskTitle ?? titleFallback}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/40 px-2.5 py-1.5 text-[11px]">
          {nodeKey ? (
            <span className="font-mono font-medium text-foreground">
              {nodeKey}
            </span>
          ) : null}
          {targetBackend.displayName ? (
            <span className="font-medium text-foreground">
              {targetBackend.displayName}
            </span>
          ) : null}
          {targetBackend.kind ? (
            <Badge variant="outline" size="sm">
              {backendKindLabel(targetBackend.kind, t)}
            </Badge>
          ) : null}
          {targetBackend.model ? (
            <span className="font-mono text-muted-foreground">
              {targetBackend.model}
            </span>
          ) : null}
          {targetBackend.dataBoundary ? (
            <Badge variant="secondary" size="sm">
              {dataBoundaryLabel(targetBackend.dataBoundary, t)}
            </Badge>
          ) : null}
          {targetBackend.billingKind && !redactedTarget ? (
            <Badge variant="secondary" size="sm">
              {billingKindLabel(targetBackend.billingKind, t)}
            </Badge>
          ) : null}
          {targetOwnerLabel ? (
            <Badge
              variant={redactedTarget ? "warning" : "outline"}
              size="sm"
              className={redactedTarget ? undefined : "font-mono"}
            >
              {redactedTarget
                ? targetOwnerLabel
                : t("workspace:v2.actions.billingOwnerLabel", {
                    owner: targetOwnerLabel,
                    defaultValue: `payer:${targetOwnerLabel}`,
                  })}
            </Badge>
          ) : null}
        </div>

        {/* Server-returned fixed standards / mounted process docs */}
        <div className="space-y-1" data-testid="v2-preview-fixed-standards">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("workspace:v2.actions.fixedStandardsTitle", {
              defaultValue: "Fixed standards passed (server-locked)",
            })}
          </div>
          {fixedStandards.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t("workspace:v2.actions.noFixedStandards", {
                defaultValue: "None",
              })}
            </p>
          ) : (
            <ul className="space-y-1">
              {fixedStandards.map((std) => (
                <li
                  key={std.revisionId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/30 px-2 py-1 text-[11px]"
                >
                  <span className="font-medium text-foreground">{std.title}</span>
                  <span className="font-mono text-muted-foreground">
                    {std.revisionNo !== undefined ? `v${std.revisionNo}` : ""}
                    {std.sha256 ? ` · ${shortSha256(std.sha256, 12)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Explicitly selected carried revisions */}
        <div className="space-y-1" data-testid="v2-preview-carried-revisions">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("workspace:v2.actions.carriedRevisionsTitle", {
              defaultValue: "Explicitly carried revisions",
            })}
          </div>
          {carriedRevisions.length === 0 && carriedFallbackIds.length === 0 ? (
            <Badge variant="outline" size="sm">
              {t("workspace:v2.actions.noCarriedRevisions", {
                defaultValue: "No carried revisions",
              })}
            </Badge>
          ) : (
            <ul className="space-y-1">
              {carriedRevisions.map((rev) => (
                <li
                  key={rev.revisionId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/30 px-2 py-1 font-mono text-[11px]"
                >
                  <span>
                    {rev.artifactKind ? `${rev.artifactKind} ` : ""}
                    {rev.revisionNo !== undefined
                      ? `v${rev.revisionNo}`
                      : shortSha256(rev.revisionId, 12)}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {rev.sha256
                      ? shortSha256(rev.sha256, 12)
                      : shortSha256(rev.revisionId, 12)}
                    {rev.bytes !== undefined
                      ? ` · ${formatBytes(rev.bytes)}`
                      : ""}
                  </span>
                </li>
              ))}
              {carriedFallbackIds.map((revId) => (
                <li
                  key={revId}
                  className="rounded bg-muted/30 px-2 py-1 font-mono text-[11px]"
                >
                  {shortSha256(revId, 16)}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Excluded sources */}
        {excludedSources.length > 0 ? (
          <div className="space-y-1" data-testid="v2-preview-excluded-sources">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("workspace:v2.actions.excludedSourcesTitle", {
                defaultValue: "Explicitly excluded from handoff",
              })}
            </div>
            <div className="flex flex-wrap gap-1">
              {excludedSources.map((source) => (
                <Badge key={source} variant="outline" size="sm">
                  {excludedSourceLabel(source, t)}
                </Badge>
              ))}
            </div>
          </div>
        ) : null}

        {reason ? (
          <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-[11px]">
            <span className="font-medium text-muted-foreground">
              {t("workspace:v2.actions.reasonLabel", { defaultValue: "Reason:" })}{" "}
            </span>
            <span className="text-foreground">{reason}</span>
          </div>
        ) : null}
      </div>
    );
  }

  if (kind === "dependency.contract.create") {
    const upstreamTaskId =
      asString(summary.upstreamTaskId) ?? asString(payload.upstreamTaskId);
    const downstreamTaskId =
      asString(summary.downstreamTaskId) ?? asString(payload.downstreamTaskId);
    const outputPort =
      asString(summary.outputPort) ?? asString(payload.outputPort);
    const unlockOn = asString(summary.unlockOn) ?? asString(payload.unlockOn);
    const repoId = asString(summary.repoId) ?? asString(payload.repoId);
    const targetRef =
      asString(summary.targetRef) ?? asString(payload.targetRef);
    const rawEpoch = summary.expectedEpoch ?? payload.expectedEpoch;
    const expectedEpoch =
      typeof rawEpoch === "number" && Number.isFinite(rawEpoch)
        ? rawEpoch
        : typeof rawEpoch === "string" && rawEpoch.length > 0
          ? rawEpoch
          : null;

    return (
      <dl
        data-testid="v2-action-preview-dependency"
        className="grid grid-cols-1 gap-2 rounded-md border border-border/70 bg-muted/30 p-2.5 text-[11px] sm:grid-cols-2"
      >
        <div>
          <dt className="text-muted-foreground">
            {t("workspace:v2.actions.dependencyUpstream", {
              defaultValue: "Upstream task",
            })}
          </dt>
          <dd className="font-mono text-foreground">{upstreamTaskId ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {t("workspace:v2.actions.dependencyDownstream", {
              defaultValue: "Downstream task",
            })}
          </dt>
          <dd className="font-mono text-foreground">
            {downstreamTaskId ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {t("workspace:v2.actions.dependencyPort", {
              defaultValue: "Output port",
            })}
          </dt>
          <dd className="font-mono text-foreground">{outputPort ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {t("workspace:v2.actions.dependencyUnlockOn", {
              defaultValue: "Unlock condition",
            })}
          </dt>
          <dd className="font-mono text-foreground">{unlockOn ?? "—"}</dd>
        </div>
        {unlockOn === "pr_merged" ? (
          <>
            <div data-testid="v2-preview-dep-repo">
              <dt className="text-muted-foreground">
                {t("workspace:v2.actions.dependencyRepoId", {
                  defaultValue: "Repository",
                })}
              </dt>
              <dd className="font-mono text-foreground">{repoId ?? "—"}</dd>
            </div>
            <div data-testid="v2-preview-dep-target-ref">
              <dt className="text-muted-foreground">
                {t("workspace:v2.actions.dependencyTargetRef", {
                  defaultValue: "Target ref",
                })}
              </dt>
              <dd className="font-mono text-foreground">{targetRef ?? "—"}</dd>
            </div>
          </>
        ) : null}
        {expectedEpoch !== null ? (
          <div data-testid="v2-preview-dep-epoch">
            <dt className="text-muted-foreground">
              {t("workspace:v2.actions.dependencyExpectedEpoch", {
                defaultValue: "Expected writer epoch",
              })}
            </dt>
            <dd className="font-mono text-foreground tabular-nums">
              {expectedEpoch}
            </dd>
          </div>
        ) : null}
      </dl>
    );
  }

  const title = asString(payload.title) ?? asString(summary.title);
  const description =
    asString(payload.description) ?? asString(summary.description);
  const topBoundary = asDataBoundary(summary.dataBoundary);
  const topBilling = asBillingKind(summary.billingKind);

  return (
    <div className="space-y-1.5 text-xs">
      {title ? <p className="font-medium text-foreground">{title}</p> : null}
      {description ? (
        <p className="whitespace-pre-wrap text-muted-foreground">
          {description}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {topBoundary ? (
          <Badge variant="secondary" size="sm">
            {dataBoundaryLabel(topBoundary, t)}
          </Badge>
        ) : null}
        {topBilling ? (
          <Badge variant="secondary" size="sm">
            {billingKindLabel(topBilling, t)}
          </Badge>
        ) : null}
      </div>
    </div>
  );
}

export const V2ActionPreview = V2ActionPreviewSummary;
