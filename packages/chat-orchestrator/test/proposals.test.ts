import assert from "node:assert/strict";
import { test } from "node:test";
import { computeTargetFingerprint } from "../src/index.ts";
import type {
  ProjectBindingFingerprint,
  ProjectFingerprintTarget,
  TaskFingerprintTarget,
} from "../src/index.ts";

const timestamp = "2026-12-05T18:00:00.000Z";
const binding = {
  repoId: "repo",
  repoUrl: null,
  baseBranch: "main",
  readyColumnId: "ready",
  inProgressColumnId: "progress",
  inReviewColumnId: "review",
  doneColumnId: "done",
  blockedColumnId: null,
  updatedAt: timestamp,
} satisfies ProjectBindingFingerprint;
const task = {
  kind: "task",
  projectId: "project",
  binding,
  task: {
    id: "ticket",
    status: "to-do",
    columnId: "ready",
    statusRevision: 0,
    title: "Title",
    description: "Details",
    priority: "low",
    updatedAt: timestamp,
  },
  relations: [
    {
      id: "in",
      sourceTaskId: "parent",
      targetTaskId: "ticket",
      relationType: "blocks",
      createdAt: timestamp,
    },
    {
      id: "out",
      sourceTaskId: "ticket",
      targetTaskId: "child",
      relationType: "subtask",
      createdAt: timestamp,
    },
  ],
} satisfies TaskFingerprintTarget;

test("task fingerprints are canonical across property insertion order, edge order and timestamp representation", () => {
  const fingerprint = computeTargetFingerprint(task);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(
    computeTargetFingerprint({
      ...task,
      task: {
        updatedAt: new Date(timestamp),
        id: "ticket",
        title: "Title",
        statusRevision: 0,
        columnId: "ready",
        status: "to-do",
        priority: "low",
        description: "Details",
      },
      relations: [...task.relations].reverse(),
    }),
    fingerprint,
  );
});

test("any tracked task field, incoming or outgoing edge or project binding change alters the fingerprint", () => {
  const fingerprint = computeTargetFingerprint(task);
  for (const fields of [
    { status: "done" },
    { columnId: null },
    { statusRevision: 1 },
    { title: "Changed" },
    { description: null },
    { priority: "high" },
    { updatedAt: "2026-12-05T18:00:01.000Z" },
  ])
    assert.notEqual(
      computeTargetFingerprint({ ...task, task: { ...task.task, ...fields } }),
      fingerprint,
    );
  for (const edge of task.relations) {
    assert.notEqual(
      computeTargetFingerprint({
        ...task,
        relations: task.relations.filter(({ id }) => id !== edge.id),
      }),
      fingerprint,
    );
    assert.notEqual(
      computeTargetFingerprint({
        ...task,
        relations: task.relations.map((item) =>
          item.id === edge.id ? { ...item, relationType: "changed" } : item,
        ),
      }),
      fingerprint,
    );
  }
  assert.notEqual(
    computeTargetFingerprint({
      ...task,
      binding: { ...binding, baseBranch: "other" },
    }),
    fingerprint,
  );
  assert.notEqual(
    computeTargetFingerprint({ ...task, binding: null }),
    fingerprint,
  );
});

test("batch creation fingerprint covers project columns and existing dependency targets", () => {
  const columns = [
    {
      id: "ready",
      name: "Ready",
      slug: "ready",
      position: 0,
      isFinal: false,
      updatedAt: timestamp,
    },
    {
      id: "done",
      name: "Done",
      slug: "done",
      position: 1,
      isFinal: true,
      updatedAt: timestamp,
    },
  ];
  const target: ProjectFingerprintTarget = {
    kind: "project",
    projectId: "project",
    columns,
    binding,
    dependencyTasks: [task],
  };
  const fingerprint = computeTargetFingerprint(target);
  assert.equal(
    computeTargetFingerprint({ ...target, columns: [...columns].reverse() }),
    fingerprint,
  );
  assert.notEqual(
    computeTargetFingerprint({ ...target, columns: columns.slice(0, 1) }),
    fingerprint,
  );
  assert.notEqual(
    computeTargetFingerprint({
      ...target,
      columns: columns.map((column) => ({
        ...column,
        isFinal: !column.isFinal,
      })),
    }),
    fingerprint,
  );
  assert.notEqual(
    computeTargetFingerprint({
      ...target,
      dependencyTasks: [{ ...task, task: { ...task.task, statusRevision: 1 } }],
    }),
    fingerprint,
  );
});

test("optional workflow columns alter both fingerprints, and omitted columns equal null", () => {
  const project = { kind: "project", projectId: task.projectId, columns: [], binding } satisfies ProjectFingerprintTarget;
  for (const target of [task, project]) {
    const original = computeTargetFingerprint(target);
    assert.equal(computeTargetFingerprint({ ...target, binding: { ...binding, backlogColumnId: null, humanAcceptanceColumnId: null } }), original);
    for (const change of [{ backlogColumnId: "backlog" }, { humanAcceptanceColumnId: "acceptance" }]) {
      assert.notEqual(computeTargetFingerprint({ ...target, binding: { ...binding, ...change } }), original);
    }
  }
});
