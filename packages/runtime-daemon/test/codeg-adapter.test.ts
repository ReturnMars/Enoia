import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import { once } from "node:events";
import fs from "node:fs/promises";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { launch, present, runOnce, stopGroup, waitFor } from "../../../scripts/local-processes.mjs";
import { fixturePids, markerAt, snapshot } from "../../../scripts/fixtures/runtime-probe.mjs";
import { ManagedCodegAdapter } from "../src/index.ts";
import { Guardian, type ManagedCodegOptions } from "../src/codeg-adapter.ts";
import { RunLedger, type RunLedgerRecord } from "../src/run-ledger.ts";

test("ledger claims a run exactly once across fences and persists the reconciliation latch", async context => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-ledger-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const first = new RunLedger(directory);
  const second = new RunLedger(directory);
  const base: RunLedgerRecord = { enoiaRunId: "run-1", fence: 1, codegRunId: null,
    sessionPgid: null, serverPid: null, state: "claimed", processTreeExitedAt: null };
  const results = await Promise.all([first.claim(base), second.claim({ ...base, fence: 2 })]);
  assert.equal(results.filter(Boolean).length, 1);
  const fence = results[0] ? 1 : 2;
  const identity = { runId: base.enoiaRunId, fence };
  await first.requireReconciliation(identity.runId);
  await second.update({ ...base, fence, codegRunId: "codeg-id", sessionPgid: 101, serverPid: 102,
    state: "stopped", processTreeExitedAt: new Date().toISOString() });
  const record = await new RunLedger(directory).read(identity);
  assert.equal(record?.state, "reconcile_required");
  assert.equal(record?.processTreeExitedAt, null);
  assert.equal(record?.fence, fence);
});

test("a new adapter never starts an unresolved run, even with a higher fence", async context => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-recovery-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const ledgerDirectory = join(directory, "ledger");
  const ledger = new RunLedger(ledgerDirectory);
  const snapshot = { runId: "run-2", fence: 4, timeoutSec: 60, role: "qa" as const, repoId: "repo",
    baseCommit: "base", allowedPathsHint: [], promptBundle: "test" };
  await ledger.claim({ enoiaRunId: snapshot.runId, fence: snapshot.fence, codegRunId: "reserved-before-crash",
    sessionPgid: 201, serverPid: 202, state: "starting", processTreeExitedAt: null });
  const options = { binary: join(directory, "not-an-executable"), ledgerDirectory, groupBoundAgent: "custom:fake" };
  const adapter = new ManagedCodegAdapter(options);
  assert.deepEqual(await adapter.inspect(snapshot), { status: "reconcile_required" });
  for (const fence of [snapshot.fence, snapshot.fence + 1]) {
    assert.deepEqual(await new ManagedCodegAdapter(options).start({ ...snapshot, fence }, directory), { status: "reconcile_required" });
  }
  assert.equal((await ledger.read(snapshot))?.state, "reconcile_required");
  assert.equal((await readdir(ledgerDirectory)).some(name => name.startsWith("session-")), false);
});

test("a corrupt ledger fails closed instead of manufacturing exit proof", async context => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-ledger-invalid-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const ledger = new RunLedger(directory);
  const identity = { runId: "run-3", fence: 3 };
  await ledger.claim({ enoiaRunId: identity.runId, fence: identity.fence, codegRunId: "codeg-id",
    sessionPgid: 301, serverPid: 302, state: "running", processTreeExitedAt: null });
  const [filename] = await readdir(directory);
  assert.ok(filename);
  const path = join(directory, filename);
  await writeFile(path, (await readFile(path, "utf8")).replace('"state":"running"', '"state":"stopped"'));
  await assert.rejects(ledger.read(identity), /Invalid local run ledger/);
});

const needsReconciliation = { status: "reconcile_required" };

async function localRun(context: TestContext, prepare?: ManagedCodegOptions["prepare"]) {
  const directory = await mkdtemp(join(tmpdir(), "enoia-guardian-test-"));
  const ledgerDirectory = join(directory, "ledger");
  const markerPath = join(directory, "marker.json");
  const binary = join(directory, "codeg-server");
  const script = fileURLToPath(new URL("fixtures/codeg-server.mjs", import.meta.url));
  const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
  await writeFile(binary, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} ${quote(markerPath)}\n`, { mode: 0o700 });
  const faults: string[] = [];
  const snap = { ...snapshot(), fence: 2 };
  const adapter = new ManagedCodegAdapter({ binary, ledgerDirectory, groupBoundAgent: "custom:fixture", prepare,
    onFault: fault => faults.push(fault) });
  context.after(async () => {
    const pgid = (await adapter.readLedger(snap))?.sessionPgid;
    if (pgid && present(-pgid)) await stopGroup({ pid: pgid });
    await rm(directory, { recursive: true, force: true });
  });
  const start = () => adapter.start(snap, directory);
  const tree = async () => {
    const { sessionPgid, serverPid } = (await adapter.readLedger(snap))!;
    assert.ok(sessionPgid && serverPid);
    const marker = await markerAt(markerPath, sessionPgid, true);
    return { pgid: sessionPgid, pids: [serverPid, ...fixturePids(marker)] };
  };
  return { adapter, directory, faults, ledgerDirectory, snap, start, tree };
}

async function assertTreeGone({ pgid, pids }: { pgid: number; pids: number[] }) {
  await waitFor("test process group reaped", () => !present(-pgid) && pids.every(pid => !present(pid)));
}

test("guardian completion waits for a stopping message delivered after exit", async () => {
  const notices: unknown[] = [];
  const guardian = new Guardian(() => notices.push(guardian.stopReason));
  const closed = once(guardian.child, "close");
  let atExit: unknown[] | undefined;
  guardian.child.once("exit", () => {
    atExit = [...notices];
    guardian.child.emit("message", { type: "stopping", reason: "timeout" });
  });
  await guardian.stop();
  await closed;
  assert.deepEqual(atExit, []);
  assert.deepEqual(notices, ["timeout"]);
});

test("a paused guardian is escalated and its entire process group is reaped", async context => {
  const { adapter, faults, snap, start, tree } = await localRun(context);
  assert.equal((await start()).status, "running");
  const processes = await tree();
  process.kill(processes.pgid, "SIGSTOP");
  assert.deepEqual(await adapter.cancel(snap), needsReconciliation);
  assert.deepEqual(faults, ["server_disappeared"]);
  await assertTreeGone(processes);
  assert.equal((await adapter.readLedger(snap))?.state, "reconcile_required");
});

test("external guardian SIGKILL reaps the orphaned process group but does not release reconciliation", async context => {
  const { adapter, faults, snap, start, tree } = await localRun(context);
  assert.equal((await start()).status, "running");
  const processes = await tree();
  process.kill(processes.pgid, "SIGKILL");
  await assertTreeGone(processes);
  assert.deepEqual(await adapter.inspect(snap), needsReconciliation);
  assert.deepEqual(faults, ["server_disappeared"]);
  assert.equal((await adapter.readLedger(snap))?.processTreeExitedAt, null);
});

test("lower and equal fences leave the active run alone; a higher fence latches and aborts it", async context => {
  const { adapter, directory, ledgerDirectory, snap, start, tree } = await localRun(context);
  const result = await start();
  assert.equal(result.status, "running");
  const processes = await tree();
  assert.deepEqual(await adapter.cancel({ ...snap, fence: snap.fence - 1 }), needsReconciliation);
  assert.deepEqual(await start(), result);
  assert.ok(processes.pids.every(present));
  assert.deepEqual(await adapter.start({ ...snap, fence: snap.fence + 1 }, directory), needsReconciliation);
  await assertTreeGone(processes);
  const files = await readdir(ledgerDirectory);
  assert.equal(files.filter(name => name.endsWith(".reconcile")).length, 1);
  const record = JSON.parse(await readFile(join(ledgerDirectory, files.find(name => name.endsWith(".json"))!), "utf8"));
  assert.equal(record.state, "reconcile_required");
  assert.equal(record.fence, snap.fence);
  assert.equal(record.processTreeExitedAt, null);
});

test("a higher fence shuts down an old run without waiting for blocked startup", { timeout: 15_000 }, async context => {
  const prepared = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { adapter, snap, start } = await localRun(context, async () => { prepared.resolve(); await release.promise; });
  const starting = start();
  try {
    await prepared.promise;
    const { sessionPgid, serverPid } = (await adapter.readLedger(snap))!;
    assert.ok(sessionPgid && serverPid);
    assert.deepEqual(await adapter.inspect({ ...snap, fence: snap.fence + 1 }), needsReconciliation);
    await assertTreeGone({ pgid: sessionPgid, pids: [serverPid] });
    assert.equal((await adapter.readLedger(snap))?.state, "reconcile_required");
  } finally {
    release.resolve();
    assert.deepEqual(await starting, needsReconciliation);
  }
});

test("a higher fence latch prevents an in-flight cancellation from writing stopped", { timeout: 15_000 }, async context => {
  const { adapter, ledgerDirectory, snap, start, tree } = await localRun(context);
  assert.equal((await start()).status, "running");
  const processes = await tree();
  const removingSession = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const remove = fs.rm;
  const method = context.mock.method(fs, "rm", async (...args: Parameters<typeof remove>) => {
    if (String(args[0]).startsWith(join(ledgerDirectory, "session-"))) {
      removingSession.resolve();
      await release.promise;
    }
    return remove(...args);
  });
  syncBuiltinESMExports();
  const cancel = adapter.cancel(snap);
  let higher: ReturnType<typeof adapter.inspect> | undefined;
  try {
    await removingSession.promise;
    higher = adapter.inspect({ ...snap, fence: snap.fence + 1 });
    await waitFor("higher fence latch", async () => (await adapter.readLedger(snap))?.state === "reconcile_required");
  } finally {
    release.resolve();
    method.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await cancel, needsReconciliation);
  assert.deepEqual(await higher, needsReconciliation);
  assert.equal((await adapter.readLedger(snap))?.processTreeExitedAt, null);
  await assertTreeGone(processes);
});

test("cancelling a pending duplicate claim does not rewrite the existing stopped run", async context => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-duplicate-claim-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const snap = snapshot();
  const adapter = new ManagedCodegAdapter({ binary: join(directory, "not-an-executable"),
    ledgerDirectory: directory, groupBoundAgent: "custom:fixture" });
  const record = { enoiaRunId: snap.runId, codegRunId: "prior-run", fence: snap.fence,
    state: "stopped" as const, processTreeExitedAt: new Date().toISOString(), sessionPgid: 41, serverPid: 42 };
  const ledger = new RunLedger(directory);
  assert.equal(await ledger.claim(record), true);
  const results = await Promise.all([adapter.start(snap, directory), adapter.cancel(snap)]);
  assert.deepEqual(results.map(result => result.status), ["stopped", "stopped"]);
  assert.deepEqual(await ledger.read(snap), record);
});

test("startup never reports running if the guardian exits during the final ledger read", async context => {
  const { adapter, snap, start } = await localRun(context);
  const read = RunLedger.prototype.read;
  let interrupted = false;
  context.mock.method(RunLedger.prototype, "read", async function (this: RunLedger, identity: typeof snap) {
    const record = await read.call(this, identity);
    if (!interrupted && record?.state === "running" && record.sessionPgid && record.serverPid) {
      interrupted = true;
      process.kill(record.sessionPgid, "SIGKILL");
      await assertTreeGone({ pgid: record.sessionPgid, pids: [record.serverPid] });
    }
    return record;
  });
  assert.deepEqual(await start(), needsReconciliation);
  assert.equal(interrupted, true);
  assert.equal((await adapter.readLedger(snap))?.state, "reconcile_required");
});

test("a failure before spawning the guardian reports launch_failed", async context => {
  const { adapter, faults, snap, start } = await localRun(context);
  const method = context.mock.method(fs, "mkdtemp", async () => { throw new Error("No session directory"); });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await start(), needsReconciliation);
    assert.deepEqual(faults, ["launch_failed"]);
    assert.equal((await adapter.readLedger(snap))?.sessionPgid, null);
  } finally {
    method.mock.restore();
    syncBuiltinESMExports();
  }
});

test("the ACP probe rejects a nonempty control-key list in either process", async context => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-env-probe-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "marker.json");
  const fixture = fileURLToPath(new URL("../../../scripts/fixtures/mock-acp-agent.mjs", import.meta.url));
  const { child } = launch(process.execPath, [fixture, path], { env: { PATH: "/usr/bin:/bin", CODEG_PORT: "" }, stdio: ["pipe", "ignore", "ignore"] });
  try {
    assert.ok(child.pid && child.stdin);
    child.stdin.write(`${JSON.stringify({ method: "session/prompt" })}\n`);
    await assert.rejects(markerAt(path, child.pid), /Agent must not inherit/);
    const marker = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(marker.agentControlKeys, ["CODEG_PORT"]);
    assert.deepEqual(marker.descendantControlKeys, ["CODEG_PORT"]);
    await writeFile(path, JSON.stringify({ ...marker, agentControlKeys: [] }));
    await assert.rejects(markerAt(path, child.pid), /Agent child must not inherit/);
  } finally {
    await stopGroup(child);
  }
});

test("cleanup rejects unsafe PIDs before signaling, and failed one-shot commands leave the cleanup set", async context => {
  const kill = context.mock.method(process, "kill", () => { throw new Error("Unexpected signal"); });
  for (const pid of [0, 1, -2, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(stopGroup({ pid }), /Invalid PGID/);
    await assert.rejects(stopGroup({ pid: 42 }, [pid]), /Invalid fixture PID/);
    assert.throws(() => fixturePids({ agentPid: 42, grandchildPid: pid }), /Invalid PID/);
  }
  assert.equal(kill.mock.callCount(), 0);
  const command = launch(process.execPath, ["-e", "process.exit(9)"]);
  const children = new Set([command.child]);
  assert.equal((await runOnce(command, children, new AbortController().signal)).code, 9);
  assert.equal(children.size, 0);
});
