import { z } from "zod";

export const TRACE_HEADER = "X-Trace-Id";
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const traceIdSchema = z.uuidv7();
export type TraceId = z.infer<typeof traceIdSchema>;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
const nonBlank = z.string().regex(/\S/);
const pageTokenSchema = nonBlank;

// Query parameters arrive as strings. Avoid coercing booleans, arrays or non-decimal literals.
export const cursorPaginationSchema = z.strictObject({
  pageSize: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int().min(1).max(MAX_PAGE_SIZE))
    .default(DEFAULT_PAGE_SIZE),
  pageToken: pageTokenSchema.optional(),
});
export type CursorPagination = z.infer<typeof cursorPaginationSchema>;

export const responseMetaSchema = z.strictObject({
  traceId: traceIdSchema,
  nextPageToken: pageTokenSchema.optional(),
});
export type ResponseMeta = z.infer<typeof responseMetaSchema>;

export function successEnvelopeSchema<T extends z.ZodType>(data: T) {
  return z.strictObject({ ok: z.literal(true), data, meta: responseMetaSchema });
}

export function successEnvelope<T>(data: T, meta: ResponseMeta) {
  return { ok: true as const, data, meta };
}
export type SuccessEnvelope<T> = ReturnType<typeof successEnvelope<T>>;

export const acceptedOperationSchema = z.strictObject({
  operationId: nonBlank,
  status: z.literal("accepted"),
  resourceId: nonBlank.optional(),
});
export const acceptedEnvelopeSchema = successEnvelopeSchema(acceptedOperationSchema);
export type AcceptedOperation = z.infer<typeof acceptedOperationSchema>;
export type AcceptedEnvelope = z.infer<typeof acceptedEnvelopeSchema>;

// The v2 contract fixes both HTTP status and retryability for each business error.
export const ERROR_DEFINITIONS = {
  VALIDATION_ERROR: { httpStatus: 400, retryable: false },
  UNAUTHENTICATED: { httpStatus: 401, retryable: false },
  FORBIDDEN: { httpStatus: 403, retryable: false },
  HUMAN_ONLY_REQUIRED: { httpStatus: 403, retryable: false },
  NOT_FOUND: { httpStatus: 404, retryable: false },
  STALE_FENCE: { httpStatus: 409, retryable: false },
  VERSION_CONFLICT: { httpStatus: 409, retryable: true },
  INVALID_STATE_TRANSITION: { httpStatus: 409, retryable: false },
  P0_DEPENDENCY_BLOCKED: { httpStatus: 409, retryable: false },
  SUBITEMS_INCOMPLETE: { httpStatus: 409, retryable: false },
  RELEASE_GATE_NOT_MET: { httpStatus: 409, retryable: false },
  IDEMPOTENCY_CONFLICT: { httpStatus: 409, retryable: false },
  QUOTA_EXCEEDED: { httpStatus: 429, retryable: true },
} as const;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;
export const errorCodeSchema = z.enum(Object.keys(ERROR_DEFINITIONS) as ErrorCode[]);
export const apiErrorSchema = z.strictObject({
  code: errorCodeSchema,
  message: nonBlank,
  retryable: z.boolean(),
  traceId: traceIdSchema,
  details: z.json().optional(),
}).refine((error) => error.retryable === ERROR_DEFINITIONS[error.code].retryable, {
  message: "retryable does not match the error code",
  path: ["retryable"],
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const failureEnvelopeSchema = z.strictObject({ ok: z.literal(false), error: apiErrorSchema });
export type FailureEnvelope = z.infer<typeof failureEnvelopeSchema>;

export function failureEnvelope(error: Omit<ApiError, "retryable">): FailureEnvelope {
  return {
    ok: false,
    error: { ...error, retryable: ERROR_DEFINITIONS[error.code].retryable },
  };
}

export function responseEnvelopeSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("ok", [successEnvelopeSchema(data), failureEnvelopeSchema]);
}
export type ResponseEnvelope<T> = SuccessEnvelope<T> | FailureEnvelope;
