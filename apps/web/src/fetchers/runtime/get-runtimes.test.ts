import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { RuntimeNodeSummary } from "@/types/runtime";

const mocks = vi.hoisted(() => ({
  getRuntimesRpc: vi.fn(),
}));

vi.mock("@kaneo/libs", () => ({
  client: {
    enoia: {
      v1: {
        workspaces: {
          ":workspaceId": {
            runtimes: {
              $get: (...args: unknown[]) => mocks.getRuntimesRpc(...args),
            },
          },
        },
      },
    },
  },
}));

import getRuntimes from "./get-runtimes";

const VALID_NODE: RuntimeNodeSummary = {
  nodeId: "node-1",
  workspaceId: "ws-1",
  ownerUserId: "user-1",
  ownerName: "Alice",
  name: "dev-box",
  visibility: "personal",
  deploymentKind: "local",
  status: "online",
  platformOs: "darwin",
  platformArch: "arm64",
  agents: ["codex"],
  repoIds: ["repo-1"],
  maxConcurrency: 2,
  activeRunCount: 0,
  sessionEpoch: 1,
  lastSeenAt: "2026-12-05T10:00:00.000Z",
  createdAt: "2026-12-01T10:00:00.000Z",
  revokedAt: null,
  canManage: true,
};

function okJsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getRuntimes", () => {
  it("returns valid runtime node summaries and allows an actual empty array", async () => {
    mocks.getRuntimesRpc.mockResolvedValueOnce(
      okJsonResponse({ runtimes: [] }),
    );
    await expect(getRuntimes("ws-1")).resolves.toEqual([]);

    mocks.getRuntimesRpc.mockResolvedValueOnce(
      okJsonResponse({ runtimes: [VALID_NODE] }),
    );
    await expect(getRuntimes("ws-1")).resolves.toEqual([VALID_NODE]);
  });

  it("throws a descriptive Error on malformed 200 response bodies instead of returning []", async () => {
    for (const malformedBody of [
      null,
      {},
      { runtimes: "not-an-array" },
      { runtimes: [{ nodeId: "broken-only" }] },
      { runtimes: [VALID_NODE, { ...VALID_NODE, agents: ["ok", 42] }] },
    ]) {
      mocks.getRuntimesRpc.mockResolvedValueOnce(okJsonResponse(malformedBody));
      await expect(getRuntimes("ws-1")).rejects.toThrow(/Invalid runtime/i);
    }
  });
});
