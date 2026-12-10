export const ORBYT_OPEN_CHAT_EVENT = "orbyt:open-chat";

export function openOrbytChatDock(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ORBYT_OPEN_CHAT_EVENT));
  }
}
