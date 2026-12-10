import {
  AlertCircleIcon,
  AlertTriangleIcon,
  BotIcon,
  CornerDownRightIcon,
  LockIcon,
  RefreshCwIcon,
  StopCircleIcon,
  UserIcon,
  WifiOffIcon,
} from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import Markdown from "react-markdown";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { sanitizeHttpStatus } from "@/fetchers/chat/chat-http";
import {
  formatHttpStatusBadge,
  resolveChatErrorCodeMessage,
} from "@/hooks/mutations/chat/chat-error";
import { cn } from "@/lib/cn";
import type {
  ChatScope,
  ContextTruncation,
  ModelDetailCode,
  Proposal,
  ToolResultEvent,
  V2PendingActionCardData,
} from "@/types/chat";
import { V2StewardActionCard } from "@/components/v2/v2-steward-action-card";
import { ContextTruncationBanner } from "./context-truncation-banner";
import { PersonalModelErrorCallout } from "./personal-model-error-callout";
import { ProposalCard } from "./proposal-card";
import { ToolResultCard } from "./tool-result-card";

export type RenderableChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  contentRedacted?: boolean;
  status: "streaming" | "completed" | "failed" | "disconnected" | "aborted";
  /** True only when an active SSE stream in this component is currently driving this message. */
  isLiveStreaming?: boolean;
  contextTruncation: ContextTruncation | null;
  toolResults: ToolResultEvent[];
  proposals: Proposal[];
  v2Actions?: V2PendingActionCardData[];
  errorCode: string | null;
  reasonCode: string | null;
  httpStatus?: number | null;
  detailCode?: ModelDetailCode | null;
  outputTruncated?: boolean;
  clientMessageId?: string | null;
  sourceUserText?: string;
};

type ChatMessageItemProps = {
  workspaceId: string;
  sessionScope?: ChatScope;
  message: RenderableChatMessage;
  isBusy: boolean;
  isRetryDisabled?: boolean;
  canContinueOutput?: boolean;
  isContinueDisabled?: boolean;
  onRetry?: (userText: string) => void;
  onReconnectReplay?: (clientMessageId: string, userText: string) => void;
  onContinueOutput?: (targetMessageId: string) => void;
};

/**
 * Defense-in-depth: untrusted LLM Markdown MUST NOT render `<img>` tags or
 * trigger unsolicited outbound external image/tracking requests.
 */
const SAFE_MARKDOWN_COMPONENTS = {
  img: ({ alt }: ComponentPropsWithoutRef<"img">) => (
    <span
      data-testid="markdown-image-placeholder"
      className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
    >
      {alt ? `[Image: ${alt}]` : "[Image]"}
    </span>
  ),
};

export function ChatMessageItem({
  workspaceId,
  sessionScope,
  message,
  isBusy,
  isRetryDisabled = false,
  canContinueOutput = false,
  isContinueDisabled = false,
  onRetry,
  onReconnectReplay,
  onContinueOutput,
}: ChatMessageItemProps) {
  const { t } = useTranslation();

  if (message.role === "user") {
    return (
      <div
        data-testid={`chat-message-user-${message.id}`}
        className="flex justify-end gap-2"
      >
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-xs/5">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
        <div
          aria-hidden="true"
          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground"
        >
          <UserIcon className="size-3.5" />
        </div>
      </div>
    );
  }

  const isPersonalModelError = message.errorCode === "PERSONAL_MODEL_ERROR";
  const isAborted =
    message.status === "aborted" || message.errorCode === "CHAT_ABORTED";
  const isDisconnected = message.status === "disconnected";
  const isActiveLiveStream =
    message.status === "streaming" && Boolean(message.isLiveStreaming);
  const isOrphanedStreaming =
    message.status === "streaming" && !message.isLiveStreaming;
  const hasGenericError =
    message.status === "failed" && !isPersonalModelError && !isAborted;
  const hasRedactedToolResult = message.toolResults.some((toolEvent) => {
    const data = (toolEvent?.result as { data?: unknown } | undefined)?.data;
    return Boolean(
      data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        (data as Record<string, unknown>).redacted === true,
    );
  });
  const isContentRedacted =
    message.contentRedacted === true || hasRedactedToolResult;
  const isOutputTruncated =
    !isContentRedacted &&
    message.status === "completed" &&
    message.outputTruncated === true;
  const validHttpStatus = sanitizeHttpStatus(message.httpStatus);
  const httpStatusLabel = formatHttpStatusBadge(message.httpStatus);

  return (
    <div
      data-testid={`chat-message-assistant-${message.id}`}
      className="flex items-start gap-2"
    >
      <div
        aria-hidden="true"
        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-card text-foreground"
      >
        <BotIcon className="size-3.5" />
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        {message.contextTruncation?.truncated ? (
          <ContextTruncationBanner truncation={message.contextTruncation} />
        ) : null}

        {message.toolResults.length > 0 ? (
          <div className="space-y-1.5">
            {message.toolResults.map((toolEvent) => (
              <ToolResultCard
                key={`${toolEvent.callId}-${toolEvent.result.name}`}
                workspaceId={workspaceId}
                event={toolEvent}
              />
            ))}
          </div>
        ) : null}

        {isContentRedacted ? (
          <div
            data-testid="chat-message-content-redacted"
            className="flex items-start gap-2 rounded-2xl rounded-tl-md border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground"
          >
            <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {t("workspace:chat.redacted.assistantContentHidden", {
                defaultValue:
                  "This response references project data you no longer have access to; its content is hidden.",
              })}
            </span>
          </div>
        ) : message.content ? (
          <div
            className={cn(
              "rounded-2xl rounded-tl-md border border-border/80 bg-background px-3.5 py-2.5 text-sm leading-relaxed text-foreground",
              "[&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:ps-4 [&_p+p]:mt-2 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted/70 [&_pre]:p-2.5 [&_ul]:list-disc [&_ul]:ps-4",
            )}
          >
            <Markdown components={SAFE_MARKDOWN_COMPONENTS}>
              {message.content}
            </Markdown>
          </div>
        ) : isActiveLiveStream ? (
          <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-md border border-border/80 bg-background px-3 py-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>
              {t("workspace:chat.streaming.thinking", {
                defaultValue: "Thinking...",
              })}
            </span>
          </div>
        ) : null}

        {!isContentRedacted && isActiveLiveStream && message.content ? (
          <div className="inline-flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            <span>
              {t("workspace:chat.streaming.generating", {
                defaultValue: "Streaming response...",
              })}
            </span>
          </div>
        ) : null}

        {isOutputTruncated ? (
          <div
            role="status"
            data-testid="chat-output-truncated-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning/8 px-3 py-2 text-xs text-warning-foreground"
          >
            <span className="flex min-w-0 flex-1 items-start gap-1.5">
              <AlertTriangleIcon
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span className="min-w-0 leading-snug">
                {t("workspace:chat.outputTruncated.notice", {
                  defaultValue:
                    "Output reached the model's token limit and was truncated.",
                })}
              </span>
            </span>
            {canContinueOutput && onContinueOutput ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="chat-continue-output-button"
                disabled={isBusy || isContinueDisabled}
                onClick={() => onContinueOutput(message.id)}
                className="shrink-0 border-warning/40 bg-background/80 text-foreground hover:bg-background"
              >
                <CornerDownRightIcon aria-hidden="true" className="size-3" />
                {t("workspace:chat.actions.continueOutput", {
                  defaultValue: "Continue",
                })}
              </Button>
            ) : null}
          </div>
        ) : null}

        {message.proposals.length > 0 ? (
          <div className="space-y-2">
            {message.proposals.map((proposal) => (
              <ProposalCard
                key={proposal.proposalId}
                workspaceId={workspaceId}
                proposal={proposal}
                sessionScope={sessionScope}
              />
            ))}
          </div>
        ) : null}

        {message.v2Actions && message.v2Actions.length > 0 ? (
          <div className="space-y-2">
            {message.v2Actions.map((card) => (
              <V2StewardActionCard
                key={card.actionId}
                workspaceId={workspaceId}
                card={card}
              />
            ))}
          </div>
        ) : null}

        {isPersonalModelError ? (
          <PersonalModelErrorCallout
            workspaceId={workspaceId}
            reasonCode={message.reasonCode ?? undefined}
            httpStatus={validHttpStatus}
            detailCode={message.detailCode ?? undefined}
            isRetrying={isBusy || isRetryDisabled}
            onRetry={
              message.sourceUserText && onRetry
                ? () => onRetry(message.sourceUserText!)
                : undefined
            }
          />
        ) : null}

        {isOrphanedStreaming ? (
          <Alert
            variant="warning"
            data-testid="chat-stale-streaming-banner"
            className="px-3 py-2.5 text-xs"
          >
            <WifiOffIcon aria-hidden="true" />
            <AlertDescription className="space-y-2">
              <p className="text-foreground/90">
                {t("workspace:chat.streaming.interruptedOrPending", {
                  defaultValue:
                    "This response was still running when the panel closed. Reconnect to replay its result.",
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {message.clientMessageId &&
                message.sourceUserText &&
                onReconnectReplay ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() =>
                      onReconnectReplay(
                        message.clientMessageId!,
                        message.sourceUserText!,
                      )
                    }
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("workspace:chat.actions.reconnectReplay", {
                      defaultValue: "Reconnect & replay",
                    })}
                  </Button>
                ) : null}
                {message.sourceUserText && onRetry ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isBusy || isRetryDisabled}
                    onClick={() => onRetry(message.sourceUserText!)}
                  >
                    {t("workspace:chat.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                ) : null}
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {isDisconnected ? (
          <Alert
            variant="warning"
            data-testid="chat-disconnected-banner"
            className="px-3 py-2.5 text-xs"
          >
            <WifiOffIcon aria-hidden="true" />
            <AlertDescription className="space-y-2">
              <p className="text-foreground/90">
                {t("workspace:chat.streaming.disconnected", {
                  defaultValue:
                    "Connection dropped before the response finished. Reconnect to replay the completed result without sending a duplicate message.",
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {message.clientMessageId &&
                message.sourceUserText &&
                onReconnectReplay ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() =>
                      onReconnectReplay(
                        message.clientMessageId!,
                        message.sourceUserText!,
                      )
                    }
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("workspace:chat.actions.reconnectReplay", {
                      defaultValue: "Reconnect & replay",
                    })}
                  </Button>
                ) : null}
                {message.sourceUserText && onRetry ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isBusy || isRetryDisabled}
                    onClick={() => onRetry(message.sourceUserText!)}
                  >
                    {t("workspace:chat.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                ) : null}
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {isAborted ? (
          <Alert
            variant="default"
            data-testid="chat-aborted-banner"
            className="px-3 py-2.5 text-xs"
          >
            <StopCircleIcon aria-hidden="true" />
            <AlertDescription className="space-y-2">
              <p className="text-foreground/90">
                {resolveChatErrorCodeMessage("CHAT_ABORTED", { t })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {message.sourceUserText && onRetry ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy || isRetryDisabled}
                    onClick={() => onRetry(message.sourceUserText!)}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("workspace:chat.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                ) : null}
                {message.clientMessageId &&
                message.sourceUserText &&
                onReconnectReplay ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() =>
                      onReconnectReplay(
                        message.clientMessageId!,
                        message.sourceUserText!,
                      )
                    }
                  >
                    {t("workspace:chat.actions.reconnectReplay", {
                      defaultValue: "Reconnect & replay",
                    })}
                  </Button>
                ) : null}
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {hasGenericError ? (
          <Alert
            variant="error"
            data-testid="chat-error-banner"
            data-error-code={message.errorCode ?? undefined}
            data-detail-code={message.detailCode ?? undefined}
            className="px-3 py-2.5 text-xs"
          >
            <AlertCircleIcon aria-hidden="true" />
            <AlertDescription className="space-y-2">
              {message.errorCode || httpStatusLabel ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {message.errorCode ? (
                    <Badge variant="error" size="sm" className="font-mono">
                      {message.errorCode}
                    </Badge>
                  ) : null}
                  {httpStatusLabel ? (
                    <Badge
                      variant="outline"
                      size="sm"
                      data-testid="chat-error-http-status"
                      className="border-destructive/30 font-mono text-destructive-foreground tabular-nums"
                    >
                      {httpStatusLabel}
                    </Badge>
                  ) : null}
                </div>
              ) : null}
              <p className="text-foreground/90">
                {resolveChatErrorCodeMessage(message.errorCode ?? undefined, {
                  reasonCode: message.reasonCode ?? undefined,
                  httpStatus: validHttpStatus,
                  detailCode: message.detailCode ?? undefined,
                  t,
                })}
              </p>
              {message.sourceUserText && onRetry ? (
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy || isRetryDisabled}
                    onClick={() => onRetry(message.sourceUserText!)}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("workspace:chat.actions.retry", {
                      defaultValue: "Retry",
                    })}
                  </Button>
                </div>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
