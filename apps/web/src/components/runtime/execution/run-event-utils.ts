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
  eventType: string;
  level: "info" | "warn" | "error" | "tool";
  tool?: string;
  status?: string;
  text: string;
  createdAt: string;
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

export function extractLogEntries(
  events: readonly TaskRunEvent[],
): NormalizedLogEntry[] {
  const entries: NormalizedLogEntry[] = [];
  for (const event of events) {
    if (event.kind !== "log" && event.kind !== "terminal") continue;
    const data = event.data;

    if (event.kind === "terminal") {
      const outcome = asString(data.outcome) ?? "terminal";
      const errCode = asString(data.errorCode);
      const errMsg = asString(data.errorMessage);
      const text = errMsg
        ? `${outcome}${errCode ? ` (${errCode})` : ""}: ${errMsg}`
        : `Run settled: ${outcome}`;
      entries.push({
        seq: event.seq,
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
      });
      continue;
    }

    const eventType =
      asString(data.eventType) ??
      asString(data.level) ??
      asString(data.kind) ??
      "log";
    const tool = asString(data.tool) ?? asString(data.title);
    const status = asString(data.status);
    const text =
      asString(data.text) ??
      asString(data.message) ??
      asString(data.title) ??
      asString(data.code) ??
      eventType;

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

    entries.push({
      seq: event.seq,
      eventType,
      level,
      tool,
      status,
      text,
      createdAt: event.createdAt,
      truncated: event.truncated,
    });
  }
  return entries;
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
