import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_OFFLINE_TIMEOUT_MS,
} from "@orbyt/protocol";
import { RuntimeGatewayScheduler } from "@orbyt/runtime-scheduler";
import { PgRuntimeSchedulerStore } from "./pg-store";
import { RealtimeBus } from "./realtime-bus";

function interval(name: string, fallback: number) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > 2_147_483_647
  ) {
    throw new RangeError(
      `${name} must be a positive timer interval in milliseconds`,
    );
  }
  return parsed;
}

export function createOrbytService() {
  const bus = new RealtimeBus();
  const store = new PgRuntimeSchedulerStore(undefined, (workspaceId, nodeId) =>
    bus.publish(workspaceId, nodeId),
  );
  const scheduler = new RuntimeGatewayScheduler(store, {
    heartbeatIntervalMs: interval(
      "ORBYT_HEARTBEAT_INTERVAL_MS",
      DEFAULT_HEARTBEAT_INTERVAL_MS,
    ),
    offlineTimeoutMs: interval(
      "ORBYT_OFFLINE_TIMEOUT_MS",
      DEFAULT_OFFLINE_TIMEOUT_MS,
    ),
    onNodeEvent: ({ node }) => bus.publish(node.workspaceId, node.nodeId),
  });
  const sweepIntervalMs = interval("ORBYT_OFFLINE_SWEEP_INTERVAL_MS", 5_000);
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;
  return {
    store,
    scheduler,
    bus,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        sweeping ??= scheduler
          .sweepOfflineNodes()
          .then(() => undefined)
          .catch(() => {
            console.error("Orbyt runtime offline sweep failed");
          })
          .finally(() => {
            sweeping = undefined;
          });
      }, sweepIntervalMs).unref();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      bus.close();
      await sweeping;
    },
  };
}

export type OrbytService = ReturnType<typeof createOrbytService>;
