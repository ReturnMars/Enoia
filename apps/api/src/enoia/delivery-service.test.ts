import { expect, it, vi } from "vite-plus/test";
import type { TicketRun } from "../database/enoia-schema";
import { DeliveryService } from "./delivery-service";

const { select, update, writeSummary } = vi.hoisted(() => ({
  select: vi.fn(), update: vi.fn(), writeSummary: vi.fn(),
}));
vi.mock("../database", () => ({ default: { select }, schema: {} }));

it("blocks QA delivery even when the run snapshot claims developer delivery privileges", async () => {
  const now = new Date();
  const run: TicketRun = {
    runId: "run", workspaceId: "workspace", projectId: "project", taskId: "task", nodeId: "node",
    initiatedBy: "user", role: "qa", status: "running", fence: 1, reportedLastSeq: null, lastAckedSeq: 0,
    leaseExpiresAt: null, releasedAt: null, releaseReason: null, releaseEvidence: null, localExecId: null,
    acpSessionId: null, resolvedAgent: null, candidateId: null, heterogeneousFallback: false,
    resultSummary: null, createdAt: now, updatedAt: now,
    snapshot: { runId: "run", projectId: "project", taskId: "task", role: "developer", repoId: "repo", timeoutSec: 30,
      fence: 1, baseCommit: "a".repeat(40), promptBundle: "fixture", allowedPathsHint: [], deliveryEnabled: true },
  };
  const headCommit = "b".repeat(40);
  const bundleSha256 = "c".repeat(64);
  const branchName = "enoia/fixture";
  select.mockReturnValueOnce({ from: () => ({ where: () => [{ status: "online", sessionEpoch: 1 }] }) });
  select.mockReturnValueOnce({ from: () => ({ where: () => [run] }) });
  const service = new DeliveryService(vi.fn());
  const request = new Request("http://127.0.0.1/bundle", { method: "POST", body: "fixture", headers: {
    "content-type": "application/octet-stream", "content-length": "7", "x-enoia-session-epoch": "1", "x-enoia-run-fence": "1",
    "x-enoia-head-branch": branchName, "x-enoia-head-commit": headCommit, "x-enoia-bundle-sha256": bundleSha256,
  } });
  await expect(service.upload(run.runId, request, { nodeId: "node", workspaceId: "workspace" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(select).toHaveBeenCalledTimes(2);

  update.mockReturnValue({ set: writeSummary });
  writeSummary.mockReturnValue({ where: vi.fn() });
  const tx = { update, select: vi.fn(), insert: vi.fn() };
  await expect(service.recordTerminal(tx as unknown as Parameters<DeliveryService["recordTerminal"]>[0], run, {
    outcome: "succeeded", processTreeExitedAt: now.toISOString(), hasCommits: true, branchName, headCommit, bundleSha256, bundleBytes: 7,
  }, { projectId: run.projectId })).resolves.toEqual({ deferMove: false, failed: false, automatic: false });
  expect(tx.select).not.toHaveBeenCalled();
  expect(tx.insert).not.toHaveBeenCalled();
  expect(writeSummary).toHaveBeenCalledWith({ resultSummary: expect.objectContaining({ delivery: null }) });

  await expect(service.recordTerminal(tx as unknown as Parameters<DeliveryService["recordTerminal"]>[0], { ...run, role: "developer" }, {
    outcome: "succeeded", processTreeExitedAt: now.toISOString(), hasCommits: true, branchName, headCommit, bundleSha256, bundleBytes: 7,
  }, { projectId: "destination" })).resolves.toEqual({ deferMove: false, failed: true, automatic: false });
  expect(tx.insert).not.toHaveBeenCalled();
  expect(writeSummary).toHaveBeenCalledWith({ resultSummary: expect.objectContaining({ errorCode: "TASK_MOVED", delivery: null }) });
});
