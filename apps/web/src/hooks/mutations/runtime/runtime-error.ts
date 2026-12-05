import { HttpError } from "@/lib/http-error";
import { i18n } from "@/lib/i18n";

type TranslateFn = (key: string, options?: { defaultValue?: string }) => string;

const defaultTranslate: TranslateFn = (key, options) => i18n.t(key, options);

function getHttpStatus(error: unknown): number | undefined {
  if (error instanceof HttpError) {
    return error.status;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status: unknown }).status === "number"
  ) {
    return (error as { status: number }).status;
  }
  return undefined;
}

function getHttpCode(error: unknown): string | undefined {
  if (error instanceof HttpError) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return undefined;
}

function isGenericForbiddenMessage(message: string): boolean {
  return !message || /^(?:error:\s*)?forbidden$/i.test(message);
}

export function resolveCreateRuntimeErrorMessage(
  error: unknown,
  translate: TranslateFn = defaultTranslate,
): string {
  const status = getHttpStatus(error);
  const code = getHttpCode(error);
  const rawMessage = error instanceof Error ? error.message.trim() : "";

  if (code === "HTTPS_REQUIRED") {
    return translate("workspace:runtimes.registerDialog.httpsRequiredBody", {
      defaultValue:
        "HTTPS is required to issue plaintext runtime tokens across hosts. Open Orbyt over HTTPS (or use loopback localhost for local development).",
    });
  }

  if (status === 403) {
    if (isGenericForbiddenMessage(rawMessage)) {
      return translate("workspace:runtimes.registerDialog.forbiddenError", {
        defaultValue:
          "Only workspace admins or owners can register Team visibility or Managed runtimes.",
      });
    }
    return rawMessage;
  }

  return (
    rawMessage ||
    translate("workspace:runtimes.toasts.createFailed", {
      defaultValue: "Could not register runtime",
    })
  );
}

export function resolveManageRuntimeErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  translate: TranslateFn = defaultTranslate,
): string {
  const status = getHttpStatus(error);
  const rawMessage = error instanceof Error ? error.message.trim() : "";

  if (status === 403) {
    if (isGenericForbiddenMessage(rawMessage)) {
      return translate("workspace:runtimes.toasts.forbiddenManage", {
        defaultValue: "You do not have permission to manage this runtime node.",
      });
    }
    return rawMessage;
  }

  return (
    rawMessage || translate(fallbackKey, { defaultValue: fallbackDefault })
  );
}
