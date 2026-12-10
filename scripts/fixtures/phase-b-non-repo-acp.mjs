import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
const send = (msg) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
let sessionId, cwd;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (method === "session/new") {
    cwd = params.cwd;
    const marker = process.argv[2];
    const { expectedOutputs } = JSON.parse(readFileSync(join(cwd, "manifest.json"), "utf8"));
    sessionId = !expectedOutputs.length && existsSync(marker)
      ? readFileSync(marker, "utf8")
      : randomUUID();
    send({
      id,
      result: {
        sessionId,
        configOptions: [
          {
            id: "model",
            name: "model",
            category: "model",
            type: "select",
            currentValue: "fixture",
            options: [{ value: "fixture", name: "fixture" }],
          },
        ],
      },
    });
  } else if (method === "session/prompt") {
    const manifest = JSON.parse(
      readFileSync(join(cwd, "manifest.json"), "utf8"),
    );
    assert.ok(cwd.endsWith(".task"));
    assert.equal(statSync(cwd).mode & 0o777, 0o700);
    assert.equal(existsSync(join(cwd, ".git")), false);
    assert.equal(statSync(join(cwd, "manifest.json")).mode & 0o222, 0);
    assert.ok(manifest.inputFiles.length);
    for (const f of manifest.inputFiles) {
      const path = join(cwd, "inputs", f.filename);
      assert.equal(statSync(path).mode & 0o222, 0);
      assert.equal(
        createHash("sha256").update(readFileSync(path)).digest("hex"),
        f.sha256,
      );
    }
    const prompt = JSON.parse(params.prompt[0].text);
    if (prompt.segments.some((s) => s.text.includes("B3_HOLD"))) {
      writeFileSync(join(cwd, "fixture-running"), String(process.pid));
      continue;
    }
    if (
      manifest.expectedOutputs.length &&
      prompt.segments.some((s) => s.text.includes("B3_RECONNECT_UPLOAD"))
    ) {
      writeFileSync(join(cwd, "fixture-upload-ready"), "ready");
      const expires = Date.now() + 20000;
      while (
        !existsSync(
          join(dirname(process.argv[2]), "reconnect-upload-permitted"),
        )
      ) {
        assert.ok(Date.now() < expires);
        await delay(30);
      }
    }
    let text = "完成";
    assert.equal(prompt.permissionMode, "reads");
    if (manifest.expectedOutputs.length) {
      assert.ok(prompt.outputContract.includes("orbyt-artifact-json"));
      text =
        "```orbyt-artifact-json\n" +
        JSON.stringify({
          artifacts: Object.fromEntries(
            manifest.expectedOutputs.map((p) => [
              p.portKey,
              `# PRD\n版本 ${manifest.fence}\nGET /api/orders\n`,
            ]),
          ),
        }) +
        "\n```";
    } else {
      assert.equal(existsSync(join(cwd, "outputs")), false);
      if (manifest.fence === 4) {
        writeFileSync(join(cwd, "fixture-review-ready"), "ready");
        const deadline = Date.now() + 20000;
        while (
          !existsSync(join(dirname(process.argv[2]), "review-v2-permitted"))
        ) {
          assert.ok(Date.now() < deadline);
          await delay(30);
        }
      }
      assert.ok(
        manifest.inputFiles.some((f) =>
          readFileSync(join(cwd, "inputs", f.filename), "utf8").startsWith(
            "# PRD",
          ),
        ),
      );
      text =
        '```orbyt-review-json\n{"verdict":"approve","summary":"已核验候选","p0":[],"p1":[],"p2":[]}\n```';
    }
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
    send({ id, result: { stopReason: "end_turn" } });
  } else if (method === "session/cancel") {
  } else if (id !== undefined)
    send({ id, error: { code: -32601, message: "Unknown method" } });
}
