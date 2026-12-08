import { ChatError } from "./errors.ts";
import { roleSchema, workflowProposalSchema } from "@orbyt/workflow-engine";
import type { z } from "zod";

type JsonSchema =
  | { type: "string"; minLength?: number; enum?: readonly string[] }
  | { type: "integer"; minimum?: number }
  | { type: "boolean" }
  | { type: "array"; items: JsonSchema; minItems?: number }
  | ObjectSchema;

interface ObjectSchema {
  type: "object";
  properties: Readonly<Record<string, JsonSchema>>;
  required: readonly string[];
  additionalProperties: false;
}

type ValueOf<Schema extends JsonSchema> = Schema extends {
  enum: readonly (infer Choice extends string)[];
}
  ? Choice
  : Schema extends { type: "string" }
    ? string
    : Schema extends { type: "integer" }
      ? number
      : Schema extends { type: "boolean" }
        ? boolean
        : Schema extends { type: "array"; items: infer Item extends JsonSchema }
          ? ValueOf<Item>[]
          : Schema extends ObjectSchema
            ? keyof Schema["properties"] extends never
              ? Record<string, never>
              : {
                  [
                    Key in keyof Schema["properties"] as Key extends Schema["required"][number]
                      ? Key
                      : never
                  ]: ValueOf<Schema["properties"][Key]>;
                } & {
                  [
                    Key in keyof Schema["properties"] as Key extends Schema["required"][number]
                      ? never
                      : Key
                  ]?: ValueOf<Schema["properties"][Key]>;
                }
            : never;

function object<
  const Properties extends Record<string, JsonSchema>,
  const Required extends readonly (keyof Properties & string)[],
>(properties: Properties, required: Required) {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  } as const;
}

const text = { type: "string" } as const;
const nonEmpty = { type: "string", minLength: 1 } as const;
const identifiers = { type: "array", items: nonEmpty } as const;
const flag = { type: "boolean" } as const;
const config = object({
  autoReviewOnInReview: flag, autoQaAfterReview: flag, maxAutoReviewRejections: { type: "integer", minimum: 0 },
  requireHeterogeneousReview: flag, autoReworkOnReject: flag, enforceDependencyLock: flag,
  approvalGates: { type: "array", items: object({ transition: { type: "string", enum: ["backlog_to_ready", "human_acceptance_to_done"] },
    approverRoles: { type: "array", items: { type: "string", enum: ["owner", "admin"] } }, approverUserIds: identifiers }, ["transition", "approverRoles"]) },
}, ["autoReviewOnInReview", "autoQaAfterReview", "maxAutoReviewRejections", "requireHeterogeneousReview", "autoReworkOnReject", "enforceDependencyLock", "approvalGates"]);
const templateUpdate = object({ overrideMode: { type: "string", enum: ["override", "inherit"] }, content: text, changeNote: text }, ["overrideMode"]);

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly policy: "ALLOW" | "ASK";
  readonly inputSchema: ObjectSchema;
}

const definitions = {
  list_projects: {
    policy: "ALLOW",
    description: "List projects visible in the current workspace.",
    inputSchema: object({}, []),
  },
  query_tasks: {
    policy: "ALLOW",
    description:
      "Query accessible tasks, optionally by project, status, search text or blocked state.",
    inputSchema: object(
      {
        projectId: nonEmpty,
        status: nonEmpty,
        query: nonEmpty,
        blockedOnly: { type: "boolean" },
      },
      [],
    ),
  },
  get_runtime_status: {
    policy: "ALLOW",
    description:
      "Get current status and free slots of caller-visible runtime nodes.",
    inputSchema: object({ nodeId: nonEmpty }, []),
  },
  get_run_diff_summary: {
    policy: "ALLOW",
    description: "Get the sanitized diff summary of an accessible run.",
    inputSchema: object({ runId: nonEmpty }, ["runId"]),
  },
  get_project_workflow: {
    policy: "ALLOW",
    description: "Read the workflow configuration and column mapping of an accessible project in the current scope.",
    inputSchema: object({ projectId: nonEmpty }, ["projectId"]),
  },
  propose_update_workflow: {
    policy: "ASK",
    description: "Request human confirmation to update a project's workflow, role templates, or both atomically. Only custom accepts config; only override accepts content.",
    inputSchema: object({ projectId: nonEmpty,
      workflow: object({ templateKey: { type: "string", enum: ["standard", "fast", "custom"] }, config,
        expectedVersion: { type: "integer", minimum: 0 } }, ["templateKey"]),
      roleTemplates: object(Object.fromEntries(roleSchema.options.map(role => [role, templateUpdate])), []),
    }, ["projectId"]),
  },
  propose_create_tasks: {
    policy: "ASK",
    description:
      "Request human confirmation to create tasks and dependency links. Omit both status and columnId to use the bound backlog, otherwise ready (default to-do without a binding). Stage dependent tasks in this default column.",
    inputSchema: object(
      {
        projectId: nonEmpty,
        tasks: {
          type: "array",
          minItems: 1,
          items: object(
            {
              tempId: nonEmpty,
              title: nonEmpty,
              description: text,
              priority: nonEmpty,
              status: nonEmpty,
              columnId: nonEmpty,
              assigneeEmail: nonEmpty,
              dependsOnTempIds: identifiers,
              dependsOnTaskIds: identifiers,
              relationType: { type: "string", enum: ["blocks", "subtask"] },
            },
            ["tempId", "title"],
          ),
        },
      },
      ["projectId", "tasks"],
    ),
  },
  propose_transition_task: {
    policy: "ASK",
    description:
      "Request human confirmation to move or edit a task. Supply at least one change.",
    inputSchema: object(
      {
        taskId: nonEmpty,
        targetStatus: nonEmpty,
        targetColumnId: nonEmpty,
        title: nonEmpty,
        description: text,
        priority: nonEmpty,
      },
      ["taskId"],
    ),
  },
  propose_dispatch_run: {
    policy: "ASK",
    description:
      "Request human confirmation to dispatch a task to a runtime node.",
    inputSchema: object(
      {
        taskId: nonEmpty,
        nodeId: nonEmpty,
        role: {
          type: "string",
          enum: ["architect", "developer", "reviewer", "qa"],
        },
        agent: nonEmpty,
        timeoutSec: { type: "integer", minimum: 1 },
      },
      ["taskId", "nodeId", "role"],
    ),
  },
} as const satisfies Record<string, Omit<ToolDefinition, "name">>;

export const chatTools: readonly ToolDefinition[] = Object.entries(
  definitions,
).map(([name, definition]) => ({ name, ...definition }));

type Definitions = typeof definitions;
export type ToolName = keyof Definitions;
export type ToolArgs<Name extends ToolName> = Name extends "propose_update_workflow" ? z.output<typeof workflowProposalSchema> : ValueOf<
  Definitions[Name]["inputSchema"]
>;
type NamesWithPolicy<Policy extends ToolDefinition["policy"]> = {
  [Name in ToolName]: Definitions[Name]["policy"] extends Policy ? Name : never;
}[ToolName];
type CallsNamed<Names extends ToolName> = {
  [Name in Names]: { name: Name; args: ToolArgs<Name> };
}[Names];
export type ReadOnlyToolCall = CallsNamed<NamesWithPolicy<"ALLOW">>;
export type ProposalAction = CallsNamed<NamesWithPolicy<"ASK">>;
export type ChatToolCall = ReadOnlyToolCall | ProposalAction;

function matches(value: unknown, schema: JsonSchema): boolean {
  switch (schema.type) {
    case "string":
      return (
        typeof value === "string" &&
        (schema.minLength === undefined || value.length >= schema.minLength) &&
        (schema.enum === undefined || schema.enum.includes(value))
      );
    case "integer":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        (schema.minimum === undefined || value >= schema.minimum)
      );
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return (
        Array.isArray(value) &&
        (schema.minItems === undefined || value.length >= schema.minItems) &&
        value.every((item: unknown) => matches(item, schema.items))
      );
    case "object":
      return (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        schema.required.every((key) => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, field]: [string, unknown]) => {
          const property = schema.properties[key];
          return (
            Object.hasOwn(schema.properties, key) &&
            property !== undefined &&
            matches(field, property)
          );
        })
      );
  }
}

function isToolName(name: string): name is ToolName {
  return Object.hasOwn(definitions, name);
}

function isChatToolCall(call: {
  name: string;
  args: unknown;
}): call is ChatToolCall {
  return (
    isToolName(call.name) &&
    matches(call.args, definitions[call.name].inputSchema)
  );
}

export function parseChatToolCall(
  name: string,
  argumentsJson: string,
): ChatToolCall {
  let args: unknown;
  try {
    args = JSON.parse(argumentsJson);
  } catch {
    throw new ChatError("TOOL_INPUT_INVALID");
  }
  if (name === "propose_update_workflow") {
    const result = workflowProposalSchema.safeParse(args);
    if (!result.success) throw new ChatError("TOOL_INPUT_INVALID");
    return { name, args: result.data };
  }
  const call = { name, args };
  if (
    !isChatToolCall(call) ||
    (call.name === "propose_transition_task" &&
      Object.keys(call.args).length === 1)
  ) {
    throw new ChatError("TOOL_INPUT_INVALID");
  }
  return call;
}

export function isProposalAction(call: ChatToolCall): call is ProposalAction {
  return definitions[call.name].policy === "ASK";
}
