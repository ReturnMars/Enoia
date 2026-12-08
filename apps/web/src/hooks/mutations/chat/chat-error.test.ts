import enUS from "@i18n/en-US.json";
import zhCN from "@i18n/zh-CN.json";
import { describe, expect, it } from "vite-plus/test";
import {
  ChatApiError,
  parseModelDetailCode,
  sanitizeHttpStatus,
} from "@/fetchers/chat/chat-http";
import {
  extractChatErrorInfo,
  formatHttpStatusBadge,
  resolveChatErrorCodeMessage,
  resolveChatErrorMessage,
} from "./chat-error";

function makeTranslator(dict: Record<string, unknown>) {
  return (key: string, options?: Record<string, unknown>): string => {
    const [namespace, rest] = key.includes(":")
      ? key.split(":", 2)
      : ["common", key];
    const segments = rest.split(".");
    let current: unknown = dict[namespace];
    for (const segment of segments) {
      if (
        typeof current === "object" &&
        current !== null &&
        segment in current
      ) {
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
  };
}

const tEn = makeTranslator(enUS as Record<string, unknown>);
const tZh = makeTranslator(zhCN as Record<string, unknown>);

describe("chat-error diagnostics", () => {
  it("defensively validates httpStatus and detailCode values", () => {
    expect(sanitizeHttpStatus(100)).toBe(100);
    expect(sanitizeHttpStatus(401)).toBe(401);
    expect(sanitizeHttpStatus(429)).toBe(429);
    expect(sanitizeHttpStatus(599)).toBe(599);

    expect(sanitizeHttpStatus(99)).toBeUndefined();
    expect(sanitizeHttpStatus(600)).toBeUndefined();
    expect(sanitizeHttpStatus(401.5)).toBeUndefined();
    expect(sanitizeHttpStatus(Number.NaN)).toBeUndefined();
    expect(sanitizeHttpStatus(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(sanitizeHttpStatus("401")).toBeUndefined();
    expect(sanitizeHttpStatus(null)).toBeUndefined();
    expect(sanitizeHttpStatus(undefined)).toBeUndefined();

    expect(formatHttpStatusBadge(429)).toBe("HTTP 429");
    expect(formatHttpStatusBadge(999)).toBeNull();
    expect(formatHttpStatusBadge("500")).toBeNull();

    expect(parseModelDetailCode("upstream_http_error")).toBe(
      "upstream_http_error",
    );
    expect(parseModelDetailCode("malformed_sse")).toBe("malformed_sse");
    expect(parseModelDetailCode("tool_call_truncated")).toBe(
      "tool_call_truncated",
    );
    expect(parseModelDetailCode("network_error")).toBe("network_error");
    expect(parseModelDetailCode("unknown_detail")).toBeUndefined();
    expect(parseModelDetailCode(42)).toBeUndefined();
  });

  it("extracts sanitized httpStatus and detailCode from ChatApiError and plain objects", () => {
    const apiError = new ChatApiError(502, "Rate limited", {
      code: "MODEL_RATE_LIMITED",
      httpStatus: 429,
      detailCode: "upstream_http_error",
    });
    expect(extractChatErrorInfo(apiError)).toMatchObject({
      status: 502,
      code: "MODEL_RATE_LIMITED",
      httpStatus: 429,
      detailCode: "upstream_http_error",
    });

    expect(
      extractChatErrorInfo({
        code: "MODEL_PROVIDER_ERROR",
        httpStatus: 999,
        detailCode: "not_a_real_detail",
      }),
    ).toMatchObject({
      code: "MODEL_PROVIDER_ERROR",
      httpStatus: undefined,
      detailCode: undefined,
    });
  });

  it("distinguishes MODEL_OUTPUT_TRUNCATED tool_call_truncated vs 128 KiB output cap without blaming Base URL or API key", () => {
    const toolCallEn = resolveChatErrorCodeMessage("MODEL_OUTPUT_TRUNCATED", {
      detailCode: "tool_call_truncated",
      t: tEn,
    });
    expect(toolCallEn).toMatch(/proposal or tool parameters/i);
    expect(toolCallEn).toMatch(/safely discarded/i);
    expect(toolCallEn).toMatch(/3–5 tasks/i);
    expect(toolCallEn).not.toMatch(/base url|api key/i);

    const toolCallZh = resolveChatErrorCodeMessage("MODEL_OUTPUT_TRUNCATED", {
      detailCode: "tool_call_truncated",
      t: tZh,
    });
    expect(toolCallZh).toContain("提案或工具参数");
    expect(toolCallZh).toContain("安全丢弃");
    expect(toolCallZh).not.toMatch(/Base URL|API Key/i);

    const textCapEn = resolveChatErrorCodeMessage("MODEL_OUTPUT_TRUNCATED", {
      t: tEn,
    });
    expect(textCapEn).toMatch(/output size limit/i);
    expect(textCapEn).not.toMatch(/proposal or tool parameters/i);
    expect(textCapEn).not.toMatch(/base url|api key/i);

    const textCapZh = resolveChatErrorCodeMessage("MODEL_OUTPUT_TRUNCATED", {
      t: tZh,
    });
    expect(textCapZh).toContain("输出大小上限");
    expect(textCapZh).not.toMatch(/Base URL|API Key/i);
  });

  it("maps MODEL_AUTH_FAILED, MODEL_RATE_LIMITED, MODEL_TIMEOUT, MODEL_DESTINATION_FORBIDDEN accurately", () => {
    const authMsg = resolveChatErrorCodeMessage("MODEL_AUTH_FAILED", {
      httpStatus: 401,
      t: tEn,
    });
    expect(authMsg).toMatch(/authentication or permission/i);
    expect(authMsg).toMatch(/api key/i);

    const rateMsg = resolveChatErrorCodeMessage("MODEL_RATE_LIMITED", {
      httpStatus: 429,
      t: tEn,
    });
    expect(rateMsg).toMatch(/rate-limited|quota/i);
    expect(rateMsg).not.toMatch(/base url|api key/i);

    const timeoutMsg = resolveChatErrorCodeMessage("MODEL_TIMEOUT", {
      t: tEn,
    });
    expect(timeoutMsg).toMatch(/timed out/i);
    expect(timeoutMsg).not.toMatch(/base url|api key/i);

    const ssrfMsg = resolveChatErrorCodeMessage("MODEL_DESTINATION_FORBIDDEN", {
      t: tEn,
    });
    expect(ssrfMsg).toMatch(/outbound security policy/i);
    expect(ssrfMsg).not.toMatch(/api key/i);
  });

  it("tailors MODEL_PROVIDER_ERROR guidance by detailCode", () => {
    const sseMsg = resolveChatErrorMessage(
      new ChatApiError(502, "Bad SSE", {
        code: "MODEL_PROVIDER_ERROR",
        detailCode: "malformed_sse",
      }),
      { t: tEn },
    );
    expect(sseMsg).toMatch(/invalid streaming payload/i);

    const netMsg = resolveChatErrorMessage(
      new ChatApiError(502, "Unreachable", {
        code: "MODEL_PROVIDER_ERROR",
        detailCode: "network_error",
      }),
      { t: tEn },
    );
    expect(netMsg).toMatch(/unable to reach the model gateway/i);

    const upstreamMsg = resolveChatErrorMessage(
      new ChatApiError(502, "Upstream 500", {
        code: "MODEL_PROVIDER_ERROR",
        httpStatus: 500,
        detailCode: "upstream_http_error",
      }),
      { t: tEn },
    );
    expect(upstreamMsg).toMatch(/model service returned an error/i);
    expect(upstreamMsg).not.toMatch(/api key/i);
  });

  it("maps CHAT_KEY_DECRYPT_FAILED cleanly without falling back to provider errors", () => {
    const decryptEn = resolveChatErrorCodeMessage("CHAT_KEY_DECRYPT_FAILED", {
      t: tEn,
    });
    expect(decryptEn).toMatch(/could not be decrypted/i);
    expect(decryptEn).toMatch(/model settings/i);
    expect(decryptEn).not.toMatch(/base url|model name|provider status/i);

    const decryptZh = resolveChatErrorCodeMessage("CHAT_KEY_DECRYPT_FAILED", {
      t: tZh,
    });
    expect(decryptZh).toContain("无法解密");
    expect(decryptZh).toContain("重新输入并保存 API Key");
    expect(decryptZh).not.toMatch(/Base URL|模型名称|服务商状态/i);
  });
});
