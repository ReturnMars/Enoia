import enUS from "@i18n/en-US.json";
import { describe, expect, it } from "vite-plus/test";
import { HttpError } from "./http-error";
import { parseApiErrorBody } from "./parse-api-error-body";
import { resolveTaskWorkflowErrorMessage } from "./task-workflow-error";

function resolveTranslation(
  key: string,
  options?: Record<string, unknown>,
): string {
  const [namespace, rest] = key.includes(":")
    ? key.split(":", 2)
    : ["common", key];
  const segments = rest.split(".");
  let current: unknown = (enUS as Record<string, unknown>)[namespace];
  for (const segment of segments) {
    if (typeof current === "object" && current !== null && segment in current) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      current = undefined;
      break;
    }
  }
  const template =
    typeof current === "string"
      ? current
      : typeof options?.defaultValue === "string"
        ? options.defaultValue
        : key;

  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) => {
    const val = options?.[token];
    return val !== undefined && val !== null ? String(val) : "";
  });
}

describe("task-workflow-error", () => {
  it("parses gate and blockingTaskIds via parseApiErrorBody and HttpError.fromResponse", async () => {
    const approvalRes = new Response(
      JSON.stringify({
        error: "APPROVAL_REQUIRED",
        code: "APPROVAL_REQUIRED",
        message: "Human workflow approval is required",
        gate: "human_acceptance_to_done",
      }),
      { status: 403 },
    );
    const approvalErr = await HttpError.fromResponse(approvalRes);
    expect(approvalErr.code).toBe("APPROVAL_REQUIRED");
    expect(approvalErr.gate).toBe("human_acceptance_to_done");

    const parsedDep = parseApiErrorBody(
      JSON.stringify({
        code: "DEPENDENCY_BLOCKED",
        message: "Blocking tasks are not complete",
        blockingTaskIds: ["task-1", "task-2"],
      }),
    );
    expect(parsedDep).toEqual({
      code: "DEPENDENCY_BLOCKED",
      message: "Blocking tasks are not complete",
      blockingTaskIds: ["task-1", "task-2"],
    });
  });

  it("formats APPROVAL_REQUIRED with localized gate name and human approver guidance", () => {
    const doneErr = new HttpError(403, "Human workflow approval is required", {
      code: "APPROVAL_REQUIRED",
      gate: "human_acceptance_to_done",
    });
    const doneMsg = resolveTaskWorkflowErrorMessage(
      doneErr,
      "Fallback",
      resolveTranslation,
    );
    expect(doneMsg).toContain("Human Acceptance → Done");
    expect(doneMsg).toMatch(/workspace owner, admin, or designated approver/i);

    const readyErr = new HttpError(403, "Human workflow approval is required", {
      code: "APPROVAL_REQUIRED",
      gate: "backlog_to_ready",
    });
    const readyMsg = resolveTaskWorkflowErrorMessage(
      readyErr,
      "Fallback",
      resolveTranslation,
    );
    expect(readyMsg).toContain("Backlog → Ready");
  });

  it("formats DEPENDENCY_BLOCKED and CONFLICT_BLOCKED_DEPENDENCY with blocking count and truncated ID preview", () => {
    const depErr = new HttpError(409, "Blocking tasks are not complete", {
      code: "DEPENDENCY_BLOCKED",
      blockingTaskIds: ["t-1", "t-2", "t-3", "t-4"],
    });
    const msg = resolveTaskWorkflowErrorMessage(
      depErr,
      "Fallback",
      resolveTranslation,
    );
    expect(msg).toContain("4 incomplete prerequisite task(s)");
    expect(msg).toContain("t-1, t-2, t-3…");

    const legacyErr = new HttpError(409, "Blocking tasks are not complete", {
      code: "CONFLICT_BLOCKED_DEPENDENCY",
      blockingTaskIds: ["t-9"],
    });
    expect(
      resolveTaskWorkflowErrorMessage(
        legacyErr,
        "Fallback",
        resolveTranslation,
      ),
    ).toContain("1 incomplete prerequisite task(s) (t-9)");
  });

  it("preserves fallback for unknown errors when preferFallbackForUnknown is true", () => {
    const unknown = new HttpError(500, "Internal details");
    expect(
      resolveTaskWorkflowErrorMessage(
        unknown,
        "Failed to reorder tasks",
        resolveTranslation,
        { preferFallbackForUnknown: true },
      ),
    ).toBe("Failed to reorder tasks");
  });
});
