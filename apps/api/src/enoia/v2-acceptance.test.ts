import { beforeEach, describe, expect, it, vi } from "vitest";
import db from "../database";
import { projectTable, taskTable, userTable, workspaceTable, workspaceUserTable,
  apikeyTable, columnTable } from "../database/schema";
import {
  acceptanceDecisionsTable, backendProfilesTable, commandReceiptsTable,
  deliveryProjectsTable, dependencyContractsTable, nodeAttemptsTable,
  pendingActionsTable, reviewEvidenceTable, workflowEventsTable,
  workflowInstancesTable, workflowRevisionsTable, roleRevisionsTable, artifactRevisionsTable,
} from "../database/enoia-v2-schema";
import { decidePhaseAAction, invokePhaseACommand, type Principal } from "./v2-command-gateway";
import { defaultPrdWorkflow } from "./v2-default-workflow";
import { planStart, prdNodes } from "./v2-delivery-plan";

const { rows, inserted, updated, locked } = vi.hoisted(() => ({
  rows: new Map<unknown, object[]>(), inserted: vi.fn(), updated: vi.fn(), locked: vi.fn(),
}));
vi.mock("../project-access/find-inaccessible-project-ids", () => ({
  findInaccessibleProjectIds: async () => [],
}));
vi.mock("../database", () => ({
  default: {
    transaction: (run: (tx: unknown) => unknown) => run({
      execute: vi.fn(),
      select: () => ({
        from(table: unknown) {
          const data = rows.get(table);
          if (!data) throw Error("Unexpected query");
          const result = Object.assign([...data], {
            orderBy: () => result,
            limit: (n: number) => Object.assign(data.slice(0, n), { for: result.for }),
            for: (mode: string) => { locked(table, mode); return data; },
          });
          const query = { where: () => result, innerJoin: () => query, leftJoin: () => query };
          return query;
        },
      }),
      insert: (table: unknown) => ({
        values(value: object) {
          inserted(table, value);
          const row = { ...value, id: "created" };
          if (table === pendingActionsTable) rows.set(table, [row]);
          return { returning: () => [row] };
        },
      }),
      update: (table: unknown) => ({
        set(value: object) {
          updated(table, value);
          return { where: () => ({
            returning: () => [{ ...rows.get(table)?.[0], ...value, statusRevision: 4 }],
          }) };
        },
      }),
    }),
  },
}));

const actor: Principal = {
  key: "actor", credentialId: "session",
  chain: {
    initiatorUserId: "actor", sessionAuthKind: "human_interactive", delegateType: "none",
    approverUserId: null, delegateId: null, delegationId: null,
  },
};
const scope = { workspaceId: "workspace", projectId: "project", idempotencyKey: "key" };
const graph = defaultPrdWorkflow("pm", "reviewer");
const { produce, gate } = prdNodes(graph);
produce.outputs[0]!.required = false;
const instance = {
  ...scope, id: "instance", taskId: "upstream", currentCandidateArtifactId: "artifact",
  currentCandidateRevisionId: "revision", statusRevision: 3, currentNodeKey: gate.key,
  stage: "waiting_acceptance", disposition: "normal", reworkCounts: {},
};
const upstream = { ...instance, stage: "done" };
const payload = { taskId: "upstream", expectedStatusRevision: 3, candidateRevisionId: "revision" };
const dependency = {
  upstreamTaskId: "upstream", downstreamTaskId: "downstream",
  unlockOn: "artifact_accepted", outputPort: "prd",
};
const ask = (input = dependency) => invokePhaseACommand("dependency.contract.create",
  { ...scope, payload: input },
  { ...actor, chain: { ...actor.chain, sessionAuthKind: "api_key" } });

beforeEach(() => {
  vi.clearAllMocks();
  rows.clear();
  rows.set(workspaceTable, [{ archived: null }]);
  rows.set(workspaceUserTable, [{ role: "owner", userId: "actor" }]);
  rows.set(projectTable, [{ archived: null }]);
  rows.set(deliveryProjectsTable, [{ ...scope, writerMode: "v2", writerEpoch: 1 }]);
  rows.set(taskTable, [{ id: "upstream" }]);
  rows.set(workflowInstancesTable, [instance]);
  rows.set(workflowRevisionsTable, [{ graph }]);
  rows.set(columnTable, [{ id: "column", slug: "stage" }]);
  rows.set(workflowEventsTable, [{
    type: "instance.started", actorChain: actor.chain,
    payload: {
      actorUserId: "actor", writerEpoch: 1, estimatedMaxTokens: 1000,
      acceptanceCriteria: ["review"], inputRevisionIds: [],
      nodes: [{ nodeKey: produce.key, bindingId: "binding", profileId: "profile", roleRevisionId: "pm", model: "model" }],
    },
  }]);
  rows.set(backendProfilesTable, [{ billingKind: "workspace" }]);
  for (const table of [pendingActionsTable, commandReceiptsTable, nodeAttemptsTable,
    dependencyContractsTable, reviewEvidenceTable]) rows.set(table, []);
});

describe("acceptance of a pinned optional PRD output", () => {
  it("approves the reviewed revision and satisfies existing contracts", async () => {
    expect(() => prdNodes(graph)).toThrow("UNSUPPORTED_DELIVERY_GRAPH");
    rows.set(reviewEvidenceTable, [{
      kind: "review", verdict: "approve", isIndependent: true, p0Count: 0, subjectRevisionId: "revision",
    }]);
    await invokePhaseACommand("task.acceptance.approve", { ...scope, payload }, actor);
    expect(inserted).toHaveBeenCalledWith(acceptanceDecisionsTable,
      expect.objectContaining({ decision: "approved", candidateRevisionId: "revision" }));
    expect(updated).toHaveBeenCalledWith(dependencyContractsTable,
      { status: "satisfied", satisfiedRevisionId: "revision", satisfiedAt: expect.any(Date) });
  });

  it("still requires current evidence for approval and allows a human rejection", async () => {
    await expect(invokePhaseACommand("task.acceptance.approve", { ...scope, payload }, actor))
      .rejects.toMatchObject({ code: "REVIEW_EVIDENCE_REQUIRED" });
    expect(inserted).not.toHaveBeenCalled();
    await invokePhaseACommand("task.acceptance.reject", {
      ...scope, payload: { ...payload, reason: "revise", autoDispatchRework: false },
    }, actor);
    expect(inserted).toHaveBeenCalledWith(acceptanceDecisionsTable,
      expect.objectContaining({ decision: "rejected", candidateRevisionId: "revision" }));
    expect(updated).toHaveBeenCalledWith(workflowInstancesTable,
      expect.objectContaining({ stage: "ready", currentNodeKey: produce.key }));
  });
});

describe("dependency creation after acceptance", () => {
  beforeEach(() => {
    rows.set(taskTable, [{ id: "upstream" }, { id: "downstream" }]);
    rows.set(userTable, [{ id: "actor" }]);
    rows.set(apikeyTable, [{ enabled: true, permissions: null }]);
    rows.set(backendProfilesTable, []);
    rows.set(workflowInstancesTable, [{ ...upstream, graph, approvedRevisionId: "revision" }]);
  });

  it("uses the same accepted revision and gate port when starting a downstream delivery", async () => {
    const capabilities = ["doc_read", "doc_write_draft", "review_structured"];
    rows.set(workflowRevisionsTable, [{ version: {
      id: "new", version: 1, graph: defaultPrdWorkflow("pm", "reviewer"),
    } }]);
    rows.set(roleRevisionsTable, [{
      role: { id: "role", key: "role", hardCapabilityCeiling: capabilities },
      revision: { id: "role-revision" },
      binding: { id: "binding", narrowedCapabilities: capabilities, backendProfileId: "backend" },
    }]);
    rows.set(backendProfilesTable, [{
      id: "backend", kind: "acp_runtime", billingKind: "workspace", managedPoolKey: "pool",
      capabilities, model: "model",
    }]);
    rows.set(artifactRevisionsTable, []);
    const plan = () => db.transaction((tx) => planStart(tx, { ...scope, userId: "actor" }, {
      title: "child", description: "delivery", acceptanceCriteria: ["review"],
      dependencies: [{ upstreamTaskId: "upstream", outputPort: "prd", unlockOn: "artifact_accepted" }],
    }));
    await expect(plan()).resolves.toMatchObject({ dependencies: [{ satisfiedRevisionId: "revision" }] });
    rows.set(workflowInstancesTable, [{ ...upstream, graph, approvedRevisionId: null }]);
    await expect(plan()).rejects.toMatchObject({ code: "DEPENDENCY_TARGET_INVALID" });
    rows.set(workflowInstancesTable, []);
    await expect(plan()).rejects.toMatchObject({ code: "DEPENDENCY_TARGET_INVALID" });
  });

  it("reads the approved output again under the project lock when confirming", async () => {
    await ask();
    locked.mockClear();
    await decidePhaseAAction("created", actor, "confirm");
    expect(locked).toHaveBeenCalledWith(projectTable, "update");
    expect(inserted).toHaveBeenCalledWith(dependencyContractsTable, expect.objectContaining({
      ...dependency, status: "satisfied", satisfiedRevisionId: "revision", satisfiedAt: expect.any(Date),
    }));
  });

  it("rejects unrelated outputs and a done instance lacking matching approval", async () => {
    await expect(ask({ ...dependency, outputPort: "report" }))
      .rejects.toMatchObject({ code: "DEPENDENCY_TARGET_INVALID" });
    await ask();
    rows.set(workflowInstancesTable, [{ ...upstream, graph, approvedRevisionId: null }]);
    await expect(decidePhaseAAction("created", actor, "confirm"))
      .rejects.toMatchObject({ code: "DEPENDENCY_TARGET_INVALID" });
    expect(inserted).not.toHaveBeenCalledWith(dependencyContractsTable, expect.anything());
  });

  it.each(["unaccepted", "no instance", "pr_merged"])("keeps %s contracts active", async (kind) => {
    if (kind === "unaccepted") rows.set(workflowInstancesTable, [{ ...instance, graph, approvedRevisionId: null }]);
    if (kind === "no instance") rows.set(workflowInstancesTable, []);
    const merge = { ...dependency, unlockOn: "pr_merged", repoId: "repo", targetRef: "main" };
    await ask(kind === "pr_merged" ? merge : dependency);
    await decidePhaseAAction("created", actor, "confirm");
    expect(inserted).toHaveBeenCalledWith(dependencyContractsTable, expect.objectContaining({
      status: "active", satisfiedRevisionId: null, satisfiedAt: null,
    }));
  });
});
