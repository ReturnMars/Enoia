import { createServer } from "node:http";
import { describe, expect, it, vi, afterEach } from "vite-plus/test";
import {
  createGuardedModelFetch,
  ModelDestinationError,
  validateModelBaseUrl,
} from "./chat-outbound";

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));

afterEach(() => {
  vi.unstubAllEnvs();
  lookup.mockReset();
});

describe("model outbound transport", () => {
  it.each([
    "http://127.9.0.1",
    "http://10.0.0.1",
    "http://172.31.0.1",
    "http://192.168.1.1",
    "http://169.254.169.254",
    "http://100.64.0.1",
    "http://0.0.0.0",
    "http://224.0.0.1",
    "http://[::1]",
    "http://[::]",
    "http://[2::1]",
    "http://[::ffff:127.1.0.1]",
    "http://[fe80::1]",
    "http://[fe80::1%25en0]",
    "http://[fd00::1]",
    "http://[ff02::1]",
    "file:///tmp/provider",
    "https://user:password@8.8.8.8",
    "not a URL",
  ])("blocks %s", async (url) => {
    vi.stubEnv("ENOIA_MODEL_SSRF_ALLOWLIST", "");
    await expect(validateModelBaseUrl(url)).rejects.toBeInstanceOf(
      ModelDestinationError,
    );
  });

  it("requires all DNS answers to pass and supports exact names, IPv4 CIDRs and IPv6 literals", async () => {
    vi.stubEnv("ENOIA_MODEL_SSRF_ALLOWLIST", "");
    lookup.mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "10.9.2.1", family: 4 },
    ]);
    await expect(
      validateModelBaseUrl("https://model.example.test"),
    ).rejects.toBeInstanceOf(ModelDestinationError);
    vi.stubEnv(
      "ENOIA_MODEL_SSRF_ALLOWLIST",
      "10.9.0.0/16,[fd00::abcd],allow.example.test",
    );
    await expect(
      validateModelBaseUrl("https://model.example.test"),
    ).resolves.toBeUndefined();
    await expect(
      validateModelBaseUrl("https://[fd00::abcd]"),
    ).resolves.toBeUndefined();
    await expect(
      validateModelBaseUrl("https://[fd00::abce]"),
    ).rejects.toBeInstanceOf(ModelDestinationError);
    lookup.mockResolvedValue([{ address: "192.168.0.1", family: 4 }]);
    await expect(
      validateModelBaseUrl("https://allow.example.test"),
    ).resolves.toBeUndefined();
    await expect(
      validateModelBaseUrl("https://not.allow.example.test"),
    ).rejects.toBeInstanceOf(ModelDestinationError);
  });

  it("pins the approved DNS result and never sends the redirect request", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      if (request.url === "/redirect")
        response.writeHead(302, { Location: "/sink" }).end();
      else response.writeHead(200).end("ok");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
      vi.stubEnv("ENOIA_MODEL_SSRF_ALLOWLIST", "model.example.test");
      const bound = server.address();
      if (!bound || typeof bound === "string")
        throw new Error("Missing test listener");
      const url = `http://model.example.test:${bound.port}`;
      const guarded = createGuardedModelFetch();
      const init = {
        signal: AbortSignal.timeout(3000),
        headers: { authorization: "Bearer test-secret" },
      };
      const result = await guarded(url, init);
      expect(await new Response(result.body).text()).toBe("ok");
      await expect(guarded(`${url}/redirect`, init)).rejects.toBeInstanceOf(
        ModelDestinationError,
      );
      expect(requests).toBe(2);
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("honors an abort during DNS resolution without exposing credentials", async () => {
    lookup.mockReturnValue(new Promise(() => {}));
    const abort = new AbortController();
    const guarded = createGuardedModelFetch();
    const result = guarded("https://fixture.example.test", {
      signal: abort.signal,
      headers: { "x-api-key": "fixture-api-key" },
    });
    abort.abort(new Error("fixture-api-key"));
    await expect(result).rejects.toMatchObject({ code: "CHAT_ABORTED" });
  });

  it("rejects a cumulative oversized response and closes its upstream before EOF", async () => {
    const chunk = Buffer.alloc(512 * 1024);
    let upstreamClosed = false;
    const server = createServer((_request, response) => {
      let sent = 0;
      const send = () => {
        if (sent++ < 10) response.write(chunk, send);
      };
      response.on("close", () => {
        upstreamClosed = true;
      });
      send();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      vi.stubEnv("ENOIA_MODEL_SSRF_ALLOWLIST", "127.0.0.1");
      const bound = server.address();
      if (!bound || typeof bound === "string")
        throw new Error("Missing test listener");
      const result = await createGuardedModelFetch()(
        `http://127.0.0.1:${bound.port}`,
        {
          signal: AbortSignal.timeout(3000),
        },
      );
      await expect(
        new Response(result.body).arrayBuffer(),
      ).rejects.toMatchObject({ code: "MODEL_PROVIDER_ERROR" });
      await vi.waitFor(() => expect(upstreamClosed).toBe(true));
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
