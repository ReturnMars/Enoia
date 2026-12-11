import { createServer, type IncomingMessage, type Server } from "node:http";
import { createNodeWebSocket } from "@hono/node-ws";
import { MAX_FRAME_BYTES, ProtocolFrameError } from "@enoia/protocol";
import {
  SchedulerError,
  type RuntimeGatewayScheduler, type RuntimeV2Scheduler,
} from "@enoia/runtime-scheduler";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnvironment } from "../api-environment";

const runtimePath = "/api/runtime/v1/ws";
const unauthorized = {
  code: "UNAUTHORIZED",
  message: "Invalid runtime credentials",
};

export function registerRuntimeWebSocket(
  app: Hono<AppEnvironment>,
  scheduler: RuntimeGatewayScheduler,
  nativeWebSocket: ReturnType<typeof createNodeWebSocket>,
  nativeLimit: number,
  schedulerV2?: RuntimeV2Scheduler,
) {
  const runtimeApp = new Hono<{
    Bindings: { incoming?: IncomingMessage };
    Variables: { nodeId: string };
  }>();
  const runtime = createNodeWebSocket({ app: runtimeApp });
  runtime.wss.options.maxPayload = MAX_FRAME_BYTES;
  runtime.wss.options.perMessageDeflate = false;
  runtime.wss.prependListener("connection", (client) => {
    client.on("error", () => client.terminate());
  });
  nativeWebSocket.wss.options.maxPayload = nativeLimit;
  nativeWebSocket.wss.options.perMessageDeflate = false;
  const preauthenticated = new WeakMap<IncomingMessage, string>();

  async function authenticate(header: string | undefined) {
    try {
      return (await scheduler.authenticateHandshake(header)).nodeId;
    } catch (error) {
      if (error instanceof SchedulerError && error.code === "UNAUTHORIZED")
        return null;
      throw error;
    }
  }

  const paths = [runtimePath, ...(schedulerV2 ? ["/api/runtime/v2/ws"] : [])];
  for(const path of paths) runtimeApp.get(
    path,
    createMiddleware(async (context, next) => {
      const incoming = context.env?.incoming;
      const nodeId =
        (incoming && preauthenticated.get(incoming)) ??
        (await authenticate(context.req.header("authorization")));
      if (!nodeId) return context.json(unauthorized, 401);
      if (!incoming || !preauthenticated.has(incoming))
        return context.json(
          { code: "UPGRADE_REQUIRED", message: "WebSocket required" },
          426,
        );
      context.set("nodeId", nodeId);
      await next();
    }),
    runtime.upgradeWebSocket((context) => {
      const gateway = path === runtimePath ? scheduler : schedulerV2!;
      const nodeId = context.get("nodeId");
      let attached: Promise<number> | undefined;
      let epoch: number | undefined;
      let closed = false;
      let terminationTimer: NodeJS.Timeout | undefined;
      function detach() {
        closed = true;
        if (epoch !== undefined) gateway.detachConnection(nodeId, epoch);
      }
      function close(socket: { close(code: number, reason: string): void; raw?: { terminate(): void } | undefined }, code: number, reason: string) {
        if (closed) return;
        detach();
        socket.close(code, reason);
        terminationTimer = setTimeout(() => socket.raw?.terminate(), 250).unref();
      }
      return {
        onOpen(_event, socket) {
          attached = gateway.attachConnection(nodeId, {
            send: (frame) =>
              new Promise<void>((resolve, reject) => {
                const websocket = socket.raw;
                if (!websocket || websocket.readyState !== websocket.OPEN) {
                  reject(path === runtimePath ? new Error("Runtime socket is not open") : new SchedulerError("NODE_OFFLINE"));
                  return;
                }
                websocket.send(frame, { compress: false }, (error) =>
                  error ? reject(error) : resolve(),
                );
              }),
            close: (code, reason) => close(socket, code, reason),
          });
          void attached.then(
            (attachedEpoch) => {
              epoch = attachedEpoch;
              if (closed) detach();
            },
            (error) => {
              const stale =
                error instanceof SchedulerError &&
                error.code === "CONFLICT_STALE_EPOCH";
              const revoked =
                error instanceof SchedulerError &&
                error.code === "NODE_REVOKED";
              close(
                socket,
                stale ? 4001 : revoked ? 4003 : 1011,
                "Runtime session unavailable",
              );
            },
          );
        },
        onMessage(event, socket) {
          if (closed) return;
          const frame = event.data;
          if (
            typeof frame !== "string" ||
            Buffer.byteLength(frame) > MAX_FRAME_BYTES
          ) {
            close(
              socket,
              typeof frame === "string" ? 1009 : 1003,
              "Invalid runtime frame type or size",
            );
            return;
          }
          void attached
            ?.then((epoch) => {
              if (!closed)
                return gateway.handleInboundFrame(nodeId, epoch, frame);
            })
            .catch((error) => {
              // Retired-run events have already received a run-scoped EVENT_ACK.
              if (error instanceof ProtocolFrameError) {
                close(
                  socket,
                  error.code === "FRAME_TOO_LARGE" ? 1009 : 1007,
                  error.code,
                );
              } else if (error instanceof SchedulerError) {
                close(
                  socket,
                  error.code === "CONFLICT_STALE_EPOCH" ? 4001 : path !== runtimePath && error.code === "NODE_REVOKED" ? 4003 : 1008,
                  error.code,
                );
              } else {
                console.error("Runtime frame processing failed");
                close(socket, 1011, "Runtime frame processing failed");
              }
            });
        },
        onClose() {
          clearTimeout(terminationTimer);
          detach();
        },
        onError(_event, socket) {
          detach();
          socket.raw?.terminate();
        },
      };
    }),
  );
  app.route("/", runtimeApp);

  const runtimeUpgrades = createServer();
  const nativeUpgrades = createServer();
  runtime.injectWebSocket(runtimeUpgrades);
  nativeWebSocket.injectWebSocket(nativeUpgrades);
  return {
    injectWebSocket(server: Server) {
      server.on("upgrade", (request, socket, head) => {
        socket.on("error", () => socket.destroy());
        if (
          !paths.includes(URL.parse(request.url ?? "/", "http://localhost")?.pathname ?? "")
        ) {
          nativeUpgrades.emit("upgrade", request, socket, head);
          return;
        }
        void authenticate(request.headers.authorization)
          .then((nodeId) => {
            if (socket.destroyed || !socket.writable) return;
            if (!nodeId) {
              const body = JSON.stringify(unauthorized);
              socket.end(
                `HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
              );
              return;
            }
            preauthenticated.set(request, nodeId);
            runtimeUpgrades.emit("upgrade", request, socket, head);
          })
          .catch(() => {
            if (socket.destroyed || !socket.writable) return;
            socket.end(
              "HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            );
          });
      });
    },
    close() {
      for (const client of runtime.wss.clients) client.terminate();
    },
  };
}
