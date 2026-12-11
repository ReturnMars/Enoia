import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchStage, evaluateAutoReviewOutcome, parseStructuredQaOutput, parseStructuredReviewOutput, selectReviewTarget } from "../src/review-routing.ts";

const review = { verdict: "approve", summary: "Checked", p0: [], p1: [], p2: [] };
const finding = { location: "src/app.ts:5", scenario: "Missing synchronized update", impact: "Drops queued work", evidence: "Two requests" };
const fenced = (language: string, value: unknown) => `\`\`\`${language}\n${JSON.stringify(value)}\n\`\`\``;

test("review is strict, contradictory or ambiguous output never approves", () => {
  const valid = fenced("enoia-review-json", review);
  assert.deepEqual(parseStructuredReviewOutput(`Notes\r\n${valid.replaceAll("\n", "\r\n")}`), review);
  const tilde = `  ~~~~ \tenoia-review-json\n${JSON.stringify(review)}\n   ~~~~~`;
  assert.deepEqual(parseStructuredReviewOutput(tilde), review);
  const spaced = valid.replace("```enoia", "```  enoia");
  assert.deepEqual(parseStructuredReviewOutput(spaced), review);
  for (const invalid of ["approved", valid.slice(0, -3), `${valid}\n\`\`\`enoia-review-json\n{invalid`,
    `${valid}\n${valid}`, `${valid}\n${tilde}`, `${tilde}\n${spaced}`, `${valid}\n~~~ enoia-review-json\n{invalid`,
    valid.replace('"verdict":', '"verdic\\u0074":"request_changes","verdict":'),
    fenced("enoia-review-json", { ...review, extra: true }), fenced("enoia-review-json", { ...review, p0: [finding] }),
    fenced("enoia-review-json", { ...review, verdict: "request_changes" })]) assert.equal(parseStructuredReviewOutput(invalid).verdict, "parse_failed");
});

test("QA pass requires a positive and two distinct passing negative checks", () => {
  const check = (name: string) => ({ name, passed: true, detail: "Observed" });
  const report = { verdict: "pass", summary: "Verified", evidence: ["Assertions"],
    positiveChecks: [check("valid")], negativeChecks: [check("missing"), check("wrong")] };
  const parse = (value: unknown) => parseStructuredQaOutput(fenced("enoia-qa-json", value));
  assert.equal(parse(report).verdict, "pass");
  assert.equal(parse({ ...report, negativeChecks: [check("wrong"), check("wrong")] }).verdict, "parse_failed");
  assert.equal(parse({ ...report, negativeChecks: [check(" wrong "), check("WRONG")] }).verdict, "parse_failed");
  assert.equal(parse({ ...report, evidence: [] }).verdict, "parse_failed");
  assert.equal(parse({ ...report, positiveChecks: [] }).verdict, "parse_failed");
  assert.equal(parse({ ...report, verdict: "fail", positiveChecks: [] }).verdict, "fail");
});

test("dispatch respects stage and prefers a different available agent", () => {
  assert.equal(dispatchStage("developer", "ready", false), "in_progress");
  assert.equal(dispatchStage("qa", "in_review", true), "in_review");
  assert.equal(dispatchStage("reviewer", "ready", true), null);
  assert.equal(dispatchStage("reviewer", "in_review", false), null);
  const node = { nodeId: "source", agents: ["codex"], maxConcurrency: 1, activeRunCount: 0, status: "online", repoIds: ["repo"] };
  const other = { ...node, nodeId: "other", agents: ["claude_code"] };
  const select = (availableNodes: typeof node[], requireHeterogeneousReview = false) =>
    selectReviewTarget({ repoId: "repo", candidateSourceAgent: "codex", availableNodes, requireHeterogeneousReview });
  assert.deepEqual(select([node, other]), { nodeId: "other", agent: "claude_code", heterogeneous: true, heterogeneousFallback: false });
  assert.deepEqual(select([node, { ...other, activeRunCount: 1 }]), { nodeId: "source", agent: "codex", heterogeneous: false, heterogeneousFallback: true });
  assert.deepEqual(select([node, { ...other, status: "draining" }], true), { waitingReason: "HETEROGENEOUS_NODE_REQUIRED" });
  assert.deepEqual(select([{ ...other, repoIds: ["wrong"] }, { ...node, status: "revoked" }]), { waitingReason: "NO_ELIGIBLE_REVIEWER_NODE" });
});

test("only a validated isolated review can advance; the third P0 trips the breaker", () => {
  const result = parseStructuredReviewOutput(fenced("enoia-review-json", { ...review, verdict: "request_changes", p0: [finding] }));
  const evaluate = (autoReviewRejectCount: number, sessionIsolated = true, output = result, autoQaAfterReview = false, hasHumanAcceptance = true) =>
    evaluateAutoReviewOutcome({ review: output, autoReviewRejectCount, sessionIsolated, config: { autoReworkOnReject: true, autoQaAfterReview }, hasHumanAcceptance });
  assert.equal(evaluate(0).stage, "ready");
  assert.equal(evaluate(1).count, 2);
  assert.deepEqual(evaluate(2), { stage: "blocked", reason: "AUTO_REVIEW_P0_LIMIT_EXCEEDED", count: 3 });
  assert.deepEqual(evaluate(0, false), { stage: "blocked", reason: "REVIEW_SESSION_NOT_ISOLATED", count: 0 });
  assert.deepEqual(evaluate(0, true, { verdict: "parse_failed" }), { stage: "blocked", reason: "REVIEW_PARSE_FAILED", count: 0 });
  const approve = parseStructuredReviewOutput(fenced("enoia-review-json", review));
  assert.equal(evaluate(0, true, approve).stage, "human_acceptance");
  assert.equal(evaluate(0, true, approve, false, false).stage, "in_review");
  assert.deepEqual(evaluate(0, true, approve, true), { stage: "in_review", nextRole: "qa", count: 0 });
});
