import { handleUnauthorized } from "@/lib/http-error";
import type {
  ChatSseEvent,
  ContextTruncation,
  ModelDetailCode,
  ModelSource,
} from "@/types/chat";
import {
  ChatApiError,
  parseModelDetailCode,
  sanitizeHttpStatus,
} from "./chat-http";
import { getChatMessagesUrl } from "./chat-urls";

export type StreamChatMessagePayload = {
  clientMessageId: string;
  text: string;
  scene?: string;
};

export type StreamChatMessageResult =
  | { outcome: "done"; source: ModelSource | null; outputTruncated?: true }
  | {
      outcome: "error";
      code: string;
      message: string;
      reasonCode?: string;
      httpStatus?: number;
      detailCode?: ModelDetailCode;
    }
  | { outcome: "aborted" }
  | { outcome: "disconnected" };

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isValidContextTruncation(value: unknown): value is ContextTruncation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.truncated !== "boolean" ||
    typeof candidate.estimatedTokens !== "number" ||
    !Number.isFinite(candidate.estimatedTokens) ||
    typeof candidate.budgetTokens !== "number" ||
    !Number.isFinite(candidate.budgetTokens) ||
    !Array.isArray(candidate.omittedItems)
  ) {
    return false;
  }
  return candidate.omittedItems.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const entry = item as Record<string, unknown>;
    return (
      typeof entry.section === "string" &&
      typeof entry.originalCount === "number" &&
      Number.isFinite(entry.originalCount) &&
      typeof entry.keptCount === "number" &&
      Number.isFinite(entry.keptCount)
    );
  });
}

function parseSseDataEvent(
  rawData: string,
  eventName: string,
  hasEventField: boolean,
): ChatSseEvent | null {
  if (!rawData) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;

  // Handle v2 Steward pending action frames (`event: action`, payload `{ kind: "v2_pending_action", ... }`).
  if (
    hasEventField &&
    eventName === "action" &&
    obj.kind === "v2_pending_action" &&
    typeof obj.actionId === "string" &&
    typeof obj.reviewUrl === "string" &&
    typeof obj.status === "string" &&
    typeof obj.expiresAt === "string"
  ) {
    return {
      type: "action",
      action: {
        kind: "v2_pending_action",
        actionId: obj.actionId,
        reviewUrl: obj.reviewUrl,
        previewSummary:
          obj.previewSummary &&
          typeof obj.previewSummary === "object" &&
          !Array.isArray(obj.previewSummary)
            ? (obj.previewSummary as Record<string, unknown>)
            : {},
        status: obj.status,
        expiresAt: obj.expiresAt,
      },
    };
  }

  // ALWAYS require a non-empty string `data.type` (never fall back to `event:` alone).
  if (typeof obj.type !== "string" || obj.type.length === 0) {
    return null;
  }
  const type = obj.type;

  // If an `event:` line was present in the frame (even explicitly empty `event:`),
  // it MUST strictly equal `data.type`.
  if (hasEventField && eventName !== type) {
    return null;
  }

  switch (type) {
    case "context_truncated":
      if (isValidContextTruncation(obj.truncation)) {
        return {
          type: "context_truncated",
          truncation: obj.truncation,
        };
      }
      return null;
    case "delta":
      if (typeof obj.text === "string") {
        return { type: "delta", text: obj.text };
      }
      return null;
    case "tool_result":
      if (
        typeof obj.callId === "string" &&
        obj.result &&
        typeof obj.result === "object"
      ) {
        return {
          type: "tool_result",
          callId: obj.callId,
          result: obj.result as Extract<
            ChatSseEvent,
            { type: "tool_result" }
          >["result"],
        };
      }
      return null;
    case "proposal":
      if (
        typeof obj.callId === "string" &&
        obj.action &&
        typeof obj.action === "object" &&
        obj.proposal &&
        typeof obj.proposal === "object"
      ) {
        return {
          type: "proposal",
          callId: obj.callId,
          action: obj.action as Extract<
            ChatSseEvent,
            { type: "proposal" }
          >["action"],
          proposal: obj.proposal as Extract<
            ChatSseEvent,
            { type: "proposal" }
          >["proposal"],
        };
      }
      return null;
    case "done": {
      const source =
        obj.source === "team" || obj.source === "personal" ? obj.source : null;
      return {
        type: "done",
        source,
        ...(obj.outputTruncated === true ? { outputTruncated: true } : {}),
        ...(obj.contentRedacted === true ? { contentRedacted: true } : {}),
      };
    }
    case "error": {
      const httpStatus = sanitizeHttpStatus(obj.httpStatus);
      const detailCode = parseModelDetailCode(obj.detailCode);
      return {
        type: "error",
        code: typeof obj.code === "string" ? obj.code : "CHAT_TURN_FAILED",
        message:
          typeof obj.message === "string" ? obj.message : "Chat turn failed.",
        ...(typeof obj.reasonCode === "string"
          ? { reasonCode: obj.reasonCode }
          : {}),
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        ...(detailCode !== undefined ? { detailCode } : {}),
      };
    }
    default:
      return null;
  }
}

/**
 * Strict WHATWG EventSource-compatible frame parser:
 * - Only dispatches frames terminated by a blank line (`\n\n`, `\r\n\r\n`, `\r\r`).
 * - Discards any trailing incomplete frame on EOF (never promotes truncated `done` to success).
 * - Always requires `data.type` to be a valid non-empty string, and requires any `event:` header
 *   (including empty `event:`) to match `data.type`.
 * - Validates `context_truncated` fields before dispatching.
 * - Locks after the first terminal event (`done` or `error`) and ignores subsequent frames.
 */
export function createSseLineParser(onEvent: (event: ChatSseEvent) => void) {
  let carry = "";
  let currentEventName = "";
  let hasEventField = false;
  let dataLines: string[] = [];
  let terminalSeen = false;

  const dispatchBlock = () => {
    const rawData = dataLines.join("\n");
    const eventName = currentEventName;
    const eventFieldPresent = hasEventField;
    dataLines = [];
    currentEventName = "";
    hasEventField = false;

    if (terminalSeen || rawData.length === 0) {
      return;
    }

    const parsed = parseSseDataEvent(rawData, eventName, eventFieldPresent);
    if (!parsed) return;

    if (parsed.type === "done" || parsed.type === "error") {
      terminalSeen = true;
    }
    onEvent(parsed);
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
      hasEventField = true;
    } else if (field === "data") {
      dataLines.push(value);
    }
  };

  return {
    push(chunk: string) {
      if (!chunk || terminalSeen) return;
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
            // Trailing \r at chunk boundary: wait for next chunk to see if \n follows.
            carry = text.slice(start);
            return;
          }
        }
      }
      carry = text.slice(start);
    },
    finish() {
      // Per WHATWG SSE spec, an EOF without a terminating blank line discards
      // the incomplete buffered event rather than dispatching it.
      if (carry === "\r") {
        carry = "";
        processLine("");
      } else {
        carry = "";
        dataLines = [];
        currentEventName = "";
        hasEventField = false;
      }
    },
  };
}

export async function streamChatMessage(
  workspaceId: string,
  sessionId: string,
  payload: StreamChatMessagePayload,
  options: {
    signal?: AbortSignal;
    onEvent: (event: ChatSseEvent) => void;
  },
): Promise<StreamChatMessageResult> {
  const url = getChatMessagesUrl(workspaceId, sessionId);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        clientMessageId: payload.clientMessageId,
        text: payload.text,
        ...(payload.scene ? { scene: payload.scene } : {}),
      }),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) {
      return { outcome: "aborted" };
    }
    return { outcome: "disconnected" };
  }

  if (!response.ok) {
    const error = await ChatApiError.fromResponse(response);
    if (
      error.status === 401 &&
      (!error.code || error.code === "UNAUTHORIZED")
    ) {
      handleUnauthorized();
    }
    throw error;
  }

  if (!response.body) {
    return { outcome: "disconnected" };
  }

  let terminalResult: StreamChatMessageResult | null = null;
  const parser = createSseLineParser((event) => {
    if (terminalResult !== null) return;
    options.onEvent(event);
    if (event.type === "done") {
      terminalResult = {
        outcome: "done",
        source: event.source ?? null,
        ...(event.outputTruncated ? { outputTruncated: true } : {}),
      };
    } else if (event.type === "error") {
      terminalResult = {
        outcome: "error",
        code: event.code,
        message: event.message,
        ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
        ...(event.httpStatus !== undefined
          ? { httpStatus: event.httpStatus }
          : {}),
        ...(event.detailCode !== undefined
          ? { detailCode: event.detailCode }
          : {}),
      };
    }
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
      if (terminalResult !== null) {
        void reader.cancel().catch(() => {});
        break;
      }
    }
    if (terminalResult === null) {
      parser.push(decoder.decode());
      parser.finish();
    }
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) {
      return { outcome: "aborted" };
    }
    return terminalResult ?? { outcome: "disconnected" };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release errors
    }
  }

  if (options.signal?.aborted && !terminalResult) {
    return { outcome: "aborted" };
  }

  return terminalResult ?? { outcome: "disconnected" };
}
