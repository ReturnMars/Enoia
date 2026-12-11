import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseRuntimeFrame, serializeRuntimeFrame, type RuntimeMessage } from "@enoia/protocol";
import WebSocket, { WebSocketServer } from "ws";
import { EventBufferStore, RuntimeDaemonClient, reconnectDelayMs, type CodegAdapter } from "../src/index.ts";
import { runWorkspaceTest } from "../src/git-artifacts.ts";

const proof = "2026-12-05T08:01:00.000Z";
const offer = { runId: "run", taskId: "task", role: "developer", repoId: "repo", agent: "mock", timeoutSec: 30 };
const snapshot = { ...offer, fence: 1, projectId: "project", baseCommit: "test", promptBundle: "test", allowedPathsHint: [] };

const { privateKey: key } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" } });
const cert = execFileSync("openssl", ["req", "-new", "-x509", "-key", "/dev/stdin", "-subj", "/CN=localhost", "-days", "1"],
  { input: key, encoding: "utf8" });

async function until<Result>(read: () => Result | undefined) {
  for (let attempts = 0; attempts < 300; attempts++) {
    const result = read();
    if (result !== undefined) return result;
    await delay(10);
  }
  throw new Error("Timed out waiting for test event");
}

async function harness(context: TestContext, mode: "normal" | "no-proof" | "http" | "timeout" = "normal") {
  const scratch = await mkdtemp(join(tmpdir(), "enoia-ws-"));
  const eventBuffer = new EventBufferStore(join(scratch, "events"));
  let connections = 0;
  const peers: { socket: WebSocket; received: RuntimeMessage[]; send(type: string, payload: unknown): void }[] = [];
  const server = createServer({ key, cert });
  const websocket = new WebSocketServer({ noServer: true });
  const faults: string[] = [];
  const revoked: unknown[] = [];
  let starts = 0;
  let cancels = 0;
  let now = Date.now();
  const adapter: CodegAdapter = {
    async start(run) { starts += 1; assert.ok(await eventBuffer.getRun(run.runId)); return { status: "running", localExecId: "local" }; },
    async inspect() { return { status: "running", localExecId: "local" }; },
    async cancel() { cancels += 1; return { status: "stopped", localExecId: "local", processTreeExitedAt: mode === "no-proof" ? "invalid" : proof }; },
    async readEvents(_run, after) { return { events: after ? [] : [{ kind: "log", data: { text: "hello" } }], next: 1, done: false, gap: false }; },
  };
  server.on("upgrade", (request, socket, head) => {
    connections++;
    assert.equal(request.url, "/runtime");
    assert.equal(request.headers.authorization, "Bearer fixture-token");
    if (mode === "http") { socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
    websocket.handleUpgrade(request, socket, head, peer => {
      const sessionEpoch = connections;
      const received: RuntimeMessage[] = [];
      const send = (type: string, payload: unknown) => peer.send(serializeRuntimeFrame({ v: 1, messageId: "message", traceId: "trace", sessionEpoch, type, payload }));
      peer.on("message", raw => received.push(parseRuntimeFrame(raw.toString())));
      peers.push({ socket: peer, received, send });
      send("WELCOME", { nodeId: "node", sessionEpoch, heartbeatIntervalMs: 20, offlineTimeoutMs: 80 });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const repositories = new Map([["repo", { root: scratch, allowedRoot: scratch }]]);
  const client = new RuntimeDaemonClient({ controlPlaneWsUrl: "wss://fixture.test/runtime", token: "fixture-token", nodeId: "node",
    agents: ["mock"], maxConcurrency: 1, repositories, eventBuffer,
    adapter, baseReconnectDelayMs: 15, maxReconnectDelayMs: 60, pollIntervalMs: 15, random: () => 0.5,
    clock: () => new Date(now),
    onFault: value => faults.push(value), onRevoked: value => revoked.push(value),
    websocketFactory(url, options) {
      assert.equal(url.protocol, "wss:");
      assert.equal(url.search, "");
      return new WebSocket(`wss://127.0.0.1:${address.port}${url.pathname}`, { ...options, ca: cert, servername: "localhost" });
    } });
  context.after(async () => {
    await client.stop();
    for (const peer of peers) peer.socket.terminate();
    await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => websocket.close(() => resolve()))]);
    await rm(scratch, { recursive: true, force: true });
  });
  const waitPeer = async (index = 0) => until(() => peers[index]);
  return { client, waitPeer, eventBuffer, adapter, repositories, scratch, revoked, faults, connections: () => connections, starts: () => starts, cancels: () => cancels,
    advance: (ms: number) => { now += ms; } };
}

function find<Kind extends RuntimeMessage["type"]>(received: RuntimeMessage[], type: Kind) {
  return received.find((message): message is Extract<RuntimeMessage, { type: Kind }> => message.type === type);
}

test("backoff doubles with jitter and caps at five seconds", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 100].map(attempt => reconnectDelayMs(attempt, 250, 5000, () => 1)),
    [250, 500, 1000, 2000, 4000, 5000, 5000]);
  assert.equal(reconnectDelayMs(10, 250, 5000, () => 0), 2500);
  assert.equal(reconnectDelayMs(10, 250, 5000, () => 0.5), 3750);
});

test("reviewer ignores a test command even if the control plane sends one", async context => {
  const { client, waitPeer, adapter, scratch } = await harness(context);
  const root = await realpath(scratch);
  const path = "/usr/bin:/bin";
  const branchName = "enoia/reviewer-test";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8",
    env: { PATH: path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "--template=", "-b", branchName);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "base");
  Object.assign(adapter, {
    artifactEnvironment: { path, env: {} },
    isProcessTreeExited: async () => true,
    inspect: async () => ({ status: "stopped", localExecId: "local", outcome: "succeeded", processTreeExitedAt: proof,
      workspace: { root, directory: root, branchName } }),
  });
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", { ...offer, role: "reviewer" });
  await until(() => find(peer.received, "RUN_ACCEPT"));
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot: { ...snapshot, role: "reviewer",
    baseCommit: git("rev-parse", "HEAD").trim(), testCommand: "touch reviewer-test-ran" } });
  const terminal = await until(() => peer.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.equal(terminal.payload.data.outcome, "succeeded");
  assert.equal(terminal.payload.data.hasCommits, false);
  assert.equal(terminal.payload.data.testSummary, undefined);
  assert.ok(peer.received.some(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "diff"));
  await assert.rejects(access(join(root, "reviewer-test-ran")), { code: "ENOENT" });
});

test("test-command process cleanup rejects non-ESRCH errors without throwing from the exit callback", async context => {
  const scratch = await mkdtemp(join(tmpdir(), "enoia-test-command-"));
  context.after(() => rm(scratch, { recursive: true, force: true }));
  const failure = Object.assign(new Error("fixture kill failed"), { code: "EPERM" });
  context.mock.method(process, "kill", () => { throw failure; });
  await assert.rejects(runWorkspaceTest({ root: scratch, directory: scratch, branchName: "fixture" }, "exit 0", "/usr/bin:/bin", {}, 3), failure);
});

test("WebSocket handshake, heartbeat, idempotent START, dropped ACK replay and CANCEL", async context => {
  const { client, waitPeer, eventBuffer, starts, cancels, faults } = await harness(context);
  client.start();
  const first = await waitPeer();
  const hello = await until(() => find(first.received, "HELLO"));
  assert.deepEqual(Object.keys(hello.payload).sort(), ["agents", "arch", "maxConcurrency", "os", "repoIds"]);
  assert.deepEqual(hello.payload.repoIds, ["repo"]);
  assert.deepEqual((await until(() => find(first.received, "RESUME"))).payload.runs, []);
  await until(() => find(first.received, "HEARTBEAT"));
  first.send("RUN_OFFER", offer);
  await until(() => find(first.received, "RUN_ACCEPT"));
  assert.equal(starts(), 0);
  const start = { runId: "run", fence: 1, snapshot };
  first.send("RUN_START", start);
  first.send("RUN_START", start);
  const log = await until(() => first.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "log"));
  first.socket.terminate();
  const second = await waitPeer(1);
  const resumed = await until(() => find(second.received, "RESUME"));
  assert.equal(resumed.payload.runs[0]?.state, "running");
  const replayed = await until(() => second.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "log"));
  assert.deepEqual(replayed.payload, log.payload);
  second.send("RUN_START", start);
  second.send("RUN_CANCEL", { runId: "run", fence: 0, reason: "user" });
  second.send("RUN_CANCEL", { runId: "run", fence: 1, reason: "user" });
  const terminal = await until(() => second.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.deepEqual(terminal.payload.data, { outcome: "cancelled", processTreeExitedAt: proof });
  second.send("EVENT_ACK", { runId: "run", ackedSeq: terminal.payload.seq });
  for (let attempt = 0; attempt < 30 && (await eventBuffer.getPending("run")).length; attempt++) await delay(10);
  assert.deepEqual(await eventBuffer.getPending("run"), []);
  assert.equal(starts(), 1);
  assert.equal(cancels(), 1);
  assert.deepEqual(faults, []);
});

test("offer rejection accurately reports local gates, including an unproven cancel", async context => {
  const { client, waitPeer } = await harness(context, "no-proof");
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  const reject = async (runId: string, reasonCode: string, change = {}) => {
    peer.send("RUN_OFFER", { ...offer, runId, ...change });
    const message = await until(() => peer.received.find(frame => frame.type === "RUN_REJECT" && frame.payload.runId === runId));
    assert.equal(message.payload.reasonCode, reasonCode);
  };
  client.setDraining(true);
  await reject("draining", "DRAINING");
  client.setDraining(false);
  await reject("unmapped", "REPO_NOT_MAPPED", { repoId: "unknown" });
  await reject("agent", "AGENT_UNAVAILABLE", { agent: "other" });
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  await reject("full", "SLOTS_FULL");
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  peer.send("RUN_CANCEL", { runId: "run", fence: 1, reason: "user" });
  const terminal = await until(() => peer.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.deepEqual(terminal.payload.data, { outcome: "reconcile_required", processTreeExitedAt: null });
  await reject("uncertain", "RECONCILING");
});

test("RESUME_ACK preserves uncertainty while the local process is live and persists resolution once it exits", async context => {
  const { client, waitPeer, eventBuffer, adapter, starts } = await harness(context, "no-proof");
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  peer.send("RUN_CANCEL", { runId: "run", fence: 1, reason: "user" });
  const terminal = await until(() => peer.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.equal(terminal.payload.data.outcome, "reconcile_required");
  peer.send("RESUME_ACK", { resolvedRunIds: ["run"] });
  peer.send("RUN_OFFER", { ...offer, runId: "still-locked" });
  assert.equal((await until(() => find(peer.received, "RUN_REJECT"))).payload.reasonCode, "RECONCILING");
  assert.equal((await eventBuffer.getRun("run"))?.reconciliationResolved, undefined);
  adapter.inspect = async () => ({ status: "stopped", localExecId: "local", processTreeExitedAt: proof });
  peer.send("RESUME_ACK", { resolvedRunIds: ["run"] });
  const next = { ...snapshot, runId: "next" };
  peer.send("RUN_OFFER", { ...offer, runId: next.runId });
  await until(() => peer.received.find(frame => frame.type === "RUN_ACCEPT" && frame.payload.runId === next.runId));
  assert.equal((await eventBuffer.getRun("run"))?.reconciliationResolved, true);
  peer.send("RUN_START", { runId: next.runId, fence: 1, snapshot: next });
  await until(() => starts() === 2 ? true : undefined);
  peer.socket.terminate();
  const reconnect = await waitPeer(1);
  const resume = await until(() => find(reconnect.received, "RESUME"));
  assert.ok(!resume.payload.runs.some(run => run.runId === "run"));
});

test("whitelist failure after offer does not invoke the adapter or latch reconciliation", async context => {
  const { client, waitPeer, repositories, scratch, starts } = await harness(context);
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  repositories.set("repo", { root: join(scratch, "missing"), allowedRoot: scratch });
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  const terminal = await until(() => peer.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.equal(terminal.payload.data.outcome, "failed");
  assert.equal(typeof terminal.payload.data.processTreeExitedAt, "string");
  assert.equal(starts(), 0);
  repositories.set("repo", { root: scratch, allowedRoot: scratch });
  peer.send("RUN_OFFER", { ...offer, runId: "next" });
  await until(() => peer.received.find(frame => frame.type === "RUN_ACCEPT" && frame.payload.runId === "next"));
});

test("disconnect before invoking adapter.start settles as failed and RESUME includes exit evidence", async context => {
  const { client, waitPeer, adapter, starts } = await harness(context);
  const checkedLedger = Promise.withResolvers<void>();
  const releaseLedger = Promise.withResolvers<void>();
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  adapter.listLedger = async () => {
    checkedLedger.resolve();
    await releaseLedger.promise;
    return [];
  };
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  try {
    await checkedLedger.promise;
    peer.socket.terminate();
    const reconnect = await waitPeer(1);
    await until(() => find(reconnect.received, "HELLO"));
    releaseLedger.resolve();
    const resume = await until(() => find(reconnect.received, "RESUME"));
    assert.equal(resume.payload.runs[0]?.state, "stopped");
    const terminal = await until(() => reconnect.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
    assert.equal(terminal.payload.data.outcome, "failed");
    assert.equal(starts(), 0);
  } finally { releaseLedger.resolve(); }
});

test("reconnecting during adapter.start reports the actual running state after start completes", async context => {
  const { client, waitPeer, adapter } = await harness(context);
  const entered = Promise.withResolvers<void>();
  const starting = Promise.withResolvers<void>();
  context.after(() => starting.resolve());
  const start = adapter.start;
  adapter.start = async (...args) => {
    entered.resolve();
    await starting.promise;
    return start(...args);
  };
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  try {
    await entered.promise;
    peer.socket.terminate();
    const reconnect = await waitPeer(1);
    await until(() => find(reconnect.received, "HELLO"));
    assert.equal(find(reconnect.received, "RESUME"), undefined);
    starting.resolve();
    const resume = await until(() => find(reconnect.received, "RESUME"));
    assert.equal(resume.payload.runs[0]?.state, "running");
    assert.equal(resume.payload.runs[0]?.processAlive, true);
  } finally { starting.resolve(); }
});

test("a persisted terminal replays after a daemon restart without starting a second execution", async context => {
  const { client, waitPeer, eventBuffer, starts } = await harness(context);
  await eventBuffer.claimRun("run", 1);
  await eventBuffer.append("run", 1, "phase", { phase: "running" });
  await eventBuffer.acknowledge("run", 1);
  const original = parseRuntimeFrame(serializeRuntimeFrame({ v: 1, messageId: "fixture", traceId: "fixture", sessionEpoch: 1,
    type: "RUN_EVENT", payload: await eventBuffer.append("run", 1, "terminal", { outcome: "succeeded", processTreeExitedAt: proof }) }));
  client.start();
  const peer = await waitPeer();
  const resume = await until(() => find(peer.received, "RESUME"));
  assert.deepEqual(resume.payload.runs, [{ runId: "run", fence: 1, localExecId: null, lastSeq: 2, state: "stopped",
    processAlive: false, processTreeExitedAt: proof }]);
  assert.deepEqual((await until(() => find(peer.received, "RUN_EVENT"))).payload, original.payload);
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  peer.send("RUN_OFFER", offer);
  assert.equal((await until(() => find(peer.received, "RUN_REJECT"))).payload.reasonCode, "DUPLICATE_RUN");
  assert.equal(starts(), 0);
});

test("hard timeout cancels through the adapter and includes verified evidence", async context => {
  const { client, waitPeer, starts, cancels, advance } = await harness(context, "timeout");
  client.start();
  const peer = await waitPeer();
  await until(() => find(peer.received, "RESUME"));
  peer.send("RUN_OFFER", offer);
  await until(() => find(peer.received, "RUN_ACCEPT"));
  peer.send("RUN_START", { runId: "run", fence: 1, snapshot });
  await until(() => starts() === 1 ? true : undefined);
  advance(offer.timeoutSec * 1000);
  const terminal = await until(() => peer.received.find(frame => frame.type === "RUN_EVENT" && frame.payload.kind === "terminal"));
  assert.deepEqual(terminal.payload.data, { outcome: "timed_out", processTreeExitedAt: proof });
  assert.equal(cancels(), 1);
});

for (const source of ["http", "websocket"] as const) test(`${source} revocation permanently stops reconnecting`, async context => {
  const { client, waitPeer, connections, revoked } = await harness(context, source === "http" ? "http" : "normal");
  client.start();
  if (source === "websocket") (await waitPeer()).socket.close(4003, "Token revoked");
  assert.deepEqual(await until(() => revoked[0]), { source, code: source === "http" ? 401 : 4003 });
  await delay(90);
  assert.equal(connections(), 1);
});
