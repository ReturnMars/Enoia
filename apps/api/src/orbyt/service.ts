import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_OFFLINE_TIMEOUT_MS,
} from "@orbyt/protocol";
import { RuntimeGatewayScheduler } from "@orbyt/runtime-scheduler";
import { PgRuntimeSchedulerStore } from "./pg-store";
import { RealtimeBus } from "./realtime-bus";
import { DeliveryService } from "./delivery-service";
import type { ControlledGitAdapter } from "@orbyt/git-adapter";
import { WorkflowRouter } from "./workflow-router";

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

export function createOrbytService(options: { adapter?: ControlledGitAdapter; directory?: string } = {}) {
  const bus = new RealtimeBus();
  const delivery = new DeliveryService((workspaceId) => bus.publishRuns(workspaceId), options, taskId => workflow.trigger(taskId));
  const store = new PgRuntimeSchedulerStore(undefined, (workspaceId, nodeId) =>
    bus.publish(workspaceId, nodeId),
  delivery, (taskId, supersededId) => {
    if (supersededId) void delivery.discardCandidate(supersededId);
    workflow.trigger(taskId);
  });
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
  const workflow = new WorkflowRouter(request => scheduler.dispatchRun(request), delivery, workspaceId => bus.publishRuns(workspaceId));
  const sweepIntervalMs = interval("ORBYT_OFFLINE_SWEEP_INTERVAL_MS", 5_000);
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;
  return {
    store,
    scheduler,
    bus,
    delivery,
    workflow,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        sweeping ??= scheduler
          .sweepOfflineNodes()
          .then(() => workflow.sweep())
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
      await delivery.stop();
      await workflow.stop();
    },
  };
}

export type OrbytService = ReturnType<typeof createOrbytService>;
