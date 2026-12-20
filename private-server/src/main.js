#!/usr/bin/env node
// 指尖像素城本地私服入口：静态/业务 HTTP + WebSocket 游戏服。
// 用法：node src/main.js [--http-port 8088] [--ws-port 9001] [--data-dir <dir>] [--root <指尖像素城目录>]
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadProtocol } from "./codec/index.js";
import { loadConfigs } from "./config/index.js";
import { createStore } from "./storage/index.js";
import { createDispatcher } from "./systems/dispatch.js";
import { registerAll } from "./systems/index.js";
import { createHttpHandler } from "./http/handler.js";
import { attachWebSocket } from "./ws/gateway.js";
import { cleanupDeletedPlayers } from "./systems/social/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const httpPort = Number(arg("http-port", process.env.HTTP_PORT || 8088));
const wsPort = Number(arg("ws-port", process.env.WS_PORT || 9001));
const projectRoot = path.resolve(arg("root", process.env.XK_ROOT || path.resolve(SERVER_ROOT, "..", "..")));
const dataDir = path.resolve(arg("data-dir", process.env.XK_DATA_DIR || path.join(SERVER_ROOT, "data")));
const host = arg("host", process.env.XK_HOST || "0.0.0.0");
const quiet = process.argv.includes("--quiet");

const log = (...a) => { if (!quiet) console.log(new Date().toISOString(), ...a); };

async function main() {
  log(`[boot] projectRoot=${projectRoot}`);
  log(`[boot] dataDir=${dataDir}`);
  const protoPath = path.join(projectRoot, "_meta", "xkpro.decoded.json");
  if (!fs.existsSync(protoPath)) throw new Error(`protocol table not found: ${protoPath}`);
  const protocol = loadProtocol(protoPath);
  log(`[boot] protocol c1tos2=${protocol.c1tos2.size} s1toc2=${protocol.s1toc2.size}`);

  const config = await loadConfigs(projectRoot);
  log(`[boot] configs=${config.names().length}`);

  const store = createStore({ dataDir, log });
  log(`[boot] store accounts=${store.stats().accounts} players=${store.stats().players}`);

  const dispatch = createDispatcher({ protocol, store, config, log });
  await registerAll(dispatch, { store, config, protocol, projectRoot, log });
  log(`[boot] registered handlers=${dispatch.handlers.size}`);

  let wsRef = null;
  const handler = createHttpHandler({
    projectRoot,
    wsPort,
    store,
    config,
    dispatch,
    log,
    kickUid: (uid, reason) => (wsRef && typeof wsRef.kickUid === "function" ? wsRef.kickUid(uid, reason) : false),
    onAccountDeleted: (_uid, playerIds) => cleanupDeletedPlayers(store, playerIds),
  });
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((e) => {
      log(`[http] handler error ${req.method} ${req.url}: ${e && e.stack ? e.stack : e}`);
      if (!res.headersSent) { res.statusCode = 500; res.end("internal error"); }
      else try { res.end(); } catch {}
    });
  });
  server.keepAliveTimeout = 5000;

  // WS 独立端口：用一个最小 HTTP server 承载 upgrade（handlers 仍由 ws 网关接管）
  const wsHttpServer = http.createServer((req, res) => {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "websocket endpoint", wsPort }));
  });
  const ws = attachWebSocket({ server: wsHttpServer, protocol, store, config, dispatch, log, key: 22, port: wsPort });
  wsRef = ws;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(httpPort, host, resolve);
  });
  await new Promise((resolve, reject) => {
    wsHttpServer.once("error", reject);
    wsHttpServer.listen(wsPort, host, resolve);
  });
  const addr = server.address();
  log(`[xk-server] HTTP listening on http://${addr.address}:${addr.port}`);
  log(`[xk-server] WS   listening on ws://${addr.address}:${wsPort} (path any; client uses /xkminirelease_1)`);
  log(`[xk-server] static root: ${path.join(projectRoot, "server_root")}`);
  log(`[xk-server] ready`);
  fs.writeFileSync(path.join(dataDir, "server.json"), JSON.stringify({
    pid: process.pid, httpPort: addr.port, wsPort, host, startedAt: new Date().toISOString(),
  }, null, 2));

  const shutdown = (sig) => {
    log(`[shutdown] ${sig}`);
    try { store.flush(); } catch {}
    try { ws.close(); } catch {}
    try { wsHttpServer.close(); } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (e) => { log(`[fatal] uncaught ${e && e.stack ? e.stack : e}`); });
  process.on("unhandledRejection", (e) => { log(`[fatal] rejection ${e && e.stack ? e.stack : e}`); });
}

main().catch((e) => {
  console.error("[fatal]", e && e.stack ? e.stack : e);
  process.exit(1);
});
