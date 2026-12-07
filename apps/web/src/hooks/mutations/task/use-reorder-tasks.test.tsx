import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { HttpError } from "@/lib/http-error";
import type { ProjectWithTasks } from "@/types/project";
import { useReorderTasks } from "./use-reorder-tasks";

const reorderMocks = vi.hoisted(() => ({
  reorderTasks: vi.fn(async (..._args: unknown[]) => []),
  toastError: vi.fn(),
}));

vi.mock("@/fetchers/task/reorder-tasks", () => ({
  default: (...args: unknown[]) => reorderMocks.reorderTasks(...args),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    error: (...args: unknown[]) => reorderMocks.toastError(...args),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      options?.defaultValue ?? key,
  }),
  initReactI18next: { type: "3rdParty", init: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("keeps the move pending until the refreshed board is available", async () => {
  const key = ["tasks", "project"];
  const board: ProjectWithTasks = {
    id: "project",
    workspaceId: "workspace",
    name: "Project",
    slug: "PROJ",
    description: null,
    icon: null,
    isPublic: false,
    columns: [],
    plannedTasks: [],
    archivedTasks: [],
  };
  const client = new QueryClient();
  client.setQueryData(key, board);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  let finish!: (board: ProjectWithTasks) => void;
  const fetchBoard = vi.fn(
    () =>
      new Promise<ProjectWithTasks>((resolve) => {
        finish = resolve;
      }),
  );

  const { result } = renderHook(
    () => {
      useQuery({ queryKey: key, queryFn: fetchBoard, staleTime: Infinity });
      return useReorderTasks();
    },
    { wrapper },
  );

  const onSettled = vi.fn();
  act(() => {
    result.current.mutate(
      {
        projectId: "project",
        previousBoard: board,
        tasks: [{ id: "task", position: 2 }],
      },
      { onSettled },
    );
  });

  await waitFor(() => expect(fetchBoard).toHaveBeenCalledOnce());
  await waitFor(() => expect(result.current.isPending).toBe(true));
  expect(onSettled).not.toHaveBeenCalled();
  act(() => finish(board));
  await waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
});

it("surfaces localized APPROVAL_REQUIRED and DEPENDENCY_BLOCKED toast errors on reorder failure", async () => {
  const board: ProjectWithTasks = {
    id: "project",
    workspaceId: "workspace",
    name: "Project",
    slug: "PROJ",
    description: null,
    icon: null,
    isPublic: false,
    columns: [],
    plannedTasks: [],
    archivedTasks: [],
  };
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  reorderMocks.reorderTasks.mockRejectedValueOnce(
    new HttpError(403, "Human workflow approval is required", {
      code: "APPROVAL_REQUIRED",
      gate: "human_acceptance_to_done",
    }),
  );

  const { result } = renderHook(() => useReorderTasks(), { wrapper });

  act(() => {
    result.current.mutate({
      projectId: "project",
      previousBoard: board,
      tasks: [{ id: "task", position: 1, status: "done" }],
    });
  });

  await waitFor(() => expect(reorderMocks.toastError).toHaveBeenCalledOnce());
  expect(reorderMocks.toastError.mock.calls[0]?.[0]).toContain(
    "Human Acceptance → Done",
  );

  reorderMocks.reorderTasks.mockRejectedValueOnce(
    new HttpError(409, "Blocking tasks are not complete", {
      code: "DEPENDENCY_BLOCKED",
      blockingTaskIds: ["task-a", "task-b"],
    }),
  );

  act(() => {
    result.current.mutate({
      projectId: "project",
      previousBoard: board,
      tasks: [{ id: "task", position: 1, status: "ready" }],
    });
  });

  await waitFor(() => expect(reorderMocks.toastError).toHaveBeenCalledTimes(2));
  expect(reorderMocks.toastError.mock.calls[1]?.[0]).toContain(
    "2 incomplete prerequisite task(s) (task-a, task-b)",
  );
});
