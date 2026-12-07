import { fork, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { isPid, object } from "./run-ledger.ts";
import { agentEnvironment } from "./git-artifacts.ts";

if (process.argv[2] === "--watchdog") {
  const pgid = Number(process.argv[3]);
  if (!isPid(pgid) || process.ppid !== pgid || !process.connected) process.exit(1);
  process.on("SIGTERM", () => {});
  process.once("disconnect", () => {
    process.kill(-pgid, "SIGTERM");
    setTimeout(() => process.kill(-pgid, "SIGKILL"), 350);
  });
  process.send?.("ready", () => {});
} else {
  guard();
}

function guard() {
  let codeg: ChildProcess | undefined;
  let watchdog: ChildProcess | undefined;
  let stopping = false;
  let deadline: NodeJS.Timeout | undefined;
  let armed = false;

  function stop(reason: "timeout" | "owner_closed" | "server_exit") {
    if (stopping) return;
    stopping = true;
    clearTimeout(deadline);
    if (!isPid(watchdog?.pid)) process.exit(0);
    if (process.connected) process.send?.({ type: "stopping", reason }, () => {});
    setTimeout(() => process.kill(-process.pid, "SIGKILL"), 350);
    process.kill(-process.pid, "SIGTERM");
  }

  process.on("disconnect", () => stop("owner_closed"));
  process.on("SIGTERM", () => stop("owner_closed"));
  process.on("SIGINT", () => stop("owner_closed"));
  process.on("message", (message: unknown) => {
    const { type, token, port, binary, directory, home, path, inherited, timeoutMs } = object(message);
    if (type === "stop") {
      stop("owner_closed");
    } else if (type === "launch" && !watchdog && !stopping && typeof binary === "string" && typeof directory === "string"
      && typeof token === "string" && typeof port === "number" && typeof home === "string" && typeof path === "string" && typeof inherited === "string") {
      const entries = Object.entries(object(JSON.parse(inherited))).flatMap(([name, value]) => typeof value === "string" ? [[name, value]] : []);
      const env = agentEnvironment(entries.map(([name]) => name!), Object.fromEntries(entries));
      watchdog = fork(import.meta.filename, ["--watchdog", String(process.pid)], {
        env: {}, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      watchdog.once("error", () => stop("server_exit"));
      watchdog.once("exit", () => stop("server_exit"));
      watchdog.once("message", notice => {
        if (stopping) return;
        if (notice !== "ready") return stop("server_exit");
        codeg = spawn(binary, [], {
          cwd: directory,
          env: { ...env, PATH: path, HOME: home, TMPDIR: directory, CODEG_DATA_DIR: directory,
            XDG_DATA_HOME: join(directory, "xdg-data"), XDG_STATE_HOME: join(directory, "xdg-state"), XDG_CACHE_HOME: join(directory, "xdg-cache"),
            CODEG_HOST: "127.0.0.1",
            CODEG_BRIDGE_PORTS: "off", CODEG_SUPERVISED: "1", CODEG_ORBYT_MANAGED: "1", CODEG_PORT: String(port), CODEG_TOKEN: token },
          stdio: "ignore",
        });
        codeg.once("error", () => stop("server_exit"));
        codeg.once("exit", () => stop("server_exit"));
        deadline = setTimeout(() => stop("server_exit"), 45_000);
        if (codeg.pid) process.send?.({ type: "server", pid: codeg.pid }, () => {});
      });
    } else if (type === "deadline" && codeg && !armed && !stopping && typeof timeoutMs === "number") {
      armed = true;
      clearTimeout(deadline);
      deadline = setTimeout(() => stop("timeout"), timeoutMs);
      process.send?.({ type: "armed" }, () => {});
    } else {
      stop("owner_closed");
    }
  });
}
