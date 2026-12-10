import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuntimeV2Frame, type PayloadV2 } from "@orbyt/protocol";
import {
  RuntimeV2Scheduler,
  InMemoryRuntimeStore,
  matchRuntimeV2,
} from "../src/index.ts";
const hello: PayloadV2<"HELLO_V2"> = {
  os: "os",
  arch: "arch",
  maxConcurrency: 1,
  agents: [{ agent: "agent", version: "1", available: true }],
  models: [
    { agent: "agent", modelId: "model", dataBoundary: "org_approved_cloud" },
  ],
  capabilities: ["doc_read"],
  dataBoundaries: ["org_approved_cloud", "local_only"],
  workspaceModes: ["non_repo_task"],
};
const demand = {
  model: "model",
  workspaceMode: "non_repo_task",
  dataBoundary: "org_approved_cloud",
  capabilities: ["doc_read"],
} as const;
test("readiness uses the model destination, quota and disk watermark", () => {
  const request = { ...demand, capabilities: [...demand.capabilities] };
  assert.deepEqual(matchRuntimeV2(hello, request), { agent: "agent" });
  assert.equal(
    matchRuntimeV2(hello, { ...request, dataBoundary: "local_only" }).reason,
    "DATA_BOUNDARY_DENIED",
  );
  assert.equal(
    matchRuntimeV2({ ...hello, quota: { paused: true } }, request).reason,
    "QUOTA_PAUSED",
  );
  assert.equal(
    matchRuntimeV2(
      { ...hello, disk: { availableBytes: 1, minReserveBytes: 2 } },
      request,
    ).reason,
    "DISK_LOW_PAUSED",
  );
});
test("v2 requires HELLO then reconciliation, rejects pre-negotiation events and resynchronizes after gaps", async () => {
  const nodes = [
    {
      nodeId: "n",
      workspaceId: "w",
      ownerUserId: "u",
      visibility: "team" as const,
      platformOs: null,
      platformArch: null,
      agents: [],
      repoIds: [],
      maxConcurrency: 1,
      activeRunCount: 0,
      sessionEpoch: 0,
      lastSeenAt: null,
      status: "offline" as const,
      tokenId: "test",
      tokenHash: "test",
      revokedAt: null,
    },
  ];
  const store = new InMemoryRuntimeStore({
      nodes,
      tasks: [],
      authorize: () => false,
    }),
    sent: string[] = [];
  let count = 0;
  const gateway = new RuntimeV2Scheduler(store, {
    async interrupted() {},
    async touch() {
      count++;
    },
    async reconcile(s, items) {
      assert.equal(items[0]?.processAlive, false);
      return items.map(({ attemptId, fence }) => ({
        attemptId,
        fence,
        cleanupWorkspace: false,
      }));
    },
    async ingest() {
      throw Error("unexpected event");
    },
  });
  const connect = () =>
    gateway.attachConnection("n", {
      send(frame) {
        sent.push(frame);
      },
      close() {},
    });
  let epoch = await connect();
  const send = (type: string, payload: unknown) =>
    gateway.handleInboundFrame(
      "n",
      epoch,
      JSON.stringify({
        v: 2,
        type,
        payload,
        messageId: "m",
        traceId: "t",
        sessionEpoch: epoch,
      }),
    );
  await assert.rejects(send("ATTEMPT_ACCEPT", { attemptId: "a", fence: 1 }));
  epoch = await connect();
  await send("HELLO_V2", hello);
  assert.equal(gateway.isSessionActive("n", epoch), false);
  const stopped = {
    attemptId: "a",
    fence: 1,
    state: "stopped",
    localExecId: "l",
    lastSeq: 2,
    processAlive: false,
    processTreeExitedAt: new Date().toISOString(),
  };
  await send("RESUME_V2", { attempts: [stopped] });
  assert.deepEqual(parseRuntimeV2Frame(sent.at(-1)!).payload, {
    resolvedAttempts: [{ attemptId: "a", fence: 1, cleanupWorkspace: false }],
  });
  assert.ok(gateway.isSessionActive("n", epoch));
  const beat = {
    seq: 2,
    sampledAt: new Date().toISOString(),
    activeAttemptIds: [],
    freeSlots: 1,
  };
  await send("HEARTBEAT_V2", beat);
  assert.equal(parseRuntimeV2Frame(sent.at(-1)!).type, "SYNC_REQUIRED");
  assert.equal(gateway.isSessionActive("n", epoch), false);
  await send("HELLO_V2", hello);
  await send("HEARTBEAT_V2", { ...beat, seq: 1 });
  assert.equal(count, 1);
  await gateway.close();
});

for (const late of [false, true])
  test(
    late
      ? "late ACCEPT and REJECT after offer timeout keep the session ready"
      : "withdraws an accepted reservation when the final fence check rejects start",
    async (t) => {
      const node = {
        nodeId: "node",
        workspaceId: "w",
        ownerUserId: "u",
        visibility: "team" as const,
        platformOs: null,
        platformArch: null,
        agents: [],
        repoIds: [],
        maxConcurrency: 1,
        activeRunCount: 0,
        sessionEpoch: 0,
        lastSeenAt: null,
        status: "offline" as const,
        tokenId: "fixture",
        tokenHash: "fixture",
        revokedAt: null,
      };
      const store = new InMemoryRuntimeStore({
        nodes: [node],
        tasks: [],
        authorize: () => false,
      });
      const gateway = new RuntimeV2Scheduler(store, {
        interrupted: async () => {},
        touch: async () => {},
        reconcile: async () => [],
        ingest: async () => ({ ackedSeq: 0 }),
      });
      const sent: string[] = [];
      const send = (type: string, payload: unknown) =>
        gateway.handleInboundFrame(
          "node",
          epoch,
          JSON.stringify({
            v: 2,
            sessionEpoch: epoch,
            type,
            payload,
            messageId: "m",
            traceId: "t",
          }),
        );
      const epoch = await gateway.attachConnection("node", {
        close() {},
        send(raw) {
          const f = parseRuntimeV2Frame(raw);
          sent.push(f.type);
          if (f.type === "ATTEMPT_OFFER" && !late)
            queueMicrotask(
              () =>
                void send("ATTEMPT_ACCEPT", {
                  attemptId: f.payload.attemptId,
                  fence: f.payload.fence,
                }),
            );
        },
      });
      await send("HELLO_V2", hello);
      await send("RESUME_V2", { attempts: [] });
      const ref = { attemptId: "a", fence: 1 };
      if (late) t.mock.timers.enable({ apis: ["setTimeout"] });
      const rejected = assert.rejects(
        gateway.dispatch(
          "node",
          epoch,
          { ...ref, ...demand, capabilities: ["doc_read"], agent: "agent" },
          {
            ...ref,
            workspaceId: "w",
            projectId: "p",
            taskId: "t",
            nodeKey: "prd",
            roleKey: "r",
            roleRevisionId: "rev",
            agent: "agent",
            model: "model",
            permissionMode: "reads",
            manifestId: "m",
            manifestDigest: "0".repeat(64),
            promptBundle: [],
            workspace: {
              mode: "non_repo_task",
              inputFiles: [],
              expectedOutputs: [],
            },
            timeoutSec: 10,
            artifactUploadPath: "/api/runtime/v2/attempts/a/artifacts",
          },
          async () => {
            throw Error("cancelled fence");
          },
        ),
      );
      if (late) {
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sent.at(-1), "ATTEMPT_OFFER");
        t.mock.timers.tick(10000);
      }
      await rejected;
      assert.deepEqual(sent.slice(-2), ["ATTEMPT_OFFER", "ATTEMPT_CANCEL"]);
      if (late) {
        await send("ATTEMPT_ACCEPT", ref);
        assert.equal(sent.filter((f) => f === "ATTEMPT_CANCEL").length, 2);
        await send("ATTEMPT_REJECT", { ...ref, reasonCode: "SLOTS_FULL" });
        assert.ok(gateway.isSessionActive("node", epoch));
      }
      assert.ok(!sent.includes("ATTEMPT_START"));
      await gateway.close();
    },
  );
