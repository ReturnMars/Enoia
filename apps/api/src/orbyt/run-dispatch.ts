import { and, eq } from "drizzle-orm";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import type { RunSnapshot } from "@orbyt/protocol";
import { projectTable as projects, taskTable as tasks } from "../database/schema";
import { taskCandidatesTable as candidates, taskWorkflowStatesTable as states, type ProjectOrbytBinding } from "../database/orbyt-schema";
import { resolveBoundCommit } from "./chat-repository";
import { roleToolConstraints } from "@orbyt/workflow-engine";
import { assertExecutionScope, ExecutionError } from "./access";
import { gitTarget } from "./delivery-service";
import type { OrbytTransaction } from "./guards";
import { assembleRunSnapshot } from "./run-snapshot";
import type { OrbytService } from "./service";
import { resolveProjectRoleTemplate } from "./workflow-settings";
import { reviewable, routingConfig } from "./workflow-router";

export async function resolveDispatchBase(service: OrbytService, binding: ProjectOrbytBinding) {
  try { return await resolveBoundCommit(binding.repoId, binding.baseBranch); }
  catch (error) {
    if (!binding.repoUrl || !binding.gitCredentialCiphertext) throw error;
    await assertExecutionScope(binding.workspaceId, binding.projectId);
    return service.delivery.adapter.resolveBaseCommit(gitTarget(binding));
  }
}

export async function buildDispatchSnapshot(database: Pick<OrbytTransaction, "select">, binding: ProjectOrbytBinding,
  task: Pick<typeof tasks.$inferSelect, "id" | "title" | "description" | "number">,
  options: Pick<RunSnapshot, "runId" | "role" | "agent" | "testCommand"> & Partial<Pick<RunSnapshot, "baseCommit" | "timeoutSec" | "allowedPathsHint">> &
    { nodeAgents?: readonly string[]; expectedCandidateId?: string }) {
  const [project] = await database.select({ slug: projects.slug }).from(projects)
    .where(and(eq(projects.id, binding.projectId), eq(projects.workspaceId, binding.workspaceId)));
  if (!project) throw new SchedulerError("NOT_FOUND");
  if (task.number === null) throw new SchedulerError("INVALID_STATE", "Task has no project number");
  const root = process.env.ORBYT_CHAT_REPO_ROOT;
  const checkout = root && process.env.ORBYT_CHAT_REPO_ID === binding.repoId ? { repoId: binding.repoId, root, allowedRoot: root } : undefined;
  const template = await resolveProjectRoleTemplate(database, binding, options.role);
  const readOnly = roleToolConstraints(options.role).readOnly;
  const [candidate] = readOnly ? await database.select().from(candidates).where(and(eq(candidates.taskId, task.id),
    eq(candidates.workspaceId, binding.workspaceId), eq(candidates.projectId, binding.projectId), eq(candidates.isCurrent, true))) : [];
  if (readOnly && options.expectedCandidateId !== undefined && options.expectedCandidateId !== candidate?.candidateId)
    throw new ExecutionError(409, "STALE_CANDIDATE");
  if (readOnly && (!reviewable(candidate ?? null) || candidate?.repoId !== binding.repoId))
    throw new SchedulerError("INVALID_STATE", "A reviewable current candidate is required");
  const agents = [...(options.nodeAgents ?? [])].sort();
  const agent = options.agent ?? agents.find(value => value !== candidate?.sourceAgent) ?? agents[0];
  if (options.nodeAgents && (!agent || !agents.includes(agent)))
    throw new SchedulerError("INVALID_STATE", "Runtime does not advertise the requested agent");
  const heterogeneousFallback = !candidate?.sourceAgent || agent === candidate.sourceAgent;
  if (candidate && heterogeneousFallback && (await routingConfig(database, binding)).requireHeterogeneousReview)
    throw new ExecutionError(409, "HETEROGENEOUS_NODE_REQUIRED");
  const [state] = readOnly ? [] : await database.select({ rework: states.pendingReworkContext }).from(states)
    .where(and(eq(states.taskId, task.id), eq(states.projectId, binding.projectId)));
  const baseCommit = candidate?.baseCommit ?? options.baseCommit;
  if (!baseCommit) throw new SchedulerError("INVALID_STATE", "A base commit is required");
  return assembleRunSnapshot({ ...options, agent, projectId: binding.projectId, repoId: binding.repoId, baseBranch: binding.baseBranch,
    task: { ...task, number: task.number, projectSlug: project.slug }, checkout, template, baseCommit, rework: state?.rework ?? undefined,
    candidate: candidate && { candidateId: candidate.candidateId, candidateCommit: candidate.headCommit,
      candidateBundleSha256: candidate.bundleSha256 ?? undefined, sourceRunId: candidate.sourceRunId,
      heterogeneousFallback,
      handoffSummary: candidate.handoffSummary, diffSummary: candidate.diffSummary, testSummary: candidate.testSummary },
    deliveryEnabled: roleToolConstraints(options.role).allowDelivery && Boolean(binding.gitProvider === "github" && binding.gitCredentialCiphertext && binding.repoUrl) });
}
