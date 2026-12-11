import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  RunStatePayload,
  RunStreamStatus,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";
import { streamRunEvents } from "./stream-run-events";

function makeTextStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function makeEvent(
  seq: number,
  overrides: Partial<TaskRunEvent> = {},
): TaskRunEvent {
  return {
    runId: "run-1",
    seq,
    fence: 1,
    kind: "log",
    data: { eventType: "message_delta", text: `line-${seq}` },
    payloadHash: `hash-${seq}`,
    createdAt: "2026-12-06T12:00:00.000Z",
    ...overrides,
  };
}

function makeRun(overrides: Partial<TaskRun> = {}): TaskRun {
  return {
    runId: "run-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    taskId: "task-1",
    nodeId: "node-1",
    initiatedBy: "user-1",
    role: "developer",
    status: "running",
    fence: 1,
    localExecId: "exec-1",
    leaseExpiresAt: "2026-12-06T12:20:00.000Z",
    releasedAt: null,
    releaseReason: null,
    releaseEvidence: null,
    lastAckedSeq: 2,
    createdAt: "2026-12-06T12:00:00.000Z",
    updatedAt: "2026-12-06T12:00:05.000Z",
    snapshot: {
      runId: "run-1",
      taskId: "task-1",
      projectId: "proj-1",
      role: "developer",
      repoId: "enoia-core",
      baseCommit: "a".repeat(40),
      timeoutSec: 1200,
      allowedPathsHint: [],
    },
    resultSummary: null,
    delivery: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("streamRunEvents", () => {
  it("parses run_event and run_state frames, ignores keepalive comments, and does not advance cursor on run_state", async () => {
    const ev1 = makeEvent(1);
    const ev2 = makeEvent(2);
    const statePayload: RunStatePayload = {
      run: makeRun({ lastAckedSeq: 99, status: "running" }),
      delivery: null,
    };

    const fetchMock = vi.fn().mockResolvedValue(
      makeTextStreamResponse([
        ": keepalive\n\n",
        `id: 1\nevent: run_event\ndata: ${JSON.stringify(ev1)}\n\n`,
        // Even if run_state carries an unexpected id: 99 and lastAckedSeq: 99, cursor MUST remain at 1
        `id: 99\nevent: run_state\ndata: ${JSON.stringify(statePayload)}\n\n`,
        `id: 2\nevent: run_event\ndata: ${JSON.stringify(ev2)}\n\n`,
        // Truncated trailing frame without blank line must be discarded
        `id: 3\nevent: run_event\ndata: ${JSON.stringify(makeEvent(3))}`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const receivedEvents: TaskRunEvent[] = [];
    const receivedStates: RunStatePayload[] = [];
    const statuses: RunStreamStatus[] = [];

    const result = await streamRunEvents("ws-1", "run-1", {
      reconnect: false,
      onEvent: (ev) => receivedEvents.push(ev),
      onState: (state) => receivedStates.push(state),
      onStatusChange: (status) => statuses.push(status),
    });

    expect(receivedEvents.map((e) => e.seq)).toEqual([1, 2]);
    expect(receivedStates).toHaveLength(1);
    expect(receivedStates[0]?.run.lastAckedSeq).toBe(99);
    expect(result.lastSeq).toBe(2);
    expect(statuses).toContain("live");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/enoia/v1/workspaces/ws-1/runs/run-1/stream"),
      expect.objectContaining({
        method: "GET",
        credentials: "include",
      }),
    );
  });

  it("reconnects with afterSeq and Last-Event-ID from last run_event (not run_state) and deduplicates replayed seqs", async () => {
    const controller = new AbortController();
    let callCount = 0;

    const fetchMock = vi.fn().mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          makeTextStreamResponse([
            `id: 1\nevent: run_event\ndata: ${JSON.stringify(makeEvent(1))}\n\n`,
            `event: run_state\ndata: ${JSON.stringify({
              run: makeRun({ lastAckedSeq: 10 }),
              delivery: null,
            })}\n\n`,
          ]),
        );
      }

      // Second request replays seq 1 (duplicate) and delivers seq 2, then aborts cleanly
      return Promise.resolve(
        makeTextStreamResponse([
          `id: 1\nevent: run_event\ndata: ${JSON.stringify(makeEvent(1))}\n\n`,
          `id: 2\nevent: run_event\ndata: ${JSON.stringify(makeEvent(2))}\n\n`,
        ]),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const receivedSeqs: number[] = [];
    const result = await streamRunEvents("ws-1", "run-1", {
      signal: controller.signal,
      reconnect: true,
      reconnectBaseDelayMs: 5,
      reconnectMaxDelayMs: 20,
      onEvent: (event) => {
        receivedSeqs.push(event.seq);
        if (event.seq === 2) {
          controller.abort();
        }
      },
    });

    expect(callCount).toBe(2);
    expect(receivedSeqs).toEqual([1, 2]);
    expect(result.lastSeq).toBe(2);

    const secondCallUrl = String(fetchMock.mock.calls[1]?.[0]);
    const secondCallInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(secondCallUrl).toContain("afterSeq=1");
    expect(
      (secondCallInit.headers as Record<string, string>)["Last-Event-ID"],
    ).toBe("1");
  });

  it("does not reconnect on non-retryable 4xx errors such as 403 PROJECT_ARCHIVED or 422", async () => {
    for (const [status, code] of [
      [403, "PROJECT_ARCHIVED"],
      [422, "UNPROCESSABLE_ENTITY"],
      [405, "METHOD_NOT_ALLOWED"],
    ] as const) {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code,
            message: `Error ${status}`,
          }),
          {
            status,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      const errors: Error[] = [];
      const statuses: RunStreamStatus[] = [];

      await streamRunEvents("ws-1", "run-1", {
        reconnect: true,
        reconnectBaseDelayMs: 5,
        onError: (err) => errors.push(err),
        onStatusChange: (nextStatus) => statuses.push(nextStatus),
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(errors).toHaveLength(1);
      expect((errors[0] as { code?: string }).code).toBe(code);
      expect(statuses.at(-1)).toBe("error");
    }
  });

  it("still retries transient 429 rate-limit responses", async () => {
    const controller = new AbortController();
    let attempt = 0;
    const fetchMock = vi.fn().mockImplementation(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "Too Many Requests" }), {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        makeTextStreamResponse([
          `id: 1\nevent: run_event\ndata: ${JSON.stringify(makeEvent(1))}\n\n`,
        ]),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const received: number[] = [];
    await streamRunEvents("ws-1", "run-1", {
      signal: controller.signal,
      reconnect: true,
      reconnectBaseDelayMs: 5,
      reconnectMaxDelayMs: 10,
      onEvent: (ev) => {
        received.push(ev.seq);
        controller.abort();
      },
    });

    expect(attempt).toBe(2);
    expect(received).toEqual([1]);
  });

  it("handles CRLF delimiters and multi-byte UTF-8 characters split across chunks", async () => {
    const ev = makeEvent(1, {
      data: { eventType: "message_delta", text: "执行完成 ✅" },
    });
    const fullBytes = new TextEncoder().encode(
      `id: 1\r\nevent: run_event\r\ndata: ${JSON.stringify(ev)}\r\n\r\n`,
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split mid-UTF8 and mid-CRLF
        controller.enqueue(fullBytes.slice(0, 12));
        controller.enqueue(fullBytes.slice(12, 48));
        controller.enqueue(fullBytes.slice(48));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const received: TaskRunEvent[] = [];
    await streamRunEvents("ws-1", "run-1", {
      reconnect: false,
      onEvent: (event) => received.push(event),
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.data.text).toBe("执行完成 ✅");
  });
});
