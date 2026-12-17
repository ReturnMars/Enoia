import { and, eq } from "drizzle-orm";
import { SchedulerError } from "@enoia/runtime-scheduler";
import type { RunSnapshot } from "@enoia/protocol";
import { projectTable as projects, taskTable as tasks } from "../database/schema";
import { taskCandidatesTable as candidates, taskWorkflowStatesTable as states, type ProjectEnoiaBinding } from "../database/enoia-schema";
import { resolveBoundCommit } from "./chat-repository";
import { roleToolConstraints } from "@enoia/workflow-engine";
import { ExecutionError } from "./access";
import type { EnoiaTransaction } from "./guards";
import { assembleRunSnapshot } from "./run-snapshot";
import type { EnoiaService } from "./service";
import { resolveProjectRoleTemplate, routingConfig } from "./workflow-settings";

type Reader = Pick<EnoiaTransaction, "select">;
export type Candidate = typeof candidates.$inferSelect;

export async function currentCandidate(database: Reader, task: { id: string; projectId: string },
  workspaceId: string, expectedCandidateId?: string) {
  const [candidate] = await database.select().from(candidates).where(and(eq(candidates.workspaceId, workspaceId),
    eq(candidates.projectId, task.projectId), eq(candidates.taskId, task.id), eq(candidates.isCurrent, true)));
  if (expectedCandidateId !== undefined && expectedCandidateId !== candidate?.candidateId)
    throw new ExecutionError(409, "STALE_CANDIDATE");
  return candidate ?? null;
}

export function reviewable(candidate: Candidate | null): candidate is Candidate {
  return candidate !== null && !["accepted", "human_rejected", "superseded", "changes_requested", "blocked"].includes(candidate.status);
}

export async function reviewFallback(database: Reader, binding: ProjectEnoiaBinding, candidate: Candidate, agent?: string) {
  const fallback = !candidate.sourceAgent || agent === candidate.sourceAgent;
  if (fallback && (await routingConfig(database, binding)).requireHeterogeneousReview)
    throw new ExecutionError(409, "HETEROGENEOUS_NODE_REQUIRED");
  return fallback;
}

export async function resolveDispatchBase(service: EnoiaService, binding: ProjectEnoiaBinding) {
  try { return await resolveBoundCommit(binding.repoId, binding.baseBranch); }
  catch (error) {
    if (!binding.repoUrl || !binding.gitCredentialCiphertext) throw error;
    return service.delivery.resolveRemoteBase(binding);
  }
}

export async function buildDispatchSnapshot(database: Reader, binding: ProjectEnoiaBinding,
  task: Pick<typeof tasks.$inferSelect, "id" | "title" | "description" | "number">,
  options: Pick<RunSnapshot, "runId" | "role" | "agent" | "testCommand"> & Partial<Pick<RunSnapshot, "baseCommit" | "timeoutSec" | "allowedPathsHint">> &
    { nodeAgents?: readonly string[]; expectedCandidateId?: string }) {
  const [project] = await database.select({ slug: projects.slug }).from(projects)
    .where(and(eq(projects.id, binding.projectId), eq(projects.workspaceId, binding.workspaceId)));
  if (!project) throw new SchedulerError("NOT_FOUND");
  if (task.number === null) throw new SchedulerError("INVALID_STATE", "Task has no project number");
  const root = process.env.ENOIA_CHAT_REPO_ROOT;
  const checkout = root && process.env.ENOIA_CHAT_REPO_ID === binding.repoId ? { repoId: binding.repoId, root, allowedRoot: root } : undefined;
  const template = await resolveProjectRoleTemplate(database, binding, options.role);
  const { readOnly, allowDelivery } = roleToolConstraints(options.role);
  const candidate = readOnly ? await currentCandidate(database, { id: task.id, projectId: binding.projectId },
    binding.workspaceId, options.expectedCandidateId) : null;
  if (readOnly && (!reviewable(candidate) || candidate.repoId !== binding.repoId))
    throw new SchedulerError("INVALID_STATE", "A reviewable current candidate is required");
  const agents = [...(options.nodeAgents ?? [])].sort();
  const agent = options.agent ?? agents.find(value => value !== candidate?.sourceAgent) ?? agents[0];
  if (options.nodeAgents && (!agent || !agents.includes(agent)))
    throw new SchedulerError("INVALID_STATE", "Runtime does not advertise the requested agent");
  const [state] = readOnly ? [] : await database.select({ rework: states.pendingReworkContext }).from(states)
    .where(and(eq(states.taskId, task.id), eq(states.projectId, binding.projectId)));
  const baseCommit = candidate?.baseCommit ?? options.baseCommit;
  if (!baseCommit) throw new SchedulerError("INVALID_STATE", "A base commit is required");
  return assembleRunSnapshot({ ...options, agent, projectId: binding.projectId, repoId: binding.repoId, baseBranch: binding.baseBranch,
    task: { ...task, number: task.number, projectSlug: project.slug }, checkout, template, baseCommit, rework: state?.rework ?? undefined,
    candidate: candidate ? { candidateId: candidate.candidateId, candidateCommit: candidate.headCommit,
      candidateBundleSha256: candidate.bundleSha256 ?? undefined, sourceRunId: candidate.sourceRunId,
      heterogeneousFallback: await reviewFallback(database, binding, candidate, agent),
      handoffSummary: candidate.handoffSummary, diffSummary: candidate.diffSummary, testSummary: candidate.testSummary } : undefined,
    deliveryEnabled: allowDelivery && Boolean(binding.gitProvider === "github" && binding.gitCredentialCiphertext && binding.repoUrl) });
}
