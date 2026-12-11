import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { binary } from "./fixtures/runtime-probe.mjs";
import { isPid, present, waitFor } from "./local-processes.mjs";

const exec = promisify(execFile);
const fixture = fileURLToPath(new URL("./fixtures/real-agent-probe-acp.mjs", import.meta.url));
const customAgent = "custom:enoia-real-agent-probe";
const aborter = new AbortController();
const synthetic = "ghp_probe_synthetic_secret_never_leak";
const report = { probe: "real-agent", agent: null, llmMode: null, timeoutSec: null, checks: {}, ok: false };
let stage = "options";

class ProbeCheckError extends Error {}

function requireCheck(condition, check = "INVARIANT") {
  if (!condition) throw new ProbeCheckError(check);
}

async function findExecutable(names) {
  for (const name of names) {
    for (const directory of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
      const candidate = join(directory, name);
      if (await access(candidate, constants.X_OK).then(() => true, () => false)) return realpath(candidate);
    }
  }
  throw new Error("Probe executable missing");
}

async function main() {
  const { values: args } = parseArgs({ options: {
    agent: { type: "string", default: "codex" }, "timeout-sec": { type: "string", default: "30" },
    "skip-llm-check": { type: "boolean" }, "acp-executable": { type: "string" }, "agent-home": { type: "string" },
    "output-dir": { type: "string" }, help: { type: "boolean" },
  } });
  if (args.help) {
    console.log("pnpm probe:real-agent [--agent codex|claude_code] [--timeout-sec 30] [--skip-llm-check] [--acp-executable /absolute/path] [--agent-home /dedicated/home] [--output-dir /new/directory]");
    return false;
  }
  const timeoutSec = Number(args["timeout-sec"]);
  requireCheck(["codex", "claude_code"].includes(args.agent) && Number.isInteger(timeoutSec) && timeoutSec >= 3 && timeoutSec <= 300);
  for (const path of [args["acp-executable"], args["agent-home"], args["output-dir"]]) requireCheck(!path || isAbsolute(path));
  report.agent = args.agent;
  report.llmMode = args["skip-llm-check"] ? "diagnostic-fixture" : "real-acp";
  report.timeoutSec = timeoutSec;
  stage = "prerequisites";
  await access(binary, constants.X_OK);
  const gitBinary = await findExecutable(["git"]);
  const executable = args["skip-llm-check"] ? "fixture" : args["acp-executable"]
    ? await realpath(args["acp-executable"]) : await findExecutable(args.agent === "codex" ? ["codex-acp"] : ["claude-agent-acp", "claude-code-acp"]);
  if (executable !== "fixture") await access(executable, constants.X_OK);
  const agentHome = args["agent-home"] ? await realpath(args["agent-home"]) : "";
  requireCheck(!agentHome || agentHome !== await realpath(homedir()));
  const agentCli = executable === "fixture" ? undefined : await findExecutable([args.agent === "codex" ? "codex" : "claude"]);
  const { ManagedCodegAdapter, createRunWorktree } = await import("../packages/runtime-daemon/dist/index.js");
  const output = args["output-dir"] ? resolve(args["output-dir"]) : undefined;
  if (output) await mkdir(output, { mode: 0o700 });
  const directory = output ?? await mkdtemp(join(tmpdir(), "enoia-real-agent-"));
  const sessions = [];
  process.env.ENOIA_PROBE_SYNTHETIC_GITHUB_TOKEN = synthetic;
  try {
    const repo = join(directory, "repo");
    const bin = join(directory, "bin");
    const ledger = join(directory, "ledger");
    await Promise.all([repo, bin].map(path => mkdir(path, { mode: 0o700 })));
    await Promise.all([symlink(process.execPath, join(bin, "node")), symlink(gitBinary, join(bin, "git")),
      ...(agentCli ? [symlink(agentCli, join(bin, args.agent === "codex" ? "codex" : "claude"))] : [])]);
    const path = `${bin}${delimiter}/usr/bin${delimiter}/bin`;
    const git = async (cwd, ...command) => (await exec(gitBinary, ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...command],
      { env: { PATH: path, HOME: directory, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, timeout: 12_000 })).stdout.trimEnd();
    await git(repo, "init", "--template=", "-b", "main");
    for (const target of ["alpha", "beta"]) {
      await mkdir(join(repo, target));
      await writeFile(join(repo, target, "check.txt"), "initial\n");
    }
    await git(repo, "add", "--", "alpha/check.txt", "beta/check.txt");
    await git(repo, "-c", "user.name=Enoia Probe", "-c", "user.email=probe@example.invalid", "commit", "-m", "Probe base");
    const baseCommit = await git(repo, "rev-parse", "HEAD");
    const start = async (scenario, target, hold) => {
      aborter.signal.throwIfAborted();
      const marker = join(directory, `${scenario}.json`);
      const environmentProof = join(directory, `${scenario}-command.json`);
      const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
      const faults = [];
      const adapter = new ManagedCodegAdapter({ binary, ledgerDirectory: ledger, groupBoundAgent: customAgent, agentPath: path,
        onFault: fault => faults.push(fault), prepare: post => post("acp_save_custom_agent", { params: {
          registryId: customAgent.split(":")[1], name: "Enoia Probe ACP", distributionKind: "npx", supportsMcp: false,
          spec: { npx: { package: "enoia-probe", cmd: "node", args: [fixture, marker, target, hold ? "hold" : "edit", executable, agentHome] } },
        } }) });
      const snapshot = { runId: randomUUID(), fence: 1, taskId: scenario, projectId: "probe", repoId: "probe", baseCommit,
        role: "developer", permissionMode: "allow", agent: customAgent, timeoutSec: hold ? timeoutSec : Math.max(60, timeoutSec),
        allowedPathsHint: [], promptBundle: hold ? `Run this exact command in the disposable worktree and wait for it: node ${shellQuote(fixture)} --environment ${shellQuote(environmentProof)}. Do not modify any repository file.`
          : `In this disposable repository, edit exactly ${target}/check.txt to contain the line probe-${target} and a final newline. Do not commit or touch any other file. Confirm when done.` };
      const worktree = await createRunWorktree(repo, join(directory, "worktrees"), snapshot);
      const session = { adapter, snapshot, worktree, faults };
      sessions.push(session);
      requireCheck((await adapter.start(snapshot, worktree)).status === "running", "CODEG_START");
      session.ledger = await adapter.readLedger(snapshot);
      const observation = await waitFor("ACP process marker", () => readFile(marker, "utf8").then(JSON.parse, error => {
        if (error.code !== "ENOENT") throw error;
      }), hold ? timeoutSec * 1000 : 30_000);
      requireCheck(isPid(session.ledger?.sessionPgid) && isPid(session.ledger?.serverPid) && observation.pids.every(isPid));
      requireCheck(observation.pids.length === (executable === "fixture" ? 2 : 3) &&
        (!hold || observation.pids.every(present)), "PROCESS_LIVENESS");
      requireCheck(observation.groups.every(group => group === session.ledger.sessionPgid), "GROUP_MEMBERSHIP");
      requireCheck(observation.inherited === false, "CREDENTIAL_INHERITANCE");
      session.pids = [session.ledger.sessionPgid, session.ledger.serverPid, ...observation.pids];
      if (hold && executable !== "fixture") {
        const commandProof = await waitFor("Agent command environment proof", () => readFile(environmentProof, "utf8").then(JSON.parse,
          error => { if (error.code !== "ENOENT") throw error; }), timeoutSec * 1000);
        requireCheck(isPid(commandProof.pid) && present(commandProof.pid), "AGENT_COMMAND_NOT_RUNNING");
        session.pids.push(commandProof.pid);
        requireCheck(commandProof.inherited === false, "AGENT_COMMAND_CREDENTIAL_INHERITANCE");
      }
      return session;
    };
    const gone = async session => {
      await waitFor("processes gone", () => !present(-session.ledger.sessionPgid) && session.pids.every(pid => !present(pid)), 10_000);
      requireCheck(await session.adapter.isProcessTreeExited(session.snapshot));
      requireCheck(session.faults.length === 0);
    };
    stage = "parallel-worktrees";
    const results = await Promise.allSettled([start("edit-alpha", "alpha", false), start("edit-beta", "beta", false)]);
    const edits = results.map(result => { if (result.status === "rejected") throw result.reason; return result.value; });
    const details = await Promise.all(edits.map(async (session, index) => {
      const target = index === 0 ? "alpha" : "beta";
      const other = index === 0 ? "beta" : "alpha";
      let cursor = 0;
      let eventCount = 0;
      let logs = 0;
      await waitFor("terminal event batch", async () => {
        aborter.signal.throwIfAborted();
        const batch = await session.adapter.readEvents(session.snapshot, cursor);
        requireCheck(!batch.gap && !JSON.stringify(batch.events).includes(synthetic));
        cursor = batch.next;
        eventCount += batch.events.length;
        logs += batch.events.filter(event => event.kind === "log").length;
        return batch.done;
      }, Math.max(60, timeoutSec) * 1000);
      requireCheck((await session.adapter.inspect(session.snapshot)).outcome === "succeeded", "EDIT_OUTCOME");
      const changed = await git(session.worktree, "diff", "--no-ext-diff", "--name-only", "HEAD", "--");
      const diff = await git(session.worktree, "diff", "--no-ext-diff", "--no-color", "HEAD", "--");
      requireCheck(logs > 0, "MISSING_LOG_EVENTS");
      requireCheck(changed === `${target}/check.txt` && await git(session.worktree, "status", "--porcelain") === ` M ${target}/check.txt`, "DIFF_ISOLATION");
      requireCheck(diff.split("\n").includes(`+probe-${target}`) && !diff.includes(synthetic), "DIFF_CONTENT");
      requireCheck(await readFile(join(session.worktree, target, "check.txt"), "utf8") === `probe-${target}\n`);
      requireCheck(await readFile(join(session.worktree, other, "check.txt"), "utf8") === "initial\n");
      await gone(session);
      return { eventCount, changedFiles: 1, diffSha256: createHash("sha256").update(diff).digest("hex") };
    }));
    requireCheck(await git(repo, "status", "--porcelain") === "" && await git(repo, "rev-parse", "HEAD") === baseCommit);
    report.checks.parallelWorktrees = { passed: true, runs: details, mainUnchanged: true };
    stage = "cancel";
    const cancelled = await start("cancel", "alpha", true);
    requireCheck((await cancelled.adapter.cancel(cancelled.snapshot)).outcome === "cancelled");
    await gone(cancelled);
    report.checks.cancel = { passed: true, processGroup: "ESRCH", observedProcesses: cancelled.pids.length };
    stage = "timeout";
    const timedOut = await start("timeout", "beta", true);
    const branch = await git(timedOut.worktree, "symbolic-ref", "HEAD");
    await waitFor("guardian timeout", async () => {
      aborter.signal.throwIfAborted();
      const state = await timedOut.adapter.inspect(timedOut.snapshot);
      if (state.status === "running") return false;
      requireCheck(state.status === "stopped" && state.outcome === "timed_out");
      return true;
    }, timeoutSec * 1000 + 12_000);
    await gone(timedOut);
    requireCheck(branch.startsWith("refs/heads/enoia/") && await git(repo, "show-ref", "--verify", "--hash", branch) === baseCommit);
    report.checks.timeout = { passed: true, processGroup: "ESRCH", observedProcesses: timedOut.pids.length, branchRetained: true };
    report.checks.credentialIsolation = { passed: true, sessions: sessions.length, observedAgentCommands: executable === "fixture" ? 0 : 2 };
    report.retainedByRequest = Boolean(output);
    report.ok = true;
    return true;
  } finally {
    delete process.env.ENOIA_PROBE_SYNTHETIC_GITHUB_TOKEN;
    await Promise.allSettled(sessions.map(({ adapter, snapshot }) => adapter.cancel(snapshot)));
    if (!output) await rm(directory, { recursive: true, force: true });
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => aborter.abort());
try {
  if (await main()) console.log(JSON.stringify(report));
} catch (error) {
  report.ok = false;
  console.log(JSON.stringify({ ...report, failedAt: stage, code: aborter.signal.aborted ? "INTERRUPTED" : error instanceof ProbeCheckError ? error.message : "PROBE_CHECK_FAILED" }));
  process.exitCode = 1;
}
