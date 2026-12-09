import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";

export const V2_CAPABILITIES = [
  "doc_read",
  "doc_write_draft",
  "repo_read",
  "repo_write_worktree",
  "exec_test",
  "review_structured",
  "platform_cli",
] as const;
export const V2_STAGES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "waiting_acceptance",
  "done",
] as const;
export const V2_DISPOSITIONS = ["normal", "blocked", "cancelled"] as const;
export const V2_DATA_BOUNDARIES = ["local_only", "org_approved_cloud", "personal_cloud"] as const;
export const V2_BACKEND_KINDS = ["direct_llm_api", "acp_runtime"] as const;
export const V2_UNLOCK_ON = ["artifact_accepted", "pr_merged"] as const;
export type Capability = (typeof V2_CAPABILITIES)[number];
export type DataBoundary = (typeof V2_DATA_BOUNDARIES)[number];
export type BackendKind = (typeof V2_BACKEND_KINDS)[number];
export const workflowEndpoint = "$workflow";
const key = z
  .string()
  .min(1)
  .max(255)
  .refine((s) => s.trim() === s && !s.includes("\0"));
const integer = z.int().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
export const v2PortSchema = z.strictObject({
  key,
  artifactKind: key,
  schemaId: key,
  schemaVersion: z.union([z.int().positive(), key]),
  cardinality: z.enum(["one", "many"]),
  required: z.boolean(),
});
export const v2GateSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("dependency"),
    parameters: z.strictObject({ unlockOn: z.enum(V2_UNLOCK_ON).optional() }),
  }),
  z.strictObject({ kind: z.literal("schema_valid"), parameters: z.strictObject({ port: key }) }),
  z.strictObject({
    kind: z.literal("independent_verdict"),
    parameters: z.strictObject({ kind: z.enum(["review", "qa"]) }),
  }),
  z.strictObject({ kind: z.literal("human_decision"), parameters: z.strictObject({ humanPolicyId: key }) }),
  z.strictObject({ kind: z.literal("revision_current"), parameters: z.strictObject({ port: key }) }),
  z.strictObject({
    kind: z.literal("budget_available"),
    parameters: z.strictObject({ costCapMicros: integer, currency }),
  }),
]);
// Bound each collection before Zod visits its elements (array.max alone runs afterwards).
const boundedArray = <T extends z.ZodType>(element: T, limit: number) =>
  z
    .unknown()
    .refine((value) => !Array.isArray(value) || value.length <= limit, `Array exceeds ${limit} entries`)
    .pipe(z.array(element));
const maxGraphNodes = 256,
  maxGraphEdges = 1024,
  maxPorts = 64;
const ports = boundedArray(v2PortSchema, maxPorts);
const endpoint = z.strictObject({ node: key, port: key });
export const v2NodeSchema = z.strictObject({
  key,
  kind: z.enum(["produce", "review", "qa", "decision", "human_gate"]),
  owner: z.union([z.strictObject({ roleRevisionId: key }), z.strictObject({ humanPolicyId: key })]),
  inputs: ports,
  outputs: ports,
  requiredCapabilities: boundedArray(z.enum(V2_CAPABILITIES), 7),
  entryGates: boundedArray(v2GateSchema, 64),
  exitGates: boundedArray(v2GateSchema, 64),
  timeoutSec: z.int().min(1).max(86400),
  maxReworkRounds: z.int().min(0).max(100),
  costCapMicros: integer.optional(),
  currency: currency.optional(),
  reworkTarget: key.optional(),
  allowedChoices: boundedArray(key, 64).optional(),
});
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exceedsLimit = (value: unknown, limit: number) => Array.isArray(value) && value.length > limit;
const withinPortLimit = (value: unknown) =>
  !isRecord(value) ||
  (!exceedsLimit(value.inputs, maxPorts) &&
    !exceedsLimit(value.outputs, maxPorts) &&
    (!Array.isArray(value.inputs) ||
      !Array.isArray(value.outputs) ||
      value.inputs.length + value.outputs.length <= maxPorts));
// Check collection lengths across the graph before reading a single port or edge.
const boundedGraph = z
  .unknown()
  .refine(
    (value) =>
      !isRecord(value) ||
      (!exceedsLimit(value.nodes, maxGraphNodes) &&
        !exceedsLimit(value.edges, maxGraphEdges) &&
        !exceedsLimit(value.inputs, maxPorts) &&
        !exceedsLimit(value.outputs, maxPorts) &&
        (!Array.isArray(value.nodes) || value.nodes.every(withinPortLimit))),
    "Graph exceeds node, edge or port limits",
  );
export const workflowGraphV2Schema = boundedGraph.pipe(
  z.strictObject({
    schemaVersion: z.literal(2),
    key,
    inputs: ports,
    outputs: ports,
    nodes: boundedArray(v2NodeSchema, maxGraphNodes).refine(
      (nodes) => nodes.length > 0,
      "Expected at least one node",
    ),
    edges: boundedArray(
      z.strictObject({ key, from: endpoint, to: endpoint, when: key.optional() }),
      maxGraphEdges,
    ),
  }),
);
export type WorkflowGraphV2 = z.infer<typeof workflowGraphV2Schema>;
type Node = WorkflowGraphV2["nodes"][number];
type Edge = WorkflowGraphV2["edges"][number];
type Port = Node["inputs"][number];

export function canonicalizeJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonicalizeJson).join(",")}]`;
  if (
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  ) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
      .join(",")}}`;
  }
  throw new TypeError("Expected a finite JSON value");
}
export const sha256Hex = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));

function indexGraph(graph: WorkflowGraphV2) {
  const nodes = new Map(graph.nodes.map((n) => [n.key, n]));
  const incoming = new Map<string, Edge[]>(),
    outgoing = new Map<string, Edge[]>();
  for (const k of [workflowEndpoint, ...nodes.keys()]) {
    incoming.set(k, []);
    outgoing.set(k, []);
  }
  for (const e of graph.edges) {
    incoming.get(e.to.node)?.push(e);
    outgoing.get(e.from.node)?.push(e);
  }
  const degrees = new Map(
    graph.nodes.map((n) => [
      n.key,
      incoming.get(n.key)!.filter((e) => e.from.node !== workflowEndpoint).length,
    ]),
  );
  const order = graph.nodes.filter((n) => degrees.get(n.key) === 0);
  for (let i = 0; i < order.length; i++)
    for (const e of outgoing.get(order[i]!.key)!) {
      const next = nodes.get(e.to.node);
      if (!next) continue;
      const degree = degrees.get(next.key)! - 1;
      degrees.set(next.key, degree);
      if (degree === 0) order.push(next);
    }
  return { nodes, incoming, outgoing, order };
}
export interface GraphValidationOptions {
  roleCeilings?: Record<string, readonly Capability[]>;
  roleKeysByRevision?: Record<string, string>;
  requireDistinctReviewerRole?: boolean;
}
type GraphError = { code: string; path: string; message: string };
type InvalidGraph = { ok: false; errors: GraphError[]; truncated?: boolean };
export function parseWorkflowGraphV2(raw: unknown): { ok: true; graph: WorkflowGraphV2 } | InvalidGraph {
  const parsed = workflowGraphV2Schema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      truncated: parsed.error.issues.length > 64,
      errors: parsed.error.issues.slice(0, 64).map((i) => ({
        code: "INVALID_SCHEMA",
        path: i.path.join("."),
        message: i.message,
      })),
    };
  return { ok: true, graph: parsed.data };
}
export function validateWorkflowGraphV2(raw: unknown, opts: GraphValidationOptions = {}) {
  const parsed = parseWorkflowGraphV2(raw);
  return parsed.ok ? validateParsedWorkflowGraphV2(parsed.graph, opts) : parsed;
}
export function validateParsedWorkflowGraphV2(
  graph: WorkflowGraphV2,
  opts: GraphValidationOptions = {},
): { ok: true; graph: WorkflowGraphV2; digest: string } | InvalidGraph {
  const errors: GraphError[] = [];
  let truncated = false;
  const error = (code: string, path: string, message: string) => {
    if (errors.length < 64) errors.push({ code, path, message });
    else truncated = true;
  };
  function unique(keys: string[], path: string) {
    if (new Set(keys).size !== keys.length) error("DUPLICATE_KEY", path, "Keys must be unique in this scope");
  }
  unique(
    graph.nodes.map((n) => n.key),
    "nodes",
  );
  unique(
    graph.edges.map((e) => e.key),
    "edges",
  );
  for (const n of [graph, ...graph.nodes])
    for (const direction of ["inputs", "outputs"] as const)
      unique(
        n[direction].map((p) => p.key),
        `${n.key}.${direction}`,
      );
  const { nodes, incoming, outgoing, order } = indexGraph(graph);
  const portMap = (ports: Port[]) => new Map(ports.map((p) => [p.key, p]));
  const sources = new Map(graph.nodes.map((n) => [n.key, portMap(n.outputs)]));
  const targets = new Map(graph.nodes.map((n) => [n.key, portMap(n.inputs)]));
  sources.set(workflowEndpoint, portMap(graph.inputs));
  targets.set(workflowEndpoint, portMap(graph.outputs));
  const source = (e: Edge) => sources.get(e.from.node)?.get(e.from.port);
  for (const n of graph.nodes) {
    const role = "roleRevisionId" in n.owner ? n.owner.roleRevisionId : null;
    if (n.key === workflowEndpoint) error("RESERVED_NODE_KEY", n.key, "Reserved workflow endpoint");
    if ((n.kind === "human_gate") !== (role === null))
      error("INVALID_OWNER", n.key, "Owner does not match node kind");
    if (
      role &&
      opts.roleCeilings &&
      (!Object.hasOwn(opts.roleCeilings, role) ||
        n.requiredCapabilities.some((c) => !opts.roleCeilings![role]!.includes(c)))
    )
      error("CAPABILITY_EXCEEDS_CEILING", n.key, "Role missing or capability outside role ceiling");
    if (
      ["human_gate", "review", "qa"].includes(n.kind) &&
      n.requiredCapabilities.some(
        (c) =>
          c === "platform_cli" ||
          c === "doc_write_draft" ||
          c === "repo_write_worktree" ||
          (c === "exec_test" && n.kind !== "qa"),
      )
    )
      error("READONLY_ROLE_WRITE_FORBIDDEN", n.key, "Capability incompatible with read-only node");
    unique(n.requiredCapabilities, `${n.key}.requiredCapabilities`);
    for (const [gates, ports] of [
      [n.entryGates, targets],
      [n.exitGates, sources],
    ] as const)
      for (const gate of gates) {
        if (
          (gate.kind === "schema_valid" || gate.kind === "revision_current") &&
          !ports.get(n.key)?.has(gate.parameters.port)
        )
          error("UNKNOWN_GATE_PORT", n.key, "Gate port is missing");
      }
    if (
      n.kind === "decision" &&
      n.requiredCapabilities.some((c) =>
        ["doc_write_draft", "repo_write_worktree", "exec_test", "platform_cli"].includes(c),
      )
    )
      error("READONLY_ROLE_WRITE_FORBIDDEN", n.key, "Decision cannot write or execute tests");
    if (n.currency && n.costCapMicros === undefined)
      error("COST_CAP_REQUIRED", n.key, "Currency requires a cost cap");
    if (n.costCapMicros !== undefined && !n.currency)
      error("CURRENCY_REQUIRED", n.key, "Cost cap requires a currency");
    const choices = n.allowedChoices ?? [];
    if (n.kind === "decision") {
      unique(choices, `${n.key}.allowedChoices`);
      if (!choices.length || choices.some((c) => !outgoing.get(n.key)!.some((e) => e.when === c)))
        error("DECISION_CHOICE_UNROUTED", n.key, "Every decision needs routed choices");
    } else if (n.allowedChoices) error("UNEXPECTED_CHOICES", n.key, "Only decisions have choices");
    if (
      n.reworkTarget &&
      (!["human_gate", "review", "qa"].includes(n.kind) || nodes.get(n.reworkTarget)?.kind !== "produce")
    )
      error("INVALID_REWORK_TARGET", n.key, "Rework requires an upstream producer");
  }
  for (const e of graph.edges) {
    const producer = nodes.get(e.from.node);
    const a = source(e),
      b = targets.get(e.to.node)?.get(e.to.port);
    if (!a || !b) error("UNKNOWN_ENDPOINT", e.key, "Missing source output or target input");
    else if (
      a.artifactKind !== b.artifactKind ||
      a.schemaId !== b.schemaId ||
      a.schemaVersion !== b.schemaVersion ||
      (a.cardinality === "many" && b.cardinality === "one")
    )
      error("PORT_INCOMPATIBLE", e.key, "Artifact type, version or cardinality mismatch");
    if (
      producer?.kind === "decision"
        ? !e.when || !producer.allowedChoices?.includes(e.when)
        : e.when !== undefined
    )
      error("INVALID_EDGE_CHOICE", e.key, "Condition must match the source decision");
  }
  if (opts.requireDistinctReviewerRole ?? !!opts.roleKeysByRevision) {
    const lineage = new Map<string, Set<string>>();
    for (const n of order) {
      const authors = new Set<string>();
      for (const edge of incoming.get(n.key)!)
        for (const author of lineage.get(edge.from.node) ?? []) authors.add(author);
      if ("roleRevisionId" in n.owner) {
        const id = n.owner.roleRevisionId;
        const role = opts.roleKeysByRevision
          ? Object.hasOwn(opts.roleKeysByRevision, id) && opts.roleKeysByRevision[id]
          : id;
        if (n.kind === "review" && (!role || authors.has("") || authors.has(role)))
          error("REVIEWER_SAME_ROLE_AS_PRODUCER", n.key, "Distinct reviewer role must be established");
        if (n.kind === "produce") authors.add(role || "");
      }
      lineage.set(n.key, authors);
    }
  }
  if (order.length !== graph.nodes.length) error("GRAPH_CYCLE", "edges", "Normal edges must form a DAG");
  if (errors.length) return { ok: false, errors, truncated };

  // Walk only decisions actually reached. Active artifact wires also establish execution order:
  // consecutive nodes must share a live edge. This admits ordered diamonds and rejects siblings.
  const reached = new Set<string>(),
    outputs = new Set<string>(),
    choices = new Map<string, string>();
  const active = new Set<string>([workflowEndpoint]);
  const live = (e: Edge) =>
    active.has(e.from.node) && (e.when === undefined || choices.get(e.from.node) === e.when);
  function checkInputs(ports: Port[], wires: Edge[], scope: string) {
    const byPort = new Map<string, Edge[]>();
    for (const wire of wires) {
      const feeds = byPort.get(wire.to.port);
      if (feeds) feeds.push(wire);
      else byPort.set(wire.to.port, [wire]);
    }
    for (const p of ports) {
      const feeds = byPort.get(p.key) ?? [];
      if (p.required && !feeds.some((e) => source(e)!.required))
        error("REQUIRED_INPUT_MISSING", `${scope}.${p.key}`, "No guaranteed artifact on this branch");
      if (p.cardinality === "one" && feeds.length > 1)
        error("MULTIPLE_INPUTS", `${scope}.${p.key}`, "Multiple live sources for a single port");
    }
  }
  let remainingWork = 65536;
  function visit(i: number, previous?: string) {
    if (errors.length) return;
    const n = order[i];
    const all = incoming.get(n?.key ?? workflowEndpoint)!;
    remainingWork -= 1 + all.length * 4 + (n?.inputs ?? graph.outputs).length;
    if (remainingWork < 0) {
      error("GRAPH_BRANCH_EXPLOSION", "nodes", "Branch validation exceeded the state limit");
      return;
    }
    if (!n) {
      const wires = incoming.get(workflowEndpoint)!.filter(live);
      checkInputs(graph.outputs, wires, workflowEndpoint);
      for (const e of wires) outputs.add(e.to.port);
      if (previous && !wires.some((e) => e.from.node === previous))
        error("NODE_UNREACHABLE", previous, "Terminal node does not deliver a workflow output");
      return;
    }
    const wires = all.filter(live);
    if (all.length && !wires.length) {
      visit(i + 1, previous);
      return;
    }
    reached.add(n.key);
    if (previous && !wires.some((e) => e.from.node === previous))
      error("CONCURRENT_SPLIT_UNSUPPORTED", n.key, "Active nodes require independent execution");
    checkInputs(n.inputs, wires, n.key);
    if (n.reworkTarget && !active.has(n.reworkTarget))
      error("INVALID_REWORK_TARGET", n.key, "Producer must be a strict ancestor on this branch");
    active.add(n.key);
    if (n.kind === "decision") {
      for (const c of n.allowedChoices!) {
        choices.set(n.key, c);
        visit(i + 1, n.key);
      }
      choices.delete(n.key);
    } else visit(i + 1, n.key);
    active.delete(n.key);
  }
  visit(0);
  if (!errors.length) {
    for (const n of graph.nodes)
      if (!reached.has(n.key)) error("NODE_UNREACHABLE", n.key, "No reachable execution");
    for (const p of graph.outputs)
      if (!outputs.has(p.key)) error("OUTPUT_UNREACHABLE", p.key, "No reachable output");
  }
  if (errors.length) return { ok: false, errors, truncated };
  try {
    return { ok: true, graph, digest: sha256Hex(canonicalizeJson(graph)) };
  } catch {
    return { ok: false, errors: [{ code: "INVALID_SCHEMA", path: "", message: "Graph is not JSON" }] };
  }
}

/** For a published graph, the first topologically ordered live target is the serial successor. */
export function resolveNextDeterministicStep(
  graph: WorkflowGraphV2,
  currentNodeKey: string,
  opts: { decisionChoice?: string } = {},
) {
  const { nodes, order, outgoing } = indexGraph(graph);
  const n = nodes.get(currentNodeKey);
  if (!n) return { kind: "blocked_no_successor" } as const;
  if (n.kind === "decision") {
    if (opts.decisionChoice === undefined)
      return { kind: "decision_required", allowedChoices: n.allowedChoices! } as const;
    if (!n.allowedChoices?.includes(opts.decisionChoice)) return { kind: "invalid_choice" } as const;
  }
  const edges = outgoing.get(n.key)!.filter((e) => n.kind !== "decision" || e.when === opts.decisionChoice);
  const next = order.find((target) => edges.some((e) => e.to.node === target.key));
  if (next) return { kind: "next", nodeKey: next.key } as const;
  return edges.some((e) => e.to.node === workflowEndpoint)
    ? ({ kind: "completed" } as const)
    : ({ kind: "blocked_no_successor" } as const);
}
