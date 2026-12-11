import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  LocalDatabaseTargetError,
  requireLocalDatabaseUrl,
} from "./local-db-target.mjs";
import { runSafely, waitFor } from "./local-processes.mjs";
import {
  parseRuntimeFrame,
  serializeRuntimeFrame,
} from "../packages/protocol/dist/index.js";

const apiRequire = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const daemonRequire = createRequire(
  new URL("../packages/runtime-daemon/package.json", import.meta.url),
);
const { getRequestListener } = apiRequire("@hono/node-server");
const { Pool } = apiRequire("pg");
const WebSocket = daemonRequire("ws");

class ProbeError extends Error {}
let assertions = 0;
function check(value, message) {
  assertions++;
  if (!value) throw new ProbeError(message);
}

const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
};

function streamFrame(value, event) {
  return `${event ? `event: ${event}\n` : ""}data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`;
}

function mockProvider(style, label, secret) {
  const requests = [];
  let tools = [];
  let error = false;
  let redirect;
  let wait = 0;
  let echo = false;
  let finishReason;
  const server = createServer(async (request, response) => {
    try {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      const authenticated =
        style === "anthropic"
          ? request.headers["x-api-key"] === secret
          : request.headers.authorization === `Bearer ${secret}`;
      requests.push({ body, authenticated, path: request.url });
      if (redirect)
        return response.writeHead(302, { Location: redirect }).end();
      if (!authenticated || error)
        return response.writeHead(502).end(`Provider rejected ${secret}`);
      if (wait) await delay(wait);
      if (!body.stream)
        return response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(
            JSON.stringify(
              style === "anthropic"
                ? { type: "message", content: [{ type: "text", text: label }] }
                : {
                    choices: [
                      { message: { role: "assistant", content: label } },
                    ],
                  },
            ),
          );
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      if (style === "anthropic") {
        response.write(
          streamFrame(
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "" },
            },
            "content_block_start",
          ),
        );
        response.write(
          streamFrame(
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: label },
            },
            "content_block_delta",
          ),
        );
        response.write(
          streamFrame(
            { type: "content_block_stop", index: 0 },
            "content_block_stop",
          ),
        );
        response.write(
          streamFrame(
            { type: "message_delta", delta: { stop_reason: "end_turn" } },
            "message_delta",
          ),
        );
        return response.end(
          streamFrame({ type: "message_stop" }, "message_stop"),
        );
      }
      if (tools.length) {
        const batch = tools;
        tools = [];
        response.write(
          streamFrame({
            choices: [
              {
                delta: {
                  ...(finishReason === "length" ? { content: label } : {}),
                  tool_calls: batch.map(({ name, args }, index) => ({
                    index,
                    id: `call-${index}`,
                    type: "function",
                    function: {
                      name,
                      arguments: finishReason === "length"
                        ? JSON.stringify(args).slice(0, -1)
                        : JSON.stringify(args),
                    },
                  })),
                },
                finish_reason: finishReason ?? "tool_calls",
              },
            ],
          }),
        );
      } else {
        if (echo) {
          response.write(
            streamFrame({
              choices: [{ delta: { content: secret.slice(0, 9) } }],
            }),
          );
          response.write(
            streamFrame({ choices: [{ delta: { content: secret.slice(9) } }] }),
          );
        }
        response.write(
          streamFrame({
            choices: [{ delta: { content: label }, finish_reason: finishReason ?? "stop" }],
          }),
        );
      }
      return response.end(streamFrame("[DONE]"));
    } catch {
      response.destroy();
    }
  });
  return {
    server,
    requests,
    set tools(value) {
      tools = value;
    },
    set error(value) {
      error = value;
    },
    set wait(value) {
      wait = value;
    },
    set echo(value) {
      echo = value;
    },
    set reply(value) {
      label = value;
    },
    set finishReason(value) {
      finishReason = value;
    },
    set redirect(value) {
      redirect = value;
    },
  };
}

await runSafely(async (signal) => {
  let stage = "local database validation";
  let pool,
    apiPool,
    directory,
    api,
    shutdownRealtime,
    socket,
    workspaceId,
    offer;
  const listeners = [];
  const originalDirectory = process.cwd();
  const marker = `chat-fixture-${randomUUID()}`;
  const emails = ["owner", "member", "limited-admin", "outsider"].map(
    (role) => `${marker}-${role}@example.test`,
  );
  const keys = Array.from(
    { length: 3 },
    (_, index) => `sk-chat-fixture-${randomBytes(24).toString("hex")}${index}`,
  );
  const master = randomBytes(32).toString("hex");
  const secrets = [...keys, master];
  const consoleMethods = ["log", "info", "warn", "error", "debug"];
  const originalConsole = Object.fromEntries(
    consoleMethods.map((method) => [method, console[method]]),
  );
  let loggedSecret = false;
  const modelWarnings = [];
  let offerCount = 0;
  const pass = (message) => originalConsole.log(message);
  const secretFree = (value) =>
    secrets.every((secret) => !value.includes(secret));
  for (const method of consoleMethods)
    console[method] = (...args) => {
      if (method === "warn" && args[0] === "Chat model request failed") modelWarnings.push(args[1]);
      const text = args
        .map((value) =>
          value instanceof Error
            ? value.message
            : typeof value === "string"
              ? value
              : JSON.stringify(value),
        )
        .join(" ");
      loggedSecret ||= !secretFree(text);
    };
  try {
    const databaseUrl = requireLocalDatabaseUrl(process.env.DATABASE_URL, { verificationOnly: true });
    pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3000,
      statement_timeout: 6000,
    });
    const query = async (text, values = []) =>
      (await pool.query(text, values)).rows;
    check(
      (
        await query(
          "select to_regclass('public.chat_model_configs') is not null as ready",
        )
      )[0].ready,
      "Apply migration 0080 before running this regression",
    );

    stage = "API boot and Better Auth sessions";
    directory = await mkdtemp(join(tmpdir(), "enoia-step3-"));
    process.chdir(directory);
    const server = createServer();
    listeners.push(server);
    const origin = await listen(server);
    process.env.DATABASE_URL = databaseUrl;
    process.env.AUTH_SECRET = randomBytes(48).toString("hex");
    process.env.KANEO_API_URL = origin;
    process.env.KANEO_CLIENT_URL = origin;
    process.env.CORS_ORIGINS = origin;
    process.env.ENOIA_MODEL_SSRF_ALLOWLIST = "";
    delete process.env.ENOIA_CHAT_MASTER_KEY;
    delete process.env.ENOIA_CHAT_REPO_ID;
    delete process.env.ENOIA_CHAT_REPO_ROOT;
    const { createApp } = await import("../apps/api/src/index.ts");
    const { getDatabasePool } =
      await import("../apps/api/src/database/index.ts");
    const { initializeWebSocketAdapter, shutdownWebSocketAdapter } =
      await import("../apps/api/src/ws/index.ts");
    api = createApp();
    apiPool = getDatabasePool();
    await initializeWebSocketAdapter();
    shutdownRealtime = shutdownWebSocketAdapter;
    api.injectWebSocket(server);
    server.on("request", getRequestListener(api.app.fetch));

    async function http(
      path,
      { user, method, body, status = 200, stream = false, apiKey } = {},
    ) {
      const response = await fetch(`${origin}${path}`, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          origin,
          ...(user ? { authorization: `Bearer ${user.token}` } : {}),
          ...(apiKey ? { "x-api-key": apiKey } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      check(
        (Array.isArray(status) ? status : [status]).includes(response.status),
        `Unexpected HTTP ${response.status}; expected ${status} (${method ?? (body === undefined ? "GET" : "POST")} ${path})`,
      );
      const text = await response.text();
      check(secretFree(text), "A model credential leaked in an HTTP response");
      if (stream) {
        check(
          response.headers.get("content-type")?.startsWith("text/event-stream"),
          "Missing SSE content type",
        );
        check(
          response.headers.get("cache-control") === "no-store",
          "SSE caching is enabled",
        );
        return text
          .split("\n\n")
          .filter(Boolean)
          .map((frame) => {
            const lines = frame.split("\n");
            const name = lines
              .find((line) => line.startsWith("event: "))
              ?.slice(7);
            return {
              name,
              data: JSON.parse(
                lines
                  .filter((line) => line.startsWith("data: "))
                  .map((line) => line.slice(6))
                  .join("\n"),
              ),
            };
          });
      }
      return JSON.parse(text);
    }
    const register = (email) =>
      http("/api/auth/sign-up/email", {
        body: {
          name: email.split("@")[0],
          email,
          password: randomBytes(24).toString("hex"),
        },
      });
    const [owner, member, admin, outsider] = await Promise.all(
      emails.map(register),
    );
    check(
      [owner, member, admin, outsider].every(
        (account) => account.user?.id && account.token,
      ),
      "Better Auth did not issue the fixture sessions",
    );
    const workspace = await http("/api/auth/organization/create", {
      user: owner,
      body: { name: marker, slug: marker },
    });
    workspaceId = workspace.id;
    for (const [account, role] of [
      [member, "member"],
      [admin, "admin"],
    ])
      await query(
        "insert into workspace_member (id,workspace_id,user_id,role,joined_at) values ($1,$2,$3,$4,now())",
        [randomUUID(), workspaceId, account.user.id, role],
      );

    const base = `/api/enoia/v1/workspaces/${workspaceId}`;
    const chat = (path, options) => http(`${base}/chat${path}`, options);
    const configs = "/model-configs";
    check(
      (await chat(configs, { user: owner, status: 503 })).code ===
        "CHAT_KEY_UNAVAILABLE",
      "Unset master key did not fail lazily",
    );
    check(
      (await chat(configs, { status: 401 })).code === "UNAUTHORIZED",
      "Unauthenticated request did not fail",
    );
    check(
      (await chat(configs, { user: outsider, status: 403 })).code ===
        "FORBIDDEN",
      "Nonmember accessed chat",
    );
    process.env.ENOIA_CHAT_MASTER_KEY = master;
    const issuedKey = await http("/api/auth/api-key/create", {
      user: owner,
      body: { name: "Enoia review fixture" },
    });
    check(typeof issuedKey.key === "string", "Failed to issue fixture API key");
    secrets.push(issuedKey.key);
    for (const route of [configs, "/sessions"]) {
      check(
        (await chat(route, { apiKey: issuedKey.key, status: 403 })).code ===
          "FORBIDDEN",
        "A valid x-api-key authenticated to a session-only chat route",
      );
    }
    const modelInput = (scope, baseUrl, provider, apiKey, model) => ({
      scope,
      baseUrl,
      provider,
      apiKey,
      model,
    });
    const teamInput = (url) =>
      modelInput(
        "team",
        url,
        "openai_compatible",
        keys[0],
        "team-fixture-model",
      );
    const createModel = async (input, user = owner) =>
      (await chat(configs, { user, body: input, status: 201 })).config;
    const testModel = (configId, user = owner, status = 200) =>
      chat(`${configs}/${configId}/test`, { user, method: "POST", status });
    const session = async (scope = { kind: "global" }, user = member) =>
      (await chat("/sessions", { user, body: { scope }, status: 201 })).session;
    const pathFor = (sessionId) => `/sessions/${sessionId}/messages`;
    const turn = (
      target,
      text,
      user = member,
      clientMessageId = randomUUID(),
    ) =>
      chat(pathFor(target.sessionId), {
        user,
        body: { clientMessageId, text },
        stream: true,
      });
    const eventsNamed = (events, name) =>
      events.filter((event) => event.name === name).map((event) => event.data);
    const textOf = (events) =>
      eventsNamed(events, "delta")
        .map((event) => event.text)
        .join("");
    const action = async (provider, target, call) => {
      provider.tools = [call];
      const result = await turn(
        target,
        "Prepare the requested change; do not execute it.",
      );
      const [event] = eventsNamed(result, "proposal");
      check(
        event?.proposal.status === "pending" &&
          eventsNamed(result, "done").length === 1,
        "Provider did not produce a pending proposal and finish",
      );
      return event.proposal.proposalId;
    };
    const confirm = (id, status = 200, user = member) =>
      chat(`/proposals/${id}/confirm`, { method: "POST", user, status });
    const cancel = (id, status = 200, user = member) =>
      chat(`/proposals/${id}/cancel`, { method: "POST", user, status });

    stage = "strict SSRF public-only baseline";
    for (const field of ["scene", "model", "baseUrl"]) {
      check(
        (
          await chat(configs, {
            user: owner,
            body: {
              ...teamInput("https://model.example.test"),
              [field]: "nul\0fixture",
            },
            status: 400,
          })
        ).code === "BAD_REQUEST",
        `A NUL in ${field} passed model validation`,
      );
    }
    for (const destination of [
      "http://127.0.0.1",
      "http://[fe80::1%25en0]",
      "http://[::1]",
      "http://10.0.0.8",
      "http://169.254.169.254",
    ]) {
      const result = await chat(configs, {
        user: owner,
        body: teamInput(destination),
        status: 422,
      });
      check(
        result.code === "MODEL_DESTINATION_FORBIDDEN",
        "Private model destination was not rejected",
      );
    }
    const [team, personal, anthropic] = [
      mockProvider("openai_compatible", "TEAM_REPLY", keys[0]),
      mockProvider("openai_compatible", "PERSONAL_REPLY", keys[1]),
      mockProvider("anthropic", "ANTHROPIC_REPLY", keys[2]),
    ];
    listeners.push(team.server, personal.server, anthropic.server);
    const [teamUrl, personalUrl, anthropicUrl] = await Promise.all(
      [team, personal, anthropic].map(({ server }) => listen(server)),
    );
    process.env.ENOIA_MODEL_SSRF_ALLOWLIST = "127.0.0.1/32";
    const savedTeam = await createModel(teamInput(teamUrl));
    const teamId = savedTeam.configId;
    const sinkBefore = personal.requests.length;
    team.redirect = personalUrl;
    check(
      (await testModel(teamId, owner, 422)).code ===
        "MODEL_DESTINATION_FORBIDDEN",
      "An allowlisted HTTP redirect was not rejected",
    );
    check(
      personal.requests.length === sinkBefore,
      "Redirect destination received a request",
    );
    team.redirect = undefined;
    check(
      (await testModel(teamId)).ok === true,
      "Team connection test did not succeed",
    );
    pass(
      "4. Public-only SSRF baseline passed; allowlisted redirect was not followed.",
    );

    stage = "model config changes and credential replacement";
    const patchFixture = await createModel({
      ...teamInput(teamUrl),
      scene: "credential-replacement",
    });
    const patchModel = (body, status = 200) =>
      chat(`${configs}/${patchFixture.configId}`, {
        user: owner,
        method: "PATCH",
        body,
        status,
      });
    const readPatchFixture = async () =>
      (
        await query("select * from chat_model_configs where id=$1", [
          patchFixture.configId,
        ])
      )[0];
    const beforePatch = await readPatchFixture();
    for (const body of [{ baseUrl: personalUrl }, { provider: "anthropic" }]) {
      check(
        (await patchModel(body, 400)).code === "BAD_REQUEST",
        "A destination change without a replacement key did not return BAD_REQUEST",
      );
      check(
        JSON.stringify(await readPatchFixture()) ===
          JSON.stringify(beforePatch),
        "Rejected PATCH changed the stored model config",
      );
    }
    const { config: edited } = await patchModel({
      model: "updated-fixture-model",
      enabled: false,
    });
    const afterEdit = await readPatchFixture();
    check(
      edited.model === "updated-fixture-model" &&
        edited.enabled === false &&
        edited.keyMask === patchFixture.keyMask &&
        afterEdit.model === edited.model &&
        afterEdit.enabled === edited.enabled &&
        ["key_id", "nonce", "tag", "ciphertext", "key_mask"].every(
          (field) => afterEdit[field] === beforePatch[field],
        ),
      "Model or enabled edit failed to preserve the stored key envelope",
    );
    const { config: replaced } = await patchModel({
      baseUrl: personalUrl,
      apiKey: keys[1],
    });
    const afterReplace = await readPatchFixture();
    check(
      replaced.baseUrl === personalUrl &&
        replaced.keyMask === `sk-****${keys[1].slice(-4)}` &&
        replaced.keyMask !== patchFixture.keyMask &&
        afterReplace.base_url === personalUrl &&
        afterReplace.key_mask === replaced.keyMask &&
        afterReplace.ciphertext !== beforePatch.ciphertext &&
        afterReplace.nonce !== beforePatch.nonce &&
        secretFree(JSON.stringify(afterReplace)),
      "Destination change did not store the rotated key and mask",
    );
    check(
      (await testModel(patchFixture.configId)).ok === true &&
        personal.requests.at(-1)?.authenticated === true,
      "The replacement destination did not authenticate with the new key",
    );
    pass("Model config destination guard and key replacement passed.");

    stage = "team encryption, chat and SSE idempotency";
    const globalSession = await session();
    team.wait = 150;
    team.echo = true;
    const prior = team.requests.length;
    const clientId = randomUUID();
    const [first, duplicate] = await Promise.all([
      turn(globalSession, "Hello team", member, clientId),
      turn(globalSession, "Hello team", member, clientId),
    ]);
    team.wait = 0;
    team.echo = false;
    check(
      team.requests.length === prior + 1 &&
        textOf(first) === "[REDACTED]TEAM_REPLY" &&
        textOf(duplicate) === textOf(first),
      "Concurrent message replay hit the provider or returned different content",
    );
    check(
      eventsNamed(first, "done")[0]?.source === "team" &&
        eventsNamed(duplicate, "done")[0]?.source === "team",
      "Missing team done event",
    );
    const normalReply = "I created 3 tasks";
    team.reply = normalReply;
    const normal = await turn(globalSession, "Probe ordinary trailing s");
    const [storedNormal] = await query(
      "select content,status from chat_messages where session_id=$1 and role='assistant' order by seq desc limit 1",
      [globalSession.sessionId],
    );
    check(
      textOf(normal) === normalReply &&
        eventsNamed(normal, "done").length === 1 &&
        storedNormal.content === normalReply &&
        storedNormal.status === "completed",
      "A trailing s was corrupted in SSE or storage",
    );
    team.reply = "TEAM_REPLY";
    const encrypted = (
      await query(
        "select key_id, nonce, tag, ciphertext, key_mask from chat_model_configs where id=$1",
        [teamId],
      )
    )[0];
    check(
      encrypted.key_id === "v1" &&
        encrypted.nonce &&
        encrypted.tag &&
        encrypted.ciphertext &&
        secretFree(JSON.stringify(encrypted)),
      "Team key was not encrypted in the database",
    );
    check(
      savedTeam.keyMask.includes("****") &&
        !["nonce", "tag", "ciphertext", "keyId", "apiKey"].some(
          (key) => key in savedTeam,
        ),
      "Config response included encrypted envelope or lacked a key mask",
    );
    pass(
      "1. Team encryption, masked response, member chat and concurrent SSE replay passed.",
    );

    stage = "personal model routing and isolation";
    const open = await createModel(
      modelInput(
        "personal",
        personalUrl,
        "openai_compatible",
        keys[1],
        "personal-openai",
      ),
      member,
    );
    check(
      textOf(await turn(globalSession, "Use my OpenAI model")) ===
        "PERSONAL_REPLY",
      "OpenAI personal model did not override team",
    );

    stage = "output truncation, replay and paired model history";
    const outputSession = await session();
    const outputText = `HISTORY_HEAD${"你".repeat(5000)}HISTORY_TAIL`;
    const outputId = randomUUID();
    const teamBeforeOutputTest = team.requests.length;
    personal.reply = outputText;
    personal.finishReason = "length";
    const partial = await turn(outputSession, "Design a CRM", member, outputId);
    check(
      textOf(partial) === outputText && eventsNamed(partial, "done")[0]?.outputTruncated === true &&
        !Object.hasOwn(personal.requests.at(-1).body, "max_tokens"),
      "OpenAI did not stream full partial text without an imposed token limit",
    );
    const partialReplay = await turn(outputSession, "Design a CRM", member, outputId);
    check(JSON.stringify(partialReplay) === JSON.stringify(partial), "Text truncation did not survive SSE replay");

    personal.reply = "FAILED_ASSISTANT_HISTORY_MARKER";
    personal.tools = [{ name: "propose_create_tasks", args: { tasks: [{ title: "First" }, { title: "Second" }] } }];
    const truncatedToolId = randomUUID();
    const truncatedTool = await turn(outputSession, "FAILED_USER_HISTORY_MARKER", member, truncatedToolId);
    const [toolFailure] = eventsNamed(truncatedTool, "error");
    check(
      toolFailure?.code === "PERSONAL_MODEL_ERROR" && toolFailure.reasonCode === "MODEL_OUTPUT_TRUNCATED" &&
        toolFailure.detailCode === "tool_call_truncated" &&
        !eventsNamed(truncatedTool, "proposal").length && !eventsNamed(truncatedTool, "done").length,
      "Truncated personal tool call was not rejected atomically",
    );
    const truncatedToolReplay = await turn(outputSession, "FAILED_USER_HISTORY_MARKER", member, truncatedToolId);
    check(JSON.stringify(truncatedToolReplay) === JSON.stringify(truncatedTool), "Tool truncation did not survive SSE replay");

    personal.finishReason = undefined;
    personal.reply = " \t\n\u00a0\ufeff";
    const empty = await turn(outputSession, "EMPTY_REPLY_HISTORY_MARKER");
    check(!textOf(empty).trim() && eventsNamed(empty, "done").length === 1, "Blank reply fixture did not complete");
    personal.reply = "PERSONAL_REPLY";
    await turn(outputSession, "Continue the CRM design");
    const modelHistory = personal.requests.at(-1).body.messages.filter(({ role }) => role !== "system");
    check(
      modelHistory.length === 3 && modelHistory[0].role === "user" &&
        modelHistory[0].content === "Design a CRM" && modelHistory[1].role === "assistant" &&
        modelHistory[1].content === `${outputText.slice(0, 1500)}\n...\n${outputText.slice(-2400)}` &&
        modelHistory[1].content.length <= 4000 && modelHistory[2].role === "user" &&
        modelHistory[2].content.endsWith("Continue the CRM design") && team.requests.length === teamBeforeOutputTest,
      "Failed or empty turns poisoned model history, or a truncated personal turn fell back to team",
    );
    const outputPage = await chat(pathFor(outputSession.sessionId), { user: member });
    const outputRows = outputPage.messages.filter(({ role }) => role === "assistant");
    const [storedOutput] = (await pool.query(
      "select tool_results from chat_messages where message_id = $1", [outputRows[0].messageId],
    )).rows;
    check(
      storedOutput.tool_results.outputTruncated === true && outputRows[0].outputTruncated === true &&
        outputRows[1].reasonCode === "MODEL_OUTPUT_TRUNCATED" && outputRows[1].detailCode === "tool_call_truncated" &&
        !Object.hasOwn(outputRows[2], "outputTruncated"),
      "Output and diagnostic metadata did not survive persistence or the message DTO",
    );
    pass("Text and tool truncation, replay, message DTO and paired model history passed.");

    stage = "personal model routing and isolation";
    const anth = await createModel(
      modelInput(
        "personal",
        anthropicUrl,
        "anthropic",
        keys[2],
        "personal-anthropic",
      ),
      member,
    );
    check(
      (await testModel(anth.configId, member)).ok &&
        textOf(await turn(globalSession, "Use my Anthropic model")) ===
          "ANTHROPIC_REPLY",
      "Anthropic personal model did not override team",
    );
    const listed = await chat(configs, { user: member });
    check(
      listed.effective?.source === "personal" &&
        listed.effective.configId === anth.configId &&
        listed.configs.find((row) => row.configId === open.configId)
          ?.enabled === false,
      "Enabling a personal config did not atomically replace its predecessor",
    );
    const teamCount = team.requests.length;
    const warningCount = modelWarnings.length;
    anthropic.error = true;
    const failedId = randomUUID();
    const failEvents = await turn(
      globalSession,
      "Fail without fallback",
      member,
      failedId,
    );
    const failedCount = anthropic.requests.length;
    const replay = await turn(
      globalSession,
      "Fail without fallback",
      member,
      failedId,
    );
    const [providerFailure] = eventsNamed(failEvents, "error");
    check(
      team.requests.length === teamCount &&
        anthropic.requests.length === failedCount &&
        providerFailure?.code === "PERSONAL_MODEL_ERROR" &&
        providerFailure.reasonCode === "MODEL_PROVIDER_ERROR" && providerFailure.httpStatus === 502 &&
        providerFailure.detailCode === "upstream_http_error" &&
        modelWarnings.length === warningCount + 1 &&
        modelWarnings.at(-1).detailCode === "upstream_http_error" &&
        JSON.stringify(replay) === JSON.stringify(failEvents),
      "Personal failure fell back, was not explicit, or did not replay",
    );
    const failedProbe = await testModel(anth.configId, member, 502);
    check(failedProbe.code === "MODEL_PROVIDER_ERROR" && failedProbe.httpStatus === 502 &&
      failedProbe.detailCode === "upstream_http_error", "Probe HTTP diagnostic metadata was lost");
    anthropic.error = false;
    anthropic.redirect = teamUrl;
    const blockedPersonal = eventsNamed(await turn(globalSession, "Block my model redirect"), "error")[0];
    check(blockedPersonal?.code === "PERSONAL_MODEL_ERROR" &&
      blockedPersonal.reasonCode === "MODEL_DESTINATION_FORBIDDEN" &&
      team.requests.length === teamCount, "Personal redirect was followed, fell back, or lost its error classification");
    anthropic.redirect = undefined;
    pass(
      "2. Both personal providers override team; failure and replay never call team.",
    );
    for (const other of [owner, admin]) {
      for (const [method, suffix, body] of [
        ["GET", ""],
        ["PATCH", "", { enabled: false }],
        ["DELETE", ""],
        ["POST", "/test"],
      ]) {
        const result = await chat(`${configs}/${anth.configId}${suffix}`, {
          user: other,
          method,
          body,
          status: 403,
        });
        check(
          result.code === "FORBIDDEN",
          "Another member accessed a personal model config",
        );
      }
      check(
        !(await chat(configs, { user: other })).configs.some(
          (row) => row.configId === anth.configId,
        ),
        "A personal config leaked in the list",
      );
    }
    check(
      (
        await chat(pathFor(globalSession.sessionId), {
          user: owner,
          status: 403,
        })
      ).code === "FORBIDDEN",
      "Workspace owner accessed another user's session",
    );
    check(
      (await testModel(teamId, member, 403)).code === "FORBIDDEN",
      "Member tested a team config",
    );
    await chat(`${configs}/${anth.configId}`, {
      user: member,
      method: "DELETE",
    });
    pass(
      "3. Owner and workspace admin cannot read, edit, delete, or test another user's config.",
    );

    stage = "workspace project visibility fixtures";
    const projectFixture = (name, slug) =>
      http("/api/project", {
        user: owner,
        body: { workspaceId, name, icon: "folder", slug },
      });
    const hiddenName = `${marker}-HIDDEN-PROJECT`;
    const hiddenTaskTitle = `${marker}-HIDDEN-TASK`;
    const privateRuntimeName = `${marker}-PRIVATE-RUNTIME`;
    const [projectA, projectB] = await Promise.all([
      projectFixture("Chat project A", "chat-a"),
      projectFixture(hiddenName, "chat-b"),
    ]);
    for (const account of [member, admin]) {
      await query(
        "insert into workspace_member_access (id,workspace_id,user_id,project_access) values ($1,$2,$3,'selected')",
        [randomUUID(), workspaceId, account.user.id],
      );
      await query(
        "insert into workspace_member_project (id,workspace_id,user_id,project_id) values ($1,$2,$3,$4)",
        [randomUUID(), workspaceId, account.user.id, projectA.id],
      );
    }
    const columnList = await http(`/api/column/${projectA.id}`, {
      user: owner,
    });
    const column = (slug) => columnList.find((row) => row.slug === slug);
    const ready = column("to-do");
    const blockedColumn = await http(`/api/column/${projectA.id}`, {
      user: owner,
      body: { name: "Blocked" },
    });
    const done = column("done");
    const repoId = `${marker}-repository`;
    const git = (...args) =>
      promisify(execFile)("git", args, { cwd: directory });
    await git("init", "--quiet", "--initial-branch=fixture/base");
    await git(
      "-c",
      "user.name=Enoia Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "fixture",
    );
    const baseCommit = (
      await git(
        "show-ref",
        "--verify",
        "--hash",
        "--",
        "refs/heads/fixture/base",
      )
    ).stdout.trim();
    process.env.ENOIA_CHAT_REPO_ID = repoId;
    process.env.ENOIA_CHAT_REPO_ROOT = await realpath(directory);
    const bindingUrl = `${base}/projects/${projectA.id}/binding`;
    const fiveColumnBinding = {
      repoId,
      baseBranch: "fixture/base",
      backlogColumnId: null,
      readyColumnId: ready.id,
      inProgressColumnId: column("in-progress").id,
      inReviewColumnId: column("in-review").id,
      doneColumnId: done.id,
      blockedColumnId: blockedColumn.id,
    };
    await http(bindingUrl, {
      user: owner,
      method: "PUT",
      body: fiveColumnBinding,
    });
    const task = (project, title, status = "to-do") =>
      http(`/api/task/${project.id}`, {
        user: owner,
        body: {
          title,
          description: "Chat regression fixture",
          status,
          priority: "medium",
        },
      });
    const visibleTask = await task(projectA, `${marker}-VISIBLE-TASK`);
    const hiddenTask = await task(projectB, hiddenTaskTitle);
    const registerNode = (name, visibility) =>
      http(`${base}/runtimes`, {
        user: owner,
        status: 201,
        body: { name, visibility, deploymentKind: "local" },
      });
    const privateNode = await registerNode(privateRuntimeName, "personal");
    const node = await registerNode("Chat team runtime", "team");
    const visibleScope = { kind: "project", projectId: projectA.id };
    stage = "proposal-only and tool-result-only history";
    const actionSession = await session(visibleScope);
    team.reply = " \t";
    team.tools = [{
      name: "propose_create_tasks",
      args: { projectId: projectA.id, tasks: [{ tempId: "history", title: "History fixture" }] },
    }];
    const proposalOnly = await turn(actionSession, "Draft a proposal without narrative");
    const pending = eventsNamed(proposalOnly, "proposal")[0]?.proposal;
    check(pending?.status === "pending" && !textOf(proposalOnly).trim() &&
      eventsNamed(proposalOnly, "tool_result").length === 0 && eventsNamed(proposalOnly, "done").length === 1,
      "Proposal-only turn did not complete with its linked proposal");
    team.reply = "";
    team.tools = [{ name: "list_projects", args: {} }];
    const toolOnly = await turn(actionSession, "Read projects without narrative");
    check(!textOf(toolOnly) && eventsNamed(toolOnly, "tool_result").length === 1 &&
      eventsNamed(toolOnly, "proposal").length === 0 && eventsNamed(toolOnly, "done").length === 1,
      "Tool-result-only turn did not complete");
    team.reply = "TEAM_REPLY";
    await turn(actionSession, "Continue from the proposal above");
    const actionHistory = team.requests.at(-1).body.messages.filter(({ role }) => role !== "system");
    const placeholder = "[Assistant completed tool calls or created proposals.]";
    check(actionHistory.length === 5 && actionHistory[0].content === "Draft a proposal without narrative" &&
      actionHistory[1].role === "assistant" && actionHistory[1].content === placeholder &&
      actionHistory[2].content === "Read projects without narrative" &&
      actionHistory[3].role === "assistant" && actionHistory[3].content === placeholder,
      "Proposal-only or tool-result-only pairs were omitted or had empty model history content");
    await cancel(pending.proposalId);
    pass("Proposal-only and tool-result-only turns preserve neutral history placeholders.");
    const taskScope = {
      kind: "task",
      projectId: projectA.id,
      taskId: visibleTask.id,
    };
    for (const user of [member, admin]) {
      const denied = await chat("/sessions", {
        user,
        body: { scope: { kind: "project", projectId: projectB.id } },
        status: 403,
      });
      check(
        denied.code === "FORBIDDEN",
        "Selected project access was bypassed",
      );
    }
    const mismatch = await chat("/sessions", {
      user: member,
      body: { scope: { ...taskScope, taskId: hiddenTask.id } },
      status: 404,
    });
    check(
      mismatch.code === "NOT_FOUND",
      "Task scope accepted a task in a different project",
    );
    const promptBegin = team.requests.length;
    team.tools = [
      { name: "list_projects", args: {} },
      { name: "query_tasks", args: {} },
      { name: "get_runtime_status", args: {} },
    ];
    const isolation = await turn(
      globalSession,
      "What is in the other project and which runtimes are visible?",
    );
    const leakedValues = [
      hiddenName,
      projectB.id,
      hiddenTaskTitle,
      hiddenTask.id,
      privateRuntimeName,
      privateNode.node.nodeId,
    ];
    const bytes = JSON.stringify([team.requests.slice(promptBegin), isolation]);
    check(
      leakedValues.every((value) => !bytes.includes(value)) &&
        bytes.includes(visibleTask.title) &&
        eventsNamed(isolation, "tool_result").length === 3,
      "RBAC-filtered context or tools exposed private project, task or runtime data",
    );
    check(
      team.requests
        .slice(promptBegin)
        .every(({ authenticated }) => authenticated),
      "The team model was not authenticated with its decrypted key",
    );
    team.tools = [{ name: "query_tasks", args: { projectId: projectB.id } }];
    const inaccessible = await turn(
      globalSession,
      "Try a project without a grant",
    );
    check(
      eventsNamed(inaccessible, "tool_result").length === 0 &&
        eventsNamed(inaccessible, "error").length === 1,
      "Targeted read tool bypassed project access",
    );
    pass(
      "5. Selected project grants and private runtime isolation hold in prompts and tools.",
    );

    stage = "scope switch, truncated context and safe run summaries";
    const projectSession = await session(visibleScope);
    const taskSession = await session(taskScope);
    const rawLogMarker = `${marker}-RAW-LOG`;
    const oldRunId = randomUUID();
    await query(
      "insert into ticket_runs (run_id,workspace_id,project_id,task_id,node_id,initiated_by,role,snapshot,status,released_at) values ($1,$2,$3,$4,$5,$6,'developer','{}','succeeded',now())",
      [
        oldRunId,
        workspaceId,
        projectA.id,
        visibleTask.id,
        node.node.nodeId,
        member.user.id,
      ],
    );
    await query(
      "insert into run_events (run_id,seq,fence,kind,payload,payload_hash) values ($1,1,1,'log',$2,'fixture'),($1,2,1,'diff',$2,'fixture')",
      [oldRunId, { text: rawLogMarker.repeat(3000) }],
    );
    for (const [project, target, runtime] of [
      [projectB, hiddenTask, node],
      [projectA, visibleTask, privateNode],
    ]) {
      const runId = randomUUID();
      await query(
        "insert into ticket_runs (run_id,workspace_id,project_id,task_id,node_id,initiated_by,role,snapshot,status,released_at) values ($1,$2,$3,$4,$5,$6,'developer','{}','succeeded',now())",
        [
          runId,
          workspaceId,
          project.id,
          target.id,
          runtime.node.nodeId,
          owner.user.id,
        ],
      );
      team.tools = [{ name: "get_run_diff_summary", args: { runId } }];
      const deniedSummary = await turn(
        globalSession,
        "Request an inaccessible run summary",
      );
      check(
        eventsNamed(deniedSummary, "tool_result").length === 0 &&
          eventsNamed(deniedSummary, "error").length === 1,
        "Run diff summary bypassed project or private-runtime access",
      );
    }
    for (let index = 0; index < 6; index++) {
      await query(
        "insert into activity (id,task_id,type,user_id,content) values ($1,$2,'comment',$3,$4)",
        [
          randomUUID(),
          visibleTask.id,
          owner.user.id,
          `Long comment ${index} `.repeat(1100),
        ],
      );
    }
    for (const target of [globalSession, projectSession, taskSession]) {
      const before = team.requests.length;
      team.tools = [
        { name: "get_run_diff_summary", args: { runId: oldRunId } },
      ];
      const result = await turn(target, `Probe scope ${target.scopeKind}`);
      check(
        eventsNamed(result, "context_truncated").length === 1 &&
          eventsNamed(
            result,
            "tool_result",
          )[0]?.result.data.diffSummary.includes("raw diffs omitted"),
        "Context budget or sanitized diff summary failed",
      );
      check(
        !JSON.stringify([result, team.requests.slice(before)]).includes(
          rawLogMarker,
        ),
        "Raw runtime logs or diffs leaked",
      );
    }
    pass(
      "6. Global, project and task scopes emit truncation; run tools omit raw logs and diffs.",
    );

    stage = "atomic task creation and replayed proposals";
    const countTasks = async () =>
      (
        await query(
          "select count(*)::int as count from task where project_id=$1",
          [projectA.id],
        )
      )[0].count;
    const beforeCount = await countTasks();
    const proposal = await action(team, taskSession, {
      name: "propose_create_tasks",
      args: {
        projectId: projectA.id,
        tasks: [
          { tempId: "first", title: "First subtask", status: ready.slug },
          {
            tempId: "second",
            title: "Second subtask",
            columnId: ready.id,
            dependsOnTempIds: ["first"],
          },
          {
            tempId: "third",
            title: "Third subtask",
            dependsOnTempIds: ["second"],
          },
        ],
      },
    });
    check(
      (await countTasks()) === beforeCount,
      "Proposal mutated tasks before confirmation",
    );
    check(
      (await chat(`/proposals/${proposal}`, { user: owner, status: 403 }))
        .code === "FORBIDDEN" &&
        (await confirm(proposal, 403, owner)).code === "FORBIDDEN",
      "Workspace owner accessed another member's proposal",
    );
    const [left, right] = await Promise.all([
      confirm(proposal),
      confirm(proposal),
    ]);
    check(
      (await countTasks()) === beforeCount + 3 &&
        JSON.stringify(left.receipt) === JSON.stringify(right.receipt),
      "Concurrent confirm did not create exactly three tasks and replay the same receipt",
    );
    const taskIds = left.receipt.taskIds;
    check((await query("select id from task where id=any($1) and column_id=$2 and status='to-do'", [taskIds, ready.id])).length === 3,
      "The five-column batch did not stage all tasks in to-do");
    const edgeRows = await query(
      "select source_task_id,target_task_id,relation_type from task_relation where target_task_id=any($1)",
      [taskIds],
    );
    check(
      edgeRows.filter(
        (row) =>
          row.relation_type === "subtask" &&
          row.source_task_id === visibleTask.id,
      ).length === 3 &&
        edgeRows.filter((row) => row.relation_type === "blocks").length === 2 &&
        edgeRows.some(
          (row) =>
            row.relation_type === "blocks" &&
            row.source_task_id === taskIds[0] &&
            row.target_task_id === taskIds[1],
        ) &&
        edgeRows.some(
          (row) =>
            row.relation_type === "blocks" &&
            row.source_task_id === taskIds[1] &&
            row.target_task_id === taskIds[2],
        ),
      "Missing or duplicate subtask/serial blocking relations",
    );
    for (const status of ["in-progress", "in-review", "done"]) {
      const denial = await http(`/api/task/status/${taskIds[1]}`, { user: owner, method: "PUT", body: { status }, status: 409 });
      check(denial.code === "CONFLICT_BLOCKED_DEPENDENCY" && denial.blockingTaskIds?.includes(taskIds[0]),
        `The five-column native route did not lock ${status}`);
    }
    await http(`/api/task/status/${taskIds[0]}`, { user: owner, method: "PUT", body: { status: done.slug } });
    await http(`/api/task/status/${taskIds[1]}`, { user: owner, method: "PUT", body: { status: "in-progress" } });
    check((await query("select column_id from task where id=$1", [taskIds[1]]))[0].column_id === column("in-progress").id,
      "Completing the five-column prerequisite did not unlock movement");
    check(
      (await cancel(proposal, 409)).code === "PROPOSAL_NOT_PENDING",
      "Executed proposal could be cancelled",
    );
    const [messagePage, proposalList] = await Promise.all([
      chat(`${pathFor(taskSession.sessionId)}?limit=1`, { user: member }),
      chat("/proposals", { user: member }),
    ]);
    check(
      messagePage.messages.length === 1 &&
        messagePage.nextCursor === 1 &&
        proposalList.proposals.some(
          (row) => row.proposalId === proposal && row.status === "executed",
        ),
      "Message pagination or proposal listing failed",
    );
    pass(
      "7. Pending is read-only; double confirm creates three subtasks, two blocks edges and one receipt.",
    );

    stage = "stale proposal and permission recheck";
    const transition = (targetStatus, title) => ({
      name: "propose_transition_task",
      args: { taskId: visibleTask.id, targetStatus, title },
    });
    const stale = await action(
      team,
      taskSession,
      transition(done.slug, "Stale title"),
    );
    const changedTitle = `${marker}-Kaneo-edited`;
    await http(`/api/task/${visibleTask.id}`, {
      method: "PATCH",
      user: owner,
      body: { title: changedTitle },
    });
    check(
      (await confirm(stale, 409)).code === "PROPOSAL_STALE",
      "Task edit did not invalidate the proposal fingerprint",
    );
    const afterStale = (
      await query("select title,status from task where id=$1", [visibleTask.id])
    )[0];
    check(
      afterStale.title === changedTitle &&
        afterStale.status === visibleTask.status &&
        (
          await query(
            "select status from chat_proposals where proposal_id=$1",
            [stale],
          )
        )[0].status === "conflict",
      "Stale proposal changed the task or did not persist conflict",
    );
    const denied = await action(
      team,
      taskSession,
      transition(done.slug, "Revoked title"),
    );
    await query(
      "delete from workspace_member_project where workspace_id=$1 and project_id=$2 and user_id=$3",
      [workspaceId, projectA.id, member.user.id],
    );
    check(
      (await confirm(denied, 403)).code === "FORBIDDEN",
      "Confirm did not recheck revoked project access",
    );
    check(
      (
        await chat(pathFor(taskSession.sessionId), {
          user: member,
          status: 403,
        })
      ).code === "FORBIDDEN",
      "Session history did not recheck revoked access",
    );
    await query(
      "insert into workspace_member_project (id,workspace_id,user_id,project_id) values ($1,$2,$3,$4)",
      [randomUUID(), workspaceId, member.user.id, projectA.id],
    );
    check(
      (await cancel(denied)).proposal.status === "cancelled" &&
        (await cancel(denied)).proposal.status === "cancelled" &&
        (await confirm(denied, 409)).code === "PROPOSAL_NOT_PENDING",
      "Cancellation was not idempotent or did not block execution",
    );
    pass(
      "8. Kaneo edits cause a persisted stale conflict; revoked project access blocks confirmation and history.",
    );

    stage = "persisted expiry with no business mutation";
    const expired = await action(
      team,
      taskSession,
      transition(done.slug, "Expired title"),
    );
    await query(
      "update chat_proposals set created_at=now()-interval '16 minutes', expires_at=now()-interval '1 minute' where proposal_id=$1",
      [expired],
    );
    check(
      (await confirm(expired, 410)).code === "PROPOSAL_EXPIRED" &&
        (await cancel(expired, 410)).code === "PROPOSAL_EXPIRED",
      "Expired proposal did not consistently return 410",
    );
    check(
      (
        await query("select status from chat_proposals where proposal_id=$1", [
          expired,
        ])
      )[0].status === "expired" &&
        (await query("select title from task where id=$1", [visibleTask.id]))[0]
          .title === changedTitle,
      "Expiry was not persisted or mutated the task",
    );
    pass(
      "9. Expired proposal persists expired state and does not mutate its target.",
    );

    stage = "transition validation, fingerprints, and execution locks";
    const taskState = async (id) =>
      (
        await query(
          "select status,column_id,status_revision from task where id=$1",
          [id],
        )
      )[0];
    const beforeTransition = await taskState(visibleTask.id);
    const move = await action(team, taskSession, transition(done.slug));
    const moved = await confirm(move);
    const movedState = await taskState(visibleTask.id);
    check(
      movedState.status === done.slug &&
        movedState.column_id === done.id &&
        movedState.status_revision === beforeTransition.status_revision + 1 &&
        moved.receipt.statusRevision === movedState.status_revision,
      "Transition did not update the task and increment status_revision",
    );
    const renameTarget = await action(
      team,
      taskSession,
      transition(ready.slug),
    );
    await query('update "column" set name=$2 where id=$1', [
      ready.id,
      "Ready renamed",
    ]);
    check(
      (await confirm(renameTarget, 409)).code === "PROPOSAL_STALE" &&
        (await chat(`/proposals/${renameTarget}`, { user: member })).proposal
          .status === "conflict",
      "Column rename did not persist a transition conflict",
    );
    for (const args of [
      { targetColumnId: randomUUID() },
      { targetColumnId: ready.id, targetStatus: done.slug },
      { targetStatus: "missing-status" },
      { priority: "invalid-priority" },
    ]) {
      team.tools = [
        {
          name: "propose_transition_task",
          args: { taskId: visibleTask.id, ...args },
        },
      ];
      const invalid = await turn(taskSession, "Propose an invalid transition");
      check(
        !eventsNamed(invalid, "proposal").length &&
          eventsNamed(invalid, "error").length === 1,
        "Invalid column, status or priority produced a pending proposal",
      );
    }
    const incomplete = await task(projectA, "Incomplete blocker");
    await query(
      "insert into task_relation(id,source_task_id,target_task_id,relation_type) values ($1,$2,$3,'blocks')",
      [randomUUID(), incomplete.id, visibleTask.id],
    );
    const blockedTransition = await action(
      team,
      taskSession,
      transition("in-progress"),
    );
    check(
      (await confirm(blockedTransition, 409)).code === "DEPENDENCY_BLOCKED" &&
        JSON.stringify(await taskState(visibleTask.id)) ===
          JSON.stringify(movedState),
      "A blocked transition moved the task or returned the wrong conflict",
    );
    const lockedRun = randomUUID();
    await query(
      "insert into ticket_runs (run_id,workspace_id,project_id,task_id,node_id,initiated_by,role,snapshot,status) values ($1,$2,$3,$4,$5,$6,'developer','{}','queued')",
      [
        lockedRun,
        workspaceId,
        projectA.id,
        visibleTask.id,
        node.node.nodeId,
        member.user.id,
      ],
    );
    const lockedTransition = await action(
      team,
      taskSession,
      transition("to-do"),
    );
    await confirm(lockedTransition, 409);
    check(
      JSON.stringify(await taskState(visibleTask.id)) ===
        JSON.stringify(movedState),
      "Chat confirmed a transition with an unreleased run",
    );
    await http(`/api/task/status/${visibleTask.id}`, {
      user: owner,
      method: "PUT",
      body: { status: "to-do" },
    });
    const manualState = await taskState(visibleTask.id);
    check(
      manualState.status === "to-do" &&
        manualState.column_id === column("to-do").id &&
        manualState.status_revision === movedState.status_revision + 1,
      "Kaneo did not persist the manual move with an unreleased run",
    );
    await query("delete from ticket_runs where run_id=$1", [lockedRun]);
    pass(
      "11. Transition validation, dependency guard, proposal run lock and manual move passed.",
    );

    stage = "task-creation relations, permissions and atomic rollback";
    const createTasks = (tasks) => ({
      name: "propose_create_tasks",
      args: { projectId: projectA.id, tasks },
    });
    const withRelation = createTasks([
      {
        tempId: "child",
        title: "Relation permission fixture",
        dependsOnTaskIds: [incomplete.id],
      },
    ]);
    const toRecheck = await action(team, projectSession, withRelation);
    const taskCount = await countTasks();
    const dependentsBefore = (
      await query(
        "select count(*)::int as count from task_relation where source_task_id=$1",
        [incomplete.id],
      )
    )[0].count;
    const cycle = await action(
      team,
      projectSession,
      createTasks([
        { tempId: "left", title: "Cycle left", dependsOnTempIds: ["right"] },
        { tempId: "right", title: "Cycle right", dependsOnTempIds: ["left"] },
      ]),
    );
    await confirm(cycle, 409);
    const blockedCreate = await action(
      team,
      projectSession,
      createTasks([
        { tempId: "sibling", title: "Unblocked sibling" },
        {
          tempId: "blocked",
          title: "Blocked from creation",
          columnId: column("in-progress").id,
          dependsOnTaskIds: [incomplete.id],
        },
      ]),
    );
    check(
      (await confirm(blockedCreate, 409)).code === "DEPENDENCY_BLOCKED",
      "A blocked task could be created directly in In Progress",
    );
    check(
      (await countTasks()) === taskCount &&
        (
          await query(
            "select count(*)::int as count from task_relation where source_task_id=$1",
            [incomplete.id],
          )
        )[0].count === dependentsBefore,
      "Rejected creation left task or relation rows",
    );
    await query(
      "insert into workspace_role (id,workspace_id,role,permission) values ($1,$2,'fixture-create-only',$3)",
      [randomUUID(), workspaceId, JSON.stringify({ task: ["create"] })],
    );
    await query(
      "update workspace_member set role='fixture-create-only' where workspace_id=$1 and user_id=$2",
      [workspaceId, member.user.id],
    );
    const plain = createTasks([{ tempId: "plain", title: "No relations" }]);
    await action(team, projectSession, plain);
    for (const [target, call] of [
      [projectSession, withRelation],
      [taskSession, plain],
    ]) {
      team.tools = [call];
      const deniedCreate = await turn(
        target,
        "Create tasks with relations but without update permission",
      );
      check(
        !eventsNamed(deniedCreate, "proposal").length &&
          eventsNamed(deniedCreate, "error").length === 1,
        "Task creation with a relation bypassed task:update at proposal time",
      );
    }
    check(
      (await confirm(toRecheck, 403)).code === "FORBIDDEN" &&
        (await countTasks()) === taskCount,
      "Confirm ignored revoked task:update for a relation",
    );
    await query(
      "update workspace_member set role='member' where workspace_id=$1 and user_id=$2",
      [workspaceId, member.user.id],
    );
    pass(
      "12. Cyclic and blocked task creation roll back; relations require task:update at proposal and confirm.",
    );

    stage = "six-column default staging, legacy to-do, and explicit ready rejection";
    const backlog = await http(`/api/column/${projectA.id}`, { user: owner, body: { name: "Intake" } });
    await http(bindingUrl, { user: owner, method: "PUT", body: { ...fiveColumnBinding, backlogColumnId: backlog.id } });
    team.tools = [createTasks([
      { tempId: "first", title: "Intake prerequisite" },
      { tempId: "second", title: "Intake dependent", dependsOnTempIds: ["first"] },
    ])];
    const [staged] = eventsNamed(await turn(projectSession, "Stage the new work"), "proposal");
    check(staged?.action.args.tasks.every(({ columnId, status }) => columnId === backlog.id && status === undefined),
      "The streamed proposal did not resolve omitted placements to the bound backlog using only columnId");
    const storedStagingProposal = await chat(`/proposals/${staged.proposal.proposalId}`, { user: member });
    check(isDeepStrictEqual(storedStagingProposal.proposal.payload, staged.action), "Stored and streamed placements disagree");
    const stagedReceipt = (await confirm(staged.proposal.proposalId)).receipt;
    check((await query("select id from task where id=any($1) and column_id=$2", [stagedReceipt.taskIds, backlog.id])).length === 2,
      "The six-column batch did not stage both tasks in backlog");

    const legacyProposal = await action(team, projectSession, createTasks([
      { tempId: "legacy", title: "Legacy to-do placement" },
    ]));
    await query(
      "update chat_proposals set payload = payload #- '{action,args,tasks,0,columnId}' where proposal_id=$1",
      [legacyProposal],
    );
    const { proposal: storedLegacyProposal } = await chat(`/proposals/${legacyProposal}`, { user: member });
    const [legacyTask] = storedLegacyProposal.payload.args.tasks;
    check(!Object.hasOwn(legacyTask, "status") && !Object.hasOwn(legacyTask, "columnId"),
      "The pending legacy proposal must omit both status and columnId");
    const { receipt: legacyReceipt } = await confirm(legacyProposal);
    const [legacyPlacement] = await query("select status, column_id from task where id=$1", [legacyReceipt.taskIds[0]]);
    check(legacyPlacement?.status === "to-do" && legacyPlacement.column_id === ready.id,
      "Confirm rerouted a legacy omitted-placement proposal away from to-do");

    const stagedCount = await countTasks();
    const explicitReady = await action(team, projectSession, createTasks([
      { tempId: "sibling", title: "Must roll back" },
      { tempId: "direct", title: "Must not enter ready", status: ready.slug, dependsOnTaskIds: [stagedReceipt.taskIds[0]] },
    ]));
    check((await confirm(explicitReady, 409)).code === "DEPENDENCY_BLOCKED" && (await countTasks()) === stagedCount,
      "The six-column board did not reject and roll back explicit placement in ready");
    const dependentId = stagedReceipt.taskIds[1];
    const firstMove = await http(`/api/task/status/${dependentId}`, { user: owner, method: "PUT", body: { status: ready.slug }, status: 409 });
    check(firstMove.code === "CONFLICT_BLOCKED_DEPENDENCY", "The legacy six-column native route allowed moving into ready");
    const previousDefault = await action(team, projectSession, createTasks([{ tempId: "stale", title: "Old staging column" }]));
    await http(bindingUrl, { user: owner, method: "PUT", body: fiveColumnBinding });
    check((await confirm(previousDefault, 409)).code === "PROPOSAL_STALE" && (await countTasks()) === stagedCount,
      "Changing the bound default did not invalidate a pending proposal");
    pass("Six-column chat stages new proposals in backlog, preserves legacy to-do, and locks ready entry.");

    stage = "cancel/confirm race and audit after task deletion";
    const historicalTask = await task(projectA, "Historical proposal target");
    const historicalSession = await session({
      kind: "task",
      projectId: projectA.id,
      taskId: historicalTask.id,
    });
    const historyAction = (title) =>
      action(team, historicalSession, {
        name: "propose_transition_task",
        args: { taskId: historicalTask.id, title },
      });
    const race = await historyAction("Confirm won the race");
    const [raceConfirm, raceCancel] = await Promise.all([
      confirm(race, [200, 409]),
      cancel(race, [200, 409]),
    ]);
    check(
      (raceConfirm.proposal?.status === "executed" &&
        raceCancel.code === "PROPOSAL_NOT_PENDING") ||
        (raceCancel.proposal?.status === "cancelled" &&
          raceConfirm.code === "PROPOSAL_NOT_PENDING"),
      "Cancel and confirm did not have exactly one winner",
    );
    const executedId = await historyAction("Historical receipt");
    const executed = await confirm(executedId);
    const pendingStale = await historyAction("Pending when deleted");
    const pendingCancel = await historyAction("Cancel after deletion");
    const pendingExpired = await historyAction("Expire after deletion");
    await query(
      "update chat_proposals set created_at=now()-interval '16 minutes', expires_at=now()-interval '1 minute' where proposal_id=$1",
      [pendingExpired],
    );
    await http(`/api/task/${historicalTask.id}`, {
      user: owner,
      method: "DELETE",
    });
    check(
      JSON.stringify(
        (await chat(`/proposals/${executedId}`, { user: member })).proposal
          .receipt,
      ) === JSON.stringify(executed.receipt) &&
        JSON.stringify((await confirm(executedId)).receipt) ===
          JSON.stringify(executed.receipt),
      "An executed receipt became unreadable after its scoped task was deleted",
    );
    check(
      (await confirm(pendingStale, 409)).code === "PROPOSAL_STALE" &&
        (await confirm(pendingStale, 409)).code === "PROPOSAL_STALE",
      "Task deletion did not persist a readable stale conflict",
    );
    check(
      (await cancel(pendingCancel)).proposal.status === "cancelled" &&
        (await confirm(pendingCancel, 409)).code === "PROPOSAL_NOT_PENDING",
      "Cancellation required a deleted scoped task",
    );
    check(
      (await confirm(pendingExpired, 410)).code === "PROPOSAL_EXPIRED" &&
        (await cancel(pendingExpired, 410)).code === "PROPOSAL_EXPIRED",
      "Expiry required a deleted scoped task",
    );
    pass(
      "13. Cancel/confirm race and historical receipts, conflicts, expiry and cancellation passed.",
    );

    stage = "unassigned queued runs release their execution locks";
    const { createEnoiaService } =
      await import("../apps/api/src/enoia/service.ts");
    const { offerQueuedRun } =
      await import("../apps/api/src/enoia/commands.ts");
    const service = createEnoiaService();
    for (const release of ["offer lookup", "cancellation"]) {
      const target = await task(projectA, `Unassigned run ${release}`);
      const runId = randomUUID();
      await query(
        "insert into ticket_runs (run_id,workspace_id,project_id,task_id,initiated_by,role,snapshot,status) values ($1,$2,$3,$4,$5,'developer',$6,'queued')",
        [
          runId,
          workspaceId,
          projectA.id,
          target.id,
          member.user.id,
          {
            runId,
            projectId: projectA.id,
            taskId: target.id,
            repoId,
            baseCommit,
            agent: "fixture-agent",
            role: "developer",
            timeoutSec: 60,
            allowedPathsHint: [],
            promptBundle: "Unassigned run fixture",
          },
        ],
      );
      if (release === "offer lookup") {
        await offerQueuedRun(service, runId).then(
          () => check(false, "Offered a run without an assigned node"),
          (error) =>
            check(
              error.code === "INVALID_STATE",
              "Unexpected queued-run lookup error",
            ),
        );
      } else {
        await http(`${base}/runs/${runId}/cancel`, { user: owner, body: {} });
      }
      const [released] = await query(
        "select status,fence,released_at,release_evidence from ticket_runs where run_id=$1",
        [runId],
      );
      check(
        released.status === "cancelled" &&
          released.fence === 0 &&
          released.released_at &&
          released.release_evidence?.source === "not_started",
        `An unassigned run kept its lock after ${release}`,
      );
    }
    pass(
      "14. Queued offer lookup failure and cancellation release unassigned runs.",
    );

    stage = "WSS offer after one committed dispatch, and session cascade";
    socket = new WebSocket(
      `${origin.replace("http:", "ws:")}/api/runtime/v1/ws`,
      { headers: { authorization: `Bearer ${node.token}` } },
    );
    const frames = [];
    socket.on("message", (raw) =>
      frames.push(parseRuntimeFrame(raw.toString())),
    );
    await once(socket, "open");
    const registered = await waitFor("WELCOME", () =>
      frames.find((frame) => frame.type === "WELCOME"),
    );
    const send = (type, payload) =>
      socket.send(
        serializeRuntimeFrame({
          v: 1,
          sessionEpoch: registered.sessionEpoch,
          messageId: randomUUID(),
          traceId: randomUUID(),
          type,
          payload,
        }),
      );
    send("HELLO", {
      os: "linux",
      arch: "x64",
      agents: ["fixture-agent"],
      maxConcurrency: 1,
      repoIds: [repoId],
    });
    await waitFor("HELLO", async () =>
      (
        await query("select repo_ids from runtime_nodes where node_id=$1", [
          node.node.nodeId,
        ])
      )[0].repo_ids.includes(repoId),
    );
    send("RESUME", { runs: [] });
    await waitFor("RESUME_ACK", () =>
      frames.find((frame) => frame.type === "RESUME_ACK"),
    );
    const blocker = await task(projectA, "Dispatch blocker");
    const blocked = await task(projectA, "Blocked dispatch", ready.slug);
    await query(
      "insert into task_relation(id,source_task_id,target_task_id,relation_type) values ($1,$2,$3,'blocks')",
      [randomUUID(), blocker.id, blocked.id],
    );
    const runSession = await session({
      kind: "task",
      projectId: projectA.id,
      taskId: blocked.id,
    });
    const dispatchAction = {
      name: "propose_dispatch_run",
      args: {
        taskId: blocked.id,
        nodeId: node.node.nodeId,
        role: "developer",
        agent: "fixture-agent",
      },
    };
    await query(
      "update project_enoia_bindings set base_branch=$2 where project_id=$1",
      [projectA.id, "fixture/base~0"],
    );
    const invalidRevision = await action(team, runSession, dispatchAction);
    check(
      (await confirm(invalidRevision, 409)).code === "INVALID_STATE" &&
        !(
          await query("select run_id from ticket_runs where task_id=$1", [
            blocked.id,
          ])
        ).length,
      "A Git revision expression was accepted or queued a run",
    );
    await query(
      "update project_enoia_bindings set base_branch=$2 where project_id=$1",
      [projectA.id, "fixture/base"],
    );
    const dispatch = await action(team, runSession, dispatchAction);
    const boardDenial = await http(`${base}/runs/dispatch`, {
      user: owner, body: { ...dispatchAction.args, baseCommit }, status: 409,
    });
    check(boardDenial.code === "DEPENDENCY_BLOCKED" && boardDenial.blockingTaskIds?.includes(blocker.id),
      "Direct board dispatch did not enforce the five-column dependency lock");
    check(
      (await confirm(dispatch, 409)).code === "DEPENDENCY_BLOCKED" &&
        !(
          await query("select run_id from ticket_runs where task_id=$1", [
            blocked.id,
          ])
        ).length,
      "A blocked dispatch inserted a run or returned the wrong conflict",
    );
    await http(`/api/task/status/${blocker.id}`, {
      user: owner,
      method: "PUT",
      body: { status: done.slug },
    });
    const [dispatchLeft, dispatchRight] = await Promise.all([
      confirm(dispatch, 202),
      confirm(dispatch, 202),
    ]);
    check(
      JSON.stringify(dispatchLeft.receipt) ===
        JSON.stringify(dispatchRight.receipt),
      "Dispatch confirmation was not idempotent",
    );
    offer = await waitFor("RUN_OFFER", () =>
      frames.find((frame) => frame.type === "RUN_OFFER"),
    );
    offerCount = frames.filter((frame) => frame.type === "RUN_OFFER").length;
    const runs = await query(
      "select run_id,status,snapshot from ticket_runs where task_id=$1",
      [blocked.id],
    );
    check(
      offerCount === 1 &&
        runs.length === 1 &&
        runs[0].status === "queued" &&
        runs[0].snapshot.baseCommit === baseCommit &&
        runs[0].run_id === dispatchLeft.receipt.runId &&
        offer.payload.runId === runs[0].run_id,
      "Double confirm duplicated queue rows/offers or sent an offer before commit",
    );
    send("RUN_REJECT", {
      runId: offer.payload.runId,
      reasonCode: "SLOTS_FULL",
    });
    await waitFor(
      "run offer rejection cleanup",
      async () =>
        (
          await query("select released_at from ticket_runs where run_id=$1", [
            offer.payload.runId,
          ])
        )[0].released_at,
    );
    check(
      (await confirm(dispatch, 202)).receipt.runId === runs[0].run_id &&
        frames.filter((frame) => frame.type === "RUN_OFFER").length === 1,
      "A retry after a failed offer changed the receipt or offered again",
    );
    await chat(`/sessions/${runSession.sessionId}`, {
      user: member,
      method: "DELETE",
    });
    check(
      !(
        await query(
          "select message_id from chat_messages where session_id=$1",
          [runSession.sessionId],
        )
      ).length,
      "Session deletion left chat messages behind",
    );
    const retained = (await chat(`/proposals/${dispatch}`, { user: member }))
      .proposal;
    check(
      retained.sessionId === null &&
        retained.messageId === null &&
        retained.receipt.runId === runs[0].run_id,
      "Session deletion removed or changed the proposal receipt",
    );
    await query("update workspace set archived_at=now() where id=$1", [
      workspaceId,
    ]);
    check(
      (await chat(configs, { user: member, status: 403 })).code ===
        "WORKSPACE_ARCHIVED",
      "Archived workspace did not reject chat access",
    );
    await query("update workspace set archived_at=null where id=$1", [
      workspaceId,
    ]);
    delete process.env.ENOIA_CHAT_MASTER_KEY;
    check(
      (await chat(configs, { user: owner, status: 503 })).code ===
        "CHAT_KEY_UNAVAILABLE",
      "Missing master key did not return 503 after startup",
    );
    const stored = await query(
      "select m.content, m.tool_results, m.error_message from chat_messages m join chat_sessions s using(session_id) where s.workspace_id=$1",
      [workspaceId],
    );
    check(
      secretFree(JSON.stringify(stored)) && !loggedSecret,
      "Model credential appeared in stored chat content or application logs",
    );
    pass(
      "10. Dependencies block dispatch; one queued row and offer survive double click; session cascade preserves receipts; missing key is lazy.",
    );
  } catch (error) {
    if (
      error instanceof LocalDatabaseTargetError ||
      error instanceof ProbeError
    )
      throw new ProbeError(`${stage}: ${error.message}`);
    throw new ProbeError(
      `${stage}: Unexpected regression failure; raw details suppressed${typeof error?.code === "string" && /^\d[A-Z0-9]{4}$/.test(error.code) ? ` (SQLSTATE ${error.code})` : ""}`,
    );
  } finally {
    const failures = [];
    const clean = async (action) => {
      try {
        await action();
      } catch {
        failures.push(true);
      }
    };
    if (socket) socket.terminate();
    if (api) await clean(() => api.stopEnoia());
    if (shutdownRealtime) await clean(shutdownRealtime);
    for (const listener of listeners.filter((item) => item.listening)) {
      listener.closeAllConnections();
      await clean(
        () =>
          new Promise((resolve, reject) =>
            listener.close((error) => (error ? reject(error) : resolve())),
          ),
      );
    }
    if (apiPool) await clean(() => apiPool.end());
    if (pool)
      await clean(async () => {
        const connection = await pool.connect();
        try {
          await connection.query("begin");
          if (workspaceId)
            await connection.query(
              "delete from project_enoia_bindings where workspace_id=$1",
              [workspaceId],
            );
          await connection.query("delete from workspace where slug=$1", [
            marker,
          ]);
          await connection.query('delete from "user" where email=any($1)', [
            emails,
          ]);
          const [remaining] = (
            await connection.query(
              'select exists(select 1 from workspace where slug=$1) or exists(select 1 from "user" where email=any($2)) as found',
              [marker, emails],
            )
          ).rows;
          check(!remaining.found, "Fixture rows remain after cleanup");
          await connection.query("commit");
        } catch (error) {
          await connection.query("rollback");
          throw error;
        } finally {
          connection.release();
        }
      });
    if (pool) await clean(() => pool.end());
    process.chdir(originalDirectory);
    if (directory)
      await clean(() => rm(directory, { recursive: true, force: true }));
    for (const method of consoleMethods)
      console[method] = originalConsole[method];
    check(!loggedSecret, "Captured logs contained a model credential");
    check(
      !failures.length,
      "Step 3 fixture cleanup failed; raw details suppressed",
    );
  }
  pass(
    `Step 3 chat security regression passed: ${assertions} assertions; test workspace and users removed.`,
  );
});
