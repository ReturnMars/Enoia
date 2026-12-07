import enUS from "@i18n/en-US.json";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { TaskRun, TaskRunEvent } from "@/types/runtime";
import { extractMergedLogEntries, formatLogSeqRange } from "./run-event-utils";
import { RunLogsTab } from "./run-logs-tab";

function resolveTranslation(
  key: string,
  options?: Record<string, unknown>,
): string {
  const [namespace, rest] = key.includes(":")
    ? key.split(":", 2)
    : ["common", key];
  const segments = rest.split(".");
  let current: unknown = (enUS as Record<string, unknown>)[namespace];
  for (const segment of segments) {
    if (typeof current === "object" && current !== null && segment in current) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      current = undefined;
      break;
    }
  }
  const template =
    typeof current === "string"
      ? current
      : typeof options?.defaultValue === "string"
        ? options.defaultValue
        : key;

  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) => {
    const val = options?.[token];
    return val !== undefined && val !== null ? String(val) : "";
  });
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: resolveTranslation,
    i18n: { language: "en-US", resolvedLanguage: "en-US" },
  }),
}));

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    runId: "run-log-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    nodeId: "node-1",
    initiatedBy: "user-1",
    role: "developer",
    status: "running",
    fence: 1,
    localExecId: "exec-1",
    leaseExpiresAt: null,
    releasedAt: null,
    releaseReason: null,
    releaseEvidence: null,
    lastAckedSeq: 25,
    createdAt: "2026-12-07T03:00:00.000Z",
    updatedAt: "2026-12-07T03:01:00.000Z",
    snapshot: {
      runId: "run-log-1",
      taskId: "task-1",
      projectId: "proj-1",
      role: "developer",
      repoId: "orbyt-core",
      baseCommit: "a".repeat(40),
      timeoutSec: 1200,
      allowedPathsHint: [],
      agent: "claude-code",
    },
    resultSummary: null,
    delivery: null,
    ...overrides,
  };
}

function makeEvent(
  seq: number,
  overrides: Partial<TaskRunEvent> = {},
): TaskRunEvent {
  return {
    runId: "run-log-1",
    seq,
    fence: 1,
    kind: "log",
    data: { eventType: "message_delta", text: "" },
    payloadHash: `hash-${seq}`,
    createdAt: new Date(Date.UTC(2026, 11, 7, 3, 0, seq)).toISOString(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RunLogsTab & extractMergedLogEntries", () => {
  it("merges consecutive message_delta chunks seamlessly without injecting extra newlines and displays seq range #16–18", () => {
    const events: TaskRunEvent[] = [
      makeEvent(16, {
        data: { eventType: "message_delta", text: "检查 " },
      }),
      makeEvent(17, {
        data: { eventType: "message_delta", text: "`hello-a" },
      }),
      makeEvent(18, {
        data: { eventType: "message_delta", text: ".txt`" },
      }),
    ];

    const merged = extractMergedLogEntries(events);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      seqStart: 16,
      seqEnd: 18,
      eventCount: 3,
      eventType: "message_delta",
      text: "检查 `hello-a.txt`",
    });
    expect(formatLogSeqRange(16, 16)).toBe("#16");
    expect(formatLogSeqRange(16, 18)).toBe("#16–18");

    render(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 18 })}
        events={events}
        isLoadingMore={false}
      />,
    );

    const renderedEntries = screen.getAllByTestId("run-log-entry");
    expect(renderedEntries).toHaveLength(1);
    expect(
      within(renderedEntries[0]!).getByTestId("run-log-seq"),
    ).toHaveTextContent("#16–18");
    expect(renderedEntries[0]!.querySelector("pre")?.textContent).toBe(
      "检查 `hello-a.txt`",
    );
    expect(screen.getByTestId("logs-count")).toHaveTextContent("(1 / 3)");
  });

  it("preserves whitespace-only message_delta tokens (spaces/newlines) and renders HTML-like text safely as plain text", () => {
    const events: TaskRunEvent[] = [
      makeEvent(10, {
        data: { eventType: "message_delta", text: "第一行" },
      }),
      makeEvent(11, {
        data: { eventType: "message_delta", text: "\n" },
      }),
      makeEvent(12, {
        data: {
          eventType: "message_delta",
          text: '<img src=x onerror="alert(1)">',
        },
      }),
    ];

    render(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 12 })}
        events={events}
        isLoadingMore={false}
      />,
    );

    const entries = screen.getAllByTestId("run-log-entry");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.querySelector("img")).toBeNull();
    expect(entries[0]!.querySelector("pre")?.textContent).toBe(
      '第一行\n<img src=x onerror="alert(1)">',
    );
  });

  it("splits message_delta paragraphs whenever interrupted by tool_call, error, terminal, different stream/level, or toolName", () => {
    const events: TaskRunEvent[] = [
      makeEvent(1, { data: { eventType: "message_delta", text: "Start " } }),
      makeEvent(2, { data: { eventType: "message_delta", text: "check" } }),
      makeEvent(3, {
        data: {
          eventType: "tool_call",
          tool: "read_file",
          text: "docs/hello-a.txt",
        },
      }),
      makeEvent(4, {
        data: { eventType: "message_delta", text: "After tool " },
      }),
      makeEvent(5, { data: { eventType: "message_delta", text: "ok" } }),
      makeEvent(6, {
        data: { eventType: "error", message: "Transient warning" },
      }),
      makeEvent(7, {
        data: {
          eventType: "message_delta",
          stream: "stdout",
          text: "stdout-1",
        },
      }),
      makeEvent(8, {
        data: {
          eventType: "message_delta",
          stream: "stderr",
          text: "stderr-1",
        },
      }),
      makeEvent(9, {
        data: { eventType: "message_delta", toolName: "bash", text: "run cmd" },
      }),
      makeEvent(10, {
        kind: "terminal",
        data: { outcome: "succeeded" },
      }),
    ];

    render(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 10, status: "succeeded" })}
        events={events}
        isLoadingMore={false}
      />,
    );

    const entries = screen.getAllByTestId("run-log-entry");
    expect(entries).toHaveLength(8);
    expect(
      entries.map((el) => within(el).getByTestId("run-log-seq").textContent),
    ).toEqual(["#1–2", "#3", "#4–5", "#6", "#7", "#8", "#9", "#10"]);
    expect(entries[0]!.querySelector("pre")?.textContent).toBe("Start check");
    expect(entries[2]!.querySelector("pre")?.textContent).toBe("After tool ok");
    expect(entries[7]!.querySelector("pre")?.textContent).toBe(
      "Run settled: succeeded",
    );
    expect(screen.getByTestId("logs-count")).toHaveTextContent("(8 / 10)");
  });

  it("retains the truncated indicator on a merged block when any constituent chunk has truncated: true", () => {
    const events: TaskRunEvent[] = [
      makeEvent(20, {
        data: { eventType: "message_delta", text: "part-1 " },
      }),
      makeEvent(21, {
        data: { eventType: "message_delta", text: "part-2..." },
        truncated: true,
      }),
      makeEvent(22, {
        data: { eventType: "message_delta", text: " tail" },
      }),
    ];

    render(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 22 })}
        events={events}
        isLoadingMore={false}
      />,
    );

    expect(screen.getByTestId("logs-truncated-badge")).toBeInTheDocument();
    const entries = screen.getAllByTestId("run-log-entry");
    expect(entries).toHaveLength(1);
    expect(
      within(entries[0]!).getByTestId("run-log-entry-truncated"),
    ).toBeInTheDocument();
    expect(entries[0]!.querySelector("pre")?.textContent).toBe(
      "part-1 part-2... tail",
    );
  });

  it("computes hasMoreEvents from raw events max seq even when logs are merged into a single block", () => {
    const onLoadMore = vi.fn();
    const events: TaskRunEvent[] = [
      makeEvent(16, { data: { eventType: "message_delta", text: "A" } }),
      makeEvent(17, { data: { eventType: "message_delta", text: "B" } }),
      makeEvent(18, { data: { eventType: "message_delta", text: "C" } }),
    ];

    // run.lastAckedSeq === 18 matches raw lastLoadedSeq === 18 -> no Load more button
    const { rerender } = render(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 18 })}
        events={events}
        isLoadingMore={false}
        onLoadMore={onLoadMore}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /Load more events/i }),
    ).toBeNull();

    // run.lastAckedSeq === 20 > raw lastLoadedSeq === 18 -> shows Load more button
    rerender(
      <RunLogsTab
        run={makeRun({ lastAckedSeq: 20 })}
        events={events}
        isLoadingMore={false}
        onLoadMore={onLoadMore}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Load more events/i }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
