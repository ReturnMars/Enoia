import type { Capability, WorkflowGraphV2 } from "@enoia/workflow-engine";
export const defaultWorkflowKey = "non_repo_prd_v1";
const required = {
  produce: ["doc_read", "doc_write_draft"],
  review: ["doc_read", "review_structured"],
} as const satisfies Record<"produce" | "review", readonly Capability[]>;

export function hasPrdCapabilities(kind: keyof typeof required, granted: readonly string[]) {
  const minimum: readonly string[] = required[kind];
  return minimum.every((cap) => granted.includes(cap)) &&
    (kind !== "review" || granted.every((cap) => minimum.includes(cap)));
}

export function defaultPrdWorkflow(producer: string, reviewer: string): WorkflowGraphV2 {
  const prd = {
    key: "prd",
    artifactKind: "prd",
    schemaId: "enoia.prd",
    schemaVersion: 1,
    cardinality: "one",
    required: true,
  } as const;
  const report = { ...prd, key: "review_report", artifactKind: "review_report", schemaId: "enoia.review" };
  const humanPolicyId = "workspace_owner_or_admin";
  const edge = (from: string, to: string, port: string) => ({
    key: `${from}-${to}-${port}`,
    from: { node: from, port },
    to: { node: to, port },
  });
  return {
    schemaVersion: 2,
    key: defaultWorkflowKey,
    inputs: [],
    outputs: [prd],
    nodes: [
      {
        key: "produce_prd",
        kind: "produce",
        owner: { roleRevisionId: producer },
        requiredCapabilities: [...required.produce],
        inputs: [],
        outputs: [prd],
        entryGates: [],
        exitGates: [],
        timeoutSec: 600,
        maxReworkRounds: 3,
      },
      {
        key: "review_prd",
        kind: "review",
        owner: { roleRevisionId: reviewer },
        requiredCapabilities: [...required.review],
        inputs: [prd],
        outputs: [report],
        entryGates: [],
        exitGates: [],
        timeoutSec: 300,
        maxReworkRounds: 2,
        reworkTarget: "produce_prd",
      },
      {
        key: "human_accept_prd",
        kind: "human_gate",
        owner: { humanPolicyId },
        requiredCapabilities: [],
        inputs: [prd, report],
        outputs: [prd],
        entryGates: [
          { kind: "independent_verdict", parameters: { kind: "review" } },
          { kind: "revision_current", parameters: { port: "prd" } },
        ],
        exitGates: [{ kind: "human_decision", parameters: { humanPolicyId } }],
        timeoutSec: 86400,
        maxReworkRounds: 5,
        reworkTarget: "produce_prd",
      },
    ],
    edges: [
      edge("produce_prd", "review_prd", "prd"),
      edge("produce_prd", "human_accept_prd", "prd"),
      edge("review_prd", "human_accept_prd", "review_report"),
      edge("human_accept_prd", "$workflow", "prd"),
    ],
  };
}
