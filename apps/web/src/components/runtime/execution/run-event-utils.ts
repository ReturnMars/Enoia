import type {
  RunDiffData,
  RunTestResultData,
  RunUsageData,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";

export type NormalizedPhaseStep = {
  seq: number;
  phase: string;
  title?: string;
  message?: string;
  status?: string;
  createdAt: string;
  truncated?: boolean;
  entries?: Array<{
    order: number;
    content?: string;
    priority?: string;
    status?: string;
  }>;
};

export type NormalizedLogEntry = {
  seq: number;
  kind: "log" | "terminal";
  eventType: string;
  level: "info" | "warn" | "error" | "tool";
  stream?: string;
  deltaKind?: string;
  tool?: string;
  status?: string;
  text: string;
  createdAt: string;
  truncated?: boolean;
};

export type MergedLogEntry = {
  seqStart: number;
  seqEnd: number;
  eventCount: number;
  kind: "log" | "terminal";
  eventType: string;
  level: "info" | "warn" | "error" | "tool";
  stream?: string;
  deltaKind?: string;
  tool?: string;
  status?: string;
  text: string;
  firstCreatedAt: string;
  lastCreatedAt: string;
  truncated?: boolean;
};

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

function isRunDiffData(value: unknown): value is RunDiffData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.baseCommit === "string" &&
    Array.isArray(candidate.files) &&
    typeof candidate.totalFiles === "number" &&
    typeof candidate.totalAdditions === "number" &&
    typeof candidate.totalDeletions === "number" &&
    typeof candidate.patchSummary === "string"
  );
}

function isRunTestResultData(value: unknown): value is RunTestResultData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.command === "string" &&
    (candidate.exitCode === null || typeof candidate.exitCode === "number") &&
    typeof candidate.passed === "boolean" &&
    typeof candidate.outputSummary === "string"
  );
}

function isRunUsageData(value: unknown): value is RunUsageData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.available === "boolean";
}

export function extractDiffSummary(
  run: TaskRun | null | undefined,
  events: readonly TaskRunEvent[],
): RunDiffData | null {
  if (run?.resultSummary?.diffSummary) {
    return run.resultSummary.diffSummary;
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.kind === "diff" && isRunDiffData(event.data)) {
      return event.data;
    }
  }
  return null;
}

export function extractTestSummary(
  run: TaskRun | null | undefined,
  events: readonly TaskRunEvent[],
): RunTestResultData | null {
  if (run?.resultSummary?.testSummary) {
    return run.resultSummary.testSummary;
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.kind === "test_result" && isRunTestResultData(event.data)) {
      return event.data;
    }
  }
  return null;
}

export function extractUsageSummary(
  run: TaskRun | null | undefined,
  events: readonly TaskRunEvent[],
): RunUsageData | null {
  if (run?.resultSummary?.usage) {
    return run.resultSummary.usage;
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.kind === "usage" && isRunUsageData(event.data)) {
      return event.data;
    }
  }
  return null;
}

export function extractPhaseSteps(
  events: readonly TaskRunEvent[],
): NormalizedPhaseStep[] {
  const steps: NormalizedPhaseStep[] = [];
  for (const event of events) {
    if (event.kind !== "phase") continue;
    const data = event.data;
    const phase =
      asString(data.phase) ??
      asString(data.status) ??
      asString(data.kind) ??
      "phase";
    const title = asString(data.title);
    const message = asString(data.message) ?? asString(data.text);
    const status = asString(data.status);
    const rawEntries = Array.isArray(data.entries) ? data.entries : undefined;
    const entries = rawEntries
      ? rawEntries
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" && item !== null && !Array.isArray(item),
          )
          .map((item, order) => ({
            order,
            content: asString(item.content),
            priority: asString(item.priority),
            status: asString(item.status),
          }))
      : undefined;

    steps.push({
      seq: event.seq,
      phase,
      title,
      message,
      status,
      createdAt: event.createdAt,
      truncated: event.truncated,
      entries,
    });
  }
  return steps;
}

function normalizeLogOrTerminalEvent(
  event: TaskRunEvent,
): NormalizedLogEntry | null {
  if (event.kind !== "log" && event.kind !== "terminal") return null;
  const data = event.data;

  if (event.kind === "terminal") {
    const outcome = asString(data.outcome) ?? "terminal";
    const errCode = asString(data.errorCode);
    const errMsg = asString(data.errorMessage);
    const text = errMsg
      ? `${outcome}${errCode ? ` (${errCode})` : ""}: ${errMsg}`
      : `Run settled: ${outcome}`;
    return {
      seq: event.seq,
      kind: "terminal",
      eventType: "terminal",
      level:
        outcome === "succeeded"
          ? "info"
          : outcome === "cancelled"
            ? "warn"
            : "error",
      text,
      createdAt: event.createdAt,
      truncated: event.truncated,
    };
  }

  const eventType =
    asString(data.eventType) ??
    asString(data.badge) ??
    asString(data.level) ??
    asString(data.kind) ??
    "log";
  const tool =
    asString(data.tool) ??
    asString(data.toolName) ??
    asString(data.tool_name) ??
    asString(data.title);
  const stream = asString(data.stream);
  const rawKind = asString(data.kind);
  const deltaKind =
    rawKind && rawKind !== "message_delta" ? rawKind : undefined;
  const status = asString(data.status);

  const isMessageDelta = eventType === "message_delta";
  const rawDeltaText =
    typeof data.text === "string"
      ? data.text
      : typeof data.message === "string"
        ? data.message
        : undefined;
  const text = isMessageDelta
    ? (rawDeltaText ?? asString(data.title) ?? asString(data.code) ?? "")
    : (asString(data.text) ??
      asString(data.message) ??
      asString(data.title) ??
      asString(data.code) ??
      eventType);

  let level: NormalizedLogEntry["level"] = "info";
  if (eventType === "error" || asString(data.level) === "error") {
    level = "error";
  } else if (
    eventType === "notice" ||
    asString(data.level) === "warn" ||
    asString(data.level) === "warning"
  ) {
    level = "warn";
  } else if (
    eventType === "tool_call" ||
    eventType === "tool_call_update" ||
    Boolean(tool)
  ) {
    level = "tool";
  }

  return {
    seq: event.seq,
    kind: "log",
    eventType,
    level,
    stream,
    deltaKind,
    tool,
    status,
    text,
    createdAt: event.createdAt,
    truncated: event.truncated,
  };
}

function isMergeableMessageDelta(
  entry: Pick<NormalizedLogEntry, "kind" | "eventType" | "level" | "tool">,
): boolean {
  return (
    entry.kind === "log" &&
    entry.eventType === "message_delta" &&
    entry.level === "info" &&
    !entry.tool
  );
}

function canMergeMessageDeltaEntries(
  group: MergedLogEntry,
  next: NormalizedLogEntry,
): boolean {
  return (
    isMergeableMessageDelta(group) &&
    isMergeableMessageDelta(next) &&
    group.stream === next.stream &&
    group.deltaKind === next.deltaKind &&
    group.status === next.status
  );
}

export function extractLogEntries(
  events: readonly TaskRunEvent[],
): NormalizedLogEntry[] {
  const entries: NormalizedLogEntry[] = [];
  for (const event of events) {
    const normalized = normalizeLogOrTerminalEvent(event);
    if (normalized) {
      entries.push(normalized);
    }
  }
  return entries;
}

/**
 * Pure view-layer grouping that coalesces consecutive `message_delta` log
 * slices into coherent paragraphs without altering the underlying `events`
 * array or `seq` pagination cursors. Any non-`log` event (e.g. `phase`,
 * `terminal`) or non-mergeable log entry (`tool_call`, `notice`, `error`,
 * different `stream`/`level`, or tool-bearing entry) immediately breaks the
 * paragraph boundary.
 */
export function extractMergedLogEntries(
  events: readonly TaskRunEvent[],
): MergedLogEntry[] {
  const merged: MergedLogEntry[] = [];
  let activeDeltaGroup: MergedLogEntry | null = null;

  for (const event of events) {
    const normalized = normalizeLogOrTerminalEvent(event);
    if (!normalized) {
      // Non-log events (phase, diff, test_result, usage) break delta continuity.
      activeDeltaGroup = null;
      continue;
    }

    if (
      activeDeltaGroup &&
      canMergeMessageDeltaEntries(activeDeltaGroup, normalized)
    ) {
      activeDeltaGroup.seqEnd = normalized.seq;
      activeDeltaGroup.eventCount += 1;
      activeDeltaGroup.text += normalized.text;
      activeDeltaGroup.lastCreatedAt = normalized.createdAt;
      if (normalized.truncated) {
        activeDeltaGroup.truncated = true;
      }
      continue;
    }

    const nextGroup: MergedLogEntry = {
      seqStart: normalized.seq,
      seqEnd: normalized.seq,
      eventCount: 1,
      kind: normalized.kind,
      eventType: normalized.eventType,
      level: normalized.level,
      stream: normalized.stream,
      deltaKind: normalized.deltaKind,
      tool: normalized.tool,
      status: normalized.status,
      text: normalized.text,
      firstCreatedAt: normalized.createdAt,
      lastCreatedAt: normalized.createdAt,
      truncated: normalized.truncated,
    };
    merged.push(nextGroup);
    activeDeltaGroup = isMergeableMessageDelta(normalized) ? nextGroup : null;
  }

  return merged;
}

export function formatLogSeqRange(seqStart: number, seqEnd: number): string {
  return seqEnd > seqStart ? `#${seqStart}–${seqEnd}` : `#${seqStart}`;
}

export function shortSha(sha: string | null | undefined): string | null {
  if (!sha) return null;
  const trimmed = sha.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 8);
}

export function formatDurationMs(ms: number | undefined): string | null {
  const safe = asNonNegativeInt(ms);
  if (safe === undefined) return null;
  if (safe < 1_000) return `${safe}ms`;
  const seconds = safe / 1_000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return `${minutes}m ${remSeconds}s`;
}

export function formatCompactNumber(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat().format(value);
}

export function formatRelativeTimestamp(
  iso: string | null | undefined,
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
