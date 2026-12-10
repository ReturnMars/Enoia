import { sha256Hex } from "@orbyt/workflow-engine";
import { BlockList, isIP } from "node:net";
import { and, desc, eq, isNull } from "drizzle-orm";
import { resolveOutboundDestination } from "@orbyt/chat-orchestrator";
import { z } from "zod";
import { backendProfilesTable as profiles } from "../database/orbyt-v2-schema";
import {
  chatModelConfigsTable as configs,
  runtimeNodesTable as nodes,
} from "../database/orbyt-schema";
import type { OrbytTransaction as Tx } from "./guards";
import {
  bad,
  lockCatalogKey,
  requireManager,
  type WriteScope,
} from "./v2-command-common";
import { createBackend, disableBackend } from "./v2-b1-schemas";

const internalIPs = new BlockList();
for (const [network, prefix] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["192.168.0.0", 16],
  ["172.16.0.0", 12],
] as const)
  internalIPs.addSubnet(network, prefix, "ipv4");
internalIPs.addAddress("::1", "ipv6");
internalIPs.addSubnet("fc00::", 7, "ipv6");
export async function assertLocalEndpoint(
  url: string,
  policy: unknown,
  model: string,
) {
  if (!z.object({ localOnly: z.literal(true) }).safeParse(policy).success)
    throw bad(403, "DATA_BOUNDARY_DENIED");
  try {
    const target = new URL(url);
    const approved = (process.env.ORBYT_LOCAL_ONLY_MODEL_ENDPOINTS ?? "")
      .split(",")
      .some((entry) => {
        const [origin, approvedModel, ...extra] = entry.trim().split("|");
        if (!origin || extra.length || approvedModel !== model) return false;
        const allowed = URL.parse(origin);
        return (
          !!allowed &&
          !allowed.username &&
          !allowed.password &&
          !allowed.search &&
          !allowed.hash &&
          allowed.pathname === "/" &&
          allowed.origin === target.origin
        );
      });
    if (!approved) throw Error();
    const host = target.hostname.replace(/^\[|\]$/g, "");
    // Local-only v1 pins a literal private address; a mutable DNS name cannot attest residency.
    if (
      !isIP(host) ||
      !internalIPs.check(host, isIP(host) === 6 ? "ipv6" : "ipv4")
    )
      throw Error();
    await resolveOutboundDestination(
      url,
      AbortSignal.timeout(1000),
      process.env.ORBYT_MODEL_SSRF_ALLOWLIST ?? "",
      "model",
    );
  } catch {
    throw bad(403, "DATA_BOUNDARY_DENIED");
  }
}
type Locator = Pick<
  typeof profiles.$inferSelect,
  | "kind"
  | "capabilities"
  | "dataBoundary"
  | "billingKind"
  | "workspaceId"
  | "ownerUserId"
  | "endpointPolicy"
  | "model"
> & {
  chatModelConfigId?: string | null | undefined;
  runtimeNodeId?: string | null | undefined;
  managedPoolKey?: string | null | undefined;
};
export async function checkBackendLocator(
  tx: Tx,
  p: Locator,
  creating = false,
  preview = false,
) {
  if (
    (p.billingKind === "personal" && p.dataBoundary !== "personal_cloud") ||
    (p.kind === "acp_runtime" && p.dataBoundary === "local_only")
  )
    throw bad(403, "DATA_BOUNDARY_DENIED");
  if (p.kind === "direct_llm_api") {
    if (!p.chatModelConfigId || p.runtimeNodeId || p.managedPoolKey)
      throw bad(400, "INVALID_BACKEND_LOCATOR");
    if (
      p.capabilities.some(
        (c) =>
          !["doc_read", "doc_write_draft", "review_structured"].includes(c),
      )
    )
      throw bad(400, "BACKEND_CAPABILITY_CONFLICT");
    const query = tx
      .select({
        baseUrl: configs.baseUrl,
        model: configs.model,
        provider: configs.provider,
      })
      .from(configs)
      .where(
        and(
          eq(configs.id, p.chatModelConfigId),
          eq(configs.workspaceId, p.workspaceId),
          eq(configs.enabled, true),
          p.ownerUserId
            ? eq(configs.ownerUserId, p.ownerUserId)
            : isNull(configs.ownerUserId),
        ),
      );
    const [model] = await (preview ? query : query.for("share"));
    if (!model) throw bad(403, "MODEL_CONFIG_DENIED");
    if (p.dataBoundary === "local_only")
      await assertLocalEndpoint(model.baseUrl, p.endpointPolicy, model.model);
    const bound = {
      boundProvider: model.provider,
      boundBaseUrlSha256: sha256Hex(model.baseUrl),
      boundModel: model.model,
    };
    const policy = z.record(z.string(), z.unknown()).parse(p.endpointPolicy);
    if (
      p.model !== model.model ||
      (!creating && Object.entries(bound).some(([k, v]) => policy[k] !== v))
    )
      throw bad(409, "BACKEND_ENDPOINT_DRIFT");
    return { ...policy, ...bound };
  } else {
    if (
      p.chatModelConfigId ||
      Boolean(p.runtimeNodeId) === Boolean(p.managedPoolKey)
    )
      throw bad(400, "INVALID_BACKEND_LOCATOR");
    if (p.runtimeNodeId) {
      const query = tx
        .select({ visibility: nodes.visibility, owner: nodes.ownerUserId })
        .from(nodes)
        .where(
          and(
            eq(nodes.workspaceId, p.workspaceId),
            eq(nodes.nodeId, p.runtimeNodeId),
            isNull(nodes.revokedAt),
          ),
        );
      const [node] = await (preview ? query : query.for("share"));
      if (
        !node ||
        (p.billingKind === "personal"
          ? node.visibility !== "personal" || node.owner !== p.ownerUserId
          : node.visibility === "personal")
      )
        throw bad(403, "RUNTIME_NODE_DENIED");
    } else if (p.billingKind === "personal")
      throw bad(403, "PERSONAL_BACKEND_REQUIRED");
    return {};
  }
}
export async function createBackendProfile(
  tx: Tx,
  s: WriteScope,
  p: z.infer<typeof createBackend>,
) {
  if (p.billingKind === "workspace") requireManager(s.memberRole);
  const ownerUserId = p.billingKind === "personal" ? s.userId : null;
  const endpointPolicy = await checkBackendLocator(
    tx,
    {
      ...p,
      workspaceId: s.workspaceId,
      ownerUserId,
      endpointPolicy: p.endpointPolicy ?? {},
    },
    true,
  );
  await lockCatalogKey(tx, s.workspaceId, "backend", p.profileKey);
  const [last] = await tx
    .select({
      version: profiles.version,
      owner: profiles.ownerUserId,
      billing: profiles.billingKind,
    })
    .from(profiles)
    .where(
      and(
        eq(profiles.workspaceId, s.workspaceId),
        eq(profiles.profileKey, p.profileKey),
      ),
    )
    .orderBy(desc(profiles.version))
    .limit(1);
  if (last && (last.owner !== ownerUserId || last.billing !== p.billingKind))
    throw bad(409, "PROFILE_KEY_IN_USE");
  const [profile] = await tx
    .insert(profiles)
    .values({
      ...p,
      workspaceId: s.workspaceId,
      ownerUserId,
      endpointPolicy,
      version: (last?.version ?? 0) + 1,
      createdBy: s.userId,
    })
    .returning({ backendProfileId: profiles.id, version: profiles.version });
  return profile!;
}
export async function activeProfile(
  tx: Tx,
  workspaceId: string,
  id: string,
  userId: string,
  preview = false,
) {
  const query = tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.id, id), eq(profiles.workspaceId, workspaceId)));
  const [profile] = await (preview ? query : query.for("share"));
  if (!profile) throw bad(409, "BACKEND_UNAVAILABLE");
  if (profile.billingKind === "personal" && profile.ownerUserId !== userId)
    throw bad(403, "PERSONAL_BACKEND_DENIED");
  if (profile.disabledAt) throw bad(409, "BACKEND_UNAVAILABLE");
  await checkBackendLocator(tx, profile, false, preview);
  return profile;
}
export async function disableBackendProfile(
  tx: Tx,
  s: WriteScope,
  p: z.infer<typeof disableBackend>,
) {
  const [profile] = await tx
    .select()
    .from(profiles)
    .where(
      and(
        eq(profiles.id, p.backendProfileId),
        eq(profiles.workspaceId, s.workspaceId),
      ),
    )
    .for("update");
  if (!profile) throw bad(404, "BACKEND_NOT_FOUND");
  if (profile.billingKind === "personal" && profile.ownerUserId !== s.userId)
    throw bad(403, "PERSONAL_BACKEND_DENIED");
  if (profile.billingKind === "workspace") requireManager(s.memberRole);
  if (!profile.disabledAt)
    await tx
      .update(profiles)
      .set({ disabledAt: new Date(), disabledReason: p.reason ?? null })
      .where(eq(profiles.id, profile.id));
  return { backendProfileId: profile.id, disabled: true };
}
