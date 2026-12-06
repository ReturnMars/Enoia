import {
  AlertCircleIcon,
  BotIcon,
  RefreshCwIcon,
  StopCircleIcon,
  UserIcon,
  WifiOffIcon,
} from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import Markdown from "react-markdown";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resolveChatErrorCodeMessage } from "@/hooks/mutations/chat/chat-error";
import { cn } from "@/lib/cn";
import type {
  ChatScope,
  ContextTruncation,
  Proposal,
  ToolResultEvent,
} from "@/types/chat";
import { ContextTruncationBanner } from "./context-truncation-banner";
import { PersonalModelErrorCallout } from "./personal-model-error-callout";
import { ProposalCard } from "./proposal-card";
import { ToolResultCard } from "./tool-result-card";

export type RenderableChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "streaming" | "completed" | "failed" | "disconnected" | "aborted";
  /** True only when an active SSE stream in this component is currently driving this message. */
  isLiveStreaming?: boolean;
  contextTruncation: ContextTruncation | null;
  toolResults: ToolResultEvent[];
  proposals: Proposal[];
  errorCode: string | null;
  reasonCode: string | null;
  clientMessageId?: string | null;
  sourceUserText?: string;
};

type ChatMessageItemProps = {
  workspaceId: string;
  sessionScope?: ChatScope;
  message: RenderableChatMessage;
  isBusy: boolean;
  onRetry?: (userText: string) => void;
  onReconnectReplay?: (clientMessageId: string, userText: string) => void;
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
  onRetry,
  onReconnectReplay,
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

        {message.content ? (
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

        {isActiveLiveStream && message.content ? (
          <div className="inline-flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            <span>
              {t("workspace:chat.streaming.generating", {
                defaultValue: "Streaming response...",
              })}
            </span>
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

        {isPersonalModelError ? (
          <PersonalModelErrorCallout
            workspaceId={workspaceId}
            reasonCode={message.reasonCode ?? undefined}
            isRetrying={isBusy}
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
                    disabled={isBusy}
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
                    disabled={isBusy}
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
                    disabled={isBusy}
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
            className="px-3 py-2.5 text-xs"
          >
            <AlertCircleIcon aria-hidden="true" />
            <AlertDescription className="space-y-2">
              <p className="text-foreground/90">
                {resolveChatErrorCodeMessage(message.errorCode ?? undefined, {
                  reasonCode: message.reasonCode ?? undefined,
                  t,
                })}
              </p>
              {message.sourceUserText && onRetry ? (
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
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
