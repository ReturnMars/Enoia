import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@enoia/workflow-engine";
import { runtimeNodesTable } from "../database/enoia-schema";
import { contextManifestsTable, nodeAttemptsTable } from "../database/enoia-v2-schema";
import type { AttemptEvent } from "@enoia/protocol";
import { attemptStore } from "./v2-backend-acp";
import { defaultPrdWorkflow } from "./v2-default-workflow";
import { uploadRuntimeArtifact } from "./v2-runtime-artifacts";
import { settleNodeAttempt } from "./v2-workflow-runner";

const { select, update, lockedState, liveAttempt, transition, appendArtifact } =
  vi.hoisted(() => ({
    select: vi.fn(),
    update: vi.fn(),
    lockedState: vi.fn(),
    liveAttempt: vi.fn(),
    transition: vi.fn(),
    appendArtifact: vi.fn(),
  }));
vi.mock("../database", () => {
  const db = {
    select,
    update,
    insert: () => ({ values: vi.fn() }),
    transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  return { default: db };
});
vi.mock("./v2-delivery-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./v2-delivery-state")>()),
  lockedState,
  liveAttempt,
  transition,
  appendArtifact,
  recordEvent: vi.fn(),
}));

const session = { nodeId: "node", sessionEpoch: 1 };
const ref = { attemptId: "attempt", fence: 2 };
const scope = {
  workspaceId: "workspace",
  projectId: "project",
  taskId: "task",
  nodeKey: "produce_prd",
};
const settlement = {
  ...ref, ...scope, actorUserId: "actor", roleRevisionId: "pm",
  profileRevisionId: "backend", manifestId: "manifest", manifestDigest: "digest",
};
const snapshot = {
  kind: "acp_runtime",
  runtimeNodeId: session.nodeId,
  sessionEpoch: session.sessionEpoch,
  agent: "agent",
  permissionMode: "reads",
};
const terminal = {
  ...ref,
  seq: 1,
  kind: "terminal",
  data: {
    status: "failed",
    uploadedArtifacts: [],
    exitProof: { processTreeExitedAt: "2026-12-17T00:00:00Z" },
  },
} satisfies AttemptEvent;

function setupAttempt(state: string, executionRef: string | null) {
  const attempt = {
    ...scope,
    id: ref.attemptId,
    fence: ref.fence,
    instanceId: "instance",
    state,
    releasedAt: null,
    executionRef,
    actualBackendSnapshot: snapshot,
    roleRevisionId: "pm",
    backendProfileId: "backend",
    initiatedBy: "actor",
    grantedCapabilities: ["doc_read", "doc_write_draft"],
  };
  const graph = defaultPrdWorkflow("pm", "reviewer");
  lockedState.mockResolvedValue({
    graph,
    instance: { ...scope, id: attempt.instanceId, createdBy: "actor" },
  });
  liveAttempt.mockResolvedValue(attempt);
  select.mockImplementation(() => ({
    from(table: unknown) {
      const rows = table === runtimeNodesTable
        ? [{ epoch: session.sessionEpoch, status: "online" }]
        : table === nodeAttemptsTable ? [attempt]
        : table === contextManifestsTable ? [{ id: "manifest", manifestDigest: "digest" }]
        : [];
      const where = () => Object.assign(rows, { for: () => rows });
      return { where, innerJoin: () => ({ where }) };
    },
  }));
  const set = vi.fn(() => ({ where: vi.fn() }));
  update.mockReturnValue({ set });
  appendArtifact.mockImplementation((_tx, _scope, _key, _kind, text: string) => ({
    id: "revision", artifactId: "artifact", revisionNo: 1,
    sha256: sha256Hex(text), bytes: BigInt(Buffer.byteLength(text)),
  }));
  return { graph, set };
}

function upload(contentText: string) {
  return uploadRuntimeArtifact(session.nodeId, ref.attemptId, {
    fence: ref.fence,
    sessionEpoch: session.sessionEpoch,
    portKey: "prd",
    filename: "port-1.md",
    mimeType: "text/markdown",
    contentText,
    sha256: sha256Hex(contentText),
  }, () => true);
}

describe("non-repo delivery attempt boundaries", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["queued", "stopping", "reconcile_required"])(
    "rejects a terminal before START in %s without advancing the ACK",
    async (state) => {
      setupAttempt(state, null);
      await expect(attemptStore.ingest(session, terminal)).rejects.toMatchObject({
        status: 409,
        code: "ATTEMPT_NOT_ACTIVE",
      });
      expect(update).not.toHaveBeenCalled();
      expect(transition).not.toHaveBeenCalled();
    },
  );

  it("refuses an upload after an interrupted offer without START", async () => {
    setupAttempt("reconcile_required", null);
    await expect(upload("draft")).rejects.toMatchObject({
      status: 409,
      code: "ATTEMPT_NOT_ACTIVE",
    });
    expect(appendArtifact).not.toHaveBeenCalled();
  });

  it("does not infer an execution reference from an exit proof during settlement", async () => {
    setupAttempt("queued", null);
    await expect(settleNodeAttempt(settlement, {
      ...ref, status: "failed", exitProof: terminal.data.exitProof,
      evidenceIds: [], outputs: {}, usage: {},
    })).rejects.toMatchObject({ status: 409, code: "ATTEMPT_NOT_ACTIVE" });
    expect(update).not.toHaveBeenCalled();
  });

  it.each(["queued", "stopping", "reconcile_required"])(
    "settles a terminal with a committed execution reference in %s",
    async (state) => {
      const { set } = setupAttempt(state, ref.attemptId);
      await expect(attemptStore.ingest(session, terminal)).resolves.toEqual({
        ackedSeq: 1, cleanupWorkspace: false,
      });
      expect(set).toHaveBeenCalledWith(expect.objectContaining({
        state: state === "stopping" ? "cancelled" : "failed",
        releasedAt: expect.any(Date),
        releaseEvidence: expect.objectContaining({ executionRef: ref.attemptId }),
      }));
    },
  );

  it("preserves the exact bytes of ordinary PRD paths and URLs", async () => {
    setupAttempt("running", ref.attemptId);
    const text = "路径 /api/orders\r\nhttps://example.invalid/需求";
    await expect(upload(text)).resolves.toMatchObject({
      sha256: sha256Hex(text), bytes: Buffer.byteLength(text), portKey: "prd",
    });
    expect(appendArtifact).toHaveBeenCalledOnce();
  });

  it.each(["password=fixture", '{"password":"fixture"}'])(
    "checks artifact content on the server even with a valid digest (%s)", async (text) => {
    setupAttempt("running", ref.attemptId);
    await expect(upload(text)).rejects.toMatchObject({
      status: 400,
      code: "ARTIFACT_SECRET_DETECTED",
    });
    expect(appendArtifact).not.toHaveBeenCalled();
  });

  it("fails and releases an old optional-output attempt with no PRD", async () => {
    const { graph, set } = setupAttempt("running", ref.attemptId);
    graph.nodes[0]!.outputs[0]!.required = false;
    await settleNodeAttempt(settlement, {
      ...ref, status: "succeeded", exitProof: terminal.data.exitProof,
      evidenceIds: [], outputs: {}, usage: {},
    });
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      state: "failed", errorCode: "PORT_CARDINALITY_INVALID", releasedAt: expect.any(Date),
    }));
    expect(transition).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      disposition: "blocked", dispositionReason: "PORT_CARDINALITY_INVALID",
    });
  });
});
