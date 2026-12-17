import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { DispatchRequest } from "@enoia/runtime-scheduler";
import { preset } from "@enoia/workflow-engine";
import { projectTable, taskTable } from "../database/schema";
import {
  projectEnoiaBindingsTable,
  projectWorkflowsTable,
  runtimeNodesTable,
  taskCandidatesTable,
  taskWorkflowStatesTable,
  ticketRunsTable,
} from "../database/enoia-schema";
import { PgRuntimeSchedulerStore } from "./pg-store";
import { DeliveryService } from "./delivery-service";
import { WorkflowRouter } from "./workflow-router";

const { from, insert, update, dependencies } = vi.hoisted(() => ({
  from: vi.fn(), insert: vi.fn(), update: vi.fn(), dependencies: vi.fn(),
}));
vi.mock("../database", () => ({
  default: {
    select: () => ({ from }),
    transaction: (run: (tx: unknown) => unknown) => run({
      select: () => ({ from }), insert, update,
    }),
  },
}));
vi.mock("./v2-project-writer", () => ({
  assertLegacyWriterAllowedByProjectIdTx: vi.fn(),
  legacyWriterModeSql: () => sql`'legacy'`,
}));
vi.mock("./guards", () => ({ assertDispatchDependencies: dependencies }));
vi.mock("./access", async (original) => ({
  ...(await original<typeof import("./access")>()),
  workspaceRole: async () => "owner",
  assertProjectVisible: vi.fn(),
}));

const candidate = {
  candidateId: "candidate", repoId: "repo", sourceAgent: "producer", sourceRunId: "source",
  baseCommit: "a".repeat(40), headCommit: "b".repeat(40), bundleSha256: null,
  status: "pending_review",
};
const request: DispatchRequest = {
  actorUserId: "actor", nodeId: "node", expectedCandidateId: candidate.candidateId,
  snapshot: {
    runId: "review", projectId: "project", taskId: "task", role: "reviewer", agent: "reviewer",
    repoId: candidate.repoId, baseCommit: candidate.baseCommit, timeoutSec: 30,
    allowedPathsHint: [], promptBundle: "fixture", permissionMode: "reads",
    candidateId: candidate.candidateId, candidateCommit: candidate.headCommit,
    sourceRunId: candidate.sourceRunId, heterogeneousFallback: false,
  },
};
const store = new PgRuntimeSchedulerStore();

describe("v1 review dispatch under the task lock", () => {
  const rows = new Map<unknown, unknown[]>();
  beforeEach(() => {
    vi.clearAllMocks();
    rows.clear();
    rows.set(runtimeNodesTable, [{
      nodeId: "node", workspaceId: "workspace", status: "online",
      agents: ["producer", "reviewer"], repoIds: ["repo"],
    }]);
    rows.set(projectTable, [{ id: "project", archivedAt: null }]);
    rows.set(taskTable, [{ id: "task", projectId: "project", columnId: "review" }]);
    rows.set(projectEnoiaBindingsTable, [{
      projectId: "project", workspaceId: "workspace", inReviewColumnId: "review", repoId: "repo",
    }]);
    rows.set(taskCandidatesTable, [candidate]);
    rows.set(projectWorkflowsTable, [{ config: preset("standard") }]);
    from.mockImplementation((table: unknown) => {
      const data = rows.get(table);
      if (!data) throw Error("unexpected query");
      return { where: () => Object.assign([...data], {
        for: () => data, orderBy: () => ({ limit: () => data }),
      }) };
    });
    insert.mockReturnValue({
      values: (run: object) => ({ returning: () => [{ ...run, fence: 0, releaseEvidence: null }] }),
    });
    update.mockReturnValue({ set: () => ({ where: vi.fn() }) });
  });

  it.each(["reviewer", "qa"] as const)("reads the current candidate once for manual %s", async (role) => {
    await expect(store.createQueuedRun({ ...request, snapshot: { ...request.snapshot, role } }))
      .resolves.toMatchObject({ candidateId: candidate.candidateId, role });
    expect(from.mock.calls.filter(([table]) => table === taskCandidatesTable)).toHaveLength(1);
    expect(dependencies).toHaveBeenCalledOnce();
  });

  it("keeps the stale candidate error ahead of dependency checks", async () => {
    rows.set(taskCandidatesTable, []);
    await expect(store.createQueuedRun(request)).rejects.toMatchObject({ code: "STALE_CANDIDATE" });
    expect(dependencies).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("checks the heterogeneous policy on the locked candidate", async () => {
    rows.set(projectWorkflowsTable, [{ config: { ...preset("standard"), requireHeterogeneousReview: true } }]);
    const snapshot = { ...request.snapshot, agent: candidate.sourceAgent, heterogeneousFallback: true };
    await expect(store.createQueuedRun({ ...request, snapshot })).rejects.toMatchObject({
      code: "HETEROGENEOUS_NODE_REQUIRED",
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("only claims human rework for the rejecting actor and decision", async () => {
    rows.set(taskTable, [{ id: "task", projectId: "project", columnId: "ready" }]);
    rows.set(projectEnoiaBindingsTable, [{
      projectId: "project", workspaceId: "workspace", readyColumnId: "ready", repoId: "repo",
    }]);
    rows.set(taskWorkflowStatesTable, [{
      currentCandidateId: candidate.candidateId, waitingReason: "HUMAN_REWORK_PENDING",
      pendingReworkContext: { source: "human_rejection", rejectedBy: "actor", decisionId: "decision" },
    }]);
    const dispatch = (actorUserId: string, decisionId: string) => store.createQueuedRun({
      nodeId: "node", actorUserId, humanRework: { candidateId: candidate.candidateId, decisionId },
      snapshot: {
        runId: "rework", projectId: "project", taskId: "task", role: "developer",
        repoId: candidate.repoId, baseCommit: candidate.baseCommit, timeoutSec: 30,
        allowedPathsHint: [], promptBundle: "fixture",
      },
    });
    await expect(dispatch("other", "decision")).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(dispatch("actor", "old")).rejects.toMatchObject({ code: "INVALID_STATE" });
    rows.set(taskCandidatesTable, [{ ...candidate, repoId: "old-repo" }]);
    await expect(dispatch("actor", "decision")).rejects.toMatchObject({ code: "INVALID_STATE" });
    rows.set(taskCandidatesTable, [candidate]);
    expect(update).not.toHaveBeenCalled();
    await expect(dispatch("actor", "decision")).resolves.toMatchObject({ role: "developer" });
    expect(update).toHaveBeenCalledOnce();
  });

  it("claims automatic rework only for the bound repository and candidate base", async () => {
    rows.set(taskTable, [{ id: "task", projectId: "project", columnId: "ready" }]);
    rows.set(projectEnoiaBindingsTable, [{
      projectId: "project", workspaceId: "workspace", readyColumnId: "ready", repoId: "repo",
    }]);
    rows.set(taskWorkflowStatesTable, [{
      currentCandidateId: candidate.candidateId, waitingReason: "AUTO_REWORK_PENDING",
    }]);
    rows.set(ticketRunsTable, [{
      runId: "review", role: "reviewer", candidateId: candidate.candidateId,
      status: "succeeded", releasedAt: new Date(), releaseReason: null,
      releaseEvidence: { source: "daemon_event", processTreeExitedAt: new Date().toISOString() },
    }]);
    const dispatch = (baseCommit: string) => store.createQueuedRun({
      nodeId: "node", actorUserId: "actor",
      autoDispatch: { key: "candidate:developer", candidateId: candidate.candidateId, originRunId: "review" },
      snapshot: {
        runId: "rework", projectId: "project", taskId: "task", role: "developer",
        repoId: "repo", baseCommit, timeoutSec: 30, allowedPathsHint: [], promptBundle: "fixture",
      },
    });
    const rework = { ...candidate, status: "changes_requested" };
    rows.set(taskCandidatesTable, [{ ...rework, repoId: "previous" }]);
    await expect(dispatch(candidate.baseCommit)).rejects.toMatchObject({ code: "INVALID_STATE" });
    rows.set(taskCandidatesTable, [rework]);
    await expect(dispatch(candidate.headCommit)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    await expect(dispatch(candidate.baseCommit)).resolves.toMatchObject({ role: "developer" });
    expect(update).toHaveBeenCalledOnce();
  });

  it("stops before node selection when the project switched repositories", async () => {
    const query = {
      innerJoin: () => query,
      where: () => [{
        state: { waitingReason: "AUTO_REWORK_PENDING" },
        candidate: { ...candidate, status: "changes_requested" },
        binding: { repoId: "new-repo", readyColumnId: "ready" },
        task: { columnId: "ready" },
      }],
    };
    from.mockReturnValueOnce(query);
    const dispatch = vi.fn();
    const router = new WorkflowRouter(dispatch, new DeliveryService(vi.fn()), vi.fn());
    router.trigger("task");
    await router.stop();
    expect(from).toHaveBeenCalledExactlyOnceWith(taskWorkflowStatesTable);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("advances past 100 unchanged waiting tasks and wraps around", async () => {
    const tasks = Array.from({ length: 102 }, (_, i) => ({ taskId: `task-${100 + i}` }));
    const dialect = new PgDialect();
    const query = {
      innerJoin: () => query,
      where(condition: SQL) {
        const { sql: clause, params } = dialect.sqlToQuery(condition);
        const cursor = clause.includes('"task_id" >') ? params.at(-1) : undefined;
        return { orderBy: (column: unknown) => {
          expect(column).toBe(taskWorkflowStatesTable.taskId);
          return { limit: (n: number) => tasks.filter((t) => !cursor || t.taskId > cursor).slice(0, n) };
        } };
      },
    };
    from.mockReturnValue(query);
    const delivery = new DeliveryService(vi.fn());
    vi.spyOn(delivery, "cleanupCandidateBundles").mockResolvedValue();
    const router = new WorkflowRouter(vi.fn(), delivery, vi.fn());
    const trigger = vi.spyOn(router, "trigger").mockImplementation(() => {});
    await router.sweep();
    expect(trigger).toHaveBeenCalledTimes(100);
    await router.sweep();
    expect(trigger.mock.calls.map(([id]) => id)).toEqual(tasks.map((t) => t.taskId));
    await router.sweep();
    expect(trigger.mock.calls[102]).toEqual(["task-100"]);
  });

  it.each(["source", "unrelated"])("verifies automatic review origin %s before claiming", async (runId) => {
    rows.set(taskWorkflowStatesTable, [{
      currentCandidateId: candidate.candidateId, waitingReason: "AUTO_REVIEW_PENDING",
    }]);
    rows.set(ticketRunsTable, [{
      runId, status: "succeeded", releasedAt: new Date(), releaseReason: null,
      releaseEvidence: { source: "daemon_event", processTreeExitedAt: new Date().toISOString() },
    }]);
    const autoDispatch = { key: "candidate:reviewer", candidateId: candidate.candidateId, originRunId: runId };
    const result = store.createQueuedRun({ ...request, autoDispatch });
    if (runId === candidate.sourceRunId) {
      await expect(result).resolves.toMatchObject({ candidateId: candidate.candidateId });
      expect(update).toHaveBeenCalledOnce();
    } else {
      await expect(result).rejects.toMatchObject({ code: "INVALID_STATE" });
      expect(update).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
    }
  });
});
