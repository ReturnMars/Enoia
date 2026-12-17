import { assertLegacyWriterMode, readLockedWriterModeTx } from "./v2-project-writer";
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MAX_BUNDLE_BYTES, GitAdapterError, GitHubAdapter, assertDeliveryBranch, decryptGitCredential,
  parseGitHubRepoUrl, type ControlledGitAdapter } from "@enoia/git-adapter";
import { limitTerminalDelivery, runSnapshotSchema, terminalDataSchema, type TerminalData } from "@enoia/protocol";
import { SchedulerError, type RuntimeNodeRecord } from "@enoia/runtime-scheduler";
import { roleToolConstraints } from "@enoia/workflow-engine";
import { and, eq, gt, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import db from "../database";
import { utcNow } from "../database/utc-now";
import { projectEnoiaBindingsTable as bindings, runDeliveriesTable as deliveries, runtimeNodesTable as nodes, taskCandidatesTable as candidates,
  ticketRunsTable as runs, type ProjectEnoiaBinding, type TicketRun } from "../database/enoia-schema";
import { columnTable as columns, externalLinkTable as links, taskTable as tasks } from "../database/schema";
import { publishEvent } from "../events";
import { withoutOutboundTelemetry } from "../utils/sensitive-outbound";
import { assertExecutionScope, assertProjectVisible, canUpdateWorkspaceTasks, ExecutionError,
  isWorkspaceManager, workspaceRole } from "./access";
import { workflowAllowsAutomation, type EnoiaTransaction } from "./guards";
import { cleanRouteEvidence, recordCandidate } from "./workflow-router";

const positiveInteger = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2_147_483_647));
const bundleHeaders = z.object({ fence: positiveInteger, epoch: positiveInteger, bytes: positiveInteger,
  branchName: z.string().max(103), headCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const storedMetadata = z.object({ branchName: z.string(), headCommit: z.string(), sha256: z.string(), bytes: z.int().positive(), repoUrl: z.string() });
type Delivery = typeof deliveries.$inferSelect;
const snapshotSchema = runSnapshotSchema.omit({ fence: true });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

export function gitTarget(binding: Pick<ProjectEnoiaBinding, "workspaceId" | "projectId" | "repoUrl" | "baseBranch" | "gitAuthMode" |
  "gitCredentialKeyId" | "gitCredentialNonce" | "gitCredentialTag" | "gitCredentialCiphertext" | "gitCredentialMask">, token?: string) {
  if (!binding.repoUrl) throw new ExecutionError(400, "GIT_REPOSITORY_REQUIRED");
  const { normalizedRepoUrl } = parseGitHubRepoUrl(binding.repoUrl);
  const { gitCredentialKeyId: keyId, gitCredentialNonce: nonce, gitCredentialTag: tag,
    gitCredentialCiphertext: ciphertext, gitCredentialMask: mask } = binding;
  if (token === undefined) {
    if (!keyId || !nonce || !tag || !ciphertext || !mask) throw new ExecutionError(400, "GIT_CREDENTIAL_REQUIRED");
    token = decryptGitCredential({ keyId, nonce, tag, ciphertext, mask }, {
      workspaceId: binding.workspaceId, projectId: binding.projectId, normalizedRepoUrl,
    });
  }
  return { repoUrl: normalizedRepoUrl, baseBranch: binding.baseBranch, credential: { mode: binding.gitAuthMode ?? "pat", token } };
}

export function publicDelivery(row: Delivery | null | undefined) { return row ?? null; }

export async function moveAfterDelivery(tx: EnoiaTransaction, run: TicketRun, succeeded: boolean) {
  const [binding] = await tx.select({ inProgressColumnId: bindings.inProgressColumnId, inReviewColumnId: bindings.inReviewColumnId,
    blockedColumnId: bindings.blockedColumnId }).from(bindings).where(eq(bindings.projectId, run.projectId)).for("share");
  if (!binding) return false;
  const destination = succeeded ? binding.inReviewColumnId : binding.blockedColumnId;
  if (!destination) return false;
  const [successor] = await tx.select({ runId: runs.runId }).from(runs)
    .where(and(eq(runs.taskId, run.taskId), gt(runs.fence, run.fence))).limit(1);
  if (successor) return false;
  const [column] = await tx.select({ slug: columns.slug }).from(columns)
    .where(and(eq(columns.projectId, run.projectId), eq(columns.id, destination))).for("key share");
  if (!column) return false;
  if (!await workflowAllowsAutomation(tx, { taskId: run.taskId, projectId: run.projectId,
    fromColumnId: binding.inProgressColumnId, toColumnId: destination }, "runtime")) return false;
  const moved = await tx.update(tasks).set({ columnId: destination, status: column.slug })
    .where(and(eq(tasks.id, run.taskId), eq(tasks.projectId, run.projectId), eq(tasks.columnId, binding.inProgressColumnId)))
    .returning({ id: tasks.id });
  return moved.length > 0;
}

export class DeliveryService {
  readonly adapter: ControlledGitAdapter;
  readonly #directory: string;
  readonly #notify: (workspaceId: string, runId: string) => void;
  readonly #active = new Map<string, Promise<Delivery>>();

  constructor(notify: (workspaceId: string, runId: string) => void, options: { adapter?: ControlledGitAdapter; directory?: string } = {},
    private readonly candidateReady?: (taskId: string) => void) {
    this.#notify = notify;
    this.adapter = options.adapter ?? new GitHubAdapter({ withoutTelemetry: withoutOutboundTelemetry });
    this.#directory = resolve(options.directory ?? process.env.ENOIA_BUNDLE_DIRECTORY ?? join(tmpdir(), `enoia-bundles-${process.getuid?.() ?? "local"}`));
  }

  async resolveRemoteBase(binding: ProjectEnoiaBinding) {
    await assertExecutionScope(binding.workspaceId, binding.projectId);
    return this.adapter.resolveBaseCommit(gitTarget(binding));
  }

  async #prepareDirectory() {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.#directory);
    if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error("Unsafe bundle staging directory");
  }

  #path(runId: string, fence: number) { return join(this.#directory, `${digest(Buffer.from(runId))}-${fence}.bundle`); }

  #candidatePath(candidateId: string) {
    if (!/^[a-z0-9-]{1,80}$/.test(candidateId)) throw new Error("Invalid candidate bundle path");
    return join(this.#directory, "candidates", `${candidateId}.bundle`);
  }

  async #retainCandidate(candidateId: string, run: TicketRun, terminal: TerminalData) {
    const staged = await this.#load(run.runId, run.fence);
    if (!staged) return null;
    if (staged.metadata.sha256 !== terminal.bundleSha256 || staged.metadata.headCommit !== terminal.headCommit ||
      staged.bundle.length !== terminal.bundleBytes) throw new ExecutionError(409, "BUNDLE_NOT_STAGED");
    await this.#prepareDirectory();
    const directory = join(this.#directory, "candidates");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error("Unsafe candidate bundle directory");
    const file = await open(this.#candidatePath(candidateId), "wx", 0o600);
    try {
      try { await file.writeFile(staged.bundle); await file.sync(); } finally { await file.close(); }
      const parent = await open(directory, "r");
      try { await parent.sync(); } finally { await parent.close(); }
    } catch (error) {
      await this.discardCandidate(candidateId);
      throw error;
    }
    return { sha256: staged.metadata.sha256, bytes: staged.metadata.bytes };
  }

  async downloadCandidate(runId: string, request: Request, auth: Pick<RuntimeNodeRecord, "nodeId" | "workspaceId">,
    live: (epoch: number) => boolean) {
    const parsed = bundleHeaders.pick({ fence: true, epoch: true, sha256: true }).safeParse({
      fence: request.headers.get("x-enoia-run-fence"), epoch: request.headers.get("x-enoia-session-epoch"), sha256: request.headers.get("x-enoia-bundle-sha256"),
    });
    if (!parsed.success) throw new ExecutionError(400, "INVALID_BUNDLE_HEADERS");
    const { epoch, fence, sha256 } = parsed.data;
    return db.transaction(async tx => {
      const [node] = await tx.select({ status: nodes.status, epoch: nodes.sessionEpoch }).from(nodes).where(eq(nodes.nodeId, auth.nodeId)).for("share");
      const [run] = await tx.select().from(runs).where(eq(runs.runId, runId)).for("share");
      if (!node || node.status === "revoked" || !run || run.nodeId !== auth.nodeId || run.workspaceId !== auth.workspaceId ||
        (run.role !== "reviewer" && run.role !== "qa")) throw new SchedulerError("FORBIDDEN");
      if (node.epoch !== epoch || !live(epoch)) throw new SchedulerError("CONFLICT_STALE_EPOCH");
      if (node.status === "offline" || run.releasedAt || run.fence !== fence || (run.status !== "offered" && run.status !== "running"))
        throw new SchedulerError("INVALID_STATE");
      await assertExecutionScope(run.workspaceId, run.projectId, tx);
      const snapshot = runSnapshotSchema.parse(run.snapshot);
      if (snapshot.role !== run.role || !run.candidateId || run.candidateId !== snapshot.candidateId || snapshot.candidateBundleSha256 !== sha256)
        throw new SchedulerError("INVALID_STATE");
      const [candidate] = await tx.select().from(candidates).where(and(eq(candidates.candidateId, run.candidateId), eq(candidates.taskId, run.taskId),
        eq(candidates.projectId, run.projectId), eq(candidates.workspaceId, run.workspaceId), eq(candidates.isCurrent, true),
        eq(candidates.bundleSha256, sha256), notInArray(candidates.status, ["accepted", "human_rejected", "superseded", "changes_requested", "blocked"])));
      if (!candidate?.bundleBytes || candidate.bundleBytes > DEFAULT_MAX_BUNDLE_BYTES) throw new SchedulerError("INVALID_STATE");
      const file = await open(this.#candidatePath(candidate.candidateId), constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
        if (missing(error)) throw new SchedulerError("INVALID_STATE", "Candidate bundle is unavailable");
        throw error;
      });
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== candidate.bundleBytes) throw new SchedulerError("INVALID_STATE");
        const bytes = await file.readFile();
        if (bytes.length !== stat.size || digest(bytes) !== sha256) throw new SchedulerError("INVALID_STATE", "Candidate bundle digest mismatch");
        if (!live(epoch)) throw new SchedulerError("CONFLICT_STALE_EPOCH");
        return bytes;
      } finally { await file.close(); }
    });
  }

  async discardCandidate(candidateId: string) {
    try { await unlink(this.#candidatePath(candidateId)); }
    catch (error) { if (!missing(error)) console.error("Enoia candidate bundle cleanup failed"); }
  }

  async cleanupCandidateBundles() {
    const directory = join(this.#directory, "candidates");
    const files = await readdir(directory).catch(error => { if (missing(error)) return []; throw error; });
    const ids = files.flatMap(file => /^[a-z0-9-]{1,80}\.bundle$/.test(file) ? [file.slice(0, -7)] : []);
    if (!ids.length) return;
    const rows = await db.select({ id: candidates.candidateId, status: candidates.status, current: candidates.isCurrent })
      .from(candidates).where(inArray(candidates.candidateId, ids));
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row ? !row.current || row.status === "accepted" || row.status === "human_rejected" :
        await lstat(this.#candidatePath(id)).then(stat => Date.now() - stat.mtimeMs > 60_000, error => { if (missing(error)) return false; throw error; }))
        await this.discardCandidate(id);
    }
  }

  async #load(runId: string, fence: number) {
    const file = await open(this.#path(runId, fence), constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
      if (!missing(error)) throw error;
      return null;
    });
    if (!file) return null;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > DEFAULT_MAX_BUNDLE_BYTES + 1024) throw new Error("Invalid staged bundle file");
      const data = await file.readFile();
      const newline = data.indexOf(10);
      if (newline < 0 || newline > 1024) throw new Error("Invalid staged bundle metadata");
      const metadata = storedMetadata.parse(JSON.parse(data.subarray(0, newline).toString()));
      const bundle = data.subarray(newline + 1);
      if (bundle.byteLength !== metadata.bytes || bundle.byteLength > DEFAULT_MAX_BUNDLE_BYTES || digest(bundle) !== metadata.sha256) throw new Error("Invalid staged bundle digest");
      return { metadata, bundle };
    } finally { await file.close(); }
  }

  async upload(runId: string, request: Request, auth: Pick<RuntimeNodeRecord, "nodeId" | "workspaceId">) {
    const headers = request.headers;
    const suppliedLength = headers.get("content-length");
    if (suppliedLength && /^\d+$/.test(suppliedLength) && Number(suppliedLength) > DEFAULT_MAX_BUNDLE_BYTES)
      throw new ExecutionError(413, "BUNDLE_TOO_LARGE");
    const parsed = bundleHeaders.safeParse({ epoch: headers.get("x-enoia-session-epoch"), fence: headers.get("x-enoia-run-fence"),
      branchName: headers.get("x-enoia-head-branch"), headCommit: headers.get("x-enoia-head-commit"),
      sha256: headers.get("x-enoia-bundle-sha256"), bytes: suppliedLength });
    if (!parsed.success || !request.body || headers.get("content-type") !== "application/octet-stream") throw new ExecutionError(400, "INVALID_BUNDLE_HEADERS");
    const { epoch, fence, ...metadata } = parsed.data;
    const validate = (node: Pick<RuntimeNodeRecord, "status" | "sessionEpoch"> | undefined, run: TicketRun | undefined) => {
      if (!node || node.status === "revoked" || !run || run.nodeId !== auth.nodeId || run.workspaceId !== auth.workspaceId) throw new SchedulerError("FORBIDDEN");
      if (node.sessionEpoch !== epoch) throw new SchedulerError("CONFLICT_STALE_EPOCH");
      if (run.status !== "running" || run.fence !== fence) throw new SchedulerError("INVALID_STATE");
      const snapshot = runSnapshotSchema.parse(run.snapshot);
      if (!snapshot.deliveryEnabled || !roleToolConstraints(run.role).allowDelivery ||
        !roleToolConstraints(snapshot.role).allowDelivery || metadata.headCommit.toLowerCase() === snapshot.baseCommit.toLowerCase()) throw new SchedulerError("FORBIDDEN");
      assertDeliveryBranch(metadata.branchName, snapshot.baseBranch ?? "main");
      const taskPrefix = snapshot.taskKey?.slice(0, 52).replace(/-+$/, "");
      const branch = `enoia/${taskPrefix ? `${taskPrefix}-` : ""}${digest(Buffer.from(runId)).slice(0, 24)}-${fence}`;
      if (metadata.branchName !== branch) throw new ExecutionError(400, "INVALID_HEAD_BRANCH");
    };
    const [[node], [run]] = await Promise.all([db.select().from(nodes).where(eq(nodes.nodeId, auth.nodeId)), db.select().from(runs).where(eq(runs.runId, runId))]);
    validate(node, run);
    const [binding] = await db.select().from(bindings).where(eq(bindings.projectId, run!.projectId));
    if (!binding?.repoUrl) throw new ExecutionError(409, "DELIVERY_BINDING_CHANGED");
    const repoUrl = parseGitHubRepoUrl(binding.repoUrl).normalizedRepoUrl;
    await this.#prepareDirectory();
    const temporary = join(this.#directory, `${randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 0o600);
    const hash = createHash("sha256");
    let size = 0;
    const reader = request.body.getReader();
    const timer = setTimeout(() => { void reader.cancel().catch(() => undefined); }, 30_000).unref();
    try {
      await file.writeFile(`${JSON.stringify({ ...metadata, repoUrl })}\n`);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > DEFAULT_MAX_BUNDLE_BYTES) throw new ExecutionError(413, "BUNDLE_TOO_LARGE");
        if (size > metadata.bytes) throw new ExecutionError(400, "BUNDLE_LENGTH_MISMATCH");
        hash.update(value);
        await file.writeFile(value);
      }
      if (size !== metadata.bytes) throw new ExecutionError(400, "BUNDLE_LENGTH_MISMATCH");
      if (hash.digest("hex") !== metadata.sha256) throw new ExecutionError(400, "BUNDLE_DIGEST_MISMATCH");
      await file.sync();
      await db.transaction(async tx => {
        const [lockedNode] = await tx.select().from(nodes).where(eq(nodes.nodeId, auth.nodeId)).for("update");
        const [lockedRun] = await tx.select().from(runs).where(eq(runs.runId, runId)).for("update");
        validate(lockedNode, lockedRun);
        const [lockedBinding] = await tx.select({ repoUrl: bindings.repoUrl }).from(bindings).where(eq(bindings.projectId, run!.projectId)).for("share");
        if (lockedBinding?.repoUrl !== binding.repoUrl) throw new ExecutionError(409, "DELIVERY_BINDING_CHANGED");
        const current = await this.#load(runId, fence);
        if (current) {
          if (current.metadata.sha256 !== metadata.sha256 || current.metadata.bytes !== metadata.bytes ||
            current.metadata.branchName !== metadata.branchName || current.metadata.headCommit !== metadata.headCommit || current.metadata.repoUrl !== repoUrl)
            throw new SchedulerError("CONFLICT_PAYLOAD_MISMATCH");
        } else {
          await link(temporary, this.#path(runId, fence));
          const directory = await open(this.#directory, "r");
          try { await directory.sync(); } finally { await directory.close(); }
        }
      });
      return { ok: true as const, bundleSha256: metadata.sha256, bundleBytes: size };
    } finally {
      clearTimeout(timer);
      if (size !== metadata.bytes) void reader.cancel().catch(() => undefined);
      reader.releaseLock();
      try { await file.close(); } finally { await unlink(temporary); }
    }
  }

  async recordTerminal(tx: EnoiaTransaction, run: TicketRun, terminal: TerminalData, lockedTask: { projectId: string }) {
    const { outcome, processTreeExitedAt, branchName, headCommit, hasCommits, bundleSha256, bundleBytes,
      diffSummary, testSummary, usage, errorCode, errorMessage, acpSessionId, finalOutput } = terminal;
    const summary = { outcome, processTreeExitedAt, ...limitTerminalDelivery({ branchName, headCommit, hasCommits,
      bundleSha256, bundleBytes, diffSummary, testSummary, usage, errorCode, errorMessage, acpSessionId, finalOutput }) };
    let delivery: Delivery | undefined;
    const taskMoved = lockedTask.projectId !== run.projectId;
    let holdReview = false;
    const snapshot = snapshotSchema.safeParse(omitFence(run.snapshot));
    if (snapshot.success && snapshot.data.deliveryEnabled && roleToolConstraints(run.role).allowDelivery &&
      roleToolConstraints(snapshot.data.role).allowDelivery && outcome === "succeeded" && !errorCode && processTreeExitedAt) {
      holdReview = hasCommits !== false;
      if (!taskMoved && hasCommits && branchName && headCommit && snapshot.data.baseCommit.toLowerCase() !== headCommit.toLowerCase()) {
        const [binding] = await tx.select().from(bindings).where(eq(bindings.projectId, run.projectId)).for("share");
        const repo = binding?.repoUrl && parseGitHubRepoUrl(binding.repoUrl);
        if (repo && snapshot.data.baseBranch) {
          const staged = await this.#load(run.runId, run.fence);
          const valid = staged && staged.metadata.sha256 === bundleSha256 && staged.metadata.bytes === bundleBytes &&
            staged.metadata.branchName === branchName && staged.metadata.headCommit === headCommit && staged.metadata.repoUrl === repo.normalizedRepoUrl &&
            binding.baseBranch === snapshot.data.baseBranch && binding.repoId === snapshot.data.repoId;
          if (valid) {
            [delivery] = await tx.insert(deliveries).values({ runId: run.runId, fence: run.fence, workspaceId: run.workspaceId,
              projectId: run.projectId, taskId: run.taskId, repoOwner: repo.owner, repoName: repo.name, baseBranch: snapshot.data.baseBranch,
              headBranch: branchName, baseCommit: snapshot.data.baseCommit, headCommit }).onConflictDoNothing().returning();
          }
        }
      }
    }
    const failed = holdReview && !delivery;
    await tx.update(runs).set({ resultSummary: { ...summary, ...(failed ? { errorCode: errorCode ?? (taskMoved ? "TASK_MOVED" : "BUNDLE_NOT_STAGED") } : {}),
      delivery: publicDelivery(delivery) } }).where(eq(runs.runId, run.runId));
    return { deferMove: !!delivery, failed, automatic: delivery?.status === "pending" };
  }

  trigger(workspaceId: string, runId: string) {
    void this.retry(workspaceId, runId).catch(() => console.error("Enoia automatic delivery could not be recorded"));
  }

  async retry(workspaceId: string, runId: string, userId?: string) {
    const [run] = await db.select().from(runs).where(and(eq(runs.runId, runId), eq(runs.workspaceId, workspaceId)));
    if (!run) throw new SchedulerError("NOT_FOUND");
    await this.#assertRetryAccess(db, run, userId);
    const key = JSON.stringify([runId, run.fence]);
    const active = this.#active.get(key);
    if (active) return active;
    const next = this.#deliver(run, userId).finally(() => { this.#active.delete(key); });
    this.#active.set(key, next);
    return next;
  }

  async stop() { await Promise.allSettled(this.#active.values()); }

  async #assertRetryAccess(database: Pick<typeof db, "select">, run: TicketRun, userId?: string) {
    if (userId !== undefined) {
      const role = await workspaceRole(run.workspaceId, userId, database);
      await assertProjectVisible(userId, run.projectId, database);
      if (!isWorkspaceManager(role) && (run.initiatedBy !== userId || !await canUpdateWorkspaceTasks(run.workspaceId, role, database)))
        throw new SchedulerError("FORBIDDEN");
    }
    await assertExecutionScope(run.workspaceId, run.projectId, database);
  }

  async #deliver(initial: TicketRun, userId?: string) {
    const { workspaceId, runId, fence } = initial;
    const withTask = <Result>(action: (tx: EnoiaTransaction, run: TicketRun, row: Delivery) => Promise<Result>) => db.transaction(async tx => {
      const mode = await readLockedWriterModeTx(tx, initial.projectId, workspaceId);
      // Automatic completion of an already staged delivery is part of drain reconciliation.
      if (mode === "v2") assertLegacyWriterMode(mode);
      const [task] = await tx.select({ projectId: tasks.projectId }).from(tasks)
        .where(eq(tasks.id, initial.taskId)).for("update");
      if (!task || task.projectId !== initial.projectId) throw new ExecutionError(409, "TASK_MOVED");
      const [run] = await tx.select().from(runs).where(eq(runs.runId, runId)).for("update");
      if (!run) throw new SchedulerError("NOT_FOUND");
      if (run.status !== "succeeded" || run.fence !== fence) throw new SchedulerError("INVALID_STATE");
      const [row] = await tx.select().from(deliveries).where(and(eq(deliveries.runId, runId), eq(deliveries.fence, fence))).for("update");
      if (!row) throw new SchedulerError("INVALID_STATE", "Run has no staged delivery");
      if (row.projectId !== task.projectId || row.taskId !== initial.taskId) throw new ExecutionError(409, "TASK_MOVED");
      if (mode === "draining" && row.status === "failed" && ((!row.pushedAt && !row.pushAttemptedAt) || row.prUrl)) assertLegacyWriterMode(mode);
      return action(tx, run, row);
    });
    const loadDelivery = () => withTask(async (tx, run, row) => {
      await this.#assertRetryAccess(tx, run, userId);
      if (row.status === "pr_created") return { row, pending: null };
      const [binding] = await tx.select().from(bindings).where(eq(bindings.projectId, run.projectId)).for("share");
      if (!binding?.repoUrl || binding.repoId !== snapshotSchema.parse(omitFence(run.snapshot)).repoId ||
        parseGitHubRepoUrl(binding.repoUrl).normalizedRepoUrl !== `https://github.com/${row.repoOwner}/${row.repoName}` ||
        binding.baseBranch !== row.baseBranch) throw new ExecutionError(409, "DELIVERY_BINDING_CHANGED");
      const retrying = row.status === "failed";
      const input = gitTarget(binding);
      return { row, pending: { binding, input, retrying } };
    });
    // Invoked by the adapter after it validates the bundle, commits and remote ref.
    const prepare = () => withTask(async (tx, run, row) => {
      await this.#assertRetryAccess(tx, run, userId);
      if (row.status === "pr_created" || row.pushedAt) throw new ExecutionError(409, "DELIVERY_ALREADY_PUSHED");
      await set(tx, run, row, { status: "pending", errorCode: null, errorMessage: null,
        pushAttemptedAt: sql`coalesce(${deliveries.pushAttemptedAt}, ${utcNow})` });
    });
    const set = async (tx: EnoiaTransaction, run: TicketRun, row: Delivery,
      fields: Partial<Omit<Delivery, "pushAttemptedAt">> & { pushAttemptedAt?: Date | SQL | null }) => {
      const [updated] = await tx.update(deliveries).set(fields).where(eq(deliveries.deliveryId, row.deliveryId)).returning();
      const result = run.resultSummary && typeof run.resultSummary === "object" ? run.resultSummary : {};
      await tx.update(runs).set({ resultSummary: { ...result, delivery: publicDelivery(updated) } }).where(eq(runs.runId, runId));
      return updated!;
    };
    const failed = async (error: unknown, uncertainPush = false) => {
      const safe = error instanceof GitAdapterError || error instanceof ExecutionError ? error : new ExecutionError(503, "DELIVERY_FAILED");
      const result = await withTask(async (tx, run, row) => {
        if (row.status === "pr_created" || (row.pushedAt && error instanceof ExecutionError && error.code === "DELIVERY_ALREADY_PUSHED")) return row;
        if (!uncertainPush) await moveAfterDelivery(tx, run, false);
        return set(tx, run, row, { status: uncertainPush ? "pending" : "failed", errorCode: safe.code, errorMessage: safe.message });
      });
      this.#notify(workspaceId, runId);
      await this.#publish(initial);
      return result;
    };
    let prepared = await loadDelivery();
    if (!prepared.pending) return prepared.row;
    const recoveringDelivery = userId !== undefined || prepared.pending.retrying || prepared.row.status === "pushed";
    if (prepared.row.pushedAt === null) {
      const { row, pending: { input } } = prepared;
      let dispatched = false;
      try {
        const staged = await this.#load(runId, row.fence);
        if (staged && staged.metadata.branchName === row.headBranch && staged.metadata.headCommit === row.headCommit && staged.metadata.repoUrl === input.repoUrl) {
          await this.adapter.pushBundleBranch({ ...input, baseCommit: row.baseCommit, headCommit: row.headCommit,
            headBranch: row.headBranch, bundle: staged.bundle, beforeRemotePush: async () => {
              await prepare();
              dispatched = true;
            } });
        } else {
          // A missing bundle says nothing about a previous push. Only an exact remote head can recover it.
          if (!row.pushAttemptedAt) throw new ExecutionError(409, "BUNDLE_NOT_STAGED");
          const remoteHead = await this.adapter.resolveBaseCommit({ ...input, baseBranch: row.headBranch })
            .catch((error: unknown) => {
              if (!(error instanceof GitAdapterError)) throw error;
              throw new ExecutionError(409, "BUNDLE_NOT_STAGED", `Bundle unavailable and remote head unverified (${error.code})`);
            });
          if (remoteHead !== row.headCommit) throw new ExecutionError(409, "BUNDLE_NOT_STAGED");
        }
      } catch (error) {
        return failed(error, dispatched && (!(error instanceof GitAdapterError) || error.code === "GIT_TRANSPORT_FAILED"));
      }
      await withTask(async (tx, run, current) => {
        if (current.pushedAt !== null) return;
        await set(tx, run, current, { status: "pushed", pushedAt: new Date(), errorCode: null, errorMessage: null });
      });
      this.#notify(workspaceId, runId);
      prepared = await loadDelivery();
    }
    if (!prepared.pending) return prepared.row;
    const { binding, input } = prepared.pending;
    const title = `Enoia: ${prepared.row.headBranch}`;
    let pr;
    try {
      pr = await this.adapter.findOrCreatePullRequest({ ...input, title, headBranch: prepared.row.headBranch, draft: binding.gitPrDraft });
    } catch (error) { return failed(error); }
    const candidateId = randomUUID();
    const originalTerminal = terminalDataSchema.safeParse(initial.resultSummary);
    const bundle = cleanRouteEvidence(initial) && originalTerminal.success && !originalTerminal.data.errorCode && originalTerminal.data.hasCommits
      ? await this.#retainCandidate(candidateId, initial, originalTerminal.data) : null;
    let keepBundle = false;
    try {
      const result = await withTask(async (tx, run, row) => {
        await this.#assertRetryAccess(tx, run, userId);
        if (row.status === "pr_created") return { row, candidate: null };
        const [existing] = await tx.select().from(links).where(and(eq(links.taskId, row.taskId), eq(links.resourceType, "pull_request"), eq(links.url, pr.prUrl))).for("update");
        const values = { taskId: row.taskId, resourceType: "pull_request", externalId: String(pr.prNumber), url: pr.prUrl, title,
          metadata: JSON.stringify({ provider: "github", runId, fence: row.fence, branch: row.headBranch, state: "open", draft: binding.gitPrDraft }) };
        const [external] = existing ? await tx.update(links).set(values).where(eq(links.id, existing.id)).returning()
          : await tx.insert(links).values(values).returning();
        const delivered = await set(tx, run, row, { status: "pr_created", pushAttemptedAt: null, prNumber: pr.prNumber, prUrl: pr.prUrl,
          externalLinkId: external!.id, errorCode: null, errorMessage: null });
        const terminal = terminalDataSchema.safeParse(run.resultSummary);
        const candidate = cleanRouteEvidence(run) && terminal.success && !terminal.data.errorCode ? await recordCandidate(tx, run, terminal.data, {
          deliveryId: delivered.deliveryId, candidateId, bundle, recoveringDelivery,
        }) : null;
        if (!candidate && cleanRouteEvidence(run)) await moveAfterDelivery(tx, run, true);
        return { row: delivered, candidate };
      });
      keepBundle = result.candidate?.retainedBundle ?? false;
      await this.#remove(runId, result.row.fence);
      if (result.candidate?.supersededId) await this.discardCandidate(result.candidate.supersededId);
      if (result.candidate?.startReview) this.candidateReady?.(initial.taskId);
      this.#notify(workspaceId, runId);
      await this.#publish(initial);
      return result.row;
    } finally {
      if (bundle && !keepBundle) await this.discardCandidate(candidateId);
    }
  }

  async #publish(run: TicketRun) {
    try { await publishEvent("task.updated", { projectId: run.projectId, taskId: run.taskId }); }
    catch { console.error("Enoia delivery task notification failed"); }
  }

  discard(runId: string, fence: number) { return this.#remove(runId, fence); }

  async #remove(runId: string, fence: number) {
    try { await unlink(this.#path(runId, fence)); }
    catch (error) { if (!missing(error)) console.error("Enoia bundle cleanup failed"); }
  }
}

function omitFence(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object") return snapshot;
  return Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== "fence"));
}
