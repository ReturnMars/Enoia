import { z } from "zod";

export const specCodeSchema = z.enum([
  "S1-01", "S1-02", "S1-03",
  "S2-01", "S2-02", "S2-03", "S2-04",
  "S3-01", "S3-02", "S3-03",
  "S4-01", "S4-02", "S4-03", "S4-04", "S4-05",
  "G1-01",
]);
export type SpecCode = z.infer<typeof specCodeSchema>;

export const mountScopeSchema = z.enum(["role", "stage", "project_resident", "shared_profile"]);
export type MountScope = z.infer<typeof mountScopeSchema>;

export const tierLevelSchema = z.enum(["T1", "T2", "T3"]);
export type TierLevel = z.infer<typeof tierLevelSchema>;

export const batchStatusSchema = z.enum(["active", "completed", "cancelled"]);
export type BatchStatus = z.infer<typeof batchStatusSchema>;

export const gate1StatusSchema = z.enum(["not_required", "pending", "approved", "rejected"]);
export type Gate1Status = z.infer<typeof gate1StatusSchema>;

/** Dispatchable task tiers from ADR 0016. The GATE value reserved in the 0090 design is not executable. */
export const taskTierSchema = z.enum(["P0_ARCH", "P1_BIZ", "SHORTCUT"]);
export type TaskTier = z.infer<typeof taskTierSchema>;

export const taskStateSchema = z.enum([
  "waiting", "queued", "running", "paused", "need_check", "deterministic_check",
  "code_reviewing", "alert_human", "waiting_human", "done", "cancelled",
]);
export type TaskState = z.infer<typeof taskStateSchema>;

export const dispatchModeSchema = z.enum(["auto", "manual_assign", "human_takeover"]);
export type DispatchMode = z.infer<typeof dispatchModeSchema>;

export const alertStatusSchema = z.enum(["open", "acknowledged", "resolved"]);
export type AlertStatus = z.infer<typeof alertStatusSchema>;
