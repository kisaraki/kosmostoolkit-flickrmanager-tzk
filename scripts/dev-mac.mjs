import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";

const root = process.cwd();
const local = "127.0.0.1";
const cli = resolve(root, "node_modules/.bin/tauri");
const workers = new Set();
function stop(proc) {
  if (!proc?.pid || !workers.delete(proc)) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch (e) {
    if (
      e.code !== "ESRCH" &&
      proc.exitCode === null &&
      proc.signalCode === null
    ) {
      console.warn("無法結束本次啟動的程序群組。", e.message);
    }
  }
}
function cleanup() {
  for (const worker of workers) stop(worker);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(signal, cleanup);
process.on("exit", cleanup);
function launch(command, args, cwd, env = {}) {
  const child = spawn(command, args, {
    cwd,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, ...env },
  });
  workers.add(child);
  child.once("error", (e) => {
    console.error(e.message);
    cleanup();
  });
  child.once("exit", () => {
    workers.delete(child);
  });
  return child;
}
async function ensurePort(port) {
  await new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", () =>
      fail(new Error(`本機 ${port} 已在使用，請先確認開發版是否已經啟動。`)),
    );
    s.listen(port, local, () => s.close(ok));
  });
}
function dev(folder, port) {
  const cwd = resolve(root, folder);
  const config = JSON.parse(
    readFileSync(resolve(cwd, "src-tauri/tauri.conf.json"), "utf8"),
  );
  const visible = config.app.windows.map((w) => ({
    ...w,
    title: w.title + "  ·  開發版",
  }));
  const security = {
    devCsp: config.app.security.csp.replace(
      "connect-src 'self'",
      `connect-src 'self' ws://${local}:${port}`,
    ),
  };
  const extra = {
    identifier: config.identifier + ".dev",
    app: { windows: visible, security },
  };
  const proc = launch(cli, ["dev", "--config", JSON.stringify(extra)], cwd);
  return new Promise((ok) =>
    proc.once("close", (code) => {
      if (code) process.exitCode = code;
      ok();
    }),
  );
}
await Promise.all([ensurePort(1420), ensurePort(1421)]);
let service;
try {
  const res = await fetch("http://127.0.0.1:11434/api/version", {
    signal: AbortSignal.timeout(1200),
    redirect: "error",
  });
  if (!res.ok) throw Error("Ollama 沒有回應");
  console.log("沿用目前的本機 Ollama。");
} catch {
  service = launch("ollama", ["serve"], root, {
    OLLAMA_NO_CLOUD: "1",
    OLLAMA_HOST: "127.0.0.1:11434",
  });
}
console.log("啟動相簿管理及本機評審開發版。按 Control+C 結束本次開發服務。");
await Promise.all([dev(".", 1420), dev("jury", 1421)]);
stop(service);
