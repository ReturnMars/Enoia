import assert from "node:assert/strict";
import { test } from "node:test";
import {
  alertStatusSchema,
  batchStatusSchema,
  dispatchModeSchema,
  gate1StatusSchema,
  mountScopeSchema,
  specCodeSchema,
  taskStateSchema,
  taskTierSchema,
  tierLevelSchema,
} from "../src/index.ts";

test("limits spec codes to the 16 stage and Gate 1 entries", () => {
  const codes = ["G1-01"];
  for (const [stage, count] of [3, 4, 3, 5].entries()) {
    for (let index = 1; index <= count; index++) codes.push(`S${stage + 1}-0${index}`);
  }
  assert.deepEqual(new Set(specCodeSchema.options), new Set(codes));
  for (const invalid of ["S1-04", "S2-05", "S3-04", "S4-06", "G1-02", "S1-1"]) {
    assert.equal(specCodeSchema.safeParse(invalid).success, false);
  }
  assert.deepEqual(mountScopeSchema.options, ["role", "stage", "project_resident", "shared_profile"]);
});

test("keeps task tiers, change levels and joint review status separate", () => {
  assert.deepEqual(tierLevelSchema.options, ["T1", "T2", "T3"]);
  assert.deepEqual(taskTierSchema.options, ["P0_ARCH", "P1_BIZ", "SHORTCUT"]);
  assert.deepEqual(batchStatusSchema.options, ["active", "completed", "cancelled"]);
  assert.deepEqual(gate1StatusSchema.options, ["not_required", "pending", "approved", "rejected"]);
  assert.equal(taskTierSchema.safeParse("T2").success, false);
  assert.equal(gate1StatusSchema.safeParse("completed").success, false);
});

test("rejects the reserved GATE tier at the dispatch boundary", () => {
  assert.equal(taskTierSchema.safeParse("GATE").success, false);
});

test("distinguishes FSM-01 task states from dispatch modes and alerts", () => {
  assert.deepEqual(taskStateSchema.options, [
    "waiting", "queued", "running", "paused", "need_check", "deterministic_check",
    "code_reviewing", "alert_human", "waiting_human", "done", "cancelled",
  ]);
  assert.deepEqual(dispatchModeSchema.options, ["auto", "manual_assign", "human_takeover"]);
  assert.deepEqual(alertStatusSchema.options, ["open", "acknowledged", "resolved"]);
  for (const invalid of ["waitingHuman", "resolved", "human_takeover", "completed", "failed"]) {
    assert.equal(taskStateSchema.safeParse(invalid).success, false);
  }
});
