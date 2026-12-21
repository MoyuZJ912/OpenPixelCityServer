// 扩展业务系统共用工具（activities / guildwar / towerdef / slg / social-ext）。
//
// 约定：
//   - 所有协议字段严格按 protocol.s1toc2 / c1tos2 schema 填充与类型收敛（int 范围裁剪、int64 "hi~lo"、递归数组）。
//   - 玩家状态存放在 player.state.<domain>.<subkey>，写后调用 ctx.store.savePlayer(ctx.player)。
//   - 跨玩家/全服状态存放在 store 的专用系统账号（uid="__xk_*_system__"）下，写后调用 store.saveAccount(acc)。
//   - 货币与道具统一桥接到 core/state.js 的 player.state.core.currency / .bag。
import {
  ensureCore,
  currencyName,
  addCurrency,
  getCurrency,
  consumeCurrency,
  addBagItem,
  bagCount,
  removeBagByBase,
  bagTypeForBase,
  bagItemView,
  applyPlayerLevelUp,
  pushPlayerLevelUp,
  pushRewardTip,
} from "./core/state.js";

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function toNum(v, fallback = 0) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : fallback;
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return fallback;
    if (s.includes("~")) {
      const parts = s.split("~");
      if (parts.length !== 2) return fallback;
      const hi = Number(parts[0]);
      const lo = Number(parts[1]);
      if (!Number.isFinite(hi) || !Number.isFinite(lo)) return fallback;
      const n = hi * 4294967296 + lo;
      return Number.isFinite(n) ? Math.trunc(n) : fallback;
    }
    const n = Number(s);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }
  return fallback;
}

export function asInt(v, fallback = 0) {
  return toNum(v, fallback);
}

export function clampInt(v, min, max) {
  const n = toNum(v, min);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

export function toInt64Str(v) {
  if (typeof v === "string") {
    const s = v.trim();
    if (s.includes("~")) return s;
    if (/^[+-]?\d+$/.test(s)) {
      try {
        const b = BigInt(s);
        const lo = Number(b & 0xffffffffn);
        const hi = Number(b >> 32n);
        return `${hi}~${lo}`;
      } catch {
        return "0~0";
      }
    }
  }
  if (typeof v === "bigint") {
    const lo = Number(v & 0xffffffffn);
    const hi = Number(v >> 32n);
    return `${hi}~${lo}`;
  }
  const n = toNum(v, 0);
  if (!Number.isFinite(n)) return "0~0";
  const b = BigInt(Math.trunc(n));
  const lo = Number(b & 0xffffffffn);
  const hi = Number(b >> 32n);
  return `${hi}~${lo}`;
}

export function clampForType(type, value, name = "") {
  switch (type) {
    case "string":
      if (value === undefined || value === null) {
        return name === "m2s3g" || name === "msg" || name === "m2s3sg" ? "ok" : "";
      }
      return String(value);
    case "int64":
      return toInt64Str(value);
    case "int8":
      return clampInt(value, -128, 127);
    case "uint8":
      return clampInt(value, 0, 255);
    case "int16":
      return clampInt(value, -32768, 32767);
    case "uint16":
      return clampInt(value, 0, 65535);
    case "int32":
      return clampInt(value, -2147483648, 2147483647);
    case "uint32":
      return clampInt(value, 0, 4294967295);
    default:
      return toNum(value, 0);
  }
}

export function fillFields(fields, obj = {}) {
  const out = {};
  for (const f of fields || []) {
    if (f.type === "array") {
      const val = obj ? obj[f.name] : undefined;
      out[f.name] = Array.isArray(val)
        ? val.map((item) => fillFields(f.fields || [], item && typeof item === "object" ? item : {}))
        : [];
    } else {
      let val = obj ? obj[f.name] : undefined;
      if (val === undefined || val === null) {
        if (f.name === "c2o3de" && f.type === "int8") val = 1;
        else if (f.name === "m2s3g" || f.name === "msg" || f.name === "m2s3sg") val = "ok";
        else if (f.type === "string") val = "";
        else if (f.type === "int64") val = "0~0";
        else val = 0;
      }
      out[f.name] = clampForType(f.type, val, f.name);
    }
  }
  return out;
}

export function fillReply(protocol, id, obj = {}) {
  const fields = protocol.s1toc2.get(id);
  if (!fields) return null;
  return fillFields(fields, obj);
}

export function fillArray(protocol, id, arrayName, items = []) {
  const fields = protocol.s1toc2.get(id) || [];
  const def = fields.find((f) => f.name === arrayName && f.type === "array");
  const sub = def && Array.isArray(def.fields) ? def.fields : [];
  return (Array.isArray(items) ? items : []).map((it) => fillFields(sub, it && typeof it === "object" ? it : {}));
}

export function nowMs(ctx) {
  return typeof ctx?.now === "number" && Number.isFinite(ctx.now) ? ctx.now : Date.now();
}

export function nowSec(ctx) {
  return Math.floor(nowMs(ctx) / 1000);
}

export function todayKey(ms = Date.now()) {
  return new Date(Number(ms) + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function weekKey(ms = Date.now()) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

export function dayNumber(ms = Date.now()) {
  return Math.floor((Number(ms) + TZ_OFFSET_MS) / DAY_MS);
}

export function getBucket(player, domain, key, factory = () => ({})) {
  if (!player || typeof player !== "object") return factory();
  if (!player.state || typeof player.state !== "object" || Array.isArray(player.state)) {
    player.state = {};
  }
  if (!player.state[domain] || typeof player.state[domain] !== "object" || Array.isArray(player.state[domain])) {
    player.state[domain] = {};
  }
  if (!player.state[domain][key] || typeof player.state[domain][key] !== "object" || Array.isArray(player.state[domain][key])) {
    player.state[domain][key] = factory();
  }
  return player.state[domain][key];
}

export function savePlayer(ctx) {
  if (ctx?.player && ctx.player.id && ctx?.store?.savePlayer) {
    ctx.store.savePlayer(ctx.player);
  }
}

export function loadGlobalDb(store, sysUid, field, factory = () => ({})) {
  let acc = store.getAccount(sysUid);
  if (!acc) acc = store.getOrCreateAccount(sysUid, { system: sysUid });
  if (!acc[field] || typeof acc[field] !== "object" || Array.isArray(acc[field])) {
    acc[field] = factory();
  }
  return { acc, db: acc[field] };
}

export function saveGlobalDb(store, acc) {
  if (store?.saveAccount && acc) store.saveAccount(acc);
}

export function readConfig(config, name) {
  try {
    if (config && typeof config.get === "function") return config.get(name) || null;
  } catch {}
  return null;
}

export function parseGoodsStr(input) {
  if (Array.isArray(input)) {
    const out = [];
    for (const g of input) {
      if (!g || typeof g !== "object") continue;
      const id = toNum(g.base_id ?? g.b2a3se_id ?? g.id ?? g.i2d ?? 0);
      const num = toNum(g.num ?? g.n2u3m ?? g.count ?? 0);
      if (id > 0 && num !== 0) out.push({ id, num });
    }
    return out;
  }
  if (typeof input !== "string") return [];
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  let hit = false;
  while ((m = re.exec(input))) {
    hit = true;
    const id = toNum(m[1]);
    const num = toNum(m[2]);
    if (id > 0 && num !== 0) out.push({ id, num });
  }
  if (!hit) {
    const parts = input.split(",").map((s) => s.trim());
    if (parts.length >= 2 && /^-?\d+$/.test(parts[0]) && /^-?\d+$/.test(parts[1])) {
      const id = toNum(parts[0]);
      const num = toNum(parts[1]);
      if (id > 0 && num !== 0) out.push({ id, num });
    }
  }
  return out;
}

export function snapshotBag(core) {
  const snap = new Map();
  const items = Array.isArray(core?.bag?.items) ? core.bag.items : [];
  for (const it of items) {
    if (!it) continue;
    snap.set(toNum(it.i2d, 0), {
      i2d: toNum(it.i2d, 0),
      b2a3se_id: toNum(it.b2a3se_id, 0),
      n2u3m: toNum(it.n2u3m, 0),
    });
  }
  return snap;
}

export function pushBagDiff(ctx, beforeSnap, core) {
  if (!ctx || typeof ctx.send !== "function" || !(beforeSnap instanceof Map)) return;
  const items = Array.isArray(core?.bag?.items) ? core.bag.items : [];
  const afterIds = new Set();
  const changedByType = new Map();
  const removedByType = new Map();
  for (const it of items) {
    if (!it) continue;
    const uid = toNum(it.i2d, 0);
    afterIds.add(uid);
    const prev = beforeSnap.get(uid);
    if (!prev || prev.n2u3m !== toNum(it.n2u3m, 0) || prev.b2a3se_id !== toNum(it.b2a3se_id, 0)) {
      const t = bagTypeForBase(toNum(it.b2a3se_id, 0), ctx.config);
      if (!changedByType.has(t)) changedByType.set(t, []);
      changedByType.get(t).push(bagItemView(it));
    }
  }
  for (const [uid, prev] of beforeSnap) {
    if (!afterIds.has(uid)) {
      const t = bagTypeForBase(prev.b2a3se_id, ctx.config);
      if (!removedByType.has(t)) removedByType.set(t, []);
      removedByType.get(t).push({ i2d: uid, b2a3se_id: prev.b2a3se_id });
    }
  }
  try {
    for (const [t, list] of removedByType) ctx.send(11304, { t2y3pe: t, l2i3st: list });
    for (const [t, list] of changedByType) ctx.send(11303, { t2y3pe: t, l2i3st: list });
  } catch { /* ignore */ }
}

let _cachedPlayerInfo = null;
async function loadPlayerInfoFn() {
  if (!_cachedPlayerInfo) {
    try {
      const mod = await import("./core/player.js");
      _cachedPlayerInfo = mod.playerInfo;
    } catch {
      _cachedPlayerInfo = () => null;
    }
  }
  return _cachedPlayerInfo;
}

export function grantItems(ctx, list, opts = {}) {
  if (!ctx?.player || !Array.isArray(list) || list.length === 0) return [];
  const { core } = ensureCore(ctx.player, ctx.config);
  const before = opts.sync === false ? null : snapshotBag(core);
  const granted = [];
  let currencyDirty = false;
  let bagDirty = false;
  let expGranted = false;
  for (const item of list) {
    const id = toNum(item?.id ?? item?.base_id ?? item?.b2a3se_id ?? 0);
    const num = toNum(item?.num ?? item?.n2u3m ?? 0);
    if (id <= 0 || num <= 0) continue;
    const cname = currencyName(id);
    if (cname) {
      addCurrency(core, cname, num);
      currencyDirty = true;
      if (id === 4) expGranted = true;
    } else {
      addBagItem(core, id, num, ctx.config, { allowOverflow: true });
      bagDirty = true;
    }
    granted.push({ id, num });
  }
  if (granted.length === 0) return granted;
  let lvResult = null;
  if (expGranted) {
    lvResult = applyPlayerLevelUp(ctx.player, core, ctx.config);
  }
  if (opts.sync !== false && typeof ctx.send === "function") {
    if (bagDirty && before) pushBagDiff(ctx, before, core);
    if (opts.tip) pushRewardTip(ctx, granted, opts.tipType || 1);
    if (currencyDirty && _cachedPlayerInfo) {
      try {
        const view = _cachedPlayerInfo(ctx);
        if (view) ctx.send(11101, view);
      } catch { /* ignore */ }
    }
    if (lvResult) pushPlayerLevelUp(ctx, lvResult);
  }
  return granted;
}

// Preload playerInfo sync hook cleanly so sync grantItems/spendItems can push 11101 without await
loadPlayerInfoFn();

export function aggregateItemCosts(list) {
  const totals = new Map();
  if (!Array.isArray(list)) return totals;
  for (const item of list) {
    const id = toNum(item?.id ?? item?.base_id ?? item?.b2a3se_id ?? 0);
    const num = toNum(item?.num ?? item?.n2u3m ?? 0);
    if (id <= 0 || num <= 0) continue;
    totals.set(id, (totals.get(id) || 0) + num);
  }
  return totals;
}

export function canAffordItems(ctx, list) {
  if (!ctx?.player || !Array.isArray(list) || list.length === 0) return true;
  const totals = aggregateItemCosts(list);
  if (totals.size === 0) return true;
  const { core } = ensureCore(ctx.player, ctx.config);
  for (const [id, num] of totals) {
    const cname = currencyName(id);
    if (cname) {
      if (getCurrency(core, cname) < num) return false;
    } else if (bagCount(core, id) < num) {
      return false;
    }
  }
  return true;
}

export function spendItems(ctx, list, opts = {}) {
  const totals = aggregateItemCosts(list);
  if (totals.size === 0) return true;
  if (!ctx?.player) return true;
  const { core } = ensureCore(ctx.player, ctx.config);
  for (const [id, num] of totals) {
    const cname = currencyName(id);
    if (cname) {
      if (getCurrency(core, cname) < num) return false;
    } else if (bagCount(core, id) < num) {
      return false;
    }
  }
  const before = opts.sync === false ? null : snapshotBag(core);
  let currencyDirty = false;
  let bagDirty = false;
  for (const [id, num] of totals) {
    const cname = currencyName(id);
    if (cname) {
      if (!consumeCurrency(core, cname, num)) return false;
      currencyDirty = true;
    } else {
      if (!removeBagByBase(core, id, num)) return false;
      bagDirty = true;
    }
  }
  if (opts.sync !== false && typeof ctx.send === "function") {
    if (bagDirty && before) pushBagDiff(ctx, before, core);
    if (currencyDirty && _cachedPlayerInfo) {
      try {
        const view = _cachedPlayerInfo(ctx);
        if (view) ctx.send(11101, view);
      } catch { /* ignore */ }
    }
  }
  return true;
}

export function safePlayerBrief(player) {
  if (!player) return { id: 0, name: "匿名", sex: 1, level: 1, exp: 0, fc: 1000, guildId: 0, guildName: "" };
  const social = player.state?.social || {};
  const fc = toNum(player.state?.core?.f2c, 0) || Math.max(1000, toNum(player.level, 1) * 1000);
  const exp = toNum(player.state?.core?.currency?.e2x3p ?? player.exp, 0);
  return {
    id: toNum(player.id, 0),
    name: typeof player.name === "string" && player.name ? player.name : `玩家${player.id}`,
    sex: clampInt(player.sex, 0, 255),
    level: clampInt(player.level, 1, 65535),
    exp,
    fc,
    guildId: toNum(social.guildId, 0),
    guildName: typeof social.guildName === "string" ? social.guildName : "",
  };
}

export function registerHandlers(dispatch, protocol, defs, defaultPath) {
  let n = 0;
  for (const h of defs) {
    if (!protocol.c1tos2.has(h.id)) continue;
    // 不覆盖先前已注册的 handler（防止与 core/battle/social/economy 冲突）
    if (dispatch.handlers.has(h.id)) continue;
    dispatch.register(h.id, h.fn, {
      status: h.status || "implemented",
      path: h.path || defaultPath,
      note: h.note || "",
    });
    n++;
  }
  return n;
}
