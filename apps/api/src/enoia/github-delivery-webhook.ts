import { readDeliveryModeTx } from "./v2-project-writer";
import { and, eq } from "drizzle-orm";
import { redactRunEventText } from "@enoia/protocol";
import db from "../database";
import { projectEnoiaBindingsTable as bindings, runDeliveriesTable as deliveries } from "../database/enoia-schema";
import { externalLinkTable as links, taskTable as tasks, projectTable as projects } from "../database/schema";
import { publishEvent } from "../events";
import { parseLinkMetadata } from "../plugins/github/utils/parse-link-metadata";

export async function ownsGithubDeliveryBranch(database: Pick<typeof db, "select">, projectId: string, branch: string) {
  if (!branch.startsWith("enoia/")) return false;
  const [binding] = await database.select({ id: bindings.projectId }).from(bindings).where(eq(bindings.projectId, projectId));
  if (binding) return true;
  const [delivery] = await database.select({ id: deliveries.deliveryId }).from(deliveries)
    .where(and(eq(deliveries.projectId, projectId), eq(deliveries.headBranch, branch))).limit(1);
  return !!delivery;
}

export async function syncDeliveredPr(repository: { owner: { login: string }; name: string }, pr: {
  head: { ref: string }; number: number; html_url: string; title: string; state: string; merged: boolean; merged_at?: string | null; draft?: boolean;
}) {
  if (!pr.head.ref.startsWith("enoia/")) return new Set<string>();
  const repoOwner = repository.owner.login.toLowerCase();
  const repoName = repository.name.toLowerCase();
  const url = `https://github.com/${repoOwner}/${repoName}/pull/${pr.number}`;
  if (pr.html_url.toLowerCase() !== url) return new Set<string>();
  const updated = await db.transaction(async tx => {
    const matching = await tx.select().from(deliveries).where(and(eq(deliveries.repoOwner, repoOwner), eq(deliveries.repoName, repoName),
      eq(deliveries.headBranch, pr.head.ref))).orderBy(deliveries.taskId);
    const notifications = [];
    const legacyProjects = new Set<string>();
    for (const id of [...new Set(matching.map(entry => entry.projectId))].sort()) {
      const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for("key share");
      if (project && await readDeliveryModeTx(tx, id) === "legacy") legacyProjects.add(id);
    }
    for (const entry of matching) {
      if (!legacyProjects.has(entry.projectId)) continue;
      if (entry.prNumber !== pr.number) continue;
      const [task] = await tx.select({ id: tasks.id }).from(tasks)
        .where(and(eq(tasks.id, entry.taskId), eq(tasks.projectId, entry.projectId))).for("update");
      if (!task) continue;
      const [link] = await tx.select().from(links).where(and(eq(links.taskId, entry.taskId), eq(links.resourceType, "pull_request"), eq(links.url, url))).for("update");
      if (!link) continue;
      const metadata = parseLinkMetadata(link.metadata, { externalLinkId: link.id, source: "enoia_delivery_webhook" });
      await tx.update(links).set({ title: redactRunEventText(pr.title), metadata: JSON.stringify({ ...metadata, state: pr.state, merged: pr.merged,
        ...(pr.merged_at === undefined ? {} : { mergedAt: pr.merged_at }), ...(pr.draft === undefined ? {} : { draft: pr.draft }) }) }).where(eq(links.id, link.id));
      notifications.push({ projectId: entry.projectId, taskId: entry.taskId });
    }
    return { notifications, projects: new Set(matching.map(entry => entry.projectId)) };
  });
  for (const task of updated.notifications) await publishEvent("task.updated", task);
  return updated.projects;
}
