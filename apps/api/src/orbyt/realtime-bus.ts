type Listener = (nodeId: string | null) => void;

export class RealtimeBus {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly runListeners = new Map<string, Set<Listener>>();

  subscribe(workspaceId: string, listener: Listener) {
    const listeners = this.listeners.get(workspaceId) ?? new Set<Listener>();
    this.listeners.set(workspaceId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.listeners.get(workspaceId) === listeners)
        this.listeners.delete(workspaceId);
    };
  }

  publish(workspaceId: string, nodeId: string) {
    for (const listener of this.listeners.get(workspaceId) ?? [])
      listener(nodeId);
    this.publishRuns(workspaceId);
  }

  subscribeRuns(workspaceId: string, listener: Listener) {
    const listeners = this.runListeners.get(workspaceId) ?? new Set<Listener>();
    this.runListeners.set(workspaceId, listeners);
    listeners.add(listener);
    return () => { listeners.delete(listener); if (!listeners.size) this.runListeners.delete(workspaceId); };
  }

  publishRuns(workspaceId: string) { for (const listener of this.runListeners.get(workspaceId) ?? []) listener(workspaceId); }

  close() {
    for (const listeners of this.listeners.values())
      for (const listener of listeners) listener(null);
    this.listeners.clear();
    for (const listeners of this.runListeners.values()) for (const listener of listeners) listener(null);
    this.runListeners.clear();
  }
}
