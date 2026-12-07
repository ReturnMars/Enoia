import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  AnthropicAdapter,
  ChatError,
  OpenAICompatibleAdapter,
  chatTools,
} from "../src/index.ts";
import type { HttpFetch, ProviderStreamRequest } from "../src/index.ts";

const apiKey = "sk-test-provider-credential";
const model = {
  model: "configured-model",
  baseUrl: "https://provider.invalid/gateway/v1///",
  apiKey,
};
const request: ProviderStreamRequest = {
  model,
  systemPrompt: "rules",
  messages: [{ role: "user", content: "hello" }],
  tools: chatTools,
};
const adapters = [OpenAICompatibleAdapter, AnthropicAdapter] as const;

function sse(frames: readonly unknown[], newline = "\n"): Response {
  const raw = frames
    .map((frame) =>
      typeof frame === "string"
        ? frame
        : `data: ${JSON.stringify(frame)}${newline}${newline}`,
    )
    .join("");
  const bytes = Buffer.from(raw);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let cursor = 0; cursor < bytes.length; cursor++)
          controller.enqueue(bytes.subarray(cursor, cursor + 1));
        controller.close();
      },
    }),
  );
}

function completion(delta: object, finishReason: string | null = null) {
  return { choices: [{ index: 0, delta, finish_reason: finishReason }] };
}

test("OpenAI streams UTF-8 text and accumulates interleaved tool calls by index across fragmented SSE frames", async () => {
  const adapter = new OpenAICompatibleAdapter(async (url, init) => {
    assert.equal(url, "https://provider.invalid/gateway/v1/chat/completions");
    assert.equal(init.redirect, "error");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      `Bearer ${apiKey}`,
    );
    const body = JSON.parse(String(init.body));
    assert.equal(body.stream, true);
    assert.equal(body.model, model.model);
    assert.equal(body.tools.length, 9);
    return sse(
      [
        ": keepalive\r\n\r\n",
        'data: {\r\ndata: "choices": [{"delta": {"content": "你"}}]}\r\n\r\n',
        completion({ content: "好" }),
        completion({
          tool_calls: [
            {
              index: 0,
              id: "call-0",
              type: "function",
              function: { name: "query_", arguments: '{"projectId":' },
            },
            {
              index: 1,
              id: "call-1",
              type: "function",
              function: { name: "list_projects", arguments: "{" },
            },
          ],
        }),
        completion({
          tool_calls: [
            { index: 1, function: { arguments: "}" } },
            { index: 0, function: { name: "tasks", arguments: '"project"}' } },
          ],
        }),
        completion({}, "tool_calls"),
        { choices: [] },
        "data: [DONE]\r\r",
      ],
      "\r\n",
    );
  });
  assert.deepEqual(await Array.fromAsync(adapter.stream(request)), [
    { type: "delta", text: "你" },
    { type: "delta", text: "好" },
    {
      type: "tool_call",
      call: {
        id: "call-0",
        name: "query_tasks",
        argumentsJson: '{"projectId":"project"}',
      },
    },
    {
      type: "tool_call",
      call: { id: "call-1", name: "list_projects", argumentsJson: "{}" },
    },
  ]);
});

test("OpenAI-compatible gateways can repeat metadata and finish with empty deltas or usage-only frames", async () => {
  const adapter = new OpenAICompatibleAdapter(async () =>
    sse([
      completion({ content: "Checking" }, ""),
      completion({
        tool_calls: [{ index: 0, id: "call-0", function: { name: "list_" } }],
      }),
      completion({
        tool_calls: [
          {
            index: 0,
            id: "call-0",
            function: { name: "projects", arguments: "" },
          },
        ],
      }),
      completion(
        {
          tool_calls: [
            { index: 0, id: "call-0", function: { name: "list_projects" } },
          ],
        },
        "tool_calls",
      ),
      completion({ content: "", tool_calls: [] }),
      { usage: { total_tokens: 10 } },
      { choices: [], usage: { total_tokens: 10 } },
      "data: [DONE]\n\n",
    ]),
  );
  assert.deepEqual(await Array.fromAsync(adapter.stream(request)), [
    { type: "delta", text: "Checking" },
    {
      type: "tool_call",
      call: { id: "call-0", name: "list_projects", argumentsJson: "{}" },
    },
  ]);
});

for (const [label, piece] of [
  ["total bytes", `:${"x".repeat(512 * 1024)}\n`],
  ["total lines including blank lines and comments", ": keepalive\n\n"],
] as const) {
  test(`SSE caps ${label} and cancels the body`, async () => {
    let cancelled = false;
    const bytes = Buffer.from(piece);
    const adapter = new OpenAICompatibleAdapter(
      async () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(bytes),
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    );
    await assert.rejects(Array.fromAsync(adapter.stream(request)), {
      code: "MODEL_PROVIDER_ERROR",
    });
    assert.equal(cancelled, true);
  });
}

test("HTTP adapters preserve a timeout raised by the transport", async () => {
  const adapter = new OpenAICompatibleAdapter(async () => {
    throw new ChatError("MODEL_TIMEOUT");
  });
  await assert.rejects(Array.fromAsync(adapter.stream(request)), {
    code: "MODEL_TIMEOUT",
  });
});

test("Anthropic drops a leading assistant history fragment before sending messages", async () => {
  const adapter = new AnthropicAdapter(async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init.body)).messages, [
      { role: "user", content: [{ type: "text", text: "hello" }] },
    ]);
    return sse([
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ]);
  });
  await Array.fromAsync(
    adapter.stream({
      ...request,
      messages: [
        { role: "assistant", content: "Truncated history" },
        { role: "assistant", content: "Another fragment" },
        ...request.messages,
      ],
    }),
  );
});

test("Anthropic streams content blocks, tool JSON deltas and tool_use input without deltas", async () => {
  const adapter = new AnthropicAdapter(async (url, init) => {
    assert.equal(url, "https://provider.invalid/gateway/v1/messages");
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    });
    assert.equal(JSON.parse(String(init.body)).system, "rules");
    return sse([
      { type: "message_start" },
      { type: "ping" },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "Hel" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "lo" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "tool-1",
          name: "query_tasks",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"blocked' },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: 'Only":true}' },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: {
          type: "tool_use",
          id: "tool-2",
          name: "get_run_diff_summary",
          input: { runId: "run" },
        },
      },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ]);
  });
  assert.deepEqual(await Array.fromAsync(adapter.stream(request)), [
    { type: "delta", text: "Hel" },
    { type: "delta", text: "lo" },
    {
      type: "tool_call",
      call: {
        id: "tool-1",
        name: "query_tasks",
        argumentsJson: '{"blockedOnly":true}',
      },
    },
    {
      type: "tool_call",
      call: {
        id: "tool-2",
        name: "get_run_diff_summary",
        argumentsJson: '{"runId":"run"}',
      },
    },
  ]);
});

test("encodes tool follow-ups in each provider's native transcript format", async () => {
  const calls = [
    { id: "one", name: "list_projects", argumentsJson: "{}" },
    {
      id: "two",
      name: "get_runtime_status",
      argumentsJson: '{"nodeId":"node"}',
    },
  ];
  for (const Adapter of adapters) {
    const adapter = new Adapter(async (_url, init) => {
      const { messages } = JSON.parse(String(init.body));
      if (Adapter === OpenAICompatibleAdapter) {
        assert.deepEqual(messages.slice(-3), [
          {
            role: "assistant",
            content: null,
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.argumentsJson },
            })),
          },
          { role: "tool", tool_call_id: "one", content: "projects" },
          { role: "tool", tool_call_id: "two", content: "slots" },
        ]);
        return sse([completion({}, "stop"), "data: [DONE]\n\n"]);
      }
      assert.deepEqual(messages.slice(-2), [
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "one", name: "list_projects", input: {} },
            {
              type: "tool_use",
              id: "two",
              name: "get_runtime_status",
              input: { nodeId: "node" },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "one", content: "projects" },
            { type: "tool_result", tool_use_id: "two", content: "slots" },
          ],
        },
      ]);
      return sse([{ type: "message_stop" }]);
    });
    await Array.fromAsync(
      adapter.stream({
        ...request,
        messages: [
          ...request.messages,
          { role: "assistant", content: "", toolCalls: calls },
          { role: "tool", toolCallId: "one", content: "projects" },
          { role: "tool", toolCallId: "two", content: "slots" },
        ],
      }),
    );
  }
});

test("both connectivity probes test the configured model with a 1-token chat request", async () => {
  for (const Adapter of adapters) {
    const openai = Adapter === OpenAICompatibleAdapter;
    const adapter = new Adapter(async (url, init) => {
      assert.equal(
        url,
        `https://provider.invalid/v1/${openai ? "chat/completions" : "messages"}`,
      );
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(
        new Headers(init.headers).get(openai ? "authorization" : "x-api-key"),
        openai ? `Bearer ${apiKey}` : apiKey,
      );
      assert.deepEqual(JSON.parse(String(init.body)), {
        model: model.model,
        stream: false,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      });
      return Response.json(
        openai
          ? { choices: [{ message: { role: "assistant", content: "ok" } }] }
          : { type: "message", content: [] },
      );
    });
    for (const baseUrl of [
      "https://provider.invalid///",
      "https://provider.invalid/v1/",
    ]) {
      await adapter.testConnection({ ...model, baseUrl });
    }
  }
});

test("HTTP errors, thrown transports and invalid success payloads never expose credentials", async () => {
  for (const Adapter of adapters) {
    for (const fetch of [
      async () => Response.json({ error: apiKey }, { status: 401 }),
      async () => {
        throw new Error(`transport echoed ${apiKey}`);
      },
      async () => Response.json({ error: apiKey }),
    ]) {
      const adapter = new Adapter(fetch);
      await assert.rejects(adapter.testConnection(model), {
        code: "MODEL_PROVIDER_ERROR",
        message: "The model provider request failed.",
      });
      await assert.rejects(Array.fromAsync(adapter.stream(request)), {
        code: "MODEL_PROVIDER_ERROR",
        message: "The model provider request failed.",
      });
    }
  }
});

test("stream errors after text are sanitized and do not publish previously started calls", async () => {
  const openai = new OpenAICompatibleAdapter(async () =>
    sse([
      completion({
        content: "prior",
        tool_calls: [
          {
            index: 0,
            id: "call",
            function: { name: "list_projects", arguments: "{}" },
          },
        ],
      }),
      { error: { message: apiKey } },
    ]),
  );
  const anthropic = new AnthropicAdapter(async () =>
    sse([
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "prior" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "call",
          name: "list_projects",
          input: {},
        },
      },
      { type: "content_block_stop", index: 1 },
      { type: "error", error: { message: apiKey } },
    ]),
  );
  for (const adapter of [openai, anthropic]) {
    const stream = adapter.stream(request)[Symbol.asyncIterator]();
    assert.deepEqual((await stream.next()).value, {
      type: "delta",
      text: "prior",
    });
    await assert.rejects(stream.next(), {
      code: "MODEL_PROVIDER_ERROR",
      message: "The model provider request failed.",
    });
  }
});

test("interrupted or length-truncated tool streams do not publish a call", async () => {
  const call = completion({
    tool_calls: [
      {
        index: 0,
        id: "call",
        function: { name: "list_projects", arguments: "{}" },
      },
    ],
  });
  for (const frames of [
    [call],
    [call, completion({}, "length"), "data: [DONE]\n\n"],
  ]) {
    await assert.rejects(
      Array.fromAsync(
        new OpenAICompatibleAdapter(async () => sse(frames)).stream(request),
      ),
      { code: "MODEL_PROVIDER_ERROR" },
    );
  }
  const anthropic = new AnthropicAdapter(async () =>
    sse([
      {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "call",
          name: "list_projects",
          input: {},
        },
      },
      { type: "message_stop" },
    ]),
  );
  await assert.rejects(Array.fromAsync(anthropic.stream(request)), {
    code: "MODEL_PROVIDER_ERROR",
  });
});

test("timeout covers both response headers and a stalled stream body, and cancels the reader", async () => {
  const keepAlive = new AbortController();
  const timer = delay(5_000, undefined, { signal: keepAlive.signal }).catch(
    () => {},
  );
  try {
    for (const Adapter of adapters) {
      let transportSignal: AbortSignal | undefined;
      const stalledFetch: HttpFetch = async (_url, init) => {
        transportSignal = init.signal;
        return new Promise(() => {});
      };
      await assert.rejects(
        new Adapter(stalledFetch).testConnection(model, { timeoutMs: 10 }),
        {
          code: "MODEL_TIMEOUT",
          message: "The model provider request timed out.",
        },
      );
      assert.equal(transportSignal?.aborted, true);

      let released = false;
      const adapter = new Adapter(
        async () =>
          new Response(
            new ReadableStream({
              cancel() {
                released = true;
              },
            }),
          ),
      );
      await assert.rejects(
        Array.fromAsync(adapter.stream({ ...request, timeoutMs: 10 })),
        { code: "MODEL_TIMEOUT" },
      );
      assert.equal(released, true);
    }
  } finally {
    keepAlive.abort();
    await timer;
  }
});

test("caller abort propagates to the transport but neither returns its reason nor falls back", async () => {
  for (const Adapter of adapters) {
    const controller = new AbortController();
    const adapter = new Adapter(async (_url, init) => {
      controller.abort(new Error(apiKey));
      assert.equal(init.signal.aborted, true);
      return new Response();
    });
    await assert.rejects(
      adapter.testConnection(model, { signal: controller.signal }),
      { code: "CHAT_ABORTED", message: "The chat request was cancelled." },
    );
  }
});

test("caller abort prevents subsequent deltas even when their SSE frames are already buffered", async () => {
  const controller = new AbortController();
  const encoded = [
    completion({ content: "first" }),
    completion({ content: "second" }),
  ]
    .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
    .join("");
  const adapter = new OpenAICompatibleAdapter(
    async () => new Response(`${encoded}data: [DONE]\n\n`),
  );
  const iterator = adapter
    .stream({ ...request, signal: controller.signal })
    [Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, {
    type: "delta",
    text: "first",
  });
  controller.abort(new Error(apiKey));
  await assert.rejects(iterator.next(), {
    code: "CHAT_ABORTED",
    message: "The chat request was cancelled.",
  });
});
