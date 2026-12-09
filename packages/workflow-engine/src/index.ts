import { createHash } from "node:crypto";
import { z } from "zod";

export * from "./review-routing.ts";

export const stages = ["backlog", "ready", "in_progress", "in_review", "human_acceptance", "done", "blocked"] as const;
export const stageSchema = z.enum(stages);
export type WorkflowStage = z.infer<typeof stageSchema>;
export const templateKeySchema = z.enum(["standard", "fast", "custom"]);
const postgresText = (value: string) => !value.includes("\0");
export const workflowIdSchema = z.string().min(1).max(255).refine(value => value.trim() === value && postgresText(value));
export const workflowVersionSchema = z.number().int().min(1).max(2147483647);
export const gateIdSchema = z.enum(["backlog_to_ready", "human_acceptance_to_done"]);
export const approvalGateSchema = z.strictObject({
  transition: gateIdSchema,
  approverRoles: z.array(z.enum(["owner", "admin"])).max(2),
  approverUserIds: z.array(workflowIdSchema).max(100).default([]),
}).refine(gate => gate.approverRoles.length + gate.approverUserIds.length > 0 &&
  new Set(gate.approverRoles).size === gate.approverRoles.length &&
  new Set(gate.approverUserIds).size === gate.approverUserIds.length);
export const workflowConfigSchema = z.strictObject({
  autoReviewOnInReview: z.boolean(),
  autoQaAfterReview: z.boolean(),
  maxAutoReviewRejections: z.number().int().min(0).max(100),
  requireHeterogeneousReview: z.boolean(),
  autoReworkOnReject: z.boolean(),
  approvalGates: z.array(approvalGateSchema).max(2).refine(gates => new Set(gates.map(gate => gate.transition)).size === gates.length),
  enforceDependencyLock: z.boolean(),
});
export type WorkflowConfig = z.output<typeof workflowConfigSchema>;
export const workflowUpdateSchema = z.discriminatedUnion("templateKey", [
  z.strictObject({ templateKey: z.enum(["standard", "fast"]), expectedVersion: workflowVersionSchema.or(z.literal(0)).optional() }),
  z.strictObject({ templateKey: z.literal("custom"), config: workflowConfigSchema, expectedVersion: workflowVersionSchema.or(z.literal(0)).optional() }),
]);

export function preset(templateKey: "standard" | "fast"): WorkflowConfig {
  return {
    autoReviewOnInReview: true,
    autoQaAfterReview: templateKey === "standard",
    maxAutoReviewRejections: 2,
    requireHeterogeneousReview: false,
    autoReworkOnReject: true,
    approvalGates: gateIdSchema.options.map(transition => ({ transition, approverRoles: ["owner", "admin"], approverUserIds: [] })),
    enforceDependencyLock: true,
  };
}

export type WorkflowActor =
  | { kind: "human"; userId: string; workspaceRoles?: readonly string[] }
  | { kind: "ai_mcp" | "runtime" | "integration" };

const advancedStages: ReadonlySet<WorkflowStage> = new Set(["ready", "in_progress", "in_review", "human_acceptance", "done"]);

export function defaultStagingColumnId(binding?: { backlogColumnId?: string | null; readyColumnId?: string | null } | null) {
  return binding?.backlogColumnId ?? binding?.readyColumnId ?? null;
}

export function requiresCompletedDependencies(to: WorkflowStage | null, hasBacklogColumn = true) {
  return to !== null && advancedStages.has(to) && (to !== "ready" || hasBacklogColumn);
}

export function evaluateTaskTransition(input: {
  config: Pick<WorkflowConfig, "approvalGates" | "enforceDependencyLock">;
  from: WorkflowStage | null;
  to: WorkflowStage | null;
  actor: WorkflowActor;
  blockingTaskIds: readonly string[];
  hasBacklogColumn?: boolean;
}) {
  const { config, from, to, actor, blockingTaskIds, hasBacklogColumn = true } = input;
  if (!to || from === to || !advancedStages.has(to)) return { allowed: true } as const;
  const gates = config.approvalGates.filter(gate => gate.transition === "human_acceptance_to_done"
    ? to === "done" : from === null || !advancedStages.has(from));
  for (const gate of gates) {
    if (actor.kind !== "human" || !(
      gate.approverUserIds.includes(actor.userId) ||
      gate.approverRoles.some(role => actor.workspaceRoles?.includes(role))
    )) return { allowed: false, status: 403, code: "APPROVAL_REQUIRED", gate: gate.transition } as const;
  }
  if (config.enforceDependencyLock && requiresCompletedDependencies(to, hasBacklogColumn) && blockingTaskIds.length) {
    return { allowed: false, status: 409, code: "DEPENDENCY_BLOCKED", blockingTaskIds: [...new Set(blockingTaskIds)].sort() } as const;
  }
  return { allowed: true } as const;
}

export const roleSchema = z.enum(["architect", "developer", "reviewer", "qa"]);
export type WorkflowRole = z.infer<typeof roleSchema>;
const changeNoteSchema = z.string().max(1000).refine(postgresText).optional();
export const roleTemplateUpdateSchema = z.discriminatedUnion("overrideMode", [
  z.strictObject({ overrideMode: z.literal("override"), content: z.string().min(1).max(24000).refine(value => value.trim().length > 0 && postgresText(value)), changeNote: changeNoteSchema }),
  z.strictObject({ overrideMode: z.literal("inherit"), changeNote: changeNoteSchema }),
]);
export const roleTemplateRollbackSchema = z.strictObject({ revisionId: workflowIdSchema, changeNote: changeNoteSchema });
export const workflowProposalSchema = z.strictObject({
  projectId: workflowIdSchema,
  workflow: workflowUpdateSchema.optional(),
  roleTemplates: z.partialRecord(roleSchema, roleTemplateUpdateSchema).optional(),
}).refine(input => input.workflow !== undefined || Object.keys(input.roleTemplates ?? {}).length > 0);

type TemplateSource = "project" | "workspace" | "builtin";
export type TemplateRevision = { revisionId: string; version: number; overrideMode: "inherit" | "override"; content: string };
const roleTools = Object.freeze({
  architect: Object.freeze({ readOnly: false, allowTestCommand: true, allowDelivery: true, allowMerge: false }),
  developer: Object.freeze({ readOnly: false, allowTestCommand: true, allowDelivery: true, allowMerge: false }),
  reviewer: Object.freeze({ readOnly: true, allowTestCommand: false, allowDelivery: false, allowMerge: false }),
  qa: Object.freeze({ readOnly: true, allowTestCommand: true, allowDelivery: false, allowMerge: false }),
});
export function roleToolConstraints(role: WorkflowRole) { return roleTools[role]; }

export function resolveRoleTemplate(role: WorkflowRole, builtin: { content: string }, workspace?: TemplateRevision, project?: TemplateRevision) {
  const revision = project?.overrideMode === "override" ? project : workspace?.overrideMode === "override" ? workspace : undefined;
  const templateSource: TemplateSource = revision === undefined ? "builtin" : revision === project ? "project" : "workspace";
  const content = revision?.content ?? builtin.content;
  return { templateSource, templateVersion: revision?.version ?? 1, templateRevisionId: revision?.revisionId ?? null,
    content, contentSha256: sha256(content), constraints: roleToolConstraints(role) };
}

export const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

type CanonicalValue = string | number | boolean | null | undefined | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };
function canonical(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
}

export function workflowFingerprint(workflow: CanonicalValue, binding: CanonicalValue, templates: CanonicalValue) {
  return sha256(canonical({ workflow, binding, templates }));
}

export * from "./v2-graph.ts";
export * from "./v2-reducers.ts";
