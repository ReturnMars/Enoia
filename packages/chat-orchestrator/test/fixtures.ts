import type {
  ChatContextRequest,
  ChatContextSnapshot,
  RuntimeNodeSnapshot,
} from "../src/index.ts";

export const taskScope: ChatContextRequest = {
  workspaceId: "workspace",
  userId: "member",
  scope: { kind: "task", projectId: "project", taskId: "current" },
};
export const node: RuntimeNodeSnapshot = {
  nodeId: "runtime",
  name: "Builder",
  status: "online",
  agents: ["agent"],
  maxConcurrency: 4,
  activeRunCount: 1,
  lastSeenAt: "2026-12-05T20:00:00Z",
};
export const run = {
  runId: "run",
  taskId: "current",
  status: "failed",
  diffSummary: "one file changed",
  logSummary: "redacted log summary",
};

export const snapshot = {
  controlPlane: {
    workspace: { id: "workspace", name: "Workspace" },
    projects: [
      { id: "project", name: "Primary" },
      { id: "other-project", name: "Other" },
    ],
    columns: [
      {
        id: "todo",
        projectId: "project",
        name: "To do",
        slug: "to-do",
        position: 0,
        isFinal: false,
      },
    ],
    tasks: [
      {
        id: "current",
        projectId: "project",
        title: "Current task",
        description: "Task details",
        constraints: ["Preserve scope"],
        status: "to-do",
        columnId: "todo",
        priority: "high",
        blocked: true,
      },
      {
        id: "parent",
        projectId: "project",
        title: "Parent",
        status: "in-progress",
        columnId: null,
        priority: "low",
        blocked: true,
      },
      {
        id: "root",
        projectId: "project",
        title: "Root",
        status: "to-do",
        columnId: null,
        priority: "low",
        blocked: false,
      },
      {
        id: "other-task",
        projectId: "other-project",
        title: "Other task",
        status: "to-do",
        columnId: null,
        priority: "low",
        blocked: false,
      },
    ],
    relations: [
      {
        sourceTaskId: "parent",
        targetTaskId: "current",
        relationType: "blocks",
      },
      { sourceTaskId: "root", targetTaskId: "parent", relationType: "blocks" },
    ],
    projectBindings: [],
    recentTaskComments: [
      {
        taskId: "current",
        summary: "A recent comment",
        createdAt: "2026-12-05T20:00:00Z",
      },
    ],
  },
  executionPlane: {
    nodes: [node, { ...node, nodeId: "offline", status: "offline" }],
    runs: [run],
  },
  repositoryIndex: {
    entries: [
      {
        kind: "agents",
        repoId: "repo",
        commit: "abcdef",
        path: "src/AGENTS.md",
        summary: "Use existing conventions",
      },
      {
        kind: "skill",
        repoId: "repo",
        commit: "abcdef",
        path: "skills/qa/SKILL.md",
        summary: "Run focused checks",
      },
    ],
  },
} satisfies ChatContextSnapshot;
