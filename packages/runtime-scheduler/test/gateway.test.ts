import assert from "node:assert/strict";
import { once, EventEmitter } from "node:events";
import { test } from "node:test";
import { parseRuntimeFrame, serializeRuntimeFrame, type RuntimeMessage, type RunEvent } from "@enoia/protocol";
import { RetiredRunEventError, InMemoryRuntimeStore, RuntimeGatewayScheduler, issueRuntimeNodeToken, parseBearerNodeToken, verifyRuntimeNodeToken,
  type DispatchRequest, type RuntimeNodeRecord, type RuntimeSocketHandle } from "../src/index.ts";

const token = issueRuntimeNodeToken();
const task = { taskId: "task", workspaceId: "workspace", projectId: "project", status: "ready", blockingTaskIds: [] } as const;
const node: RuntimeNodeRecord = { nodeId: "node", workspaceId: "workspace", ownerUserId: "owner", visibility: "personal",
  platformOs: null, platformArch: null, agents: [], repoIds: [], maxConcurrency: 2, activeRunCount: 0, sessionEpoch: 0,
  lastSeenAt: null, status: "offline", tokenId: token.tokenId, tokenHash: token.tokenHash, revokedAt: null };
const request: DispatchRequest = { nodeId: node.nodeId, actorUserId: "owner", snapshot: { runId: "run", taskId: task.taskId,
  projectId: task.projectId, repoId: "repo", role: "developer", timeoutSec: 50, baseCommit: "base", promptBundle: "test", allowedPathsHint: [] } };
const timestamp = "2026-12-05T08:00:00.000Z";

function harness(offerTimeoutMs = 500) {
  let now = new Date(timestamp);
  const store = new InMemoryRuntimeStore({ nodes: [node], tasks: [task], authorize: actor => actor === "owner" });
  const notifications: unknown[] = [];
  const gateway = new RuntimeGatewayScheduler(store, { clock: () => now, offerTimeoutMs, onNodeEvent: event => notifications.push(event) });
  const advance = (ms: number) => { now = new Date(now.getTime() + ms); };
  async function attach(resume = true, runs: unknown[] = []) {
    const messages: RuntimeMessage[] = [];
    const closes: [number, string][] = [];
    const wire = new EventEmitter();
    const socket: RuntimeSocketHandle = { send(frame) {
      const message = parseRuntimeFrame(frame);
      messages.push(message);
      wire.emit(message.type, message);
    }, close(code, reason) { closes.push([code, reason]); } };
    const epoch = await gateway.attachConnection(node.nodeId, socket);
    const send = (type: string, payload: unknown, sessionEpoch = epoch) => gateway.handleInboundFrame(node.nodeId, epoch,
      serializeRuntimeFrame({ v: 1, messageId: "message", traceId: "trace", sessionEpoch, type, payload }));
    if (resume) await send("RESUME", { runs });
    return { socket, epoch, send, messages, closes, wire };
  }
  async function dispatch(connection: Awaited<ReturnType<typeof attach>>, input = request) {
    const offered = once(connection.wire, "RUN_OFFER");
    const dispatched = gateway.dispatchRun(input);
    await offered;
    await connection.send("RUN_ACCEPT", { runId: input.snapshot.runId });
    return dispatched;
  }
  return { gateway, store, advance, attach, dispatch, notifications };
}

test("issues and strictly verifies opaque salted tokens", async () => {
  const other = issueRuntimeNodeToken();
  const bearer = `Bearer ${token.plaintextToken}`;
  const parsed = parseBearerNodeToken(bearer);
  assert.equal(parsed?.tokenId, token.tokenId);
  assert.match(token.tokenHash, /^scrypt\$16384\$8\$1\$[^$]{22}\$[^$]{43}$/);
  assert.notEqual(token.tokenHash, other.tokenHash);
  const verification = verifyRuntimeNodeToken(parsed!.secret, token.tokenHash);
  assert.ok(verification instanceof Promise);
  assert.equal(await verification, true);
  assert.equal(await verifyRuntimeNodeToken(parsed!.secret, other.tokenHash), false);
  assert.equal(await verifyRuntimeNodeToken(parsed!.secret, `${token.tokenHash}$invalid`), false);
  for (const invalid of [undefined, bearer + "\n", bearer + "=", bearer.replace("Bearer", "bearer"), ` ${bearer}`]) {
    assert.equal(parseBearerNodeToken(invalid), null);
  }
  const { gateway } = harness();
  assert.equal((await gateway.authenticateHandshake(bearer)).nodeId, node.nodeId);
  await assert.rejects(gateway.authenticateHandshake(`Bearer ${other.plaintextToken}`), { code: "UNAUTHORIZED" });
});

test("supersedes the socket, rejects stale epoch, and updates only HELLO capabilities", async () => {
  const { gateway, store, advance, attach, notifications } = harness();
  const first = await attach();
  const second = await attach();
  assert.deepEqual(first.closes, [[4001, "Session superseded"]]);
  assert.equal(second.epoch, first.epoch + 1);
  const hello = { os: "darwin", arch: "arm64", agents: ["codex"], maxConcurrency: 1, repoIds: ["repo"] };
  const previous = await store.getNode(node.nodeId);
  advance(100);
  await assert.rejects(first.send("HELLO", hello), { code: "CONFLICT_STALE_EPOCH" });
  await assert.rejects(second.send("HELLO", hello, first.epoch), { code: "CONFLICT_STALE_EPOCH" });
  assert.deepEqual(await store.getNode(node.nodeId), previous);
  gateway.detachConnection(node.nodeId, first.epoch);
  await assert.rejects(second.send("HELLO", hello), { code: "CONFLICT_STALE_EPOCH" });
  const third = await attach();
  await third.send("HELLO", hello);
  assert.equal((await store.getNode(node.nodeId))?.ownerUserId, node.ownerUserId);
  assert.equal((await store.getNode(node.nodeId))?.platformOs, hello.os);
  assert.equal(JSON.stringify(notifications).includes("tokenHash"), false);
});

test("requires RESUME and serializes concurrent dispatch of a task before sending RUN_START", async () => {
  const { gateway, store, attach } = harness();
  const link = await attach(false);
  await assert.rejects(gateway.dispatchRun({ ...request, snapshot: { ...request.snapshot, runId: "before-resume" } }), { code: "NODE_OFFLINE" });
  assert.equal(store.getRun("before-resume")?.releaseEvidence?.source, "not_started");
  await link.send("RESUME", { runs: [] });
  const offered = once(link.wire, "RUN_OFFER");
  const dispatched = gateway.dispatchRun(request);
  await offered;
  assert.equal(store.getTask(task.taskId)?.status, "ready");
  await assert.rejects(gateway.dispatchRun({ ...request, snapshot: { ...request.snapshot, runId: "duplicate" } }), { code: "CONFLICT_TASK_LOCKED" });
  link.wire.on("RUN_START", () => {
    assert.equal(store.getTask(task.taskId)?.status, "in_progress");
    assert.equal(store.getRun("run")?.status, "running");
  });
  await link.send("RUN_ACCEPT", { runId: "run" });
  assert.equal((await dispatched).snapshot.fence, 1);
});

test("rechecks blocking dependencies at commit", async () => {
  const { gateway, store, attach } = harness();
  const link = await attach();
  const offered = once(link.wire, "RUN_OFFER");
  const pending = gateway.dispatchRun(request);
  await offered;
  store.setTask({ ...task, blockingTaskIds: ["blocked-by"] });
  await link.send("RUN_ACCEPT", { runId: "run" });
  await assert.rejects(pending, { code: "CONFLICT_BLOCKED_DEPENDENCY" });
  assert.equal(store.getRun("run")?.releaseEvidence?.source, "not_started");
  assert.equal(link.messages.some(frame => frame.type === "RUN_START"), false);
});

test("reports disconnected cancellation without releasing an already-started run", async () => {
  const { gateway, store, attach, dispatch } = harness();
  const link = await attach();
  const { run } = await dispatch(link);
  gateway.detachConnection(node.nodeId, link.epoch);
  await assert.rejects(gateway.cancelRun(run.runId, "owner"), { code: "NODE_OFFLINE" });
  assert.equal(store.getRun(run.runId)?.releasedAt, null);
});

test("commit serializes capacity across different tasks when both offers are accepted", async () => {
  const { gateway, store, attach } = harness();
  const link = await attach();
  await link.send("HELLO", { os: "darwin", arch: "arm64", agents: ["codex"], maxConcurrency: 1, repoIds: ["repo"] });
  store.setTask({ ...task, taskId: "second-task" });
  const firstOffered = once(link.wire, "RUN_OFFER");
  const first = gateway.dispatchRun(request);
  await firstOffered;
  const secondOffered = once(link.wire, "RUN_OFFER");
  const second = gateway.dispatchRun({ ...request, snapshot: { ...request.snapshot, runId: "second-run", taskId: "second-task" } });
  const rejected = assert.rejects(second, { code: "INVALID_STATE", detail: "Node concurrency exhausted" });
  await secondOffered;
  await Promise.all([link.send("RUN_ACCEPT", { runId: "run" }), link.send("RUN_ACCEPT", { runId: "second-run" })]);
  await first;
  await rejected;
  assert.equal(store.getRun("second-run")?.releaseEvidence?.source, "not_started");
  assert.equal(link.messages.filter(frame => frame.type === "RUN_START").length, 1);
});

test("serializes concurrently delivered RESUME and heartbeat at the gateway boundary", async () => {
  const { store, attach, advance } = harness();
  const link = await attach(false);
  advance(10);
  await Promise.all([link.send("RESUME", { runs: [] }), link.send("HEARTBEAT", { activeRunIds: [], usedSlots: 0, maxConcurrency: 1 })]);
  assert.equal((await store.getNode(node.nodeId))?.lastSeenAt?.getTime(), Date.parse(timestamp) + 10);
});

test("offer rejection, timeout and detach release only unstarted runs", async () => {
  const { gateway, store, attach } = harness(30);
  const link = await attach();
  let offered = once(link.wire, "RUN_OFFER");
  const rejected = gateway.dispatchRun(request);
  await offered;
  await link.send("RUN_REJECT", { runId: "run", reasonCode: "SLOTS_FULL" });
  await assert.rejects(rejected, { code: "OFFER_REJECTED" });
  await assert.rejects(gateway.dispatchRun({ ...request, snapshot: { ...request.snapshot, runId: "timeout" } }), { code: "OFFER_TIMEOUT" });
  offered = once(link.wire, "RUN_OFFER");
  const detached = gateway.dispatchRun({ ...request, snapshot: { ...request.snapshot, runId: "detached" } });
  await offered;
  gateway.detachConnection(node.nodeId, link.epoch);
  await assert.rejects(detached, { code: "NODE_OFFLINE" });
  for (const id of ["run", "timeout", "detached"]) assert.equal(store.getRun(id)?.releaseEvidence?.source, "not_started");
});

test("offline threshold retains locks and RESUME restores same-fence running executions", async () => {
  const { gateway, store, advance, attach, dispatch } = harness();
  const link = await attach();
  const { run } = await dispatch(link);
  gateway.detachConnection(node.nodeId, link.epoch);
  advance(44_999);
  assert.deepEqual(await gateway.sweepOfflineNodes(), []);
  advance(1);
  assert.equal((await gateway.sweepOfflineNodes())[0]?.status, "offline");
  assert.equal(store.getRun(run.runId)?.status, "interrupted");
  assert.equal(store.getRun(run.runId)?.releasedAt, null);
  const resumed = await attach(true, [{ runId: run.runId, fence: run.fence, localExecId: "local", lastSeq: 0,
    state: "running", processAlive: true, processTreeExitedAt: null }]);
  assert.equal(store.getRun(run.runId)?.status, "running");
  const before = store.getRun(run.runId)?.leaseExpiresAt?.getTime();
  advance(500);
  await resumed.send("HEARTBEAT", { activeRunIds: [run.runId, "unregistered"], usedSlots: 2, maxConcurrency: 2 });
  assert.equal(store.getRun(run.runId)?.leaseExpiresAt?.getTime(), before! + 500);
  assert.equal((await store.getNode(node.nodeId))?.activeRunCount, 1);
});

test("contiguous ingest deduplicates replay, ignores stale fences and prevents conflicting ACKs", async () => {
  const { store, attach, dispatch } = harness();
  const link = await attach();
  const { run } = await dispatch(link);
  const event: RunEvent = { runId: run.runId, fence: run.fence, seq: 1, kind: "log", data: { first: 1, second: 2 } };
  const terminal = { ...event, seq: 2, kind: "terminal", data: { outcome: "succeeded", processTreeExitedAt: timestamp } };
  const acks = () => link.messages.flatMap(message => message.type === "EVENT_ACK" ? [message.payload.ackedSeq] : []);
  await link.send("RUN_EVENT", { ...terminal, fence: 0 });
  assert.deepEqual(acks(), []);
  await link.send("RUN_EVENT", terminal);
  assert.equal(store.getRun(run.runId)?.releasedAt, null);
  await link.send("RUN_EVENT", event);
  assert.equal(store.getRun(run.runId)?.status, "succeeded");
  assert.equal(store.getTask(task.taskId)?.status, "human_acceptance");
  await link.send("RUN_EVENT", { ...event, data: { second: 2, first: 1 } });
  await assert.rejects(link.send("RUN_EVENT", { ...event, data: {} }), { code: "CONFLICT_PAYLOAD_MISMATCH" });
  assert.deepEqual(acks(), [0, 2, 2]);
  assert.equal(store.getEvents(run.runId).length, 2);
});

test("late v2 events acknowledge the durable prefix and leave other runs connected", async () => {
  const { store, attach, dispatch } = harness();
  const link = await attach();
  const {run} = await dispatch(link);
  const ingest = store.ingestEventTransaction.bind(store);
  store.ingestEventTransaction = async (session, event) => {
    if (event.runId === "retired") throw new RetiredRunEventError("retired", 2);
    return ingest(session,event);
  };
  const event = {runId:run.runId,fence:run.fence,seq:1,kind:"log",data:{text:"evidence"}};
  await link.send("RUN_EVENT", {...event,runId:"retired",seq:3});
  await link.send("RUN_EVENT",event);
  assert.deepEqual(link.messages.flatMap(m => m.type === "EVENT_ACK" ? [m.payload] : []),
    [{runId:"retired",ackedSeq:2},{runId:run.runId,ackedSeq:1}]);
  assert.deepEqual(link.closes,[]);
});

test("fatal conflict aborts queued terminal and heartbeat without changing the run or releasing its slot", async () => {
  const { store, attach, dispatch, advance } = harness();
  const link = await attach();
  const { run } = await dispatch(link);
  const event = { runId: run.runId, fence: run.fence, seq: 1, kind: "log", data: { text: "first" } };
  await link.send("RUN_EVENT", event);
  const before = await store.getNode(node.nodeId);
  advance(500);
  const conflict = link.send("RUN_EVENT", { ...event, data: { text: "different" } });
  const terminal = link.send("RUN_EVENT", { ...event, seq: 2, kind: "terminal", data: {
    outcome: "succeeded", processTreeExitedAt: timestamp,
  } });
  const heartbeat = link.send("HEARTBEAT", { activeRunIds: [run.runId], usedSlots: 1, maxConcurrency: 2 });
  await Promise.all([assert.rejects(conflict, { code: "CONFLICT_PAYLOAD_MISMATCH" }), terminal, heartbeat]);
  assert.equal(store.getEvents(run.runId).length, 1);
  assert.deepEqual(store.getRun(run.runId), { ...run, lastAckedSeq: 1 });
  assert.deepEqual(await store.getNode(node.nodeId), before);
});

test("wrong RESUME fence retains a releasable lock and ACK reports released run IDs", async () => {
  const { gateway, store, attach, dispatch } = harness();
  const { run } = await dispatch(await attach());
  const report = { runId: run.runId, fence: run.fence + 1, localExecId: "local", lastSeq: 0,
    state: "running", processAlive: true, processTreeExitedAt: null };
  const link = await attach(true, [report]);
  const ack = (connection: typeof link) => connection.messages.flatMap(message =>
    message.type === "RESUME_ACK" ? [message.payload.resolvedRunIds] : []);
  assert.deepEqual(ack(link), [[]]);
  assert.equal(store.getRun(run.runId)?.status, "reconcile_required");
  assert.equal(store.getRun(run.runId)?.leaseExpiresAt, null);
  assert.equal(store.getRun(run.runId)?.releasedAt, null);
  await link.send("HEARTBEAT", { activeRunIds: [], usedSlots: 0, maxConcurrency: 2 });
  assert.equal((await store.getNode(node.nodeId))?.activeRunCount, 1);
  await gateway.releaseRunLock(run.runId, "owner", "isolated");
  assert.deepEqual(ack(link), [[], [run.runId]]);
  assert.equal((await store.getNode(node.nodeId))?.activeRunCount, 0);
  assert.equal(store.getTask(task.taskId)?.status, "in_progress");
  assert.deepEqual(ack(await attach(true, [report])), [[run.runId]]);
});

test("missing RESUME proof retains locks; revoke cancels and disconnects before human release", async () => {
  const { gateway, store, attach, dispatch } = harness();
  const { run } = await dispatch(await attach());
  const link = await attach();
  assert.equal(store.getRun(run.runId)?.status, "reconcile_required");
  assert.equal(store.getRun(run.runId)?.releasedAt, null);
  await gateway.revokeNode(node.nodeId);
  assert.deepEqual(link.closes, [[4003, "Token revoked"]]);
  assert.equal(link.messages.at(-1)?.type, "RUN_CANCEL");
  await assert.rejects(gateway.authenticateHandshake(`Bearer ${token.plaintextToken}`), { code: "UNAUTHORIZED" });
  await assert.rejects(gateway.releaseRunLock(run.runId, "other", "isolated"), { code: "FORBIDDEN" });
  const released = await gateway.releaseRunLock(run.runId, "owner", "isolated");
  assert.deepEqual(released.releaseEvidence, { source: "human", actorUserId: "owner", reason: "isolated" });
  assert.ok(released.releasedAt);
});

test("failed START delivery never releases a committed run and stopped RESUME requires proof", async () => {
  const { store, attach, dispatch } = harness();
  const link = await attach();
  link.wire.on("RUN_START", () => { throw new Error("transport failed"); });
  await assert.rejects(dispatch(link), { code: "NODE_OFFLINE" });
  assert.equal(store.getRun("run")?.status, "interrupted");
  assert.equal(store.getRun("run")?.releasedAt, null);
  await attach(true, [{ runId: "run", fence: 1, localExecId: "local", lastSeq: 0,
    state: "stopped", processAlive: false, processTreeExitedAt: timestamp }]);
  assert.deepEqual(store.getRun("run")?.releaseEvidence, { source: "daemon_resume", processTreeExitedAt: timestamp });
});

for (const manuallyMoved of [false, true]) {
  test(`successful replay after stopped RESUME ${manuallyMoved ? "preserves a manual move to done" : "moves blocked task to human acceptance"}`, async () => {
    const { gateway, store, attach, dispatch } = harness();
    const link = await attach();
    const { run } = await dispatch(link);
    assert.equal(store.getTask(task.taskId)?.status, "in_progress");
    gateway.detachConnection(node.nodeId, link.epoch);

    const resumed = await attach(true, [{ runId: run.runId, fence: run.fence, localExecId: "local", lastSeq: 1,
      state: "stopped", processAlive: false, processTreeExitedAt: timestamp }]);
    assert.equal(store.getRun(run.runId)?.status, "failed");
    assert.equal(store.getRun(run.runId)?.releaseEvidence?.source, "daemon_resume");
    assert.equal(store.getTask(task.taskId)?.status, "blocked");
    if (manuallyMoved) store.setTask({ ...task, status: "done" });

    await resumed.send("RUN_EVENT", { runId: run.runId, fence: run.fence, seq: 1, kind: "terminal",
      data: { outcome: "succeeded", processTreeExitedAt: timestamp } });
    assert.equal(store.getRun(run.runId)?.status, "succeeded");
    assert.equal(store.getRun(run.runId)?.releaseEvidence?.source, "daemon_event");
    assert.equal(store.getTask(task.taskId)?.status, manuallyMoved ? "done" : "human_acceptance");
  });
}
