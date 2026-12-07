import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { assertBaseBranch } from "@orbyt/git-adapter";
import { redactRunEventText, runSnapshotSchema, type RunSnapshot, type RuntimeRole } from "@orbyt/protocol";
import { resolveRoleTemplate, roleSchema, roleToolConstraints } from "@orbyt/workflow-engine";

export const DEFAULT_RUN_TIMEOUT_SEC = 1200;
export type QueuedRunSnapshot = Readonly<Omit<RunSnapshot, "fence">>;
const queuedSnapshotSchema = runSnapshotSchema.omit({ fence: true });
const exec = promisify(execFile);
const builtInSkills = new URL(import.meta.url.endsWith("/run-snapshot.ts") ? "../../../../skills/" : "../../../skills/", import.meta.url);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export interface LocalRunCheckout {
  readonly repoId: string;
  readonly root: string;
  readonly allowedRoot: string;
}

export interface RunSnapshotInput {
  readonly runId: string;
  readonly projectId: string;
  readonly repoId: string;
  readonly baseCommit: string;
  readonly baseBranch: string;
  readonly role: RuntimeRole;
  readonly task: Readonly<{ id: string; projectSlug: string; number: number; title: string; description?: string | null }>;
  readonly agent?: string;
  readonly timeoutSec?: number;
  readonly testCommand?: string;
  readonly allowedPathsHint?: readonly string[];
  readonly deliveryEnabled?: boolean;
  readonly checkout?: LocalRunCheckout;
  readonly template?: ReturnType<typeof resolveRoleTemplate>;
}

export interface RunPromptBundle {
  readonly version: 1;
  readonly systemRoleContract: Readonly<{ role: RuntimeRole; skillVersion: string; text: string }>;
  readonly repositoryContext?: Readonly<{ source: "AGENTS.md"; baseCommit: string; sha256: string; excerpt: string; truncated: boolean }>;
  readonly untrustedTaskData: Readonly<{ taskKey: string; title: string; description: string }>;
}

export function buildRunTaskKey(projectSlug: string, taskNumber: number) {
  if (!Number.isSafeInteger(taskNumber) || taskNumber < 1) throw new Error("Invalid run task number");
  const suffix = `-${taskNumber}`;
  const slug = projectSlug.normalize("NFKD").toLowerCase().replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64 - suffix.length).replace(/-+$/, "");
  return `${slug || "task"}${suffix}`;
}

export async function readRunRoleContract(role: RuntimeRole) {
  if (!roleSchema.safeParse(role).success) throw new Error("Unknown run role");
  const bytes = await readFile(new URL(`${role}/SKILL.md`, builtInSkills));
  const digest = sha256(bytes);
  return Object.freeze({ role, text: bytes.toString("utf8"), skillVersion: `sha256:${digest.slice(0, 16)}`, skillDigest: digest });
}

function missing(error: unknown) {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

async function checkoutRoot(checkout: LocalRunCheckout) {
  if (!isAbsolute(checkout.root) || !isAbsolute(checkout.allowedRoot)) throw new Error("Checkout paths must be absolute");
  const allowedRoot = await realpath(checkout.allowedRoot);
  const requested = resolve(checkout.root);
  const root = await realpath(requested);
  const declaredRoot = resolve(checkout.allowedRoot);
  const fromDeclared = relative(declaredRoot, requested);
  const fromAllowed = relative(allowedRoot, root);
  const isOutside = (path: string) => path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
  if (isOutside(fromDeclared) || isOutside(fromAllowed) || root !== resolve(allowedRoot, fromDeclared)) {
    throw new Error("Checkout escapes the allowed root");
  }
  let candidate = allowedRoot;
  for (const part of [...fromDeclared.split(sep).filter(Boolean), ".git"]) {
    candidate = join(candidate, part);
    if (!(await lstat(candidate)).isDirectory()) throw new Error("Checkout must not traverse symlinks or external Git directories");
  }
  return root;
}

async function readRepositoryContext(checkout: LocalRunCheckout | undefined, repoId: string, baseCommit: string): Promise<RunPromptBundle["repositoryContext"]> {
  if (!checkout || checkout.repoId !== repoId) return undefined;
  const root = await checkoutRoot(checkout).catch(error => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!root) return undefined;
  const gitDir = join(root, ".git");
  for (const part of ["objects", "objects/pack", "objects/info"]) {
    const path = join(gitDir, part);
    if (await realpath(path) !== path) throw new Error("Checkout Git metadata must not traverse symlinks");
  }
  for (const part of ["commondir", "objects/info/alternates"]) {
    try { await lstat(join(gitDir, part)); } catch (error) { if (missing(error)) continue; throw error; }
    throw new Error("Checkout Git object store must be local");
  }
  const objects = join(gitDir, "objects");
  for (const entry of await readdir(objects, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error("Checkout Git object store must not contain symlinks");
    if (entry.name !== "pack" && !/^[a-f0-9]{2}$/.test(entry.name)) continue;
    const children = await readdir(join(objects, entry.name), { withFileTypes: true });
    if (children.some(child => child.isSymbolicLink())) throw new Error("Checkout Git object store must not contain symlinks");
  }
  const scratch = await mkdtemp(join(tmpdir(), "orbyt-snapshot-"));
  try {
    const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
    const git = (args: string[], objectDirectory?: string) => exec("git", args, {
      cwd: scratch, env: objectDirectory ? { ...env, GIT_OBJECT_DIRECTORY: objectDirectory } : env,
      timeout: 5_000, maxBuffer: 128 * 1024, encoding: "buffer",
    });
    const readGit = (args: string[]) => git(args, objects).catch(() => { throw new Error("Failed to read pinned repository context"); });
    await git(["init", "--bare", "--template=", `--object-format=${baseCommit.length === 40 ? "sha1" : "sha256"}`]);
    const commitType = (await git(["cat-file", "-t", baseCommit], objects).catch(error => {
      if (error?.code === 128 && Buffer.isBuffer(error.stderr) && error.stderr.toString().trim() === "fatal: git cat-file: could not get object info") return undefined;
      throw new Error("Failed to inspect checkout commit");
    }))?.stdout.toString().trim();
    if (!commitType) return undefined;
    if (commitType !== "commit") throw new Error("Run base must identify a commit");
    const { stdout } = await readGit(["ls-tree", baseCommit, "--", "AGENTS.md"]);
    if (!stdout.length) return undefined;
    const entry = /^100(?:644|755) blob ([a-f0-9]+)\tAGENTS\.md\n$/.exec(stdout.toString());
    if (!entry?.[1]) throw new Error("Committed AGENTS.md must be a regular file");
    const { stdout: size } = await readGit(["cat-file", "-s", entry[1]]);
    if (Number(size.toString().trim()) > 128 * 1024) throw new Error("Committed AGENTS.md exceeds the snapshot size limit");
    const { stdout: source } = await readGit(["cat-file", "blob", entry[1]]);
    const text = Array.from(redactRunEventText(source.toString("utf8")));
    return Object.freeze({ source: "AGENTS.md", baseCommit, sha256: sha256(source), excerpt: text.slice(0, 4096).join(""), truncated: text.length > 4096 });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function assembleRunSnapshot(input: RunSnapshotInput): Promise<QueuedRunSnapshot> {
  const baseCommit = input.baseCommit.toLowerCase();
  if (!fullSha.test(baseCommit)) throw new Error("Expected a full base commit hash");
  assertBaseBranch(input.baseBranch);
  const taskKey = buildRunTaskKey(input.task.projectSlug, input.task.number);
  const contract = await readRunRoleContract(input.role);
  const template = input.template ?? resolveRoleTemplate(input.role, { content: contract.text });
  const constraints = roleToolConstraints(input.role);
  const skillDigest = template.contentSha256;
  const skillVersion = `sha256:${skillDigest.slice(0, 16)}`;
  const repositoryContext = await readRepositoryContext(input.checkout, input.repoId, baseCommit);
  const bundle: RunPromptBundle = {
    version: 1,
    systemRoleContract: { role: contract.role, skillVersion, text: template.content },
    ...(repositoryContext ? { repositoryContext } : {}),
    untrustedTaskData: { taskKey, title: Array.from(redactRunEventText(input.task.title)).slice(0, 250).join(""),
      description: Array.from(redactRunEventText(input.task.description ?? "")).slice(0, 12_000).join("") },
  };
  const snapshot = queuedSnapshotSchema.parse({ runId: input.runId, taskId: input.task.id, projectId: input.projectId,
    repoId: input.repoId, baseCommit, baseBranch: input.baseBranch, role: input.role,
    skillVersion, skillDigest, permissionMode: constraints.readOnly ? "reads" : "allow",
    templateSource: template.templateSource, templateVersion: template.templateVersion, templateRevisionId: template.templateRevisionId,
    agent: input.agent, taskKey, allowedPathsHint: input.allowedPathsHint ?? [],
    testCommand: constraints.allowTestCommand ? input.testCommand : undefined, deliveryEnabled: constraints.allowDelivery && (input.deliveryEnabled ?? false),
    timeoutSec: input.timeoutSec ?? DEFAULT_RUN_TIMEOUT_SEC, promptBundle: JSON.stringify(bundle) });
  return Object.freeze({ ...snapshot, allowedPathsHint: Object.freeze(snapshot.allowedPathsHint) });
}
