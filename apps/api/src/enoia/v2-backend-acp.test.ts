import { describe, expect, it, vi } from "vitest";
import {
  RuntimeV2Scheduler,
  InMemoryRuntimeStore,
} from "@enoia/runtime-scheduler";
import {
  installAcpRuntime,
  verifyIsolation,
} from "./v2-backend-acp";
import { selectRuntime, unavailableReason, type Profile } from "./v2-backend-registry";
import type { EnoiaTransaction } from "./guards";
const p: Profile = {
  workspaceId: "w",
  id: "p",
  profileKey: "runner",
  version: 1,
  kind: "acp_runtime",
  model: "fixture",
  displayName: "Fixture",
  strengthTags: [],
  capabilities: ["doc_read"],
  dataBoundary: "local_only",
  billingKind: "workspace",
  runtimeNodeId: "node",
  managedPoolKey: null,
  ownerUserId: null,
  chatModelConfigId: null,
  endpointPolicy: {},
  disabledAt: null,
  disabledReason: null,
  createdBy: null,
  createdAt: new Date(),
};
describe("ACP readiness and historical proof", () => {
  it("reports offline and propagates negotiated quota", async () => {
    const gateway = new RuntimeV2Scheduler(
      new InMemoryRuntimeStore({
        nodes: [],
        tasks: [],
        authorize: () => false,
      }),
      {
        touch: vi.fn(),
        reconcile: vi.fn(),
        interrupted: vi.fn(),
        ingest: vi.fn(),
      },
    );
    installAcpRuntime(gateway);
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => [
              {
                nodeId: "node",
                visibility: "team",
                status: "offline",
                sessionEpoch: 1,
              },
            ],
          }),
        }),
      }),
    } as unknown as EnoiaTransaction;
    expect((await selectRuntime(tx, p)).reason).toBe("RUNNER_OFFLINE");
    expect(await unavailableReason(tx, p)).toBe("RUNNER_OFFLINE");
    vi.spyOn(gateway, "select").mockReturnValue({ reason: "QUOTA_PAUSED" });
    expect((await selectRuntime(tx, p)).reason).toBe("QUOTA_PAUSED");
    expect(await unavailableReason(tx, p)).toBe("QUOTA_PAUSED");
    expect(await unavailableReason(tx, { ...p, disabledAt: new Date() })).toBe("BACKEND_DISABLED");
    expect(await unavailableReason(tx, { ...p, kind: "direct_llm_api" })).toBeNull();
  });
  it.each([true, false])(
    "checks all earlier attempts for session reuse (%s)",
    async (reused) => {
      const proof = {
        mode: "acp_runtime" as const,
        manifestId: "m",
        manifestDigest: "digest",
        readOnlyCapabilities: true as const,
        nodeId: "node",
        resolvedAgent: "agent",
        producerSessionId: null,
        acpSessionId: "session",
        sessionIsolated: false,
      };
      const rows = [
        [
          {
            id: "a",
            fence: 2,
            taskId: "task",
            actualBackendSnapshot: {
              kind: "acp_runtime",
              runtimeNodeId: "node",
              sessionEpoch: 1,
              agent: "agent",
              permissionMode: "reads",
            },
            releaseEvidence: { acpSessionId: "session" },
          },
        ],
        [
          {
            snapshot: { kind: "acp_runtime" },
            evidence: { acpSessionId: "producer" },
          },
        ],
      ];
      const tx = {
        select: () => ({
          from: () => ({
            where: () =>
              rows.length
                ? rows.shift()
                : { limit: () => (reused ? [{ id: "prior" }] : []) },
            innerJoin: () => ({ where: () => rows.shift() }),
          }),
        }),
      };
      expect(
        await verifyIsolation(
          tx as unknown as EnoiaTransaction,
          { attemptId: "a", fence: 2 },
          proof,
          "candidate",
        ),
      ).toBe(!reused);
      expect(proof.producerSessionId).toBe("producer");
    },
  );
});
