import { expect, it, vi } from "vitest";
import { executionBackend } from "./v2-backend-registry";
import type { ExecutionRequest } from "./v2-backend-contract";

const { complete } = vi.hoisted(() => ({
  complete: vi.fn(async (hooks: { beforeFetch(): void; receivedHeaders(): void }) => {
    hooks.beforeFetch();
    hooks.receivedHeaders();
    return { text: "PRD", outputTruncated: false, usage: { outputTokens: 1 } };
  }),
}));
vi.mock("@enoia/chat-orchestrator", () => ({ executeDirectModelCompletion: complete }));
vi.mock("../database", () => ({
  default: {
    transaction: (run: (tx: unknown) => unknown) => run({
      update: () => ({ set: () => ({ where: () => ({ returning: () => [{ id: "a" }] }) }) }),
    }),
  },
}));
vi.mock("./v2-command-common", () => ({
  authorized: vi.fn(),
  deliveryExecutionPermissions: {},
  bad: (_status: number, code: string) => new Error(code),
}));
vi.mock("./v2-backend-directory", () => ({ activeProfile: vi.fn() }));
vi.mock("./chat-models", () => ({
  modelAdapters: (hooks: unknown) => ({ adapters: { fixture: hooks } }),
  exactDeliveryModel: () => ({ provider: "fixture", model: { model: "fixture" } }),
}));

it("delivers a direct result once to the original start after commit", async () => {
  const backend = executionBackend("direct_llm_api");
  const request: ExecutionRequest = {
    workspaceId: "workspace", projectId: "project", taskId: "task", instanceId: "instance",
    attemptId: "a", fence: 1, actorUserId: "owner", nodeKey: "produce_prd", nodeKind: "produce",
    roleRevisionId: "pm", profileRevisionId: "profile", manifestId: "manifest", manifestDigest: "digest",
    inputs: {}, granted: ["doc_read", "doc_write_draft"], dataBoundary: "org_approved_cloud",
    billingOwner: { kind: "workspace", workspaceId: "workspace" },
    deadlineAt: new Date(Date.now() + 60_000).toISOString(), maxOutputTokens: 256,
    idempotencyKey: "a", outputPortKey: "prd", systemPrompt: "test", contextMessage: "draft",
  };
  const settle = vi.fn(async () => {});
  const duplicate = vi.fn(async () => {});
  const [first, second] = await Promise.all([
    backend.start(request, settle),
    backend.start(request, duplicate),
  ]);
  expect(second.executionRef).toBe(first.executionRef);
  expect(complete).toHaveBeenCalledOnce();
  expect(settle).not.toHaveBeenCalled();
  expect(first.afterCommit).toBeDefined();
  first.afterCommit!();
  await vi.waitFor(() => expect(settle).toHaveBeenCalledOnce());
  expect(settle).toHaveBeenCalledWith(expect.objectContaining({
    attemptId: "a", fence: 1, status: "succeeded",
    document: expect.objectContaining({ portKey: "prd", text: "PRD" }),
  }));
  expect(duplicate).not.toHaveBeenCalled();
});
