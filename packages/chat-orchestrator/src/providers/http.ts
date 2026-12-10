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
const MAX_SSE_LINES = 100_000;
const MAX_TOOL_CALLS = 32;
const MAX_TOOL_ARGUMENTS = 128 * 1024;
const DEFAULT_STREAM_IDLE_MS = 60_000;

export type WaitForModelInput = <Result>(operation: () => Promise<Result>) => Promise<Result>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function malformedSse() {
  return new ModelProviderError(undefined, "malformed_sse");
}

export function truncatedToolCall() {
  return new ChatError("MODEL_OUTPUT_TRUNCATED", { detailCode: "tool_call_truncated" });
}

export function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw malformedSse();
  return value;
}

export function parseRecord(
  json: string,
  invalid = malformedSse,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw invalid();
  }
  if (!isRecord(value)) throw invalid();
  return value;
}

export function streamIndex(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw malformedSse();
  return value;
}

export function streamText(value: unknown): string {
  if (typeof value !== "string") throw malformedSse();
  return value;
}

type PartialCall = {
  -readonly [Key in keyof ProviderToolCall]: ProviderToolCall[Key];
};

export class ToolCalls {
  private readonly calls = new Map<number, { call: PartialCall; bytes: number }>();

  get size() {
    return this.calls.size;
  }

  add(index: number, call: Partial<PartialCall>): void {
    let current = this.calls.get(index);
    if (!current) {
      if (this.calls.size >= MAX_TOOL_CALLS) throw truncatedToolCall();
      current = { call: { id: "", name: "", argumentsJson: "" }, bytes: 0 };
      this.calls.set(index, current);
    }
    const id = call.id !== current.call.id ? call.id ?? "" : "";
    const name = call.name !== current.call.name ? call.name ?? "" : "";
    const args = call.argumentsJson ?? "";
    current.bytes += Buffer.byteLength(id) + Buffer.byteLength(name) + Buffer.byteLength(args);
    if (current.bytes > MAX_TOOL_ARGUMENTS) throw truncatedToolCall();
    current.call.id += id;
    current.call.name += name;
    current.call.argumentsJson += args;
  }

  complete(): ProviderToolCall[] {
    const sorted = [...this.calls.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, { call }]) => ({
        ...call,
        argumentsJson: call.argumentsJson || "{}",
      }));
    const ids = new Set<string>();
    for (const { id, name } of sorted) {
      if (!id || !name || ids.has(id)) throw malformedSse();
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
  waitForInput: WaitForModelInput,
  invalidText: () => ModelProviderError,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  function decode(chunk?: Uint8Array) {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw invalidText();
    }
  }
  try {
    for (;;) {
      const result = await waitForInput(() => reader.read());
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > MAX_MODEL_RESPONSE_BYTES) throw new ModelProviderError();
      yield decode(result.value);
    }
    const remainder = decode();
    if (remainder) yield remainder;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function* readSse(
  body: ReadableStream<Uint8Array>,
  waitForInput: WaitForModelInput,
) {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  let dataLength = 0;
  let skipLf = false;
  let lines = 0;
  for await (const chunk of bodyText(body, waitForInput, malformedSse)) {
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
        throw malformedSse();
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
        if (dataLength > MAX_FRAME) throw malformedSse();
        data.push(value);
      }
    }
    buffer = buffer.slice(start);
    if (buffer.length > MAX_FRAME) throw malformedSse();
  }
  if (buffer || data.length) throw malformedSse();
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
    waitForInput: WaitForModelInput,
    request: ProviderStreamRequest,
  ): AsyncGenerator<ProviderStreamEvent>;

  private async post(
    model: ProviderModel,
    payload: object,
    signal: AbortSignal,
    waitForInput: WaitForModelInput,
    stream: boolean,
  ) {
    const response = await waitForInput(() =>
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
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const { status: httpStatus } = response;
      if (httpStatus === 401 || httpStatus === 403)
        throw new ChatError("MODEL_AUTH_FAILED", { httpStatus });
      if (httpStatus === 429)
        throw new ChatError("MODEL_RATE_LIMITED", { httpStatus });
      throw new ModelProviderError(httpStatus, "upstream_http_error");
    }
    if (!response.body)
      throw stream ? malformedSse() : new ModelProviderError();
    return response.body;
  }

  async testConnection(
    model: ProviderModel,
    options: ProviderRequestOptions = {},
  ): Promise<void> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    const waitForInput: WaitForModelInput = (operation) => abortable(signal, operation);
    try {
      const body = await this.post(
        model,
        this.probePayload(model.model),
        signal,
        waitForInput,
        false,
      );
      const invalid = () => new ModelProviderError();
      let text = "";
      for await (const chunk of bodyText(body, waitForInput, invalid)) {
        text += chunk;
        if (text.length > MAX_FRAME) throw invalid();
      }
      if (!this.validProbe(parseRecord(text, invalid))) throw invalid();
    } catch (error) {
      this.fail(error, timeout, options.signal);
    }
  }

  async *stream(
    request: ProviderStreamRequest,
  ): AsyncGenerator<ProviderStreamEvent> {
    const totalMs = request.timeoutMs ?? 60_000;
    const idleMs = request.idleTimeoutMs ?? Math.min(totalMs, DEFAULT_STREAM_IDLE_MS);
    const idle = new AbortController();
    const timeout = AbortSignal.any([AbortSignal.timeout(totalMs), idle.signal]);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;
    const waitForInput: WaitForModelInput = async (operation) => {
      const timer = setTimeout(() => idle.abort(new ChatError("MODEL_TIMEOUT")), idleMs).unref();
      try {
        return await abortable(signal, operation);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const body = await this.post(
        request.model,
        this.streamPayload(request),
        signal,
        waitForInput,
        true,
      );
      for await (const event of this.parse(body, waitForInput, request)) {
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
    if (error instanceof ModelProviderError)
      throw new ModelProviderError(error.httpStatus, error.detailCode);
    if (error instanceof ChatError) throw new ChatError(error.code, error);
    throw new ModelProviderError(undefined, "network_error");
  }
}
