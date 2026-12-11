import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";

const forbidden = /^(?:ENOIA_|KANEO_|DATABASE_URL$|GITHUB_TOKEN$|GH_TOKEN$|GIT_ASKPASS$|SSH_AUTH_SOCK$|CODEG_)/;
const inherited = () => [...Object.keys(process.env).filter(key => forbidden.test(key) && !["CODEG_CLI", "CODEG_CLI_CALLER"].includes(key)),
  ...(Object.values(process.env).some(value => value.includes("ghp_step4_fixture_")) ? ["fixture-secret"] : [])];
if (process.argv[2] === "test-env") {
  const marker = JSON.parse(readFileSync(join(process.cwd(), process.argv[3], "proof.json"), "utf8"));
  const clean = !inherited().length && !marker.inherited.length;
  process.stdout.write(`fixture-tests: clean=${clean}, cwd=${process.cwd()}\n`);
  process.exitCode = clean ? 0 : 1;
} else if (process.argv[2] === "child") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 60_000);
  process.send(inherited(), () => process.disconnect());
} else {
  let cwd, sessionId;
  const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  const update = value => send({ method: "session/update", params: { sessionId, update: value } });
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (method === "session/new") {
      cwd = params.cwd;
      sessionId = randomUUID();
      send({ id, result: { sessionId } });
    } else if (method === "session/prompt") {
      const text = params.prompt.find(block => block.type === "text").text;
      const { systemRoleContract, repositoryContext, untrustedTaskData } = JSON.parse(text);
      if (systemRoleContract.role === "reviewer") {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: '```enoia-review-json\n{"verdict":"approve","summary":"Fixture approval","p0":[],"p1":[],"p2":[]}\n```' } });
        send({ id, result: { stopReason: "end_turn" } });
        continue;
      }
      const target = untrustedTaskData.title;
      if (!["alpha", "beta", "hold", "review", "cancel", "fail"].includes(target)) throw new Error("Unexpected fixture task");
      const child = spawn(process.execPath, [import.meta.filename, "child"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
      const [childInherited] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
      const marker = { pids: [process.pid, child.pid], cwd, inherited: [...new Set([...inherited(), ...childInherited])],
        hasRole: Boolean(systemRoleContract?.text && systemRoleContract?.skillVersion), hasPinnedAgents: repositoryContext?.excerpt.includes("committed fixture instructions") ?? false };
      const proof = join(cwd, target, "proof.json");
      writeFileSync(`${proof}.tmp`, JSON.stringify(marker));
      renameSync(`${proof}.tmp`, proof);
      rmFixtureProofFromIndex(cwd, target);
      if (untrustedTaskData.description === "Concurrent fixture") {
        const deadline = Date.now() + 20_000;
        while (!existsSync(join(cwd, target, "release.fixture"))) {
          if (Date.now() >= deadline) throw new Error("Concurrent fixture did not release both worktrees");
          await wait(25);
        }
      }
      update({ sessionUpdate: "plan", entries: [{ content: `edit ${target}`, priority: "medium", status: "in_progress" }] });
      update({ sessionUpdate: "tool_call", toolCallId: `tool-${target}`, title: "Fixture tool", kind: "edit", status: "in_progress" });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Fixture ${target} /private/enoia-host-path ghp_step4_fixture_log_example` } });
      if (target !== "review") writeFileSync(join(cwd, target, "check.txt"), `step4-${target}\n`);
      update({ sessionUpdate: "tool_call_update", toolCallId: `tool-${target}`, status: "completed" });
      if (target === "hold" || target === "cancel") continue;
      if (target === "fail") send({ id, error: { code: -32603, message: "Fixture forced failure" } });
      else send({ id, result: { stopReason: "end_turn" } });
    } else if (id !== undefined) send({ id, error: { code: -32601, message: "Unsupported fixture method" } });
  }
}

function rmFixtureProofFromIndex(cwd, target) {
  if (!readFileSync(join(cwd, ".gitignore"), "utf8").split("\n").includes("proof.json")) throw new Error(`Missing ignore rule for ${target}`);
}
