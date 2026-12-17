import { TRACE_HEADER, traceIdSchema } from "@enoia/contracts";
import { Context } from "hono";
import { v7 } from "uuid";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ApiEnvironment } from "../../../api-environment";
import app, { startServer } from "../../../index";
import { invokePlatformCommand, readPlatformConfig } from "..";

const { query, startup } = vi.hoisted(() => {
  vi.stubEnv("AUTH_SECRET", crypto.randomUUID());
  return { query: vi.fn(), startup: vi.fn() };
});
vi.mock("dotenv-mono", () => ({ config: () => ({}) }));
vi.mock("../../../database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../database")>()),
  getDatabasePool: () => ({ query }),
}));
vi.mock("../../../database/prepare-database-startup", () => ({
  prepareDatabaseStartup: startup,
}));
afterEach(() => {
  vi.restoreAllMocks();
  query.mockReset();
});
afterAll(() => vi.unstubAllEnvs());

describe("API startup configuration", () => {
  it("keeps Kaneo defaults, local database derivation and optional integrations", () => {
    expect(readPlatformConfig({})).toEqual({ port: 1337, hostname: undefined });
    expect(
      readPlatformConfig({
        KANEO_HOST: "::1",
        KANEO_PORT: "65535",
        KANEO_API_URL: "http://127.0.0.1:1337/api",
        KANEO_CLIENT_URL: "https://localhost",
        POSTGRES_PASSWORD_FILE: "/fixture/ignored",
      }),
    ).toEqual({ port: 65535, hostname: "::1" });
  });

  it.each(["0", "65536", "1.5", "0x50", " 80", ""])(
    "rejects port %j",
    (port) => {
      expect(() => readPlatformConfig({ KANEO_PORT: port })).toThrow(
        "KANEO_PORT",
      );
    },
  );

  it.each([
    "postgresql:/fixture:private@db.invalid/demo",
    "postgresql:fixture:private@db.invalid/demo",
    "postgresql://",
    "postgresql:///demo",
    "postgresql:///fixture:private@db.invalid/demo?host=/tmp",
    "postgresql:///demo?host=%20",
    "postgresql://fixture:private@db.invalid:0/demo",
  ])(
    "rejects a malformed PostgreSQL address without including its value",
    (url) => {
      expect(() => readPlatformConfig({ DATABASE_URL: url })).toThrow(
        /^Invalid API configuration: DATABASE_URL$/,
      );
    },
  );

  it.each([
    "postgresql:///kaneo?host=/tmp",
    "postgresql://%2Ftmp/kaneo",
    "postgresql://fixture:private@db.invalid:5432/demo",
    "postgres://[::1]/demo",
  ])("prefers a valid database URL over unused POSTGRES_* inputs", (url) => {
    expect(
      readPlatformConfig({
        DATABASE_URL: url,
        POSTGRES_HOST: "invalid/host",
        POSTGRES_PORT: "invalid",
      }).port,
    ).toBe(1337);
  });

  it.each([
    ["POSTGRES_PORT", "70000"],
    ["POSTGRES_PORT", "5432/path"],
    ["POSTGRES_PORT", "1.5"],
    ["POSTGRES_HOST", "name:private@db.invalid"],
    ["POSTGRES_HOST", "db.invalid/demo"],
    ["POSTGRES_HOST", "[fe80::1%en0]"],
  ])(
    "rejects malformed derived %s before building a credentialed URL",
    (field, value) => {
      expect(() =>
        readPlatformConfig({
          DATABASE_URL: "",
          POSTGRES_PASSWORD: "fixture-private",
          [field]: value,
        }),
      ).toThrow(new Error(`Invalid API configuration: ${field}`));
    },
  );

  it("reports bad field names only and aborts before migration", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("startup aborted");
    });
    vi.stubEnv("KANEO_PORT", "0");
    vi.stubEnv("KANEO_HOST", "not a host");
    vi.stubEnv("KANEO_API_URL", "https://fixture:private@api.invalid");
    vi.stubEnv("KANEO_CLIENT_URL", "file:///fixture/private");
    vi.stubEnv("DATABASE_URL", "mysql://fixture:private@db.invalid");
    await expect(startServer(vi.fn())).rejects.toThrow("startup aborted");
    expect(exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "Invalid API configuration: KANEO_PORT, KANEO_HOST, KANEO_API_URL, KANEO_CLIENT_URL, DATABASE_URL",
    );
    expect(startup).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe("public control plane probes", () => {
  it("serves liveness without a dependency check and preserves the original Kaneo endpoint", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const legacy = await app.request("/api/health");
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual({ status: "ok" });
    expect(legacy.headers.has(TRACE_HEADER)).toBe(false);
    expect(info).not.toHaveBeenCalled();

    const traceId = v7();
    const response = await app.request("/healthz", {
      headers: { [TRACE_HEADER]: traceId },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get(TRACE_HEADER)).toBe(traceId);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(query).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(info.mock.calls[0]![0])).toMatchObject({
      level: "info",
      traceId,
      module: "platform",
      errCode: null,
      probe: "healthz",
      status: 200,
    });
  });

  it("uses the shared database pool and generates an ID when missing", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    query.mockResolvedValueOnce({ rows: [{}] });
    const response = await app.request("/readyz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(
      traceIdSchema.safeParse(response.headers.get(TRACE_HEADER)).success,
    ).toBe(true);
    expect(query).toHaveBeenCalledWith({
      text: "SELECT 1",
      query_timeout: 2_000,
    });
  });

  it("never echoes invalid trace headers, credentials or dependency exceptions", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockRejectedValueOnce(
      new Error("postgresql://fixture:private@db.invalid"),
    );
    const response = await app.request(
      "/readyz?token=private&password=private",
      {
        headers: {
          [TRACE_HEADER]: "private",
          authorization: "Bearer private",
          "X-API-Key": "private",
          cookie: "secret=private",
        },
      },
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "unavailable" });
    const traceId = traceIdSchema.parse(response.headers.get(TRACE_HEADER));
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toHaveLength(1);
    expect(JSON.parse(error.mock.calls[0]![0])).toEqual({
      ts: expect.any(String),
      level: "error",
      traceId,
      module: "platform",
      tenantId: null,
      actorId: null,
      errCode: "DATABASE_UNAVAILABLE",
      probe: "readyz",
      status: 503,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  });
});

describe("platform command delegation", () => {
  const project = {
    workspaceId: "workspace",
    projectId: "project",
    payload: {},
  };

  it("requires an authenticated context even if the body claims a principal", () => {
    const c = new Context<ApiEnvironment>(new Request("http://localhost/"));
    expect(() =>
      invokePlatformCommand(c, "delivery.project.inspect", {
        ...project,
        userId: "user",
      }),
    ).toThrow("Verified credentials required");
  });

  it.each([
    [
      "delivery.project.inspect",
      { ...project, payload: { unexpected: true } },
      "INVALID_PAYLOAD",
    ],
    ["dependency.contract.create", project, "IDEMPOTENCY_KEY_REQUIRED"],
    [
      "role.definition.draft",
      { workspaceId: "workspace", payload: {} },
      "IDEMPOTENCY_KEY_REQUIRED",
    ],
    [
      "delivery.project.switch_v2",
      { ...project, tier: "allow" },
      "HUMAN_SESSION_REQUIRED",
    ],
  ] as const)(
    "enforces the registered policy for %s",
    async (command, body, code) => {
      const c = new Context<ApiEnvironment>(new Request("http://localhost/"));
      c.set("userId", "user");
      c.set("apiKey", {
        id: "fixture",
        userId: "user",
        enabled: true,
        permissions: {},
      });
      await expect(
        invokePlatformCommand(c, command, body),
      ).rejects.toMatchObject({ code });
    },
  );
});
