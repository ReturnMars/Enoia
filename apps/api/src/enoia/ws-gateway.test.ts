import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import { createNodeWebSocket } from "@hono/node-ws";
import { InMemoryRuntimeStore, RuntimeGatewayScheduler, SchedulerError, type RuntimeNodeRecord } from "@enoia/runtime-scheduler";
import { Hono } from "hono";
import { expect, it, vi } from "vite-plus/test";
import type { AppEnvironment } from "../api-environment";
import { registerRuntimeWebSocket } from "./ws-gateway";

it.each([
  new SchedulerError("UNAUTHORIZED"),
  new Error("Authentication unavailable"),
])("swallows an upgrade socket error and never writes to the destroyed socket", async (authFailure) => {
  const app = new Hono<AppEnvironment>();
  const scheduler = new RuntimeGatewayScheduler(new InMemoryRuntimeStore({ authorize: () => false }));
  let rejectAuthentication!: (error: Error) => void;
  const pending = new Promise<RuntimeNodeRecord>((_resolve, reject) => { rejectAuthentication = reject; });
  const authenticate = vi.spyOn(scheduler, "authenticateHandshake").mockReturnValue(pending);
  const gateway = registerRuntimeWebSocket(app, scheduler, createNodeWebSocket({ app }), 64);
  const server = createServer();
  gateway.injectWebSocket(server);
  const socket = new Socket();
  const end = vi.spyOn(socket, "end");
  const request = new IncomingMessage(socket);
  request.url = "/api/runtime/v1/ws";

  server.emit("upgrade", request, socket, Buffer.alloc(0));
  expect(authenticate).toHaveBeenCalledOnce();
  expect(() => socket.emit("error", new Error("Socket closed during authentication"))).not.toThrow();
  expect(socket.destroyed).toBe(true);
  rejectAuthentication(authFailure);
  await setImmediate();
  expect(end).not.toHaveBeenCalled();
  gateway.close();
});
