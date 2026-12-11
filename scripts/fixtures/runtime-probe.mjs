import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, symlink } from "node:fs/promises";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { isPid, present, waitFor } from "../local-processes.mjs";

export const binary = fileURLToPath(new URL("../../apps/runtime-core/target/debug/codeg-server", import.meta.url));
export const agent = "custom:enoia-step1-probe";

export async function setupProbe(directory) {
  const bin = join(directory, "bin");
  const home = join(directory, "home");
  const worktree = join(directory, "worktree");
  await Promise.all([mkdir(bin, { recursive: true }), mkdir(home), mkdir(worktree)]);
  await symlink(process.execPath, join(bin, "enoia-step1-node"));
  return { directory, home, worktree, path: `${bin}${delimiter}/usr/bin${delimiter}/bin` };
}

export async function registerMock(post, marker) {
  await post("acp_save_custom_agent", { params: {
    registryId: agent.split(":")[1], name: "Enoia Step 1 fixture", distributionKind: "npx",
    spec: { npx: { package: "enoia-step1-probe", cmd: "enoia-step1-node", args: [
      fileURLToPath(new URL("mock-acp-agent.mjs", import.meta.url)), marker,
    ] } }, supportsMcp: false,
  } });
}

export async function markerAt(path, pgid, managed = false) {
  const marker = await waitFor("ACP prompt PID marker", async () => {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  });
  assert.equal(marker.pgid, pgid, "Agent is in the managed process group");
  assert.equal(marker.descendantPgid, pgid, "Agent's child is in the same process group");
  fixturePids(marker);
  assert.notEqual(marker.agentPid, marker.grandchildPid);
  assert.deepEqual(liveness(marker), [true, true]);
  assert.deepEqual(marker.agentControlKeys, [], "Agent must not inherit Codeg control environment");
  assert.deepEqual(marker.descendantControlKeys, [], "Agent child must not inherit Codeg control environment");
  if (managed) {
    assert.equal(marker.agentInheritedDiscovery, false, "managed Agent must not inherit the CLI discovery path");
    assert.equal(marker.descendantInheritedDiscovery, false, "managed Agent child must not inherit the CLI discovery path");
  }
  return marker;
}

export function fixturePids({ agentPid, grandchildPid }) {
  const pids = [agentPid, grandchildPid];
  assert.ok(pids.every(isPid), "Invalid PID in ACP fixture marker");
  return pids;
}

export function liveness(marker) {
  return fixturePids(marker).map(present);
}

export function report(layer, scenario, marker, result = {}) {
  const [agentPresent, grandchildPresent] = marker ? liveness(marker) : [null, null];
  console.log(JSON.stringify({ layer, scenario, ...result, ...marker, agentPresent, grandchildPresent }));
}

export function snapshot(timeoutSec = 60) {
  return { runId: randomUUID(), fence: 1, repoId: "probe", role: "qa", baseCommit: "probe",
    allowedPathsHint: [], promptBundle: "Deterministic ACP process supervision probe", timeoutSec };
}
