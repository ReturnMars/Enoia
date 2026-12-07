import { createHash } from "node:crypto";

export type { ProposalAction } from "./tools.ts";

export type ChatProposalStatus =
  | "pending"
  | "executed"
  | "cancelled"
  | "expired"
  | "conflict";

export interface PendingChatProposal {
  readonly proposalId: string;
  readonly status: "pending";
  readonly expiresAt: string;
  readonly targetFingerprint: string;
}

export interface TaskRelationEdge {
  readonly id: string;
  readonly sourceTaskId: string;
  readonly targetTaskId: string;
  readonly relationType: string;
  readonly createdAt: string | Date;
}

export interface ProjectBindingFingerprint {
  readonly repoId: string;
  readonly repoUrl: string | null;
  readonly baseBranch: string;
  readonly readyColumnId: string;
  readonly backlogColumnId?: string | null;
  readonly inProgressColumnId: string;
  readonly inReviewColumnId: string;
  readonly humanAcceptanceColumnId?: string | null;
  readonly doneColumnId: string;
  readonly blockedColumnId: string | null;
  readonly updatedAt: string | Date;
}

export interface TaskFingerprintTarget {
  readonly kind: "task";
  readonly projectId: string;
  readonly task: {
    readonly id: string;
    readonly status: string;
    readonly columnId: string | null;
    readonly statusRevision: number;
    readonly title: string;
    readonly description: string | null;
    readonly priority: string;
    readonly updatedAt: string | Date;
  };
  readonly relations: readonly TaskRelationEdge[];
  readonly binding: ProjectBindingFingerprint | null;
  readonly columns?: ProjectFingerprintTarget["columns"];
}

export interface ProjectFingerprintTarget {
  readonly kind: "project";
  readonly projectId: string;
  readonly columns: readonly {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly position: number;
    readonly isFinal: boolean;
    readonly updatedAt: string | Date;
  }[];
  readonly binding: ProjectBindingFingerprint | null;
  readonly dependencyTasks?: readonly TaskFingerprintTarget[];
}

export type TargetFingerprintInput =
  | TaskFingerprintTarget
  | ProjectFingerprintTarget;

function iso(value: string | Date): string {
  return new Date(value).toISOString();
}

function bindingTuple(binding: ProjectBindingFingerprint | null) {
  if (!binding) return null;
  return [
    binding.repoId,
    binding.repoUrl,
    binding.baseBranch,
    binding.backlogColumnId ?? null,
    binding.readyColumnId,
    binding.inProgressColumnId,
    binding.inReviewColumnId,
    binding.humanAcceptanceColumnId ?? null,
    binding.doneColumnId,
    binding.blockedColumnId,
    iso(binding.updatedAt),
  ];
}

function taskTuple({
  projectId,
  task,
  relations,
  binding,
  columns,
}: TaskFingerprintTarget) {
  return [
    "task",
    projectId,
    task.id,
    task.status,
    task.columnId,
    task.statusRevision,
    task.title,
    task.description,
    task.priority,
    iso(task.updatedAt),
    bindingTuple(binding),
    relations
      .filter(
        ({ sourceTaskId, targetTaskId }) =>
          sourceTaskId === task.id || targetTaskId === task.id,
      )
      .map((edge) =>
        JSON.stringify([
          edge.id,
          edge.sourceTaskId,
          edge.targetTaskId,
          edge.relationType,
          iso(edge.createdAt),
        ]),
      )
      .sort(),
    ...(columns === undefined ? [] : [columnTuples(columns)]),
  ];
}

function columnTuples(columns: ProjectFingerprintTarget["columns"]) {
  return columns
    .map((column) =>
      JSON.stringify([
        column.id,
        column.name,
        column.slug,
        column.position,
        column.isFinal,
        iso(column.updatedAt),
      ]),
    )
    .sort();
}

export function computeTargetFingerprint(
  target: TargetFingerprintInput,
): string {
  const payload =
    target.kind === "task"
      ? taskTuple(target)
      : [
          "project",
          target.projectId,
          bindingTuple(target.binding),
          columnTuples(target.columns),
          (target.dependencyTasks ?? [])
            .map((task) => JSON.stringify(taskTuple(task)))
            .sort(),
        ];
  return createHash("sha256")
    .update(JSON.stringify(["v1", payload]))
    .digest("hex");
}
