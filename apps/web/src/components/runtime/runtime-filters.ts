import { formatRelativeTime } from "@/lib/format";
import type { RuntimeNodeStatus, RuntimeNodeSummary } from "@/types/runtime";

export type RuntimeStatusFilter = "all" | RuntimeNodeStatus;

export type RuntimeOverviewStats = {
  total: number;
  online: number;
  draining: number;
  offline: number;
  revoked: number;
  activeRuns: number;
  totalConcurrency: number;
  utilizationPercent: number;
};

export function computeRuntimeOverviewStats(
  runtimes: RuntimeNodeSummary[],
): RuntimeOverviewStats {
  let online = 0;
  let draining = 0;
  let offline = 0;
  let revoked = 0;
  let activeRuns = 0;
  let totalConcurrency = 0;

  for (const node of runtimes) {
    switch (node.status) {
      case "online":
        online += 1;
        activeRuns += Math.max(0, node.activeRunCount);
        totalConcurrency += Math.max(0, node.maxConcurrency);
        break;
      case "draining":
        draining += 1;
        activeRuns += Math.max(0, node.activeRunCount);
        totalConcurrency += Math.max(0, node.maxConcurrency);
        break;
      case "offline":
        offline += 1;
        break;
      case "revoked":
        revoked += 1;
        break;
    }
  }

  const utilizationPercent =
    totalConcurrency > 0
      ? Math.min(100, Math.round((activeRuns / totalConcurrency) * 100))
      : 0;

  return {
    total: runtimes.length,
    online,
    draining,
    offline,
    revoked,
    activeRuns,
    totalConcurrency,
    utilizationPercent,
  };
}

export function formatRuntimePlatform(
  platformOs: string | null,
  platformArch: string | null,
): string | null {
  if (platformOs && platformArch) {
    return `${platformOs} / ${platformArch}`;
  }
  return platformOs || platformArch || null;
}

/**
 * Formats a historical heartbeat timestamp as relative time.
 * Always clamps future timestamps (e.g. slight server/client clock skew or a
 * fresh SSE heartbeat arriving before the local tick advances) to "now" so
 * last-seen labels never render in future tense ("in 8 seconds" / "8秒钟后").
 */
export function formatRuntimeLastSeen(
  lastSeenAt: string,
  locale?: string,
  now = new Date(),
): string {
  const targetMs = Date.parse(lastSeenAt);
  if (!Number.isFinite(targetMs)) {
    return lastSeenAt;
  }

  const nowMs = now.getTime();
  const clampedTargetMs = Math.min(targetMs, nowMs);
  return formatRelativeTime(new Date(clampedTargetMs), locale, new Date(nowMs));
}

export function filterRuntimeNodes(
  runtimes: RuntimeNodeSummary[],
  statusFilter: RuntimeStatusFilter,
  searchQuery: string,
): RuntimeNodeSummary[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return runtimes.filter((node) => {
    if (statusFilter !== "all" && node.status !== statusFilter) {
      return false;
    }

    if (!normalizedQuery) {
      return true;
    }

    const platformFormatted =
      formatRuntimePlatform(node.platformOs, node.platformArch) ?? "";
    const platformCompact = [node.platformOs, node.platformArch]
      .filter(Boolean)
      .join("/");

    const haystack = [
      node.name,
      node.nodeId,
      node.ownerName,
      node.visibility,
      node.deploymentKind,
      platformFormatted,
      platformCompact,
      ...node.agents,
      ...node.repoIds,
    ];

    return haystack.some((field) =>
      field.toLowerCase().includes(normalizedQuery),
    );
  });
}
