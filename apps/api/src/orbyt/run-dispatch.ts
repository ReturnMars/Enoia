import { and, eq } from "drizzle-orm";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import type { RunSnapshot } from "@orbyt/protocol";
import { projectTable as projects, taskTable as tasks } from "../database/schema";
import type { ProjectOrbytBinding } from "../database/orbyt-schema";
import { resolveBoundCommit } from "./chat-repository";
import { roleToolConstraints } from "@orbyt/workflow-engine";
import { assertExecutionScope } from "./access";
import { gitTarget } from "./delivery-service";
import type { OrbytTransaction } from "./guards";
import { assembleRunSnapshot } from "./run-snapshot";
import type { OrbytService } from "./service";
import { resolveProjectRoleTemplate } from "./workflow-settings";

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
  options: Pick<RunSnapshot, "runId" | "baseCommit" | "role" | "agent" | "testCommand"> & Partial<Pick<RunSnapshot, "timeoutSec" | "allowedPathsHint">>) {
  const [project] = await database.select({ slug: projects.slug }).from(projects)
    .where(and(eq(projects.id, binding.projectId), eq(projects.workspaceId, binding.workspaceId)));
  if (!project) throw new SchedulerError("NOT_FOUND");
  if (task.number === null) throw new SchedulerError("INVALID_STATE", "Task has no project number");
  const root = process.env.ORBYT_CHAT_REPO_ROOT;
  const checkout = root && process.env.ORBYT_CHAT_REPO_ID === binding.repoId ? { repoId: binding.repoId, root, allowedRoot: root } : undefined;
  const template = await resolveProjectRoleTemplate(database, binding, options.role);
  return assembleRunSnapshot({ ...options, projectId: binding.projectId, repoId: binding.repoId, baseBranch: binding.baseBranch,
    task: { ...task, number: task.number, projectSlug: project.slug }, checkout, template,
    deliveryEnabled: roleToolConstraints(options.role).allowDelivery && Boolean(binding.gitProvider === "github" && binding.gitCredentialCiphertext && binding.repoUrl) });
}
