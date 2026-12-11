import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { sha256Hex, workflowIdSchema as id } from "@enoia/workflow-engine";
import {
  ChatError,
  type ChatScope,
  type ChatToolRuntime,
  type ToolDefinition,
} from "@enoia/chat-orchestrator";
import db from "../database";
import {
  deliveryProjectsTable as delivery,
  libraryDocumentsTable as docs,
  projectRoleBindingsTable as bindings,
  backendProfilesTable as profiles,
  rolesTable as roles,
  workflowRevisionsTable as workflows,
} from "../database/enoia-v2-schema";
import { authorized, bad } from "./v2-command-common";
import { invokePhaseACommand, type Principal } from "./v2-command-gateway";
import { draftInput, startInput } from "./v2-delivery-state";
import { deliveryReport } from "./v2-delivery-report";
import type { EnoiaTransaction as Tx } from "./guards";
const fields = {
  title: { type: "string" },
  description: { type: "string" },
  acceptanceCriteria: { type: "array", items: { type: "string" } },
  workflowKey: { type: "string" },
} as const;
const ids = { type: "array", items: { type: "string" } } as const;
const schemas = {
  v2_get_project_delivery_overview: z.strictObject({}),
  v2_search_libraries: z.strictObject({ q: id.optional() }),
  v2_get_delivery_report: z.strictObject({ taskId: id }),
  v2_draft_delivery_plan: draftInput,
  v2_propose_start_delivery: startInput.omit({ sessionId: true }),
};
const specs: {
  name: keyof typeof schemas;
  description: string;
  props: ToolDefinition["inputSchema"]["properties"];
  required: string[];
}[] = [
  {
    name: "v2_get_project_delivery_overview",
    description: "查看项目已发布工作流、岗位绑定与后端边界",
    props: {},
    required: [],
  },
  {
    name: "v2_search_libraries",
    description: "查询已发布的三库文档",
    props: { q: { type: "string" } },
    required: [],
  },
  {
    name: "v2_get_delivery_report",
    description: "读取任务交付报告",
    props: { taskId: { type: "string" } },
    required: ["taskId"],
  },
  {
    name: "v2_draft_delivery_plan",
    description: "保存交付计划草稿",
    props: {
      ...fields,
      key: { type: "string" },
      referenceDocumentIds: ids,
      notes: { type: "string" },
    },
    required: ["title", "description", "acceptanceCriteria"],
  },
  {
    name: "v2_propose_start_delivery",
    description: "提交待真人确认的交付计划",
    props: {
      ...fields,
      draftRevisionId: { type: "string" },
      workflowRevisionId: { type: "string" },
      inputRevisionIds: ids,
      estimatedMaxTokens: { type: "integer", minimum: 1 },
    },
    required: ["title", "description", "acceptanceCriteria"],
  },
];
const cardSchema = z.object({
  kind: z.literal("v2_pending_action"),
  actionId: id,
  reviewUrl: z.string(),
  previewSummary: z.unknown(),
  status: z.string(),
  expiresAt: z.string(),
});
export function actionCard(result: unknown) {
  const parsed = z
    .object({ name: z.literal("v2_propose_start_delivery"), data: cardSchema })
    .safeParse(result);
  return parsed.success ? parsed.data.data : null;
}
async function overview(tx: Tx, w: string, projectId: string, userId: string) {
  const [project] = await tx
    .select({ defaultWorkflowKey: delivery.defaultWorkflowKey })
    .from(delivery)
    .where(
      and(
        eq(delivery.projectId, projectId),
        eq(delivery.workspaceId, w),
        eq(delivery.writerMode, "v2"),
      ),
    );
  if (!project) throw bad(409, "PROJECT_NOT_V2");
  const [workflow] = await tx
    .select({
      workflowRevisionId: workflows.id,
      workflowKey: workflows.workflowKey,
      version: workflows.version,
    })
    .from(workflows)
    .innerJoin(
      docs,
      and(
        eq(docs.id, workflows.libraryDocumentId),
        eq(docs.publishedRevisionId, workflows.libraryRevisionId),
      ),
    )
    .where(
      and(
        eq(workflows.workspaceId, w),
        eq(workflows.workflowKey, project.defaultWorkflowKey ?? ""),
        eq(docs.lifecycleState, "published"),
        or(eq(docs.projectId, projectId), isNull(docs.projectId)),
      ),
    );
  const roleBindings = await tx
    .select({
      roleKey: roles.key,
      model: profiles.model,
      kind: profiles.kind,
      dataBoundary: profiles.dataBoundary,
      billingKind: profiles.billingKind,
    })
    .from(bindings)
    .innerJoin(roles, eq(roles.id, bindings.roleId))
    .innerJoin(profiles, eq(profiles.id, bindings.backendProfileId))
    .where(
      and(
        eq(bindings.projectId, projectId),
        eq(bindings.isActive, true),
        isNull(profiles.disabledAt),
        or(
          eq(profiles.billingKind, "workspace"),
          eq(profiles.ownerUserId, userId),
        ),
      ),
    );
  const libraries = await tx
    .select({
      documentId: docs.id,
      revisionId: docs.publishedRevisionId,
      kind: docs.libraryKind,
      title: docs.title,
    })
    .from(docs)
    .where(
      and(
        eq(docs.workspaceId, w),
        eq(docs.lifecycleState, "published"),
        or(eq(docs.projectId, projectId), isNull(docs.projectId)),
      ),
    );
  return { projectId, workflow: workflow ?? null, roleBindings, libraries };
}
export async function stewardTools(
  actor: { workspaceId: string; userId: string },
  scope: ChatScope,
  principal: Principal,
  sessionId: string,
  containsSecret: (v: string) => boolean,
  visible: readonly { id: string; name: string }[],
): Promise<ChatToolRuntime | undefined> {
  const global = scope.kind === "global";
  if (!visible.length) return;
  const delegate = {
    ...principal,
    key: `steward:${sessionId}:${principal.key}`,
    chain: {
      ...principal.chain,
      delegateType: "steward" as const,
      delegateId: sessionId,
    },
  };
  return {
    includeLegacyTools: global,
    contextSummary: global
      ? { deliveryProjects: visible }
      : await db.transaction(async (tx) => {
          await authorized(
            tx,
            actor.userId,
            actor.workspaceId,
            scope.projectId,
            principal.keyPermissions,
            { project: ["read"] },
            "preview",
          );
          return overview(tx, actor.workspaceId, scope.projectId, actor.userId);
        }),
    systemInstruction:
      "在 v2 项目使用 v2 工具。v2_draft_delivery_plan 仅保存草稿。v2_propose_start_delivery 生成待真人确认的动作。",
    tools: specs.map(({ name, description, props, required }) => ({
      name,
      description,
      policy: name === "v2_propose_start_delivery" ? "ASK" : "ALLOW",
      inputSchema: {
        type: "object",
        properties: {
          ...props,
          ...(global ? { projectId: { type: "string" as const } } : {}),
        },
        required: global ? [...required, "projectId"] : required,
        additionalProperties: false,
      },
    })),
    parseToolCall(name, raw) {
      if (containsSecret(raw)) throw new ChatError("TOOL_INPUT_INVALID");
      const spec = specs.find((s) => s.name === name);
      if (!spec) throw new ChatError("TOOL_INPUT_INVALID");
      try {
        const parsed: z.ZodSafeParseResult<Record<string, unknown>> = z
          .record(z.string(), z.unknown())
          .safeParse(JSON.parse(raw));
        if (!parsed.success) throw new ChatError("TOOL_INPUT_INVALID");
        const { projectId, ...params } = parsed.data;
        const target = global ? id.parse(projectId) : scope.projectId;
        if (
          (projectId !== undefined && projectId !== target) ||
          !visible.some((p) => p.id === target)
        )
          throw bad(403, "PROJECT_SCOPE_DENIED");
        return {
          name,
          args: { projectId: target, params: schemas[spec.name].parse(params) },
        };
      } catch (e) {
        if (e instanceof SyntaxError || e instanceof z.ZodError)
          throw new ChatError("TOOL_INPUT_INVALID");
        throw e;
      }
    },
    async executeToolCall(call, ctx) {
      if (containsSecret(ctx.callId)) throw new ChatError("TOOL_INPUT_INVALID");
      const { projectId, params } = z
        .object({ projectId: id, params: z.record(z.string(), z.unknown()) })
        .parse(call.args);
      const { name } = call;
      const resourceScope = {
        workspaceId: actor.workspaceId,
        projectId,
        requiresTaskRead:
          name === "v2_get_delivery_report" ||
          name === "v2_propose_start_delivery",
        ...(name === "v2_get_delivery_report"
          ? { taskId: id.parse(params.taskId) }
          : {}),
      };
      if (
        name === "v2_draft_delivery_plan" ||
        name === "v2_propose_start_delivery"
      ) {
        await db.transaction((tx) =>
          authorized(
            tx,
            actor.userId,
            actor.workspaceId,
            projectId,
            principal.keyPermissions,
            resourceScope.requiresTaskRead
              ? { project: ["read"], task: ["read"] }
              : { project: ["read"] },
            "preview",
          ),
        );
        const ask = name === "v2_propose_start_delivery";
        const response = await invokePhaseACommand(
          ask ? "task.delivery.start" : "task.delivery.draft",
          {
            workspaceId: actor.workspaceId,
            projectId,
            idempotencyKey: sha256Hex(
              JSON.stringify([ctx.messageId, ctx.callId]),
            ),
            payload: { ...params, ...(ask ? { sessionId } : {}) },
          },
          delegate,
        );
        if (ask) {
          const confirmed = z
            .object({
              status: z.literal("confirmed"),
              receipt: z.object({ id }),
              result: z.unknown(),
            })
            .safeParse(response.body);
          if (confirmed.success)
            return { name, scope: resourceScope, data: confirmed.data };
          const a = z
            .object({
              actionId: id,
              reviewUrl: z.string(),
              expiresAt: z.coerce.date(),
              previewSummary: z.unknown(),
            })
            .parse(response.body);
          return {
            name,
            scope: resourceScope,
            data: {
              ...a,
              expiresAt: a.expiresAt.toISOString(),
              kind: "v2_pending_action",
              status: "pending",
            },
          };
        }
        return {
          name,
          scope: resourceScope,
          data: z.object({ result: z.unknown() }).parse(response.body).result,
        };
      }
      return db.transaction(async (tx) => {
        const role = await authorized(
          tx,
          actor.userId,
          actor.workspaceId,
          projectId,
          principal.keyPermissions,
          { project: ["read"] },
          true,
        );
        if (name === "v2_get_delivery_report") {
          const report = await deliveryReport(
            tx,
            { ...actor, p: delegate, role },
            id.parse(params.taskId),
            projectId,
          );
          const {
            project,
            task,
            workflow,
            currentCandidate: c,
            review,
            acceptance,
          } = report;
          return {
            name,
            scope: resourceScope,
            data: {
              projectId: project.id,
              projectName: project.name,
              taskId: task.id,
              title: task.title,
              stage: task.stage,
              disposition: task.disposition,
              dispositionReason: task.dispositionReason,
              workflowKey: workflow.workflowKey,
              workflowVersion: workflow.workflowVersion,
              currentNodeKey: workflow.currentNodeKey,
              acceptanceCriteria: report.acceptanceCriteria,
              currentCandidate: c
                ? {
                    artifactId: c.artifactId,
                    revisionId: c.revisionId,
                    revisionNo: c.revisionNo,
                    sha256: c.sha256,
                    bytes: c.bytes,
                    createdAt: c.createdAt,
                  }
                : null,
              revisionCount: report.revisions.length,
              reviewSummary: {
                qualifiedForAcceptance: review.qualifiedForAcceptance,
                qualificationReason: review.qualificationReason,
                currentVerdicts: review.currentRevisionReviews.map(
                  ({ verdict, p0Count, p1Count, p2Count }) => ({
                    verdict,
                    p0Count,
                    p1Count,
                    p2Count,
                  }),
                ),
              },
              acceptance: {
                canApprove: acceptance.canApprove,
                canReject: acceptance.canReject,
                blockedReason: acceptance.blockedReason,
                decisionCount: acceptance.decisions.length,
              },
              dependencies: report.dependencies.map(
                ({
                  upstreamTaskId,
                  downstreamTaskId,
                  outputPort,
                  unlockOn,
                  status,
                }) => ({
                  upstreamTaskId,
                  downstreamTaskId,
                  outputPort,
                  unlockOn,
                  status,
                }),
              ),
            },
          };
        }
        const data = await overview(
          tx,
          actor.workspaceId,
          projectId,
          actor.userId,
        );
        return {
          name,
          scope: resourceScope,
          data:
            name === "v2_search_libraries"
              ? data.libraries.filter(
                  (d) => !params.q || d.title.includes(String(params.q)),
                )
              : data,
        };
      });
    },
  };
}
