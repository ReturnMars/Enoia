import { assertLegacyWriterAllowedTx } from "./v2-project-writer";
import { GitAdapterError, assertBaseBranch, encryptGitCredential, parseGitHubRepoUrl } from "@enoia/git-adapter";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { SchedulerError } from "@enoia/runtime-scheduler";
import { workflowIdSchema } from "@enoia/workflow-engine";
import { z } from "zod";
import db from "../database";
import { projectEnoiaBindingsTable as bindings, ticketRunsTable as runs } from "../database/enoia-schema";
import { columnTable as columns, projectTable as projects, workspaceTable as workspaces } from "../database/schema";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import { assertProjectActive, assertProjectVisible, ExecutionError, isWorkspaceManager, workspaceRole } from "./access";
import type { EnoiaTransaction } from "./guards";

const id = workflowIdSchema;
const repoUrlInput = z.string().trim().min(1).max(2048).refine(value => !value.includes("\0"));
const token = z.string().regex(/^[\x21-\x7e]{1,4096}$/);
const mode = z.enum(["pat", "github_app"]);
export const bindingInput = z.strictObject({ repoId: id, repoUrl: repoUrlInput.nullable().optional(), baseBranch: id.optional(),
  readyColumnId: id, inProgressColumnId: id, inReviewColumnId: id, doneColumnId: id, blockedColumnId: id,
  backlogColumnId: id.nullable().optional(), humanAcceptanceColumnId: id.nullable().optional(),
  gitAuthMode: mode.nullable().optional(), gitAuthToken: token.optional(), clearGitCredential: z.boolean().optional(), gitPrDraft: z.boolean().optional(),
}).refine(input => !input.gitAuthToken || !input.clearGitCredential);
export const testGitInput = z.strictObject({ gitAuthToken: token.optional(), gitAuthMode: mode.optional(), repoUrl: repoUrlInput.optional(), baseBranch: id.optional() });
export const publicBindingFields = {
  projectId: bindings.projectId, workspaceId: bindings.workspaceId, repoId: bindings.repoId, repoUrl: bindings.repoUrl, baseBranch: bindings.baseBranch,
  readyColumnId: bindings.readyColumnId, inProgressColumnId: bindings.inProgressColumnId, inReviewColumnId: bindings.inReviewColumnId,
  backlogColumnId: bindings.backlogColumnId, humanAcceptanceColumnId: bindings.humanAcceptanceColumnId,
  doneColumnId: bindings.doneColumnId, blockedColumnId: bindings.blockedColumnId, gitProvider: bindings.gitProvider, gitAuthMode: bindings.gitAuthMode,
  gitCredentialMask: bindings.gitCredentialMask, gitPrDraft: bindings.gitPrDraft, createdAt: bindings.createdAt, updatedAt: bindings.updatedAt,
};

export function publicBinding(row: { gitCredentialMask: string | null }) {
  return { hasGitCredential: row.gitCredentialMask !== null };
}

export async function checkBindingProject(workspaceId: string, projectId: string, userId: string, role: string,
  write = false, tx?: EnoiaTransaction) {
  const database = tx ?? db;
  const query = database.select({ archivedAt: projects.archivedAt }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
  const [project] = await (write && tx ? query.for("no key update") : query);
  if (!project) throw new SchedulerError("NOT_FOUND");
  await assertProjectVisible(userId, projectId, database);
  assertProjectActive(project.archivedAt);
  if (write && !isWorkspaceManager(role) && !await roleHasWorkspacePermission(workspaceId, role, { project: ["update"] }, database))
    throw new SchedulerError("FORBIDDEN");
}

export async function saveBinding(workspaceId: string, projectId: string, userId: string, input: z.infer<typeof bindingInput>) {
  return db.transaction(async tx => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("share");
    await checkBindingProject(workspaceId, projectId, userId, await workspaceRole(workspaceId, userId, tx), true, tx);
    await assertLegacyWriterAllowedTx(tx, workspaceId, projectId);
    const { gitAuthToken, clearGitCredential, ...fields } = input;
    const [previous] = await tx.select().from(bindings).where(eq(bindings.projectId, projectId)).for("update");
    const values = { ...fields,
      backlogColumnId: fields.backlogColumnId === undefined ? previous?.backlogColumnId ?? null : fields.backlogColumnId,
      humanAcceptanceColumnId: fields.humanAcceptanceColumnId === undefined ? previous?.humanAcceptanceColumnId ?? null : fields.humanAcceptanceColumnId,
    };
    const ids = [values.backlogColumnId, values.readyColumnId, values.inProgressColumnId, values.inReviewColumnId,
      values.humanAcceptanceColumnId, values.doneColumnId, values.blockedColumnId].filter(value => value !== null);
    if (new Set(ids).size !== ids.length) throw new ExecutionError(400, "BINDING_COLUMNS_DUPLICATE");
    const valid = await tx.select({ id: columns.id }).from(columns).where(and(eq(columns.projectId, projectId), inArray(columns.id, ids)))
      .orderBy(asc(columns.id)).for("key share");
    if (valid.length !== ids.length) throw new ExecutionError(400, "BINDING_COLUMNS_INVALID");
    const repoUrl = values.repoUrl === undefined ? previous?.repoUrl ?? null : values.repoUrl ? parseGitHubRepoUrl(values.repoUrl).normalizedRepoUrl : null;
    const baseBranch = values.baseBranch ?? previous?.baseBranch ?? "main";
    assertBaseBranch(baseBranch);
    const repoChanged = (previous?.repoUrl ?? null) !== repoUrl;
    const activeChange = !previous || repoChanged || previous.repoId !== values.repoId || previous.baseBranch !== baseBranch ||
      previous.inProgressColumnId !== values.inProgressColumnId || previous.inReviewColumnId !== values.inReviewColumnId ||
      previous.blockedColumnId !== values.blockedColumnId || previous.readyColumnId !== values.readyColumnId ||
      previous.doneColumnId !== values.doneColumnId || previous.backlogColumnId !== values.backlogColumnId ||
      previous.humanAcceptanceColumnId !== values.humanAcceptanceColumnId;
    if (activeChange) {
      const [active] = await tx.select({ runId: runs.runId }).from(runs).where(and(eq(runs.projectId, projectId), isNull(runs.releasedAt))).limit(1);
      if (active) throw new ExecutionError(409, "ACTIVE_RUNS_EXIST");
    }
    const hasCredential = Boolean(previous?.gitCredentialCiphertext);
    if (repoChanged && hasCredential && !gitAuthToken && !clearGitCredential) throw new ExecutionError(400, "GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE");
    const gitAuthMode = values.gitAuthMode === undefined ? previous?.gitAuthMode ?? (gitAuthToken ? "pat" : null) : values.gitAuthMode;
    if (hasCredential && !gitAuthToken && !clearGitCredential && gitAuthMode !== previous?.gitAuthMode)
      throw new ExecutionError(400, "GIT_CREDENTIAL_REQUIRED_ON_AUTH_MODE_CHANGE");
    if (gitAuthToken && (!repoUrl || !gitAuthMode)) throw new ExecutionError(400, "GIT_REPOSITORY_REQUIRED");
    if (gitAuthToken && gitAuthMode === "github_app") throw new GitAdapterError("UNSUPPORTED_AUTH_MODE");
    const credential = gitAuthToken && repoUrl ? encryptGitCredential(gitAuthToken, { workspaceId, projectId, normalizedRepoUrl: repoUrl }) : null;
    const savedValues = { ...values, repoUrl, baseBranch, gitAuthMode: repoUrl ? gitAuthMode : null, gitProvider: repoUrl ? "github" as const : null,
      gitPrDraft: values.gitPrDraft ?? previous?.gitPrDraft ?? false,
      ...(credential || clearGitCredential ? { gitCredentialKeyId: credential?.keyId ?? null, gitCredentialNonce: credential?.nonce ?? null,
        gitCredentialTag: credential?.tag ?? null, gitCredentialCiphertext: credential?.ciphertext ?? null, gitCredentialMask: credential?.mask ?? null } : {}),
    };
    const [saved] = await tx.insert(bindings).values({ workspaceId, projectId, ...savedValues })
      .onConflictDoUpdate({ target: bindings.projectId, set: savedValues }).returning(publicBindingFields);
    return { ...saved!, ...publicBinding(saved!) };
  });
}
