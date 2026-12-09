import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  delete: vi.fn(),
  select: vi.fn(),
  queueStorageCleanup: vi.fn(),
  retryStorageCleanup: vi.fn(),
  publishEvent: vi.fn(),
  getProjectSubtaskParentProjects: vi.fn(),
}));
vi.mock("../../../apps/api/src/orbyt/v2-project-writer", async (original) => ({
  ...await original<typeof import("../../../apps/api/src/orbyt/v2-project-writer")>(),
  lockProjectCascadeTx: async () => new Set(["project-1"]),
}));
vi.mock("../../../apps/api/src/database", () => ({
  default: {
    query: { projectTable: { findFirst: mocks.findFirst } },
    transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ select: mocks.select, delete: mocks.delete }),
  },
}));
vi.mock("../../../apps/api/src/storage/cleanup-queue", () => ({
  queueStorageCleanup: mocks.queueStorageCleanup,
  retryStorageCleanup: mocks.retryStorageCleanup,
}));
vi.mock("../../../apps/api/src/events", () => ({
  publishEvent: mocks.publishEvent,
}));
vi.mock("../../../apps/api/src/task/get-subtask-parent-projects", () => ({
  getProjectSubtaskParentProjects: mocks.getProjectSubtaskParentProjects,
}));
import deleteProject from "../../../apps/api/src/project/controllers/delete-project";
function seed(backgroundObjectKey: string | null, assets: string[] = [], unreleasedRunIds: string[] = []) {
  const project = {
    id: "project-1",
    workspaceId: "workspace-1",
    backgroundObjectKey,
  };
  mocks.select
    .mockReturnValueOnce({
      from: () => ({ where: () => ({ for: async () => [project] }) }),
    })
    .mockReturnValueOnce({
      from: () => ({ where: () => ({ limit: async () => unreleasedRunIds.map(runId => ({ runId })) }) }),
    })
    .mockReturnValueOnce({from: () => ({where: async () => []})})
    .mockReturnValueOnce({
      from: () => ({
        where: async () => assets.map((objectKey) => ({ objectKey })),
      }),
    });
  mocks.delete.mockReturnValue({
    where: () => ({ returning: async () => [project] }),
  });
}
describe("deleteProject", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.select.mockReset();
    mocks.findFirst.mockResolvedValue({
      id: "project-1",
      workspaceId: "workspace-1",
      tasks: [],
    });
    mocks.getProjectSubtaskParentProjects.mockResolvedValue([
      { projectId: "parent-project" },
    ]);
    mocks.retryStorageCleanup.mockResolvedValue({ degraded: false });
  });
  it("queues all attachment keys and the background before the cascade", async () => {
    seed("background", ["attachment-a", "attachment-b"]);
    await deleteProject("project-1", "workspace-1");
    expect(mocks.queueStorageCleanup).toHaveBeenCalledWith(expect.anything(), [
      "attachment-a",
      "attachment-b",
      "background",
    ]);
    expect(mocks.queueStorageCleanup.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.delete.mock.invocationCallOrder[0],
    );
    expect(mocks.publishEvent).toHaveBeenCalledWith("subtask-parents.refresh", {
      projects: [{ projectId: "parent-project" }],
    });
  });
  it("still succeeds while durable cleanup waits for storage recovery", async () => {
    seed("background");
    mocks.retryStorageCleanup.mockRejectedValue(
      new Error("storage unavailable"),
    );
    await expect(
      deleteProject("project-1", "workspace-1"),
    ).resolves.toMatchObject({ id: "project-1" });
  });
  it("blocks the cascade and skips storage cleanup while a runtime execution is unreleased", async () => {
    seed("background", ["attachment"], ["run-1"]);
    await expect(deleteProject("project-1", "workspace-1")).rejects.toMatchObject({
      status: 409,
      message: "Cannot delete or move tasks with active or unreleased runtime executions",
    });
    expect(mocks.queueStorageCleanup).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
    expect(mocks.publishEvent).not.toHaveBeenCalled();
  });
});
