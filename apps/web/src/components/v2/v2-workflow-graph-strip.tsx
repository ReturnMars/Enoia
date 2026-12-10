import {
  ArrowRightIcon,
  CheckCircle2Icon,
  FilePenLineIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  UserCheckIcon,
} from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type { V2Disposition, V2GraphEdge, V2GraphNode } from "@/types/v2";
import { capabilityLabel } from "./v2-formatters";

type AttemptStateRef = {
  nodeKey: string;
  state: string;
};

type V2WorkflowGraphStripProps = {
  nodes: V2GraphNode[];
  edges?: readonly V2GraphEdge[];
  attempts?: readonly AttemptStateRef[];
  currentNodeKey?: string | null;
  closedAt?: string | null;
  disposition?: V2Disposition;
  reworkCounts?: Record<string, number>;
  compact?: boolean;
};

function orderGraphNodes(
  nodes: V2GraphNode[],
  edges?: readonly V2GraphEdge[],
): V2GraphNode[] {
  if (!edges || edges.length === 0 || nodes.length <= 1) {
    return nodes;
  }
  const indexByKey = new Map<string, number>();
  const nodeByKey = new Map<string, V2GraphNode>();
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  nodes.forEach((node, idx) => {
    indexByKey.set(node.key, idx);
    nodeByKey.set(node.key, node);
    inDegree.set(node.key, 0);
    outgoing.set(node.key, []);
  });

  for (const edge of edges) {
    const fromKey = edge.from.node;
    const toKey = edge.to.node;
    if (fromKey === toKey || !nodeByKey.has(fromKey) || !nodeByKey.has(toKey)) {
      continue;
    }
    const fromNode = nodeByKey.get(fromKey);
    // Skip declared rework back-edges so forward flow sorts topologically.
    if (fromNode?.reworkTarget === toKey) continue;
    const targets = outgoing.get(fromKey)!;
    if (!targets.includes(toKey)) {
      targets.push(toKey);
      inDegree.set(toKey, (inDegree.get(toKey) ?? 0) + 1);
    }
  }

  const ready = nodes
    .filter((n) => (inDegree.get(n.key) ?? 0) === 0)
    .map((n) => n.key);
  const ordered: V2GraphNode[] = [];

  while (ready.length > 0) {
    ready.sort(
      (a, b) => (indexByKey.get(a) ?? 0) - (indexByKey.get(b) ?? 0),
    );
    const key = ready.shift()!;
    const node = nodeByKey.get(key);
    if (node) ordered.push(node);
    for (const next of outgoing.get(key) ?? []) {
      const remaining = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
  }

  if (ordered.length !== nodes.length) {
    return nodes;
  }
  return ordered;
}

function nodeIcon(kind: V2GraphNode["kind"]) {
  switch (kind) {
    case "produce":
      return FilePenLineIcon;
    case "review":
    case "qa":
      return ShieldCheckIcon;
    case "human_gate":
      return UserCheckIcon;
    default:
      return CheckCircle2Icon;
  }
}

export function V2WorkflowGraphStrip({
  nodes,
  edges,
  attempts,
  currentNodeKey,
  closedAt,
  disposition,
  reworkCounts,
  compact = false,
}: V2WorkflowGraphStripProps) {
  const { t } = useTranslation();

  const orderedNodes = useMemo(
    () => orderGraphNodes(nodes, edges),
    [nodes, edges],
  );

  const succeededNodeKeys = useMemo(() => {
    if (!attempts) return null;
    const set = new Set<string>();
    for (const attempt of attempts) {
      if (attempt.state === "succeeded") {
        set.add(attempt.nodeKey);
      }
    }
    return set;
  }, [attempts]);

  if (orderedNodes.length === 0) return null;

  const currentIndex = currentNodeKey
    ? orderedNodes.findIndex((n) => n.key === currentNodeKey)
    : -1;
  const isCancelled = disposition === "cancelled";

  return (
    <div
      data-testid="v2-workflow-graph-strip"
      className="flex flex-wrap items-stretch gap-2"
    >
      {orderedNodes.map((node, index) => {
        const Icon = nodeIcon(node.kind);
        const isHumanGate = node.kind === "human_gate";
        const isCurrent =
          !closedAt && !isCancelled && node.key === currentNodeKey;
        const isCompleted = isCancelled
          ? Boolean(succeededNodeKeys?.has(node.key))
          : Boolean(closedAt)
            ? true
            : currentIndex !== -1 &&
              index < currentIndex &&
              (isHumanGate ||
                !succeededNodeKeys ||
                succeededNodeKeys.has(node.key));
        // Backend stores human gate rework count under `reworkCounts.human`.
        const reworkCount = isHumanGate
          ? (reworkCounts?.human ?? 0)
          : (reworkCounts?.[node.key] ?? 0);

        return (
          <div key={node.key} className="flex items-center gap-2">
            <div
              data-testid={`v2-graph-node-${node.key}`}
              data-node-active={isCurrent ? "true" : "false"}
              data-node-completed={isCompleted ? "true" : "false"}
              className={cn(
                "flex min-w-0 flex-col gap-1.5 rounded-lg border px-3 py-2 transition-colors",
                compact ? "min-w-36" : "min-w-44",
                isCurrent &&
                  "border-foreground/40 bg-accent/50 shadow-xs/5",
                isCompleted &&
                  !isCurrent &&
                  "border-success/35 bg-success/5",
                !isCurrent && !isCompleted && "border-border bg-card/70",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0",
                      isCompleted
                        ? "text-success-foreground"
                        : isCurrent
                          ? "text-foreground"
                          : "text-muted-foreground",
                    )}
                  />
                  <span className="truncate font-mono">{node.key}</span>
                </span>
                <Badge
                  variant={
                    isHumanGate
                      ? "warning"
                      : isCompleted
                        ? "success"
                        : isCurrent
                          ? "info"
                          : "secondary"
                  }
                  size="sm"
                >
                  {t(`workspace:v2.nodeKinds.${node.kind}`, {
                    defaultValue: node.kind,
                  })}
                </Badge>
              </div>

              {!compact ? (
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  {node.requiredCapabilities.map((cap) => (
                    <span
                      key={cap}
                      className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground/80"
                    >
                      {capabilityLabel(cap, t)}
                    </span>
                  ))}
                  {isHumanGate && "humanPolicyId" in node.owner ? (
                    <span className="rounded bg-warning/10 px-1.5 py-0.5 font-mono text-[10px] text-warning-foreground">
                      {node.owner.humanPolicyId}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                <span>
                  {t("workspace:v2.workflow.timeoutSec", {
                    sec: node.timeoutSec,
                    defaultValue: `${node.timeoutSec}s timeout`,
                  })}
                </span>
                {node.reworkTarget ? (
                  <span
                    data-testid={`v2-graph-rework-${node.key}`}
                    className="inline-flex items-center gap-1"
                  >
                    <RotateCcwIcon aria-hidden="true" className="size-3" />
                    <span>
                      {node.reworkTarget} ({reworkCount}/{node.maxReworkRounds})
                    </span>
                  </span>
                ) : null}
              </div>
            </div>

            {index < orderedNodes.length - 1 ? (
              <ArrowRightIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground/60"
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
