import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventBufferStore } from "../src/event-buffer.ts";

test("persists monotonic sequences, exclusive claims, and ACK pruning across reopen", async context => {
  const scratch = await mkdtemp(join(tmpdir(), "enoia-events-"));
  context.after(() => rm(scratch, { recursive: true, force: true }));
  const path = join(scratch, "events");
  const store = new EventBufferStore(path);
  const runId = "../../not-a-path";
  assert.deepEqual(await Promise.all([store.claimRun(runId, 4), new EventBufferStore(path).claimRun(runId, 4)]).then(values => values.sort()), [false, true]);
  assert.deepEqual((await Promise.all([store.append(runId, 4, "phase", { phase: "starting" }),
    store.append(runId, 4, "log", { text: "日志" })])).map(event => event.seq), [1, 2]);
  assert.equal((await stat(path)).mode & 0o777, 0o700);
  const files = await readdir(path);
  assert.match(files[0]!, /^[0-9a-f]{64}\.json$/);
  assert.equal((await stat(join(path, files[0]!))).mode & 0o777, 0o600);
  const reopened = new EventBufferStore(path);
  assert.deepEqual(await reopened.listRunIds(), [runId]);
  await reopened.acknowledge(runId, 1);
  await reopened.acknowledge(runId, 0);
  await assert.rejects(reopened.acknowledge(runId, 3), /exceeds/);
  assert.deepEqual((await reopened.getPending(runId)).map(event => event.seq), [2]);
  const next = new EventBufferStore(path);
  assert.equal(await next.getAckedSeq(runId), 1);
  assert.equal(await next.getLastSeq(runId), 2);
  await assert.rejects(next.append(runId, 5, "log", {}), /fence/);
  assert.equal((await next.append(runId, 4, "terminal", { outcome: "reconcile_required" })).seq, 3);
  await next.acknowledge(runId, 3);
  const final = new EventBufferStore(path);
  assert.deepEqual(await final.getPending(runId), []);
  assert.equal(await final.getLastSeq(runId), 3);
  assert.equal(await final.claimRun(runId, 5), false);
});
