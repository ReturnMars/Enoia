import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunSnapshot } from "@orbyt/protocol";
import { fullCommit, isolatedGit, type RunWorkspace } from "./git-artifacts.ts";

export const MAX_CANDIDATE_BUNDLE_BYTES = 16 * 1024 * 1024;
export class CandidateCommitUnavailable extends Error {}

export function runBranchName(snapshot: Pick<RunSnapshot, "taskKey" | "runId" | "fence">) {
  const taskKey = snapshot.taskKey?.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 52).replace(/^-+|-+$/g, "");
  return `orbyt/${taskKey ? `${taskKey}-` : ""}${createHash("sha256").update(snapshot.runId).digest("hex").slice(0, 24)}-${snapshot.fence}`;
}

export async function prepareRunWorktree(root: string, worktreeDirectory: string, snapshot: RunSnapshot, path: string,
  fetchCandidate?: () => Promise<Uint8Array>): Promise<RunWorkspace> {
  if (snapshot.candidateCommit) {
    try { return await prepareCandidateWorktree(root, worktreeDirectory, snapshot, snapshot.candidateCommit, path, fetchCandidate); }
    catch { throw new CandidateCommitUnavailable("Candidate commit is not available"); }
  }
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

async function prepareCandidateWorktree(root: string, directory: string, snapshot: RunSnapshot, commit: string, path: string,
  fetchCandidate?: () => Promise<Uint8Array>): Promise<RunWorkspace> {
  if ((snapshot.role !== "reviewer" && snapshot.role !== "qa") || !/^[a-f0-9]{40}$/i.test(commit) || !fullCommit.test(snapshot.baseCommit.toLowerCase()))
    throw new Error("Invalid review checkout");
  if (commit.toLowerCase() === snapshot.baseCommit.toLowerCase()) throw new Error("Candidate equals its base commit");
  commit = commit.toLowerCase();
  const baseCommit = snapshot.baseCommit.toLowerCase();
  const git = isolatedGit(root, path);
  if (await realpath((await git(["rev-parse", "--show-toplevel"])).stdout.trimEnd()) !== await realpath(root)) throw new Error("Invalid repository root");
  const resolveCommit = (sha: string) => git(["rev-parse", "--verify", "--end-of-options", `${sha}^{commit}`])
    .then(result => result.stdout.trim() === sha.toLowerCase(), () => false);
  if (!await resolveCommit(baseCommit)) throw new Error("Base unavailable");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(await realpath(directory), "review-"));
  const worktree = join(scratch, "worktree");
  const bundlePath = join(scratch, "candidate.bundle");
  let attached = false;
  try {
    if (!await resolveCommit(commit)) {
      if (!fetchCandidate || !snapshot.candidateBundleSha256) throw new Error("Candidate missing locally");
      const bytes = await fetchCandidate();
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_CANDIDATE_BUNDLE_BYTES ||
        createHash("sha256").update(bytes).digest("hex") !== snapshot.candidateBundleSha256.toLowerCase()) throw new Error("Candidate bundle digest mismatch");
      await writeFile(bundlePath, bytes, { flag: "wx", mode: 0o600 });
      await git(["bundle", "verify", bundlePath]);
      const heads = (await git(["bundle", "list-heads", bundlePath])).stdout.trim().split("\n");
      if (heads.length !== 1 || heads[0]?.split(" ")[0] !== commit.toLowerCase()) throw new Error("Candidate bundle head mismatch");
      await git(["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "bundle", "unbundle", bundlePath]);
      if (!await resolveCommit(commit)) throw new Error("Candidate commit unresolved");
      await rm(bundlePath);
    }
    await git(["merge-base", "--is-ancestor", baseCommit, commit]);
    await git(["worktree", "add", "--detach", worktree, commit]);
    attached = true;
    const head = await isolatedGit(worktree, path)(["rev-parse", "--verify", "HEAD^{commit}"]);
    if (head.stdout.trim() !== commit) throw new Error("Candidate checkout HEAD mismatch");
    await checkoutPermissions(worktree, true);
    return { root: worktree, directory: scratch, branchName: "HEAD" };
  } catch (error) {
    if (attached) await removeCandidateWorktree({ root: worktree, directory: scratch, branchName: "HEAD" }, path);
    else await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

async function checkoutPermissions(root: string, readOnly: boolean) {
  if (!readOnly) await chmod(root, 0o700);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const filename = join(root, entry.name);
    if (entry.isDirectory()) await checkoutPermissions(filename, readOnly);
    else if (readOnly && entry.isFile()) await chmod(filename, (await lstat(filename)).mode & 0o111 ? 0o500 : 0o400);
  }
  if (readOnly) await chmod(root, 0o500);
}

export async function removeCandidateWorktree(workspace: RunWorkspace, path: string) {
  try {
    await checkoutPermissions(workspace.root, false);
    await isolatedGit(workspace.root, path)(["worktree", "remove", "--force", workspace.root]);
  } finally {
    await rm(workspace.directory, { recursive: true, force: true });
  }
}

export async function createRunWorktree(root: string, worktreeDirectory: string, snapshot: RunSnapshot, path = process.env.PATH ?? "/usr/bin:/bin") {
  return (await prepareRunWorktree(root, worktreeDirectory, snapshot, path)).root;
}
