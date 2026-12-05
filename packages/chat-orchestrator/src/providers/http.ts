import {
  ChatError,
  MAX_MODEL_RESPONSE_BYTES,
  ModelProviderError,
  checkChatAbort,
} from "../errors.ts";
import type { ModelProvider } from "../model-resolver.ts";
import type {
  HttpFetch,
  ModelAdapter,
  ProviderModel,
  ProviderRequestOptions,
  ProviderStreamEvent,
  ProviderStreamRequest,
  ProviderToolCall,
} from "./types.ts";

const MAX_FRAME = 1024 * 1024;
const MAX_SSE_LINES = 20_000;
const MAX_TOOL_CALLS = 32;
const MAX_TOOL_ARGUMENTS = 128 * 1024;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ModelProviderError();
  return value;
}

export function parseRecord(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  return requireRecord(value);
}

export function streamIndex(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new ModelProviderError();
  return value;
}

export function streamText(value: unknown): string {
  if (typeof value !== "string") throw new ModelProviderError();
  return value;
}

type PartialCall = {
  -readonly [Key in keyof ProviderToolCall]: ProviderToolCall[Key];
};

export class ToolCalls {
  private readonly calls = new Map<number, PartialCall>();

  add(index: number, call: Partial<PartialCall>): void {
    let current = this.calls.get(index);
    if (!current) {
      if (this.calls.size >= MAX_TOOL_CALLS) throw new ModelProviderError();
      current = { id: "", name: "", argumentsJson: "" };
      this.calls.set(index, current);
    }
    if (call.id !== undefined && call.id !== current.id) current.id += call.id;
    if (call.name !== undefined && call.name !== current.name)
      current.name += call.name;
    current.argumentsJson += call.argumentsJson ?? "";
    if (
      current.id.length + current.name.length + current.argumentsJson.length >
      MAX_TOOL_ARGUMENTS
    ) {
      throw new ModelProviderError();
    }
  }

  complete(): ProviderToolCall[] {
    const sorted = [...this.calls.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, call]) => ({
        ...call,
        argumentsJson: call.argumentsJson || "{}",
      }));
    const ids = new Set<string>();
    for (const { id, name } of sorted) {
      if (!id || !name || ids.has(id)) throw new ModelProviderError();
      ids.add(id);
    }
    return sorted;
  }
}

async function abortable<Result>(
  signal: AbortSignal,
  operation: () => Promise<Result>,
): Promise<Result> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([cancelled, operation()]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function* bodyText(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  try {
    for (;;) {
      const result = await abortable(signal, () => reader.read());
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > MAX_MODEL_RESPONSE_BYTES) throw new ModelProviderError();
      yield decoder.decode(result.value, { stream: true });
    }
    const remainder = decoder.decode();
    if (remainder) yield remainder;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  let dataLength = 0;
  let skipLf = false;
  let lines = 0;
  for await (const chunk of bodyText(body, signal)) {
    if (chunk === "") continue;
    const previousLength = buffer.length;
    buffer += skipLf && chunk.startsWith("\n") ? chunk.slice(1) : chunk;
    skipLf = false;
    let start = 0;
    const lineBreak = /\r\n|[\r\n]/g;
    lineBreak.lastIndex = previousLength;
    for (
      let match = lineBreak.exec(buffer);
      match;
      match = lineBreak.exec(buffer)
    ) {
      skipLf = match[0] === "\r" && lineBreak.lastIndex === buffer.length;
      if (++lines > MAX_SSE_LINES || match.index - start > MAX_FRAME)
        throw new ModelProviderError();
      const line = buffer.slice(start, match.index);
      start = lineBreak.lastIndex;
      if (line === "") {
        if (data.length) yield { event, data: data.join("\n") };
        event = "";
        data = [];
        dataLength = 0;
        continue;
      }
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      const raw = colon === -1 ? "" : line.slice(colon + 1);
      const value = raw.startsWith(" ") ? raw.slice(1) : raw;
      if (field === "event") event = value;
      if (field === "data") {
        dataLength += value.length + 1;
        if (dataLength > MAX_FRAME) throw new ModelProviderError();
        data.push(value);
      }
    }
    buffer = buffer.slice(start);
    if (buffer.length > MAX_FRAME) throw new ModelProviderError();
  }
}

function providerUrl(baseUrl: string, provider: ModelProvider): string {
  const url = new URL(baseUrl);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new ModelProviderError();
  }
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname =
    provider === "openai_compatible"
      ? `${prefix || "/v1"}/chat/completions`
      : `${prefix}${prefix.endsWith("/v1") ? "" : "/v1"}/messages`;
  return url.href;
}

export abstract class HttpModelAdapter implements ModelAdapter {
  abstract readonly provider: ModelProvider;
  private readonly fetch: HttpFetch;

  constructor(fetch: HttpFetch) {
    this.fetch = fetch;
  }

  protected abstract headers(apiKey: string): Record<string, string>;
  protected abstract streamPayload(request: ProviderStreamRequest): object;
  protected abstract probePayload(model: string): object;
  protected abstract validProbe(payload: Record<string, unknown>): boolean;
  protected abstract parse(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): AsyncGenerator<ProviderStreamEvent>;

  private async post(
    model: ProviderModel,
    payload: object,
    signal: AbortSignal,
    stream: boolean,
  ) {
    const response = await abortable(signal, () =>
      this.fetch(providerUrl(model.baseUrl, this.provider), {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          accept: stream ? "text/event-stream" : "application/json",
          ...this.headers(model.apiKey),
        },
        body: JSON.stringify(payload),
        signal,
      }),
    );
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      throw new ModelProviderError(response.status);
    }
    return response.body;
  }

  async testConnection(
    model: ProviderModel,
    options: ProviderRequestOptions = {},
  ): Promise<void> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    try {
      const body = await this.post(
        model,
        this.probePayload(model.model),
        signal,
        false,
      );
      let text = "";
      for await (const chunk of bodyText(body, signal)) {
        text += chunk;
        if (text.length > MAX_FRAME) throw new ModelProviderError();
      }
      if (!this.validProbe(parseRecord(text))) throw new ModelProviderError();
    } catch (error) {
      this.fail(error, timeout, options.signal);
    }
  }

  async *stream(
    request: ProviderStreamRequest,
  ): AsyncGenerator<ProviderStreamEvent> {
    const timeout = AbortSignal.timeout(request.timeoutMs ?? 60_000);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;
    try {
      const body = await this.post(
        request.model,
        this.streamPayload(request),
        signal,
        true,
      );
      for await (const event of this.parse(body, signal)) {
        signal.throwIfAborted();
        yield event;
      }
      signal.throwIfAborted();
    } catch (error) {
      this.fail(error, timeout, request.signal);
    }
  }

  private fail(
    error: unknown,
    timeout: AbortSignal,
    signal?: AbortSignal,
  ): never {
    checkChatAbort(signal);
    if (
      timeout.aborted ||
      (error instanceof ChatError && error.code === "MODEL_TIMEOUT")
    )
      throw new ChatError("MODEL_TIMEOUT");
    throw new ModelProviderError(
      error instanceof ModelProviderError ? error.httpStatus : undefined,
    );
  }
}
