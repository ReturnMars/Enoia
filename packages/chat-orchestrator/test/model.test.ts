import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveChatModel } from "../src/index.ts";

const lookup = { workspaceId: "team-1", userId: "user-1", scene: "chat" };
const personal = { configId: "personal-1", scope: "personal", provider: "anthropic", model: "model-a" } as const;
const workspace = { configId: "workspace-1", scope: "workspace", provider: "openai-compatible", model: "model-b" } as const;
const unexpectedFallback = async () => { throw new Error("workspace lookup should not run"); };

test("prefers the personal model and propagates errors without falling back", async () => {
  assert.equal(await resolveChatModel({
    findEnabledPersonal: async () => personal, findEnabledWorkspace: unexpectedFallback,
  }, lookup), personal);
  await assert.rejects(resolveChatModel({
    findEnabledPersonal: async () => { throw new Error("lookup failed"); },
    findEnabledWorkspace: unexpectedFallback,
  }, lookup), /lookup failed/);
});

test("looks up the workspace default only when personal configuration is absent", async () => {
  assert.equal(await resolveChatModel({
    findEnabledPersonal: async () => null,
    findEnabledWorkspace: async (query) => {
      assert.deepEqual(query, { workspaceId: lookup.workspaceId, scene: lookup.scene });
      return workspace;
    },
  }, lookup), workspace);
  await assert.rejects(resolveChatModel({
    findEnabledPersonal: async () => null, findEnabledWorkspace: async () => null,
  }, lookup), /No enabled chat model/);
});
