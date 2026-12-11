import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { connect, isIP } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { aborted, parseEnv } from "node:util";
import { createGzip } from "node:zlib";
import { requireLocalDatabaseUrl } from "./local-db-target.mjs";
import { health, launch, listenCheck, runOnce, runSafely, stopGroup } from "./local-processes.mjs";

const root = new URL("../", import.meta.url);
const loopback = "127.0.0.1";
const runtimePath = "/api/runtime/v1/ws";
const mime = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".webp": "image/webp", ".gif": "image/gif",
  ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".woff": "font/woff",
  ".woff2": "font/woff2", ".wasm": "application/wasm",
}));
const hopHeaders = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];

export function publicOrigin(value) {
  if (!value) throw new Error("Set ENOIA_PUBLIC_ORIGIN to the HTTPS origin of the public deployment");
  const origin = URL.parse(value);
  if (!/^https:\/\/[^/?#@\s\\]+\/?$/i.test(value) || origin?.protocol !== "https:" ||
    origin.username || origin.password || origin.pathname !== "/") {
    throw new Error("ENOIA_PUBLIC_ORIGIN must be a bare HTTPS origin without credentials, path, query or hash");
  }
  return origin;
}

function portFromEnv(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  return Number(value);
}

function endText(response, status, text) {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  response.end(text);
}

function withoutHopHeaders(headers) {
  const result = { ...headers };
  for (const name of [...hopHeaders, ...(headers.connection ?? "").toLowerCase().split(/\s*,\s*/)]) {
    delete result[name];
  }
  return result;
}

function upstreamHeaders(request, origin) {
  const headers = withoutHopHeaders(request.headers);
  const forwardedFor = headers["x-forwarded-for"];
  const peer = request.socket.remoteAddress;
  delete headers.forwarded;
  headers.host = origin.host;
  headers["x-forwarded-host"] = origin.host;
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-for"] = forwardedFor ? `${forwardedFor}, ${peer}` : peer;
  const realIp = headers["x-real-ip"];
  headers["x-real-ip"] = realIp && isIP(realIp) ? realIp : peer;
  return headers;
}

function requestPath(target) {
  if (!target?.startsWith("/") || target.startsWith("//") || target.includes("\\")) return null;
  return target.split("?", 1)[0];
}

export function createGateway({ origin, apiPort, webRoot, isReady = () => true }) {
  const sockets = new Set();
  const server = createServer((request, response) => {
    if (!isReady()) return endText(response, 503, "Enoia is starting");
    const pathname = requestPath(request.url);
    if (pathname === null) return endText(response, 400, "Bad request");
    if ((request.method === "GET" || request.method === "HEAD") && (pathname === "/main" || pathname === "/main/")) {
      response.writeHead(302, { location: "/dashboard", "cache-control": "no-store", "content-length": 0 });
      return response.end();
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const headers = upstreamHeaders(request, origin);
      if (pathname.startsWith("/api/enoia/")) headers["accept-encoding"] = "identity";
      const upstream = httpRequest({ hostname: loopback, port: apiPort, path: request.url,
        method: request.method, headers }, upstreamResponse => {
        const responseHeaders = withoutHopHeaders(upstreamResponse.headers);
        if (responseHeaders["content-type"]?.startsWith("text/event-stream")) {
          responseHeaders["x-accel-buffering"] = "no";
        }
        response.writeHead(upstreamResponse.statusCode, responseHeaders);
        response.flushHeaders();
        void pipeline(upstreamResponse, response).catch(() => response.destroy());
      });
      upstream.on("error", () => {
        if (response.headersSent) response.destroy();
        else endText(response, 502, "API unavailable");
      });
      response.once("close", () => upstream.destroy());
      request.pipe(upstream);
      return;
    }
    void serveWeb(request, response, webRoot, pathname).catch(() => {
      if (response.headersSent) response.destroy();
      else endText(response, 500, "Web unavailable");
    });
  });
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (!isReady()) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const pathname = requestPath(request.url);
    if (request.method !== "GET" || request.headers.upgrade?.toLowerCase() !== "websocket" ||
      !(pathname === runtimePath || pathname?.startsWith("/api/ws/"))) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect(apiPort, loopback);
    const headers = { ...upstreamHeaders(request, origin), connection: "Upgrade", upgrade: "websocket" };
    upstream.once("connect", () => {
      const lines = Object.entries(headers).flatMap(([name, value]) => [value].flat().map(item => `${name}: ${item}`));
      upstream.write([`GET ${request.url} HTTP/1.1`, ...lines, "", ""].join("\r\n"), "latin1");
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => {
      if (upstream.bytesRead) socket.destroy();
      else socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    });
    socket.once("close", () => upstream.destroy());
  });
  return { server, close: () => new Promise(resolve => {
    server.close(() => resolve());
    for (const socket of sockets) socket.destroy();
  }) };
}

function acceptsGzip(value = "") {
  return value.split(",").some(encoding => /^\s*gzip\s*(?:;\s*q\s*=\s*(?:1(?:\.0+)?|0?\.\d*[1-9]\d*)\s*)?$/i.test(encoding));
}

async function serveWeb(request, response, webRoot, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("allow", "GET, HEAD");
    return endText(response, 405, "Method not allowed");
  }
  let path;
  try { path = decodeURIComponent(pathname); } catch { return endText(response, 400, "Bad request"); }
  if (/[\\\u0000-\u001f\u007f]/.test(path) || path.split("/").some(segment => segment.startsWith(".")) ||
    path.endsWith(".map")) return endText(response, 404, "Not found");

  let file = join(webRoot, path);
  let info = await stat(file).catch(error => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return null;
  });
  if (!info?.isFile()) {
    if (path.startsWith("/assets/") || (extname(path) && !request.headers.accept?.includes("text/html"))) {
      return endText(response, 404, "Not found");
    }
    file = join(webRoot, "index.html");
    info = await stat(file);
  }
  const contentType = mime.get(extname(file)) ?? "application/octet-stream";
  const compressible = /^(text\/|application\/(?:json|manifest\+json)|image\/svg\+xml)/.test(contentType) && info.size >= 1024;
  const gzip = compressible && acceptsGzip(request.headers["accept-encoding"]);
  const cache = contentType.startsWith("text/html") ? "no-cache" :
    /^\/assets\/.+-[\w-]{8,}\.[\w]+$/.test(path) ? "public, max-age=31536000, immutable" : "public, max-age=300";
  const headers = { "content-type": contentType, "cache-control": cache, "x-content-type-options": "nosniff" };
  if (compressible) headers.vary = "Accept-Encoding";
  if (gzip) headers["content-encoding"] = "gzip";
  else headers["content-length"] = info.size;
  response.writeHead(200, headers);
  if (request.method === "HEAD") return response.end();
  const stream = createReadStream(file);
  if (gzip) await pipeline(stream, createGzip(), response);
  else await pipeline(stream, response);
}

export async function listenGateway(server, port) {
  await new Promise((resolve, reject) => {
    const onError = error => reject(new Error(error.code === "EADDRINUSE" ?
      `Gateway port ${loopback}:${port} is already in use; existing services were not changed` :
      `Cannot bind gateway to ${loopback}:${port}`));
    server.once("error", onError);
    server.listen(port, loopback, () => { server.off("error", onError); resolve(); });
  });
}

async function buildWeb(origin, outDir) {
  await mkdir(outDir);
  const { build } = await import("vite-plus");
  await build({
    root: fileURLToPath(new URL("apps/web", root)), envDir: false,
    define: { "import.meta.env.VITE_API_URL": JSON.stringify(origin.origin) },
    build: { outDir, emptyOutDir: false },
    plugins: [{ name: "enoia-public-origin", transformIndexHtml: () => [
      { tag: "meta", attrs: { name: "enoia-public-origin", content: origin.origin }, injectTo: "head" },
    ] }],
  });
}

export function optionalChatEnv(vars, processEnv) {
  const env = {};
  for (const name of ["ENOIA_CHAT_MASTER_KEY", "ENOIA_MODEL_SSRF_ALLOWLIST", "ENOIA_CHAT_REPO_ID", "ENOIA_CHAT_REPO_ROOT",
    "ENOIA_GIT_MASTER_KEY", "ENOIA_GIT_SSRF_ALLOWLIST", "ENOIA_BUNDLE_DIRECTORY"]) {
    const value = processEnv[name] ?? vars[name];
    if (value) env[name] = value;
  }
  return env;
}

export function buildApiEnv({ baseEnv, vars, processEnv, databaseUrl, apiPort, origin, version }) {
  return {
    ...baseEnv, DATABASE_URL: databaseUrl, AUTH_SECRET: vars.AUTH_SECRET, KANEO_HOST: loopback, KANEO_PORT: String(apiPort),
    KANEO_API_URL: origin.origin, KANEO_CLIENT_URL: origin.origin, CORS_ORIGINS: origin.origin, KANEO_VERSION: version,
    ...optionalChatEnv(vars, processEnv),
  };
}

async function runPublic(signal) {
  const origin = publicOrigin(process.env.ENOIA_PUBLIC_ORIGIN);
  if ((process.env.ENOIA_GATEWAY_HOST ?? loopback) !== loopback) throw new Error("ENOIA_GATEWAY_HOST must be 127.0.0.1");
  const gatewayPort = portFromEnv("ENOIA_GATEWAY_PORT", "13000");
  const apiPort = portFromEnv("ENOIA_API_PORT", "1337");
  if (gatewayPort === apiPort) throw new Error("ENOIA_GATEWAY_PORT and ENOIA_API_PORT must differ");
  const children = new Set();
  const directory = await mkdtemp(join(tmpdir(), "enoia-public-"));
  let gateway;
  let api;
  let ready = false;
  const start = (file, args, options) => {
    signal.throwIfAborted();
    const running = launch(file, args, options);
    children.add(running.child);
    return running;
  };
  const runStage = async (label, file, args, options) => {
    const result = await runOnce(start(file, args, options), children, signal);
    if (result.code !== 0) throw new Error(`${label} failed (exit ${result.code ?? result.signal ?? "spawn error"}; raw output suppressed)`);
  };

  try {
    const webRoot = join(directory, "web");
    gateway = createGateway({ origin, apiPort, webRoot, isReady: () => ready });
    await listenGateway(gateway.server, gatewayPort);
    await listenCheck(apiPort);
    const apiEntry = fileURLToPath(new URL("apps/api/dist/index.js", root));
    await access(apiEntry).catch(() => { throw new Error("Build the TypeScript workspace first: pnpm run build:ts"); });
    const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

    const vars = parseEnv(await readFile(new URL(".env", root), "utf8").catch(() => {
      throw new Error("Cannot read the local environment file; prepare it from .env.example");
    }));
    const databaseUrl = requireLocalDatabaseUrl(vars.DATABASE_URL);
    if (!(vars.AUTH_SECRET?.length >= 32)) throw new Error("AUTH_SECRET must contain at least 32 characters");
    const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "production" };
    console.log("Building the public Web bundle…");
    await runStage("Public Web build", process.execPath, [fileURLToPath(import.meta.url), "--build-web", origin.origin, webRoot], { cwd: root, env: baseEnv });
    console.log("Running local database migrations…");
    await runStage("Drizzle migration", "pnpm", ["--filter", "@kaneo/api", "run", "db:migrate"], {
      cwd: root, env: { ...baseEnv, DATABASE_URL: databaseUrl },
    });
    api = start(process.execPath, [apiEntry], {
      cwd: directory, env: buildApiEnv({ baseEnv, vars, processEnv: process.env, databaseUrl, apiPort, origin, version }),
    });
    await health(`http://${loopback}:${apiPort}/api/health`, {}, api.child, signal);
    ready = true;
    console.log(`Enoia public gateway ready on ${loopback}:${gatewayPort}`);
    await Promise.race([api.exited, aborted(signal, api.child)]);
    signal.throwIfAborted();
    throw new Error("Public API exited; raw output suppressed");
  } finally {
    try {
      await gateway?.close();
      if (api?.child.kill("SIGTERM")) await Promise.race([api.exited, delay(12_000, undefined, { ref: false })]);
      await Promise.all([...children].map(child => stopGroup(child)));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runSafely(async signal => {
    const [mode, origin, outDir] = process.argv.slice(2);
    if (mode === "--self-test" || (mode === "--" && origin === "--self-test")) {
      return (await import("./dev-public.test.mjs")).selfTest();
    }
    if (mode === "--build-web") {
      try { await buildWeb(publicOrigin(origin), outDir); } catch { throw new Error("Public Web build failed"); }
      return;
    }
    if (mode) throw new Error("Usage: pnpm run dev:public [--self-test]");
    await runPublic(signal);
  });
}
