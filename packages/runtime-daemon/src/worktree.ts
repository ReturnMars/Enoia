import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { RunSnapshot } from "@orbyt/protocol";
import { fullCommit, isolatedGit, type RunWorkspace } from "./git-artifacts.ts";

export function runBranchName(snapshot: Pick<RunSnapshot, "taskKey" | "runId" | "fence">) {
  const taskKey = snapshot.taskKey?.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 52).replace(/^-+|-+$/g, "");
  return `orbyt/${taskKey ? `${taskKey}-` : ""}${createHash("sha256").update(snapshot.runId).digest("hex").slice(0, 24)}-${snapshot.fence}`;
}

export async function prepareRunWorktree(root: string, worktreeDirectory: string, snapshot: RunSnapshot, path: string): Promise<RunWorkspace> {
  const git = isolatedGit(root, path);
  if (!fullCommit.test(snapshot.baseCommit.toLowerCase())) throw new Error("Expected a full base commit hash");
  const topLevel = await git(["rev-parse", "--show-toplevel"]);
  if (await realpath(topLevel.stdout.trimEnd()) !== await realpath(root)) throw new Error("Repository mapping must point to the Git root");
  const { stdout } = await git(["rev-parse", "--verify", "--end-of-options", `${snapshot.baseCommit}^{commit}`]);
  if (stdout.trim() !== snapshot.baseCommit.toLowerCase()) throw new Error("Base hash must name a commit");
  await mkdir(worktreeDirectory, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(await realpath(worktreeDirectory), "run-"));
  const branchName = runBranchName(snapshot);
  const worktree = join(directory, "worktree");
  if (branchName === snapshot.baseBranch) throw new Error("Run branch must differ from the base branch");
  await git(["worktree", "add", "-b", branchName, worktree, stdout.trim()]);
  return { root: worktree, directory, branchName };
}

export async function createRunWorktree(root: string, worktreeDirectory: string, snapshot: RunSnapshot, path = process.env.PATH ?? "/usr/bin:/bin") {
  return (await prepareRunWorktree(root, worktreeDirectory, snapshot, path)).root;
}
