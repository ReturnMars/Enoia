import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { health, launch, listenCheck, present, runSafely, stopGroup, tokenInStream, waitFor } from "./local-processes.mjs";
import { agent, binary, fixturePids, markerAt, registerMock, report, setupProbe } from "./fixtures/runtime-probe.mjs";
import { managedProbes } from "./fixtures/managed-runtime.mjs";

async function rawPost(port, token, method, body) {
  const response = await fetch(`http://127.0.0.1:${port}/api/${method}`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { httpStatus: response.status, data: await response.json() };
}

function checked(post) {
  return async (method, body) => {
    const { httpStatus, data } = await post(method, body);
    assert.equal(httpStatus, 200, `${method} HTTP status`);
    return data;
  };
}

const startBody = (runId, workspace, timeoutMs) => ({ runId, workspace, agent,
  prompt: [{ type: "text", text: "Hold until the OS process tree is measured" }], permissions: "deny", timeoutMs });

if (process.argv[2] === "--raw-caller") {
  process.once("message", async ({ port, token, worktree, start }) => {
    setInterval(() => {}, 60_000);
    const post = checked(rawPost.bind(null, port, token));
    try {
      const { runId } = await post("cli_run_reserve");
      if (start) await post("cli_run_start", startBody(runId, worktree));
      process.send({ runId });
    } catch {
      process.send({ failed: true });
    }
  });
} else {
  await runSafely(async signal => {
    const mode = process.argv[2];
    assert.ok([undefined, "--baseline", "--supervised"].includes(mode), "Unsupported probe mode");
    if (mode !== "--supervised") for (const scenario of ["startup-query", "cancel", "timeout", "daemon-before-start", "daemon-after-start", "server-crash"]) {
      signal.throwIfAborted();
      const directory = await mkdtemp(join(tmpdir(), "enoia-raw-probe-"));
      const servers = [];
      let observedTree;
      const openServer = async config => {
        const port = await listenCheck(0);
        const token = randomBytes(32).toString("hex");
        const server = launch(binary, [], { stdio: ["ignore", "ignore", "pipe"], cwd: directory, env: {
          HOME: config.home, PATH: config.path, CODEG_HOST: "127.0.0.1", CODEG_PORT: String(port),
          CODEG_BRIDGE_PORTS: "off", CODEG_DATA_DIR: join(directory, "data"), CODEG_TOKEN: token, CODEG_AUTH: "token",
        } });
        servers.push(server.child);
        const stderr = tokenInStream(server.child.stderr, token);
        await health(`http://127.0.0.1:${port}/api/health`, { method: "POST", headers: { authorization: `Bearer ${token}` } }, server.child, signal);
        return { ...server, port, token, stderr, raw: rawPost.bind(null, port, token) };
      };
      try {
        const config = await setupProbe(directory);
        const server = await openServer(config);
        const post = checked(server.raw);
        const markerPath = join(directory, "prompt.json");
        await registerMock(post, markerPath);
        if (scenario.startsWith("daemon-")) {
          const start = scenario === "daemon-after-start";
          const caller = fork(import.meta.filename, ["--raw-caller"], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: {} });
          const exited = once(caller, "exit");
          try {
            const replied = once(caller, "message", { signal: AbortSignal.timeout(14_000) });
            caller.send({ port: server.port, token: server.token, worktree: config.worktree, start });
            const [{ runId }] = await replied;
            assert.equal(typeof runId, "string", "caller received Codeg run ID");
            const marker = start ? await markerAt(markerPath, server.child.pid) : null;
            observedTree = marker;
            caller.kill("SIGKILL");
            assert.equal((await exited)[1], "SIGKILL");
            const { state } = await post("cli_run_get", { runId });
            assert.equal(state, start ? "running" : "reserved");
            report("upstream", scenario, marker, { callerPid: caller.pid, codegState: state, durableReconciliation: false });
          } finally {
            caller.kill("SIGKILL");
            await exited;
          }
          continue;
        }

        const { runId } = await post("cli_run_reserve");
        assert.equal((await post("cli_run_get", { runId })).state, "reserved");
        assert.equal((await post("cli_run_start", startBody(runId, config.worktree, scenario === "timeout" ? 3000 : undefined))).runId, runId);
        const marker = await markerAt(markerPath, server.child.pid);
        observedTree = marker;
        const { state } = await post("cli_run_get", { runId });
        assert.equal(state, "running");
        const events = await post("cli_run_events", { runId, after: 0, waitMs: 0 });
        assert.ok(events.events.length > 0 && events.next > 0 && !events.done);

        if (scenario === "startup-query") {
          await waitFor("raw stderr token detected without printing it", () => server.stderr.seen);
          report("upstream", scenario, marker, { codegState: state, events: events.events.length, rawStderrContainsToken: server.stderr.seen });
        } else if (scenario === "server-crash") {
          server.child.kill("SIGKILL");
          assert.equal((await server.exited).signal, "SIGKILL");
          const restarted = await openServer(config);
          const { httpStatus } = await restarted.raw("cli_run_get", { runId });
          assert.equal(httpStatus, 404);
          await delay(1500);
          report("upstream", scenario, marker, { codegPid: server.child.pid, restartedPid: restarted.child.pid, getHttp: httpStatus });
        } else {
          if (scenario === "cancel") await post("cli_run_cancel", { runId, reason: "user" });
          const settled = await waitFor("Codeg run settles", async () => {
            const status = await post("cli_run_get", { runId });
            return status.state === "settled" && status;
          });
          assert.equal(settled.result.error?.code, scenario === "timeout" ? "timeout" : "cancelled");
          await delay(1500);
          report("upstream", scenario, marker, { codegState: settled.state, result: settled.result.subtype });
        }
      } finally {
        const stopped = await Promise.allSettled(servers.map(child => stopGroup(child, observedTree?.pgid === child.pid
          ? fixturePids(observedTree) : [])));
        for (const result of stopped) if (result.status === "rejected") throw result.reason;
        assert.ok(servers.every(child => !child.pid || !present(-child.pid)));
        await rm(directory, { recursive: true, force: true });
      }
    }
    if (mode !== "--baseline") await managedProbes(signal, async (directory, config, runId) => {
      const port = await listenCheck(0);
      const token = randomBytes(32).toString("hex");
      const restarted = launch(binary, [], { cwd: directory, env: {
        HOME: config.home, PATH: config.path, CODEG_HOST: "127.0.0.1", CODEG_PORT: String(port),
        CODEG_BRIDGE_PORTS: "off", CODEG_DATA_DIR: directory, CODEG_TOKEN: token,
      } });
      try {
        await health(`http://127.0.0.1:${port}/api/health`, { method: "POST", headers: { authorization: `Bearer ${token}` } }, restarted.child, signal);
        return (await rawPost(port, token, "cli_run_get", { runId })).httpStatus;
      } finally { await stopGroup(restarted.child); }
    });
  });
}
