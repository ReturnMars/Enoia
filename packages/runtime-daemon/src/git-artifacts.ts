import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { limitDiffData, limitTestResultData, type DiffData, type RunSnapshot, type TerminalOutcome } from "@orbyt/protocol";

const execute = promisify(execFile);
export const maxBundleBytes = 16 * 1024 * 1024;
export const fullCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const safeEnvironmentName = /^(?:LANG|LC_[A-Z_]+|TZ|TERM|CI|NO_COLOR)$/;

export function agentEnvironment(names: readonly string[] = [], source = process.env): Record<string, string> {
  return Object.fromEntries(names.flatMap(name => {
    if (!safeEnvironmentName.test(name)) return [];
    const value = source[name];
    return value === undefined ? [] : [[name, value]];
  }));
}

export function validateAgentPath(path: string) {
  if (!path.split(":").every(part => isAbsolute(part) && !/[\p{Cc}]/u.test(part))) throw new Error("Agent PATH requires absolute directories");
  return path;
}

export function isolatedGit(cwd: string, path: string, extra: NodeJS.ProcessEnv = {}) {
  return (args: string[], maxBuffer = 8 * 1024 * 1024) => execute("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false",
    "-c", "credential.helper=", "-c", "commit.gpgSign=false", "-c", "maintenance.auto=false",
    "-c", "gc.auto=0", "-c", "core.attributesFile=/dev/null", ...args,
  ], { cwd, env: { PATH: path, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_ATTR_NOSYSTEM: "1", ...extra }, timeout: 20_000, maxBuffer });
}

export interface RunWorkspace { readonly root: string; readonly directory: string; readonly branchName: string }

export async function collectGitArtifacts(workspace: RunWorkspace, snapshot: RunSnapshot, outcome: TerminalOutcome, path: string) {
  const { root, directory, branchName } = workspace;
  const baseCommit = snapshot.baseCommit.toLowerCase();
  const ref = `refs/heads/${branchName}`;
  const original = isolatedGit(root, path);
  const headCommit = (await original(["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
  if (!fullCommit.test(headCommit)) throw new Error("Invalid worktree head");
  const candidate = outcome === "succeeded" && snapshot.role !== "reviewer";
  if (candidate) {
    if ((await original(["symbolic-ref", "HEAD"])).stdout.trim() !== ref) throw new Error("Run switched off its worktree branch");
    await original(["merge-base", "--is-ancestor", baseCommit, headCommit]);
  }
  const objectDir = resolve(root, (await original(["rev-parse", "--git-path", "objects"])).stdout.trim());
  if (await realpath(objectDir) !== objectDir) throw new Error("Worktree object store must not traverse symlinks");
  const scratch = await mkdtemp(join(directory, "artifacts-"));
  try {
    await isolatedGit(scratch, path)(["init", "--bare", "--template=", `--object-format=${baseCommit.length === 40 ? "sha1" : "sha256"}`]);
    const git = isolatedGit(root, path, { GIT_DIR: scratch, GIT_WORK_TREE: root, GIT_OBJECT_DIRECTORY: objectDir,
      GIT_AUTHOR_NAME: "Orbyt", GIT_AUTHOR_EMAIL: "runtime@orbyt.invalid", GIT_COMMITTER_NAME: "Orbyt", GIT_COMMITTER_EMAIL: "runtime@orbyt.invalid" });
    await git(["read-tree", headCommit]);
    await git(["add", "-A", "--", "."]);
    const tree = (await git(["write-tree"])).stdout.trim();
    const oldTree = (await git(["rev-parse", `${headCommit}^{tree}`])).stdout.trim();
    let finalHead = headCommit;
    if (candidate && tree !== oldTree) {
      finalHead = (await git(["commit-tree", tree, "-p", headCommit, "-m", `Orbyt candidate: ${branchName}`])).stdout.trim();
      await original(["update-ref", ref, finalHead, headCommit]);
      await original(["read-tree", finalHead]);
    }
    const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];
    const { stdout: status } = await git([...diffArgs, "--name-status", "-z", baseCommit, tree, "--"]);
    const { stdout: numstat } = await git([...diffArgs, "--numstat", "-z", baseCommit, tree, "--"]);
    const entries = status.split("\0");
    const statuses = new Map<string, string>();
    for (let index = 0; index + 1 < entries.length - 1; index += 2) statuses.set(entries[index + 1]!, entries[index]!);
    const files: DiffData["files"] = numstat.split("\0").filter(Boolean).map(entry => {
      const match = /^([\d-]+)\t([\d-]+)\t([\s\S]+)$/.exec(entry);
      if (!match) throw new Error("Invalid git numstat");
      const [, added, deleted, file] = match;
      return { path: file!, status: statuses.get(file!) ?? "M", additions: added === "-" ? 0 : Number(added), deletions: deleted === "-" ? 0 : Number(deleted) };
    });
    let patchTruncated = false;
    const patch = await git([...diffArgs, "--patch", baseCommit, tree, "--"], 96 * 1024).then(result => result.stdout, (error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
        "stdout" in error && typeof error.stdout === "string") { patchTruncated = true; return error.stdout; }
      throw error;
    });
    const diffSummary = limitDiffData({ baseCommit, headCommit: finalHead, branchName, files, totalFiles: files.length,
      totalAdditions: files.reduce((total, file) => total + file.additions, 0), totalDeletions: files.reduce((total, file) => total + file.deletions, 0),
      patchSummary: patch, patchTruncated }, [root, directory, objectDir]);
    const hasCommits = candidate && finalHead !== baseCommit;
    let bundle: Buffer | undefined;
    let bundleError = false;
    if (snapshot.deliveryEnabled && hasCommits) {
      const file = join(scratch, "delivery.bundle");
      try {
        await git(["update-ref", ref, finalHead]);
        await git(["bundle", "create", file, `${baseCommit}..${ref}`]);
        if ((await lstat(file)).size > maxBundleBytes) throw new Error("Bundle too large");
        bundle = await readFile(file);
      } catch { bundleError = true; }
    }
    return { branchName, headCommit: finalHead, hasCommits, diffSummary, bundle, bundleError };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function bundleDigest(bundle: Uint8Array) {
  return createHash("sha256").update(bundle).digest("hex");
}

export async function runWorkspaceTest(workspace: RunWorkspace, command: string, path: string, environment: Record<string, string>, timeoutSec: number) {
  const home = await mkdtemp(join(workspace.directory, "test-home-"));
  await mkdir(join(home, "tmp"), { mode: 0o700 });
  try {
    const started = Date.now();
    const child = spawn("/bin/sh", ["-c", command], { cwd: workspace.root, detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...environment, PATH: path, HOME: home, TMPDIR: join(home, "tmp"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null", GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "" } });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let outputTruncated = false;
    const collect = (chunk: Buffer) => {
      const keep = chunk.subarray(0, Math.max(0, 96 * 1024 - bytes));
      if (keep.length) { chunks.push(keep); bytes += keep.length; }
      outputTruncated ||= keep.length < chunk.length;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const exitCode = await new Promise<number | null>((resolveExit, reject) => {
        const killGroup = () => {
          if (!child.pid) return;
          try { process.kill(-child.pid, "SIGKILL"); }
          catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ESRCH") return;
            reject(error);
            child.stdout.destroy();
            child.stderr.destroy();
          }
        };
        timer = setTimeout(() => {
          outputTruncated = true;
          killGroup();
          child.stdout.destroy();
          child.stderr.destroy();
        }, Math.min(timeoutSec, 120) * 1000);
        child.once("error", reject);
        child.once("exit", killGroup);
        child.once("close", resolveExit);
      });
      return limitTestResultData({ command, exitCode, passed: exitCode === 0, durationMs: Date.now() - started,
        outputSummary: Buffer.concat(chunks).toString("utf8"), outputTruncated }, [workspace.root, workspace.directory, home]);
    } finally { clearTimeout(timer); }
  } finally { await rm(home, { recursive: true, force: true }); }
}
