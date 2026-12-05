import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveRepositoryRoot } from "../src/index.ts";
import { createRunWorktree } from "../src/worktree.ts";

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
  const alias = join(scratch, "alias");
  await symlink(allowedRoot, alias, "dir");
  const file = join(allowedRoot, "file");
  await writeFile(file, "not a directory");
  const config = {
    nodeId: "node-1", controlPlaneUrl: new URL("wss://example.test"), maxConcurrency: 1,
    repositories: new Map([["repo", { root: repo, allowedRoot: alias }], ["escape", { root: escape, allowedRoot }],
      ["traversal", { root: `${repo}/../../allowed-sibling`, allowedRoot }], ["file", { root: file, allowedRoot }]]),
  };

  assert.equal(await resolveRepositoryRoot(config, "repo"), await realpath(repo));
  await assert.rejects(resolveRepositoryRoot(config, "escape"), { code: "REPO_PATH_OUTSIDE_WHITELIST" });
  await assert.rejects(resolveRepositoryRoot(config, "traversal"), { code: "REPO_PATH_OUTSIDE_WHITELIST" });
  await assert.rejects(resolveRepositoryRoot(config, "unknown"), { code: "REPO_NOT_MAPPED" });
  await assert.rejects(resolveRepositoryRoot(config, "file"), { code: "REPO_NOT_MAPPED" });
});

test("creates independent worktrees at the exact base commit without changing the main checkout", async context => {
  const scratch = await mkdtemp(join(tmpdir(), "orbyt-worktree-"));
  context.after(() => rm(scratch, { force: true, recursive: true }));
  const repo = join(scratch, "repo");
  await mkdir(repo);
  const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
  git(repo, "init", "-b", "main");
  const commit = (message: string) => git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-m", message);
  commit("base");
  const baseCommit = git(repo, "rev-parse", "HEAD");
  commit("later");
  const snapshot = { runId: "run-a", fence: 1, taskId: "task", projectId: "project", role: "developer", repoId: "repo",
    baseCommit, promptBundle: "test", allowedPathsHint: [], timeoutSec: 30 } as const;
  const directory = join(scratch, "worktrees");
  const first = await createRunWorktree(repo, directory, snapshot);
  const second = await createRunWorktree(repo, directory, { ...snapshot, runId: "run-b" });
  assert.equal(git(first, "rev-parse", "HEAD"), baseCommit);
  assert.equal(git(second, "rev-parse", "HEAD"), baseCommit);
  assert.notEqual(git(first, "branch", "--show-current"), git(second, "branch", "--show-current"));
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.equal(git(repo, "status", "--porcelain"), "");
  await assert.rejects(createRunWorktree(repo, directory, { ...snapshot, baseCommit: "HEAD" }), /full base commit/);
  const nested = join(repo, "nested");
  await mkdir(nested);
  await assert.rejects(createRunWorktree(nested, directory, snapshot), /Git root/);
});
