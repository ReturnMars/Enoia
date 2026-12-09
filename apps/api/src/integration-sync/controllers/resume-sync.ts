import { and, eq, sql } from "drizzle-orm";
import { externalLinkTable as links, projectTable as projects, taskTable as tasks } from "../../database/schema";
import { readDeliveryModeTx } from "../../orbyt/v2-project-writer";
import type { OrbytTransaction } from "../../orbyt/guards";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import { publishEvent } from "../../events";
import { updateExternalLink } from "../../plugins/github/services/link-manager";
import { withSyncLease } from "../../plugins/sync/lease";
import { SyncLeaseBusyError } from "../../plugins/sync/lease-busy-error";
import { publishTaskMutation } from "../../task/controllers/task-mutation-effects";
import { applySyncResume } from "./apply-resume";
import { lockResumeScope } from "./lock-resume-scope";
import { reviewSyncResume } from "./review-resume";
import { verifyResumeProvider } from "./verify-resume-provider";

export async function resumeSync(
  projectId: string,
  provider: string,
  linkId: string,
  token: string,
  source: "kaneo" | "provider",
  authorizedWorkspaceId: string,
) {
  try {
    return await withSyncLease(`sync-resume:${linkId}`, () =>
      resumeWithLease(
        projectId,
        provider,
        linkId,
        token,
        source,
        authorizedWorkspaceId,
      ),
    );
  } catch (error) {
    if (error instanceof SyncLeaseBusyError)
      throw new HTTPException(409, { message: error.message });
    throw error;
  }
}

async function resumeWithLease(
  projectId: string,
  provider: string,
  linkId: string,
  token: string,
  source: "kaneo" | "provider",
  authorizedWorkspaceId: string,
) {
  // Provider latency must not retain a pooled connection or block local edits.
  const initial = await reviewSyncResume(
    projectId,
    provider,
    linkId,
    authorizedWorkspaceId,
  );
  const { snapshot } = initial;
  let expectedToken = token;
  const markPaused = (uncertain: boolean) =>
    db.transaction(async (tx) => {
      const [project] = await tx.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, authorizedWorkspaceId))).for("key share");
      if (!project || await readDeliveryModeTx(tx, projectId) !== "legacy") return false;
      const [task] = await tx.select({ id: tasks.id }).from(tasks)
        .where(and(eq(tasks.id, initial.task.id), eq(tasks.projectId, projectId))).for("share");
      if (!task) return false;
      const [link] = await tx.select({ id: links.id }).from(links)
        .where(and(eq(links.id, linkId), eq(links.taskId, task.id))).for("update");
      if (!link) return false;
      return updateExternalLink(
        linkId,
        {
          metadata: {
            syncFilterPaused: true,
            ...(uncertain ? { syncResumeUncertain: true, syncPendingWrite: true } : {}),
          },
        },
        tx,
      );
    });
  let providerWritten = false;
  let updatedAt: string | null = null;
  let adoption: Awaited<ReturnType<typeof applySyncResume>>;
  const validate = async (tx: OrbytTransaction) => {
    await lockResumeScope(
      projectId,
      provider,
      linkId,
      authorizedWorkspaceId,
      tx,
      providerWritten,
    );
    const review = await reviewSyncResume(
      projectId,
      provider,
      linkId,
      authorizedWorkspaceId,
      tx,
      snapshot,
    );
    if (review.token !== expectedToken)
      throw new HTTPException(409, {
        message: "Task or issue changed; review the comparison again",
      });
    return review;
  };
  try {
    if (source === "kaneo") {
      const local = await db.transaction(async (tx) => {
        const review = await validate(tx);
        // validate() holds the link lock. Preserve all unrelated sync metadata.
        await tx.update(links).set({ metadata: sql`(coalesce(${links.metadata}::jsonb, '{}'::jsonb)
          || '{"syncPendingWrite":true,"syncResumeUncertain":true}'::jsonb)::text` }).where(eq(links.id, linkId));
        // The marker changes the link's comparison fingerprint. Pin the exact post-marker state.
        expectedToken = (await reviewSyncResume(projectId, provider, linkId, authorizedWorkspaceId, tx, snapshot)).token;
        return review.local;
      });
      try {
        updatedAt = (await snapshot.access.write(local)).updatedAt;
      } catch {
        console.error("Sync resume provider write failed", {
          projectId,
          provider,
          linkId,
        });
        throw new HTTPException(502, {
          message: "External issue could not be updated; sync remains paused",
        });
      }
      providerWritten = true;
    }
    await db.transaction(async (tx) => {
      const review = await validate(tx);
      adoption = await applySyncResume(review, provider, source, updatedAt, tx);
    });
  } catch (error) {
    if (providerWritten && (await markPaused(true))) {
      await publishEvent("project.updated", { projectId });
      await publishEvent("task.updated", {
        projectId,
        taskId: initial.task.id,
      });
    }
    throw error;
  }
  let verificationError: unknown;
  // An issue edit's only webhook may have been discarded while paused, in either
  // resume direction. Read after unpausing so later webhooks can also run.
  try {
    await verifyResumeProvider(
      snapshot,
      source === "kaneo" ? initial.local : initial.remote,
    );
  } catch (error) {
    verificationError = error;
    console.error("Sync resume provider verification failed", {
      projectId,
      provider,
      linkId,
    });
    await markPaused(false);
  }
  if (adoption)
    await publishTaskMutation(adoption.before, adoption.after, undefined, {
      workspaceId: authorizedWorkspaceId,
      fields: ["title", "description", "status"],
      sourceIntegrationId: adoption.integrationId,
    });
  await publishEvent("task.updated", { projectId, taskId: initial.task.id });
  await publishEvent("project.updated", { projectId });
  if (verificationError) throw verificationError;
  return { success: true };
}
