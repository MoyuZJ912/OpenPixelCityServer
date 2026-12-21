#!/usr/bin/env node
// 指尖像素城 · 本地宿主静态服务 (runtime-spike)
//
// 职责：
//   1. /            -> local-host/web/index.html  （浏览器启动壳）
//   2. /web/**      -> local-host/web/**          （启动脚本/工具）
//   3. /shim/**     -> local-host/shim/**         （host-shim worker 的同源宿主 shim）
//   4. /app/**      -> 指尖像素城/app/**           （游戏客户端，原文件不修改）
//   5. /formal/**   -> 本地资源优先（server_root / remote / external），
//                      找不到再反代 private-server (默认 http://127.0.0.1:8088)
//   6. /api/**      -> 反代 private-server（去前缀），供浏览器内 XHR 重写后的
//                      xk-cn-reg.akbing.com 请求使用
//   7. /__accounts  -> 只读账号/存档投影（账号门使用，只含 uid/角色名等，不含 token）
//
// 用法：
//   node server.js [--port 8090] [--host 127.0.0.1] [--backend http://127.0.0.1:8088]
//                  [--root <指尖像素城目录>] [--store <store.json>]
//                  [--browser-log <file>] [--quiet]
//
// 离线约束：不向外网发起任何请求；仅监听本机/（显式指定时的）局域网。

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST_ROOT = __dirname;
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf("--" + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const PORT = Number(arg("port", process.env.XK_HOST_PORT || 8090));
const HOST = arg("host", process.env.XK_HOST_BIND || "127.0.0.1");
const BACKEND = arg("backend", process.env.XK_BACKEND || "http://127.0.0.1:8088").replace(/\/+$/, "");
const XK_ROOT = path.resolve(arg("root", process.env.XK_ROOT || path.resolve(HOST_ROOT, "..", "..")));
const APP_ROOT = path.join(XK_ROOT, "app");
const WEB_ROOT = path.join(HOST_ROOT, "web");
const BROWSER_LOG = path.resolve(arg("browser-log", process.env.XK_BROWSER_LOG || path.join(HOST_ROOT, "logs", "browser.log")));
const BROWSER_CMD = path.join(HOST_ROOT, "logs", "cmd.js");
const SHIM_ROOT = path.join(HOST_ROOT, "shim");
// 只读：账号门需要的 uid / 角色名列表。可用 --store 指向测试样本，默认读 live 存档。
const STORE_PATH = path.resolve(arg("store", process.env.XK_STORE || path.join(HOST_ROOT, "..", "private-server", "data", "store.json")));
const QUIET = args.includes("--quiet");
const log = (...a) => { if (!QUIET) console.log(new Date().toISOString(), ...a); };

const MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".wasm": "application/wasm",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4",
  ".mp4": "video/mp4", ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2",
  ".atlas": "text/plain; charset=utf-8", ".plist": "application/xml",
  ".astc": "application/octet-stream", ".pvr": "application/octet-stream",
  ".pkm": "application/octet-stream", ".bin": "application/octet-stream",
  ".dbbin": "application/octet-stream", ".zip": "application/zip",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS, HEAD",
  "Access-Control-Allow-Headers": "*",
};

function send(res, status, body, type = "text/plain; charset=utf-8", extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { "Content-Type": type, "Content-Length": buf.length, ...CORS, ...extra });
  res.end(buf);
}

function safeJoin(root, rel) {
  const p = path.resolve(root, "." + path.sep + rel.replace(/^\/+/, ""));
  if (p !== root && !p.startsWith(root + path.sep)) return null;
  return p;
}

function tryResolveFile(p) {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return { file: p, size: st.size };
    if (st.isDirectory()) {
      const idx = path.join(p, "index.html");
      if (fs.existsSync(idx)) return { file: idx, size: fs.statSync(idx).size };
    }
  } catch {}
  return null;
}

// 静态文件（含 Range）
function serveFile(req, res, file, size, kind) {
  if (kind === "settings") return servePatchedSettings(req, res, file);
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    ...CORS,
  };
  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === "" && m[2] === "")) {
      res.writeHead(416, { "Content-Range": `bytes */${size}`, ...CORS });
      return res.end();
    }
    let start, end;
    if (m[1] === "") {
      const suffix = Number(m[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { "Content-Range": `bytes */${size}`, ...CORS });
        return res.end();
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] !== "" ? Number(m[2]) : size - 1;
    }
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= size) end = size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}`, ...CORS });
      return res.end();
    }
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    const rs = fs.createReadStream(file, { start, end });
    rs.on("error", () => { try { res.destroy(); } catch {} });
    return rs.pipe(res);
  }
  res.writeHead(200, { ...headers, "Content-Length": size });
  if (req.method === "HEAD") return res.end();
  const rs = fs.createReadStream(file);
  rs.on("error", () => { try { res.destroy(); } catch {} });
  rs.pipe(res);
}

// settings.ad377.json 服务时改写：把 CDN 静态根指向本机，原文件不动
function servePatchedSettings(req, res, file) {
  let text = fs.readFileSync(file, "utf8");
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim() || "http";
  const origin = `${proto}://${req.headers.host || `127.0.0.1:${PORT}`}`;
  try {
    const obj = JSON.parse(text);
    obj.server = `${origin}/formal/bilibili/`;
    text = JSON.stringify(obj);
  } catch {}
  if (req.method === "HEAD") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store", ...CORS });
    return res.end();
  }
  send(res, 200, text, "application/json; charset=utf-8", { "Cache-Control": "no-store" });
}

// /__accounts 的只读投影：只输出 uid、角色名/等级、时间戳，绝不带 token/cookie。
function readAccountsForGate() {
  let raw;
  try {
    raw = fs.readFileSync(STORE_PATH, "utf8");
  } catch (e) {
    return { ok: false, accounts: [], error: "store unavailable" + (e && e.code ? ": " + e.code : "") };
  }
  let store;
  try {
    store = JSON.parse(raw);
  } catch (e) {
    return { ok: false, accounts: [], error: "store invalid json" };
  }
  const rawAccounts = store && store.accounts && typeof store.accounts === "object" ? store.accounts : {};
  const rawPlayers = store && store.players && typeof store.players === "object" ? store.players : {};
  const accounts = [];
  for (const [uid, account] of Object.entries(rawAccounts)) {
    if (!/^\d+$/.test(uid) || !account || typeof account !== "object") continue;
    const players = [];
    for (const playerId of Array.isArray(account.players) ? account.players : []) {
      const player = rawPlayers[String(playerId)];
      if (!player || typeof player !== "object") continue;
      const level = Number(player.level);
      const sex = Number(player.sex);
      players.push({
        id: String(playerId),
        name: typeof player.name === "string" ? player.name : "",
        level: Number.isFinite(level) ? level : 0,
        sex: Number.isFinite(sex) ? sex : 0,
      });
    }
    const firstNamedPlayer = players.find((player) => player.name);
    const savedName = typeof account.username === "string" && account.username.trim()
      ? account.username.trim()
      : (typeof account.label === "string" && account.label.trim() ? account.label.trim() : "");
    const toIso = (v) => {
      if (typeof v === "string") return v;
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        try { return new Date(v).toISOString(); } catch { return ""; }
      }
      return "";
    };
    accounts.push({
      uid,
      label: (firstNamedPlayer && firstNamedPlayer.name) || savedName || "账号 " + uid,
      players,
      createdAt: toIso(account.createdAt),
      lastLoginAt: toIso(account.lastLoginAt),
    });
  }
  accounts.sort((a, b) => Number(a.uid) - Number(b.uid) || a.uid.localeCompare(b.uid));
  return {
    ok: true,
    accounts,
    savedAt: typeof store.savedAt === "string" ? store.savedAt : "",
    generatedAt: new Date().toISOString(),
  };
}

// 反代 private-server（HTTP，不代理 WebSocket）
function proxyToBackend(req, res, targetPath) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let url;
    try { url = new URL(targetPath, BACKEND); } catch (e) {
      send(res, 502, `bad backend url: ${e.message}`);
      return done(false);
    }
    const headers = {
      ...req.headers,
      host: url.host,
      "x-forwarded-host": req.headers.host || "",
      "x-forwarded-proto": "http",
      "x-forwarded-for": (req.headers["x-forwarded-for"] ? req.headers["x-forwarded-for"] + ", " : "") + (req.socket.remoteAddress || ""),
    };
    delete headers["accept-encoding"];
    delete headers.connection;
    const isHttps = url.protocol === "https:";
    const mod = isHttps ? https : http;
    const preq = mod.request(
      { hostname: url.hostname, port: url.port || (isHttps ? 443 : 80), path: url.pathname + url.search, method: req.method, headers, timeout: 8000 },
      (pres) => {
        pres.on("error", () => { try { res.end(); } catch {} done(false); });
        const h = { ...pres.headers, ...CORS };
        delete h["transfer-encoding"];
        res.writeHead(pres.statusCode || 502, h);
        pres.pipe(res);
        pres.on("end", () => done(true));
      }
    );
    req.on("aborted", () => { try { preq.destroy(); } catch {} done(false); });
    preq.on("timeout", () => { preq.destroy(new Error("backend timeout")); });
    preq.on("error", (e) => {
      if (res.headersSent) { try { res.end(); } catch {} }
      else {
        const status = (targetPath.startsWith("/api/") || targetPath.startsWith("/api") || targetPath.startsWith("/accounts")) ? 502 : 404;
        send(res, status, JSON.stringify({ error: "backend_unavailable", detail: e.message, path: targetPath }), "application/json; charset=utf-8");
      }
      done(false);
    });
    req.pipe(preq);
  });
}

// /formal/** -> 本地资源目录
function resolveFormal(rel) {
  // rel 形如 /formal/bilibili/ver.json 或 /formal/newwxxk/xkclubimg.png
  const clean = rel.split("?")[0];
  if (clean.startsWith("/formal/bilibili/remote/")) {
    const rest = clean.slice("/formal/bilibili/remote/".length);
    return { root: path.join(XK_ROOT, "remote"), rel: rest };
  }
  if (clean.startsWith("/formal/bilibili/config/")) {
    const rest = clean.slice("/formal/bilibili/config/".length);
    return { root: path.join(XK_ROOT, "server_root", "config"), rel: rest };
  }
  if (clean.startsWith("/formal/bilibili/ver.json")) {
    return { root: path.join(XK_ROOT, "server_root"), rel: "ver.json" };
  }
  if (clean.startsWith("/formal/bilibili/xkbilibilicode.jpg")) {
    return { root: path.join(XK_ROOT, "server_root"), rel: "xkbilibilicode.jpg" };
  }
  if (clean.startsWith("/formal/")) {
    // 兼容 external/<host>/formal/<first>/...（如 external/cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png）
    const rest = clean.slice("/formal/".length);
    const first = rest.split("/")[0];
    const direct = path.join(XK_ROOT, "external", first, "formal", rest.slice(first.length + 1));
    if (fs.existsSync(direct)) {
      return { root: path.join(XK_ROOT, "external"), rel: `${first}/formal/${rest.slice(first.length + 1)}` };
    }
    const cdnFallback = path.join(XK_ROOT, "external", "cdn-dhxk.akbing.com", "formal", rest);
    if (fs.existsSync(cdnFallback)) {
      return { root: path.join(XK_ROOT, "external", "cdn-dhxk.akbing.com", "formal"), rel: rest };
    }
    return { root: path.join(XK_ROOT, "external"), rel: `${first}/formal/${rest.slice(first.length + 1)}` };
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(u.pathname);
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }
    log(`${req.method} ${req.url}`);

    // 本地调试命令通道：仅允许显式开启 XK_ENABLE_CMD=1 且本机 loopback 请求
    if (pathname === "/__cmd" && req.method === "GET") {
      const ip = String(req.socket?.remoteAddress || "");
      const isLoop = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
      if (process.env.XK_ENABLE_CMD === "1" && isLoop) {
        try {
          if (fs.existsSync(BROWSER_CMD)) {
            const code = fs.readFileSync(BROWSER_CMD, "utf8");
            fs.unlinkSync(BROWSER_CMD);
            res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
            res.end(code);
            return;
          }
        } catch {}
      }
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    // 浏览器日志桥（preload 的 console/异常/诊断上报；限制请求体避免 OOM）
    if (pathname === "/__log" && req.method === "POST") {
      const chunks = [];
      let total = 0;
      let truncated = false;
      req.on("data", (c) => {
        if (truncated) return;
        total += c.length;
        if (total > 200000) { truncated = true; req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => {
        if (!truncated) {
          try {
            fs.mkdirSync(path.dirname(BROWSER_LOG), { recursive: true });
            fs.appendFileSync(BROWSER_LOG, new Date().toISOString() + " " + Buffer.concat(chunks).toString("utf8") + "\n");
          } catch {}
        }
        if (!res.headersSent) {
          res.writeHead(204, { ...CORS, "Access-Control-Allow-Headers": "*" });
          res.end();
        }
      });
      return;
    }

    if (pathname.startsWith("/__accounts/")) {
      const uid = pathname.slice("/__accounts/".length);
      if (!/^\d+$/.test(uid)) {
        return send(res, 400, JSON.stringify({ ok: false, error: "invalid_uid" }),
          "application/json; charset=utf-8");
      }
      if (req.method !== "DELETE") {
        return send(res, 405, JSON.stringify({ ok: false, error: "method_not_allowed" }),
          "application/json; charset=utf-8", { Allow: "DELETE" });
      }
      return proxyToBackend(req, res, "/accounts/" + uid);
    }

    if (pathname === "/__accounts") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return send(res, 405, JSON.stringify({ ok: false, error: "method_not_allowed" }),
          "application/json; charset=utf-8", { Allow: "GET, HEAD" });
      }
      const body = JSON.stringify(readAccountsForGate());
      if (req.method === "HEAD") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
          ...CORS,
        });
        return res.end();
      }
      return send(res, 200, body, "application/json; charset=utf-8", { "Cache-Control": "no-store" });
    }

    if (pathname === "/health" || pathname === "/__health") {
      const backend = await new Promise((resolve) => {
        const preq = http.get(BACKEND + "/health", { timeout: 1500 }, (pres) => { pres.resume(); resolve(pres.statusCode || 500); });
        preq.on("error", () => resolve(0));
        preq.on("timeout", () => { preq.destroy(); resolve(0); });
      });
      return send(res, 200, JSON.stringify({
        ok: true, host: HOST, port: PORT, xkRoot: XK_ROOT,
        app: fs.existsSync(APP_ROOT), shimDir: fs.existsSync(SHIM_ROOT),
        backend: BACKEND, backendHealth: backend,
      }, null, 2), "application/json; charset=utf-8");
    }

    if (pathname === "/" || pathname === "/index.html") {
      const f = path.join(WEB_ROOT, "index.html");
      if (fs.existsSync(f)) return serveFile(req, res, f, fs.statSync(f).size);
      return send(res, 404, "web/index.html not found");
    }

    // 断网外网请求（浏览器内被重写到此处）：立即失败，不发起真实网络
    if (pathname === "/__blocked") {
      const blocked = u.searchParams.get("u") || "";
      return send(res, 502, JSON.stringify({ error: "blocked_external_request", url: blocked }), "application/json; charset=utf-8");
    }

    // 允许直接访问 /web/** 与 /shim/**
    if (pathname.startsWith("/web/") || pathname.startsWith("/shim/")) {
      const root = pathname.startsWith("/web/") ? WEB_ROOT : SHIM_ROOT;
      const rel = pathname.slice(pathname.startsWith("/web/") ? 5 : 6);
      const p = safeJoin(root, rel);
      const hit = p && tryResolveFile(p);
      if (hit) return serveFile(req, res, hit.file, hit.size);
      return send(res, 404, `not found: ${pathname}`);
    }

    // 启动壳自己的日志/证据（只读）
    if (pathname.startsWith("/spike/")) {
      const p = safeJoin(path.join(HOST_ROOT, "spike"), pathname.slice("/spike/".length));
      const hit = p && tryResolveFile(p);
      if (hit) return serveFile(req, res, hit.file, hit.size);
      return send(res, 404, `not found: ${pathname}`);
    }

    if (pathname.startsWith("/app/")) {
      const rel = pathname.slice("/app/".length);
      const p = safeJoin(APP_ROOT, rel);
      const hit = p && tryResolveFile(p);
      if (hit) {
        const isSettings = rel === "src/settings.ad377.json";
        return serveFile(req, res, hit.file, hit.size, isSettings ? "settings" : undefined);
      }
      return send(res, 404, `app asset not found: ${pathname}`);
    }

    // 以 app 根为基准的相对路径别名（浏览器里页面在 /，而微信小游戏页面在 app 根）
    // 例如 /src/settings.ad377.json、/application.2e310.js、/wxsp.jpg
    if (!pathname.startsWith("/formal/") && !pathname.startsWith("/api/") && pathname !== "/health") {
      const aliasPath = safeJoin(APP_ROOT, pathname);
      const aliasHit = aliasPath && tryResolveFile(aliasPath);
      if (aliasHit) {
        const isSettings = pathname === "/src/settings.ad377.json";
        return serveFile(req, res, aliasHit.file, aliasHit.size, isSettings ? "settings" : undefined);
      }
    }

    if (pathname.startsWith("/formal/")) {
      const m = resolveFormal(pathname);
      if (m) {
        const p = safeJoin(m.root, m.rel);
        const hit = p && tryResolveFile(p);
        if (hit) return serveFile(req, res, hit.file, hit.size);
      }
      // 本地没有 -> 反代 private-server 的同路径
      return proxyToBackend(req, res, pathname + u.search);
    }

    if (pathname.startsWith("/api/") || pathname === "/api") {
      const target = pathname.slice(4) || "/";
      return proxyToBackend(req, res, target + u.search);
    }

    // 兼容直接以 private-server 路由名访问（浏览器重写后的 xk-cn-reg 路径也会走 /api）
    if (pathname === "/serversV15" || pathname === "/notices" || pathname.startsWith("/ip/") || pathname === "/ver.json") {
      return proxyToBackend(req, res, pathname + u.search);
    }

    return send(res, 404, `not found: ${pathname}\n`);
  } catch (e) {
    log("handler error", e && e.stack ? e.stack : e);
    if (!res.headersSent) send(res, 500, `internal error: ${e.message}`);
    else try { res.end(); } catch {}
  }
});

server.on("clientError", (err, socket) => { try { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); } catch {} });
server.listen(PORT, HOST, () => {
  // --port 0 is useful for tests; log the actual bound port instead of 0.
  const address = server.address();
  const actualPort = address && typeof address === "object" ? address.port : PORT;
  log(`[local-host] http://${HOST}:${actualPort}/`);
  log(`[local-host] app  -> ${APP_ROOT}`);
  log(`[local-host] formal: local (server_root/remote/external) then proxy ${BACKEND}`);
  log(`[local-host] /api -> ${BACKEND}`);
});
