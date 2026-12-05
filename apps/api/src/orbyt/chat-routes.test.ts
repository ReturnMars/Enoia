import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ApiEnvironment } from "../api-environment";
import { chatContext } from "./chat-context";
import { OpenAICompatibleAdapter } from "./chat-core";
import * as chatMessages from "./chat-messages";
import { repositoryEntries } from "./chat-repository";
import { createOrbytRoutes } from "./routes";
import { createOrbytService } from "./service";

const { select, update } = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../database", () => ({ default: { select, update }, schema: {} }));
const { streamKeyRedactor } = chatMessages;

const prefix = "/workspaces/workspace-test/chat";
const member = {
  role: "member",
  instanceRole: "user",
  workspace: { id: "workspace-test", name: "Test" },
  archivedAt: null,
};

function request(
  path: string,
  identity: "guest" | "session" | "key" = "session",
  init?: RequestInit,
) {
  return new Hono<ApiEnvironment>()
    .use(async (context, next) => {
      if (identity !== "guest") context.set("userId", "user-test");
      if (identity === "session")
        context.set("session", {
          id: "session-test",
          userId: "user-test",
          createdAt: new Date(),
          updatedAt: new Date(),
          expiresAt: new Date(),
          token: "fixture-session",
        });
      if (identity === "key")
        context.set("apiKey", {
          enabled: true,
          id: "fixture",
          userId: "user-test",
          permissions: null,
        });
      await next();
    })
    .route("/", createOrbytRoutes(createOrbytService()))
    .request(`${prefix}${path}`, init);
}

beforeEach(() => {
  select.mockReset();
  update.mockReset();
  select.mockReturnValue({
    from: () => ({
      innerJoin: () => ({ innerJoin: () => ({ where: async () => [member] }) }),
    }),
  });
  vi.stubEnv("ORBYT_CHAT_MASTER_KEY", randomBytes(32).toString("hex"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("mounts chat under the workspace and requires session authentication before database access", async () => {
  const guest = await request("/model-configs", "guest");
  expect(guest.status).toBe(401);
  expect(await guest.json()).toMatchObject({ code: "UNAUTHORIZED" });
  const key = await request("/model-configs", "key");
  expect(key.status).toBe(403);
  expect(await key.json()).toMatchObject({ code: "FORBIDDEN" });
  expect(select).not.toHaveBeenCalled();
});

it.each([undefined, "not-a-master-key"])(
  "fails lazily with 503 for missing or invalid master key",
  async (key) => {
    vi.stubEnv("ORBYT_CHAT_MASTER_KEY", key);
    const response = await request("/sessions");
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      code: "CHAT_KEY_UNAVAILABLE",
    });
  },
);

it.each([
  [[], "FORBIDDEN"],
  [[{ ...member, archivedAt: new Date() }], "WORKSPACE_ARCHIVED"],
])("rejects nonmembers or archived workspaces", async (rows, code) => {
  select.mockReturnValue({
    from: () => ({
      innerJoin: () => ({ innerJoin: () => ({ where: async () => rows }) }),
    }),
  });
  const response = await request("/sessions");
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code });
});

it("rejects client-supplied proposal payload overrides", async () => {
  const response = await request(
    "/proposals/proposal-test/confirm",
    "session",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskId: "changed" }),
    },
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
});

it("rejects NUL in model configs before inserting", async () => {
  const response = await request("/model-configs", "session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: "personal",
      provider: "openai_compatible",
      baseUrl: "https://model.invalid/v1",
      model: "model\u0000name",
      apiKey: "fixture-key",
    }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
  expect(select).toHaveBeenCalledTimes(1);
});

it.each([
  {
    stage: "raw provider output",
    chunks: ["x".repeat(128 * 1024), "x"],
    savedBytes: 128 * 1024,
  },
  {
    stage: "redaction expansion",
    chunks: ["x".repeat(128 * 1024 - 9) + "abcdefghi"],
    savedBytes: 0,
  },
  {
    stage: "redactor flush",
    chunks: ["x".repeat(128 * 1024 - 6) + "abcdef"],
    savedBytes: 128 * 1024 - 6,
  },
])(
  "reports a personal model error when $stage exceeds 128 KiB",
  async ({ chunks, savedBytes }) => {
    const createdAt = new Date();
    const sessionId = "session-test";
    const messageId = "assistant-test";
    const findEnabledTeam = vi.fn(async () => null);
    vi.spyOn(chatMessages, "reserveTurn").mockResolvedValue({
      kind: "turn",
      session: {
        sessionId,
        workspaceId: member.workspace.id,
        createdBy: "user-test",
        scopeKind: "global",
        projectId: null,
        taskId: null,
        title: null,
        createdAt,
        updatedAt: createdAt,
      },
      assistant: {
        messageId,
        sessionId,
        seq: 2,
        role: "assistant",
        clientMessageId: null,
        content: "",
        status: "streaming",
        createdAt,
        toolResults: null,
        contextTruncation: null,
        errorCode: null,
        errorMessage: null,
      },
      history: [],
      selectedModel: {
        modelStore: {
          findEnabledPersonal: async () => ({
            configId: "personal-test",
            source: "personal",
            provider: "openai_compatible",
            baseUrl: "https://model.invalid/v1",
            model: "fixture-model",
          }),
          findEnabledTeam,
        },
        getApiKey: () => "abcdefghi",
      },
    });
    vi.spyOn(chatContext, "loadControlPlane").mockResolvedValue({
      workspace: member.workspace,
      projects: [],
      columns: [],
      tasks: [],
      relations: [],
      projectBindings: [],
      recentTaskComments: [],
    });
    vi.spyOn(chatContext, "loadExecutionPlane").mockResolvedValue({
      nodes: [],
      runs: [],
    });
    vi.spyOn(chatContext, "loadRepositoryIndex").mockResolvedValue({
      entries: [],
    });
    vi.spyOn(OpenAICompatibleAdapter.prototype, "stream").mockImplementation(
      async function* () {
        for (const text of chunks) yield { type: "delta", text };
      },
    );
    const save = vi.fn((_values: { content: string }) => ({
      where: () => ({ returning: async () => [{ id: messageId }] }),
    }));
    update.mockReturnValue({ set: save });

    const response = await request(
      `/sessions/${sessionId}/messages`,
      "session",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientMessageId: "client-test", text: "Hello" }),
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body.trimEnd().split("\n\n").at(-1)).toBe(
      `event: error\ndata: ${JSON.stringify({
        type: "error",
        code: "PERSONAL_MODEL_ERROR",
        message: "The personal model failed. No team model was used.",
        reasonCode: "MODEL_PROVIDER_ERROR",
      })}`,
    );
    expect(body).not.toContain("event: done");
    expect(findEnabledTeam).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorCode: "PERSONAL_MODEL_ERROR",
        toolResults: expect.objectContaining({
          reasonCode: "MODEL_PROVIDER_ERROR",
        }),
      }),
    );
    expect(Buffer.byteLength(save.mock.calls[0]![0].content)).toBe(savedBytes);
  },
);

it("omits repository entries when the checkout is missing or has no commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orbyt-chat-repo-test-"));
  vi.stubEnv("ORBYT_CHAT_REPO_ID", "fixture-repo");
  try {
    vi.stubEnv("ORBYT_CHAT_REPO_ROOT", join(directory, "missing"));
    await expect(repositoryEntries("fixture-repo")).resolves.toEqual([]);

    vi.stubEnv("ORBYT_CHAT_REPO_ROOT", directory);
    await expect(repositoryEntries("fixture-repo")).rejects.toMatchObject({
      code: 128,
    });
    execFileSync("git", ["-C", directory, "init", "--quiet"]);
    await expect(repositoryEntries("fixture-repo")).resolves.toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects another member's personal config without returning any encryption materials", async () => {
  select.mockReturnValueOnce({
    from: () => ({
      innerJoin: () => ({
        innerJoin: () => ({
          where: async () => [{ ...member, role: "owner" }],
        }),
      }),
    }),
  });
  select.mockReturnValueOnce({
    from: () => ({
      where: async () => [
        { ownerUserId: "another-user", ciphertext: "fixture-ciphertext" },
      ],
    }),
  });
  const response = await request("/model-configs/personal-test");
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    code: "FORBIDDEN",
    message: "Access denied.",
  });
});

it("never emits a credential spread over several streamed deltas", () => {
  const redactor = streamKeyRedactor();
  redactor.protect("synthetic-fixture-key");
  expect(
    [
      redactor.delta("key: syn"),
      redactor.delta("thetic-fixt"),
      redactor.delta("ure-key end"),
      redactor.flush(),
    ].join(""),
  ).toBe("key: [REDACTED] end");
});

it.each(["I created 3 tasks", "All checks pass", "Yes", "Check the disk"])(
  "preserves short API-key prefixes at the end of %s",
  (reply) => {
    const redactor = streamKeyRedactor();
    redactor.protect("sk-live-secret-1234");
    expect(redactor.delta(reply) + redactor.flush()).toBe(reply);
    expect(redactor.flush()).toBe("");
  },
);

it("redacts full, split and long trailing prefixes of a real secret", () => {
  const redactor = streamKeyRedactor();
  redactor.protect("sk-live-secret-1234");
  expect(redactor.delta("key sk-live-secret-1234 end")).toBe(
    "key [REDACTED] end",
  );
  expect(redactor.delta("split sk-li")).toBe("split ");
  expect(redactor.delta("ve-secret-1234 end")).toBe("[REDACTED] end");
  expect(redactor.delta("prefix sk-liv")).toBe("prefix ");
  expect(redactor.flush()).toBe("[REDACTED]");
  expect(redactor.flush()).toBe("");
});
