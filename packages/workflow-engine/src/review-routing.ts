import { z } from "zod";
import type { WorkflowConfig, WorkflowRole, WorkflowStage } from "./v1-workflow.ts";

const text = z.string().trim().min(1).max(8192).refine(value => !value.includes("\0"));
const p0 = z.strictObject({ location: text, scenario: text, impact: text, evidence: text });
const p1 = z.strictObject({ location: text, impact: text, evidence: text });
const p2 = z.strictObject({ location: text, note: text });
const review = z.strictObject({ verdict: z.enum(["approve", "request_changes"]), summary: text,
  p0: z.array(p0), p1: z.array(p1), p2: z.array(p2) }).refine(value => (value.verdict === "approve") === (value.p0.length === 0));
const check = z.strictObject({ name: text, passed: z.boolean(), detail: text });
const qa = z.strictObject({ verdict: z.enum(["pass", "fail"]), summary: text,
  positiveChecks: z.array(check), negativeChecks: z.array(check), evidence: z.array(text) }).refine(value => value.verdict === "fail" ||
  (value.evidence.length >= 1 && value.positiveChecks.some(item => item.passed) &&
    new Set(value.negativeChecks.filter(item => item.passed).map(item => item.name.toLowerCase())).size >= 2 &&
    [...value.positiveChecks, ...value.negativeChecks].every(item => item.passed)));

function hasDuplicateKeys(source: string) {
  const objects: Set<string>[] = [];
  for (const token of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}]/g)) {
    const value = token[0];
    if (value === "{") objects.push(new Set());
    else if (value === "}") objects.pop();
    else if (/^\s*:/.test(source.slice(token.index + value.length))) {
      const object = objects.at(-1)!;
      const key: string = JSON.parse(value);
      if (object.has(key)) return true;
      object.add(key);
    }
  }
  return false;
}

function parseBlock<Schema extends z.ZodType>(input: string, language: string, schema: Schema): z.output<Schema> | { verdict: "parse_failed" } {
  const failed = { verdict: "parse_failed" } as const;
  const lines = input.split(/\r\n?|\n/);
  let fence: { marker: string; start: number; target: boolean } | undefined;
  let source: string | undefined;
  for (const [index, line] of lines.entries()) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const [, marker = "", info = ""] = match;
    if (fence) {
      if (marker[0] !== fence.marker[0] || marker.length < fence.marker.length || !/^[ \t]*$/.test(info)) continue;
      if (fence.target) {
        if (source !== undefined) return failed;
        source = lines.slice(fence.start + 1, index).join("\n");
      }
      fence = undefined;
    } else if (marker[0] !== "`" || !info.includes("`")) {
      const [tag] = info.trim().split(/[ \t]+/);
      if (tag === language && (source !== undefined || info.trim() !== language)) return failed;
      fence = { marker, start: index, target: tag === language };
    }
  }
  if (fence?.target || source === undefined) return failed;
  try {
    const value: unknown = JSON.parse(source);
    if (hasDuplicateKeys(source)) return failed;
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : failed;
  } catch { return failed; }
}

export const parseStructuredReviewOutput = (input: string) => parseBlock(input, "enoia-review-json", review);
export const parseStructuredQaOutput = (input: string) => parseBlock(input, "enoia-qa-json", qa);
export type HumanReworkContext = { source: "human_rejection"; candidateId: string; summary: string; reason: string;
  decisionId: string; rejectedBy: string; p0: [] };
export type ReworkContext = { source?: "auto_review"; candidateId: string; summary: string; p0: z.infer<typeof p0>[] } | HumanReworkContext;

export function dispatchStage(role: WorkflowRole, stage: WorkflowStage | null, hasCandidate: boolean) {
  if (role === "reviewer" || role === "qa") return stage === "in_review" && hasCandidate ? stage : null;
  return stage === "ready" ? "in_progress" : null;
}

export type ReviewNode = { nodeId: string; status: string; repoIds: readonly string[]; agents: readonly string[];
  activeRunCount: number; maxConcurrency: number };
export function eligibleReviewTargets(nodes: readonly ReviewNode[], repoId: string, sourceAgent: string | null) {
  return nodes.filter(node => node.status === "online" && node.activeRunCount < node.maxConcurrency && node.repoIds.includes(repoId))
    .flatMap(node => node.agents.map(agent => ({ nodeId: node.nodeId, agent, heterogeneous: sourceAgent !== null && agent !== sourceAgent,
      heterogeneousFallback: sourceAgent === null || agent === sourceAgent })))
    .sort((left, right) => Number(right.heterogeneous) - Number(left.heterogeneous) || left.nodeId.localeCompare(right.nodeId) || left.agent.localeCompare(right.agent));
}

export function selectReviewTarget(input: { repoId: string; candidateSourceAgent: string | null;
  availableNodes: readonly ReviewNode[]; requireHeterogeneousReview: boolean }) {
  const [target] = eligibleReviewTargets(input.availableNodes, input.repoId, input.candidateSourceAgent);
  if (!target) return { waitingReason: "NO_ELIGIBLE_REVIEWER_NODE" } as const;
  if (input.requireHeterogeneousReview && !target.heterogeneous) return { waitingReason: "HETEROGENEOUS_NODE_REQUIRED" } as const;
  return target;
}

export function evaluateAutoReviewOutcome(input: { sessionIsolated: boolean; review: ReturnType<typeof parseStructuredReviewOutput>;
  autoReviewRejectCount: number; config: Pick<WorkflowConfig, "autoReworkOnReject" | "autoQaAfterReview"> & { maxAutoReviewRejections?: number };
  hasHumanAcceptance: boolean }) {
  const { review: result, config, autoReviewRejectCount: count } = input;
  if (!input.sessionIsolated) return { stage: "blocked", reason: "REVIEW_SESSION_NOT_ISOLATED", count } as const;
  if (result.verdict === "parse_failed") return { stage: "blocked", reason: "REVIEW_PARSE_FAILED", count } as const;
  if (result.verdict === "request_changes") {
    if (count + 1 > (config.maxAutoReviewRejections ?? 2)) return { stage: "blocked", reason: "AUTO_REVIEW_P0_LIMIT_EXCEEDED", count: count + 1 } as const;
    return { stage: "ready", count: count + 1, nextRole: config.autoReworkOnReject ? "developer" : null, rework: result } as const;
  }
  if (config.autoQaAfterReview) return { stage: "in_review", nextRole: "qa", count } as const;
  return { stage: input.hasHumanAcceptance ? "human_acceptance" : "in_review", count } as const;
}
