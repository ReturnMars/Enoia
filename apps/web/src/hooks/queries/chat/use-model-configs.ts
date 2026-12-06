import { useQuery } from "@tanstack/react-query";
import { getModelConfigs } from "@/fetchers/chat/model-configs";
import { chatQueryKeys } from "./chat-query-keys";

export function useModelConfigs(
  workspaceId: string | undefined,
  scene = "default",
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: chatQueryKeys.modelConfigs(id, scene),
    queryFn: () => getModelConfigs(id, scene),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

export default useModelConfigs;
