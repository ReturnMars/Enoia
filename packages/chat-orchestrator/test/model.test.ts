import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChatError,
  ModelNotConfiguredError,
  ModelProviderError,
  PersonalModelError,
  executeWithResolvedModel,
  resolveChatModel,
} from "../src/index.ts";
import type { ModelConfig } from "../src/index.ts";

const lookup = { workspaceId: "team-1", userId: "user-1", scene: "chat" };
const personal = {
  configId: "personal-1",
  provider: "anthropic",
  model: "model-a",
  baseUrl: "https://personal.invalid",
} satisfies ModelConfig;
const team = {
  configId: "team-1",
  provider: "openai_compatible",
  model: "model-b",
  baseUrl: "https://team.invalid",
} satisfies ModelConfig;
const unexpectedFallback = async () => {
  assert.fail("team lookup should not run");
};

test("prefers the enabled personal model and never queries the team model on a hit", async () => {
  assert.deepEqual(
    await resolveChatModel(
      {
        findEnabledPersonal: async (query) => {
          assert.deepEqual(query, lookup);
          return personal;
        },
        findEnabledTeam: unexpectedFallback,
      },
      lookup,
    ),
    { ...personal, source: "personal" },
  );
});

test("propagates a failed personal lookup without querying the team model", async () => {
  const failure = new Error("store unavailable");
  await assert.rejects(
    resolveChatModel(
      {
        findEnabledPersonal: async () => {
          throw failure;
        },
        findEnabledTeam: unexpectedFallback,
      },
      lookup,
    ),
    (error) => error === failure,
  );
});

test("checks the team model only after a personal miss and reports a typed double miss", async () => {
  assert.deepEqual(
    await resolveChatModel(
      {
        findEnabledPersonal: async () => null,
        findEnabledTeam: async (query) => {
          assert.deepEqual(query, {
            workspaceId: lookup.workspaceId,
            scene: lookup.scene,
          });
          return team;
        },
      },
      lookup,
    ),
    { ...team, source: "team" },
  );
  await assert.rejects(
    resolveChatModel(
      {
        findEnabledPersonal: async () => null,
        findEnabledTeam: async () => null,
      },
      lookup,
    ),
    (error) =>
      error instanceof ModelNotConfiguredError &&
      error.code === "MODEL_NOT_CONFIGURED",
  );
});

test("wraps network, timeout, 401, 403 and 503 failures with no personal retry or team call", async () => {
  for (const failure of [
    new Error("secret from failed network request"),
    new ChatError("MODEL_TIMEOUT"),
    new ModelProviderError(401),
    new ModelProviderError(403),
    new ModelProviderError(503),
  ]) {
    let personalCalls = 0;
    let teamCalls = 0;
    await assert.rejects(
      executeWithResolvedModel(
        { ...personal, source: "personal" },
        async ({ source }) => {
          if (source === "team") teamCalls++;
          else personalCalls++;
          throw failure;
        },
      ),
      (error) =>
        error instanceof PersonalModelError &&
        error.code === "PERSONAL_MODEL_ERROR" &&
        error.reasonCode ===
          (failure instanceof ChatError
            ? failure.code
            : "MODEL_PROVIDER_ERROR") &&
        !String(error).includes("secret"),
    );
    assert.deepEqual(
      { personalCalls, teamCalls },
      { personalCalls: 1, teamCalls: 0 },
    );
  }
});
