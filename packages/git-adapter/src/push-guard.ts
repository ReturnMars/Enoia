import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const { ENOIA_REMOTE_HELPER, ENOIA_HEAD_REF, ENOIA_HEAD_COMMIT } = process.env;
if (!ENOIA_REMOTE_HELPER || !ENOIA_HEAD_REF || !ENOIA_HEAD_COMMIT) process.exit(1);

const helper = spawn(ENOIA_REMOTE_HELPER, process.argv.slice(2), { stdio: ["pipe", "pipe", "ignore"] });
const stop = (code: number) => {
  helper.kill();
  process.exit(code);
};
process.once("SIGTERM", () => stop(1));
helper.on("error", () => stop(1));
helper.stdin.on("error", () => stop(1));
const exited = once(helper, "exit");
process.stdin.pipe(helper.stdin);

for await (const line of createInterface({ input: helper.stdout })) {
  if (line === "stateless-connect") continue;
  const advertised = line.split(" ");
  const value = advertised[0];
  if (value && /^(?:[a-f0-9]+|\?|@.*)$/i.test(value) && advertised[1] === ENOIA_HEAD_REF && value !== ENOIA_HEAD_COMMIT) {
    process.stderr.write("ENOIA_REMOTE_BRANCH_CONFLICT\n", () => stop(1));
    break;
  }
  process.stdout.write(`${line}\n`);
}

process.stdin.unpipe(helper.stdin);
process.stdin.pause();
const [code] = await exited;
process.exitCode = typeof code === "number" ? code : 1;
