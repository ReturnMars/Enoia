import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RunSnapshot } from "@orbyt/protocol";

const execute = promisify(execFile);

export async function createRunWorktree(root: string, worktreeDirectory: string, snapshot: RunSnapshot) {
  const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const git = (args: string[]) => execute("git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args],
    { env, timeout: 20_000 });
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(snapshot.baseCommit)) throw new Error("Expected a full base commit hash");
  const topLevel = await git(["rev-parse", "--show-toplevel"]);
  if (await realpath(topLevel.stdout.trimEnd()) !== await realpath(root)) throw new Error("Repository mapping must point to the Git root");
  const { stdout } = await git(["rev-parse", "--verify", "--end-of-options", `${snapshot.baseCommit}^{commit}`]);
  if (stdout.trim() !== snapshot.baseCommit.toLowerCase()) throw new Error("Base hash must name a commit");
  await mkdir(worktreeDirectory, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(worktreeDirectory, "run-"));
  const branch = `orbyt/${createHash("sha256").update(snapshot.runId).digest("hex").slice(0, 24)}-${snapshot.fence}`;
  const worktree = join(directory, "worktree");
  await git(["worktree", "add", "-b", branch, worktree, stdout.trim()]);
  return worktree;
}
