import { mayUseTaskAllow } from "@enoia/protocol";
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { limitFinalOutput, redactRunEventText, terminalDeliveryFields, type AttemptStart, type RunSnapshot, type TerminalOutcome } from "@enoia/protocol";
import type { CodegAdapter, LocalRunEvent, LocalRunState } from "./runtime-types.ts";
import { RunLedger, hasCode, isPid, object, type LocalRunIdentity, type RunLedgerRecord } from "./run-ledger.ts";
import { CandidateCommitUnavailable, prepareRunWorktree, removeCandidateWorktree } from "./worktree.ts";
import { agentEnvironment, validateAgentHome, validateAgentPath, type RunWorkspace } from "./git-artifacts.ts";

type CodegRequest = (method: string, body?: unknown) => Promise<unknown>;
type Fault = "launch_failed" | "query_failed" | "cancel_unconfirmed" | "server_disappeared" | "process_group_unconfirmed";

export interface ManagedCodegOptions {
  readonly binary: string;
  readonly ledgerDirectory: string;
  readonly stateDirectory?: string;
  readonly groupBoundAgent: string;
  readonly agentPath?: string;
  readonly agentHome?: string;
  readonly passEnvironment?: readonly string[];
  readonly isolateWorktree?: boolean;
  readonly prepare?: (post: CodegRequest) => Promise<void>;
  readonly onFault?: (fault: Fault) => void;
}

const reconcile = { status: "reconcile_required" } as const;
const startingLimitMs = 20_000;
const guardianFile = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./codeg-guardian.ts" : "./codeg-guardian.js", import.meta.url));

async function loopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (!address || typeof address === "string") throw new Error("Could not allocate Codeg port");
  return address.port;
}

async function groupExited(pgid: number, ownerExited: () => boolean) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (ownerExited()) {
      try { process.kill(-pgid, 0); } catch (error) {
        if (hasCode(error, "ESRCH")) return true;
        if (!hasCode(error, "EPERM")) throw error;
      }
    }
    await delay(40);
  }
  return false;
}

export class Guardian {
  readonly child: ChildProcess;
  readonly notices = new Map<string, Record<string, unknown>>();
  exited = false;
  stopReason: unknown;
  readonly #reaped: Promise<void>;
  #closed = false;
  #stopping?: Promise<boolean>;

  constructor(onExit: () => void) {
    this.child = fork(guardianFile, [], { detached: true, env: {}, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    this.#reaped = new Promise(resolve => {
      this.child.once("exit", () => {
        this.exited = true;
        resolve();
      });
    });
    this.child.once("close", () => {
      this.#closed = true;
      onExit();
    });
    this.child.on("error", () => { if (!this.child.pid) this.exited = true; });
    this.child.on("message", (value: unknown) => {
      const message = object(value);
      if (typeof message.type !== "string") return;
      if (message.type === "stopping") this.stopReason = message.reason;
      else this.notices.set(message.type, message);
    });
  }

  get pid() {
    const pid = this.child.pid;
    if (!isPid(pid)) throw new Error("Could not start Codeg process guardian");
    return pid;
  }

  async request(type: string, payload: Record<string, string | number>, response: string) {
    await new Promise<void>((resolve, reject) => this.child.send({ type, ...payload }, error => error ? reject(error) : resolve()));
    const deadline = Date.now() + 2000;
    do {
      const notice = this.notices.get(response);
      if (notice) return notice;
      if (this.exited) break;
      await delay(20);
    } while (Date.now() < deadline);
    throw new Error(`Codeg guardian did not acknowledge ${type}`);
  }

  stop() {
    this.#stopping ??= this.#stopOnce();
    return this.#stopping;
  }

  async #stopOnce() {
    if (!this.child.pid) return true;
    const pgid = this.pid;
    if (this.child.connected && !this.stopReason) {
      this.child.send({ type: "stop" }, error => {
        if (error && this.child.connected) this.child.disconnect();
      });
    }
    for (const [signal, grace] of [["SIGTERM", 1000], ["SIGKILL", 500]] as const) {
      if (this.exited) break;
      await Promise.race([this.#reaped, delay(grace, undefined, { ref: false })]);
      if (this.exited) break;
      try { process.kill(-pgid, signal); } catch (error) {
        if (!hasCode(error, "ESRCH") && !hasCode(error, "EPERM")) throw error;
      }
    }
    return groupExited(pgid, () => this.#closed);
  }
}

interface ActiveRun {
  record: RunLedgerRecord;
  claim: Promise<{ workspace: string; agentHome: string | undefined } | undefined>;
  start?: Promise<LocalRunState>;
  superseded?: Promise<void>;
  guardian?: Guardian;
  directory?: string;
  request?: CodegRequest;
  finish?: Promise<LocalRunState>;
  workspace?: RunWorkspace;
  redactPaths?: readonly string[];
  candidateCheckout?: boolean;
  sessionId?: string;
  conflictingSession?: boolean;
  taskReplyLimit?: number;
  nativeResult?: string;
  messageText?: string;
  messageIncomplete?: boolean;
}

function running(runId: string): LocalRunState {
  return { status: "running", localExecId: runId };
}

function stopped(record: RunLedgerRecord): LocalRunState {
  if (record.state !== "stopped" || record.processTreeExitedAt === null) return reconcile;
  return { status: "stopped", localExecId: record.codegRunId ?? "", processTreeExitedAt: record.processTreeExitedAt,
    ...(record.outcome !== undefined ? { outcome: record.outcome } : {}) };
}

function captureResult(active: ActiveRun, fields: Record<string, unknown>) {
  const source=fields.session_id ?? fields.sessionId;
  if (typeof source === "string") {
    if (!terminalDeliveryFields.acpSessionId.safeParse(source).success ||
      (active.sessionId !== undefined && active.sessionId !== source)) active.conflictingSession = true;
    else active.sessionId = source;
  }
  if (typeof fields.result === "string") active.nativeResult = fields.result;
}

function resultOutcome(result: unknown): Exclude<TerminalOutcome, "reconcile_required"> {
  if (typeof result !== "object" || result === null || !("subtype" in result)) return "failed";
  if (result.subtype === "success") return "succeeded";
  if (result.subtype === "error_timeout") return "timed_out";
  if (result.subtype === "error_interrupted") return "cancelled";
  return "failed";
}

type TaskLaunch = Pick<RunSnapshot,"runId"|"fence"|"timeoutSec"|"agent"|"permissionMode"|"promptBundle"> & {mode:"non_repo_task"; model?:string; taskReplyLimit?:number};
export class ManagedCodegAdapter implements CodegAdapter {
  readonly artifactEnvironment: NonNullable<
    CodegAdapter["artifactEnvironment"]
  >;
  readonly #options: ManagedCodegOptions;
  readonly #ledger: RunLedger;
  readonly #active = new Map<string, ActiveRun>();

  constructor(options: ManagedCodegOptions) {
    if (
      !isAbsolute(options.binary) ||
      !isAbsolute(options.ledgerDirectory) ||
      !options.groupBoundAgent.trim()
    ) {
      throw new Error(
        "Managed Codeg requires absolute binary and ledger paths and an explicit group-bound Agent",
      );
    }
    if (process.platform !== "darwin" && process.platform !== "linux")
      throw new Error("Managed Codeg requires macOS or Linux");
    this.#options = options;
    this.#validateAgentHome();
    this.artifactEnvironment = {
      path: validateAgentPath(
        options.agentPath ?? process.env.PATH ?? "/usr/bin:/bin",
      ),
      env: agentEnvironment(options.passEnvironment),
    };
    this.#ledger = new RunLedger(options.ledgerDirectory);
  }

  #validateAgentHome() {
    const { agentHome, ledgerDirectory, stateDirectory } = this.#options;
    return agentHome === undefined
      ? undefined
      : validateAgentHome(
          agentHome,
          stateDirectory === undefined
            ? [ledgerDirectory]
            : [ledgerDirectory, stateDirectory],
        );
  }

  readLedger(identity: LocalRunIdentity) {
    return this.#ledger.read(identity);
  }

  listLedger() {
    return this.#ledger.list();
  }

  start(
    snapshot: RunSnapshot,
    worktree: string,
    fetchCandidate?: () => Promise<Uint8Array>,
  ): Promise<LocalRunState> {
    return this.launch(snapshot, worktree, fetchCandidate);
  }
  startTask(start: AttemptStart, root: string) {
    if (start.agent !== this.#options.groupBoundAgent)
      throw Error("Agent binding mismatch");
    if (
      start.permissionMode === "allow" &&
      !mayUseTaskAllow(start.grantedCapabilities ?? [])
    )
      throw Error("CAPABILITY_DENIED");
    if (start.workspace.mode !== "non_repo_task")
      throw Error("Unsupported task workspace");
    return this.launch(
      {
        mode: "non_repo_task",
        runId: start.attemptId,
        fence: start.fence,
        timeoutSec: start.timeoutSec,
        agent: start.agent,
        ...(start.model ? { model: start.model } : {}),
        ...(start.permissionMode === "reads" &&
        start.workspace.expectedOutputs.length
          ? { taskReplyLimit: 8 * 1024 * 1024 }
          : {}),
        permissionMode: start.permissionMode,
        promptBundle: JSON.stringify({
          segments: start.promptBundle,
          ...(start.permissionMode === "reads" &&
          start.workspace.expectedOutputs.length
            ? {
                outputContract:
                  'Read the read-only inputs/ files in the .task workspace. Return exactly one fenced JSON block: ```enoia-artifact-json\n{"artifacts":{"<declared port>":"<complete Markdown>"}}\n```. Use only declared ports. Do not write files.',
              }
            : {}),
          workspace: {
            manifest: "manifest.json",
            inputs: "inputs/",
            expectedOutputs: start.workspace.expectedOutputs,
          },
          permissionMode: start.permissionMode,
        }),
      },
      root,
    );
  }
  private launch(
    snapshot: RunSnapshot | TaskLaunch,
    worktree: string,
    fetchCandidate?: () => Promise<Uint8Array>,
  ) {
    if (
      !snapshot.runId ||
      !Number.isSafeInteger(snapshot.fence) ||
      snapshot.fence < 1 ||
      !isAbsolute(worktree) ||
      !Number.isSafeInteger(snapshot.timeoutSec) ||
      snapshot.timeoutSec < 1 ||
      snapshot.timeoutSec * 1000 > 2_147_483_647
    ) {
      throw new Error("Invalid managed run identity, timeout or worktree");
    }
    if (this.#active.has(snapshot.runId)) return this.inspect(snapshot);
    const record: RunLedgerRecord = {
      enoiaRunId: snapshot.runId,
      fence: snapshot.fence,
      state: "claimed",
      sessionPgid: null,
      serverPid: null,
      codegRunId: null,
      processTreeExitedAt: null,
    };
    const active: ActiveRun = {
      ...("mode" in snapshot && snapshot.taskReplyLimit
        ? { taskReplyLimit: snapshot.taskReplyLimit }
        : {}),
      record,
      claim: this.#claim(record, worktree),
    };
    this.#active.set(snapshot.runId, active);
    active.start = this.#start(active, snapshot, fetchCandidate).finally(() => {
      delete active.start;
    });
    return active.start;
  }

  async #claim(record: RunLedgerRecord, worktree: string) {
    const workspace = await realpath(worktree);
    if (!(await stat(workspace)).isDirectory())
      throw new Error("Run worktree must be a directory");
    const agentHome = this.#validateAgentHome();
    return (await this.#ledger.claim(record))
      ? { workspace, agentHome }
      : undefined;
  }

  async #start(
    active: ActiveRun,
    snapshot: RunSnapshot | TaskLaunch,
    fetchCandidate?: () => Promise<Uint8Array>,
  ): Promise<LocalRunState> {
    const claim = await active.claim.catch((error) => {
      this.#active.delete(snapshot.runId);
      throw error;
    });
    if (!claim) {
      this.#active.delete(snapshot.runId);
      const existing = await this.#ledger.read(snapshot);
      if (
        existing &&
        existing.fence <= snapshot.fence &&
        existing.state !== "stopped"
      ) {
        await this.#ledger.requireReconciliation(snapshot.runId);
      }
      return existing?.fence === snapshot.fence ? stopped(existing) : reconcile;
    }
    const { workspace, agentHome } = claim;
    try {
      const task = "mode" in snapshot;
      const readOnly = task
        ? snapshot.permissionMode === "reads"
        : snapshot.role === "reviewer" || snapshot.role === "qa";
      const redactPaths = agentHome === undefined ? [] : [agentHome];
      active.redactPaths = redactPaths;
      active.candidateCheckout =
        !task && snapshot.candidateCommit !== undefined;
      if (!task && (active.candidateCheckout || this.#options.isolateWorktree))
        active.workspace = {
          ...(await prepareRunWorktree(
            workspace,
            join(this.#options.ledgerDirectory, "worktrees"),
            snapshot,
            this.artifactEnvironment.path,
            fetchCandidate,
          )),
          redactPaths,
        };
      const directory = await mkdtemp(
        join(this.#options.ledgerDirectory, "session-"),
      );
      active.directory = directory;
      const home = agentHome ?? join(directory, "home");
      const directories = ["xdg-data", "xdg-state", "xdg-cache"].map((name) =>
        join(directory, name),
      );
      if (agentHome === undefined) directories.push(home);
      await Promise.all(
        directories.map((path) => mkdir(path, { mode: 0o700 })),
      );
      const port = await loopbackPort();
      const token = randomBytes(32).toString("hex");
      if (active.superseded) return this.#finish(active, false);
      if (
        snapshot.agent !== undefined &&
        snapshot.agent !== this.#options.groupBoundAgent
      )
        return this.#finish(active, false, "launch_failed");
      const executionRoot = active.workspace?.root ?? workspace;
      if (active.superseded) return this.#finish(active, false);
      const guardian = new Guardian(() => {
        if (active.start || active.finish) return;
        void this.#finish(active, false, "server_disappeared").catch(() => {
          this.#options.onFault?.("process_group_unconfirmed");
        });
      });
      active.guardian = guardian;
      await this.#update(active, { sessionPgid: guardian.pid });
      const { pid } = await guardian.request(
        "launch",
        {
          binary: this.#options.binary,
          directory,
          home,
          port,
          token,
          path: this.artifactEnvironment.path,
          inherited: JSON.stringify(this.artifactEnvironment.env),
        },
        "server",
      );
      if (!isPid(pid))
        throw new Error("Codeg guardian did not report server PID");
      await this.#update(active, { serverPid: pid });
      const http = (
        method: string,
        body?: unknown,
        timeout = startingLimitMs,
      ) =>
        fetch(`http://127.0.0.1:${port}/api/${method}`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeout),
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: body === undefined ? null : JSON.stringify(body),
        });
      const request: CodegRequest = async (method, body) => {
        if (!/^[a-z_]+$/.test(method)) throw new Error("Invalid Codeg method");
        const response = await http(
          method,
          body,
          method === "cli_run_cancel" ? 750 : startingLimitMs,
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Codeg ${method}: HTTP ${response.status}`);
        }
        return response.json();
      };
      active.request = request;
      const readyBy = Date.now() + startingLimitMs;
      let ready = false;
      while (!guardian.exited && Date.now() < readyBy) {
        const health = await http("health", undefined, 500).catch(
          () => undefined,
        );
        await health?.body?.cancel();
        if (health?.status === 200) {
          ready = true;
          break;
        }
        await delay(50);
      }
      if (!ready) throw new Error("Managed Codeg health check failed");
      await this.#options.prepare?.(request);
      const { runId } = object(await request("cli_run_reserve"));
      if (typeof runId !== "string" || !runId)
        throw new Error("Codeg reserve did not return a run ID");
      await this.#update(active, { codegRunId: runId, state: "reserved" });
      await this.#update(active, { state: "starting" });
      const timeoutMs = snapshot.timeoutSec * 1000;
      await guardian.request("deadline", { timeoutMs }, "armed");
      if (
        (await this.#ledger.read(snapshot))?.state !== "starting" ||
        active.superseded
      )
        return this.#finish(active, false);
      const started = object(
        await request("cli_run_start", {
          runId,
          workspace: executionRoot,
          agent: this.#options.groupBoundAgent,
          ...(task && snapshot.model ? { model: snapshot.model } : {}),
          prompt: [{ type: "text", text: snapshot.promptBundle }],
          permissions: readOnly
            ? snapshot.permissionMode === "deny"
              ? "deny"
              : "reads"
            : (snapshot.permissionMode ?? "allow"),
          timeoutMs,
        }),
      );
      if (
        (task && started.agent !== this.#options.groupBoundAgent) ||
        started.runId !== runId ||
        typeof started.connectionId !== "string" ||
        guardian.exited
      )
        throw new Error("Codeg start not confirmed");
      await this.#update(active, { state: "running" });
      const current = await this.#ledger.read(snapshot);
      if (current?.state !== "running" || active.superseded)
        return this.#finish(active, false);
      if (guardian.exited)
        return this.#finish(active, false, "server_disappeared");
      return running(runId);
    } catch (error) {
      if (
        error instanceof CandidateCommitUnavailable &&
        !active.guardian &&
        !active.superseded
      ) {
        await this.#update(active, {
          state: "stopped",
          outcome: "failed",
          processTreeExitedAt: new Date().toISOString(),
        });
        this.#active.delete(snapshot.runId);
        return {
          status: "stopped",
          localExecId: "",
          outcome: "failed",
          processTreeExitedAt: active.record.processTreeExitedAt!,
          errorCode: "COMMIT_NOT_AVAILABLE",
        };
      }
      return this.#finish(active, false, "launch_failed");
    }
  }

  async #update(active: ActiveRun, change: Partial<RunLedgerRecord>) {
    active.record = { ...active.record, ...change };
    await this.#ledger.update(active.record);
  }

  async #readOnly(identity: LocalRunIdentity): Promise<LocalRunState> {
    const entry = await this.#ledger.read(identity);
    return entry?.fence === identity.fence ? stopped(entry) : reconcile;
  }

  async inspect(identity: LocalRunIdentity): Promise<LocalRunState> {
    const active = this.#active.get(identity.runId);
    if (active && identity.fence > active.record.fence)
      return this.#supersede(active, identity);
    if (active && identity.fence < active.record.fence) return reconcile;
    await active?.start;
    if (active && this.#active.get(identity.runId) === active) {
      if (active.finish) return active.finish;
      const current = await this.#ledger.read(identity);
      if (active.finish) return active.finish;
      if (current?.state === "reconcile_required" || active.superseded)
        return this.#finish(active, false);
      if (active.guardian?.exited)
        return this.#finish(active, false, "server_disappeared");
      const { codegRunId } = active.record;
      if (codegRunId && active.request) {
        try {
          const { state, result } = object(
            await active.request("cli_run_get", { runId: codegRunId }),
          );
          if (active.finish) return active.finish;
          if (active.superseded) return this.#finish(active, false);
          if (active.guardian?.exited)
            return this.#finish(active, false, "server_disappeared");
          if (state === "running") return running(codegRunId);
          if (state === "settled") {
            if (result && typeof result === "object")
              captureResult(active, object(result));
            if (
              active.sessionId &&
              !active.record.acpSessionId &&
              !active.conflictingSession
            )
              await this.#update(active, { acpSessionId: active.sessionId });
            return this.#finish(
              active,
              true,
              undefined,
              false,
              resultOutcome(result),
            );
          }
        } catch {
          return this.#finish(active, false, "query_failed");
        }
      }
      return this.#finish(active, false, "query_failed");
    }
    const entry = await this.#ledger.read(identity);
    if (!entry || entry.fence > identity.fence) return reconcile;
    if (entry.state === "stopped")
      return entry.fence === identity.fence ? stopped(entry) : reconcile;
    await this.#ledger.requireReconciliation(identity.runId);
    return reconcile;
  }

  async isProcessTreeExited(identity: LocalRunIdentity) {
    const entry = await this.#ledger.read(identity);
    if (
      this.#active.has(identity.runId) ||
      (entry && entry.fence !== identity.fence)
    )
      return false;
    if (!entry?.sessionPgid) return true;
    try {
      process.kill(-entry.sessionPgid, 0);
      return false;
    } catch (error) {
      if (hasCode(error, "ESRCH")) return true;
      if (hasCode(error, "EPERM")) return false;
      throw error;
    }
  }

  async #supersede(
    active: ActiveRun,
    identity: LocalRunIdentity,
  ): Promise<LocalRunState> {
    active.superseded ??= active.claim.then(async (workspace) => {
      if (workspace)
        await this.#ledger.requireReconciliation(active.record.enoiaRunId);
    });
    await active.superseded;
    if (!(await active.claim)) {
      await active.start;
      return this.inspect(identity);
    }
    if (this.#active.get(active.record.enoiaRunId) !== active) return reconcile;
    if (active.start) await active.guardian?.stop();
    else await this.#finish(active, false);
    return reconcile;
  }

  async readEvents(identity: LocalRunIdentity, after = 0) {
    if (!Number.isSafeInteger(after) || after < 0)
      throw new Error("Invalid Codeg event cursor");
    const active = this.#active.get(identity.runId);
    if (
      !active?.request ||
      active.superseded ||
      active.record.fence !== identity.fence ||
      !active.record.codegRunId ||
      active.record.state !== "running"
    ) {
      throw new Error("Codeg event stream unavailable for this run and fence");
    }
    const { events, next, done, gap } = object(
      await active.request("cli_run_events", {
        runId: active.record.codegRunId,
        after,
        waitMs: 0,
      }),
    );
    if (active.superseded)
      throw new Error("Codeg event stream unavailable for this run and fence");
    if (
      !Array.isArray(events) ||
      typeof next !== "number" ||
      !Number.isSafeInteger(next) ||
      next < after ||
      typeof done !== "boolean" ||
      typeof gap !== "boolean"
    )
      throw new Error("Invalid Codeg event batch");
    const redactPaths = [
      ...(active.redactPaths ?? []),
      ...(active.workspace
        ? [active.workspace.root, active.workspace.directory]
        : []),
    ];
    const normalized: LocalRunEvent[] = [];
    active.messageIncomplete ||= gap;
    const sequences = events.map((event: unknown) => {
      const fields = object(event);
      const { seq, type } = fields;
      if (
        typeof seq !== "number" ||
        !Number.isSafeInteger(seq) ||
        seq <= after ||
        seq > next
      )
        throw new Error("Invalid Codeg event sequence");
      if (type === "session" || type === "result")
        captureResult(active, fields);
      if (
        type === "message_delta" &&
        typeof fields.text === "string" &&
        !active.messageIncomplete
      ) {
        const combined = (active.messageText ?? "") + fields.text;
        if (Buffer.byteLength(combined) > (active.taskReplyLimit ?? 48 * 1024))
          active.messageIncomplete = true;
        else active.messageText = combined;
      }
      if (
        typeof type === "string" &&
        [
          "init",
          "session",
          "plan",
          "message_delta",
          "tool_call",
          "tool_call_update",
          "notice",
          "error",
        ].includes(type)
      ) {
        const phase = ["init", "session", "plan"].includes(type);
        const data: LocalRunEvent["data"] = phase
          ? { phase: type, sourceSeq: seq }
          : { eventType: type, sourceSeq: seq };
        let truncated = false;
        for (const key of [
          "text",
          "title",
          "status",
          "kind",
          "toolCallId",
          "tool_call_id",
          "sessionId",
          "session_id",
          "message",
          "code",
        ]) {
          const value = fields[key];
          if (typeof value !== "string") continue;
          const safe = redactRunEventText(value, redactPaths);
          data[key] = safe.slice(0, 8192);
          truncated ||= safe.length > 8192;
        }
        if (type === "plan" && Array.isArray(fields.entries)) {
          data.entries = fields.entries.slice(0, 32).flatMap((value) => {
            if (!value || typeof value !== "object" || Array.isArray(value))
              return [];
            const { content, priority, status } = object(value);
            return [
              Object.fromEntries(
                Object.entries({ content, priority, status }).flatMap(
                  ([key, field]) =>
                    typeof field === "string"
                      ? [
                          [
                            key,
                            redactRunEventText(field, redactPaths).slice(
                              0,
                              512,
                            ),
                          ],
                        ]
                      : [],
                ),
              ),
            ];
          });
          truncated ||= fields.entries.length > 32;
        }
        normalized.push({ kind: phase ? "phase" : "log", data, truncated });
      }
      return seq;
    });
    if (
      active.sessionId &&
      !active.record.acpSessionId &&
      !active.conflictingSession
    ) {
      await this.#update(active, { acpSessionId: active.sessionId });
      normalized.push({
        kind: "phase",
        data: { phase: "session", acpSessionId: active.sessionId },
      });
    }
    return { sequences, events: normalized, next, done, gap };
  }

  async cancel(identity: LocalRunIdentity): Promise<LocalRunState> {
    const active = this.#active.get(identity.runId);
    if (!active || active.record.fence !== identity.fence)
      return this.inspect(identity);
    await active.start;
    if (this.#active.get(identity.runId) !== active)
      return this.inspect(identity);
    return this.#finish(active, true, undefined, true);
  }

  #finish(
    active: ActiveRun,
    canStop: boolean,
    fault?: Fault,
    requestCancel = false,
    outcome?: Exclude<TerminalOutcome, "reconcile_required">,
  ) {
    active.finish ??= this.#finishOnce(
      active,
      canStop,
      fault,
      requestCancel,
      outcome,
    );
    return active.finish;
  }

  async #finishOnce(
    active: ActiveRun,
    canStop: boolean,
    fault: Fault | undefined,
    requestCancel: boolean,
    outcome: Exclude<TerminalOutcome, "reconcile_required"> | undefined,
  ): Promise<LocalRunState> {
    const { enoiaRunId, fence, codegRunId } = active.record;
    const guardian = active.guardian;
    let exited = false;
    try {
      try {
        if (active.superseded) await active.superseded;
        else if (canStop) await this.#update(active, { state: "stopping" });
        else if (!fault || fault === "launch_failed")
          await this.#ledger.requireReconciliation(enoiaRunId);
        if (
          requestCancel &&
          !active.superseded &&
          codegRunId &&
          active.request &&
          !guardian?.exited
        ) {
          try {
            await active.request("cli_run_cancel", {
              runId: codegRunId,
              reason: "user",
            });
          } catch {
            canStop = false;
            fault = "cancel_unconfirmed";
          }
        }
      } finally {
        exited = (await guardian?.stop()) ?? false;
      }
      if (guardian && !exited) fault = "process_group_unconfirmed";
      else if (
        guardian &&
        guardian.stopReason !== "owner_closed" &&
        guardian.stopReason !== "timeout"
      ) {
        canStop = false;
        fault = "server_disappeared";
      }
      if (
        !canStop &&
        exited &&
        guardian?.stopReason === "timeout" &&
        codegRunId &&
        !active.superseded &&
        (fault === "query_failed" ||
          fault === "server_disappeared" ||
          fault === "cancel_unconfirmed")
      ) {
        canStop = true;
        await this.#update(active, { state: "stopping" });
      }
      const current = await this.#ledger.read({ runId: enoiaRunId, fence });
      if (
        canStop &&
        exited &&
        current?.state === "stopping" &&
        !active.superseded
      ) {
        if (active.directory)
          await rm(active.directory, { recursive: true, force: true });
        if (!active.superseded) {
          const settledOutcome =
            guardian?.stopReason === "timeout"
              ? "timed_out"
              : (outcome ?? (requestCancel ? "cancelled" : undefined));
          await this.#update(active, {
            state: "stopped",
            processTreeExitedAt: new Date().toISOString(),
            ...(settledOutcome !== undefined
              ? { outcome: settledOutcome }
              : {}),
          });
          const result = await this.#readOnly({ runId: enoiaRunId, fence });
          if (!active.superseded && result.status === "stopped") {
            const output =
              active.nativeResult ??
              (active.messageIncomplete ? undefined : active.messageText);
            const paths = [
              ...(active.redactPaths ?? []),
              ...(active.workspace
                ? [active.workspace.root, active.workspace.directory]
                : []),
            ];
            const safeOutput =
              output === undefined
                ? undefined
                : active.taskReplyLimit ? output : redactRunEventText(output, paths);
            return {
              ...result,
              ...(!active.candidateCheckout && active.workspace
                ? { workspace: active.workspace }
                : {}),
              ...(!active.conflictingSession && active.sessionId
                ? { acpSessionId: active.sessionId }
                : {}),
              ...(active.taskReplyLimit &&
              safeOutput !== undefined &&
              Buffer.byteLength(safeOutput) <= active.taskReplyLimit
                ? { finalOutput: safeOutput }
                : !active.taskReplyLimit && safeOutput !== undefined &&
                    Buffer.byteLength(JSON.stringify(safeOutput)) <= 48 * 1024
                  ? { finalOutput: limitFinalOutput(safeOutput) }
                  : {}),
            };
          }
        }
      }
      await this.#ledger.requireReconciliation(enoiaRunId);
      await this.#update(active, {
        state: "reconcile_required",
        processTreeExitedAt: null,
      });
      if (fault) this.#options.onFault?.(fault);
      return reconcile;
    } finally {
      if (
        active.candidateCheckout &&
        active.workspace &&
        (exited || !guardian)
      ) {
        await removeCandidateWorktree(
          active.workspace,
          this.artifactEnvironment.path,
        ).catch(() => this.#options.onFault?.("query_failed"));
      }
      this.#active.delete(enoiaRunId);
    }
  }
}
