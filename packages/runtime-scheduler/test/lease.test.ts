import assert from "node:assert/strict";
import { test } from "node:test";
import { holdsTaskLock } from "../src/index.ts";

test("an expired, interrupted lease holds the lock until explicit release", () => {
  const lease = {
    runId: "run-1", taskId: "task-1", nodeId: "node-1", fence: 2,
    expiresAt: "2000-01-01T00:00:00Z",
  } as const;
  assert.equal(holdsTaskLock({ ...lease, status: "interrupted", releasedAt: null }), true);
  assert.equal(holdsTaskLock({
    ...lease, status: "released", releasedAt: "2000-01-01T00:00:01Z",
    evidence: { kind: "process_tree_exited", localExecId: "exec-1" },
  }), false);
});
