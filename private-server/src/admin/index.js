// 指尖像素城 · 独立管理后台 HTTP 服务
//
// 默认监听 127.0.0.1:8091；零外部依赖，仅使用 Node 内置模块。
// 安全策略：
//   - admin.json 仅保存 scrypt 哈希（mode 0o600），绝不落盘明文密码
//   - 任何 API 均不返回 passwordHash / session token
//   - POST /api/login 签发 HttpOnly; SameSite=Strict 随机 32 字节会话 Cookie（12h 过期）
//   - 按客户端 IP 限制登录失败速率（60s 内失败 10 次后返回 429）
//   - 除 /api/login 与 /api/health 外，所有 /api/* 均要求有效会话
//   - 变更类请求校验 Origin / Referer 与 Host 一致（防 CSRF）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  CURRENCY_NAMES,
  ensureCore,
  toInt,
  itemConfig,
  itemClass,
  bagTypeForBase,
  bagItemView,
  addBagItem,
  bagCount,
  addHeroByBase,
  heroPower,
  applyPlayerLevelUp,
  pushPlayerLevelUp,
  readConfig,
} from "../systems/core/state.js";
import { playerInfo } from "../systems/core/player.js";
import { heroList } from "../systems/core/hero.js";
import { refreshMainTaskDerived, guideTaskList } from "../systems/core/task.js";
import { ADMIN_HTML } from "./ui.js";

const COOKIE_NAME = "xk_admin_sid";
const SESSION_TTL_MS = 12 * 3600 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_FAILS = 10;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CURRENCY_TOTAL = 2099999999;
const MAX_CURRENCY_ADD = 2000000000;
const MAX_ITEM_ADD = 999999;
const MAX_EQUIP_ADD = 20;
const MAX_HERO_ADD = 20;
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

const CURRENCY_LABELS = {
  1: "星钻",
  2: "金币",
  3: "英雄经验",
  4: "魔王经验",
  5: "线索点",
  6: "英雄碎片",
  7: "体力",
  8: "竞技分",
  9: "声望",
  10: "贡献",
  11: "玉石",
  12: "绑定金币",
  13: "VIP经验",
  14: "星币",
  15: "战功",
  34: "魔王币/木材",
  35: "繁荣度",
  36: "城市经验",
};

// ---------- 自包含密码工具（scrypt + timingSafeEqual） ----------

function hashPassword(password) {
  const pw = String(password ?? "");
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, hashHex] = parts;
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;
  try {
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    if (salt.length < 8 || expected.length < 16) return false;
    const derived = crypto.scryptSync(password, salt, expected.length);
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function generateRandomPassword(length = 18) {
  const targetLen = Math.max(12, Math.trunc(Number(length) || 18));
  const limit = Math.floor(256 / PASSWORD_ALPHABET.length) * PASSWORD_ALPHABET.length;
  let out = "";
  while (out.length < targetLen) {
    const bytes = crypto.randomBytes(targetLen);
    for (let i = 0; i < bytes.length && out.length < targetLen; i++) {
      if (bytes[i] < limit) out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
    }
  }
  return out;
}

function timingSafeStringEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? ""), "utf8").digest();
  const hb = crypto.createHash("sha256").update(String(b ?? ""), "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ---------- 原子文件写入 ----------

function atomicWriteFile(filePath, text, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd;
  let renamed = false;
  try {
    fd = fs.openSync(tmp, "wx", mode);
    fs.writeFileSync(fd, text, { encoding: "utf8" });
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, filePath);
    renamed = true;
    try { fs.chmodSync(filePath, mode); } catch {}
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (!renamed) {
      try { fs.unlinkSync(tmp); } catch {}
    }
    throw err;
  }
}

// ---------- 运行时设置（共享可变对象） ----------

export function loadRuntimeSettings(
  dataDir,
  defaults = { gmEnabled: true, defaultAllowNewUsers: true },
) {
  const filePath = dataDir ? path.join(path.resolve(dataDir), "runtime-settings.json") : null;
  const settings = {
    gmEnabled: defaults && typeof defaults.gmEnabled === "boolean" ? defaults.gmEnabled : true,
    defaultAllowNewUsers:
      defaults && typeof defaults.defaultAllowNewUsers === "boolean"
        ? defaults.defaultAllowNewUsers
        : true,
    save() {
      if (!filePath) return;
      const payload = {
        gmEnabled: Boolean(settings.gmEnabled),
        defaultAllowNewUsers: Boolean(settings.defaultAllowNewUsers),
        updatedAt: new Date().toISOString(),
      };
      atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
    },
  };

  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.gmEnabled === "boolean") settings.gmEnabled = parsed.gmEnabled;
        if (typeof parsed.defaultAllowNewUsers === "boolean") {
          settings.defaultAllowNewUsers = parsed.defaultAllowNewUsers;
        }
      }
    } catch {
      // 文件损坏时回退默认值，不阻断启动
    }
  }
  return settings;
}

// ---------- 管理员凭据加载 / 初始化 ----------

function resolveAdminCredentials({ dataDir, username, password, log }) {
  const effectiveUsername = String(username || "admin").trim() || "admin";
  const configuredPassword = typeof password === "string" ? password : "";
  if (configuredPassword.length > 0) {
    return {
      username: effectiveUsername,
      passwordHash: hashPassword(configuredPassword),
      generatedPassword: null,
    };
  }

  const adminFile = dataDir ? path.join(path.resolve(dataDir), "admin.json") : null;
  if (adminFile && fs.existsSync(adminFile)) {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(adminFile, "utf8"));
    } catch (e) {
      if (e && e.code && e.code !== "ENOENT") throw e;
      parsed = null;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.passwordHash === "string" &&
      parsed.passwordHash.startsWith("scrypt$")
    ) {
      const storedUser = typeof parsed.username === "string" && parsed.username.trim()
        ? parsed.username.trim()
        : effectiveUsername;
      try {
        log(`[admin] 已加载管理员凭据 (${adminFile}, username=${storedUser})；如需重置请删除 data/admin.json 或在配置中设置 admin.password`);
      } catch {}
      return {
        username: storedUser,
        passwordHash: parsed.passwordHash,
        generatedPassword: null,
      };
    }
    try {
      log(`[admin] ${adminFile} 格式无效，将重新生成随机管理员密码并仅保存哈希`);
    } catch {}
  }

  const generatedPassword = generateRandomPassword(18);
  const passwordHash = hashPassword(generatedPassword);
  if (adminFile) {
    const record = {
      username: effectiveUsername,
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    atomicWriteFile(adminFile, `${JSON.stringify(record, null, 2)}\n`, 0o600);
    try {
      log(`[admin] 初始管理员哈希已保存至 ${adminFile} (0600, username=${effectiveUsername})；如需重置请删除 data/admin.json 或在配置中设置 admin.password`);
    } catch {}
  }
  return {
    username: effectiveUsername,
    passwordHash,
    generatedPassword,
  };
}

// ---------- Store 遍历与角色投影 ----------

function isSystemUid(uid) {
  return String(uid ?? "").startsWith("__xk_");
}

function readStoreIds(store) {
  const accountUids = new Set();
  const playerIds = new Set();
  if (!store) return { accountUids: [], playerIds: [] };

  try {
    if (typeof store.listAccounts === "function") {
      for (const acc of store.listAccounts() || []) {
        const uid = String(acc?.uid ?? "").trim();
        if (uid && !isSystemUid(uid)) accountUids.add(uid);
      }
    }
  } catch {}

  let storeFile = null;
  try {
    storeFile = store.stats?.()?.file || null;
  } catch {}
  if (storeFile && fs.existsSync(storeFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(storeFile, "utf8"));
      if (raw && typeof raw === "object") {
        if (raw.accounts && typeof raw.accounts === "object") {
          for (const key of Object.keys(raw.accounts)) {
            const uid = String(raw.accounts[key]?.uid ?? key).trim();
            if (uid && !isSystemUid(uid)) accountUids.add(uid);
          }
        }
        if (raw.players && typeof raw.players === "object") {
          for (const [key, val] of Object.entries(raw.players)) {
            const uid = String(val?.uid ?? "").trim();
            if (uid && isSystemUid(uid)) continue;
            const pid = toInt(val?.id ?? key, 0);
            if (pid > 0) playerIds.add(pid);
          }
        }
      }
    } catch {}
  }

  return {
    accountUids: [...accountUids],
    playerIds: [...playerIds],
  };
}

function getAllNonSystemEntries(store) {
  const { accountUids, playerIds } = readStoreIds(store);
  const accounts = [];
  const seenAccounts = new Set();
  const players = [];
  const seenPlayers = new Set();

  for (const uid of accountUids) {
    const acc = store.getAccount?.(uid);
    if (!acc || isSystemUid(acc.uid)) continue;
    if (!seenAccounts.has(acc.uid)) {
      seenAccounts.add(acc.uid);
      accounts.push(acc);
    }
    const owned = store.listPlayers?.(acc.uid) || [];
    for (const p of owned) {
      if (!p || isSystemUid(p.uid)) continue;
      if (!seenPlayers.has(p.id)) {
        seenPlayers.add(p.id);
        players.push(p);
      }
    }
  }

  for (const pid of playerIds) {
    if (seenPlayers.has(pid)) continue;
    const p = store.getPlayer?.(pid);
    if (!p || isSystemUid(p.uid)) continue;
    seenPlayers.add(p.id);
    players.push(p);
    if (!seenAccounts.has(p.uid)) {
      const acc = store.getAccount?.(p.uid);
      if (acc && !isSystemUid(acc.uid)) {
        seenAccounts.add(acc.uid);
        accounts.push(acc);
      }
    }
  }

  return { accounts, players };
}

function resolveAllowGm(account, runtimeSettings) {
  const explicit = typeof account?.allowGm === "boolean" ? account.allowGm : null;
  const effective = explicit !== null ? explicit : Boolean(runtimeSettings?.defaultAllowNewUsers ?? true);
  return { allowGm: effective, allowGmExplicit: explicit };
}

function authUsernameOf(account) {
  return String(account?.auth?.username || account?.username || "");
}

function heroTable(config) {
  const tbl = readConfig(config, "h4e5ro_cfg");
  return tbl && tbl["2"] && typeof tbl["2"] === "object" ? tbl["2"] : {};
}

function heroGridCap(player, config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["1"];
  let initGrid = 300;
  if (tbl && typeof tbl === "object") {
    for (const row of Object.values(tbl)) {
      if (row && row.k2e3y === "init_gird_count") {
        const val = toInt(row.v2a3l, 0);
        if (val > 0) initGrid = val;
        break;
      }
    }
  }
  const stored = toInt(player?.state?.heroExt?.heroGridCount, 0);
  return Math.max(initGrid, stored);
}

function expLevelRange(config) {
  const tbl = readConfig(config, "e4x5p_cfg")?.["1"] || {};
  const levels = Object.keys(tbl).map((k) => toInt(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  return {
    minLevel: levels.length ? levels[0] : 1,
    maxLevel: levels.length ? levels[levels.length - 1] : 300,
  };
}

function projectUserRow(account, player, hub, runtimeSettings) {
  const { allowGm, allowGmExplicit } = resolveAllowGm(account, runtimeSettings);
  const core = player?.state?.core;
  const cur = core?.currency || {};
  const ml = player?.state?.battle?.mainline;
  const heroes = Array.isArray(core?.heroes?.list) ? core.heroes.list : [];
  const online = Boolean(player && hub && typeof hub.isOnline === "function" && hub.isOnline(player.id));
  return {
    uid: String(player?.uid ?? account?.uid ?? ""),
    authUsername: authUsernameOf(account),
    playerId: player ? toInt(player.id, 0) : null,
    name: player ? String(player.name ?? "") : "",
    level: player ? toInt(player.level, 1) : 0,
    diamond: player ? toInt(cur.g2o3ld, 0) : 0,
    coin: player ? toInt(cur.c2o3in, 0) : 0,
    heroCount: heroes.length,
    stage: player ? toInt(ml?.guard, 0) : 0,
    online,
    banned: Boolean(account?.banned),
    allowGm,
    allowGmExplicit,
    createdAt: player ? player.createdAt ?? account?.createdAt ?? 0 : account?.createdAt ?? 0,
  };
}

function projectUserDetail(account, player, hub, config, runtimeSettings) {
  const base = projectUserRow(account, player, hub, runtimeSettings);
  const core = player?.state?.core || {};
  const cur = core.currency || {};
  const heroCfg = heroTable(config);

  const currencies = [];
  const featuredIds = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 34, 35, 36]);
  for (let id = 1; id < CURRENCY_NAMES.length; id++) {
    const key = CURRENCY_NAMES[id];
    if (!key) continue;
    const value = toInt(cur[key], 0);
    if (featuredIds.has(id) || value > 0) {
      currencies.push({
        id,
        key,
        label: CURRENCY_LABELS[id] || key,
        value,
      });
    }
  }

  const rawHeroes = Array.isArray(core?.heroes?.list) ? core.heroes.list : [];
  const heroes = rawHeroes.map((h) => {
    const bid = toInt(h?.b2a3se_id, 0);
    const cfg = heroCfg[String(bid)];
    return {
      id: toInt(h?.i2d, 0),
      baseId: bid,
      name: cfg?.n2a3me ? String(cfg.n2a3me) : `英雄${bid}`,
      level: toInt(h?.l2e3vel, 1),
      star: toInt(h?.s2t3ar, 1),
      color: toInt(h?.c2o3lor, 0),
      fc: toInt(h?.f2c, 0),
    };
  });

  const bagItems = Array.isArray(core?.bag?.items) ? core.bag.items : [];
  const bagTotalNum = bagItems.reduce((sum, it) => sum + Math.max(0, toInt(it?.n2u3m, 0)), 0);

  const cityState = player?.state?.battle?.city || player?.state?.city;
  const buildings = Array.isArray(cityState?.buildings) ? cityState.buildings : [];
  const officerLv = Math.max(1, toInt(player?.state?.economy?.officer?.level, 1));
  const now = Math.floor(Date.now() / 1000);
  let workingCount = 0;
  let toRepairCount = 0;
  let buildingProsperity = 0;
  for (const b of buildings) {
    const st = toInt(b?.state, 0);
    const endAt = toInt(b?.finish_tick ?? b?.endTime ?? b?.endAt, 0);
    if (st === 2 || st === 4 || st === 6) {
      if (!endAt || endAt > now) workingCount++;
    } else if (st === 1) {
      toRepairCount++;
    }
    buildingProsperity += Math.max(0, toInt(b?.prosperity, 0));
  }

  const ml = player?.state?.battle?.mainline || {};
  return {
    ...base,
    sex: toInt(player.sex, 1),
    exp: toInt(cur.e2x3p, 0),
    vipLev: toInt(core.vipLev, 0),
    lastLoginAt: player.lastLoginAt ?? account?.lastLoginAt ?? 0,
    currencies,
    heroes,
    bagItemCount: bagItems.length,
    bagTotalNum,
    bagCapacity: toInt(core?.bag?.capacity, 1000),
    stageDetail: {
      guard: toInt(ml.guard, 0),
      city: toInt(ml.city, 1),
      chapter: toInt(ml.chapter, 0),
    },
    city: {
      officerLv,
      buildingCount: buildings.length,
      workingCount,
      toRepairCount,
      prosperity: Math.max(buildingProsperity, toInt(cur.prosperity, 0)),
    },
  };
}

function sanitizeDispatchServers(list) {
  if (!Array.isArray(list)) return [];
  return list.map((s) => ({
    sid: s?.sid,
    sn: String(s?.sn ?? ""),
    pf: String(s?.pf ?? ""),
    h: String(s?.h ?? "auto"),
    port: Number(s?.port ?? 0),
    isWss: Boolean(s?.isWss),
    state: Number(s?.state ?? 0),
    isOpen: s?.isOpen !== false,
    is_full: Boolean(s?.is_full),
    new: Boolean(s?.new),
  }));
}

// ---------- HTTP 工具 ----------

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
}

function sendJson(res, status, payload, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.statusCode = status;
  res.end(`${JSON.stringify(payload)}\n`);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (total === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return reject(Object.assign(new Error("请求体必须是 JSON 对象"), { status: 400 }));
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error("JSON 格式无效"), { status: 400 }));
      }
    });
    req.on("error", (err) => reject(err));
  });
}

function checkCsrf(req) {
  const host = String(req.headers.host || "").trim().toLowerCase();
  const origin = req.headers.origin;
  if (origin !== undefined) {
    try {
      const u = new URL(String(origin));
      if (!host || u.host.toLowerCase() !== host) return false;
    } catch {
      return false;
    }
    return true;
  }
  const referer = req.headers.referer;
  if (referer !== undefined) {
    try {
      const u = new URL(String(referer));
      if (!host || u.host.toLowerCase() !== host) return false;
    } catch {
      return false;
    }
    return true;
  }
  return true;
}

function parseStrictPositiveInt(raw) {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function parseStrictNonNegInt(raw) {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function resolveNonSystemPlayer(store, rawPlayerId) {
  const s = String(rawPlayerId ?? "").trim();
  if (!/^\d+$/.test(s)) return { error: "无效的角色 ID", status: 400 };
  const pid = Number(s);
  if (!Number.isSafeInteger(pid) || pid <= 0) return { error: "无效的角色 ID", status: 400 };
  const player = store?.getPlayer?.(pid);
  if (!player || isSystemUid(player.uid)) return { error: "角色不存在", status: 404 };
  const account = store?.getAccount?.(player.uid) || { uid: player.uid };
  return { player, account };
}

function pushPlayerInfoLive(hub, player, account, config, store) {
  if (!hub || typeof hub.sendToPlayer !== "function") return;
  if (typeof hub.isOnline === "function" && !hub.isOnline(player.id)) return;
  const view = playerInfo({ player, account, config, store });
  if (view) hub.sendToPlayer(player.id, 11101, view);
}

// ---------- 主入口 ----------

export async function startAdminServer({
  host = "127.0.0.1",
  port = 8091,
  username = "admin",
  password = "",
  dataDir,
  store,
  config,
  protocol: _protocol,
  hub,
  scheduler,
  dispatchServers = [],
  mode = "all",
  runtimeSettings,
  kickUid,
  setUserPassword,
  log = console.log,
} = {}) {
  const logger = typeof log === "function" ? log : () => {};
  const startedAt = Date.now();
  const rt = runtimeSettings || loadRuntimeSettings(dataDir);
  const creds = resolveAdminCredentials({ dataDir, username, password, log: logger });

  const sessions = new Map();
  const loginFailures = new Map();

  function sweepExpiredSessions(now) {
    for (const [token, sess] of sessions) {
      if (!sess || sess.expiresAt <= now) sessions.delete(token);
    }
  }

  function checkRateLimit(ip, now) {
    if (loginFailures.size > 1000) {
      for (const [k, rec] of loginFailures) {
        if (rec.resetAt <= now) loginFailures.delete(k);
      }
    }
    const rec = loginFailures.get(ip);
    if (!rec || rec.resetAt <= now) return { blocked: false, retryAfterSec: 0 };
    if (rec.count >= RATE_MAX_FAILS) {
      return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  function recordLoginFailure(ip, now) {
    let rec = loginFailures.get(ip);
    if (!rec || rec.resetAt <= now) {
      rec = { count: 0, resetAt: now + RATE_WINDOW_MS };
      loginFailures.set(ip, rec);
    }
    rec.count += 1;
  }

  function getSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token) return null;
    const now = Date.now();
    const sess = sessions.get(token);
    if (!sess || sess.expiresAt <= now) {
      if (sess) sessions.delete(token);
      return null;
    }
    return { token, sess };
  }

  function buildCookieHeader(token, maxAgeSec, req) {
    const parts = [
      `${COOKIE_NAME}=${token}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${maxAgeSec}`,
    ];
    if (req.socket?.encrypted) parts.push("Secure");
    return parts.join("; ");
  }

  async function handleRequest(req, res) {
    const method = String(req.method || "GET").toUpperCase();
    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch {
      return sendJson(res, 400, { ok: false, error: "请求地址无效" });
    }
    const pathname = url.pathname;

    // 静态 UI 页面
    if ((pathname === "/" || pathname === "/index.html") && method === "GET") {
      setSecurityHeaders(res);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      );
      res.setHeader("Cache-Control", "no-store");
      res.statusCode = 200;
      res.end(ADMIN_HTML);
      return;
    }
    if (pathname === "/favicon.ico" && method === "GET") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (!pathname.startsWith("/api/")) {
      return sendJson(res, 404, { ok: false, error: "未找到页面" });
    }

    // 变更请求 CSRF 防护
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method) && !checkCsrf(req)) {
      return sendJson(res, 403, { ok: false, error: "CSRF 校验失败：来源与主机不匹配" });
    }

    // 公开端点：health / login
    if (pathname === "/api/health" && method === "GET") {
      return sendJson(res, 200, {
        ok: true,
        mode,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      });
    }

    if (pathname === "/api/login" && method === "POST") {
      const now = Date.now();
      sweepExpiredSessions(now);
      const ip = String(req.socket?.remoteAddress || "unknown");
      const rl = checkRateLimit(ip, now);
      if (rl.blocked) {
        return sendJson(
          res,
          429,
          { ok: false, error: "登录失败次数过多，请稍后再试" },
          { "Retry-After": String(rl.retryAfterSec) },
        );
      }
      const body = await readJsonBody(req);
      const userIn = typeof body.username === "string" ? body.username.trim() : "";
      const passIn = typeof body.password === "string" ? body.password : "";
      const userOk = timingSafeStringEqual(userIn, creds.username);
      const passOk = verifyPassword(passIn, creds.passwordHash);
      if (!userOk || !passOk) {
        recordLoginFailure(ip, now);
        return sendJson(res, 401, { ok: false, error: "用户名或密码错误" });
      }
      loginFailures.delete(ip);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, {
        username: creds.username,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS,
      });
      return sendJson(
        res,
        200,
        { ok: true, username: creds.username },
        { "Set-Cookie": buildCookieHeader(token, Math.floor(SESSION_TTL_MS / 1000), req) },
      );
    }

    // 其余所有 /api/* 强制要求有效会话
    const auth = getSession(req);
    if (!auth) {
      return sendJson(res, 401, { ok: false, error: "未登录或会话已过期" });
    }

    if (pathname === "/api/logout" && method === "POST") {
      sessions.delete(auth.token);
      return sendJson(
        res,
        200,
        { ok: true },
        { "Set-Cookie": buildCookieHeader("", 0, req) },
      );
    }

    if (pathname === "/api/overview" && method === "GET") {
      const { accounts, players } = getAllNonSystemEntries(store);
      const jobs = typeof scheduler?.listJobs === "function" ? scheduler.listJobs() : [];
      return sendJson(res, 200, {
        mode,
        onlineCount: typeof hub?.onlineCount === "function" ? hub.onlineCount() : 0,
        accountCount: accounts.length,
        playerCount: players.length,
        schedulerJobs: Array.isArray(jobs) ? jobs : [],
        runtimeSettings: {
          gmEnabled: Boolean(rt.gmEnabled),
          defaultAllowNewUsers: Boolean(rt.defaultAllowNewUsers),
        },
        servers: sanitizeDispatchServers(dispatchServers),
      });
    }

    if (pathname === "/api/settings" && method === "PATCH") {
      const body = await readJsonBody(req);
      let changed = false;
      if (body.gmEnabled !== undefined) {
        if (typeof body.gmEnabled !== "boolean") {
          return sendJson(res, 400, { ok: false, error: "gmEnabled 必须是布尔值" });
        }
        rt.gmEnabled = body.gmEnabled;
        changed = true;
      }
      if (body.defaultAllowNewUsers !== undefined) {
        if (typeof body.defaultAllowNewUsers !== "boolean") {
          return sendJson(res, 400, { ok: false, error: "defaultAllowNewUsers 必须是布尔值" });
        }
        rt.defaultAllowNewUsers = body.defaultAllowNewUsers;
        changed = true;
      }
      if (!changed) {
        return sendJson(res, 400, { ok: false, error: "未提供有效的设置字段" });
      }
      if (typeof rt.save === "function") rt.save();
      return sendJson(res, 200, {
        ok: true,
        runtimeSettings: {
          gmEnabled: Boolean(rt.gmEnabled),
          defaultAllowNewUsers: Boolean(rt.defaultAllowNewUsers),
        },
      });
    }

    if (pathname === "/api/users" && method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
      const page = Math.max(1, toInt(url.searchParams.get("page"), 1));
      const limit = Math.min(200, Math.max(1, toInt(url.searchParams.get("limit"), 50)));
      const { accounts, players } = getAllNonSystemEntries(store);
      const accMap = new Map(accounts.map((a) => [a.uid, a]));
      const uidsWithPlayers = new Set();

      const rows = [];
      for (const p of players) {
        uidsWithPlayers.add(p.uid);
        const acc = accMap.get(p.uid) || store.getAccount?.(p.uid) || { uid: p.uid };
        rows.push(projectUserRow(acc, p, hub, rt));
      }
      for (const acc of accounts) {
        if (uidsWithPlayers.has(acc.uid)) continue;
        rows.push(projectUserRow(acc, null, hub, rt));
      }

      const filtered = q
        ? rows.filter((u) => {
            return (
              u.uid.toLowerCase().includes(q) ||
              u.authUsername.toLowerCase().includes(q) ||
              String(u.playerId ?? "").includes(q) ||
              u.name.toLowerCase().includes(q)
            );
          })
        : rows;

      filtered.sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        const ap = a.playerId !== null;
        const bp = b.playerId !== null;
        if (ap !== bp) return ap ? -1 : 1;
        if (ap && bp) return a.playerId - b.playerId;
        return Number(b.createdAt || 0) - Number(a.createdAt || 0);
      });

      const total = filtered.length;
      const pages = Math.max(1, Math.ceil(total / limit));
      const safePage = Math.min(page, pages);
      const start = (safePage - 1) * limit;
      return sendJson(res, 200, {
        ok: true,
        users: filtered.slice(start, start + limit),
        total,
        page: safePage,
        limit,
        pages,
      });
    }

    // /api/users/:playerId(/grant|/kick)?
    const userMatch = pathname.match(/^\/api\/users\/([^/]+)(?:\/(grant|kick))?$/);
    if (userMatch) {
      let rawPid = userMatch[1];
      try { rawPid = decodeURIComponent(rawPid); } catch {
        return sendJson(res, 400, { ok: false, error: "无效的角色 ID" });
      }
      const subAction = userMatch[2] || "";
      const resolved = resolveNonSystemPlayer(store, rawPid);
      if (resolved.error) {
        return sendJson(res, resolved.status, { ok: false, error: resolved.error });
      }
      const { player, account } = resolved;

      if (!subAction && method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          user: projectUserDetail(account, player, hub, config, rt),
        });
      }

      if (!subAction && method === "PATCH") {
        const body = await readJsonBody(req);
        const { minLevel, maxLevel } = expLevelRange(config);
        const updates = {};

        if (body.name !== undefined) {
          if (typeof body.name !== "string") {
            return sendJson(res, 400, { ok: false, error: "角色名必须是字符串" });
          }
          const name = body.name.trim();
          if (!name || name.length > 16) {
            return sendJson(res, 400, { ok: false, error: "角色名长度需在 1~16 字符之间" });
          }
          updates.name = name;
        }
        if (body.level !== undefined) {
          const lv = parseStrictPositiveInt(body.level);
          if (lv === null || lv < minLevel || lv > maxLevel) {
            return sendJson(res, 400, { ok: false, error: `等级必须在 ${minLevel}~${maxLevel} 之间` });
          }
          updates.level = lv;
        }
        if (body.diamond !== undefined) {
          const d = parseStrictNonNegInt(body.diamond);
          if (d === null || d > MAX_CURRENCY_TOTAL) {
            return sendJson(res, 400, { ok: false, error: `星钻数量必须在 0~${MAX_CURRENCY_TOTAL} 之间` });
          }
          updates.diamond = d;
        }
        if (body.coin !== undefined) {
          const c = parseStrictNonNegInt(body.coin);
          if (c === null || c > MAX_CURRENCY_TOTAL) {
            return sendJson(res, 400, { ok: false, error: `金币数量必须在 0~${MAX_CURRENCY_TOTAL} 之间` });
          }
          updates.coin = c;
        }
        if (body.allowGm !== undefined) {
          if (body.allowGm !== null && typeof body.allowGm !== "boolean") {
            return sendJson(res, 400, { ok: false, error: "allowGm 必须是布尔值或 null" });
          }
          updates.allowGm = body.allowGm;
        }
        if (body.banned !== undefined) {
          if (typeof body.banned !== "boolean") {
            return sendJson(res, 400, { ok: false, error: "banned 必须是布尔值" });
          }
          updates.banned = body.banned;
        }
        if (body.newPassword !== undefined && body.newPassword !== "") {
          if (typeof body.newPassword !== "string" || body.newPassword.length < 6 || body.newPassword.length > 128) {
            return sendJson(res, 400, { ok: false, error: "新密码长度需在 6~128 字符之间" });
          }
          if (typeof setUserPassword !== "function") {
            return sendJson(res, 400, { ok: false, error: "当前认证模式不支持重置密码" });
          }
          updates.newPassword = body.newPassword;
        }

        if (updates.newPassword !== undefined) {
          try {
            setUserPassword(account, updates.newPassword);
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err?.message || "修改密码失败" });
          }
        }

        let playerDirty = false;
        let accDirty = false;
        let taskChanged = false;
        const { core } = ensureCore(player, config);

        if (updates.name !== undefined) {
          player.name = updates.name;
          playerDirty = true;
        }
        if (updates.level !== undefined && updates.level !== player.level) {
          player.level = updates.level;
          core.currency.e2x3p = 0;
          taskChanged = refreshMainTaskDerived({ player, account, config, store }, { save: false });
          playerDirty = true;
        }
        if (updates.diamond !== undefined) {
          core.currency.g2o3ld = updates.diamond;
          playerDirty = true;
        }
        if (updates.coin !== undefined) {
          core.currency.c2o3in = updates.coin;
          playerDirty = true;
        }
        if (updates.allowGm !== undefined) {
          if (updates.allowGm === null) delete account.allowGm;
          else account.allowGm = updates.allowGm;
          accDirty = true;
        }
        if (updates.banned !== undefined) {
          account.banned = updates.banned;
          accDirty = true;
        }

        if (playerDirty) store.savePlayer(player);
        if (accDirty) store.saveAccount(account);
        if (typeof store.flush === "function") store.flush();

        if (playerDirty) {
          pushPlayerInfoLive(hub, player, account, config, store);
          if (taskChanged && hub && typeof hub.sendToPlayer === "function" && (!hub.isOnline || hub.isOnline(player.id))) {
            const gView = guideTaskList({ player, account, config, store });
            if (gView) hub.sendToPlayer(player.id, 16030, gView);
          }
        }

        let kicked = false;
        if (updates.banned === true && typeof kickUid === "function") {
          try { kicked = Boolean(kickUid(player.uid, "账号已被管理员封禁")); } catch {}
        }

        return sendJson(res, 200, {
          ok: true,
          kicked,
          user: projectUserDetail(account, player, hub, config, rt),
        });
      }

      if (subAction === "kick" && method === "POST") {
        const body = await readJsonBody(req);
        const reason = String(body.reason ?? "").trim().slice(0, 120) || "被管理员踢下线";
        let kicked = false;
        if (typeof kickUid === "function") {
          try { kicked = Boolean(kickUid(player.uid, reason)); } catch {}
        }
        return sendJson(res, 200, {
          ok: true,
          kicked,
          uid: player.uid,
          playerId: player.id,
        });
      }

      if (subAction === "grant" && method === "POST") {
        const body = await readJsonBody(req);
        const type = String(body.type || "").trim().toLowerCase();
        const id = parseStrictPositiveInt(body.id);
        const count = body.count === undefined ? 1 : parseStrictPositiveInt(body.count);
        if (type !== "item" && type !== "hero") {
          return sendJson(res, 400, { ok: false, error: "发放类型必须是 item 或 hero" });
        }
        if (id === null) {
          return sendJson(res, 400, { ok: false, error: "配置 ID 必须是正整数" });
        }
        if (count === null) {
          return sendJson(res, 400, { ok: false, error: "数量必须是正整数" });
        }

        const { core } = ensureCore(player, config);

        if (type === "item") {
          const cfg = itemConfig(config, id);
          if (!cfg) {
            return sendJson(res, 400, { ok: false, error: `道具 ID ${id} 不存在于配置表 i4t5em_cfg` });
          }
          const name = String(cfg.n2a3me || `道具${id}`);

          if (CURRENCY_NAMES[id]) {
            if (count > MAX_CURRENCY_ADD) {
              return sendJson(res, 400, { ok: false, error: `单次发放货币数量不可超过 ${MAX_CURRENCY_ADD}` });
            }
            const key = CURRENCY_NAMES[id];
            const prev = Math.max(0, toInt(core.currency[key], 0));
            const total = Math.min(MAX_CURRENCY_TOTAL, prev + count);
            const added = total - prev;
            core.currency[key] = total;
            if (id === 13) {
              core.vipExp = Math.max(0, toInt(core.vipExp, 0) + added);
            }
            let lvResult = null;
            if (id === 4 && added > 0) {
              lvResult = applyPlayerLevelUp(player, core, config);
            }
            store.savePlayer(player);
            if (typeof store.flush === "function") store.flush();
            pushPlayerInfoLive(hub, player, account, config, store);
            if (lvResult) {
              pushPlayerLevelUp({
                send: (pid, obj) => {
                  if (hub && typeof hub.sendToPlayer === "function" && (!hub.isOnline || hub.isOnline(player.id))) {
                    hub.sendToPlayer(player.id, pid, obj);
                  }
                },
              }, lvResult);
            }
            return sendJson(res, 200, {
              ok: true,
              granted: { type: "currency", id, name, added, total },
              user: projectUserDetail(account, player, hub, config, rt),
            });
          }

          const cls = itemClass(config, id);
          const isEquip = cls === 5 || cls === 33 || cls === 34;
          const maxAdd = isEquip ? MAX_EQUIP_ADD : MAX_ITEM_ADD;
          if (count > maxAdd) {
            return sendJson(res, 400, { ok: false, error: `单次发放数量不可超过 ${maxAdd}` });
          }
          const cap = toInt(core.bag.capacity, 1000);
          if (isEquip) {
            if (core.bag.items.length + count > cap) {
              return sendJson(res, 400, { ok: false, error: `背包空间不足（${core.bag.items.length}/${cap}）` });
            }
            const addedItems = [];
            for (let i = 0; i < count; i++) {
              const it = addBagItem(core, id, 1, config, { forceNew: true, allowOverflow: false });
              if (it) addedItems.push(it);
            }
            store.savePlayer(player);
            if (typeof store.flush === "function") store.flush();
            if (hub && typeof hub.sendToPlayer === "function" && (!hub.isOnline || hub.isOnline(player.id))) {
              hub.sendToPlayer(player.id, 11303, {
                t2y3pe: bagTypeForBase(id, config),
                l2i3st: addedItems.map(bagItemView),
              });
            }
            return sendJson(res, 200, {
              ok: true,
              granted: { type: "item", id, name, count: addedItems.length, bagTotal: bagCount(core, id) },
              user: projectUserDetail(account, player, hub, config, rt),
            });
          }

          const existing = core.bag.items.find(
            (it) => toInt(it.b2a3se_id, 0) === id && toInt(it.b2i3nd, 1) === 1 && (it.e2x3attr || []).length === 0,
          );
          if (!existing && core.bag.items.length >= cap) {
            return sendJson(res, 400, { ok: false, error: `背包已满（${core.bag.items.length}/${cap}）` });
          }
          const maxOverlap = Math.max(1, toInt(cfg.o2v3erlap, MAX_ITEM_ADD));
          const have = existing ? Math.max(0, toInt(existing.n2u3m, 0)) : 0;
          const canAdd = Math.max(0, Math.min(count, maxOverlap - have));
          if (canAdd <= 0) {
            return sendJson(res, 400, { ok: false, error: `${name}(ID:${id}) 已达叠加上限 ${maxOverlap}` });
          }
          const item = addBagItem(core, id, canAdd, config, { allowOverflow: false });
          if (!item) {
            return sendJson(res, 400, { ok: false, error: "背包空间不足" });
          }
          store.savePlayer(player);
          if (typeof store.flush === "function") store.flush();
          if (hub && typeof hub.sendToPlayer === "function" && (!hub.isOnline || hub.isOnline(player.id))) {
            hub.sendToPlayer(player.id, 11303, {
              t2y3pe: bagTypeForBase(id, config),
              l2i3st: [bagItemView(item)],
            });
          }
          return sendJson(res, 200, {
            ok: true,
            granted: { type: "item", id, name, count: canAdd, bagTotal: bagCount(core, id) },
            user: projectUserDetail(account, player, hub, config, rt),
          });
        }

        // type === "hero"
        const cfg = heroTable(config)[String(id)];
        if (!cfg || toInt(cfg.b2a3se_id, 0) !== id) {
          return sendJson(res, 400, { ok: false, error: `英雄 ID ${id} 不存在于配置表 h4e5ro_cfg` });
        }
        if (toInt(cfg.shield, 0) === 1) {
          return sendJson(res, 400, { ok: false, error: `英雄 ${cfg.n2a3me || id}(ID:${id}) 为系统屏蔽/素材角色，不可发放` });
        }
        if (count > MAX_HERO_ADD) {
          return sendJson(res, 400, { ok: false, error: `单次发放英雄数量不可超过 ${MAX_HERO_ADD}` });
        }
        const cap = heroGridCap(player, config);
        if (core.heroes.list.length + count > cap) {
          return sendJson(res, 400, { ok: false, error: `英雄背包空间不足（${core.heroes.list.length}/${cap}）` });
        }
        const addedHeroes = [];
        for (let i = 0; i < count; i++) {
          const hero = addHeroByBase(config, core, id, 0);
          if (hero) {
            hero.f2c = heroPower(hero, config);
            addedHeroes.push(hero);
          }
        }
        if (!addedHeroes.length) {
          return sendJson(res, 400, { ok: false, error: "发放英雄失败" });
        }
        store.savePlayer(player);
        if (typeof store.flush === "function") store.flush();
        if (hub && typeof hub.sendToPlayer === "function" && (!hub.isOnline || hub.isOnline(player.id))) {
          const hView = heroList({ player, account, config, store });
          if (hView) hub.sendToPlayer(player.id, 12000, hView);
          pushPlayerInfoLive(hub, player, account, config, store);
        }
        return sendJson(res, 200, {
          ok: true,
          granted: {
            type: "hero",
            id,
            name: String(cfg.n2a3me || `英雄${id}`),
            count: addedHeroes.length,
            heroCount: core.heroes.list.length,
          },
          user: projectUserDetail(account, player, hub, config, rt),
        });
      }
    }

    return sendJson(res, 404, { ok: false, error: "接口不存在" });
  }

  const server = http.createServer((req, res) => {
    Promise.resolve(handleRequest(req, res)).catch((err) => {
      const status = Number(err?.status) || 500;
      if (!res.headersSent) {
        sendJson(res, status, {
          ok: false,
          error: status >= 500 ? "服务器内部错误" : (err?.message || "请求错误"),
        });
      } else {
        try { res.end(); } catch {}
      }
      if (status >= 500) {
        try { logger(`[admin] request error ${req.method} ${req.url}: ${err && err.stack ? err.stack : err}`); } catch {}
      }
    });
  });
  server.keepAliveTimeout = 5000;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const boundHost = addr && typeof addr === "object" ? addr.address : host;
  const boundPort = addr && typeof addr === "object" ? addr.port : port;

  function close() {
    return new Promise((resolve) => {
      try { if (typeof server.closeAllConnections === "function") server.closeAllConnections(); } catch {}
      server.close(() => resolve());
    });
  }

  return {
    server,
    host: boundHost,
    port: boundPort,
    username: creds.username,
    generatedPassword: creds.generatedPassword,
    close,
  };
}
