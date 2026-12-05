import { createHash, randomUUID } from "node:crypto";
import { chmod, link, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { MAX_PROTOCOL_INTEGER, runEventSchema, serializeRuntimeFrame, PROTOCOL_VERSION, terminalDataSchema, type RunEvent } from "@orbyt/protocol";
import { hasCode, object } from "./run-ledger.ts";

interface BufferRecord {
  runId: string;
  fence: number;
  lastSeq: number;
  ackedSeq: number;
  pending: RunEvent[];
  terminal: RunEvent | null;
  reconciliationResolved?: boolean;
}

function counter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function filename(runId: string) { return `${createHash("sha256").update(runId).digest("hex")}.json`; }

function decode(text: string, name: string): BufferRecord {
  const { runId, fence, lastSeq, ackedSeq, pending, terminal, reconciliationResolved } = object(JSON.parse(text));
  if (typeof runId !== "string" || !runId || filename(runId) !== name || !counter(fence) || !counter(lastSeq)
    || !counter(ackedSeq) || ackedSeq > lastSeq || !Array.isArray(pending) || pending.length !== lastSeq - ackedSeq
    || (reconciliationResolved !== undefined && typeof reconciliationResolved !== "boolean")) {
    throw new Error("Invalid event buffer record");
  }
  const events = pending.map((value: unknown, index) => {
    const event = runEventSchema.parse(value);
    if (event.runId !== runId || event.fence !== fence || event.seq !== ackedSeq + index + 1) throw new Error("Invalid buffered event identity");
    return event;
  });
  const lastTerminal = terminal === null ? null : runEventSchema.parse(terminal);
  if (lastTerminal && (lastTerminal.kind !== "terminal" || lastTerminal.runId !== runId || lastTerminal.fence !== fence
    || lastTerminal.seq !== lastSeq)) throw new Error("Invalid buffered terminal identity");
  return { runId, fence, lastSeq, ackedSeq, pending: events, terminal: lastTerminal,
    ...(reconciliationResolved !== undefined ? { reconciliationResolved } : {}) };
}

async function syncDirectory(path: string) {
  const directory = await open(path, "r");
  try { await directory.sync(); } finally { await directory.close(); }
}

export class EventBufferStore {
  readonly #directory: string;
  readonly #writes = new Map<string, Promise<unknown>>();
  #prepared?: Promise<void>;

  constructor(directory: string) { this.#directory = resolve(directory); }

  #prepare() {
    this.#prepared ??= (async () => {
      const created = await mkdir(this.#directory, { mode: 0o700, recursive: true });
      await chmod(this.#directory, 0o700);
      if (created) {
        for (let path = this.#directory; path !== created; path = dirname(path)) await syncDirectory(dirname(path));
        await syncDirectory(dirname(created));
      }
    })();
    return this.#prepared;
  }

  async #read(name: string) {
    const text = await readFile(join(this.#directory, name), "utf8").catch(error => {
      if (!hasCode(error, "ENOENT")) throw error;
      return null;
    });
    return text === null ? null : decode(text, name);
  }

  #mutate<Result>(runId: string, operation: () => Promise<Result>) {
    const result = (this.#writes.get(runId) ?? Promise.resolve()).then(operation, operation);
    this.#writes.set(runId, result);
    return result.finally(() => { if (this.#writes.get(runId) === result) this.#writes.delete(runId); });
  }

  async #write(record: BufferRecord, exclusive = false) {
    await this.#prepare();
    const target = join(this.#directory, filename(record.runId));
    const temporary = join(this.#directory, `${randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 0o600);
    try {
      try { await file.writeFile(JSON.stringify(record)); await file.sync(); } finally { await file.close(); }
      if (exclusive) {
        try { await link(temporary, target); }
        catch (error) { if (hasCode(error, "EEXIST")) return false; throw error; }
      } else await rename(temporary, target);
      await syncDirectory(this.#directory);
      return true;
    } finally {
      await unlink(temporary).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
    }
  }

  #empty(runId: string, fence: number): BufferRecord { return { runId, fence, lastSeq: 0, ackedSeq: 0, pending: [], terminal: null }; }

  claimRun(runId: string, fence: number) {
    if (!runId || !counter(fence) || fence < 1) throw new TypeError("Invalid run identity");
    return this.#mutate(runId, () => this.#write(this.#empty(runId, fence), true));
  }

  append(runId: string, fence: number, kind: RunEvent["kind"], data: RunEvent["data"], truncated?: boolean) {
    return this.#mutate(runId, async () => {
      const record = await this.#read(filename(runId)) ?? this.#empty(runId, fence);
      if (record.fence !== fence || record.terminal) throw new Error("Event buffer fence mismatch or run already terminal");
      const event = runEventSchema.parse({ runId, fence, seq: record.lastSeq + 1, kind, data, truncated });
      const placeholder = "00000000-0000-0000-0000-000000000000";
      serializeRuntimeFrame({ v: PROTOCOL_VERSION, type: "RUN_EVENT", messageId: placeholder, traceId: placeholder,
        sessionEpoch: MAX_PROTOCOL_INTEGER, payload: event });
      record.lastSeq = event.seq;
      record.pending.push(event);
      if (kind === "terminal") record.terminal = event;
      await this.#write(record);
      return event;
    });
  }

  acknowledge(runId: string, ackedSeq: number) {
    return this.#mutate(runId, async () => {
      const record = await this.#read(filename(runId));
      if (!counter(ackedSeq) || ackedSeq > (record?.lastSeq ?? 0)) throw new Error("ACK exceeds buffered sequence");
      if (!record || ackedSeq <= record.ackedSeq) return;
      record.ackedSeq = ackedSeq;
      record.pending = record.pending.filter(event => event.seq > ackedSeq);
      await this.#write(record);
    });
  }

  resolveReconciliation(runId: string, fence: number) {
    return this.#mutate(runId, async () => {
      const record = await this.#read(filename(runId)) ?? this.#empty(runId, fence);
      if (record.fence !== fence) throw new Error("Event buffer fence mismatch");
      if (!record.reconciliationResolved) await this.#write({ ...record, reconciliationResolved: true });
    });
  }

  async getRun(runId: string) {
    const record = await this.#read(filename(runId));
    if (!record) return null;
    const { fence, lastSeq, ackedSeq, terminal, reconciliationResolved } = record;
    return { runId, fence, lastSeq, ackedSeq, terminal: terminal ? terminalDataSchema.parse(terminal.data) : null,
      ...(reconciliationResolved ? { reconciliationResolved } : {}) };
  }

  async getPending(runId: string) { return (await this.#read(filename(runId)))?.pending ?? []; }
  async getLastSeq(runId: string) { return (await this.#read(filename(runId)))?.lastSeq ?? 0; }
  async getAckedSeq(runId: string) { return (await this.#read(filename(runId)))?.ackedSeq ?? 0; }

  async listRunIds() {
    await this.#prepare();
    const names = await readdir(this.#directory);
    const records = await Promise.all(names.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort().map(name => this.#read(name)));
    return records.flatMap(record => record ? [record.runId] : []);
  }
}
