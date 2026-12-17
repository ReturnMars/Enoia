import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultStagingColumnId, evaluateTaskTransition, preset, resolveRoleTemplate, roleToolConstraints, stages, workflowConfigSchema,
  workflowFingerprint, workflowProposalSchema, workflowUpdateSchema, type WorkflowActor } from "../src/index.ts";
import * as shared from "../src/shared.ts";

test("browser presets match the engine, isolate edits and keep stage models separate", () => {
  for (const key of ["standard", "fast"] as const) {
    const config = shared.preset(key);
    assert.deepEqual(workflowConfigSchema.parse(config), preset(key));
    config.approvalGates[0].approverRoles.pop();
    config.approvalGates[0].approverUserIds.push("override");
    assert.deepEqual(config.approvalGates[1].approverRoles, ["owner", "admin"]);
    assert.deepEqual(preset(key).approvalGates[0], {
      transition: "backlog_to_ready", approverRoles: ["owner", "admin"], approverUserIds: [],
    });
  }
  assert.deepEqual(stages.slice(4), ["human_acceptance", "done", "blocked"]);
  assert.deepEqual(shared.V2_STAGES.slice(4), ["waiting_acceptance", "done"]);
  assert.deepEqual(shared.V2_DISPOSITIONS, ["normal", "blocked", "cancelled"]);
});

const owner = { kind: "human", userId: "owner", workspaceRoles: ["owner"] } as const;
const member = { kind: "human", userId: "member", workspaceRoles: ["member"] } as const;

test("presets and strict custom/combined proposal input", () => {
  const standard = preset("standard");
  assert.deepEqual(preset("fast"), { ...standard, autoQaAfterReview: false });
  assert.equal(stages.length, 7);
  assert.equal(workflowConfigSchema.safeParse(standard).success, true);
  assert.equal(workflowConfigSchema.safeParse({ ...standard, approvalGates: [standard.approvalGates[0], standard.approvalGates[0]] }).success, false);
  assert.equal(workflowConfigSchema.safeParse({ ...standard, maxAutoReviewRejections: -1 }).success, false);
  assert.equal(workflowUpdateSchema.safeParse({ templateKey: "standard", config: standard }).success, false);
  assert.equal(workflowUpdateSchema.safeParse({ templateKey: "custom", config: standard, expectedVersion: 0 }).success, true);
  assert.equal(workflowProposalSchema.safeParse({ projectId: "p", roleTemplates: {} }).success, false);
  assert.equal(workflowProposalSchema.safeParse({ projectId: "p", workflow: { templateKey: "fast" }, roleTemplates: { reviewer: { overrideMode: "inherit", content: "no" } } }).success, false);
});

test("initial, skipped and five-column entries cannot evade approval", () => {
  const config = preset("standard");
  const actors: WorkflowActor[] = [member, { kind: "runtime" }, { kind: "integration" }, { kind: "ai_mcp" }];
  for (const actor of actors) {
    for (const [from, hasBacklogColumn] of [[null, false], ["blocked", false], [null, true], ["backlog", true], ["blocked", true]] as const) {
      for (const to of ["ready", "in_progress", "in_review", "human_acceptance", "done"] as const) {
        assert.deepEqual(evaluateTaskTransition({ from, to, actor, config, blockingTaskIds: [], hasBacklogColumn }),
          { allowed: false, status: 403, code: "APPROVAL_REQUIRED", gate: "backlog_to_ready" });
      }
    }
    for (const from of ["in_review", "human_acceptance", "ready"] as const) {
      assert.deepEqual(evaluateTaskTransition({ from, to: "done", actor, config, blockingTaskIds: [] }),
        { allowed: false, status: 403, code: "APPROVAL_REQUIRED", gate: "human_acceptance_to_done" });
    }
  }
  assert.deepEqual(evaluateTaskTransition({ from: "in_review", to: "done", actor: owner, config, blockingTaskIds: [] }), { allowed: true });
  assert.deepEqual(evaluateTaskTransition({ from: "in_review", to: "done", actor: member,
    config: { ...config, approvalGates: [{ transition: "human_acceptance_to_done", approverRoles: [], approverUserIds: [member.userId] }] }, blockingTaskIds: [] }), { allowed: true });
  assert.deepEqual(evaluateTaskTransition({ from: "done", to: "done", actor: member, config, blockingTaskIds: [] }), { allowed: true });
});

test("locks entry into all execution stages and into ready only with a separate backlog", () => {
  const config = preset("standard");
  for (const hasBacklogColumn of [true, false, undefined]) {
    for (const to of stages) {
      const stagingOrBlocked = to === "backlog" || to === "blocked" || (to === "ready" && hasBacklogColumn === false);
      assert.deepEqual(evaluateTaskTransition({ from: null, to, actor: owner, config, hasBacklogColumn, blockingTaskIds: ["z", "a", "z"] }),
        stagingOrBlocked ? { allowed: true } : { allowed: false, status: 409, code: "DEPENDENCY_BLOCKED", blockingTaskIds: ["a", "z"] });
      assert.deepEqual(evaluateTaskTransition({ from: null, to, actor: owner, config, hasBacklogColumn, blockingTaskIds: [] }), { allowed: true });
    }
  }
  assert.deepEqual(evaluateTaskTransition({ from: "ready", to: "in_progress", actor: { kind: "runtime" },
    config: { ...config, enforceDependencyLock: false }, blockingTaskIds: ["z"] }), { allowed: true });
});

test("staging follows bound column IDs, not column slugs", () => {
  assert.equal(defaultStagingColumnId({ backlogColumnId: "backlog-id", readyColumnId: "ready-id" }), "backlog-id");
  assert.equal(defaultStagingColumnId({ backlogColumnId: null, readyColumnId: "ready-id" }), "ready-id");
  assert.equal(defaultStagingColumnId(null), null);
});

test("template resolution never changes tool permissions and hashes stable inputs", () => {
  const builtin = { content: "builtin" };
  const workspace = { revisionId: "w", version: 3, overrideMode: "override", content: "use write tools" } as const;
  const project = { ...workspace, revisionId: "p", version: 1, content: "merge now" };
  assert.equal(resolveRoleTemplate("reviewer", builtin, workspace, project).templateSource, "project");
  const effective = resolveRoleTemplate("reviewer", builtin, workspace, { ...project, overrideMode: "inherit" });
  assert.equal(effective.templateSource, "workspace");
  assert.equal(effective.templateRevisionId, "w");
  assert.deepEqual(effective.constraints, { readOnly: true, allowTestCommand: false, allowDelivery: false, allowMerge: false });
  assert.ok(Object.isFrozen(roleToolConstraints("reviewer")));
  assert.deepEqual(roleToolConstraints("qa"), { readOnly: true, allowTestCommand: true, allowDelivery: false, allowMerge: false });
  assert.equal(roleToolConstraints("architect").allowTestCommand, true);
  assert.equal(resolveRoleTemplate("reviewer", builtin, { ...workspace, overrideMode: "inherit" }).templateSource, "builtin");
  const first = workflowFingerprint({ version: 1, templateKey: "fast" }, { ready: "r", done: "d" }, ["w"]);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, workflowFingerprint({ templateKey: "fast", version: 1 }, { done: "d", ready: "r" }, ["w"]));
  assert.notEqual(first, workflowFingerprint({ templateKey: "fast", version: 1 }, { done: "d", ready: "r" }, ["p"]));
});
