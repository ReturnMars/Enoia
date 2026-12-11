import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

let cwd, sessionId, fixtureRoot;
const send = body => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const output = text => send({ method: "session/update", params: { sessionId,
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const fenced = (tag, data) => `\`\`\`${tag}\n${JSON.stringify(data)}\n\`\`\``;
const p0 = { location: "candidate.txt:1", scenario: "fixture regression", impact: "incorrect result", evidence: "pinned diff observed" };

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (method === "session/new") {
    assert.equal(sessionId, undefined);
    cwd = params.cwd;
    fixtureRoot = dirname(dirname(dirname(dirname(cwd))));
    sessionId = existsSync(join(fixtureRoot, "force-session-collision")) ? "step6-reused-session" : randomUUID();
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, sessionId);
    assert.equal(params.prompt.length, 1);
    const { systemRoleContract, untrustedTaskData } = JSON.parse(params.prompt[0].text);
    const { title, candidate, rework, reworkFeedback } = untrustedTaskData;
    const { role } = systemRoleContract;
    assert.equal(Object.keys(process.env).some(name => /^(?:GH_TOKEN$|GITHUB_TOKEN$|ENOIA_|DATABASE_URL$)/.test(name)), false);
    assert.equal(Object.values(process.env).some(value => value.includes("ghp_step6_fixture_")), false);
    if (role === "developer" || role === "architect") {
      if (title === "crash") {
        output("crash fixture waiting");
        await delay(60_000);
      }
      if (rework) assert.deepEqual(rework.p0, [p0]);
      const noChanges = (title === "zero-commit-rework" && rework) ||
        (title === "human-rejected-rework" && existsSync(join(fixtureRoot, "skip-human-rework-changes")));
      if (reworkFeedback && title === "step7-lifecycle") {
        assert.equal(reworkFeedback.source, "human_rejection");
        assert.equal(reworkFeedback.reason, "Leader: fix the fixture regression.");
        assert.equal(reworkFeedback.summary, reworkFeedback.reason);
        assert.ok(reworkFeedback.candidateId && reworkFeedback.decisionId && reworkFeedback.rejectedBy);
        assert.deepEqual(reworkFeedback.p0, []);
      }
      if (!noChanges) writeFileSync(join(cwd, "candidate.txt"), `${title} candidate ${sessionId}${reworkFeedback ? " fixed from human feedback" : ""}\n`);
      output(title === "step7-lifecycle" ? "STEP7_RAW_OUTPUT_SENTINEL" : "Candidate is ready for independent review.");
    } else {
      assert.ok(systemRoleContract.text.includes(role === "reviewer" ? "enoia-review-json" : "enoia-qa-json"));
      assert.equal(git("rev-parse", "HEAD"), candidate.candidateCommit);
      assert.equal(git("branch", "--show-current"), "");
      const base = git("rev-list", "--max-parents=0", "HEAD");
      assert.match(git("diff", `${base}..HEAD`, "--", "candidate.txt"), /candidate/);
      if (title === "heterogeneous" || title === "manual") {
        output("Verified pinned candidate; awaiting fixture release.\n");
        const gate = join(fixtureRoot, `release-${title}`);
        const deadline = Date.now() + 15_000;
        while (!existsSync(gate) && Date.now() < deadline) await delay(25);
        assert.ok(existsSync(gate), `Gate not released for ${basename(cwd)}`);
      }
      if (role === "qa") {
        const check = name => ({ name, passed: true, detail: "Verified from pinned diff" });
        output(fenced("enoia-qa-json", { verdict: "pass", summary: "QA verified pinned candidate", positiveChecks: [check("baseline")],
          negativeChecks: [check("missing input"), check("invalid input")], evidence: ["candidate.txt"] }));
      } else if (title === "missing") output("Looks good, but no structured report.");
      else if (title === "malformed") output("```enoia-review-json\n{bad\n```");
      else if (title === "contradiction") output(fenced("enoia-review-json", { verdict: "approve", summary: "Contradictory", p0: [p0], p1: [], p2: [] }));
      else if (["p0", "zero-commit-rework", "historical-session"].includes(title))
        output(fenced("enoia-review-json", { verdict: "request_changes", summary: "P0", p0: [p0], p1: [], p2: [] }));
      else output(fenced("enoia-review-json", { verdict: "approve", summary: "Checked detached candidate diff", p0: [], p1: [], p2: [] }));
    }
    send({ id, result: { stopReason: "end_turn" } });
  } else if (method === "session/load" || method === "session/resume") throw new Error("Codeg attempted to reuse a fixture session");
  else if (id !== undefined) send({ id, error: { code: -32601, message: "Unsupported fixture method" } });
}
