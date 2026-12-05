import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { RepositoryIndexSnapshot } from "./chat-core";
import { ChatRouteError } from "./chat-access";

const gitExec = promisify(execFile);
const fullCommit = /^(?:[\da-f]{40}|[\da-f]{64})$/i;
const allowedPath = /^(?:AGENTS\.md|skills\/[\w.-]+\/SKILL\.md)$/;

export function safeSummary(value: string, limit: number) {
  return value
    .replace(
      /\b(?:sk-[\w-]{8,}|(?:bearer|api[_ -]?key|token|secret|password)\s*(?:[:=]\s*|\s+)["']?[^\s"',;]+)/gi,
      "[REDACTED]",
    )
    .slice(0, limit);
}

async function git(root: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await gitExec(
    "git",
    ["--no-optional-locks", "-C", root, ...args],
    { timeout: 3_000, maxBuffer: 128 * 1024, signal },
  );
  return stdout;
}

async function checkout(repoId: string) {
  const configured = process.env.ORBYT_CHAT_REPO_ROOT;
  if (
    repoId !== process.env.ORBYT_CHAT_REPO_ID ||
    !configured ||
    !isAbsolute(configured)
  )
    return null;
  const root = await realpath(configured);
  if (
    (await git(root, ["rev-parse", "--show-toplevel"]).then((result) =>
      result.trim(),
    )) !== root
  )
    return null;
  return root;
}

export async function resolveBoundCommit(repoId: string, baseBranch: string) {
  if (
    !baseBranch ||
    baseBranch === "@" ||
    baseBranch.startsWith("-") ||
    baseBranch.endsWith(".") ||
    /[\x00-\x20\x7f~^:?*\[\\]|\.\.|@\{/.test(baseBranch) ||
    baseBranch
      .split("/")
      .some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
  )
    throw new ChatRouteError(
      409,
      "INVALID_STATE",
      "The bound base branch is not a valid branch name.",
    );
  try {
    const root = await checkout(repoId);
    if (root) {
      const commit = (
        await git(root, [
          "show-ref",
          "--verify",
          "--hash",
          "--",
          `refs/heads/${baseBranch}`,
        ])
      ).trim();
      if (fullCommit.test(commit)) return commit;
    }
  } catch {
    throw new ChatRouteError(
      409,
      "INVALID_STATE",
      "The bound repository revision could not be resolved.",
    );
  }
  throw new ChatRouteError(
    409,
    "INVALID_STATE",
    "Bind a checkout with the configured base branch before dispatching from chat.",
  );
}

export async function repositoryEntries(
  repoId: string,
  signal?: AbortSignal,
): Promise<RepositoryIndexSnapshot["entries"]> {
  const root = await checkout(repoId).catch((error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT" &&
      "syscall" in error &&
      error.syscall === "realpath"
    )
      return null;
    throw error;
  });
  if (!root) return [];
  const revision = await git(
    root,
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    signal,
  ).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === 1)
      return null;
    throw error;
  });
  if (revision === null) return [];
  const commit = revision.trim();
  if (!fullCommit.test(commit)) throw new Error("Invalid checkout revision");
  const tree = await git(
    root,
    ["ls-tree", "-rz", "--full-tree", commit, "--", "AGENTS.md", "skills"],
    signal,
  );
  const entries: RepositoryIndexSnapshot["entries"][number][] = [];
  for (const line of tree.split("\0")) {
    if (entries.length >= 25) break;
    const match = /^100(?:644|755) blob ([\da-f]+)\t(.+)$/.exec(line);
    if (
      !match?.[1] ||
      !match[2] ||
      !allowedPath.test(match[2]) ||
      match[2].split("/").some((part) => part === "." || part === "..")
    )
      continue;
    const path = match[2];
    const fullPath = join(root, path);
    if (
      (await realpath(fullPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ELOOP") return null;
        throw error;
      })) !== fullPath
    )
      continue;
    const size = Number(
      (await git(root, ["cat-file", "-s", match[1]], signal)).trim(),
    );
    if (!Number.isSafeInteger(size) || size > 32_768) continue;
    const text = await git(root, ["cat-file", "blob", match[1]], signal);
    entries.push({
      kind: path === "AGENTS.md" ? "agents" : "skill",
      repoId,
      commit,
      path,
      summary: safeSummary(text, 2500),
    });
  }
  return entries;
}
