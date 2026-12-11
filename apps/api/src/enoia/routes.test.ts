import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Hono } from "hono";
import type { hc, InferResponseType } from "hono/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vite-plus/test";
import type { ApiEnvironment } from "../api-environment";
import type { AppType } from "../index";
import { clientIpMiddleware } from "../utils/client-ip";
import { createEnoiaV1Routes } from "./routes";
import { createEnoiaService } from "./service";

const { insert, select } = vi.hoisted(() => ({
  insert: vi.fn(),
  select: vi.fn(),
}));

vi.mock("../database", () => ({ default: { insert, select }, schema: {} }));

function workspaceSelection(rows: { role: string | null; archivedAt: Date | null }[]) {
  return { leftJoin: () => ({ where: () => ({ limit: async () => rows }) }) };
}

const loopback = "127.0.0.1";
const localOrigin = `http://${loopback}:5173`;
const path = "/v1/workspaces/workspace-fixture/runtimes";
const node = { nodeId: "node-fixture", ownerUserId: "user-fixture" };

type Transport = {
  origin?: string;
  peer?: string | null;
  encrypted?: boolean;
  headers?: HeadersInit;
  trustedProxies?: string;
  sessionId?: string | null;
};

function registerRuntime(transport: Transport) {
  const {
    origin = localOrigin,
    encrypted = false,
    headers,
    trustedProxies = "127.0.0.0/8,::1,10.0.0.0/24",
    sessionId = "session-fixture",
  } = transport;
  const peer = "peer" in transport ? transport.peer : loopback;
  vi.stubEnv("TRUSTED_PROXIES", trustedProxies);
  const app = new Hono<ApiEnvironment>()
    .use(clientIpMiddleware())
    .use(async (context, next) => {
      context.set("userId", node.ownerUserId);
      context.set("session", sessionId === null ? null : {
        id: sessionId,
        userId: node.ownerUserId,
        token: "fixture-session",
        createdAt: new Date(),
        updatedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
      await next();
    })
    .route("/v1", createEnoiaV1Routes(createEnoiaService()));
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  const request = new Request(`${origin}${path}`, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify({
      name: "Runtime fixture",
      visibility: "personal",
      deploymentKind: "local",
    }),
  });
  if (peer === null) return app.request(request);
  const socket = new Socket();
  Object.defineProperties(socket, {
    remoteAddress: { value: peer },
    encrypted: { value: encrypted },
  });
  const incoming = new IncomingMessage(socket);
  return app.request(request, undefined, {
    incoming,
    outgoing: new ServerResponse(incoming),
  });
}

it("disables cache and transformation for the runtime SSE stream", async () => {
  select.mockReturnValueOnce({ from: () => workspaceSelection([{ role: "owner", archivedAt: null }]) });
  const service = createEnoiaService();
  const app = new Hono<ApiEnvironment>()
    .use(async (context, next) => {
      context.set("userId", node.ownerUserId);
      await next();
    })
    .route("/v1", createEnoiaV1Routes(service));
  expect((await app.request("/workspaces/workspace-fixture/runtimes/stream")).status).toBe(404);
  const response = await app.request(`${path}/stream`);
  try {
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform");
  } finally {
    await response.body?.cancel();
    await service.stop();
  }
});

it("exposes the same public Run type across AppType endpoints", () => {
  type Routes = ReturnType<typeof hc<AppType>>["enoia"]["v1"]["workspaces"][":workspaceId"];
  type Dispatched = InferResponseType<Routes["runs"]["dispatch"]["$post"], 201>["run"];
  type Listed = InferResponseType<Routes["tasks"][":taskId"]["runs"]["$get"], 200>["runs"][number];
  type Read = InferResponseType<Routes["runs"][":runId"]["$get"], 200>["run"];
  type Released = InferResponseType<Routes["runs"][":runId"]["release"]["$post"], 200>["run"];
  expectTypeOf<Dispatched>().toEqualTypeOf<Listed>();
  expectTypeOf<Dispatched>().toEqualTypeOf<Read>();
  expectTypeOf<Dispatched>().toEqualTypeOf<Released>();
});

describe("runtime registration transport", () => {
  beforeEach(() => {
    insert
      .mockReset()
      .mockReturnValue({ values: () => ({ returning: async () => [node] }) });
    select.mockReset().mockReturnValue({
      from: () => ({
        ...workspaceSelection([{ role: "owner", archivedAt: null }]),
        innerJoin: () => ({ where: () => ({ orderBy: async () => [node] }) }),
      }),
    });
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([null, "enoia-mcp:fixture", "enoia-device:fixture"])("rejects non-interactive session %s before workspace checks", async (sessionId) => {
    const response = await registerRuntime({ sessionId, headers: { "X-Actor-Kind": "human" } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "HUMAN_SESSION_REQUIRED" });
    expect(select).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [], status: 404, code: "NOT_FOUND" },
    { rows: [{ role: null, archivedAt: null }], status: 403, code: "FORBIDDEN" },
    { rows: [{ role: "owner", archivedAt: new Date() }], status: 403, code: "WORKSPACE_ARCHIVED" },
  ])("rejects workspace access with $code before issuing a runtime token", async ({ rows, status, code }) => {
    select.mockReturnValueOnce({ from: () => workspaceSelection(rows) });
    const response = await registerRuntime({});
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(insert).not.toHaveBeenCalled();
  });

  const allowed: [string, Transport][] = [
    [
      "direct TLS regardless of forwarded headers",
      {
        encrypted: true,
        peer: "192.0.2.1",
        origin: "https://remote.example.test",
        headers: { "X-Forwarded-Proto": "http" },
      },
    ],
    [
      "synthetic HTTPS without a socket",
      { peer: null, origin: "https://remote.example.test" },
    ],
    [
      "synthetic HTTPS with agreeing forwarded protocol",
      {
        peer: null,
        origin: "https://remote.example.test",
        headers: { Forwarded: 'proto="HTTPS"' },
      },
    ],
    ["direct loopback HTTP", {}],
    ["synthetic loopback HTTP without a socket", { peer: null }],
    ["direct loopback HTTP without proxy trust", { trustedProxies: "none" }],
    ["direct loopback HTTP with Host", { headers: { Host: "localhost:5173" } }],
    [
      "IPv6 loopback HTTP",
      {
        origin: "http://[::1]:5173",
        peer: "::1",
        headers: { Host: "[::1]:5173" },
      },
    ],
    [
      "IPv4-mapped loopback HTTP",
      {
        origin: "http://[::ffff:127.0.0.1]",
        peer: "::ffff:127.0.0.1",
        headers: { Host: "[::ffff:127.0.0.1]" },
      },
    ],
    [
      "local proxy with a loopback forwarding chain",
      {
        headers: {
          "X-Forwarded-For": "::1, 127.0.0.1",
          "X-Forwarded-Host": "localhost:5173, [::1]:5173",
          Forwarded:
            'for="[::1]:5173";by=127.0.0.1;host="localhost:5173";proto=https, for=127.0.0.1',
        },
      },
    ],
    [
      "trusted loopback HTTPS proxy for a public client",
      {
        headers: {
          Host: "remote.example.test",
          "X-Forwarded-Proto": "HTTPS",
          "X-Forwarded-For": "192.0.2.1",
          "X-Forwarded-Host": "remote.example.test",
        },
      },
    ],
    [
      "trusted non-loopback HTTPS proxy with consistent headers",
      {
        peer: "10.0.0.2",
        headers: {
          "X-Forwarded-Proto": "https",
          Forwarded:
            'for="[2001:db8::1]:1234";proto=https;host=remote.example.test;ext="a,b;c\\\"d"',
        },
      },
    ],
  ];

  it.each(allowed)("issues a token for %s", async (_label, transport) => {
    const response = await registerRuntime(transport);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      node,
      token: expect.any(String),
    });
    expect(insert).toHaveBeenCalledOnce();
  });

  const deniedLoopback: [string, Record<string, string>][] = [
    ["plain forwarded protocol", { "X-Forwarded-Proto": "http" }],
    ["multiple forwarded protocols", { "X-Forwarded-Proto": "https, http" }],
    ["repeated HTTPS protocol", { "X-Forwarded-Proto": "https, https" }],
    ["a blank forwarded protocol", { "X-Forwarded-Proto": "" }],
    ["a malformed forwarded protocol", { "X-Forwarded-Proto": "https://" }],
    [
      "a non-loopback forwarded host",
      { "X-Forwarded-Host": "remote.example.test, localhost" },
    ],
    ["an empty forwarded host", { "X-Forwarded-Host": "" }],
    ["a malformed forwarded host", { "X-Forwarded-Host": "localhost:65536" }],
    ["an IPv4 address in IPv6 brackets", { "X-Forwarded-Host": "[127.0.0.1]" }],
    ["a blank forwarded-host hop", { "X-Forwarded-Host": "localhost, " }],
    ["an RFC 7239 remote host", { Forwarded: "host=remote.example.test" }],
    [
      "an RFC 7239 remote client",
      { Forwarded: "for=192.0.2.1, for=127.0.0.1" },
    ],
    ["an RFC 7239 unknown client", { Forwarded: "for=unknown" }],
    ["an RFC 7239 malformed client", { Forwarded: "for=localhost" }],
    ["an RFC 7239 remote proxy", { Forwarded: "by=203.0.113.5" }],
    ["an RFC 7239 plaintext protocol", { Forwarded: "proto=http" }],
    ["an RFC 7239 malformed quoted string", { Forwarded: 'for="[::1]' }],
    ["an empty RFC 7239 header", { Forwarded: "" }],
    [
      "an RFC 7239 duplicate protocol",
      { Forwarded: "proto=https;PROTO=https" },
    ],
    [
      "an oversized forwarded IP chain",
      { "X-Forwarded-For": `${loopback},${" ".repeat(8192)}::1` },
    ],
    [
      "a forwarded IP chain over 64 hops",
      { "X-Forwarded-For": Array(65).fill(loopback).join(",") },
    ],
    ["a malformed forwarded IP", { "X-Forwarded-For": `invalid, ${loopback}` }],
    ["a public forwarded IP", { "X-Forwarded-For": `192.0.2.1, ${loopback}` }],
    ["a blank forwarded IP header", { "X-Forwarded-For": " \t " }],
    [
      "contradictory HTTPS headers",
      { "X-Forwarded-Proto": "https", Forwarded: "proto=http" },
    ],
    ["contradictory RFC 7239 hops", { Forwarded: "proto=http, proto=https" }],
    [
      "a malformed RFC 7239 header alongside HTTPS",
      { "X-Forwarded-Proto": "https", Forwarded: "for=127.0.0.1;" },
    ],
    [
      "an oversized RFC 7239 header alongside HTTPS",
      { "X-Forwarded-Proto": "https", Forwarded: `ext="${"x".repeat(8192)}"` },
    ],
    [
      "an RFC 7239 chain over 64 hops alongside HTTPS",
      {
        "X-Forwarded-Proto": "https",
        Forwarded: Array(65).fill("by=127.0.0.1").join(","),
      },
    ],
  ];

  const denied: [string, Transport][] = [
    ...deniedLoopback.map(([label, headers]): [string, Transport] => [
      label,
      { headers: { Host: loopback, ...headers } },
    ]),
    [
      "a non-loopback URL with a loopback Host",
      { origin: "http://remote.example.test", headers: { Host: loopback } },
    ],
    [
      "a non-loopback Host with a loopback URL",
      { headers: { Host: "remote.example.test" } },
    ],
    ["a non-loopback trusted peer without HTTPS", { peer: "10.0.0.2" }],
    ["a real socket without a remote address", { peer: undefined }],
    [
      "a public forwarding hop beyond an untrusted loopback hop",
      {
        trustedProxies: loopback,
        headers: { Host: loopback, "X-Forwarded-For": "198.51.100.1, ::1" },
      },
    ],
    [
      "an untrusted loopback peer claiming HTTPS",
      { trustedProxies: "none", headers: { "X-Forwarded-Proto": "https" } },
    ],
    [
      "an untrusted peer claiming HTTPS",
      {
        peer: "192.0.2.1",
        headers: { "X-Forwarded-Proto": "https", "X-Forwarded-For": loopback },
      },
    ],
    [
      "an untrusted peer claiming RFC 7239 HTTPS",
      { peer: "192.0.2.1", headers: { Forwarded: "proto=https" } },
    ],
    [
      "trusted proxy with Forwarded as the sole HTTPS proof for a public host and client",
      {
        headers: {
          Host: "remote.example.test",
          Forwarded: 'for=192.0.2.1;host=remote.example.test;PrOtO="HTTPS"',
        },
      },
    ],
    [
      "RFC 7239 HTTPS with a public client on a loopback host",
      {
        headers: { Host: loopback, Forwarded: "for=192.0.2.1;proto=https" },
      },
    ],
    [
      "HTTPS claimed only by an earlier RFC 7239 hop",
      {
        headers: {
          Host: "remote.example.test",
          Forwarded: "proto=https, for=192.0.2.1",
        },
      },
    ],
    [
      "synthetic HTTPS with a contradictory header",
      {
        peer: null,
        origin: "https://remote.example.test",
        headers: { "X-Forwarded-Proto": "http" },
      },
    ],
    [
      "synthetic HTTPS with contradictory RFC 7239 evidence",
      {
        peer: null,
        origin: "https://remote.example.test",
        headers: { Forwarded: "proto=http" },
      },
    ],
    [
      "synthetic loopback HTTP with a forwarded IP",
      { peer: null, headers: { "X-Forwarded-For": loopback } },
    ],
    [
      "a socket without TLS or trusted HTTPS regardless of URL scheme",
      { origin: "https://remote.example.test" },
    ],
  ];

  it.each(denied)(
    "rejects %s before creating a runtime",
    async (_label, transport) => {
      const response = await registerRuntime(transport);
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body).toMatchObject({ code: "HTTPS_REQUIRED" });
      expect(body).not.toHaveProperty("token");
      expect(insert).not.toHaveBeenCalled();
    },
  );
});
