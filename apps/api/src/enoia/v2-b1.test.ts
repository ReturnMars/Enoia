import { describe, expect, it } from "vitest";
import { validateWorkflowGraphV2 } from "@enoia/workflow-engine";
import { defaultPrdWorkflow } from "./v2-default-workflow";
import { assertSubset } from "./v2-role-directory";
import { extractedText } from "./v2-library";
import { fitContextBudget } from "./v2-context-compiler";
import { assertLocalEndpoint } from "./v2-backend-directory";

describe("Phase B1 delivery contracts", () => {
  it("publishes a serial PRD graph only with an independent, capable reviewer", () => {
    const graph = defaultPrdWorkflow("pm-1", "review-1");
    const ceilings = {
      "pm-1": ["doc_read", "doc_write_draft"],
      "review-1": ["doc_read", "review_structured"],
    } as const;
    expect(
      validateWorkflowGraphV2(graph, {
        roleCeilings: ceilings,
        roleKeysByRevision: { "pm-1": "pm", "review-1": "reviewer" },
      }).ok,
    ).toBe(true);
    expect(
      validateWorkflowGraphV2(graph, {
        roleCeilings: ceilings,
        roleKeysByRevision: { "pm-1": "pm", "review-1": "pm" },
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowGraphV2(graph, {
        roleCeilings: { ...ceilings, "review-1": ["doc_read"] },
      }).ok,
    ).toBe(false);
  });
  it("accepts narrowing but rejects elevation", () => {
    expect(() =>
      assertSubset(["doc_read"], ["doc_read", "doc_write_draft"]),
    ).not.toThrow();
    expect(() => assertSubset(["exec_test"], ["doc_read"])).toThrow(
      "CAPABILITY_CEILING_EXCEEDED",
    );
  });
  it("extracts using the exact UTF-8 bytes without normalizing line endings", () => {
    const raw = "需求\r\n😀";
    const row = extractedText(raw);
    expect(row).toMatchObject({
      bytes: 12n,
      extractedLineCount: 2,
      contentRef: null,
      extractedText: raw,
      extractedTextSha256: row.sha256,
      extractionStatus: "succeeded",
    });
  });
  const hard = {
    layer: "system_contract",
    key: "sys",
    text: "rule",
    required: true,
  } as const;
  const soft = {
    layer: "untrusted_task_and_tool_output",
    key: "user",
    text: "😀中x",
    required: false,
  } as const;
  it("drops optional revisions by priority before excerpting untrusted input", () => {
    const optional = {
      ...soft,
      key: "ref",
      text: "ok",
      artifactRevisionId: "ref",
      priority: 4,
    };
    const low = {
      ...optional,
      key: "low",
      artifactRevisionId: "low",
      priority: 1,
    };
    const entries = [hard, optional, low, soft];
    expect(
      fitContextBudget(entries, { maxTotalTokens: 14 }).segments.map(
        (s) => s.key,
      ),
    ).toEqual(["sys", "ref", "user"]);
    const clipped = fitContextBudget(entries, {
      maxTotalTokens: 10,
      reservedOutputTokens: 2,
    });
    expect(clipped.segments).toEqual([
      hard,
      { ...soft, text: "😀", truncated: true },
    ]);
    expect(clipped.usedTokens).toBe(8);
    expect(entries[3]).toEqual(soft);
  });
  it("blocks when reserved output leaves insufficient room for mandatory evidence", () => {
    for (const layer of [
      "system_contract",
      "published_standard",
      "verified_knowledge_data",
    ] as const)
      expect(() =>
        fitContextBudget([{ ...hard, layer }], {
          maxTotalTokens: 5,
          reservedOutputTokens: 2,
        }),
      ).toThrow("CONTEXT_REQUIRED_BUDGET_EXCEEDED");
  });
  it("rejects a self-declared local destination without an approved private address", async () => {
    await expect(
      assertLocalEndpoint(
        "https://example.invalid",
        { localOnly: true },
        "fixture",
      ),
    ).rejects.toThrow("DATA_BOUNDARY_DENIED");
    await expect(
      assertLocalEndpoint("http://127.0.0.1", {}, "fixture"),
    ).rejects.toThrow("DATA_BOUNDARY_DENIED");
  });
});
