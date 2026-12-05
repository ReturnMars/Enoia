import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveRepositoryRoot } from "../src/index.ts";

test("resolves an allowlisted repository but rejects a symlink to a sibling directory", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "orbyt-path-"));
  context.after(() => rm(scratch, { force: true, recursive: true }));
  const allowedRoot = join(scratch, "allowed");
  const repo = join(allowedRoot, "repo");
  const sibling = join(scratch, "allowed-sibling");
  const escape = join(allowedRoot, "escape");
  await mkdir(repo, { recursive: true });
  await mkdir(sibling);
  await symlink(sibling, escape, "dir");
  const config = {
    nodeId: "node-1", controlPlaneUrl: new URL("wss://example.test"), maxConcurrency: 1,
    repositories: new Map([["repo", { root: repo, allowedRoot }], ["escape", { root: escape, allowedRoot }]]),
  };

  assert.equal(await resolveRepositoryRoot(config, "repo"), await realpath(repo));
  await assert.rejects(resolveRepositoryRoot(config, "escape"), /outside/);
  await assert.rejects(resolveRepositoryRoot(config, "unknown"), /not mapped/);
});
