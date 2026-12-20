// verifier-1 一键复核：启动独立服务(18388/19301) -> 跑全部独立测试 -> 重启 -> 持久化复核。
// 不修改实现/测试；只在 integration/verify-swarm/base 下写数据。
// 用法：node run-all.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BASE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
const SERVER_DIR = path.resolve(BASE, "../../../private-server");
const DATA = path.join(BASE, "tmp-data-final");
const OUT = path.join(BASE, "out");
const LOGS = path.join(BASE, "logs");
const HTTP = 18388;
const WS = 19301;
const at = new Date().toISOString();
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });

const summary = { at, base: BASE, serverDir: SERVER_DIR, httpPort: HTTP, wsPort: WS, dataDir: DATA, steps: [], results: {}, notes: [] };

function record(name, r, expect = "pass", extra = {}) {
  const step = {
    name,
    expect,
    status: r.status,
    signal: r.signal || null,
    stdoutTail: (r.stdout || "").slice(-4000),
    stderrTail: (r.stderr || "").slice(-2000),
    ...extra,
  };
  summary.steps.push(step);
  const ok = expect === "fail" ? r.status !== 0 : r.status === 0;
  console.log(`[${ok ? "OK" : "BAD"}] ${name} status=${r.status} expect=${expect}`);
  if (!ok) {
    console.log((r.stdout || "").slice(-1500));
    console.log((r.stderr || "").slice(-800));
  }
}
function runNode(relPath, args, { timeout = 240000, expect = "pass", extra = {} } = {}) {
  const r = spawnSync(process.execPath, [path.join(BASE, relPath), ...args], {
    cwd: BASE, encoding: "utf8", timeout, maxBuffer: 20 * 1024 * 1024,
  });
  record(relPath + " " + args.filter((a) => a.startsWith("--")).join(" "), r, expect, extra);
  return r;
}

function startServer(tag) {
  const logFile = path.join(LOGS, `server-${tag}.log`);
  const fd = fs.openSync(logFile, "w");
  const child = spawn(process.execPath, [
    "src/main.js",
    "--http-port", String(HTTP),
    "--ws-port", String(WS),
    "--data-dir", DATA,
  ], { cwd: SERVER_DIR, stdio: ["ignore", fd, fd] });
  summary.steps.push({ name: `start-server-${tag}`, pid: child.pid, logFile });
  return { child, logFile, tag };
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitHealth(timeoutMs = 40000) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${HTTP}/health`);
      if (r.status === 200) {
        const j = await r.json();
        if (j.ok) return j;
      }
    } catch (e) { last = e.message; }
    await sleep(200);
  }
  throw new Error(`health timeout after ${timeoutMs}ms: ${last}`);
}
async function stopServer(s) {
  if (!s || !s.child) return;
  try { s.child.kill("SIGTERM"); } catch {}
  await Promise.race([
    new Promise((res) => s.child.once("exit", res)),
    sleep(4000).then(() => { try { s.child.kill("SIGKILL"); } catch {} }),
  ]);
}

// ---------- 清理本次数据目录（仅我的目录） ----------
const absData = path.resolve(DATA);
if (!absData.startsWith(path.join(BASE, "tmp-data"))) throw new Error("refuse to clean " + absData);
fs.rmSync(absData, { recursive: true, force: true });
fs.mkdirSync(absData, { recursive: true });

// ---------- 不需要服务的测试 ----------
runNode("test-codec.mjs", [], { expect: "pass" });
runNode("test-config.mjs", ["--out", "out/final-config.json"], { expect: "pass" });
runNode("test-storage.mjs", ["--out", "out/final-storage.json"], { expect: "pass" });

// ---------- 启动服务（最终 systems 版本） ----------
let srv = startServer("final-1");
let health = null;
try {
  health = await waitHealth();
  summary.boot1 = { health, log: fs.readFileSync(srv.logFile, "utf8").slice(0, 4000) };
  console.log("[OK] server final-1 ready", JSON.stringify(health));
} catch (e) {
  summary.boot1 = { error: e.message, log: fs.readFileSync(srv.logFile, "utf8").slice(-4000) };
  console.log("[BAD] server boot failed:", e.message);
  console.log(summary.boot1.log.slice(-2000));
  record("server-boot-1", { status: 1, stdout: "", stderr: e.message }, "pass");
  await stopServer(srv);
  fs.writeFileSync(path.join(OUT, "final-summary.json"), JSON.stringify(summary, null, 2));
  process.exit(1);
}

// ---------- HTTP / WS（真实客户端兼容性 + 契约格式完整链路） ----------
runNode("test-http.mjs", ["--http", String(HTTP), "--ws", String(WS), "--out", "out/final-http.json"], { expect: "pass" });
runNode("test-ws.mjs", ["--mode", "le", "--port", String(WS), "--http", String(HTTP), "--out", "out/final-ws-le.json"], {
  expect: "fail", extra: { purpose: "真实客户端(小端)兼容性：预期 FAIL，见 REPORT 问题 P0" },
});
runNode("test-ws.mjs", ["--mode", "be", "--phase", "main", "--port", String(WS), "--http", String(HTTP),
  "--uid", "vfy-final-main", "--state-file", "tmp-data-final/final-main.json", "--batch", "200", "--out", "out/final-ws-main.json"], { expect: "pass" });
runNode("test-ws.mjs", ["--mode", "be", "--phase", "limit", "--port", String(WS), "--http", String(HTTP),
  "--uid", "vfy-final-limit", "--state-file", "tmp-data-final/final-limit.json", "--out", "out/final-ws-limit.json"], { expect: "pass" });

// ---------- 重启 -> 持久化 ----------
const storeBefore = fs.existsSync(path.join(DATA, "store.json")) ? JSON.parse(fs.readFileSync(path.join(DATA, "store.json"), "utf8")) : null;
summary.storeBeforeRestart = storeBefore ? { accounts: Object.keys(storeBefore.accounts || {}).length, players: Object.keys(storeBefore.players || {}).length } : null;
await stopServer(srv);
srv = startServer("final-2");
health = null;
try {
  health = await waitHealth();
  summary.boot2 = { health, log: fs.readFileSync(srv.logFile, "utf8").slice(0, 4000) };
  console.log("[OK] server final-2 ready", JSON.stringify(health));
} catch (e) {
  summary.boot2 = { error: e.message, log: fs.readFileSync(srv.logFile, "utf8").slice(-4000) };
  record("server-boot-2", { status: 1, stdout: "", stderr: e.message }, "pass");
  await stopServer(srv);
  fs.writeFileSync(path.join(OUT, "final-summary.json"), JSON.stringify(summary, null, 2));
  process.exit(1);
}
runNode("test-ws.mjs", ["--mode", "be", "--phase", "restart", "--port", String(WS), "--http", String(HTTP),
  "--state-file", "tmp-data-final/final-main.json", "--out", "out/final-ws-restart-main.json"], { expect: "pass" });
runNode("test-ws.mjs", ["--mode", "be", "--phase", "restart", "--port", String(WS), "--http", String(HTTP),
  "--state-file", "tmp-data-final/final-limit.json", "--out", "out/final-ws-restart-limit.json"], { expect: "pass" });

// ---------- 既有 DSH 客户端兼容性（预期 FAIL，用于问题复现） ----------
const wsc = spawnSync(process.execPath, [
  path.resolve(BASE, "../../verify-dsh/ws_client.mjs"), "--port", String(WS), "--uid", "vfy-final-wsclient",
], { cwd: BASE, encoding: "utf8", timeout: 30000 });
record("verify-dsh/ws_client.mjs (对当前服务端)", wsc, "fail", { purpose: "旧客户端按旧帧格式实现，预期 FAIL" });
fs.writeFileSync(path.join(OUT, "final-wsclient-run.log"), (wsc.stdout || "") + (wsc.stderr || ""));
const fsSim = spawnSync(process.execPath, [path.resolve(BASE, "../../verify-dsh/frame_sim.mjs")], { cwd: BASE, encoding: "utf8", timeout: 30000 });
record("verify-dsh/frame_sim.mjs 自检", fsSim, "pass", { note: "自检只验证自身约定，不能证明与真实客户端一致" });
fs.writeFileSync(path.join(OUT, "final-frame_sim-run.log"), (fsSim.stdout || "") + (fsSim.stderr || ""));

await stopServer(srv);

// ---------- 汇总 out/*.json ----------
function load(name) {
  try { return JSON.parse(fs.readFileSync(path.join(OUT, name), "utf8")); } catch { return null; }
}
const files = {
  codec: load("codec-results.json"),
  config: load("final-config.json"),
  storage: load("final-storage.json"),
  http: load("final-http.json"),
  wsLe: load("final-ws-le.json"),
  wsMain: load("final-ws-main.json"),
  wsLimit: load("final-ws-limit.json"),
  wsRestartMain: load("final-ws-restart-main.json"),
  wsRestartLimit: load("final-ws-restart-limit.json"),
};
for (const [k, v] of Object.entries(files)) {
  if (!v || !Array.isArray(v.results)) { summary.results[k] = null; continue; }
  summary.results[k] = {
    total: v.results.length,
    pass: v.results.filter((r) => r.ok).length,
    fail: v.results.filter((r) => !r.ok).length,
    failures: v.results.filter((r) => !r.ok),
  };
}
summary.registeredHandlersAtBoot = {
  boot1: (summary.boot1?.log || "").match(/registered handlers=(\d+)/)?.[1] || null,
  boot2: (summary.boot2?.log || "").match(/registered handlers=(\d+)/)?.[1] || null,
};
summary.storeAfterRestart = fs.existsSync(path.join(DATA, "store.json"))
  ? { accounts: Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, "store.json"), "utf8")).accounts || {}).length,
      players: Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, "store.json"), "utf8")).players || {}).length }
  : null;
fs.writeFileSync(path.join(OUT, "final-summary.json"), JSON.stringify(summary, null, 2));
console.log(`\n===== SUMMARY =====`);
console.log("registeredHandlersAtBoot:", JSON.stringify(summary.registeredHandlersAtBoot));
for (const [k, v] of Object.entries(summary.results)) {
  console.log(k.padEnd(16), v ? `${v.pass}/${v.total} pass, ${v.fail} fail` : "missing");
}
console.log("LE real-client test:", summary.results.wsLe?.fail, "failures (expected: P0 endianness)");
console.log("ws_client compat step status:", summary.steps.find((s) => s.name.includes("verify-dsh/ws_client"))?.status);
