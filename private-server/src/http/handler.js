// 指尖像素城本地私服 HTTP 网关。
//
// 职责：
//   - 静态资源：CDN 根目录文件（ver.json / config/*.bin / 二维码 / 游戏圈图标）、
//     Cocos remote bundle、可选的客户端 app/ 目录。
//   - 游戏业务 HTTP：ip/addr、serversV15、notices、health。
//   - 所有响应加 CORS 头；OPTIONS 返回 204；GET 路由同时支持 HEAD。
//
// 导出：
//   createHttpHandler({ projectRoot, wsPort, store, config, dispatch, log })
//     -> async (req, res) => void
//
// 说明：
//   - 不依赖 express / 任何第三方包，只用 node: 内置模块。
//   - 签名常量与客户端 basepf.ts 一致（seriKey 固定）。
//   - serversV15 的 ds[].state：客户端源码 `SerState = { n2o3rmal: 0, close: 1 }`，
//     且 `xkfRecvSers` 仅在 `state != SerState.close` 时自动进入游戏、服务器列表 UI
//     在 `state === close` 时显示维护视图，因此“正常”值是 0，不是 1。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";

export const SERI_KEY = "t63m28VK1kypccnnD43qwYb2m";
export const DEFAULT_CHANNEL = "1023513_823";
// 见文件头注释：客户端 SerState.n2o3rmal = 0。
export const SERVER_STATE_NORMAL = 0;

const MAX_BODY_BYTES = 64 * 1024;

const MIME_BY_EXT = {
  ".json": "application/json",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".htm": "text/html",
  ".txt": "text/plain",
  ".atlas": "text/plain",
  ".fnt": "text/plain",
  ".xml": "application/xml",
  ".plist": "application/xml",
  ".bin": "application/octet-stream",
  ".astc": "application/octet-stream",
  ".pkm": "application/octet-stream",
  ".pvr": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".map": "application/json",
};

function mimeFor(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function md5Hex(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

function isLoopbackReq(req) {
  const ip = String(req?.socket?.remoteAddress || "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function applyCors(res, allowAuthHeaders = false) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    allowAuthHeaders ? "Content-Type, Authorization, X-Internal-Token" : "Content-Type",
  );
  res.setHeader("Access-Control-Max-Age", "600");
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isLoopbackAddress(addr) {
  if (typeof addr !== "string") return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function sanitizeAuthResult(result) {
  if (!result || typeof result !== "object") return { ok: false, error: "auth error" };
  if (result.ok) {
    return {
      ok: true,
      uid: result.uid,
      username: result.username,
      token: result.token,
      expiresAt: result.expiresAt,
    };
  }
  return {
    ok: false,
    error: result.error || "auth failed",
  };
}

function isGetLike(method) {
  return method === "GET" || method === "HEAD";
}

// 解析 URL 路径：拒绝编码后的 ..、反斜杠、NUL；过滤空段与 "."。
// 返回 null 表示请求路径非法（按 400 处理）。
function parseRequestUrl(req) {
  const raw = typeof req.url === "string" && req.url ? req.url : "/";
  const rawPath = raw.split("?", 1)[0];
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decodedPath.includes("\0") || decodedPath.includes("\\")) return null;
  const rawSegments = decodedPath.split("/");
  if (rawSegments.some((seg) => seg === "..")) return null;
  let url;
  try {
    url = new URL(raw, "http://localhost");
  } catch {
    return null;
  }
  return {
    pathname: decodedPath,
    segments: rawSegments.filter((seg) => seg !== "" && seg !== "."),
    query: url.searchParams,
  };
}

// 把若干路径段安全地拼到 root 下；返回 null 表示越界。
function safeJoin(root, segments) {
  const absRoot = path.resolve(root);
  const absPath = path.resolve(absRoot, ...segments);
  if (absPath !== absRoot && !absPath.startsWith(absRoot + path.sep)) return null;
  return absPath;
}

function sendJson(req, res, status, body, extraHeaders) {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Length", String(payload.length));
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  }
  if (req.method === "HEAD") res.end();
  else res.end(payload);
}

function sendMethodNotAllowed(req, res, allowed) {
  sendJson(req, res, 405, { error: "method not allowed" }, { Allow: allowed });
}

async function serveFile(req, res, absPath, contentType) {
  let stat;
  try {
    stat = await fs.promises.stat(absPath);
  } catch {
    sendJson(req, res, 404, { error: "not found" });
    return;
  }
  if (!stat.isFile()) {
    sendJson(req, res, 404, { error: "not found" });
    return;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType || mimeFor(absPath));
  res.setHeader("Content-Length", String(stat.size));
  res.setHeader("Last-Modified", stat.mtime.toUTCString());
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  try {
    await pipeline(fs.createReadStream(absPath), res);
  } catch {
    // 客户端提前断开或读取失败；头部一旦发出无法再改状态码。
    if (!res.headersSent && !res.destroyed) sendJson(req, res, 500, { error: "internal error" });
    else if (!res.destroyed) res.destroy();
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 读取 JSON body，限制大小；错误一律转成 HttpError。
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      // 继续消费请求体，避免客户端还在发送时连接行为异常；挂一个 error 监听防止未处理错误。
      req.on("error", () => {});
      req.resume();
      reject(new HttpError(413, "body too large"));
      return;
    }
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const onData = (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      if (tooLarge) {
        reject(new HttpError(413, "body too large"));
        return;
      }
      let data;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        reject(new HttpError(400, "invalid json"));
        return;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        reject(new HttpError(400, "invalid json"));
        return;
      }
      resolve(data);
    };
    const onError = () => {
      cleanup();
      reject(new HttpError(400, "body read error"));
    };
    const onAborted = () => {
      cleanup();
      reject(new HttpError(400, "body aborted"));
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}

function nonEmptyScalar(value) {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

// 校验 sign = md5(channel + date_time + account + seriKey)。
// 字段缺失/类型不对也按签名失败拒绝（客户端请求体见 pfctrl.ts bc1fgetSerList）。
function verifySignedBody(data) {
  const channel = nonEmptyScalar(data.channel);
  const account = nonEmptyScalar(data.account);
  const dateTime = nonEmptyScalar(data.date_time);
  const sign = typeof data.sign === "string" ? data.sign.toLowerCase() : "";
  if (!channel || !account || !dateTime || !/^[0-9a-f]{32}$/.test(sign)) {
    return { ok: false, reason: "missing or malformed fields" };
  }
  const expected = md5Hex(channel + dateTime + account + SERI_KEY);
  if (sign !== expected) return { ok: false, reason: "signature mismatch" };
  return { ok: true, channel, account, dateTime };
}

export function createHttpHandler({
  projectRoot,
  wsPort,
  store,
  config,
  dispatch,
  log,
  kickUid,
  onAccountDeleted,
  dispatchServers,
  authService,
  internalSecret,
} = {}) {
  if (!projectRoot) throw new Error("createHttpHandler: projectRoot is required");
  const root = path.resolve(projectRoot);
  const wsPortNumber = Number(wsPort);
  const port = Number.isFinite(wsPortNumber) && wsPortNumber > 0 ? wsPortNumber : wsPort;
  const configuredServers = Array.isArray(dispatchServers) && dispatchServers.length > 0
    ? dispatchServers
    : null;
  const hasAuth = Boolean(authService && typeof authService.verifyToken === "function");
  const configuredInternalSecret = typeof internalSecret === "string" && internalSecret.length > 0
    ? internalSecret
    : "";
  const logFn = typeof log === "function" ? log : () => {};
  const safeLog = (...args) => {
    try {
      logFn(...args);
    } catch {
      // 日志失败不能影响请求处理。
    }
  };

  // config/dispatch 目前 HTTP 层用不到，保留在签名里供将来健康检查/调试扩展。
  void config;
  void dispatch;

  function hasInternalAuth(req) {
    if (!internalSecretStr) return isLoopbackReq(req);
    const hdr = String(req.headers?.["x-internal-token"] || "").trim();
    return Boolean(hdr) && timingSafeStringEqual(hdr, internalSecretStr);
  }

  async function handleRegisterAccount(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    if (!isLoopbackReq(req) && (authMode === "token" || !hasInternalAuth(req))) {
      return sendJson(req, res, 403, { ok: false, error: "forbidden" });
    }
    if (!store || typeof store.getOrCreateAccount !== "function") {
      return sendJson(req, res, 503, { ok: false, error: "store unavailable" });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(req, res, err.status, { ok: false, error: err.message });
      return sendJson(req, res, 400, { ok: false, error: "invalid json" });
    }
    const uid = String(body?.uid ?? "").trim();
    if (!/^\d+$/.test(uid)) {
      return sendJson(req, res, 400, { ok: false, error: "invalid uid" });
    }
    const rawName = body?.username ?? body?.label ?? "";
    const username = typeof rawName === "string" ? rawName.trim().slice(0, 32) : "";
    const existing = typeof store.getAccount === "function" ? store.getAccount(uid) : null;
    const existingPlayers = existing && typeof store.listPlayers === "function" ? store.listPlayers(uid) : [];
    const acc = store.getOrCreateAccount(uid, {});
    let updated = false;
    // 已有角色时默认不覆盖账号名，避免进服前同步覆盖旧存档身份；无角色或尚未设置用户名时写入。
    if (username && (existingPlayers.length === 0 || !acc.username)) {
      acc.username = username;
      if (typeof store.saveAccount === "function") store.saveAccount(acc);
      updated = true;
    }
    return sendJson(req, res, 200, {
      ok: true,
      uid,
      username: acc.username || "",
      updated,
    });
  }

  async function handleDeleteAccount(req, res, uidParam) {
    if (req.method !== "DELETE") return sendMethodNotAllowed(req, res, "DELETE, OPTIONS");
    if (!isLoopbackReq(req) && !hasInternalAuth(req)) {
      return sendJson(req, res, 403, { ok: false, error: "forbidden" });
    }
    const uid = String(uidParam ?? "").trim();
    if (!/^\d+$/.test(uid)) {
      return sendJson(req, res, 400, { ok: false, error: "invalid uid" });
    }
    if (!store || typeof store.deleteAccount !== "function") {
      return sendJson(req, res, 503, { ok: false, error: "store unavailable" });
    }
    if (typeof kickUid === "function") {
      try { kickUid(uid, "账号已删除"); } catch (e) { safeLog(`[http] kickUid failed uid=${uid}: ${e.message}`); }
    }
    const result = store.deleteAccount(uid);
    if (result.rejected) {
      return sendJson(req, res, 400, { ok: false, error: "account cannot be deleted" });
    }
    if (!result.deleted) {
      return sendJson(req, res, 404, { ok: false, error: "account not found", uid });
    }
    if (typeof onAccountDeleted === "function" && result.playerIds.length > 0) {
      try {
        await onAccountDeleted(uid, result.playerIds);
      } catch (e) {
        safeLog(`[http] onAccountDeleted failed uid=${uid}: ${e && e.stack ? e.stack : e}`);
      }
    }
    safeLog(`[http] deleted account uid=${uid} players=${result.playerIds.join(",")}`);
    return sendJson(req, res, 200, {
      ok: true,
      uid,
      deletedPlayers: result.playerIds,
    });
  }

  const serverRoot = path.join(root, "server_root");
  const remoteRoot = path.join(root, "remote");
  const appRoot = path.join(root, "app");
  const externalRoot = path.join(root, "external");

  function handleFormal(req, res, segments) {
    // /formal/bilibili/ver.json
    if (segments.length === 3 && segments[1] === "bilibili" && segments[2] === "ver.json") {
      if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
      return serveFile(req, res, path.join(serverRoot, "ver.json"), "application/json");
    }
    // /formal/bilibili/xkbilibilicode.jpg
    if (segments.length === 3 && segments[1] === "bilibili" && segments[2] === "xkbilibilicode.jpg") {
      if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
      return serveFile(req, res, path.join(serverRoot, "xkbilibilicode.jpg"), "image/jpeg");
    }
    // /formal/bilibili/config/<name>.bin（忽略 ?v= 等查询串）
    if (segments.length === 4 && segments[1] === "bilibili" && segments[2] === "config") {
      const name = segments[3];
      if (!/\.bin$/i.test(name)) return sendJson(req, res, 404, { error: "not found" });
      if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
      const abs = safeJoin(path.join(serverRoot, "config"), [name]);
      if (!abs) return sendJson(req, res, 400, { error: "bad path" });
      return serveFile(req, res, abs, "application/octet-stream");
    }
    // /formal/bilibili/remote/**
    if (segments.length >= 4 && segments[1] === "bilibili" && segments[2] === "remote") {
      if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
      const abs = safeJoin(remoteRoot, segments.slice(3));
      if (!abs) return sendJson(req, res, 400, { error: "bad path" });
      return serveFile(req, res, abs);
    }
    // /formal/newwxxk/xkclubimg.png
    if (segments.length === 3 && segments[1] === "newwxxk" && segments[2] === "xkclubimg.png") {
      if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
      const abs = path.join(
        externalRoot,
        "cdn-dhxk.akbing.com",
        "formal",
        "newwxxk",
        "xkclubimg.png",
      );
      return serveFile(req, res, abs, "image/png");
    }
    return sendJson(req, res, 404, { error: "not found" });
  }

  function handleXk(req, res, segments) {
    if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
    const rest = segments.slice(1);
    let abs;
    if (rest.length === 0) {
      abs = path.join(appRoot, "index.html");
    } else {
      abs = safeJoin(appRoot, rest);
      if (!abs) return sendJson(req, res, 400, { error: "bad path" });
    }
    return serveFile(req, res, abs);
  }

  function clientWsHost(req) {
    // 通过 local-host 代理访问时，/api/serversV15 会带 x-forwarded-host（浏览器看到的 host:port）；
    // 直连 private-server 时回退到 req.headers.host，最后才是 127.0.0.1。
    const fh = String((req.headers && (req.headers["x-forwarded-host"] || req.headers["x-real-host"] || req.headers.host)) || "");
    if (fh) {
      try { const u = new URL("http://" + fh.split(",")[0].trim()); if (u.hostname) return u.hostname; } catch {}
      const first = fh.split(",")[0].trim();
      if (first) return first.replace(/:\d+$/, "");
    }
    return "127.0.0.1";
  }

  async function handleServersV15(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) {
        safeLog(`[http] ${req.method} ${req.url} rejected: ${err.message}`);
        return sendJson(req, res, err.status, { error: err.message });
      }
      throw err;
    }
    const verified = verifySignedBody(body);
    if (!verified.ok) {
      safeLog(`[http] bad sign POST ${req.url} (serversV15): ${verified.reason}`);
      return sendJson(req, res, 400, { error: "bad sign" });
    }
    // 客户端选服流程会先拿到 tags（bc1fgetSerTag），再用 {ms_id,p,pf} 请求该 tag 的服务器列表，
    // 期望响应 data = { ms_id, sl: [server...] }（不是 ds/pld 结构）。
    const isTagRequest = body && body.ms_id !== undefined && body.ms_id !== null && (body.pf !== undefined || body.p !== undefined);
    if (isTagRequest) {
      const tagPf = String(body.pf || "xkbeta");
      if (configuredServers) {
        const rendered = configuredServers.map((entry) => renderServerEntry(req, entry));
        const filtered = rendered.filter((entry) => entry.pf === tagPf);
        // 若请求的 tag pf 在配置列表中无匹配项，回退到全量列表，避免选服 UI 空白。
        return sendJson(req, res, 200, {
          data: {
            ms_id: body.ms_id,
            sl: filtered.length > 0 ? filtered : rendered,
          },
        });
      }
      return sendJson(req, res, 200, {
        data: {
          ms_id: body.ms_id,
          sl: [localServerEntry(req, tagPf, "本地服")],
        },
      });
    }
    if (configuredServers) {
      const ds = configuredServers.map((entry) => renderServerEntry(req, entry));
      const ms = {};
      for (const entry of ds) {
        const sid = Number(entry.sid) || 1;
        ms[entry.pf] = Math.max(ms[entry.pf] || 0, sid);
      }
      return sendJson(req, res, 200, {
        data: {
          pld: [],
          // 只有全部节点均为 wss 时才置顶层 wss，避免混合集群中普通 ws 节点被强转 wss://
          wss: ds.length > 0 && ds.every((entry) => entry.isWss),
          wh: 0,
          ms,
          ds,
        },
      });
    }
    // 初始服务器列表：ms 是各 pf 的最大数量，客户端 xkfGetSrTags 会按 s4e5rver_cfg[3]
    // 的 pf/ifshow 生成选服标签；只有 ms 含 xkbeta 这类 ifshow=0 的 pf 时列表才不会为空。
    return sendJson(req, res, 200, {
      data: {
        pld: [],
        wss: false,
        wh: 0,
        ms: { xkbeta: 100 },
        ds: [localServerEntry(req, "xkbeta", "本地服")],
      },
    });
  }

  function renderServerEntry(req, entry) {
    const entryHost = typeof entry.h === "string" && entry.h.trim() !== "" ? entry.h.trim() : "auto";
    const entryPort = Number(entry.port);
    return {
      pf: entry.pf || "xkbeta",
      sid: Number(entry.sid) || 1,
      sn: entry.sn || `服务器${entry.sid || 1}`,
      h: entryHost === "auto" ? clientWsHost(req) : entryHost,
      port: Number.isFinite(entryPort) && entryPort > 0 ? entryPort : port,
      state: entry.state === 1 ? 1 : SERVER_STATE_NORMAL,
      isWss: Boolean(entry.isWss),
      isOpen: entry.isOpen !== false,
      is_full: Boolean(entry.is_full),
      new: Boolean(entry.new),
      role: [],
      roleLv: 0,
      ot: 0,
    };
  }

  function localServerEntry(req, pf, sn) {
    return {
      pf: pf || "xkbeta",
      sid: 1,
      sn: sn || "本地服",
      h: clientWsHost(req),
      port,
      state: SERVER_STATE_NORMAL,
      isWss: false,
      isOpen: true,
      is_full: false,
      new: false,
      role: [],
      roleLv: 0,
      ot: 0,
    };
  }

  async function handleNotices(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) {
        safeLog(`[http] ${req.method} ${req.url} rejected: ${err.message}`);
        return sendJson(req, res, err.status, { error: err.message });
      }
      throw err;
    }
    const verified = verifySignedBody(body);
    if (!verified.ok) {
      safeLog(`[http] bad sign POST ${req.url} (notices): ${verified.reason}`);
      return sendJson(req, res, 400, { error: "bad sign" });
    }
    return sendJson(req, res, 200, { data: [] });
  }

  function handleIpAddr(req, res, query) {
    if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
    const dateTime = query.get("date_time");
    const sign = query.get("sign");
    const expected =
      typeof dateTime === "string" && dateTime.length > 0 ? md5Hex(dateTime + SERI_KEY) : null;
    const signOk =
      expected !== null &&
      typeof sign === "string" &&
      sign.toLowerCase() === expected;
    if (!signOk) {
      safeLog(`[http] bad sign GET ${req.url} (ip/addr)`);
      return sendJson(req, res, 400, { error: "bad sign" });
    }
    return sendJson(req, res, 200, {
      data: { city_name: "Local", region_name: "Local", country_name: "CN" },
    });
  }

  function handleHealth(req, res) {
    if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
    let httpPort = null;
    if (req.socket && typeof req.socket.localPort === "number") httpPort = req.socket.localPort;
    return sendJson(req, res, 200, { ok: true, http: httpPort, wsPort: port });
  }

  async function handleAuthRegister(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(req, res, err.status, { ok: false, error: err.message });
      return sendJson(req, res, 400, { ok: false, error: "invalid json" });
    }
    const meta = body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)
      ? body.meta
      : undefined;
    const result = authService.register(body.username, body.password, meta);
    const status = result?.status || (result?.ok ? 201 : 400);
    return sendJson(req, res, status, sanitizeAuthResult(result));
  }

  async function handleAuthLogin(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(req, res, err.status, { ok: false, error: err.message });
      return sendJson(req, res, 400, { ok: false, error: "invalid json" });
    }
    const result = authService.login(body.username, body.password);
    const status = result?.status || (result?.ok ? 200 : 401);
    return sendJson(req, res, status, sanitizeAuthResult(result));
  }

  function handleAuthMe(req, res) {
    if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
    const authHeader = String((req.headers && req.headers.authorization) || "");
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !match[1].trim()) {
      return sendJson(req, res, 401, { ok: false, error: "missing bearer token" });
    }
    const verified = authService.verifyToken(match[1].trim());
    if (!verified.ok) {
      const code = verified.reason === "account_banned" ? 403 : 401;
      return sendJson(req, res, code, { ok: false, error: verified.reason || "invalid token" });
    }
    if (store && typeof store.getAccount === "function") {
      const acc = store.getAccount(verified.uid);
      if (!acc) return sendJson(req, res, 401, { ok: false, error: "account not found" });
      if (acc.banned === true) return sendJson(req, res, 403, { ok: false, error: "account is banned" });
    }
    return sendJson(req, res, 200, {
      ok: true,
      uid: verified.uid,
      username: verified.username,
      exp: verified.exp,
    });
  }

  async function handleInternalVerifyToken(req, res) {
    if (req.method !== "POST") return sendMethodNotAllowed(req, res, "POST, OPTIONS");
    if (configuredInternalSecret) {
      const headerToken = String((req.headers && req.headers["x-internal-token"]) || "");
      if (!timingSafeStringEqual(headerToken, configuredInternalSecret)) {
        return sendJson(req, res, 403, { ok: false, error: "forbidden" });
      }
    } else if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
      return sendJson(req, res, 403, { ok: false, error: "forbidden" });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(req, res, err.status, { ok: false, error: err.message });
      return sendJson(req, res, 400, { ok: false, error: "invalid json" });
    }
    if (typeof body.token !== "string" || !body.token.trim()) {
      return sendJson(req, res, 400, { ok: false, error: "token is required" });
    }
    const verified = authService.verifyToken(body.token.trim());
    if (!verified.ok) {
      const code = verified.reason === "account_banned" ? 403 : 401;
      return sendJson(req, res, code, { ok: false, reason: verified.reason || "invalid_token" });
    }
    if (store && typeof store.getAccount === "function") {
      const acc = store.getAccount(verified.uid);
      if (!acc) return sendJson(req, res, 401, { ok: false, reason: "account_not_found" });
      if (acc.banned === true) return sendJson(req, res, 403, { ok: false, reason: "banned" });
    }
    return sendJson(req, res, 200, {
      ok: true,
      uid: verified.uid,
      username: verified.username,
      exp: verified.exp,
    });
  }

  function handleRoot(req, res) {
    if (!isGetLike(req.method)) return sendMethodNotAllowed(req, res, "GET, HEAD, OPTIONS");
    const endpoints = [
      "/formal/bilibili/**",
      "/formal/newwxxk/xkclubimg.png",
      "/xk/**",
      "/ip/addr",
      "/serversV15",
      "/notices",
      "/health",
    ];
    if (hasAuth) {
      endpoints.push("/auth/register", "/auth/login", "/auth/me", "/internal/verify-token");
    }
    return sendJson(req, res, 200, {
      ok: true,
      service: "指尖像素城本地私服 HTTP 网关",
      wsPort: port,
      endpoints,
    });
  }

  async function route(req, res) {
    const method = (req.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }
    const parsed = parseRequestUrl(req);
    if (!parsed) {
      safeLog(`[http] bad path ${method} ${req.url}`);
      sendJson(req, res, 400, { error: "bad path" });
      return;
    }
    const { segments, query } = parsed;

    if (segments.length === 0) return handleRoot(req, res);
    if (segments[0] === "formal") return handleFormal(req, res, segments);
    if (segments[0] === "xk") return handleXk(req, res, segments);
    if (segments.length === 2 && segments[0] === "ip" && segments[1] === "addr") {
      return handleIpAddr(req, res, query);
    }
    if (segments.length === 1 && segments[0] === "serversV15") return handleServersV15(req, res);
    if (segments.length === 1 && segments[0] === "notices") return handleNotices(req, res);
    if (hasAuth && segments.length === 2 && segments[0] === "auth") {
      if (segments[1] === "register") return handleAuthRegister(req, res);
      if (segments[1] === "login") return handleAuthLogin(req, res);
      if (segments[1] === "me") return handleAuthMe(req, res);
    }
    if (hasAuth && segments.length === 2 && segments[0] === "internal" && segments[1] === "verify-token") {
      return handleInternalVerifyToken(req, res);
    }
    if (segments.length === 1 && segments[0] === "accounts") return handleRegisterAccount(req, res);
    if (segments.length === 2 && segments[0] === "accounts") return handleDeleteAccount(req, res, segments[1]);
    if (segments.length === 1 && segments[0] === "health") return handleHealth(req, res);
    return sendJson(req, res, 404, { error: "not found" });
  }

  return async function handler(req, res) {
    applyCors(res, hasAuth);
    try {
      await route(req, res);
    } catch (err) {
      safeLog(
        `[http] handler error ${req.method} ${req.url}: ${err && err.stack ? err.stack : err}`,
      );
      if (!res.headersSent) sendJson(req, res, 500, { error: "internal error" });
      else if (!res.writableEnded) res.end();
    }
  };
}

export default createHttpHandler;
