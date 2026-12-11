import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { buildApiEnv, createGateway, listenGateway, publicOrigin } from "./dev-public.mjs";

const testOrigin = "https://enoia.example.com";

const host = "127.0.0.1";
const validFixture = "Bearer fixture-only";

function probeUpgrade(port, path, authorization) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString("base64");
    const socket = connect(port, host, () => socket.write([
      `GET ${path} HTTP/1.1`, `Host: ${new URL(testOrigin).host}`, "Connection: Upgrade", "Upgrade: websocket",
      `Sec-WebSocket-Key: ${key}`, "Sec-WebSocket-Version: 13", `Authorization: ${authorization}`,
      "Cookie: fixture=present", `Origin: ${testOrigin}`, "", "",
    ].join("\r\n")));
    let raw = Buffer.alloc(0);
    socket.setTimeout(3000, () => socket.destroy(new Error("Upgrade timed out")));
    socket.on("error", reject);
    socket.on("data", chunk => {
      raw = Buffer.concat([raw, chunk]);
      const end = raw.indexOf("\r\n\r\n");
      if (end === -1) return;
      const header = raw.subarray(0, end).toString("latin1");
      const status = Number(header.split(" ", 3)[1]);
      const body = raw.subarray(end + 4);
      if (body.length < (status === 101 ? 4 : 6)) return;
      socket.destroy();
      resolve({ status, header, body, key });
    });
    socket.once("end", () => reject(new Error("Upgrade ended before the expected response")));
  });
}

export async function selfTest(builtWebRoot) {
  const directory = await mkdtemp(join(tmpdir(), "enoia-public-test-"));
  const webRoot = builtWebRoot ?? directory;
  const fixtureAsset = "/assets/probe-ABCDEFGH.js";
  const longScript = "/* public static fixture */\n".repeat(128);
  let releaseSecondEvent;
  const backend = createServer((request, response) => {
    if (request.url === "/api/health" || request.url === "/api/health?check=1") {
      const headers = request.headers;
      response.setHeader("Set-Cookie", ["test1=yes; Secure; HttpOnly; Path=/", "test2=yes; Secure; Path=/"]);
      response.end(JSON.stringify({ path: request.url, host: headers.host, proto: headers["x-forwarded-proto"],
        origin: headers.origin, forwardedFor: headers["x-forwarded-for"], cookie: headers.cookie }));
    } else if (request.url === "/api/enoia/v1/events") {
      response.writeHead(request.headers["accept-encoding"] === "identity" ? 200 : 400,
        { "Content-Type": "text/event-stream" });
      response.write("data: first\n\n");
      releaseSecondEvent = () => response.end("data: second\n\n");
    } else {
      response.writeHead(404).end();
    }
  });
  backend.on("upgrade", (request, socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("end", () => socket.end());
    const headers = request.headers;
    const allowed = ["/api/runtime/v1/ws", "/api/ws/test"].includes(request.url) &&
      headers.authorization === validFixture && headers.cookie === "fixture=present" &&
      headers.origin === testOrigin && headers.host === new URL(testOrigin).host &&
      headers["x-forwarded-proto"] === "https" && headers["sec-websocket-version"] === "13";
    if (!allowed) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 6\r\n\r\ndenied");
      return;
    }
    const accept = createHash("sha1").update(`${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b]));
  });
  let gateway;
  try {
    assert.throws(() => publicOrigin(), /Set ENOIA_PUBLIC_ORIGIN/);
    for (const invalid of ["http://example.test", "https://user:pass@example.test", "https://example.test/?", "https://example.test/#", "https://example.test/a/..", "https://@example.test"]) {
      assert.throws(() => publicOrigin(invalid));
    }
    const index = builtWebRoot ? await readFile(join(webRoot, "index.html"), "utf8") :
      `<html><head><meta name="enoia-public-origin" content="${testOrigin}"></head></html>`;
    if (!builtWebRoot) {
      await mkdir(join(webRoot, "assets"));
      await writeFile(join(webRoot, "index.html"), index);
      await writeFile(join(webRoot, fixtureAsset), longScript);
    }
    await listenGateway(backend, 0);
    gateway = createGateway({ origin: publicOrigin(testOrigin), apiPort: backend.address().port, webRoot });
    await listenGateway(gateway.server, 0);
    const port = gateway.server.address().port;
    await assert.rejects(listenGateway(createServer(), port), /is already in use/);
    const url = `http://${host}:${port}`;
    const fetchPath = (path, options) => fetch(url + path, { signal: AbortSignal.timeout(3000), ...options });

    const health = await fetchPath("/api/health", { headers: { Origin: testOrigin,
      Cookie: "fixture=present", "X-Forwarded-For": "192.0.2.1", "X-Forwarded-Proto": "http" } });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { path: "/api/health", host: new URL(testOrigin).host, proto: "https", origin: testOrigin,
      forwardedFor: `192.0.2.1, ${host}`, cookie: "fixture=present" });
    assert.deepEqual(health.headers.getSetCookie(), ["test1=yes; Secure; HttpOnly; Path=/", "test2=yes; Secure; Path=/"]);
    assert.equal((await (await fetchPath("/api/health?check=1")).json()).path, "/api/health?check=1");
    assert.equal((await fetchPath("/api")).status, 404);

    const unauthorized = await probeUpgrade(port, "/api/runtime/v1/ws", "Bearer invalid-fixture");
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.body.toString(), "denied");
    for (const path of ["/api/runtime/v1/ws", "/api/ws/test"]) {
      const upgrade = await probeUpgrade(port, path, validFixture);
      assert.equal(upgrade.status, 101);
      const accept = createHash("sha1").update(`${upgrade.key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      assert.ok(upgrade.header.includes(`Sec-WebSocket-Accept: ${accept}`));
      assert.deepEqual(upgrade.body, Buffer.from([0x81, 2, 0x6f, 0x6b]));
    }

    const sse = await fetchPath("/api/enoia/v1/events");
    assert.equal(sse.status, 200);
    assert.equal(sse.headers.get("x-accel-buffering"), "no");
    const reader = sse.body.getReader();
    let first = "";
    while (!first.endsWith("\n\n")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      first += Buffer.from(chunk.value).toString();
    }
    assert.equal(first, "data: first\n\n");
    releaseSecondEvent();
    let second = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) second += Buffer.from(chunk.value).toString();
    assert.equal(second, "data: second\n\n");

    for (const [method, path] of [["GET", "/main"], ["GET", "/main/"], ["HEAD", "/main/"]]) {
      const redirect = await fetchPath(path, { method, redirect: "manual" });
      assert.equal(redirect.status, 302, `${method} ${path}`);
      assert.equal(redirect.headers.get("location"), "/dashboard");
      assert.equal(redirect.headers.get("cache-control"), "no-store");
      assert.equal(redirect.headers.get("content-length"), "0");
    }
    const mainSubpath = await fetchPath("/main/other", { redirect: "manual" });
    assert.equal(mainSubpath.status, 200);
    assert.equal(await mainSubpath.text(), index);
    assert.equal((await fetchPath("/main", { method: "POST", redirect: "manual" })).status, 405);

    const spa = await fetchPath("/dashboard/workspace/test/runtimes");
    assert.equal(spa.status, 200);
    assert.equal(spa.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(spa.headers.get("cache-control"), "no-cache");
    assert.equal(await spa.text(), index);
    assert.ok(index.includes(`content="${testOrigin}"`));
    assert.equal((await fetchPath("/assets/missing.js")).status, 404);
    if (!builtWebRoot) {
      const asset = await fetchPath(fixtureAsset);
      assert.equal(asset.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(asset.headers.get("content-encoding"), "gzip");
      assert.equal(await asset.text(), longScript);
      const head = await fetchPath(fixtureAsset, { method: "HEAD", headers: { "Accept-Encoding": "gzip;q=0" } });
      assert.equal(head.headers.get("content-encoding"), null);
      assert.equal(Number(head.headers.get("content-length")), longScript.length);
    }
    console.log("Public gateway smoke passed: health and cookies, WS 401/101, streaming SSE, legacy redirects, SPA and static assets");
  } finally {
    releaseSecondEvent?.();
    await gateway?.close();
    await new Promise(resolve => backend.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiOptions = {
    baseEnv: Object.freeze({ PATH: "/fixture/bin", NODE_ENV: "production" }),
    databaseUrl: "postgresql://127.0.0.1:15432/enoia",
    apiPort: 1337,
    origin: publicOrigin(testOrigin),
    version: "1.2.3",
  };
  const expectedApiEnv = {
    ...apiOptions.baseEnv, DATABASE_URL: apiOptions.databaseUrl, AUTH_SECRET: "fixture-auth",
    KANEO_HOST: host, KANEO_PORT: "1337", KANEO_API_URL: testOrigin, KANEO_CLIENT_URL: testOrigin,
    CORS_ORIGINS: testOrigin, KANEO_VERSION: "1.2.3",
  };

  test("buildApiEnv forwards only whitelisted chat and delivery settings, preferring the process environment", () => {
    const env = buildApiEnv({
      ...apiOptions,
      vars: {
        AUTH_SECRET: "fixture-auth", ENOIA_CHAT_MASTER_KEY: "file-fixture-key",
        ENOIA_MODEL_SSRF_ALLOWLIST: "file.example.test", ENOIA_CHAT_REPO_ID: "file-repo", FILE_ONLY: "unrelated",
        ENOIA_GIT_MASTER_KEY: "file-delivery-fixture", ENOIA_GIT_SSRF_ALLOWLIST: "git.example.test",
      },
      processEnv: {
        ENOIA_CHAT_MASTER_KEY: "process-fixture-key", ENOIA_CHAT_REPO_ID: undefined,
        ENOIA_CHAT_REPO_ROOT: "/fixture/repo", PROCESS_ONLY: "unrelated",
        ENOIA_GIT_MASTER_KEY: "process-delivery-fixture", ENOIA_BUNDLE_DIRECTORY: "/fixture/bundles",
      },
    });

    assert.deepEqual(env, {
      ...expectedApiEnv, ENOIA_CHAT_MASTER_KEY: "process-fixture-key", ENOIA_MODEL_SSRF_ALLOWLIST: "file.example.test",
      ENOIA_CHAT_REPO_ID: "file-repo", ENOIA_CHAT_REPO_ROOT: "/fixture/repo",
      ENOIA_GIT_MASTER_KEY: "process-delivery-fixture", ENOIA_GIT_SSRF_ALLOWLIST: "git.example.test", ENOIA_BUNDLE_DIRECTORY: "/fixture/bundles",
    });
  });

  test("buildApiEnv omits unset and empty optional settings without falling back from an empty override", () => {
    const env = buildApiEnv({
      ...apiOptions,
      vars: { AUTH_SECRET: "fixture-auth", ENOIA_MODEL_SSRF_ALLOWLIST: "", ENOIA_CHAT_REPO_ID: "file-repo",
        ENOIA_GIT_MASTER_KEY: "file-delivery-fixture", ENOIA_BUNDLE_DIRECTORY: "" },
      processEnv: { ENOIA_CHAT_REPO_ID: "", ENOIA_CHAT_REPO_ROOT: undefined, ENOIA_GIT_MASTER_KEY: "" },
    });

    assert.deepEqual(env, expectedApiEnv);
  });

  test("public gateway smoke test", () => selfTest(process.argv[2]));
}
