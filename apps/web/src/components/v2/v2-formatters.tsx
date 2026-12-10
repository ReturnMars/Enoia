import type { TFunction } from "i18next";
import type { ComponentPropsWithoutRef } from "react";
import { extractV2ErrorCode } from "@/fetchers/v2/v2-http";
import type {
  V2ActionStatus,
  V2BackendKind,
  V2BillingKind,
  V2BillingOwner,
  V2Capability,
  V2DataBoundary,
  V2Disposition,
  V2LibraryKind,
  V2LibraryLifecycleState,
  V2LineDiff,
  V2Stage,
  V2UsageMetrics,
} from "@/types/v2";

const ALLOWED_MARKDOWN_LINK_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
]);

export function sanitizeMarkdownHref(
  rawHref: string | null | undefined,
): string | null {
  if (typeof rawHref !== "string") return null;
  // Strip ASCII control characters and surrounding whitespace before parsing protocol.
  let cleaned = "";
  for (const ch of rawHref) {
    const code = ch.charCodeAt(0);
    if (code > 0x1f && code !== 0x7f) {
      cleaned += ch;
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_MARKDOWN_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export const V2_SAFE_MARKDOWN_COMPONENTS = {
  img: ({ alt }: ComponentPropsWithoutRef<"img">) => (
    <span
      data-testid="v2-markdown-image-placeholder"
      className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
    >
      {alt ? `[Image: ${alt}]` : "[Image]"}
    </span>
  ),
  a: ({ href, children }: ComponentPropsWithoutRef<"a">) => {
    const safeHref = sanitizeMarkdownHref(href);
    if (!safeHref) {
      return <span data-testid="v2-markdown-unsafe-link">{children}</span>;
    }
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="underline decoration-muted-foreground/60 underline-offset-2 hover:text-foreground"
      >
        {children}
      </a>
    );
  },
};

/** Computes a linear-size line diff matching the backend `lineDiff` patch convention. */
export function computeLineDiff(before: string, after: string): V2LineDiff {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  let tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - tail - 1] === b[b.length - tail - 1]
  ) {
    tail++;
  }
  return {
    startLine: head + 1,
    removed: a.slice(head, a.length - tail),
    added: b.slice(head, b.length - tail),
  };
}

export function shortSha256(hash: string | null | undefined, len = 12): string {
  if (!hash) return "—";
  return hash.slice(0, len);
}

export function formatBytes(bytes: number | string | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  const num = typeof bytes === "string" ? Number(bytes) : bytes;
  if (!Number.isFinite(num) || num < 0) return "—";
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KiB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Formats server-reported token usage without fabricating totals or substituting 0 for missing counts.
 * - Both sides missing and no explicit total => returns null (callers show "Not reported").
 * - Explicit total or both input & output finite => includes total and marks any missing side "Not reported".
 * - Only one side finite and no explicit total => displays breakdown with the missing side explicitly labeled "Not reported" (never a bare total or 0).
 */
export function formatReportedTokenUsage(
  usage: V2UsageMetrics | null | undefined,
  notReportedLabel = "Not reported",
): string | null {
  if (!usage || typeof usage !== "object") return null;
  const input =
    typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens)
      ? usage.inputTokens
      : typeof usage.promptTokens === "number" &&
          Number.isFinite(usage.promptTokens)
        ? usage.promptTokens
        : null;
  const output =
    typeof usage.outputTokens === "number" &&
    Number.isFinite(usage.outputTokens)
      ? usage.outputTokens
      : typeof usage.completionTokens === "number" &&
          Number.isFinite(usage.completionTokens)
        ? usage.completionTokens
        : null;
  const explicitTotal =
    typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)
      ? usage.totalTokens
      : null;

  if (explicitTotal === null && input === null && output === null) return null;

  const inText = input !== null ? input.toLocaleString() : notReportedLabel;
  const outText = output !== null ? output.toLocaleString() : notReportedLabel;

  if (explicitTotal !== null) {
    if (input === null && output === null) {
      return explicitTotal.toLocaleString();
    }
    return `${explicitTotal.toLocaleString()} (${inText} in / ${outText} out)`;
  }
  if (input !== null && output !== null) {
    return `${(input + output).toLocaleString()} (${inText} in / ${outText} out)`;
  }
  return `${inText} in / ${outText} out`;
}

export function getBillingKindFromOwner(
  owner: V2BillingOwner | null | undefined,
): V2BillingKind | null {
  if (!owner || typeof owner !== "object") return null;
  if (owner.kind === "workspace" || owner.kind === "personal") {
    return owner.kind;
  }
  return null;
}

export type BadgeTone =
  | "default"
  | "secondary"
  | "outline"
  | "info"
  | "success"
  | "warning"
  | "error";

export function stageBadgeTone(stage: V2Stage): BadgeTone {
  switch (stage) {
    case "done":
      return "success";
    case "waiting_acceptance":
      return "warning";
    case "in_review":
    case "in_progress":
      return "info";
    case "ready":
      return "outline";
    default:
      return "secondary";
  }
}

export function dispositionBadgeTone(disposition: V2Disposition): BadgeTone {
  switch (disposition) {
    case "blocked":
      return "error";
    case "cancelled":
      return "secondary";
    default:
      return "success";
  }
}

export function actionStatusBadgeTone(status: V2ActionStatus | string): BadgeTone {
  switch (status) {
    case "pending":
      return "info";
    case "confirmed":
      return "success";
    case "expired":
      return "warning";
    case "conflict":
      return "error";
    default:
      return "secondary";
  }
}

export function libraryStateBadgeTone(state: V2LibraryLifecycleState): BadgeTone {
  switch (state) {
    case "published":
      return "success";
    case "in_review":
      return "info";
    case "draft":
      return "warning";
    default:
      return "secondary";
  }
}

export function reviewVerdictBadgeTone(verdict: string): BadgeTone {
  switch (verdict) {
    case "approve":
    case "pass":
      return "success";
    case "request_changes":
    case "fail":
      return "warning";
    case "parse_failed":
    case "failed":
      return "error";
    default:
      return "secondary";
  }
}

export function attemptStateBadgeTone(state: string): BadgeTone {
  switch (state) {
    case "succeeded":
      return "success";
    case "running":
    case "queued":
      return "info";
    case "stopping":
    case "reconcile_required":
      return "warning";
    case "failed":
    case "timed_out":
      return "error";
    default:
      return "secondary";
  }
}

export function stageLabel(stage: V2Stage, t: TFunction): string {
  return t(`workspace:v2.stages.${stage}`, { defaultValue: stage });
}

export function dispositionLabel(
  disposition: V2Disposition,
  t: TFunction,
): string {
  return t(`workspace:v2.dispositions.${disposition}`, {
    defaultValue: disposition,
  });
}

export function backendKindLabel(kind: V2BackendKind, t: TFunction): string {
  return t(`workspace:v2.backendKinds.${kind}`, {
    defaultValue: kind === "direct_llm_api" ? "Direct LLM API" : "ACP Runtime",
  });
}

export function dataBoundaryLabel(
  boundary: V2DataBoundary,
  t: TFunction,
): string {
  return t(`workspace:v2.dataBoundaries.${boundary}`, {
    defaultValue: boundary,
  });
}

export function billingKindLabel(
  billing: V2BillingKind,
  t: TFunction,
): string {
  return t(`workspace:v2.billingKinds.${billing}`, {
    defaultValue: billing === "workspace" ? "Workspace" : "Personal",
  });
}

export function capabilityLabel(cap: V2Capability, t: TFunction): string {
  return t(`workspace:v2.capabilities.${cap}`, { defaultValue: cap });
}

export function libraryKindLabel(kind: V2LibraryKind, t: TFunction): string {
  return t(`workspace:v2.libraries.kinds.${kind}`, { defaultValue: kind });
}

export function libraryStateLabel(
  state: V2LibraryLifecycleState,
  t: TFunction,
): string {
  return t(`workspace:v2.libraries.states.${state}`, { defaultValue: state });
}

export function actionStatusLabel(
  status: V2ActionStatus | string,
  t: TFunction,
): string {
  return t(`workspace:v2.actions.statuses.${status}`, { defaultValue: status });
}

export function commandLabel(command: string, t: TFunction): string {
  const key = command.replaceAll(".", "_");
  return t(`workspace:v2.commands.${key}`, { defaultValue: command });
}

export function resolveV2CodeLabel(
  code: string | null | undefined,
  t: TFunction,
): string {
  if (!code) return "";
  return t(`workspace:v2.codes.${code}`, { defaultValue: code });
}

export function resolveV2ErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  t: TFunction,
): string {
  const code = extractV2ErrorCode(error);
  if (code) {
    const localized = t(`workspace:v2.codes.${code}`, { defaultValue: "" });
    if (localized) return localized;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return t(fallbackKey, { defaultValue: fallbackDefault });
}
