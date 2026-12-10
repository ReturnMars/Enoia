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
    assert.equal(Object.hasOwn(body, "max_tokens"), false);
    assert.equal(body.model, model.model);
    assert.equal(body.tools.length, 9);
    return sse(
      [
        ": keepalive\r\n\r\n",
        { choices: [] },
        { usage: { total_tokens: 0 } },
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
            { index: 1, type: "", function: { arguments: "}" } },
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

test("OpenAI-compatible tool continuations accept null optional fields and empty types", async () => {
  const adapter = new OpenAICompatibleAdapter(async () => sse([
    completion({ tool_calls: [{
      index: 0, id: "call", type: "function",
      function: { name: "list_projects", arguments: "{" },
    }] }),
    completion({ tool_calls: [{
      index: 0, id: null, type: null, function: { name: null, arguments: null },
    }] }),
    completion({ tool_calls: [{ index: 0, type: "", function: null }] }),
    completion({ tool_calls: [{ index: 0, function: { arguments: "}" } }] }, "tool_calls"),
  ]));
  assert.deepEqual(await Array.fromAsync(adapter.stream(request)), [
    { type: "tool_call", call: { id: "call", name: "list_projects", argumentsJson: "{}" } },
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

test("Anthropic accepts 8192 deltas with event headers and blank lines", async () => {
  const frame = (type: string, fields: object = {}) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
  const raw = frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "x" } }).repeat(8192) +
    frame("content_block_stop", { index: 0 }) +
    frame("message_delta", { delta: { stop_reason: "end_turn" } }) + frame("message_stop");
  const adapter = new AnthropicAdapter(async () => new Response(raw));
  const events = await Array.fromAsync(adapter.stream(request));
  assert.equal(events.length, 8192);
  assert.deepEqual(events.at(-1), { type: "delta", text: "x" });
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
    assert.equal(JSON.parse(String(init.body)).max_tokens, 8192);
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

test("both streaming providers honor an explicitly supplied token limit", async () => {
  for (const Adapter of adapters) {
    const adapter = new Adapter(async (_url, init) => {
      assert.equal(JSON.parse(String(init.body)).max_tokens, 6000);
      return sse(Adapter === OpenAICompatibleAdapter
        ? [completion({}, "stop")]
        : [{ type: "message_stop" }]);
    });
    await Array.fromAsync(adapter.stream({ ...request, maxOutputTokens: 6000 }));
  }
});

test("HTTP status is classified identically for streaming and probes without reading error bodies", async () => {
  for (const Adapter of adapters) {
    for (const [httpStatus, code] of [
      [401, "MODEL_AUTH_FAILED"],
      [403, "MODEL_AUTH_FAILED"],
      [429, "MODEL_RATE_LIMITED"],
      [400, "MODEL_PROVIDER_ERROR"],
      [502, "MODEL_PROVIDER_ERROR"],
    ] as const) {
      let cancelled = 0;
      let reads = 0;
      const adapter = new Adapter(async () => new Response(new ReadableStream({
        pull: (controller) => {
          reads++;
          controller.enqueue(Buffer.from(apiKey));
        },
        cancel: () => { cancelled++; },
      }, { highWaterMark: 0 }), { status: httpStatus }));
      const expected = {
        code,
        httpStatus,
        detailCode: code === "MODEL_PROVIDER_ERROR" ? "upstream_http_error" : undefined,
        message: new ChatError(code).message,
      };
      await assert.rejects(adapter.testConnection(model), expected);
      await assert.rejects(Array.fromAsync(adapter.stream(request)), expected);
      assert.equal(cancelled, 2);
      assert.equal(reads, 0);
    }
  }
});

test("network and invalid success responses never expose credentials", async () => {
  for (const Adapter of adapters) {
    const network = new Adapter(async () => {
      throw new Error(`transport echoed ${apiKey}`);
    });
    const expected = {
      code: "MODEL_PROVIDER_ERROR",
      detailCode: "network_error",
      message: "The model provider request failed.",
    };
    await assert.rejects(network.testConnection(model), expected);
    await assert.rejects(Array.fromAsync(network.stream(request)), expected);

    const invalid = new Adapter(async () => Response.json({ error: apiKey }));
    await assert.rejects(invalid.testConnection(model), { code: "MODEL_PROVIDER_ERROR" });
    await assert.rejects(Array.fromAsync(invalid.stream(request)), {
      code: "MODEL_PROVIDER_ERROR",
      detailCode: "malformed_sse",
    });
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

test("interrupted tool streams do not publish a call", async () => {
  const call = completion({
    tool_calls: [
      {
        index: 0,
        id: "call",
        function: { name: "list_projects", arguments: "{}" },
      },
    ],
  });
  await assert.rejects(
    Array.fromAsync(new OpenAICompatibleAdapter(async () => sse([call])).stream(request)),
    { code: "MODEL_PROVIDER_ERROR", detailCode: "malformed_sse" },
  );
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

test("OpenAI rejects malformed SSE, unknown call types, non-string fields and incomplete or duplicate call IDs", async () => {
  const call = { index: 0, id: "call", function: { name: "list_projects", arguments: "{}" } };
  for (const frames of [
    [`data: {bad ${apiKey}\n\n`],
    [{ choices: [{ delta: {}, finish_reason: 42 }] }],
    ...[
      [{ ...call, type: "unknown" }],
      [{ ...call, id: 42 }],
      ...[42, true, {}, []].flatMap((invalid) => [
        [{ ...call, type: invalid }],
        [{ ...call, id: invalid }],
        [{ ...call, function: { ...call.function, name: invalid } }],
        [{ ...call, function: { ...call.function, arguments: invalid } }],
      ]),
      ...[42, true, "", []].map((invalid) => [{ ...call, function: invalid }]),
      [{ ...call, id: "" }],
      [{ ...call, function: { ...call.function, name: "" } }],
      [call, { ...call, index: 1 }],
    ].map((tool_calls) => [completion({ tool_calls }, "tool_calls")]),
  ]) {
    await assert.rejects(
      Array.fromAsync(new OpenAICompatibleAdapter(async () => sse(frames)).stream(request)),
      { code: "MODEL_PROVIDER_ERROR", detailCode: "malformed_sse", message: "The model provider request failed." },
    );
  }
});

test("streaming tool arguments are capped by UTF-8 bytes before the call is published", async () => {
  const partial = "你".repeat(22_000);
  const openai = new OpenAICompatibleAdapter(async () => sse([
    completion({ tool_calls: [{ index: 0, id: "call", function: { name: "list_projects", arguments: partial } }] }),
    completion({ tool_calls: [{ index: 0, function: { arguments: partial } }] }),
  ]));
  const anthropic = new AnthropicAdapter(async () => sse([
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call", name: "list_projects", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: partial } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: partial } },
  ]));
  for (const adapter of [openai, anthropic]) {
    const iterator = adapter.stream(request)[Symbol.asyncIterator]();
    await assert.rejects(iterator.next(), {
      code: "MODEL_OUTPUT_TRUNCATED",
      detailCode: "tool_call_truncated",
    });
  }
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

test("stream idle timeout aborts the transport while waiting for headers or the next chunk", async () => {
  const keepAlive = new AbortController();
  const timer = delay(5_000, undefined, { signal: keepAlive.signal }).catch(() => {});
  try {
    for (const Adapter of adapters) {
      for (const sendHeaders of [false, true]) {
        let transportSignal: AbortSignal | undefined;
        let cancelled = false;
        const adapter = new Adapter(async (_url, init) => {
          transportSignal = init.signal;
          if (!sendHeaders) return new Promise(() => {});
          return new Response(new ReadableStream({
            start: (controller) => controller.enqueue(Buffer.from(": keepalive\n\n")),
            cancel: () => { cancelled = true; },
          }));
        });
        await assert.rejects(Array.fromAsync(adapter.stream({
          ...request, timeoutMs: 1_000, idleTimeoutMs: 10,
        })), { code: "MODEL_TIMEOUT" });
        assert.equal(transportSignal?.reason?.code, "MODEL_TIMEOUT");
        assert.equal(cancelled, sendHeaders);
      }
    }
  } finally {
    keepAlive.abort();
    await timer;
  }
});

test("healthy streaming can outlast the idle interval but not the total timeout", async () => {
  const frames = [
    ...Array.from({ length: 6 }, () => completion({ content: "next" })),
    completion({}, "stop"),
  ];
  const adapter = new OpenAICompatibleAdapter(async () => {
    const pending = frames.values();
    return new Response(new ReadableStream({
      async pull(controller) {
        await delay(30);
        const frame = pending.next();
        if (frame.done) controller.close();
        else controller.enqueue(Buffer.from(`data: ${JSON.stringify(frame.value)}\n\n`));
      },
    }));
  });
  const events = await Array.fromAsync(adapter.stream({ ...request, timeoutMs: 2_000, idleTimeoutMs: 160 }));
  assert.deepEqual(events, Array.from({ length: 6 }, () => ({ type: "delta", text: "next" })));
  await assert.rejects(Array.fromAsync(adapter.stream({ ...request, timeoutMs: 150, idleTimeoutMs: 160 })), {
    code: "MODEL_TIMEOUT",
  });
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

test('direct completion retains measured usage and requires an explicit complete finish', async()=>{
  const {executeDirectModelCompletion}=await import('../src/index.ts');
  for(const [reason,truncated] of [['stop',false],['length',true],['content_filter',true],[null,true]] as const){
    const adapter=new OpenAICompatibleAdapter(async(_url,init)=>{
      assert.deepEqual(JSON.parse(String(init.body)).stream_options,{include_usage:true});
      return sse([completion({content:'document'},reason),{choices:[],usage:{prompt_tokens:0,completion_tokens:5}},'data: [DONE]\n\n']);
    });
    const result=await executeDirectModelCompletion(adapter,request);
    assert.equal(result.outputTruncated,truncated);assert.deepEqual(result.usage,{inputTokens:0,outputTokens:5});
  }
  const anthropic=new AnthropicAdapter(async()=>sse([{type:'message_start',message:{usage:{input_tokens:4}}},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:2}},{type:'message_stop'}]));
  assert.deepEqual((await executeDirectModelCompletion(anthropic,request)).usage,{inputTokens:4,outputTokens:2});
  const noUsage=new OpenAICompatibleAdapter(async()=>sse([completion({content:'complete'},'stop')]));
  assert.deepEqual((await executeDirectModelCompletion(noUsage,request)).usage,{});
});
