export const ENOIA_OPEN_CHAT_EVENT = "enoia:open-chat";

export function openEnoiaChatDock(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ENOIA_OPEN_CHAT_EVENT));
  }
}
