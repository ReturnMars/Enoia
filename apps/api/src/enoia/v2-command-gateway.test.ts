import { beforeEach, describe, expect, it, vi } from "vitest";
import { V2_CAPABILITIES } from "@enoia/workflow-engine";
import db from "../database";
import {
  apikeyTable,
  projectTable,
  taskTable,
  userTable,
  workspaceRoleTable,
  workspaceTable,
  workspaceUserTable,
} from "../database/schema";
import {
  acceptanceDecisionsTable,
  artifactRevisionsTable,
  backendProfilesTable,
  deliveryProjectsTable,
  dependencyContractsTable,
  nodeAttemptsTable,
  pendingActionsTable,
  reviewEvidenceTable,
  workflowEventsTable,
} from "../database/enoia-v2-schema";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import { decidePhaseAAction, invokePhaseACommand, mayReadTasks, phaseACommands, type Principal } from "./v2-command-gateway";
import { authorized, deliveryExecutionPermissions, requireManager } from "./v2-command-common";
import { defaultPrdWorkflow } from "./v2-default-workflow";
import { deliveryReport } from "./v2-delivery-report";
import { startInput, startRevisionIds, stewardStartInput } from "./v2-delivery-state";

const { execute, lockRole, select } = vi.hoisted(() => ({
  execute: vi.fn(), lockRole: vi.fn(), select: vi.fn(),
}));
vi.mock("../database", () => ({
  default: { transaction: (run: (tx: unknown) => unknown) => run({ select, execute }) },
  schema: { get workspaceRoleTable() { return workspaceRoleTable; } },
}));
vi.mock("../project-access/find-inaccessible-project-ids", () => ({
  findInaccessibleProjectIds: async () => [],
}));

const principal: Principal = {
  key: "fixture",
  credentialId: "fixture",
  chain: {
    initiatorUserId: "actor",
    delegateType: "none",
    delegateId: null,
    delegationId: null,
    approverUserId: null,
    sessionAuthKind: "api_key",
  },
};
const scope = { workspaceId: "workspace", projectId: "project", idempotencyKey: "request" };
const human: Principal = {
  ...principal,
  chain: { ...principal.chain, sessionAuthKind: "human_interactive" },
};
const full = { project: ["read"], task: ["read", "update"] };
const plan = { title: "plan", description: "draft", acceptanceCriteria: ["review"] };
const switched = {
  taskId: "task", instanceId: "instance", nodeKey: "produce_prd",
  targetBackendProfileId: "backend", carriedRevisionIds: [], reason: "test",
};

function memberPermissions(permission: object, role = "writer") {
  const tables = new Map<unknown, unknown[]>([
    [workspaceTable, [{ archived: null }]],
    [workspaceUserTable, [{ role }]],
    [projectTable, [{ archived: null }]],
    [workspaceRoleTable, [{ role, permission: JSON.stringify(permission) }]],
  ]);
  select.mockImplementation(() => ({
    from(table: unknown) {
      const rows = tables.get(table);
      if (!rows) throw Error("unexpected query before authorization");
      const lock = (mode: string) => {
        if (table === workspaceRoleTable) lockRole(mode);
        return rows;
      };
      const query = {
        where: () => Object.assign([...rows], {
          for: lock, orderBy: () => Object.assign([...rows], { for: lock }),
        }),
        innerJoin: () => query,
        leftJoin: () => query,
      };
      return query;
    },
  }));
  return tables;
}

describe("delivery command authorization before idempotency lookup", () => {
  const reached = new Error("authorized");
  beforeEach(() => {
    vi.clearAllMocks();
    execute.mockRejectedValue(reached);
    memberPermissions(full);
  });
  it("keeps ordinary workspace permission lookups unlocked", async () => {
    await expect(roleHasWorkspacePermission("workspace", "writer", full, { select }))
      .resolves.toBe(true);
    expect(lockRole).not.toHaveBeenCalled();
  });

  it("keeps manager eligibility separate from the admin's editable read and execution rights", async () => {
    memberPermissions({ project: ["read"], task: ["update"] }, "admin");
    expect(() => requireManager("admin")).not.toThrow();
    await expect(db.transaction((tx) => mayReadTasks(tx, scope.workspaceId, "admin", null)))
      .resolves.toBe(false);
    expect(lockRole).not.toHaveBeenCalled();
    const start = () => db.transaction((tx) => authorized(tx, "actor", scope.workspaceId,
      scope.projectId, null, deliveryExecutionPermissions, "share"));
    await expect(start()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(lockRole).toHaveBeenCalledWith("share");
    memberPermissions(full, "admin");
    await expect(start()).resolves.toBe("admin");
    expect(lockRole).toHaveBeenCalledTimes(2);
    memberPermissions({}, "admin,owner");
    await expect(start()).resolves.toBe("admin,owner");
    expect(lockRole).toHaveBeenCalledTimes(2);
  });

  it("requires one role to cover the whole resume operation before recording it", async () => {
    const resume = () => invokePhaseACommand("task.delivery.resume",
      { ...scope, payload: { taskId: "task" } }, human);
    const rows = memberPermissions({ project: ["read"], task: ["read"] }, "admin");
    rows.set(workspaceUserTable, [{ role: "admin,writer" }]);
    rows.get(workspaceRoleTable)!.push({ role: "writer", permission: '{"task":["update"]}' });
    await expect(resume()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute).not.toHaveBeenCalled();
    expect(lockRole).toHaveBeenCalledWith("share");
    memberPermissions(full, "admin");
    await expect(resume()).rejects.toBe(reached);
  });

  it("reports resume as forbidden when update and read are granted by separate roles", async () => {
    const rows = memberPermissions({ project: ["read"], task: ["read"] }, "admin");
    const role = "admin,writer";
    rows.set(workspaceUserTable, [{ role }]);
    rows.get(workspaceRoleTable)!.push({ role: "writer", permission: '{"task":["update"]}' });
    rows.set(taskTable, [{
      projectId: scope.projectId, task: { status: "ready" },
      i: { id: "instance", currentNodeKey: "produce_prd", disposition: "blocked" },
      workflow: { graph: defaultPrdWorkflow("pm", "review") },
    }]);
    for (const table of [workflowEventsTable, artifactRevisionsTable, nodeAttemptsTable,
      reviewEvidenceTable, acceptanceDecisionsTable, dependencyContractsTable,
      backendProfilesTable, pendingActionsTable]) rows.set(table, []);
    const report = await db.transaction((tx) => deliveryReport(tx, {
      workspaceId: scope.workspaceId, userId: "actor", role, p: human,
    }, "task"));
    expect(report.acceptance).toMatchObject({ canResume: false, resumeBlockedReason: "FORBIDDEN" });
    expect(lockRole).not.toHaveBeenCalled();
  });

  it("requires execution rights from the admin confirming another user's delivery", async () => {
    const rows = memberPermissions({ project: ["read", "update"], task: ["read"] }, "admin");
    rows.set(userTable, [{ id: "actor" }, { id: "requester" }]);
    rows.set(workspaceUserTable, [
      { userId: "actor", role: "admin" },
      { userId: "requester", role: "owner" },
    ]);
    rows.set(deliveryProjectsTable, [{ writerMode: "v2" }]);
    rows.set(backendProfilesTable, []);
    rows.set(pendingActionsTable, [{
      ...scope, id: "pending", command: "task.delivery.start", status: "pending", policyVersion: 1,
      initiatorUserId: "requester", initiatorCredentialId: "fixture", initiatorAuthKind: "api_key",
      authKind: "api_key", expiresAt: new Date(Date.now() + 60_000),
    }]);
    await expect(decidePhaseAAction("pending", human, "confirm"))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(lockRole).toHaveBeenCalledWith("share");
  });

  it("counts the distinct draft in the startup manifest before proposing a delivery", async () => {
    const inputRevisionIds = Array.from({ length: 128 }, (_, i) => `rev-${i}`);
    const payload = { ...plan, inputRevisionIds, draftRevisionId: "draft" };
    await expect(invokePhaseACommand("task.delivery.start", { ...scope, payload }, principal))
      .rejects.toMatchObject({ code: "INVALID_PAYLOAD" });
    expect(select).not.toHaveBeenCalled();
    expect(stewardStartInput.safeParse(payload).success).toBe(false);
    expect(startRevisionIds(startInput.parse({ ...payload, draftRevisionId: "rev-127" })))
      .toEqual(inputRevisionIds);
    const shorter = inputRevisionIds.slice(1);
    expect(startRevisionIds(startInput.parse({ ...payload, inputRevisionIds: shorter })))
      .toEqual([...shorter, "draft"]);
  });
  it.each([
    ["task.delivery.start", plan],
    ["task.delivery.switch_backend", switched],
  ] as const)("checks the key and the current workspace role for %s", async (command, payload) => {
    const invoke = (keyPermissions: Principal["keyPermissions"]) =>
      invokePhaseACommand(command, { ...scope, payload }, { ...principal, keyPermissions });
    const missingRead: NonNullable<Principal["keyPermissions"]>[] = [
      { task: ["read", "update"] },
      { project: ["read"], task: ["update"] },
    ];
    for (const partial of missingRead) {
      memberPermissions(full);
      await expect(invoke(partial)).rejects.toMatchObject({ code: "FORBIDDEN" });
      memberPermissions(partial);
      await expect(invoke(full)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(execute).not.toHaveBeenCalled();
    memberPermissions(full);
    await expect(invoke(full)).rejects.toBe(reached);
    expect(lockRole).toHaveBeenCalledWith("share");
  });

  it.each(["task.delivery.start", "task.delivery.switch_backend"])(
    "rechecks the initiator's key and role on confirmation of %s by an owner",
    async (command) => {
      const owner: Principal = {
        ...principal,
        chain: { ...principal.chain, initiatorUserId: "owner", sessionAuthKind: "human_interactive" },
      };
      const restricted = { project: ["read"], task: ["update"] };
      for (const revoked of ["key", "role"]) {
        const rows = memberPermissions(revoked === "role" ? restricted : full);
        rows.set(userTable, [{ id: "owner" }, { id: "actor" }]);
        rows.set(workspaceUserTable, [
          { userId: "owner", role: "owner" },
          { userId: "actor", role: "writer" },
        ]);
        rows.set(deliveryProjectsTable, [{ writerMode: "v2" }]);
        rows.set(backendProfilesTable, []);
        rows.set(pendingActionsTable, [{
          ...scope, id: "pending", command, status: "pending", policyVersion: 1,
          initiatorUserId: "actor", initiatorCredentialId: "fixture", initiatorAuthKind: "api_key",
          authKind: "api_key", expiresAt: new Date(Date.now() + 60_000),
        }]);
        rows.set(apikeyTable, [{
          enabled: true, permissions: JSON.stringify(revoked === "key" ? restricted : full),
        }]);
        await expect(decidePhaseAAction("pending", owner, "confirm"))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(lockRole).toHaveBeenCalledTimes(revoked === "role" ? 1 : 0);
      }
      expect(lockRole).toHaveBeenCalledWith("share");
    },
  );

  it("retains the Phase A dependency command's task update scope", async () => {
    const payload = {
      upstreamTaskId: "first", downstreamTaskId: "second", outputPort: "prd",
      unlockOn: "artifact_accepted",
    };
    await expect(invokePhaseACommand("dependency.contract.create", { ...scope, payload },
      { ...principal, keyPermissions: { task: ["update"] } },
    )).rejects.toBe(reached);
  });

  it("bounds the role draft using the capability catalog", () => {
    const draft = phaseACommands["role.definition.draft"];
    const payload = { key: "role", responsibilities: "test", capabilities: V2_CAPABILITIES };
    expect(draft.parse(payload).payload.capabilities).toEqual(V2_CAPABILITIES);
    expect(() => draft.parse({ ...payload, capabilities: [...V2_CAPABILITIES, "doc_read"] }))
      .toThrow("INVALID_PAYLOAD");
  });
});
