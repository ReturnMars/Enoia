import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { terminalDeliveryFields, terminalOutcomeSchema, type RunSnapshot, type TerminalOutcome } from "@enoia/protocol";

export type LocalRunIdentity = Pick<RunSnapshot, "runId" | "fence">;

const states = ["claimed", "reserved", "starting", "running", "stopping", "stopped", "reconcile_required"] as const;

export interface RunLedgerRecord {
  readonly enoiaRunId: string;
  readonly fence: number;
  readonly codegRunId: string | null;
  readonly sessionPgid: number | null;
  readonly serverPid: number | null;
  readonly state: typeof states[number];
  readonly processTreeExitedAt: string | null;
  readonly acpSessionId?:string;
  readonly outcome?: Exclude<TerminalOutcome, "reconcile_required">;
}

export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected an object");
  return Object.fromEntries(Object.entries(value));
}

export function isPid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 1;
}

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function validState(value: unknown): value is RunLedgerRecord["state"] {
  return states.some(state => state === value);
}

function decode(value: unknown, runId: string): RunLedgerRecord {
  const { enoiaRunId, fence, codegRunId, sessionPgid, serverPid, state, processTreeExitedAt, outcome, acpSessionId } = object(value);
  if (enoiaRunId !== runId || typeof fence !== "number" || !Number.isSafeInteger(fence) || fence < 1
    || !(codegRunId === null || (typeof codegRunId === "string" && codegRunId.length > 0))
    || !(sessionPgid === null || isPid(sessionPgid)) || !(serverPid === null || isPid(serverPid)) || !validState(state)
    || !(processTreeExitedAt === null || typeof processTreeExitedAt === "string")
    || (state === "stopped" ? typeof processTreeExitedAt !== "string" || !Number.isFinite(Date.parse(processTreeExitedAt))
      || ((codegRunId === null || sessionPgid === null || serverPid === null) &&
        !(outcome === "failed" && codegRunId === null && sessionPgid === null && serverPid === null)) : processTreeExitedAt !== null)) {
    throw new Error("Invalid local run ledger record");
  }
  const result = outcome === undefined ? undefined : terminalOutcomeSchema.parse(outcome);
  if (result === "reconcile_required" || (result !== undefined && state !== "stopped")) throw new Error("Invalid local run outcome");
  const session=terminalDeliveryFields.acpSessionId.parse(acpSessionId);
  return { ...(session ? {acpSessionId:session} : {}), enoiaRunId, fence, codegRunId, sessionPgid, serverPid, state, processTreeExitedAt,
    ...(result !== undefined ? { outcome: result } : {}) };
}

export class RunLedger {
  constructor(privateDirectory: string) {
    this.directory = privateDirectory;
  }

  private readonly directory: string;

  private path(runId: string) {
    return join(this.directory, `${createHash("sha256").update(runId).digest("hex")}.json`);
  }

  private async write(path: string, value: unknown, createOnly: boolean, syncExisting = false): Promise<boolean> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `${randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify(value));
        await file.sync();
      } finally {
        await file.close();
      }
      let created = true;
      if (createOnly) {
        try {
          await link(temporary, path);
        } catch (error) {
          if (!hasCode(error, "EEXIST")) throw error;
          if (!syncExisting) return false;
          created = false;
        }
      } else await rename(temporary, path);
      const directory = await open(this.directory, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      return created;
    } finally {
      await unlink(temporary).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
    }
  }

  claim(record: RunLedgerRecord) {
    return this.write(this.path(record.enoiaRunId), record, true);
  }

  update(record: RunLedgerRecord) {
    return this.write(this.path(record.enoiaRunId), record, false);
  }

  async requireReconciliation(runId: string) {
    await this.write(`${this.path(runId)}.reconcile`, { state: "reconcile_required" }, true, true);
  }

  async read({ runId }: LocalRunIdentity): Promise<RunLedgerRecord | undefined> {
    const path = this.path(runId);
    const text = await readFile(path, "utf8").catch(error => {
      if (!hasCode(error, "ENOENT")) throw error;
    });
    if (text === undefined) return;
    const record = decode(JSON.parse(text), runId);
    const reconciliation = await readFile(`${path}.reconcile`, "utf8").catch(error => {
      if (!hasCode(error, "ENOENT")) throw error;
    });
    if (reconciliation === undefined) return record;
    const { outcome: _outcome, ...unconfirmed } = record;
    return { ...unconfirmed, state: "reconcile_required", processTreeExitedAt: null };
  }

  async list(): Promise<RunLedgerRecord[]> {
    const candidates = await readdir(this.directory).catch(error => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    });
    const entries = await Promise.all(candidates.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(async name => {
      const { enoiaRunId } = object(JSON.parse(await readFile(join(this.directory, name), "utf8")));
      if (typeof enoiaRunId !== "string" || this.path(enoiaRunId) !== join(this.directory, name)) throw new Error("Invalid run ledger identity");
      return this.read({ runId: enoiaRunId, fence: 0 });
    }));
    return entries.filter(entry => entry !== undefined);
  }
}
