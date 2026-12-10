import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  parseWorkflowGraphV2,
  validateParsedWorkflowGraphV2,
  validateWorkflowGraphV2,
} from "@orbyt/workflow-engine";
import { roleRevisionsTable as roleVersions, rolesTable as roles } from "../database/orbyt-v2-schema";
import type { OrbytTransaction as Tx } from "./guards";
export async function validateGraph(
  tx: Tx,
  workspaceId: string,
  p: { graph: unknown; mode?: "structural_preview" | undefined },
) {
  if (p.mode === "structural_preview")
    return { ...validateWorkflowGraphV2(p.graph), validationMode: "structural_only", publishable: false };
  const parsed = parseWorkflowGraphV2(p.graph);
  if (!parsed.ok) return parsed;
  const referenced = [
    ...new Set(
      parsed.graph.nodes.flatMap((n) => ("roleRevisionId" in n.owner ? [n.owner.roleRevisionId] : [])),
    ),
  ];
  const rows = !referenced.length
    ? []
    : await tx
        .select({ id: roleVersions.id, key: roles.key, capabilities: roles.hardCapabilityCeiling })
        .from(roleVersions)
        .innerJoin(
          roles,
          and(eq(roles.id, roleVersions.roleId), eq(roles.workspaceId, roleVersions.workspaceId)),
        )
        .where(
          and(
            eq(roleVersions.workspaceId, workspaceId),
            isNull(roles.revokedAt),
            inArray(roleVersions.id, referenced),
          ),
        )
        .orderBy(roles.id)
        .for("share", { of: roles });
  const result = validateParsedWorkflowGraphV2(parsed.graph, {
    roleCeilings: Object.fromEntries(rows.map((r) => [r.id, r.capabilities])),
    roleKeysByRevision: Object.fromEntries(rows.map((r) => [r.id, r.key])),
  });
  return { ...result, publishable: result.ok };
}
