import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ApiEnvironment } from "../api-environment";
import {
  chatModelConfigsTable,
  type ChatModelConfig,
} from "../database/enoia-schema";
import { workspaceTable } from "../database/schema";
import { ExecutionError } from "./access";
import { chatContext } from "./chat-context";
import {
  decryptApiKey,
  encryptApiKey,
  OpenAICompatibleAdapter,
  PersonalModelError,
} from "./chat-core";
import * as chatMessages from "./chat-messages";
import * as chatProposals from "./chat-proposals";
import { repositoryEntries } from "./chat-repository";
import { createEnoiaV1Routes } from "./routes";
import { createEnoiaService } from "./service";

const { select, transaction, update } = vi.hoisted(() => ({
  select: vi.fn(),
  transaction: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../database", () => ({
  default: { select, transaction, update },
  schema: {},
}));
const { streamKeyRedactor } = chatMessages;

const prefix = "/v1/workspaces/workspace-test/chat";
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
    .route("/v1", createEnoiaV1Routes(createEnoiaService()))
    .request(`${prefix}${path}`, init);
}

beforeEach(() => {
  select.mockReset();
  transaction.mockReset();
  update.mockReset();
  select.mockReturnValue({
    from: () => ({
      innerJoin: () => ({ innerJoin: () => ({ where: async () => [member] }) }),
    }),
  });
  vi.stubEnv("ENOIA_CHAT_MASTER_KEY", randomBytes(32).toString("hex"));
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
    vi.stubEnv("ENOIA_CHAT_MASTER_KEY", key);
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

it("preserves the archived-project error from proposal confirmation", async () => {
  vi.spyOn(chatProposals, "confirmProposal")
    .mockRejectedValueOnce(new ExecutionError(403, "PROJECT_ARCHIVED"));
  const response = await request("/proposals/proposal-test/confirm", "session", { method: "POST" });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: "PROJECT_ARCHIVED", message: "PROJECT_ARCHIVED" });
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

const configPath = "/model-configs/team-test";
const modelBaseUrl = "http://127.0.0.1/v1";
const otherModelBaseUrl = "http://127.0.0.1:8080/v1";

function mockModelConfig(unlockedFields: Partial<ChatModelConfig> = {}) {
  const masterKey = randomBytes(32);
  vi.stubEnv("ENOIA_CHAT_MASTER_KEY", masterKey.toString("hex"));
  vi.stubEnv("ENOIA_MODEL_SSRF_ALLOWLIST", "127.0.0.1/32");
  const binding = {
    masterKey,
    workspaceId: member.workspace.id,
    ownerUserId: null,
    recordId: "team-test",
  };
  const encrypted = encryptApiKey({
    ...binding,
    plaintextApiKey: "sk-fixture-original",
  });
  const original: ChatModelConfig = {
    id: binding.recordId,
    workspaceId: binding.workspaceId,
    ownerUserId: binding.ownerUserId,
    provider: "openai_compatible",
    baseUrl: modelBaseUrl,
    scene: "default",
    model: "fixture-model",
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...encrypted,
  };
  const modelSelect = (row: ChatModelConfig) => ({
    from: (table: unknown) => {
      if (table === chatModelConfigsTable) return { where: async () => [row] };
      if (table === workspaceTable)
        return { where: () => ({ for: async () => [member.workspace] }) };
      return {
        innerJoin: () => ({
          innerJoin: () => ({
            where: async () => [{ ...member, role: "owner" }],
          }),
        }),
      };
    },
  });
  select.mockImplementation(() =>
    modelSelect({ ...original, ...unlockedFields }),
  );
  transaction.mockImplementation((callback) =>
    callback({ select: () => modelSelect(original), update }),
  );
  let row = original;
  const set = vi.fn((fields: Partial<ChatModelConfig>) => ({
    where: () => ({
      returning: async () => {
        row = { ...row, ...fields };
        return [row];
      },
    }),
  }));
  update.mockReturnValue({ set });
  return { binding, encrypted, saved: () => row };
}

function patchModel(body: object) {
  return request(configPath, "session", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

it.each([
  { field: "baseUrl", value: otherModelBaseUrl },
  { field: "provider", value: "anthropic" },
])(
  "rejects changing $field without a replacement key before writing",
  async ({ field, value }) => {
    const { saved } = mockModelConfig();
    const original = saved();
    const response = await patchModel({ [field]: value });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
    expect(update).not.toHaveBeenCalled();
    expect(saved()).toEqual(original);
  },
);

it("checks a destination against the config read under the write lock", async () => {
  mockModelConfig({ baseUrl: otherModelBaseUrl });
  const response = await patchModel({ baseUrl: otherModelBaseUrl });

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
  expect(transaction).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
});

it("accepts a destination change with a newly encrypted key", async () => {
  const { binding, encrypted, saved } = mockModelConfig();
  const apiKey = "sk-fixture-replacement";
  const response = await patchModel({ baseUrl: otherModelBaseUrl, apiKey });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    config: { baseUrl: otherModelBaseUrl, keyMask: "sk-****ment" },
  });
  expect(saved().ciphertext).not.toBe(encrypted.ciphertext);
  expect(decryptApiKey({ ...saved(), ...binding })).toBe(apiKey);
});

it.each([
  { model: "new-model", scene: "review", enabled: false },
  { baseUrl: "HTTP://127.0.0.1:80/v1/", provider: "openai_compatible" },
])("preserves the encrypted key for a safe PATCH: %j", async (body) => {
  const { encrypted, saved } = mockModelConfig();
  const response = await patchModel(body);

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    config: { ...body, keyMask: encrypted.keyMask },
  });
  expect(saved()).toMatchObject({ ...body, ...encrypted });
});

async function runFixtureTurn(
  chunks: string[],
  projects: { id: string; name: string }[] = [],
  repository: Awaited<ReturnType<typeof chatContext.loadRepositoryIndex>> = { entries: [] },
) {
  const createdAt = new Date();
  const sessionId = "session-test";
  const messageId = "assistant-test";
  const findEnabledTeam = vi.fn(async () => null);
  const chosen = {
    configId: "personal-test",
    source: "personal",
    provider: "openai_compatible",
    baseUrl: "https://model.invalid/v1",
    model: "fixture-model",
  } as const;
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
    historyScopes: [],
    selectedModel: {
      chosen,
      modelStore: {
        findEnabledPersonal: async () => chosen,
        findEnabledTeam,
      },
      getApiKey: () => "abcdefghi",
    },
  });
  vi.spyOn(chatContext, "loadControlPlane").mockResolvedValue({
    workspace: member.workspace,
    projects,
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
  vi.spyOn(chatContext, "loadRepositoryIndex").mockResolvedValue(repository);
  vi.spyOn(OpenAICompatibleAdapter.prototype, "stream").mockImplementation(
    async function* () {
      for (const text of chunks) yield { type: "delta", text };
    },
  );
  const save = vi.fn((_values: { content: string }) => ({
    where: () => ({ returning: async () => [{ id: messageId }] }),
  }));
  update.mockReturnValue({ set: save });
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});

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
  return { body, save, findEnabledTeam, warnings, sessionId, chosen };
}

it("tracks a repository source outside the first 100 visible projects", async () => {
  const projects = Array.from({ length: 100 }, (_, i) => ({ id: `project-${i}`, name: `p${i}` }));
  const { save } = await runFixtureTurn(["reply"], projects, {
    sourceProjectId: "project-100",
    entries: [{
      kind: "agents", repoId: "repo", commit: "a".repeat(40),
      path: "AGENTS.md", summary: "repository rules",
    }],
  });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    status: "completed",
    toolResults: expect.objectContaining({
      contextScopes: expect.arrayContaining([
        { workspaceId: member.workspace.id, projectId: "project-100", requiresTaskRead: false },
      ]),
    }),
  }));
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
    const { body, save, findEnabledTeam, warnings, sessionId, chosen } = await runFixtureTurn(chunks);
    expect(body.trimEnd().split("\n\n").at(-1)).toBe(
      `event: error\ndata: ${JSON.stringify({
        type: "error",
        code: "PERSONAL_MODEL_ERROR",
        message: new PersonalModelError("MODEL_OUTPUT_TRUNCATED").message,
        reasonCode: "MODEL_OUTPUT_TRUNCATED",
      })}`,
    );
    expect(body).not.toContain("event: done");
    expect(findEnabledTeam).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorCode: "PERSONAL_MODEL_ERROR",
        toolResults: expect.objectContaining({
          reasonCode: "MODEL_OUTPUT_TRUNCATED",
        }),
      }),
    );
    expect(Buffer.byteLength(save.mock.calls[0]![0].content)).toBe(savedBytes);
    expect(warnings.mock.calls).toEqual([["Chat model request failed", {
      workspaceId: member.workspace.id,
      sessionId,
      provider: chosen.provider,
      model: chosen.model,
      source: "personal",
      code: "PERSONAL_MODEL_ERROR",
      reasonCode: "MODEL_OUTPUT_TRUNCATED",
      httpStatus: undefined,
    }]]);
  },
);

it("omits repository entries when the checkout is missing or has no commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-chat-repo-test-"));
  vi.stubEnv("ENOIA_CHAT_REPO_ID", "fixture-repo");
  try {
    vi.stubEnv("ENOIA_CHAT_REPO_ROOT", join(directory, "missing"));
    await expect(repositoryEntries("fixture-repo")).resolves.toEqual([]);

    vi.stubEnv("ENOIA_CHAT_REPO_ROOT", directory);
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
