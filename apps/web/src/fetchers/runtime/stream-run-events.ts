import { handleUnauthorized } from "@/lib/http-error";
import type {
  RunDelivery,
  RunEventKind,
  RunStatePayload,
  RunStreamStatus,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";
import { getRunStreamUrl } from "./runtime-urls";

const VALID_EVENT_KINDS = new Set<RunEventKind>([
  "phase",
  "log",
  "diff",
  "test_result",
  "usage",
  "terminal",
]);

const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 15_000;

export type RunSseFrame =
  | { type: "run_event"; id: string | null; event: TaskRunEvent }
  | { type: "run_state"; state: RunStatePayload };

export type StreamRunEventsOptions = {
  afterSeq?: number;
  signal?: AbortSignal;
  onEvent?: (event: TaskRunEvent) => void;
  onState?: (state: RunStatePayload) => void;
  onStatusChange?: (status: RunStreamStatus) => void;
  onError?: (error: Error) => void;
  reconnect?: boolean;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
};

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidTaskRunEvent(
  value: unknown,
  expectedRunId: string,
): value is TaskRunEvent {
  if (!isObjectRecord(value)) return false;
  if (value.runId !== expectedRunId) return false;
  if (
    typeof value.seq !== "number" ||
    !Number.isSafeInteger(value.seq) ||
    value.seq <= 0
  ) {
    return false;
  }
  if (
    typeof value.fence !== "number" ||
    !Number.isSafeInteger(value.fence) ||
    value.fence < 0
  ) {
    return false;
  }
  if (
    typeof value.kind !== "string" ||
    !VALID_EVENT_KINDS.has(value.kind as RunEventKind)
  ) {
    return false;
  }
  if (!isObjectRecord(value.data)) return false;
  if (typeof value.payloadHash !== "string") return false;
  if (typeof value.createdAt !== "string") return false;
  return true;
}

function isValidRunStatePayload(
  value: unknown,
  expectedRunId: string,
): value is RunStatePayload {
  if (!isObjectRecord(value)) return false;
  if (!isObjectRecord(value.run)) return false;
  if (value.run.runId !== expectedRunId) return false;
  if (
    value.delivery !== null &&
    value.delivery !== undefined &&
    !isObjectRecord(value.delivery)
  ) {
    return false;
  }
  return true;
}

/**
 * Strict WHATWG EventSource-compatible frame parser for `/runs/:runId/stream`:
 * - Parses `id:`, `event: run_event`, `event: run_state`, and multi-line `data:`
 * - Ignores comment lines (`: keepalive`, etc.)
 * - Dispatches only frames terminated by a blank line (`\n\n`, `\r\n\r\n`, `\r\r`)
 * - Discards trailing incomplete frames on EOF
 */
export function createRunSseParser(
  expectedRunId: string,
  onFrame: (frame: RunSseFrame) => void,
) {
  let carry = "";
  let currentEventName = "";
  let currentId: string | null = null;
  let dataLines: string[] = [];

  const resetFrame = () => {
    currentEventName = "";
    currentId = null;
    dataLines = [];
  };

  const dispatchBlock = () => {
    const rawData = dataLines.join("\n");
    const eventName = currentEventName;
    const eventId = currentId;
    resetFrame();

    if (!rawData) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    if (eventName === "run_event") {
      if (isValidTaskRunEvent(parsed, expectedRunId)) {
        onFrame({ type: "run_event", id: eventId, event: parsed });
      }
      return;
    }

    if (eventName === "run_state") {
      if (isValidRunStatePayload(parsed, expectedRunId)) {
        onFrame({
          type: "run_state",
          state: {
            run: parsed.run as TaskRun,
            delivery: (parsed.delivery ?? null) as RunDelivery | null,
          },
        });
      }
    }
  };

  const processLine = (line: string) => {
    if (line === "") {
      dispatchBlock();
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    if (field === "event") {
      currentEventName = value;
    } else if (field === "id") {
      if (!value.includes("\0")) {
        currentId = value;
      }
    } else if (field === "data") {
      dataLines.push(value);
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      const text = carry + chunk;
      let start = 0;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === "\n") {
          processLine(text.slice(start, i));
          start = i + 1;
        } else if (ch === "\r") {
          if (i + 1 < text.length) {
            processLine(text.slice(start, i));
            if (text[i + 1] === "\n") {
              i += 1;
            }
            start = i + 1;
          } else {
            carry = text.slice(start);
            return;
          }
        }
      }
      carry = text.slice(start);
    },
    finish() {
      if (carry === "\r") {
        carry = "";
        processLine("");
      } else {
        carry = "";
        resetFrame();
      }
    },
  };
}

function isNonRetryableHttpStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function waitForDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Opens an authenticated `fetch` SSE stream to `GET /runs/:runId/stream` with:
 * - `credentials: "include"` + `ReadableStream` chunk decoding
 * - Cursor advancement ONLY on `run_event` (never on `run_state`)
 * - Idempotent deduplication by `seq`
 * - Exponential backoff reconnect carrying `afterSeq` and `Last-Event-ID`
 * - Immediate teardown via `AbortSignal`
 */
export async function streamRunEvents(
  workspaceId: string,
  runId: string,
  options: StreamRunEventsOptions = {},
): Promise<{ lastSeq: number }> {
  const {
    signal,
    onEvent,
    onState,
    onStatusChange,
    onError,
    reconnect = true,
    reconnectBaseDelayMs = DEFAULT_RECONNECT_BASE_DELAY_MS,
    reconnectMaxDelayMs = DEFAULT_RECONNECT_MAX_DELAY_MS,
  } = options;

  let lastSeq =
    options.afterSeq !== undefined &&
    Number.isSafeInteger(options.afterSeq) &&
    options.afterSeq > 0
      ? options.afterSeq
      : 0;

  const seenSeqs = new Set<number>();
  let attempt = 0;

  if (signal?.aborted) {
    onStatusChange?.("closed");
    return { lastSeq };
  }

  while (!signal?.aborted) {
    onStatusChange?.(attempt === 0 ? "connecting" : "reconnecting");

    const url = getRunStreamUrl(workspaceId, runId, lastSeq);
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
    };
    if (lastSeq > 0) {
      headers["Last-Event-ID"] = String(lastSeq);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers,
        signal,
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      const err =
        error instanceof Error
          ? error
          : new Error("Run stream connection failed");
      onError?.(err);
      if (!reconnect) {
        onStatusChange?.("error");
        return { lastSeq };
      }
      const delayMs = Math.min(
        reconnectMaxDelayMs,
        reconnectBaseDelayMs * 2 ** attempt,
      );
      attempt += 1;
      onStatusChange?.("reconnecting");
      const shouldContinue = await waitForDelay(delayMs, signal);
      if (!shouldContinue) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      continue;
    }

    if (!response.ok) {
      const apiError = await RuntimeApiError.fromResponse(response);
      if (
        apiError.status === 401 &&
        (!apiError.code || apiError.code === "UNAUTHORIZED")
      ) {
        handleUnauthorized();
      }
      onError?.(apiError);

      if (!reconnect || isNonRetryableHttpStatus(apiError.status)) {
        onStatusChange?.("error");
        return { lastSeq };
      }

      const delayMs = Math.min(
        reconnectMaxDelayMs,
        reconnectBaseDelayMs * 2 ** attempt,
      );
      attempt += 1;
      onStatusChange?.("reconnecting");
      const shouldContinue = await waitForDelay(delayMs, signal);
      if (!shouldContinue) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      continue;
    }

    if (!response.body) {
      if (!reconnect) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      const delayMs = Math.min(
        reconnectMaxDelayMs,
        reconnectBaseDelayMs * 2 ** attempt,
      );
      attempt += 1;
      onStatusChange?.("reconnecting");
      const shouldContinue = await waitForDelay(delayMs, signal);
      if (!shouldContinue) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      continue;
    }

    attempt = 0;
    onStatusChange?.("live");

    const parser = createRunSseParser(runId, (frame) => {
      if (signal?.aborted) return;

      if (frame.type === "run_event") {
        const { event } = frame;
        if (seenSeqs.has(event.seq) || event.seq <= lastSeq) {
          return;
        }
        seenSeqs.add(event.seq);
        lastSeq = event.seq;
        onEvent?.(event);
        return;
      }

      // `run_state` deliberately does NOT advance `lastSeq`.
      onState?.(frame.state);
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    const onAbortWhileReading = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onAbortWhileReading, { once: true });

    try {
      while (!signal?.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          parser.push(decoder.decode(value, { stream: true }));
        }
      }
      if (!signal?.aborted) {
        parser.push(decoder.decode());
        parser.finish();
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        onStatusChange?.("closed");
        return { lastSeq };
      }
      const err =
        error instanceof Error ? error : new Error("Run stream read failed");
      onError?.(err);
    } finally {
      signal?.removeEventListener("abort", onAbortWhileReading);
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release errors
      }
    }

    if (signal?.aborted) {
      onStatusChange?.("closed");
      return { lastSeq };
    }

    if (!reconnect) {
      onStatusChange?.("closed");
      return { lastSeq };
    }

    const delayMs = Math.min(
      reconnectMaxDelayMs,
      reconnectBaseDelayMs * 2 ** attempt,
    );
    attempt += 1;
    onStatusChange?.("reconnecting");
    const shouldContinue = await waitForDelay(delayMs, signal);
    if (!shouldContinue) {
      onStatusChange?.("closed");
      return { lastSeq };
    }
  }

  onStatusChange?.("closed");
  return { lastSeq };
}

export default streamRunEvents;
