import { randomUUID } from "node:crypto";
import { sha256Hex } from "@orbyt/workflow-engine";
import {
  ChatError,
  executeDirectModelCompletion,
} from "@orbyt/chat-orchestrator";
import { and, eq, sql, isNull, lte, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  nodeAttemptsTable as attempts,
  attemptPortsTable as ports,
  artifactRevisionsTable as revisions,
} from "../database/orbyt-v2-schema";
import db from "../database";
import { modelAdapters, exactDeliveryModel } from "./chat-models";
import { authorized, bad } from "./v2-command-common";
import { activeProfile } from "./v2-backend-directory";
import type {
  AttemptRef,
  ExecutionRequest,
  ExecutionResult,
  RoleExecutionBackend,
} from "./v2-backend-contract";

function terminal(
  ref: AttemptRef,
  status: ExecutionResult["status"],
  errorCode?: string,
): ExecutionResult {
  return {
    attemptId: ref.attemptId,
    fence: ref.fence,
    status,
    outputs: {},
    evidenceIds: [],
    usage: {},
    ...(errorCode ? { errorCode } : {}),
  };
}
type Job = {
  fence: number;
  controller: AbortController;
  dispatchedToProvider: boolean;
  state: "running" | ExecutionResult;
  executionRef: string;
  delivery: Promise<void>;
};
export class DirectApiBackend implements RoleExecutionBackend {
  readonly kind = "direct_llm_api";
  private jobs = new Map<string, Job>();
  constructor(
    private readonly settle: (
      r: ExecutionRequest,
      result: ExecutionResult,
    ) => Promise<void>,
  ) {}
  async start(request: ExecutionRequest) {
    const existing = this.jobs.get(request.attemptId);
    if (existing) {
      if (existing.fence !== request.fence) throw bad(409, "STALE_FENCE");
      await existing.delivery;
      return { executionRef: existing.executionRef };
    }
    const controller = new AbortController(),
      executionRef = randomUUID();
    let received!: () => void, failed!: (e: Error) => void;
    const delivery = new Promise<void>((resolve, reject) => {
      received = resolve;
      failed = reject;
    });
    // A concurrent start for this fence observes the same delivery outcome.
    void delivery.catch(() => {});
    const job: Job = {
      delivery,
      fence: request.fence,
      controller,
      executionRef,
      state: "running",
      dispatchedToProvider: false,
    };
    this.jobs.set(request.attemptId, job);
    try {
      const selected = await db.transaction(async (tx) => {
        await authorized(
          tx,
          request.actorUserId,
          request.workspaceId,
          request.projectId,
          null,
          { project: ["read"], task: ["update"] },
          "share",
        );
        const profile = await activeProfile(
          tx,
          request.workspaceId,
          request.profileRevisionId,
          request.actorUserId,
        );
        // Reserve the local request ID under the fence while it can still be written.
        const [queued] = await tx
          .update(attempts)
          .set({ executionRef })
          .where(
            and(
              eq(attempts.id, request.attemptId),
              eq(attempts.fence, request.fence),
              eq(attempts.state, "queued"),
              isNull(attempts.releasedAt),
            ),
          )
          .returning({ id: attempts.id });
        if (!queued) throw bad(409, "ATTEMPT_NOT_ACTIVE");
        return exactDeliveryModel(
          { workspaceId: request.workspaceId, userId: request.actorUserId },
          profile,
          tx,
        );
      });
      const timeoutMs = Date.parse(request.deadlineAt) - Date.now();
      if (timeoutMs <= 0 || controller.signal.aborted)
        throw bad(409, "ATTEMPT_NOT_ACTIVE");
      const { adapters } = modelAdapters({
        beforeFetch() {
          controller.signal.throwIfAborted();
          job.dispatchedToProvider = true;
        },
        receivedHeaders: received,
      });
      let afterCommit!: () => void;
      const committed = new Promise<void>((resolve) => {
        afterCommit = resolve;
      });
      void this.complete(
        request,
        controller.signal,
        executionRef,
        selected,
        adapters,
        timeoutMs,
      )
        .then(async (result) => {
          job.state = result;
          // Before headers, a network failure cannot establish receipt by the provider.
          failed(
            job.dispatchedToProvider
              ? Error("START_RECONCILE_REQUIRED")
              : bad(409, result.errorCode ?? "DIRECT_MODEL_UNAVAILABLE"),
          );
          await committed;
          await this.settle(request, result);
        })
        .catch(() =>
          console.warn("Direct delivery settlement failed", request.attemptId),
        )
        .finally(() => this.jobs.delete(request.attemptId));
      try {
        await delivery;
      } catch (e) {
        afterCommit();
        throw e;
      }
      return { executionRef, afterCommit };
    } catch (e) {
      failed(e instanceof Error ? e : Error("DIRECT_MODEL_UNAVAILABLE"));
      this.jobs.delete(request.attemptId);
      if (job.dispatchedToProvider) throw e;
      if (e instanceof Error && "code" in e && typeof e.code === "string")
        throw bad(409, e.code);
      throw bad(409, "DIRECT_MODEL_UNAVAILABLE");
    }
  }
  async sweepExpired() {
    const overdue = and(
      sql`${attempts.actualBackendSnapshot}->>'kind'='direct_llm_api'`,
      isNull(attempts.releasedAt),
      lte(attempts.leaseExpiresAt, new Date()),
      inArray(attempts.state, ["running", "queued", "stopping"]),
    );
    for (const a of await db
      .select({ id: attempts.id })
      .from(attempts)
      .where(overdue)) {
      if (!this.jobs.has(a.id))
        await db
          .update(attempts)
          .set({
            state: "reconcile_required",
            errorCode: "DIRECT_DEADLINE_UNCONFIRMED",
          })
          .where(and(eq(attempts.id, a.id), overdue))
          .catch(() =>
            console.warn("Direct attempt reconciliation failed", a.id),
          );
    }
  }
  async inspect(ref: AttemptRef) {
    const j = this.jobs.get(ref.attemptId);
    if (j?.fence === ref.fence) return j.state;
    const [row] = await db
      .select({
        state: attempts.state,
        releasedAt: attempts.releasedAt,
        usage: attempts.usage,
        errorCode: attempts.errorCode,
      })
      .from(attempts)
      .where(
        and(eq(attempts.id, ref.attemptId), eq(attempts.fence, ref.fence)),
      );
    if (
      !row?.releasedAt ||
      row.state === "running" ||
      row.state === "queued" ||
      row.state === "stopping"
    )
      return terminal(ref, "reconcile_required", "EXECUTION_NOT_TRACKED");
    const result = terminal(ref, row.state, row.errorCode ?? undefined);
    if (row.usage) {
      const { inputTokens, outputTokens } = z
        .object({
          inputTokens: z.int().nonnegative().optional(),
          outputTokens: z.int().nonnegative().optional(),
        })
        .parse(row.usage);
      result.usage = {
        ...(inputTokens === undefined ? {} : { inputTokens }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
      };
    }
    const outputs = await db
      .select({
        key: ports.portKey,
        artifactRevisionId: revisions.id,
        sha256: revisions.sha256,
      })
      .from(ports)
      .innerJoin(revisions, eq(revisions.id, ports.artifactRevisionId))
      .where(
        and(eq(ports.attemptId, ref.attemptId), eq(ports.direction, "out")),
      )
      .orderBy(ports.portKey, ports.ordinal);
    for (const { key, ...revision } of outputs)
      (result.outputs[key] ??= []).push(revision);
    return result;
  }
  async cancel(ref: AttemptRef) {
    const j = this.jobs.get(ref.attemptId);
    if (j?.fence !== ref.fence) return terminal(ref, "reconcile_required");
    j.controller.abort();
    return j.dispatchedToProvider
      ? {
          ...terminal(ref, "reconcile_required", "PROVIDER_CANCEL_UNCONFIRMED"),
          providerAbort: {
            localStreamAbortedAt: new Date().toISOString(),
            providerTerminationConfirmed: false as const,
          },
        }
      : terminal(ref, "cancelled");
  }
  private async complete(
    r: ExecutionRequest,
    signal: AbortSignal,
    requestId: string,
    selected: Awaited<ReturnType<typeof exactDeliveryModel>>,
    adapters: ReturnType<typeof modelAdapters>["adapters"],
    timeoutMs: number,
  ): Promise<ExecutionResult> {
    try {
      const { text, outputTruncated, usage } =
        await executeDirectModelCompletion(adapters[selected.provider], {
          model: selected.model,
          messages: [{ role: "user", content: r.contextMessage }],
          systemPrompt: r.systemPrompt,
          timeoutMs,
          maxOutputTokens: r.maxOutputTokens,
          signal,
        });
      if (
        outputTruncated ||
        !text.trim() ||
        text.includes("\0") ||
        text.includes(selected.model.apiKey)
      )
        return {
          ...terminal(
            r,
            "failed",
            outputTruncated ? "MODEL_OUTPUT_TRUNCATED" : "OUTPUT_INVALID",
          ),
          usage,
        };
      return {
        ...terminal(r, "succeeded"),
        usage,
        document: {
          portKey: r.outputPortKey,
          text,
          sha256: sha256Hex(text),
          truncated: false,
        },
        ...(r.nodeKind === "review" &&
        r.granted.every((c) => c === "doc_read" || c === "review_structured")
          ? {
              isolationProof: {
                mode: "direct_llm_api",
                freshRequestChain: true,
                readOnlyCapabilities: true,
                noProducerHistory: true,
                manifestId: r.manifestId,
                manifestDigest: r.manifestDigest,
                provider: selected.provider,
                model: selected.model.model,
                requestId,
              },
            }
          : {}),
      };
    } catch (error) {
      if (signal.aborted)
        return terminal(r, "reconcile_required", "PROVIDER_CANCEL_UNCONFIRMED");
      if (
        error instanceof ChatError &&
        (error.code === "MODEL_TIMEOUT" || error.detailCode === "network_error")
      )
        return terminal(r, "reconcile_required", error.code);
      return terminal(
        r,
        "failed",
        error instanceof ChatError ? error.code : "DIRECT_MODEL_UNAVAILABLE",
      );
    }
  }
}
