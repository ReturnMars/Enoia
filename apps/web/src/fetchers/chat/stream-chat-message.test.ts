import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatSseEvent } from "@/types/chat";
import { ChatApiError } from "./chat-http";
import { streamChatMessage } from "./stream-chat-message";

function makeByteStreamResponse(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function makeTextStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return makeByteStreamResponse(chunks.map((chunk) => encoder.encode(chunk)));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamChatMessage (strict WHATWG SSE parser)", () => {
  it("discards a truncated done frame at EOF without a blank-line delimiter and reports disconnected", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeTextStreamResponse([
        `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Hello" })}\n\n`,
        // Missing trailing `\n\n` delimiter before EOF!
        `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events: ChatSseEvent[] = [];
    const result = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-1", text: "hi" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(events).toEqual([{ type: "delta", text: "Hello" }]);
    expect(result).toEqual({ outcome: "disconnected" });
  });

  it("rejects mismatched event header vs data.type frames", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeTextStreamResponse([
        // Mismatched: event says delta, payload claims done -> MUST be ignored
        `event: delta\ndata: ${JSON.stringify({ type: "done", source: "team" })}\n\n`,
        // Valid delta + valid done
        `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Safe" })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal" })}\n\n`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events: ChatSseEvent[] = [];
    const result = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-2", text: "hi" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(events).toEqual([
      { type: "delta", text: "Safe" },
      { type: "done", source: "personal" },
    ]);
    expect(result).toEqual({ outcome: "done", source: "personal" });
  });

  it("locks on the first terminal event and ignores subsequent terminal or delta frames", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeTextStreamResponse([
        `event: error\ndata: ${JSON.stringify({
          type: "error",
          code: "PERSONAL_MODEL_ERROR",
          message: "Unauthorized",
          reasonCode: "MODEL_PROVIDER_ERROR",
        })}\n\n` +
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "team" })}\n\n` +
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "trailing" })}\n\n`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events: ChatSseEvent[] = [];
    const result = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-3", text: "hi" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      code: "PERSONAL_MODEL_ERROR",
      reasonCode: "MODEL_PROVIDER_ERROR",
    });
    expect(result).toEqual({
      outcome: "error",
      code: "PERSONAL_MODEL_ERROR",
      message: "Unauthorized",
      reasonCode: "MODEL_PROVIDER_ERROR",
    });
  });

  it("decodes multi-byte UTF-8 characters and CRLF delimiters split across arbitrary byte chunks", async () => {
    const fullText =
      `event: delta\r\ndata: ${JSON.stringify({ type: "delta", text: "你好，Orbyt 🚀" })}\r\n\r\n` +
      `event: done\r\ndata: ${JSON.stringify({ type: "done", source: "team" })}\r\n\r\n`;
    const bytes = new TextEncoder().encode(fullText);

    // Split into tiny 5-byte chunks so UTF-8 code points and `\r\n` pairs split across chunks
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 5) {
      chunks.push(bytes.slice(i, i + 5));
    }

    const fetchMock = vi.fn().mockResolvedValue(makeByteStreamResponse(chunks));
    vi.stubGlobal("fetch", fetchMock);

    const events: ChatSseEvent[] = [];
    const result = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-4", text: "hi" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(events).toEqual([
      { type: "delta", text: "你好，Orbyt 🚀" },
      { type: "done", source: "team" },
    ]);
    expect(result).toEqual({ outcome: "done", source: "team" });
  });

  it("throws ChatApiError on pre-stream non-200 HTTP JSON responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "MODEL_NOT_CONFIGURED",
          message: "No model configured.",
        }),
        {
          status: 422,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      streamChatMessage(
        "ws-1",
        "sess-1",
        { clientMessageId: "c-5", text: "hi" },
        { onEvent: () => {} },
      ),
    ).rejects.toMatchObject({
      name: "ChatApiError",
      status: 422,
      code: "MODEL_NOT_CONFIGURED",
    } satisfies Partial<ChatApiError>);
  });

  it("returns aborted when AbortSignal cancels the request", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementation((_url, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const promise = streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-6", text: "hi" },
      { signal: controller.signal, onEvent: () => {} },
    );
    controller.abort();

    expect(await promise).toEqual({ outcome: "aborted" });
  });

  it("ignores event: done when data.type is missing or explicit empty event: header disagrees, and drops malformed context_truncated (P1-2)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeTextStreamResponse([
        // Missing data.type despite event: done -> MUST NOT lock terminal state
        `event: done\ndata: ${JSON.stringify({ source: "team" })}\n\n`,
        // Explicit empty `event:` line disagrees with data.type: "done" -> MUST be ignored
        `event:\ndata: ${JSON.stringify({ type: "done", source: "team" })}\n\n`,
        // Malformed context_truncated (non-numeric tokens / non-array omittedItems) -> MUST be dropped
        `event: context_truncated\ndata: ${JSON.stringify({
          type: "context_truncated",
          truncation: {
            truncated: true,
            estimatedTokens: "bad",
            budgetTokens: null,
            omittedItems: "invalid",
          },
        })}\n\n`,
        // Valid delta after ignored invalid frames
        `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Still streaming" })}\n\n`,
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events: ChatSseEvent[] = [];
    const result = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-7", text: "hi" },
      { onEvent: (ev) => events.push(ev) },
    );

    expect(events).toEqual([{ type: "delta", text: "Still streaming" }]);
    // No valid terminal done/error arrived -> disconnected!
    expect(result).toEqual({ outcome: "disconnected" });
  });

  it("propagates outputTruncated: true on done frames and ignores non-true values", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeTextStreamResponse([
          `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "Part 1..." })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "personal", outputTruncated: true })}\n\n`,
        ]),
      )
      .mockResolvedValueOnce(
        makeTextStreamResponse([
          `event: done\ndata: ${JSON.stringify({ type: "done", source: "team", outputTruncated: "yes" })}\n\n`,
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const events1: ChatSseEvent[] = [];
    const result1 = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-trunc-1", text: "write long doc" },
      { onEvent: (ev) => events1.push(ev) },
    );
    expect(events1).toEqual([
      { type: "delta", text: "Part 1..." },
      { type: "done", source: "personal", outputTruncated: true },
    ]);
    expect(result1).toEqual({
      outcome: "done",
      source: "personal",
      outputTruncated: true,
    });

    const events2: ChatSseEvent[] = [];
    const result2 = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-trunc-2", text: "short" },
      { onEvent: (ev) => events2.push(ev) },
    );
    expect(events2).toEqual([{ type: "done", source: "team" }]);
    expect(result2).toEqual({ outcome: "done", source: "team" });
  });

  it("propagates sanitized httpStatus and detailCode on SSE error frames and ChatApiError responses", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeTextStreamResponse([
          `event: error\ndata: ${JSON.stringify({
            type: "error",
            code: "PERSONAL_MODEL_ERROR",
            message: "Tool call truncated",
            reasonCode: "MODEL_OUTPUT_TRUNCATED",
            detailCode: "tool_call_truncated",
            httpStatus: 200,
          })}\n\n`,
        ]),
      )
      .mockResolvedValueOnce(
        makeTextStreamResponse([
          `event: error\ndata: ${JSON.stringify({
            type: "error",
            code: "MODEL_PROVIDER_ERROR",
            message: "Bad metadata",
            httpStatus: 999,
            detailCode: "invalid_detail",
          })}\n\n`,
        ]),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "MODEL_RATE_LIMITED",
            message: "Too many requests",
            httpStatus: 429,
            detailCode: "upstream_http_error",
          }),
          {
            status: 502,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const events1: ChatSseEvent[] = [];
    const res1 = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-err-1", text: "create 20 tasks" },
      { onEvent: (ev) => events1.push(ev) },
    );
    expect(events1).toEqual([
      {
        type: "error",
        code: "PERSONAL_MODEL_ERROR",
        message: "Tool call truncated",
        reasonCode: "MODEL_OUTPUT_TRUNCATED",
        detailCode: "tool_call_truncated",
        httpStatus: 200,
      },
    ]);
    expect(res1).toEqual({
      outcome: "error",
      code: "PERSONAL_MODEL_ERROR",
      message: "Tool call truncated",
      reasonCode: "MODEL_OUTPUT_TRUNCATED",
      detailCode: "tool_call_truncated",
      httpStatus: 200,
    });

    const events2: ChatSseEvent[] = [];
    const res2 = await streamChatMessage(
      "ws-1",
      "sess-1",
      { clientMessageId: "c-err-2", text: "bad meta" },
      { onEvent: (ev) => events2.push(ev) },
    );
    expect(events2).toEqual([
      {
        type: "error",
        code: "MODEL_PROVIDER_ERROR",
        message: "Bad metadata",
      },
    ]);
    expect(res2).toEqual({
      outcome: "error",
      code: "MODEL_PROVIDER_ERROR",
      message: "Bad metadata",
    });

    await expect(
      streamChatMessage(
        "ws-1",
        "sess-1",
        { clientMessageId: "c-err-3", text: "rate limit" },
        { onEvent: () => {} },
      ),
    ).rejects.toMatchObject({
      name: "ChatApiError",
      status: 502,
      code: "MODEL_RATE_LIMITED",
      httpStatus: 429,
      detailCode: "upstream_http_error",
    } satisfies Partial<ChatApiError>);
  });
});
