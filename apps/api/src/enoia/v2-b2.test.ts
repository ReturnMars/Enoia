import { describe, it, expect } from "vitest";
import {
  parseStructuredReviewOutput,
  resolveNextDeterministicStep,
  validateWorkflowGraphV2,
} from "@enoia/workflow-engine";
import { assertPrdCapabilities, prdNodes } from "./v2-delivery-plan";
import { lineDiff, publicIsolationProof } from "./v2-delivery-report";
import { defaultPrdWorkflow } from "./v2-default-workflow";
import { validatePorts } from "./v2-workflow-runner";

describe("fixed revision PRD delivery", () => {
  const graph = defaultPrdWorkflow("pm", "reviewer");
  it("routes the product through review before the parallel edge to the human gate", () => {
    const { produce, review, gate } = prdNodes(graph);
    expect(resolveNextDeterministicStep(graph, produce.key)).toEqual({
      kind: "next",
      nodeKey: review.key,
    });
    expect(resolveNextDeterministicStep(graph, review.key)).toEqual({
      kind: "next",
      nodeKey: gate.key,
    });
    const altered = structuredClone(graph);
    altered.nodes[1]!.entryGates.push({
      kind: "independent_verdict",
      parameters: { kind: "qa" },
    });
    expect(() => prdNodes(altered)).toThrow("UNSUPPORTED_DELIVERY_GRAPH");
  });
  it("requires the complete PRD capabilities in the graph and the grant", () => {
    for (const kind of ["produce", "review"] as const) {
      const altered = structuredClone(graph);
      const node = altered.nodes.find((n) => n.kind === kind)!;
      expect(() => assertPrdCapabilities(node, ["doc_read"])).toThrow(
        "CAPABILITY_MISSING",
      );
      node.requiredCapabilities = ["doc_read"];
      expect(() => prdNodes(altered)).toThrow("CAPABILITY_MISSING");
    }
  });
  it("keeps the reviewer read-only in both the graph and the attempt", () => {
    const altered = structuredClone(graph);
    const { review } = prdNodes(altered);
    expect(() => assertPrdCapabilities(review, [...review.requiredCapabilities, "doc_write_draft"]))
      .toThrow("CAPABILITY_MISSING");
    review.requiredCapabilities.push("exec_test");
    expect(() => prdNodes(altered)).toThrow("CAPABILITY_MISSING");
    expect(prdNodes(defaultPrdWorkflow("pm", "reviewer")).review.requiredCapabilities)
      .toEqual(["doc_read", "review_structured"]);
  });
  it("rejects an optional producer output even in a structurally valid graph", () => {
    const altered = structuredClone(graph);
    const { produce, review, gate } = prdNodes(altered);
    for (const node of [produce, review, gate]) {
      for (const port of [...node.inputs, ...node.outputs]) {
        if (port.artifactKind === "prd") port.required = false;
      }
    }
    altered.outputs[0]!.required = false;
    expect(validateWorkflowGraphV2(altered).ok).toBe(true);
    expect(() => prdNodes(altered)).toThrow("UNSUPPORTED_DELIVERY_GRAPH");
  });
  it("projects the producer and reviewer session identifiers separately", () => {
    const common = {
      mode: "acp_runtime",
      sessionIsolated: true,
      resolvedAgent: "agent",
    };
    const proof = {
      ...common,
      producerSessionId: "producer",
      acpSessionId: "reviewer",
      nodeId: "node",
    };
    expect(publicIsolationProof(proof, true, false)).toEqual({
      ...common,
      acpSessionId: "reviewer",
      nodeId: "node",
    });
    expect(publicIsolationProof(proof, false, true)).toEqual({
      ...common,
      producerSessionId: "producer",
    });
    expect(publicIsolationProof(proof, true, true)).toEqual(common);
  });
  it("checks the declared direction and cardinality independently", () => {
    const { review } = prdNodes(graph),
      refs = [{ artifactRevisionId: "r", sha256: "x" }];
    expect(() => validatePorts(review.inputs, { prd: refs })).not.toThrow();
    expect(() => validatePorts(review.outputs, { prd: refs })).toThrow(
      "UNDECLARED_PORT",
    );
    expect(() =>
      validatePorts(review.inputs, { prd: [...refs, ...refs] }),
    ).toThrow("PORT_CARDINALITY_INVALID");
    expect(() => validatePorts(review.inputs, {})).toThrow(
      "PORT_CARDINALITY_INVALID",
    );
  });
  it("fails closed on missing, duplicate, malformed, and contradictory reviews", () => {
    const review = {
      summary: "review",
      verdict: "approve",
      p0: [],
      p1: [],
      p2: [],
    };
    const fence = (v: unknown) =>
      "```enoia-review-json\n" + JSON.stringify(v) + "\n```";
    for (const text of [
      "ok",
      fence(review) + "\n" + fence(review),
      "```enoia-review-json\n{\n```",
      fence({
        ...review,
        p0: [
          {
            location: "scope",
            scenario: "login",
            impact: "failure",
            evidence: "missing",
          },
        ],
      }),
    ])
      expect(parseStructuredReviewOutput(text).verdict).toBe("parse_failed");
  });
  it("produces a line patch preserving trailing newlines and unchanged suffixes", () => {
    expect(lineDiff("A\nB\nC\n", "A\nD\nC\n")).toEqual({
      startLine: 2,
      removed: ["B"],
      added: ["D"],
    });
    expect(lineDiff("A", "A\n")).toEqual({
      startLine: 2,
      removed: [],
      added: [""],
    });
  });
});
