import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { RunSnapshot } from "@orbyt/protocol";
import { CandidateCommitUnavailable, prepareRunWorktree, removeCandidateWorktree } from "../src/worktree.ts";

test("candidate checkout rejects identical SHAs and verifies HEAD before returning a private read-only tree", async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "orbyt-review-worktree-test-")));
  const worktrees = join(scratch, "trees");
  const bin = join(scratch, "bin");
  const path = process.env.PATH ?? "/usr/bin:/bin";
  const env = { PATH: path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  const git = (cwd: string, ...args: string[]) => execFileSync(gitPath, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git(scratch, "init", "--template=", "-b", "main");
    git(scratch, "commit", "--allow-empty", "-m", "base");
    const baseCommit = git(scratch, "rev-parse", "HEAD");
    await writeFile(join(scratch, "candidate.txt"), "candidate\n");
    git(scratch, "add", "candidate.txt");
    git(scratch, "commit", "-m", "candidate");
    const candidateCommit = git(scratch, "rev-parse", "HEAD");
    const snapshot: RunSnapshot = { runId: "run", taskId: "task", projectId: "project", repoId: "repo", fence: 1, role: "reviewer",
      timeoutSec: 30, baseCommit, candidateCommit, permissionMode: "reads", promptBundle: "review", allowedPathsHint: [] };
    await assert.rejects(prepareRunWorktree(scratch, worktrees, { ...snapshot, candidateCommit: baseCommit.toUpperCase() }, path), CandidateCommitUnavailable);
    const workspace = await prepareRunWorktree(scratch, worktrees, { ...snapshot, candidateCommit: candidateCommit.toUpperCase() }, path);
    assert.equal(git(workspace.root, "rev-parse", "--verify", "HEAD^{commit}"), candidateCommit);
    assert.equal(git(workspace.root, "branch", "--show-current"), "");
    assert.equal((await stat(workspace.root)).mode & 0o777, 0o500);
    assert.equal((await stat(join(workspace.root, "candidate.txt"))).mode & 0o777, 0o400);
    await assert.rejects(removeCandidateWorktree(workspace, bin));
    assert.deepEqual(await readdir(worktrees), []);
    await mkdir(bin);
    await writeFile(join(bin, "git"), `#!/bin/sh\ncase "$*" in\n  *' rev-parse --verify HEAD^{commit}') printf '%s\\n' '${baseCommit}'; exit 0;;\nesac\nexec '${gitPath}' "$@"\n`, { mode: 0o700 });
    await assert.rejects(prepareRunWorktree(scratch, worktrees, snapshot, `${bin}:${path}`), CandidateCommitUnavailable);
    assert.deepEqual(await readdir(worktrees), []);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
