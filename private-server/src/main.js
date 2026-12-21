#!/usr/bin/env node
// 指尖像素城本地私服入口：支持 all / dispatch / game 模式、YAML 配置、Token 鉴权与可选管理后台。
// 用法：node src/main.js [--config <server.yaml>] [--mode all|dispatch|game] [--http-port 8088] [--ws-port 9001] [--data-dir <dir>] [--root <指尖像素城目录>]
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadServerConfig } from "./config/server-config.js";
import { createStore } from "./storage/index.js";
import { loadOrCreateAuthSecret, createAuthService } from "./auth/index.js";
import { createHttpHandler } from "./http/handler.js";
import { loadRuntimeSettings, startAdminServer } from "./admin/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function closeHttpServer(srv) {
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      srv.close(() => resolve());
      if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
    } catch {
      resolve();
    }
  });
}

const projectRoot = path.resolve(arg("root", process.env.XK_ROOT || path.resolve(SERVER_ROOT, "..", "..")));
const dataDir = path.resolve(arg("data-dir", process.env.XK_DATA_DIR || path.join(SERVER_ROOT, "data")));
const quiet = process.argv.includes("--quiet");

const log = (...a) => { if (!quiet) console.log(new Date().toISOString(), ...a); };

async function main() {
  const serverConfig = loadServerConfig({ argv: process.argv, env: process.env, serverRoot: SERVER_ROOT });
  const mode = serverConfig.mode; // "all" | "dispatch" | "game"
  const httpPort = serverConfig.http.port;
  const httpHost = serverConfig.http.host;
  const wsPort = serverConfig.ws.port;
  const wsHost = serverConfig.ws.host;
  const dispatchServers = serverConfig.dispatch.servers;
  const runDispatch = mode === "all" || mode === "dispatch";
  const runGame = mode === "all" || mode === "game";

  fs.mkdirSync(dataDir, { recursive: true });
  log(`[boot] mode=${mode} authMode=${serverConfig.auth.mode} config=${serverConfig.sourcePath || "(defaults)"}`);
  log(`[boot] projectRoot=${projectRoot}`);
  log(`[boot] dataDir=${dataDir}`);

  const store = createStore({ dataDir, log });
  log(`[boot] store accounts=${store.stats().accounts} players=${store.stats().players}`);

  const runtimeSettings = loadRuntimeSettings(dataDir, {
    gmEnabled: serverConfig.gm.enabled,
    defaultAllowNewUsers: serverConfig.gm.defaultAllowNewUsers,
  });

  let authService = null;
  if (serverConfig.auth.mode === "token" || runDispatch) {
    const authSecret = loadOrCreateAuthSecret(dataDir, serverConfig.auth.secret);
    authService = createAuthService({
      store,
      secret: authSecret,
      tokenTtlSec: serverConfig.auth.tokenTtlSec,
      allowRegister: serverConfig.auth.allowRegister,
      log,
    });
  }

  let protocol = null;
  let config = null;
  let hub = null;
  let scheduler = null;
  let dispatch = null;
  let wsRef = null;
  let wsHttpServer = null;
  let httpServer = null;
  let adminRef = null;
  let cleanupDeletedPlayers = null;

  if (runGame) {
    const [
      { loadProtocol },
      { loadConfigs },
      { createSessionHub },
      { createScheduler },
      { createDispatcher },
      { registerAll },
      { attachWebSocket },
      socialMod,
    ] = await Promise.all([
      import("./codec/index.js"),
      import("./config/index.js"),
      import("./ws/hub.js"),
      import("./systems/scheduler.js"),
      import("./systems/dispatch.js"),
      import("./systems/index.js"),
      import("./ws/gateway.js"),
      import("./systems/social/index.js"),
    ]);
    cleanupDeletedPlayers = socialMod.cleanupDeletedPlayers;

    const protoPath = path.join(projectRoot, "_meta", "xkpro.decoded.json");
    if (!fs.existsSync(protoPath)) throw new Error(`protocol table not found: ${protoPath}`);
    protocol = loadProtocol(protoPath);
    log(`[boot] protocol c1tos2=${protocol.c1tos2.size} s1toc2=${protocol.s1toc2.size}`);

    config = await loadConfigs(projectRoot);
    log(`[boot] configs=${config.names().length}`);

    hub = createSessionHub({ protocol, store, log });
    scheduler = createScheduler({ tickMs: 30000, log, ctx: { store, config, protocol, hub } });
    dispatch = createDispatcher({ protocol, store, config, hub, scheduler, runtimeSettings, log });
    await registerAll(dispatch, { store, config, protocol, hub, scheduler, projectRoot, log });
    // 默认每日零点向在线会话推送一次 16100 活跃任务刷新与 10002 心跳校准
    scheduler.registerJob("core-daily-sync", {
      onDay: ({ nowSec }) => {
        hub.broadcast(10002, { t2i3me: nowSec });
        log(`[scheduler] daily reset tick day sync broadcast online=${hub.onlineCount()}`);
      },
      onWeek: ({ weekKey }) => {
        log(`[scheduler] weekly reset tick week=${weekKey} online=${hub.onlineCount()}`);
      },
    });
    scheduler.start();
    log(`[boot] registered handlers=${dispatch.handlers.size} schedulerJobs=${scheduler.listJobs().length}`);

    // WS 独立端口：用一个最小 HTTP server 承载 upgrade（handlers 仍由 ws 网关接管）
    wsHttpServer = http.createServer((req, res) => {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "websocket endpoint", wsPort }));
    });
    wsRef = attachWebSocket({
      server: wsHttpServer,
      protocol,
      store,
      config,
      dispatch,
      hub,
      log,
      key: 22,
      port: wsPort,
      authMode: serverConfig.auth.mode,
      verifyToken: authService ? (token) => authService.verifyToken(token) : null,
      runtimeSettings,
    });
  }

  if (runDispatch) {
    const httpOpts = {
      projectRoot,
      wsPort,
      store,
      dispatchServers,
      authService,
      log,
    };
    if (runGame) {
      httpOpts.config = config;
      httpOpts.dispatch = dispatch;
      httpOpts.kickUid = (uid, reason) => (wsRef && typeof wsRef.kickUid === "function" ? wsRef.kickUid(uid, reason) : false);
      httpOpts.onAccountDeleted = (_uid, playerIds) => cleanupDeletedPlayers(store, playerIds);
    }
    const handler = createHttpHandler(httpOpts);
    httpServer = http.createServer((req, res) => {
      Promise.resolve(handler(req, res)).catch((e) => {
        log(`[http] handler error ${req.method} ${req.url}: ${e && e.stack ? e.stack : e}`);
        if (!res.headersSent) { res.statusCode = 500; res.end("internal error"); }
        else try { res.end(); } catch {}
      });
    });
    httpServer.keepAliveTimeout = 5000;
  }

  if (httpServer) {
    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(httpPort, httpHost, resolve);
    });
  }
  if (wsHttpServer) {
    await new Promise((resolve, reject) => {
      wsHttpServer.once("error", reject);
      wsHttpServer.listen(wsPort, wsHost, resolve);
    });
  }

  if (serverConfig.admin.enabled) {
    adminRef = await startAdminServer({
      host: serverConfig.admin.host,
      port: serverConfig.admin.port,
      username: serverConfig.admin.username,
      password: serverConfig.admin.password,
      dataDir,
      store,
      config,
      protocol,
      hub,
      scheduler,
      dispatchServers,
      mode,
      runtimeSettings,
      kickUid: (uid, reason) => (wsRef && typeof wsRef.kickUid === "function" ? wsRef.kickUid(uid, reason) : false),
      setUserPassword: authService ? (account, newPassword) => authService.setUserPassword(account, newPassword) : null,
      log,
    });
  }

  const httpAddr = httpServer ? httpServer.address() : null;
  const wsAddr = wsHttpServer ? wsHttpServer.address() : null;
  if (httpAddr) {
    log(`[xk-server] HTTP listening on http://${httpAddr.address}:${httpAddr.port}`);
    log(`[xk-server] static root: ${path.join(projectRoot, "server_root")}`);
  }
  if (wsAddr) {
    log(`[xk-server] WS   listening on ws://${wsAddr.address}:${wsAddr.port} (path any; client uses /xkminirelease_1)`);
  }
  if (adminRef) {
    log(`[admin] listening on http://${adminRef.host}:${adminRef.port} (username=${adminRef.username})`);
    if (adminRef.generatedPassword) {
      log(`[admin] initial password for "${adminRef.username}": ${adminRef.generatedPassword}`);
      log(`[admin] save this password now (delete ${path.join(dataDir, "admin.json")} or set admin.password in YAML to reset)`);
    }
  }
  log(`[xk-server] ready (mode=${mode})`);
  fs.writeFileSync(path.join(dataDir, "server.json"), JSON.stringify({
    pid: process.pid,
    mode,
    httpPort: httpAddr ? httpAddr.port : null,
    wsPort: wsAddr ? wsAddr.port : null,
    adminPort: adminRef ? adminRef.port : null,
    host: httpAddr ? httpAddr.address : (wsAddr ? wsAddr.address : httpHost),
    startedAt: new Date().toISOString(),
  }, null, 2));

  let shuttingDown = false;
  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`[shutdown] ${sig}`);
    const timer = setTimeout(() => process.exit(0), 1500);
    if (typeof timer.unref === "function") timer.unref();
    try { scheduler?.stop?.(); } catch {}
    try { store.flush(); } catch {}
    Promise.allSettled([
      Promise.resolve().then(() => adminRef?.close?.()),
      Promise.resolve().then(() => wsRef?.close?.()),
      closeHttpServer(wsHttpServer),
      closeHttpServer(httpServer),
    ]).finally(() => process.exit(0));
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
