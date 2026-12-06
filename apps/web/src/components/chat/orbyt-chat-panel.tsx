import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useMatches } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CompassIcon,
  CpuIcon,
  FolderKanbanIcon,
  GlobeIcon,
  ListTodoIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { streamChatMessage } from "@/fetchers/chat/stream-chat-message";
import {
  extractChatErrorInfo,
  resolveChatErrorMessage,
} from "@/hooks/mutations/chat/chat-error";
import {
  useCreateChatSession,
  useDeleteChatSession,
} from "@/hooks/mutations/chat/use-chat-session-mutations";
import { chatQueryKeys } from "@/hooks/queries/chat/chat-query-keys";
import useChatMessages from "@/hooks/queries/chat/use-chat-messages";
import useChatSessions from "@/hooks/queries/chat/use-chat-sessions";
import useModelConfigs from "@/hooks/queries/chat/use-model-configs";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  ChatMessage,
  ChatScope,
  ChatSession,
  ContextTruncation,
  ModelSource,
  Proposal,
  ToolResultEvent,
} from "@/types/chat";
import {
  ChatMessageItem,
  type RenderableChatMessage,
} from "./chat-message-item";
import {
  chatDraftKey,
  chatScopeKey,
  compactUniqueId,
  deriveChatScopeFromMatches,
  findLatestSessionForScope,
  formatScopeTargetLabel,
  sessionMatchesScope,
  sessionToScope,
} from "./chat-scope";

type OrbytChatPanelProps = {
  workspaceId: string;
  onClose?: () => void;
  /** Optional override primarily for isolated component tests. */
  scopeOverride?: ChatScope;
};

type LiveTurn = {
  sessionId: string;
  clientMessageId: string;
  userText: string;
  content: string;
  status: "streaming" | "done" | "error" | "disconnected" | "aborted";
  contextTruncation: ContextTruncation | null;
  toolResults: ToolResultEvent[];
  proposals: Proposal[];
  errorCode: string | null;
  reasonCode: string | null;
  source: ModelSource | null;
};

// Ephemeral in-memory recovery store (never written to browser storage) so collapsing
// and reopening the chat dock preserves replayable disconnected/aborted turns.
const recoverableTurnStore = new Map<string, LiveTurn>();

function recoverableKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}:${sessionId}`;
}

export function clearRecoverableChatTurnsForTests() {
  recoverableTurnStore.clear();
}

function generateClientMessageId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function ScopeIcon({
  kind,
  className,
}: {
  kind: ChatScope["kind"];
  className?: string;
}) {
  switch (kind) {
    case "task":
      return <ListTodoIcon aria-hidden="true" className={className} />;
    case "project":
      return <FolderKanbanIcon aria-hidden="true" className={className} />;
    default:
      return <GlobeIcon aria-hidden="true" className={className} />;
  }
}

export function OrbytChatPanel({
  workspaceId,
  onClose,
  scopeOverride,
}: OrbytChatPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const matches = useMatches();
  const location = useLocation();

  const pageScope = useMemo<ChatScope>(
    () =>
      scopeOverride ??
      deriveChatScopeFromMatches(
        matches as ReadonlyArray<{
          params?: Record<string, unknown>;
          search?: Record<string, unknown>;
        }>,
        location.search as Record<string, unknown> | string | undefined,
      ),
    [scopeOverride, matches, location.search],
  );
  const pageScopeKey = chatScopeKey(pageScope);

  const modelConfigsQuery = useModelConfigs(workspaceId, "default");
  const sessionsQuery = useChatSessions(workspaceId, true);
  const createSessionMutation = useCreateChatSession(workspaceId);
  const deleteSessionMutation = useDeleteChatSession(workspaceId);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null,
  );
  const [pinnedSessionFallback, setPinnedSessionFallback] =
    useState<ChatSession | null>(null);
  const [isNewChatDraft, setIsNewChatDraft] = useState(false);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [sessionToDelete, setSessionToDelete] = useState<ChatSession | null>(
    null,
  );
  // P1-4: Per-scope draft isolation so text typed in Task A is never sent to Task B.
  const [draftsByScopeKey, setDraftsByScopeKey] = useState<
    Record<string, string>
  >({});
  const [liveTurn, setLiveTurn] = useState<LiveTurn | null>(null);
  const [isCreatingTurnSession, setIsCreatingTurnSession] = useState(false);
  const [reasonCodeByClientMsgId, setReasonCodeByClientMsgId] = useState<
    Record<string, string>
  >({});

  // Monotonic generation counter guards all async transitions against stale responses.
  const generationRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollBottomRef = useRef<HTMLDivElement | null>(null);
  const prevScopeKeyRef = useRef<string>(pageScopeKey);
  const prevWorkspaceIdRef = useRef<string>(workspaceId);
  const liveTurnRef = useRef<LiveTurn | null>(null);
  const workspaceIdRef = useRef<string>(workspaceId);

  liveTurnRef.current = liveTurn;
  workspaceIdRef.current = workspaceId;

  const cancelInFlightOperations = useCallback(() => {
    generationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsCreatingTurnSession(false);
  }, []);

  // Smoothly switch scope when navigating between Global / Project / Task (including `?taskId=` drawer)
  useEffect(() => {
    const workspaceChanged = prevWorkspaceIdRef.current !== workspaceId;
    const scopeChanged = prevScopeKeyRef.current !== pageScopeKey;
    if (!workspaceChanged && !scopeChanged) return;

    prevWorkspaceIdRef.current = workspaceId;
    prevScopeKeyRef.current = pageScopeKey;

    cancelInFlightOperations();
    setSelectedSessionId(null);
    setPinnedSessionFallback(null);
    setIsNewChatDraft(false);
    setLiveTurn(null);
    setSessionMenuOpen(false);
  }, [workspaceId, pageScopeKey, cancelInFlightOperations]);

  // P1-5: Preserve mid-stream replayability on unmount/close BEFORE aborting the reader
  useEffect(() => {
    return () => {
      const currentLive = liveTurnRef.current;
      if (currentLive && currentLive.status === "streaming") {
        recoverableTurnStore.set(
          recoverableKey(workspaceIdRef.current, currentLive.sessionId),
          { ...currentLive, status: "disconnected" },
        );
      }
      generationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const sessions = sessionsQuery.data ?? [];
  const latestScopedSession = useMemo(
    () => findLatestSessionForScope(sessions, pageScope),
    [sessions, pageScope],
  );

  // P1-3: Pin the auto-selected session in state so background `sessionsQuery` refetches
  // never auto-switch the user from Session A to Session B (even if Session A is pushed
  // outside the top-100 sessions returned by GET /sessions).
  useEffect(() => {
    if (isNewChatDraft || selectedSessionId !== null || !latestScopedSession) {
      return;
    }
    setSelectedSessionId(latestScopedSession.sessionId);
    setPinnedSessionFallback(latestScopedSession);
  }, [isNewChatDraft, selectedSessionId, latestScopedSession]);

  const resolvedSelectedSession = useMemo(() => {
    if (!selectedSessionId) return null;
    return sessions.find((s) => s.sessionId === selectedSessionId) ?? null;
  }, [sessions, selectedSessionId]);

  useEffect(() => {
    if (resolvedSelectedSession) {
      setPinnedSessionFallback((prev) =>
        prev === resolvedSelectedSession ? prev : resolvedSelectedSession,
      );
    }
  }, [resolvedSelectedSession]);

  const activeSession: ChatSession | null = isNewChatDraft
    ? null
    : selectedSessionId !== null
      ? (resolvedSelectedSession ??
        (pinnedSessionFallback?.sessionId === selectedSessionId
          ? pinnedSessionFallback
          : null))
      : latestScopedSession;
  const activeSessionId: string | null = isNewChatDraft
    ? null
    : (selectedSessionId ?? latestScopedSession?.sessionId ?? null);

  // Actual scope of the active session (may differ from pageScope if user opened an "Other scopes" session)
  const displayedScope: ChatScope = activeSession
    ? sessionToScope(activeSession)
    : pageScope;
  // P1-4: Key drafts by workspaceId + scope so switching workspaces never leaks drafts.
  const displayedDraftKey = chatDraftKey(workspaceId, displayedScope);
  const isSessionScopeMismatched = Boolean(
    activeSession && !sessionMatchesScope(activeSession, pageScope),
  );

  const draftInput = draftsByScopeKey[displayedDraftKey] ?? "";
  const setDraftInput = useCallback(
    (value: string) => {
      setDraftsByScopeKey((prev) => ({
        ...prev,
        [displayedDraftKey]: value,
      }));
    },
    [displayedDraftKey],
  );

  // P1-5: Poll server messages while a local disconnected/aborted overlay is active so
  // server-side turn completion auto-reconciles and clears the stale local banner.
  const shouldPollReconcile = Boolean(
    liveTurn &&
      (liveTurn.status === "disconnected" || liveTurn.status === "aborted"),
  );
  const messagesQuery = useChatMessages(workspaceId, activeSessionId, {
    refetchInterval: shouldPollReconcile ? 2500 : false,
  });

  // Restore any in-memory recoverable disconnected/aborted turn for the active session
  useEffect(() => {
    if (!activeSessionId) {
      return;
    }
    const saved = recoverableTurnStore.get(
      recoverableKey(workspaceId, activeSessionId),
    );
    if (saved) {
      setLiveTurn((prev) =>
        prev && prev.sessionId === activeSessionId ? prev : saved,
      );
    }
  }, [workspaceId, activeSessionId]);

  const persistedMessages = useMemo(() => {
    const pages = messagesQuery.data?.pages ?? [];
    if (pages.length === 0) return [] as ChatMessage[];
    const byId = new Map<string, ChatMessage>();
    for (const page of pages) {
      for (const msg of page.messages) {
        byId.set(msg.messageId, msg);
      }
    }
    return [...byId.values()].sort((a, b) => a.seq - b.seq);
  }, [messagesQuery.data?.pages]);

  // P1-5: Reconcile local overlay once server messages persist ANY terminal state
  // (`completed` or `failed`) for this turn, clearing stale overlays and stopping polling.
  useEffect(() => {
    if (!liveTurn) return;
    if (liveTurn.status === "streaming") return;
    const userIndex = persistedMessages.findIndex(
      (msg) =>
        msg.role === "user" &&
        msg.clientMessageId === liveTurn.clientMessageId,
    );
    if (userIndex === -1) return;
    const nextAssistant = persistedMessages[userIndex + 1];
    if (!nextAssistant || nextAssistant.role !== "assistant") return;

    const serverTerminal =
      nextAssistant.status === "completed" ||
      nextAssistant.status === "failed";

    if (serverTerminal) {
      recoverableTurnStore.delete(
        recoverableKey(workspaceId, liveTurn.sessionId),
      );
      setLiveTurn(null);
    }
  }, [liveTurn, persistedMessages, workspaceId]);

  const renderableMessages = useMemo<RenderableChatMessage[]>(() => {
    const items: RenderableChatMessage[] = [];
    const activeLive =
      liveTurn && (!activeSessionId || liveTurn.sessionId === activeSessionId)
        ? liveTurn
        : null;
    const activeLiveClientId = activeLive?.clientMessageId ?? null;

    for (let i = 0; i < persistedMessages.length; i += 1) {
      const msg = persistedMessages[i];
      if (
        activeLiveClientId &&
        msg.role === "user" &&
        msg.clientMessageId === activeLiveClientId
      ) {
        const next = persistedMessages[i + 1];
        if (next && next.role === "assistant") {
          i += 1;
        }
        continue;
      }

      const prevUser =
        msg.role === "assistant" &&
        i > 0 &&
        persistedMessages[i - 1]?.role === "user"
          ? persistedMessages[i - 1]
          : null;

      const rememberedReasonCode = prevUser?.clientMessageId
        ? (reasonCodeByClientMsgId[prevUser.clientMessageId] ?? null)
        : null;

      items.push({
        id: msg.messageId,
        role: msg.role,
        content: msg.content,
        status: msg.status,
        isLiveStreaming: false,
        contextTruncation: msg.contextTruncation,
        toolResults: msg.toolResults ?? [],
        proposals: msg.proposals ?? [],
        errorCode: msg.errorCode,
        reasonCode: rememberedReasonCode,
        clientMessageId:
          msg.role === "assistant"
            ? (prevUser?.clientMessageId ?? msg.clientMessageId)
            : msg.clientMessageId,
        sourceUserText: prevUser?.content,
      });
    }

    if (activeLive) {
      items.push({
        id: `live-user-${activeLive.clientMessageId}`,
        role: "user",
        content: activeLive.userText,
        status: "completed",
        contextTruncation: null,
        toolResults: [],
        proposals: [],
        errorCode: null,
        reasonCode: null,
        clientMessageId: activeLive.clientMessageId,
      });
      items.push({
        id: `live-assistant-${activeLive.clientMessageId}`,
        role: "assistant",
        content: activeLive.content,
        status:
          activeLive.status === "done"
            ? "completed"
            : activeLive.status === "error"
              ? "failed"
              : activeLive.status,
        isLiveStreaming: activeLive.status === "streaming",
        contextTruncation: activeLive.contextTruncation,
        toolResults: activeLive.toolResults,
        proposals: activeLive.proposals,
        errorCode: activeLive.errorCode,
        reasonCode: activeLive.reasonCode,
        clientMessageId: activeLive.clientMessageId,
        sourceUserText: activeLive.userText,
      });
    }

    return items;
  }, [
    persistedMessages,
    liveTurn,
    activeSessionId,
    reasonCodeByClientMsgId,
  ]);

  const isStreaming = liveTurn?.status === "streaming";
  const effectiveModel = modelConfigsQuery.data?.effective ?? null;
  const hasModelConfigError = modelConfigsQuery.isError;
  const hasSessionsError = sessionsQuery.isError;
  const hasMessagesError = Boolean(activeSessionId && messagesQuery.isError);
  const isModelNotConfigured =
    (!modelConfigsQuery.isPending &&
      !modelConfigsQuery.isError &&
      effectiveModel === null) ||
    liveTurn?.errorCode === "MODEL_NOT_CONFIGURED";

  // P1-3: Also disable sending while initial sessions load is pending so we never
  // create a duplicate session before existing sessions arrive.
  const isComposerBlocked =
    isStreaming ||
    isCreatingTurnSession ||
    sessionsQuery.isPending ||
    isModelNotConfigured ||
    hasModelConfigError ||
    hasSessionsError ||
    hasMessagesError;

  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [renderableMessages.length, liveTurn?.content, liveTurn?.proposals.length]);

  const runStreamTurn = useCallback(
    async (params: {
      sessionId: string;
      text: string;
      clientMessageId: string;
      projectIdHint: string;
      generation: number;
    }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      // Pin active session when streaming begins
      setSelectedSessionId(params.sessionId);

      const initialTurn: LiveTurn = {
        sessionId: params.sessionId,
        clientMessageId: params.clientMessageId,
        userText: params.text,
        content: "",
        status: "streaming",
        contextTruncation: null,
        toolResults: [],
        proposals: [],
        errorCode: null,
        reasonCode: null,
        source: null,
      };
      recoverableTurnStore.delete(recoverableKey(workspaceId, params.sessionId));
      setLiveTurn(initialTurn);

      const isCurrentGen = () => generationRef.current === params.generation;

      try {
        const result = await streamChatMessage(
          workspaceId,
          params.sessionId,
          {
            clientMessageId: params.clientMessageId,
            text: params.text,
            scene: "default",
          },
          {
            signal: controller.signal,
            onEvent: (event) => {
              if (!isCurrentGen()) return;
              setLiveTurn((prev) => {
                if (
                  !prev ||
                  prev.clientMessageId !== params.clientMessageId ||
                  prev.sessionId !== params.sessionId
                ) {
                  return prev;
                }
                switch (event.type) {
                  case "context_truncated":
                    return { ...prev, contextTruncation: event.truncation };
                  case "delta":
                    return { ...prev, content: prev.content + event.text };
                  case "tool_result": {
                    if (
                      prev.toolResults.some(
                        (item) => item.callId === event.callId,
                      )
                    ) {
                      return prev;
                    }
                    return {
                      ...prev,
                      toolResults: [...prev.toolResults, event],
                    };
                  }
                  case "proposal": {
                    const projectId =
                      event.action.name === "propose_create_tasks"
                        ? event.action.args.projectId
                        : params.projectIdHint;
                    const hydrated: Proposal = {
                      proposalId: event.proposal.proposalId,
                      workspaceId,
                      createdBy: "",
                      projectId,
                      callId: event.callId,
                      payload: event.action,
                      targetFingerprint: event.proposal.targetFingerprint,
                      status: event.proposal.status,
                      receipt: null,
                      createdAt: new Date().toISOString(),
                      expiresAt: event.proposal.expiresAt,
                      executedAt: null,
                      sessionId: params.sessionId,
                      messageId: null,
                    };
                    const exists = prev.proposals.some(
                      (item) => item.proposalId === hydrated.proposalId,
                    );
                    return {
                      ...prev,
                      proposals: exists
                        ? prev.proposals.map((item) =>
                            item.proposalId === hydrated.proposalId
                              ? hydrated
                              : item,
                          )
                        : [...prev.proposals, hydrated],
                    };
                  }
                  case "done":
                    return {
                      ...prev,
                      status: "done",
                      source: event.source ?? null,
                    };
                  case "error":
                    return {
                      ...prev,
                      status: "error",
                      errorCode: event.code,
                      reasonCode: event.reasonCode ?? null,
                    };
                }
              });
            },
          },
        );

        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }

        if (!isCurrentGen()) return;

        if (result.outcome === "done") {
          recoverableTurnStore.delete(
            recoverableKey(workspaceId, params.sessionId),
          );
          setLiveTurn((prev) =>
            prev && prev.clientMessageId === params.clientMessageId
              ? { ...prev, status: "done", source: result.source }
              : prev,
          );
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey: chatQueryKeys.messages(workspaceId, params.sessionId),
            }),
            queryClient.invalidateQueries({
              queryKey: chatQueryKeys.sessions(workspaceId),
            }),
          ]);
        } else if (result.outcome === "error") {
          recoverableTurnStore.delete(
            recoverableKey(workspaceId, params.sessionId),
          );
          if (result.reasonCode) {
            setReasonCodeByClientMsgId((prev) => ({
              ...prev,
              [params.clientMessageId]: result.reasonCode!,
            }));
          }
          setLiveTurn((prev) =>
            prev && prev.clientMessageId === params.clientMessageId
              ? {
                  ...prev,
                  status: "error",
                  errorCode: result.code,
                  reasonCode: result.reasonCode ?? null,
                }
              : prev,
          );
          await queryClient.invalidateQueries({
            queryKey: chatQueryKeys.messages(workspaceId, params.sessionId),
          });
        } else if (result.outcome === "aborted") {
          setLiveTurn((prev) => {
            if (!prev || prev.clientMessageId !== params.clientMessageId) {
              return prev;
            }
            const next: LiveTurn = {
              ...prev,
              status: "aborted",
              errorCode: "CHAT_ABORTED",
            };
            recoverableTurnStore.set(
              recoverableKey(workspaceId, params.sessionId),
              next,
            );
            return next;
          });
          void queryClient.invalidateQueries({
            queryKey: chatQueryKeys.messages(workspaceId, params.sessionId),
          });
        } else {
          // Unexpected EOF or network drop before terminal done/error
          setLiveTurn((prev) => {
            if (!prev || prev.clientMessageId !== params.clientMessageId) {
              return prev;
            }
            const next: LiveTurn = { ...prev, status: "disconnected" };
            recoverableTurnStore.set(
              recoverableKey(workspaceId, params.sessionId),
              next,
            );
            return next;
          });
        }
      } catch (error) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (!isCurrentGen()) return;
        const info = extractChatErrorInfo(error);
        if (info.reasonCode) {
          setReasonCodeByClientMsgId((prev) => ({
            ...prev,
            [params.clientMessageId]: info.reasonCode!,
          }));
        }
        setLiveTurn((prev) =>
          prev && prev.clientMessageId === params.clientMessageId
            ? {
                ...prev,
                status: "error",
                errorCode: info.code ?? "CHAT_TURN_FAILED",
                reasonCode: info.reasonCode ?? null,
              }
            : prev,
        );
      }
    },
    [workspaceId, queryClient],
  );

  const ensureSessionAndSend = useCallback(
    async (text: string, clientMessageId: string) => {
      const trimmed = text.trim();
      if (!trimmed || isComposerBlocked) return;

      const requestGen = generationRef.current;
      let targetSessionId = activeSessionId;
      let projectIdHint =
        displayedScope.kind === "global" ? "" : displayedScope.projectId;

      if (!targetSessionId) {
        setIsCreatingTurnSession(true);
        try {
          const created = await createSessionMutation.mutateAsync({
            scope: pageScope,
            title: trimmed.slice(0, 80),
          });
          if (generationRef.current !== requestGen) {
            return;
          }
          targetSessionId = created.sessionId;
          projectIdHint = created.projectId ?? projectIdHint;
          setSelectedSessionId(created.sessionId);
          setPinnedSessionFallback(created);
          setIsNewChatDraft(false);
        } catch (error) {
          if (generationRef.current !== requestGen) return;
          toast.error(
            resolveChatErrorMessage(error, {
              fallbackKey: "workspace:chat.toasts.createSessionFailed",
              fallbackDefault: "Could not start a chat session.",
              t,
            }),
          );
          return;
        } finally {
          if (generationRef.current === requestGen) {
            setIsCreatingTurnSession(false);
          }
        }
      } else if (activeSession?.projectId) {
        projectIdHint = activeSession.projectId;
      }

      if (generationRef.current !== requestGen) return;

      await runStreamTurn({
        sessionId: targetSessionId,
        text: trimmed,
        clientMessageId,
        projectIdHint,
        generation: requestGen,
      });
    },
    [
      activeSessionId,
      activeSession?.projectId,
      displayedScope,
      pageScope,
      createSessionMutation,
      isComposerBlocked,
      runStreamTurn,
      t,
    ],
  );

  const handleSubmit = async () => {
    const trimmed = draftInput.trim();
    if (!trimmed || isComposerBlocked) return;
    setDraftInput("");
    await ensureSessionAndSend(trimmed, generateClientMessageId());
  };

  const handleComposerKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const handleStopStreaming = () => {
    abortControllerRef.current?.abort();
  };

  const handleReconnectReplay = async (
    clientMessageId: string,
    userText: string,
  ) => {
    if (!activeSessionId || isStreaming) return;
    const projectIdHint =
      activeSession?.projectId ??
      (displayedScope.kind === "global" ? "" : displayedScope.projectId);
    await runStreamTurn({
      sessionId: activeSessionId,
      text: userText,
      clientMessageId,
      projectIdHint,
      generation: generationRef.current,
    });
  };

  const handleRetryWithFreshId = async (userText: string) => {
    await ensureSessionAndSend(userText, generateClientMessageId());
  };

  const handleSelectSession = (session: ChatSession) => {
    cancelInFlightOperations();
    setLiveTurn(null);
    setSelectedSessionId(session.sessionId);
    setPinnedSessionFallback(session);
    setIsNewChatDraft(false);
    setSessionMenuOpen(false);
  };

  const handleSwitchBackToPageScope = () => {
    cancelInFlightOperations();
    setLiveTurn(null);
    setSelectedSessionId(null);
    setPinnedSessionFallback(null);
    setIsNewChatDraft(false);
  };

  const handleStartNewChat = async () => {
    setSessionMenuOpen(false);
    cancelInFlightOperations();
    const requestGen = generationRef.current;
    setLiveTurn(null);
    setIsCreatingTurnSession(true);
    try {
      const created = await createSessionMutation.mutateAsync({
        scope: pageScope,
      });
      if (generationRef.current !== requestGen) return;
      setSelectedSessionId(created.sessionId);
      setPinnedSessionFallback(created);
      setIsNewChatDraft(false);
    } catch (error) {
      if (generationRef.current !== requestGen) return;
      toast.error(
        resolveChatErrorMessage(error, {
          fallbackKey: "workspace:chat.toasts.createSessionFailed",
          fallbackDefault: "Could not create a new session.",
          t,
        }),
      );
    } finally {
      if (generationRef.current === requestGen) {
        setIsCreatingTurnSession(false);
      }
    }
  };

  const handleConfirmDeleteSession = async () => {
    if (!sessionToDelete) return;
    const target = sessionToDelete;
    try {
      await deleteSessionMutation.mutateAsync(target.sessionId);
      recoverableTurnStore.delete(
        recoverableKey(workspaceId, target.sessionId),
      );
      if (activeSessionId === target.sessionId) {
        cancelInFlightOperations();
        setLiveTurn(null);
        setSelectedSessionId(null);
        setPinnedSessionFallback(null);
        setIsNewChatDraft(false);
      }
      setSessionToDelete(null);
      toast.success(
        t("workspace:chat.toasts.sessionDeleted", {
          defaultValue: "Session deleted",
        }),
      );
    } catch (error) {
      toast.error(
        resolveChatErrorMessage(error, {
          fallbackKey: "workspace:chat.toasts.deleteSessionFailed",
          fallbackDefault: "Could not delete session.",
          t,
        }),
      );
    }
  };

  // P1-4: Distinguishable target labels always including a compact unique short ID
  // so two projects or tasks with identical names or prefixes remain unmistakably distinct.
  const resolveScopeTargetParts = useCallback(
    (scope: ChatScope): { name: string | null; idToken: string | null } => {
      if (scope.kind === "global") return { name: null, idToken: null };
      if (scope.kind === "task") {
        const cachedTask = queryClient.getQueryData<{
          id?: string;
          title?: string;
          number?: number;
        }>(["task", scope.taskId]);
        return {
          name: cachedTask?.title?.trim() || null,
          idToken: compactUniqueId(scope.taskId),
        };
      }
      const cachedProjects = queryClient.getQueryData<
        Array<{ id: string; name: string }>
      >(["projects", workspaceId]);
      const match = Array.isArray(cachedProjects)
        ? cachedProjects.find((p) => p.id === scope.projectId)
        : undefined;
      if (match?.name?.trim()) {
        return {
          name: match.name.trim(),
          idToken: compactUniqueId(scope.projectId),
        };
      }
      const single = queryClient.getQueryData<{ id: string; name: string }>([
        "projects",
        workspaceId,
        scope.projectId,
      ]);
      return {
        name: single?.name?.trim() || null,
        idToken: compactUniqueId(scope.projectId),
      };
    },
    [queryClient, workspaceId],
  );

  const getScopeKindLabel = useCallback(
    (scope: ChatScope) =>
      scope.kind === "task"
        ? t("workspace:chat.scope.task", { defaultValue: "Task" })
        : scope.kind === "project"
          ? t("workspace:chat.scope.project", { defaultValue: "Project" })
          : t("workspace:chat.scope.global", { defaultValue: "Workspace" }),
    [t],
  );

  const formatScopeLabel = useCallback(
    (scope: ChatScope, includeTarget = true) => {
      const base = getScopeKindLabel(scope);
      if (!includeTarget || scope.kind === "global") return base;
      const parts = resolveScopeTargetParts(scope);
      const targetId =
        scope.kind === "task" ? scope.taskId : scope.projectId;
      const target = formatScopeTargetLabel(targetId, parts.name);
      return target ? `${base} · ${target}` : base;
    },
    [getScopeKindLabel, resolveScopeTargetParts],
  );

  const displayedScopeBase = getScopeKindLabel(displayedScope);
  const displayedScopeParts = resolveScopeTargetParts(displayedScope);
  const displayedScopeLabel = formatScopeLabel(displayedScope, true);
  const pageScopeLabel = formatScopeLabel(pageScope, true);

  const sortedSessions = useMemo(() => {
    const inScope = sessions.filter((s) => sessionMatchesScope(s, pageScope));
    const otherScope = sessions.filter(
      (s) => !sessionMatchesScope(s, pageScope),
    );
    return { inScope, otherScope };
  }, [sessions, pageScope]);

  return (
    <div
      data-testid="orbyt-chat-panel"
      data-chat-scope={displayedScope.kind}
      data-page-scope={pageScope.kind}
      className="flex h-full min-h-0 flex-col bg-card text-card-foreground"
    >
      {/* Top Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground">
            <BotIcon aria-hidden="true" className="size-3.5" />
          </div>
          <span className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
            {t("workspace:chat.title", { defaultValue: "Orbyt" })}
          </span>
          <Badge
            variant={isSessionScopeMismatched ? "warning" : "outline"}
            size="sm"
            data-testid="chat-scope-badge"
            className="max-w-52 gap-1"
            title={displayedScopeLabel}
          >
            <ScopeIcon kind={displayedScope.kind} className="size-3 shrink-0" />
            {displayedScopeParts.name && displayedScopeParts.idToken ? (
              <>
                <span className="min-w-0 truncate">
                  {displayedScopeBase} · {displayedScopeParts.name}
                </span>
                <span className="shrink-0 font-mono text-[10px] opacity-80">
                  {" "}
                  (#{displayedScopeParts.idToken})
                </span>
              </>
            ) : (
              <span className="min-w-0 truncate">{displayedScopeLabel}</span>
            )}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Popover open={sessionMenuOpen} onOpenChange={setSessionMenuOpen}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="chat-session-switcher"
                  aria-label={t("workspace:chat.sessions.switcherAria", {
                    defaultValue: "Switch chat session",
                  })}
                  className="max-w-32"
                />
              }
            >
              <span className="truncate">
                {activeSession?.title ||
                  t("workspace:chat.sessions.newSessionLabel", {
                    defaultValue: "New chat",
                  })}
              </span>
              <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-1.5">
              <div className="space-y-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="w-full justify-start"
                  loading={isCreatingTurnSession}
                  disabled={
                    sessionsQuery.isPending ||
                    hasSessionsError ||
                    hasModelConfigError
                  }
                  onClick={handleStartNewChat}
                >
                  <MessageSquarePlusIcon aria-hidden="true" />
                  {t("workspace:chat.sessions.newChat", {
                    defaultValue: "New chat in current scope",
                  })}
                </Button>

                {hasSessionsError ? (
                  <div
                    role="alert"
                    data-testid="chat-sessions-menu-error"
                    className="space-y-2 rounded-md border border-destructive/30 bg-destructive/6 p-2.5 text-xs text-destructive-foreground"
                  >
                    <p>
                      {resolveChatErrorMessage(sessionsQuery.error, {
                        fallbackKey: "workspace:chat.errors.sessionsLoadTitle",
                        fallbackDefault: "Could not load chat sessions.",
                        t,
                      })}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void sessionsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                ) : sessions.length === 0 ? (
                  <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                    {t("workspace:chat.sessions.empty", {
                      defaultValue: "No sessions yet.",
                    })}
                  </p>
                ) : (
                  <div className="max-h-64 space-y-2 overflow-y-auto pt-1">
                    {sortedSessions.inScope.length > 0 ? (
                      <div className="space-y-0.5">
                        <p className="px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {t("workspace:chat.sessions.currentScopeGroup", {
                            defaultValue: "Current scope",
                          })}
                        </p>
                        {sortedSessions.inScope.map((session) => {
                          const isActive =
                            activeSessionId === session.sessionId;
                          return (
                            <div
                              key={session.sessionId}
                              className={cn(
                                "group flex items-center gap-1 rounded-md px-1.5 py-1 text-xs",
                                isActive
                                  ? "bg-accent text-accent-foreground"
                                  : "hover:bg-accent/50",
                              )}
                            >
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                onClick={() => handleSelectSession(session)}
                              >
                                <CheckIcon
                                  aria-hidden="true"
                                  className={cn(
                                    "size-3 shrink-0",
                                    isActive ? "opacity-100" : "opacity-0",
                                  )}
                                />
                                <span className="truncate">
                                  {session.title ||
                                    t("workspace:chat.sessions.untitled", {
                                      defaultValue: "Untitled chat",
                                    })}
                                </span>
                              </button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t(
                                  "workspace:chat.sessions.deleteAria",
                                  {
                                    defaultValue: "Delete session",
                                  },
                                )}
                                onClick={() => {
                                  setSessionMenuOpen(false);
                                  setSessionToDelete(session);
                                }}
                              >
                                <Trash2Icon
                                  aria-hidden="true"
                                  className="size-3 text-muted-foreground hover:text-destructive-foreground"
                                />
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {sortedSessions.otherScope.length > 0 ? (
                      <div className="space-y-0.5 border-t border-border pt-1.5">
                        <p className="px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {t("workspace:chat.sessions.otherScopesGroup", {
                            defaultValue: "Other scopes",
                          })}
                        </p>
                        {sortedSessions.otherScope.map((session) => {
                          const isActive =
                            activeSessionId === session.sessionId;
                          return (
                            <div
                              key={session.sessionId}
                              className={cn(
                                "group flex items-center gap-1 rounded-md px-1.5 py-1 text-xs",
                                isActive
                                  ? "bg-accent text-accent-foreground"
                                  : "hover:bg-accent/50",
                              )}
                            >
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                onClick={() => handleSelectSession(session)}
                              >
                                <ScopeIcon
                                  kind={session.scopeKind}
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                                <span className="truncate">
                                  {session.title ||
                                    t("workspace:chat.sessions.untitled", {
                                      defaultValue: "Untitled chat",
                                    })}
                                </span>
                              </button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t(
                                  "workspace:chat.sessions.deleteAria",
                                  {
                                    defaultValue: "Delete session",
                                  },
                                )}
                                onClick={() => {
                                  setSessionMenuOpen(false);
                                  setSessionToDelete(session);
                                }}
                              >
                                <Trash2Icon
                                  aria-hidden="true"
                                  className="size-3 text-muted-foreground hover:text-destructive-foreground"
                                />
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </PopoverContent>
          </Popover>

          {onClose ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("workspace:chat.actions.closePanel", {
                defaultValue: "Close Orbyt chat panel",
              })}
              onClick={onClose}
            >
              <XIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </header>

      {/* Active Model Sub-bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-3 py-1.5 text-[11px]">
        {modelConfigsQuery.isPending ? (
          <Skeleton className="h-4 w-40" />
        ) : hasModelConfigError ? (
          <span
            data-testid="chat-model-error-pill"
            className="inline-flex min-w-0 items-center gap-1.5 text-destructive-foreground"
          >
            <AlertCircleIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">
              {t("workspace:chat.modelSource.loadError", {
                defaultValue: "Failed to load model settings",
              })}
            </span>
          </span>
        ) : effectiveModel ? (
          <Link
            to={
              effectiveModel.source === "personal"
                ? "/dashboard/settings/account/ai-models"
                : "/dashboard/settings/workspace/ai-models"
            }
            search={{ workspaceId }}
            data-testid="chat-active-model-pill"
            className="flex min-w-0 items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <Badge
              variant={effectiveModel.source === "personal" ? "info" : "outline"}
              size="sm"
            >
              {effectiveModel.source === "personal"
                ? t("workspace:chat.modelSource.personal", {
                    defaultValue: "Personal model",
                  })
                : t("workspace:chat.modelSource.team", {
                    defaultValue: "Team default",
                  })}
            </Badge>
            <span className="truncate font-mono text-[11px] text-foreground">
              {effectiveModel.model}
            </span>
          </Link>
        ) : (
          <span
            data-testid="chat-no-model-pill"
            className="inline-flex items-center gap-1.5 text-muted-foreground"
          >
            <CpuIcon aria-hidden="true" className="size-3" />
            <span>
              {t("workspace:chat.modelSource.notConfigured", {
                defaultValue: "No AI model configured",
              })}
            </span>
          </span>
        )}

        <Link
          to="/dashboard/settings/account/ai-models"
          search={{ workspaceId }}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground"
        >
          <SettingsIcon aria-hidden="true" className="size-3" />
          <span>
            {t("workspace:chat.actions.modelSettings", {
              defaultValue: "Models",
            })}
          </span>
        </Link>
      </div>

      {/* Scope Mismatch Bar (when viewing a session from a different scope than the current page) */}
      {isSessionScopeMismatched ? (
        <div
          data-testid="chat-scope-mismatch-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/25 bg-warning/8 px-3 py-1.5 text-[11px] text-warning-foreground"
        >
          <span className="inline-flex min-w-0 flex-1 items-start gap-1.5">
            <CompassIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 whitespace-normal break-words">
              {t("workspace:chat.scope.mismatchNotice", {
                sessionScope: displayedScopeLabel,
                pageScope: pageScopeLabel,
                defaultValue: `Viewing ${displayedScopeLabel} session (page is ${pageScopeLabel})`,
              })}
            </span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-auto shrink-0 px-1.5 py-0.5 text-[11px]"
            onClick={handleSwitchBackToPageScope}
          >
            {t("workspace:chat.scope.switchToCurrent", {
              scope: pageScopeLabel,
              defaultValue: `Switch to ${pageScopeLabel}`,
            })}
          </Button>
        </div>
      ) : null}

      {/* Messages Viewport */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {(hasModelConfigError || hasSessionsError || hasMessagesError) &&
        renderableMessages.length === 0 ? (
          <div className="flex min-h-full flex-col items-center justify-center gap-3 px-4 py-6">
            {hasModelConfigError ? (
              <Alert
                variant="error"
                data-testid="chat-model-config-error"
                className="w-full max-w-sm text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.modelConfigLoadTitle", {
                    defaultValue: "Could not load AI model settings",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(modelConfigsQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load AI model settings.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void modelConfigsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {hasSessionsError ? (
              <Alert
                variant="error"
                data-testid="chat-sessions-error"
                className="w-full max-w-sm text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.sessionsLoadTitle", {
                    defaultValue: "Could not load chat sessions",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(sessionsQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load chat sessions.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void sessionsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {hasMessagesError ? (
              <Alert
                variant="error"
                data-testid="chat-messages-error"
                className="w-full max-w-sm text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.messagesLoadTitle", {
                    defaultValue: "Could not load conversation messages",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(messagesQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load conversation messages.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void messagesQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : isModelNotConfigured && renderableMessages.length === 0 ? (
          <div
            data-testid="chat-model-not-configured"
            className="flex h-full flex-col items-center justify-center gap-4 px-4 py-8 text-center"
          >
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-background text-muted-foreground">
              <CpuIcon aria-hidden="true" className="size-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                {t("workspace:chat.unconfigured.title", {
                  defaultValue: "Configure an AI model to start",
                })}
              </h2>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                {t("workspace:chat.unconfigured.description", {
                  defaultValue:
                    "Connect a personal API key or ask a workspace admin to configure a team default model.",
                })}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                size="xs"
                render={
                  <Link
                    to="/dashboard/settings/account/ai-models"
                    search={{ workspaceId }}
                  />
                }
              >
                {t("workspace:chat.unconfigured.personalCta", {
                  defaultValue: "Personal AI Model",
                })}
              </Button>
              <Button
                size="xs"
                variant="outline"
                render={
                  <Link
                    to="/dashboard/settings/workspace/ai-models"
                    search={{ workspaceId }}
                  />
                }
              >
                {t("workspace:chat.unconfigured.teamCta", {
                  defaultValue: "Workspace AI Model",
                })}
              </Button>
            </div>
          </div>
        ) : (sessionsQuery.isPending ||
            (activeSessionId && messagesQuery.isPending)) &&
          renderableMessages.length === 0 ? (
          <div className="space-y-3 py-2" aria-busy="true">
            <Skeleton className="ml-auto h-10 w-3/4 rounded-2xl" />
            <Skeleton className="h-20 w-5/6 rounded-2xl" />
          </div>
        ) : renderableMessages.length === 0 ? (
          <div
            data-testid="chat-empty-state"
            className="flex h-full flex-col items-center justify-center gap-3 px-4 py-8 text-center"
          >
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-background text-foreground">
              <ScopeIcon kind={displayedScope.kind} className="size-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                {t("workspace:chat.empty.title", {
                  scope: displayedScopeLabel,
                  defaultValue: `Orbyt · ${displayedScopeLabel}`,
                })}
              </h2>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                {displayedScope.kind === "task"
                  ? t("workspace:chat.empty.taskHint", {
                      defaultValue:
                        "Break down subtasks, inspect blockers, transition status, or propose a Runtime run for this task.",
                    })
                  : displayedScope.kind === "project"
                    ? t("workspace:chat.empty.projectHint", {
                        defaultValue:
                          "Plan tasks with dependencies, inspect blocked work, or review Runtime availability for this project.",
                      })
                    : t("workspace:chat.empty.globalHint", {
                        defaultValue:
                          "Ask across workspace projects, check live Runtime capacity, or draft structured task proposals.",
                      })}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            {hasModelConfigError ? (
              <Alert
                variant="error"
                data-testid="chat-model-config-error"
                className="text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.modelConfigLoadTitle", {
                    defaultValue: "Could not load AI model settings",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(modelConfigsQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load AI model settings.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void modelConfigsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {hasSessionsError ? (
              <Alert
                variant="error"
                data-testid="chat-sessions-error"
                className="text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.sessionsLoadTitle", {
                    defaultValue: "Could not load chat sessions",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(sessionsQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load chat sessions.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void sessionsQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {hasMessagesError ? (
              <Alert
                variant="error"
                data-testid="chat-messages-error"
                className="text-xs"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:chat.errors.messagesLoadTitle", {
                    defaultValue: "Could not load conversation messages",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-destructive-foreground">
                  <p>
                    {resolveChatErrorMessage(messagesQuery.error, {
                      fallbackKey: "workspace:chat.errors.generic",
                      fallbackDefault: "Could not load conversation messages.",
                      t,
                    })}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void messagesQuery.refetch()}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      {t("workspace:chat.actions.retry", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {renderableMessages.map((msg) => (
              <ChatMessageItem
                key={msg.id}
                workspaceId={workspaceId}
                sessionScope={displayedScope}
                message={msg}
                isBusy={isStreaming || isCreatingTurnSession}
                onRetry={handleRetryWithFreshId}
                onReconnectReplay={handleReconnectReplay}
              />
            ))}

            {messagesQuery.hasNextPage ? (
              <div className="flex justify-center pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  loading={messagesQuery.isFetchingNextPage}
                  onClick={() => void messagesQuery.fetchNextPage()}
                >
                  {t("workspace:chat.actions.loadMore", {
                    defaultValue: "Load newer messages",
                  })}
                </Button>
              </div>
            ) : null}

            <div ref={scrollBottomRef} />
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-border bg-background/60 p-2.5">
        <div className="flex items-end gap-2 rounded-xl border border-input bg-background px-2.5 py-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
          <textarea
            value={draftInput}
            rows={2}
            disabled={isComposerBlocked}
            aria-label={t("workspace:chat.composer.ariaLabel", {
              defaultValue: "Message Orbyt",
            })}
            placeholder={
              isModelNotConfigured
                ? t("workspace:chat.composer.unconfiguredPlaceholder", {
                    defaultValue: "Configure an AI model in Settings first...",
                  })
                : t("workspace:chat.composer.placeholder", {
                    defaultValue:
                      "Ask Orbyt to inspect tasks, check Runtimes, or draft a proposal...",
                  })
            }
            onChange={(event) => setDraftInput(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            className="max-h-36 min-h-10 flex-1 resize-none bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/75 disabled:opacity-60"
          />

          {isStreaming ? (
            <Button
              type="button"
              size="icon-sm"
              variant="destructive-outline"
              aria-label={t("workspace:chat.actions.stop", {
                defaultValue: "Stop generating",
              })}
              onClick={handleStopStreaming}
            >
              <SquareIcon
                aria-hidden="true"
                className="size-3.5 fill-current"
              />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              disabled={!draftInput.trim() || isComposerBlocked}
              aria-label={t("workspace:chat.actions.send", {
                defaultValue: "Send message",
              })}
              onClick={() => void handleSubmit()}
            >
              <ArrowUpIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        <p className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
          <span>
            {t("workspace:chat.composer.proposalSafetyHint", {
              defaultValue: "Writes require explicit proposal confirmation.",
            })}
          </span>
          <span className="hidden sm:inline">
            {t("workspace:chat.composer.shortcutHint", {
              defaultValue: "Enter to send · Shift+Enter newline",
            })}
          </span>
        </p>
      </div>

      {/* Delete Session Confirmation */}
      <AlertDialog
        open={Boolean(sessionToDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteSessionMutation.isPending) {
            setSessionToDelete(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("workspace:chat.deleteDialog.title", {
                defaultValue: "Delete chat session?",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("workspace:chat.deleteDialog.description", {
                defaultValue:
                  "This removes the conversation history. Executed proposal receipts and audit records remain preserved.",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleteSessionMutation.isPending}
              onClick={() => setSessionToDelete(null)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              loading={deleteSessionMutation.isPending}
              disabled={deleteSessionMutation.isPending}
              onClick={handleConfirmDeleteSession}
            >
              {t("workspace:chat.deleteDialog.confirm", {
                defaultValue: "Delete session",
              })}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
