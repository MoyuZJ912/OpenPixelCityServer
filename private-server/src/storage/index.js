// 指尖像素城本地私服 · 账号/角色持久化存储
//
// 对外接口（见 integration/SWARM-CONTRACT.md §2.5）：
//   createStore({ dataDir, log, maxPlayers? })
//
// 持久化：
//   dataDir/store.json，启动时载入；每次写操作同步原子替换
//   （写入同目录临时文件 -> fsync -> rename），进程被杀后重启可恢复。
//   JSON 损坏时备份为 store.json.corrupt-<时间>-<pid>.bak 并以空库继续，不会崩。
//
// 约定：
//   - uid 统一转成字符串保存（数字/字符串均可）
//   - player id 为 uint32 数字，从 100001 起全局自增并持久化
//   - account.createdAt / lastLoginAt、player.createdAt / lastLoginAt 为毫秒时间戳
//   - player.openTime 为秒时间戳
//   - player.state / account 额外字段原样 JSON 持久化
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const STORE_VERSION = 1;
export const PLAYER_LIMIT = 8;
export const PLAYER_ID_START = 100001;
export const MAX_UINT32 = 0xffffffff;

const ACCOUNT_PROTECTED = new Set(["uid", "token", "players", "createdAt", "lastLoginAt"]);
const BAD_ID_KINDS = new Set(["__proto__", "prototype", "constructor"]);
const BAD_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function storageError(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra && typeof extra === "object") Object.assign(err, extra);
  return err;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function finiteInt(value, fallback) {
  const n = finiteNumber(value);
  return n === undefined ? fallback : Math.trunc(n);
}

function normalizeUid(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  return "";
}

function defaultToken(uid) {
  return `local-token-${uid}`;
}

// 接受 number / 数字字符串 / 协议 int64 的 "高~低" 字符串。
function parseId(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= MAX_UINT32 ? value : null;
  }
  if (typeof value === "bigint") {
    return value >= 1n && value <= BigInt(MAX_UINT32) ? Number(value) : null;
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    if (s.includes("~")) {
      const parts = s.split("~");
      if (parts.length !== 2) return null;
      const hi = Number(parts[0]);
      const lo = Number(parts[1]);
      if (!Number.isInteger(hi) || !Number.isInteger(lo)) return null;
      if (hi < 0 || lo < 0 || lo > MAX_UINT32) return null;
      const n = hi * 4294967296 + lo;
      return Number.isSafeInteger(n) && n >= 1 && n <= MAX_UINT32 ? n : null;
    }
    if (!/^[0-9]+$/.test(s)) return null;
    const n = Number(s);
    return Number.isSafeInteger(n) && n >= 1 && n <= MAX_UINT32 ? n : null;
  }
  return null;
}

function normalizeIdArray(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    const id = parseId(item);
    if (id !== null && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function normalizeKind(kind) {
  if (kind === undefined || kind === null) return "player";
  const k = String(kind).trim();
  if (!k) throw storageError("INVALID_KIND", "nextId(kind): kind must not be empty");
  if (k.length > 64 || BAD_ID_KINDS.has(k)) {
    throw storageError("INVALID_KIND", `nextId(kind): invalid kind "${k}"`);
  }
  return k;
}

function applyAccountDefaults(acc, uid, now) {
  acc.uid = uid;
  if (typeof acc.token !== "string" || acc.token.length === 0) acc.token = defaultToken(uid);
  const createdAt = finiteNumber(acc.createdAt);
  acc.createdAt = createdAt === undefined ? now : createdAt;
  const lastLoginAt = finiteNumber(acc.lastLoginAt);
  acc.lastLoginAt = lastLoginAt === undefined ? acc.createdAt : lastLoginAt;
  acc.players = normalizeIdArray(acc.players);
  return acc;
}

function applyPlayerDefaults(player, id, uid, now) {
  player.id = id;
  player.uid = uid;
  if (typeof player.name === "string") player.name = player.name.trim();
  else if (player.name === undefined || player.name === null) player.name = "";
  else player.name = String(player.name).trim();
  if (!player.name) player.name = `玩家${id}`;
  player.sex = finiteInt(player.sex, 1);
  player.level = finiteInt(player.level, 1);
  player.exp = finiteInt(player.exp, 0);
  const createdAt = finiteNumber(player.createdAt);
  player.createdAt = createdAt === undefined ? now : createdAt;
  const lastLoginAt = finiteNumber(player.lastLoginAt);
  player.lastLoginAt = lastLoginAt === undefined ? player.createdAt : lastLoginAt;
  const openTime = finiteNumber(player.openTime);
  player.openTime = openTime === undefined ? Math.floor(player.createdAt / 1000) : Math.trunc(openTime);
  player.loginCount = finiteInt(player.loginCount, 0);
  if (player.state === null || typeof player.state !== "object") player.state = {};
  return player;
}

// 原子写文件：同目录唯一临时文件 -> fsync -> rename 覆盖，避免半截 JSON。
function atomicWriteFile(filePath, text) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  let fd;
  let renamed = false;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, text, { encoding: "utf8" });
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, filePath);
    renamed = true;
    try {
      const dirFd = fs.openSync(dir, "r");
      try {
        fs.fsyncSync(dirFd);
      } catch {
        // 某些文件系统不支持目录 fsync，忽略。
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // 目录 fsync 仅尽力而为。
    }
  } catch (e) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (!renamed) {
      try { fs.unlinkSync(tmp); } catch {}
    }
    throw storageError(
      "STORE_WRITE_FAILED",
      `failed to write ${filePath}: ${e && e.message ? e.message : e}`,
      { cause: e },
    );
  }
}

export function createStore(options = {}) {
  const dataDir = options.dataDir;
  if (typeof dataDir !== "string" || dataDir.trim() === "") {
    throw new TypeError("createStore({ dataDir }): dataDir is required");
  }
  const requestedLimit = Number(options.maxPlayers);
  const maxPlayers = Number.isInteger(requestedLimit) && requestedLimit > 0 ? requestedLimit : PLAYER_LIMIT;
  const dataDirAbs = path.resolve(dataDir);
  const file = path.join(dataDirAbs, "store.json");
  const logger = typeof options.log === "function"
    ? options.log
    : options.log && typeof options.log.log === "function"
      ? (...args) => options.log.log(...args)
      : () => {};
  const log = (message) => {
    try { logger(message); } catch { /* 日志失败不影响存储 */ }
  };

  let accounts = new Map();
  let players = new Map();
  let counters = new Map();

  function resetState() {
    accounts = new Map();
    players = new Map();
    counters = new Map([["player", PLAYER_ID_START - 1]]);
  }

  // 让 account.players 始终只包含真实存在且归属该账号的角色 id。
  function syncAccountPlayers(acc) {
    const uid = acc.uid;
    const seen = new Set();
    const list = [];
    for (const id of normalizeIdArray(acc.players)) {
      const p = players.get(id);
      if (p && p.uid === uid && !seen.has(id)) {
        seen.add(id);
        list.push(id);
      }
    }
    const missing = [];
    for (const p of players.values()) {
      if (p.uid === uid && !seen.has(p.id)) {
        missing.push(p.id);
        seen.add(p.id);
      }
    }
    if (missing.length) {
      missing.sort((a, b) => a - b);
      list.push(...missing);
    }
    acc.players = list;
    return list;
  }

  function persist() {
    const payload = {
      version: STORE_VERSION,
      savedAt: new Date().toISOString(),
      accounts: Object.fromEntries(accounts),
      players: Object.fromEntries([...players].map(([id, player]) => [String(id), player])),
      counters: Object.fromEntries(counters),
    };
    let text;
    try {
      text = JSON.stringify(payload);
    } catch (e) {
      throw storageError(
        "STORE_SERIALIZE_FAILED",
        `failed to serialize store: ${e && e.message ? e.message : e}`,
        { cause: e },
      );
    }
    atomicWriteFile(file, text);
  }

  function loadStateFromRoot(root) {
    const now = Date.now();
    accounts = new Map();
    players = new Map();
    counters = new Map();

    for (const [kind, value] of Object.entries(isObject(root.counters) ? root.counters : {})) {
      const n = finiteNumber(value);
      if (n !== undefined && n >= 0) counters.set(String(kind), Math.trunc(n));
    }

    for (const [key, raw] of Object.entries(isObject(root.accounts) ? root.accounts : {})) {
      if (!isObject(raw)) continue;
      const uid = normalizeUid(raw.uid) || normalizeUid(key);
      if (!uid) continue;
      const incoming = applyAccountDefaults({ ...raw }, uid, now);
      const existing = accounts.get(uid);
      if (!existing) {
        accounts.set(uid, incoming);
        continue;
      }
      existing.players = normalizeIdArray([...existing.players, ...incoming.players]);
      for (const [k, v] of Object.entries(incoming)) {
        if (k === "players") continue;
        if (existing[k] === undefined) existing[k] = v;
      }
    }

    const ownerByPlayer = new Map();
    for (const acc of accounts.values()) {
      for (const id of acc.players) {
        if (!ownerByPlayer.has(id)) ownerByPlayer.set(id, acc.uid);
      }
    }

    for (const [key, raw] of Object.entries(isObject(root.players) ? root.players : {})) {
      if (!isObject(raw)) continue;
      const id = parseId(raw.id) ?? parseId(key);
      if (id === null) continue;
      const uid = normalizeUid(raw.uid) || ownerByPlayer.get(id) || "";
      if (!uid) continue;
      players.set(id, applyPlayerDefaults({ ...raw }, id, uid, now));
    }

    // 角色存在但账号缺失时补一个最小账号，避免数据丢失。
    for (const p of players.values()) {
      if (accounts.has(p.uid)) continue;
      accounts.set(p.uid, applyAccountDefaults({
        uid: p.uid,
        token: defaultToken(p.uid),
        createdAt: p.createdAt,
        lastLoginAt: p.lastLoginAt,
        players: [],
      }, p.uid, now));
    }

    for (const acc of accounts.values()) syncAccountPlayers(acc);

    const base = PLAYER_ID_START - 1;
    const previous = counters.get("player");
    let next = previous !== undefined && Number.isFinite(previous) ? Math.trunc(previous) : base;
    if (next < base) next = base;
    for (const id of players.keys()) {
      if (id > next) next = id;
    }
    counters.set("player", next);
  }

  function recoverCorrupt(reason) {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
    let backup = path.join(dataDirAbs, `store.json.corrupt-${stamp}-${process.pid}.bak`);
    let n = 1;
    while (fs.existsSync(backup)) {
      backup = path.join(dataDirAbs, `store.json.corrupt-${stamp}-${process.pid}-${n++}.bak`);
    }
    let backedUp = false;
    try {
      fs.renameSync(file, backup);
      backedUp = true;
    } catch {
      try {
        fs.copyFileSync(file, backup);
        backedUp = true;
      } catch {}
    }
    log(`[storage] corrupt store.json (${reason}); ${backedUp ? `backed up to ${path.basename(backup)}` : "backup failed"}; resetting to empty store`);
    resetState();
    try {
      persist();
    } catch (e) {
      log(`[storage] failed to write empty store after corruption: ${e && e.message ? e.message : e}`);
    }
  }

  function cleanupStaleTmpFiles() {
    try {
      const prefix = `.${path.basename(file)}.`;
      for (const name of fs.readdirSync(dataDirAbs)) {
        if (name.startsWith(prefix) && name.endsWith(".tmp")) {
          try { fs.unlinkSync(path.join(dataDirAbs, name)); } catch {}
        }
      }
    } catch {}
  }

  function load() {
    fs.mkdirSync(dataDirAbs, { recursive: true });
    cleanupStaleTmpFiles();
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e && e.code === "ENOENT") {
        resetState();
        try {
          persist();
        } catch (err) {
          log(`[storage] failed to initialize store: ${err && err.message ? err.message : err}`);
        }
        return;
      }
      // 读文件失败（权限等）不要静默清空覆盖，直接抛出。
      throw e;
    }
    let root;
    try {
      root = JSON.parse(text);
    } catch (e) {
      recoverCorrupt(`invalid JSON: ${e.message}`);
      return;
    }
    if (!isObject(root)) {
      recoverCorrupt("root value is not an object");
      return;
    }
    for (const key of ["accounts", "players", "counters"]) {
      if (root[key] !== undefined && !isObject(root[key])) {
        recoverCorrupt(`"${key}" is not an object`);
        return;
      }
    }
    try {
      loadStateFromRoot(root);
    } catch (e) {
      recoverCorrupt(`cannot load: ${e && e.message ? e.message : e}`);
    }
  }

  function allocateId(kind) {
    const key = normalizeKind(kind);
    const base = key === "player" ? PLAYER_ID_START - 1 : 0;
    const previous = counters.get(key);
    let current = previous !== undefined && Number.isFinite(previous) ? Math.trunc(previous) : base;
    if (current < base) current = base;
    const next = current + 1;
    if (next > MAX_UINT32) {
      throw storageError("ID_EXHAUSTED", `id counter for "${key}" exceeds uint32`, { kind: key });
    }
    counters.set(key, next);
    return next;
  }

  function nextId(kind) {
    const id = allocateId(kind);
    persist();
    return id;
  }

  function getAccount(rawUid) {
    const uid = normalizeUid(rawUid);
    if (!uid) return null;
    return accounts.get(uid) || null;
  }

  function getOrCreateAccount(rawUid, meta) {
    const uid = normalizeUid(rawUid);
    if (!uid) throw storageError("INVALID_UID", "getOrCreateAccount: uid is required");
    const now = Date.now();
    let acc = accounts.get(uid);
    if (!acc) {
      acc = applyAccountDefaults({
        uid,
        token: defaultToken(uid),
        createdAt: now,
        lastLoginAt: now,
        players: [],
      }, uid, now);
      accounts.set(uid, acc);
    }
    const extra = typeof meta === "string" ? { channel: meta } : isObject(meta) ? meta : null;
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (ACCOUNT_PROTECTED.has(k) || BAD_KEYS.has(k) || v === undefined) continue;
        acc[k] = v;
      }
    }
    applyAccountDefaults(acc, uid, now);
    acc.lastLoginAt = now;
    syncAccountPlayers(acc);
    persist();
    return acc;
  }

  function saveAccount(input) {
    if (!isObject(input)) throw storageError("INVALID_ACCOUNT", "saveAccount: account must be an object");
    const uid = normalizeUid(input.uid);
    if (!uid) throw storageError("INVALID_UID", "saveAccount: account.uid is required");
    const now = Date.now();
    let acc = accounts.get(uid);
    if (!acc) {
      acc = input;
      accounts.set(uid, acc);
    } else if (acc !== input) {
      for (const [k, v] of Object.entries(input)) {
        if (!BAD_KEYS.has(k)) acc[k] = v;
      }
    }
    applyAccountDefaults(acc, uid, now);
    syncAccountPlayers(acc);
    persist();
    return acc;
  }

  function listPlayers(rawUid) {
    const uid = normalizeUid(rawUid);
    if (!uid) return [];
    const acc = accounts.get(uid);
    if (!acc) return [];
    const ids = syncAccountPlayers(acc);
    const out = [];
    for (const id of ids) {
      const p = players.get(id);
      if (p) out.push(p);
    }
    return out;
  }

  function createPlayer(rawUid, inputOptions, sexArg) {
    let opts = inputOptions;
    if (typeof opts === "string" || typeof opts === "number") opts = { name: String(opts), sex: sexArg };
    else if (!isObject(opts)) opts = {};
    const uid = normalizeUid(rawUid);
    if (!uid) throw storageError("INVALID_UID", "createPlayer: uid is required");
    const now = Date.now();
    let acc = accounts.get(uid);
    if (!acc) {
      acc = applyAccountDefaults({
        uid,
        token: defaultToken(uid),
        createdAt: now,
        lastLoginAt: now,
        players: [],
      }, uid, now);
      accounts.set(uid, acc);
    } else {
      applyAccountDefaults(acc, uid, now);
    }
    const owned = syncAccountPlayers(acc);
    if (owned.length >= maxPlayers) {
      throw storageError(
        "PLAYER_LIMIT",
        `account ${uid} already has ${owned.length} players (limit ${maxPlayers})`,
        { uid, limit: maxPlayers, maxPlayers },
      );
    }
    const id = allocateId("player");
    const player = applyPlayerDefaults({
      id,
      uid,
      level: 1,
      exp: 0,
      createdAt: now,
      lastLoginAt: now,
      openTime: Math.floor(now / 1000),
      loginCount: 0,
      state: {},
      ...(opts.name !== undefined ? { name: opts.name } : {}),
      ...(opts.sex !== undefined ? { sex: opts.sex } : {}),
    }, id, uid, now);
    players.set(id, player);
    acc.players.push(id);
    persist();
    return player;
  }

  function getPlayer(rawId) {
    const id = parseId(rawId);
    if (id === null) return null;
    return players.get(id) || null;
  }

  function savePlayer(input) {
    if (!isObject(input)) throw storageError("INVALID_PLAYER", "savePlayer: player must be an object");
    const id = parseId(input.id);
    if (id === null) {
      throw storageError("INVALID_PLAYER_ID", `savePlayer: invalid player id ${String(input.id)}`);
    }
    const existing = players.get(id);
    const previousUid = existing ? normalizeUid(existing.uid) : "";
    const uid = normalizeUid(input.uid) || previousUid;
    if (!uid) throw storageError("INVALID_UID", `savePlayer: player ${id} has no uid`);
    const now = Date.now();
    let target;
    if (existing) {
      target = existing;
      if (target !== input) {
        for (const [k, v] of Object.entries(input)) {
          if (!BAD_KEYS.has(k)) target[k] = v;
        }
      }
    } else {
      target = input;
    }
    applyPlayerDefaults(target, id, uid, now);
    players.set(id, target);

    let acc = accounts.get(uid);
    if (!acc) {
      acc = applyAccountDefaults({
        uid,
        token: defaultToken(uid),
        createdAt: target.createdAt,
        lastLoginAt: target.lastLoginAt,
        players: [],
      }, uid, now);
      accounts.set(uid, acc);
    } else {
      applyAccountDefaults(acc, uid, now);
    }
    // 角色可能被迁移到另一个账号：从其它账号列表移除，再同步到当前账号。
    for (const other of accounts.values()) {
      if (other !== acc && Array.isArray(other.players) && other.players.includes(id)) {
        other.players = other.players.filter((x) => x !== id);
      }
    }
    syncAccountPlayers(acc);

    const base = PLAYER_ID_START - 1;
    const previousCounter = counters.get("player");
    let next = previousCounter !== undefined && Number.isFinite(previousCounter) ? Math.trunc(previousCounter) : base;
    if (next < base) next = base;
    if (id > next) next = id;
    counters.set("player", next);

    persist();
    return target;
  }

  function deletePlayer(rawId) {
    const value = isObject(rawId) ? rawId.id : rawId;
    const id = parseId(value);
    if (id === null) return false;
    const player = players.get(id);
    if (!player) return false;
    players.delete(id);
    for (const acc of accounts.values()) {
      if (Array.isArray(acc.players) && acc.players.includes(id)) {
        acc.players = acc.players.filter((x) => x !== id);
      }
    }
    persist();
    return true;
  }

  function deleteAccount(rawUid) {
    const uid = normalizeUid(rawUid);
    if (!uid || uid.startsWith("__") || !/^\d+$/.test(uid)) {
      return { deleted: false, rejected: true, playerIds: [] };
    }
    const acc = accounts.get(uid);
    const owned = new Set(acc && Array.isArray(acc.players) ? acc.players : []);
    for (const [id, p] of players.entries()) {
      if (p && p.uid === uid) owned.add(id);
    }
    if (!acc && owned.size === 0) {
      return { deleted: false, rejected: false, playerIds: [] };
    }
    const playerIds = [];
    for (const id of owned) {
      if (players.delete(id)) playerIds.push(id);
    }
    accounts.delete(uid);
    // counters.player 单调递增，不回收已删除角色 ID。
    persist();
    return { deleted: true, rejected: false, playerIds };
  }

  function flush() {
    persist();
    return true;
  }

  function reset() {
    resetState();
    persist();
    return true;
  }

  function stats() {
    return { accounts: accounts.size, players: players.size, file };
  }

  load();

  return {
    getOrCreateAccount,
    getAccount,
    saveAccount,
    deleteAccount,
    listPlayers,
    createPlayer,
    getPlayer,
    savePlayer,
    deletePlayer,
    nextId,
    flush,
    stats,
    reset,
    maxPlayers,
  };
}
