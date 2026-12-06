import type { ChatScope, ChatSession } from "@/types/chat";

type MatchWithRouteData = {
  params?: Record<string, unknown>;
  search?: Record<string, unknown>;
};

function readNonEmptyString(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (!record) return undefined;
  const val = record[key];
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  return undefined;
}

function readTaskIdFromSearch(
  search: Record<string, unknown> | string | undefined,
): string | undefined {
  if (!search) return undefined;
  if (typeof search === "string") {
    const params = new URLSearchParams(
      search.startsWith("?") ? search.slice(1) : search,
    );
    const val = params.get("taskId");
    return val && val.trim().length > 0 ? val.trim() : undefined;
  }
  return readNonEmptyString(search, "taskId");
}

/**
 * Derives ChatScope from TanStack Router matches AND route search params
 * (supporting both `/task/$taskId` routes and board/list `?taskId=` drawers).
 */
export function deriveChatScopeFromMatches(
  matches: readonly MatchWithRouteData[],
  locationSearch?: Record<string, unknown> | string,
): ChatScope {
  let projectId: string | undefined;
  let paramTaskId: string | undefined;
  let matchSearchTaskId: string | undefined;

  for (const match of matches) {
    const pId = readNonEmptyString(match.params, "projectId");
    if (pId) projectId = pId;

    const tId = readNonEmptyString(match.params, "taskId");
    if (tId) paramTaskId = tId;

    const sTaskId = readNonEmptyString(match.search, "taskId");
    if (sTaskId) matchSearchTaskId = sTaskId;
  }

  const resolvedTaskId =
    paramTaskId ?? readTaskIdFromSearch(locationSearch) ?? matchSearchTaskId;

  if (projectId && resolvedTaskId) {
    return { kind: "task", projectId, taskId: resolvedTaskId };
  }
  if (projectId) {
    return { kind: "project", projectId };
  }
  return { kind: "global" };
}

export function chatScopeKey(scope: ChatScope): string {
  switch (scope.kind) {
    case "global":
      return "global";
    case "project":
      return `project:${scope.projectId}`;
    case "task":
      return `task:${scope.projectId}:${scope.taskId}`;
  }
}

export function chatDraftKey(workspaceId: string, scope: ChatScope): string {
  return `${workspaceId}:${chatScopeKey(scope)}`;
}

export function compactUniqueId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 6)}…${id.slice(-4)}`;
}

export function formatScopeTargetLabel(
  id: string,
  name?: string | null,
  maxNameLen = 18,
): string {
  const idToken = compactUniqueId(id);
  const trimmedName = name?.trim();
  if (!trimmedName) return idToken;
  const compactName =
    trimmedName.length > maxNameLen
      ? `${trimmedName.slice(0, maxNameLen)}…`
      : trimmedName;
  return `${compactName} (#${idToken})`;
}

export function sessionToScope(session: ChatSession): ChatScope {
  if (session.scopeKind === "task" && session.projectId && session.taskId) {
    return {
      kind: "task",
      projectId: session.projectId,
      taskId: session.taskId,
    };
  }
  if (session.scopeKind === "project" && session.projectId) {
    return { kind: "project", projectId: session.projectId };
  }
  return { kind: "global" };
}

export function sessionMatchesScope(
  session: ChatSession,
  scope: ChatScope,
): boolean {
  return chatScopeKey(sessionToScope(session)) === chatScopeKey(scope);
}

export function findLatestSessionForScope(
  sessions: readonly ChatSession[],
  scope: ChatScope,
): ChatSession | null {
  const matching = sessions.filter((session) =>
    sessionMatchesScope(session, scope),
  );
  if (matching.length === 0) return null;

  return [...matching].sort((a, b) => {
    const aTime = Date.parse(a.updatedAt);
    const bTime = Date.parse(b.updatedAt);
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
      return bTime - aTime;
    }
    return b.sessionId.localeCompare(a.sessionId);
  })[0];
}
