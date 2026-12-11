import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedCodegAdapter } from "../../packages/runtime-daemon/src/index.ts";
import { isPid, present, stopGroup, waitFor } from "../local-processes.mjs";
import { agent, binary, fixturePids, liveness, markerAt, registerMock, report, setupProbe, snapshot } from "./runtime-probe.mjs";

const optionsFor = config => ({ binary, groupBoundAgent: agent, ledgerDirectory: join(config.directory, "ledger"), agentPath: config.path });

if (process.argv[2] === "--managed-caller") {
  process.once("message", async ({ scenario, snap, config, markerPath }) => {
    const send = message => process.send(message);
    const pause = async stage => {
      send({ stage });
      return new Promise(() => {});
    };
    const http = globalThis.fetch;
    globalThis.fetch = async (resource, options) => {
      if (String(resource).endsWith("/cli_run_reserve") && scenario === "daemon-before-reserve") return pause("before-reserve");
      if (String(resource).endsWith("/cli_run_start") && scenario === "daemon-before-start") return pause("before-start");
      const response = await http(resource, options);
      if (String(resource).endsWith("/cli_run_start") && scenario === "daemon-during-start") return pause("during-start");
      return response;
    };
    const faults = [];
    const adapter = new ManagedCodegAdapter({ ...optionsFor(config), prepare: post => registerMock(post, markerPath), onFault: fault => faults.push(fault) });
    process.on("message", async command => {
      try {
        const result = command === "cancel" ? await adapter.cancel(snap) : await adapter.inspect(snap);
        send({ result, faults });
      } catch {
        send({ failed: "query/cancel error", faults });
      }
    });
    try {
      const result = await adapter.start(snap, config.worktree);
      if (result.status !== "running") return send({ failed: "start not running", result, faults });
      const inspected = await adapter.inspect(snap);
      const { sequences } = await adapter.readEvents(snap);
      send({ stage: "started", result, inspected, events: sequences.length });
    } catch {
      send({ failed: "start error", faults });
    }
  });
}

export async function managedProbes(signal, restartCodeg) {
  for (const scenario of ["startup-query", "cancel", "timeout", "daemon-before-reserve", "daemon-before-start",
    "daemon-during-start", "daemon-after-start", "server-crash", "guardian-paused", "guardian-crash"]) {
    signal.throwIfAborted();
    const directory = await mkdtemp(join(tmpdir(), "enoia-managed-probe-"));
    let caller;
    let exited;
    let entry;
    let marker;
    try {
      const config = await setupProbe(directory);
      const markerPath = join(directory, "prompt.json");
      const snap = snapshot(scenario === "timeout" ? 4 : 60);
      const recovered = new ManagedCodegAdapter(optionsFor(config));
      caller = fork(import.meta.filename, ["--managed-caller"], { stdio: ["ignore", "pipe", "pipe", "ipc"], env: {} });
      exited = once(caller, "exit");
      let outputBytes = 0;
      for (const stream of [caller.stdout, caller.stderr]) stream.on("data", chunk => { outputBytes += chunk.length; });
      const receive = async () => (await once(caller, "message", { signal: AbortSignal.timeout(25_000) }))[0];
      const ask = async command => {
        const response = receive();
        caller.send(command);
        return response;
      };
      const checkpoint = receive();
      caller.send({ scenario, snap, config, markerPath });
      const message = await checkpoint;
      entry = await recovered.readLedger(snap);
      assert.ok(entry?.sessionPgid && entry.serverPid, "Codeg PID and PGID must be durable");
      assert.notEqual(entry.sessionPgid, entry.serverPid, "Guardian must outlive Codeg");
      if (scenario === "daemon-before-reserve") {
        assert.equal(message.stage, "before-reserve");
        assert.equal(entry.state, "claimed");
        assert.equal(entry.codegRunId, null);
      } else if (scenario === "daemon-before-start") {
        assert.equal(message.stage, "before-start");
        assert.equal(entry.state, "starting");
        assert.ok(entry.codegRunId);
      } else if (scenario === "daemon-during-start") {
        assert.equal(message.stage, "during-start");
        assert.equal(entry.state, "starting");
        marker = await markerAt(markerPath, entry.sessionPgid, true);
      } else {
        assert.equal(message.stage, "started", JSON.stringify(message));
        assert.equal(message.result.status, "running");
        assert.deepEqual(message.result, message.inspected);
        assert.ok(message.events > 0);
        assert.equal(entry.state, "running");
        assert.equal(entry.codegRunId, message.result.localExecId);
        marker = await markerAt(markerPath, entry.sessionPgid, true);
      }

      if (scenario === "startup-query") {
        report("supervised", scenario, marker, { events: message.events, state: entry.state, forwardedOutputBytes: outputBytes });
      }
      let result;
      let getHttp;
      const treeGone = () => !present(-entry.sessionPgid) && (!marker || liveness(marker).every(value => !value));
      if (scenario.startsWith("daemon-")) {
        caller.kill("SIGKILL");
        assert.equal((await exited)[1], "SIGKILL");
        const restartedDaemon = new ManagedCodegAdapter(optionsFor(config));
        result = await restartedDaemon.inspect(snap);
      } else if (scenario === "server-crash") {
        process.kill(entry.serverPid, "SIGKILL");
        await waitFor("Codeg crash process tree reaped", treeGone);
        result = (await ask("inspect")).result;
        const [dataName] = (await readdir(optionsFor(config).ledgerDirectory)).filter(name => name.startsWith("session-"));
        assert.ok(dataName);
        getHttp = await restartCodeg(join(optionsFor(config).ledgerDirectory, dataName), config, entry.codegRunId);
        assert.equal(getHttp, 404);
      } else if (scenario === "guardian-paused") {
        process.kill(entry.sessionPgid, "SIGSTOP");
        result = (await ask("cancel")).result;
      } else if (scenario === "guardian-crash") {
        process.kill(entry.sessionPgid, "SIGKILL");
        await waitFor("watchdog reaped orphaned Codeg tree", treeGone);
        result = (await ask("inspect")).result;
      } else if (scenario === "timeout") {
        caller.kill("SIGSTOP");
        try { await waitFor("hard timeout without daemon event loop", () => liveness(marker).every(value => !value)); }
        finally { caller.kill("SIGCONT"); }
        result = (await ask("inspect")).result;
      } else result = (await ask("cancel")).result;

      await waitFor(`${scenario} process tree reaped`, treeGone);
      assert.equal(present(entry.serverPid), false);
      const ambiguous = scenario.startsWith("daemon-") || scenario === "server-crash" || scenario.startsWith("guardian-");
      assert.equal(result?.status, ambiguous ? "reconcile_required" : "stopped", `${scenario} disposition`);
      assert.equal((await recovered.readLedger(snap)).state, result.status);
      if (ambiguous) {
        for (const fence of [snap.fence, snap.fence + 1]) {
          assert.deepEqual(await recovered.start({ ...snap, fence }, config.worktree), { status: "reconcile_required" });
        }
        const unchanged = await recovered.readLedger(snap);
        assert.equal(unchanged.sessionPgid, entry.sessionPgid);
        assert.equal(unchanged.codegRunId, entry.codegRunId);
      } else assert.ok(result.processTreeExitedAt);
      assert.equal(outputBytes, 0, "Neither stdout nor stderr may forward raw Codeg output");
      report("supervised", scenario === "startup-query" ? "startup-query-cleanup" : scenario, marker, {
        state: result.status, priorState: entry.state, callerPid: caller.pid, codegPid: entry.serverPid,
        pgid: entry.sessionPgid, groupPresent: present(-entry.sessionPgid), forwardedOutputBytes: outputBytes, getHttp,
      });
    } finally {
      if (caller) {
        caller.kill("SIGKILL");
        await exited;
      }
      if (isPid(entry?.sessionPgid) && present(-entry.sessionPgid)) {
        await stopGroup({ pid: entry.sessionPgid }, marker ? fixturePids(marker) : []);
      }
      await rm(directory, { recursive: true, force: true });
    }
  }
}
