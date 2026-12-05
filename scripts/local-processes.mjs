import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export function present(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM") return true;
    throw error;
  }
}

export async function waitFor(label, operation, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await operation();
    if (value) return value;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

export async function listenCheck(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", () => reject(new Error(`Loopback port ${port} is unavailable`)));
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return actual;
}

export function launch(file, args, options = {}) {
  const child = spawn(file, args, { detached: true, stdio: "ignore", ...options });
  const exited = new Promise(resolve => {
    child.once("error", () => resolve({ code: null, signal: null }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, exited };
}

export const isPid = pid => Number.isSafeInteger(pid) && pid > 1;

export async function runOnce(command, children, signal) {
  let abort;
  const exited = command.exited.finally(() => { children.delete(command.child); });
  try {
    signal.throwIfAborted();
    return await Promise.race([exited, new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export async function stopGroup(child, fixturePids = []) {
  const { pid: leader } = child;
  if (!fixturePids.every(isPid)) throw new Error("Invalid fixture PID for process group cleanup");
  if (leader === undefined) return;
  if (!isPid(leader)) throw new Error("Invalid PGID for process group cleanup");
  const group = -leader;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (!present(group) && fixturePids.every(pid => !present(pid))) return;
    try {
      process.kill(group, signal);
    } catch (error) {
      if (error.code === "EPERM" && fixturePids.length) {
        for (const pid of [...fixturePids, leader]) {
          try { process.kill(pid, signal); } catch (failure) {
            if (failure.code !== "ESRCH" && failure.code !== "EPERM") throw failure;
          }
        }
      } else if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
    }
    if (signal === "SIGTERM") await delay(350);
  }
  await waitFor("local process group reaped", () => !present(group) && fixturePids.every(pid => !present(pid)));
}

export function runSafely(main) {
  const signal = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) {
    process.once(name, () => signal.abort(new Error(`Interrupted by ${name}`)));
  }
  return main(signal.signal).catch(error => {
    console.error(error instanceof Error ? error.message : "Local verification failed");
    process.exitCode = 1;
  });
}

export async function health(url, options, child, signal) {
  await waitFor("service health", async () => {
    signal?.throwIfAborted();
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) throw new Error("Service exited before becoming healthy");
    const response = await fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(500) }).catch(() => null);
    await response?.body?.cancel();
    return response?.status === 200;
  }, 30_000);
}

export function tokenInStream(stream, token) {
  let seen = false;
  let tail = "";
  stream.setEncoding("utf8");
  stream.on("data", chunk => {
    const combined = tail + chunk;
    seen ||= combined.includes(token);
    tail = combined.slice(1 - token.length);
  });
  return { get seen() { return seen; } };
}
