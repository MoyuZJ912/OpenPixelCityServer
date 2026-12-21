import { registerDmbl } from "./dmbl.js";
import { grantItems } from "../ext-helpers.js";
import { registerMainline } from "./mainline.js";
import { registerCity } from "./city.js";
import { registerTravel } from "./travel.js";
import {
  GM_BOT_ID,
  GM_BOT_NAME,
  isGmBot,
  buildGmBotInfo,
  executeGmCommand,
} from "../gm/index.js";

// 指尖像素城本地私服 · systems-social（公会 / 好友 / 聊天 / 排行）
//
// 设计（本地单机、可重启恢复）：
//   - 每个角色的个人社交数据放在 player.state.social（好友、好友申请、黑名单、公会归属、
//     公会申请、公会邀请、每日赠礼记录等），修改后调用 store.savePlayer(player)。
//   - 公会记录、全局玩家索引、聊天记录、举报/反馈记录放在 storage 的一个专用系统账号
//     （uid="__xk_social_system__"）的附加字段 xkSocialDb 中，通过 store.getAccount /
//     saveAccount 持久化。这样跨角色（公会成员、好友申请、聊天、排行榜）都能读写且重启后可查。
//     （storage 没有“列出全部角色”的 API，因此另建一个只保存社交快照的玩家索引；任何角色
//      进入主城会自动发 15000/15300/11602 等协议，从而自动进入索引。）
//   - 请求/回包字段完全来自协议表；数组项由 fillFields 递归补齐，保证 encodeFields 不丢字段。
//   - 不做外发、不碰 ws-auth 协议；只注册本组拥有的社交语义协议。
//
// 说明：好友协议 15000-15015、公会协议 15300-15346 在自动分组中被拆到了 core/battle，
// 但客户端源码（friendctrl / armyctrl）证明它们是好友/公会语义；本周 brief 已由 lead 裁决
// 由 systems-social 拥有并注册（不注册 ws-auth 的 10000/10002/10004/10005/10006/11716、
// 不注册 10003）。可确认的协议段：
//   好友 15000-15015（15001/15015 是纯推送，不注册）、公会 15300-15346（推送/无法确定语义的保持 stub）、
//   groups.social 里的聊天 11601/11602/11650、排行 15611/15650/15651/15676、
//   公会工资/排行 13000-13006（13002 属 core，不注册）。

const SYS_UID = "__xk_social_system__";
const DB_FIELD = "xkSocialDb";
const DAY_MS = 86400000;
const MAX_MEMBERS = 30;
const MAX_CHAT_MESSAGES = 600;
const MAX_CHAT_HISTORY = 80;
const MAX_GUILD_LIST = 50;
const POST_MAX = 200;
const PRIVATE_CHANNEL = 5;
const MAX_GM_MSG_CHARS = 500;
const MAX_BOT_CHUNK_CHARS = 500;
const MAX_BOT_CHUNK_BYTES = 2000;

function isGmSearchQuery(rawQuery) {
  const q = String(rawQuery ?? "").trim().toLowerCase();
  if (!q) return false;
  if (q === String(GM_BOT_ID)) return true;
  const botName = String(GM_BOT_NAME || "OpenPixelCityServer").toLowerCase();
  if (q === "gm" || q.includes("openpixel") || q.includes("助手") || q.includes("服务器")) return true;
  return q.length >= 3 && botName.includes(q);
}

function sanitizeBotReplyText(text) {
  return String(text ?? "")
    .replace(/</g, "＜")
    .replace(/>/g, "＞")
    .replace(/shareVs&/gi, "shareVs＆")
    .replace(/#(1(?:0[1-9]|[1-3]\d|4[0-5]))#/g, "[$1]");
}

function splitBotReply(text, maxChars = MAX_BOT_CHUNK_CHARS, maxBytes = MAX_BOT_CHUNK_BYTES) {
  const clean = sanitizeBotReplyText(text).trim();
  if (!clean) return [];
  const chunks = [];
  const lines = clean.split("\n");
  let current = "";
  let currentChars = 0;
  let currentBytes = 0;
  const flush = () => {
    if (current) {
      chunks.push(current);
      current = "";
      currentChars = 0;
      currentBytes = 0;
    }
  };
  const pushLine = (line) => {
    const lineBytes = Buffer.byteLength(line, "utf8");
    const lineChars = [...line].length;
    if (lineChars <= maxChars && lineBytes <= maxBytes) {
      const sep = current ? "\n" : "";
      const addBytes = sep.length + lineBytes;
      const addChars = sep.length + lineChars;
      if (current && (currentChars + addChars > maxChars || currentBytes + addBytes > maxBytes)) {
        flush();
        current = line;
        currentChars = lineChars;
        currentBytes = lineBytes;
      } else {
        current += sep + line;
        currentChars += addChars;
        currentBytes += addBytes;
      }
      return;
    }
    flush();
    for (const ch of line) {
      const chBytes = Buffer.byteLength(ch, "utf8");
      if (current && (currentChars + 1 > maxChars || currentBytes + chBytes > maxBytes)) {
        flush();
      }
      current += ch;
      currentChars += 1;
      currentBytes += chBytes;
    }
  };
  for (const line of lines) pushLine(line);
  flush();
  return chunks;
}

function gmBotPlayerInfo(nowSec, config) {
  const raw = buildGmBotInfo(nowSec, config) || {};
  const show = Array.isArray(raw.s2h3ow) ? raw.s2h3ow : [];
  const sec = Math.max(0, asInt(raw.l2a3st_login_sec, nowSec));
  return {
    c2o3de: 1,
    m2s3g: "ok",
    p2l3ayer_id: GM_BOT_ID,
    n2a3me: String(raw.n2a3me || GM_BOT_NAME),
    g2u3ild_name: String(raw.g2u3ild_name || "系统"),
    p2l3atform: String(raw.p2l3atform || "local"),
    z2o3ne_id: Math.max(0, asInt(raw.z2o3ne_id, 1)),
    t2y3pe: 0,
    s2e3x: clampInt(raw.s2e3x, 0, 255),
    l2e3vel: clampInt(raw.l2e3vel, 1, 65535),
    t2o3tal_fc: Math.max(0, asInt(raw.t2o3tal_fc, 0)),
    i2s3_online: 1,
    l2a3st_login_sec: sec,
    s2h3ow: show,
    o2f3ficer: Math.max(1, clampInt(raw.o2f3ficer, 1, 127)),
    l2o3gout_time: sec,
    v2i3gour_give_status: 1,
    v2i3gour_gain_status: 0,
  };
}

function toNum(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return 0;
    if (s.includes("~")) {
      const parts = s.split("~");
      if (parts.length !== 2) return 0;
      const hi = Number(parts[0]);
      const lo = Number(parts[1]);
      if (!Number.isFinite(hi) || !Number.isFinite(lo)) return 0;
      const n = hi * 4294967296 + lo;
      return Number.isFinite(n) ? Math.trunc(n) : 0;
    }
    const n = Number(s);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  return 0;
}

function asInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function clampInt(value, min, max) {
  const n = asInt(value, min);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function normalizeIdArray(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    const id = toNum(item && typeof item === "object" ? (item.id ?? item.playerId ?? item.p2l3ayer_id) : item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function fillValue(field, value) {
  if (field.type === "array") {
    const sub = Array.isArray(field.fields) ? field.fields : [];
    if (!Array.isArray(value)) return [];
    return value.map((item) => fillFields(sub, item && typeof item === "object" ? item : {}));
  }
  if (field.type === "int64") {
    if (typeof value === "string" && value.includes("~")) return value;
    const n = Number(value);
    if (!Number.isFinite(n)) return "0~0";
    return Math.trunc(n);
  }
  if (field.type === "string") {
    if (value === undefined || value === null) return "";
    return String(value);
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

// 递归补全一个协议的字段；dispatch 对顶层字段会自动补默认值，但数组项不会，
// 所以返回数组前用本函数把内部每个字段都填好。
function fillFields(fields, obj) {
  const out = {};
  for (const field of fields || []) {
    out[field.name] = fillValue(field, obj ? obj[field.name] : undefined);
  }
  return out;
}

function sFields(protocol, id) {
  return protocol.s1toc2.get(id) || [];
}

function sArrayFields(protocol, id, arrayName) {
  const def = sFields(protocol, id).find((f) => f.name === arrayName && f.type === "array");
  return def && Array.isArray(def.fields) ? def.fields : [];
}

function cFields(protocol, id) {
  return protocol.c1tos2.get(id) || [];
}

function freshDb() {
  return {
    version: 1,
    nextGuildId: 1,
    nextMessageId: 1,
    guilds: {},
    players: {},
    messages: [],
    reports: [],
    feedbacks: [],
  };
}

function hubOf(ctx) {
  const h = ctx && ctx.hub;
  return h && typeof h === "object" ? h : null;
}

function isPlayerOnline(hub, playerId) {
  try {
    return !!(hub && typeof hub.isOnline === "function" && hub.isOnline(playerId));
  } catch {
    return false;
  }
}

function hubSendPlayer(hub, playerId, id, payload) {
  try {
    if (!hub || typeof hub.sendToPlayer !== "function") return 0;
    return Number(hub.sendToPlayer(playerId, id, payload)) || 0;
  } catch {
    return 0;
  }
}

function hubSendPlayers(hub, playerIds, id, payload, opts) {
  try {
    if (!hub || typeof hub.sendToPlayers !== "function") return 0;
    return Number(hub.sendToPlayers(playerIds, id, payload, opts)) || 0;
  } catch {
    return 0;
  }
}

function hubSendGuild(hub, guildId, id, payload, opts) {
  try {
    if (!hub || typeof hub.sendToGuild !== "function") return 0;
    return Number(hub.sendToGuild(guildId, id, payload, opts)) || 0;
  } catch {
    return 0;
  }
}

function hubBroadcast(hub, id, payload, opts) {
  try {
    if (!hub || typeof hub.broadcast !== "function") return 0;
    return Number(hub.broadcast(id, payload, opts)) || 0;
  } catch {
    return 0;
  }
}

function ensureGuildRecord(g, key) {
  if (!g || typeof g !== "object") return;
  if (!Number.isFinite(g.id) || !g.id) g.id = asInt(key, 0) || asInt(g.guildId, 0);
  if (typeof g.name !== "string") g.name = "";
  if (typeof g.board !== "string") g.board = "";
  if (typeof g.notice !== "string") g.notice = "";
  if (typeof g.banner !== "string") g.banner = "";
  if (typeof g.leaderName !== "string") g.leaderName = "";
  g.level = Math.max(1, asInt(g.level, 1));
  g.exp = Math.max(0, asInt(g.exp, 0));
  g.buildVal = Math.max(0, asInt(g.buildVal, g.exp));
  g.flagId = Math.max(0, asInt(g.flagId, 0));
  g.joinType = clampInt(g.joinType, 0, 255);
  g.joinLev = clampInt(g.joinLev, 0, 255);
  g.maxMembers = clampInt(g.maxMembers, 1, 200);
  g.createdAt = Math.max(0, asInt(g.createdAt, 0));
  g.donations = Math.max(0, asInt(g.donations, 0));
  g.donateCount = Math.max(0, asInt(g.donateCount, 0));
  g.fc = Math.max(0, asInt(g.fc, 0));
  g.leaderId = toNum(g.leaderId);
  g.leaderLev = clampInt(g.leaderLev, 1, 65535);
  if (!Array.isArray(g.members)) g.members = [];
  for (const m of g.members) {
    if (!m || typeof m !== "object") continue;
    m.playerId = toNum(m.playerId);
    m.post = clampInt(m.post, 0, 255);
    m.joinTime = Math.max(0, asInt(m.joinTime, g.createdAt));
    m.value = Math.max(0, asInt(m.value, 0));
    m.dailyValue = Math.max(0, asInt(m.dailyValue, 0));
    m.donateTimes = Math.max(0, asInt(m.donateTimes, 0));
    m.donateSec = Math.max(0, asInt(m.donateSec, 0));
    m.weekVal = Math.max(0, asInt(m.weekVal, 0));
  }
  g.members = g.members.filter((m) => m.playerId);
  if (!Array.isArray(g.applications)) g.applications = [];
  for (const a of g.applications) {
    if (!a || typeof a !== "object") continue;
    a.playerId = toNum(a.playerId);
    a.time = Math.max(0, asInt(a.time, 0));
  }
  g.applications = g.applications.filter((a) => a.playerId);
  if (!Array.isArray(g.logs)) g.logs = [];
  for (const entry of g.logs) {
    if (!entry || typeof entry !== "object") continue;
    entry.time = Math.max(0, asInt(entry.time, 0));
    if (!Array.isArray(entry.list)) entry.list = [];
    for (const l of entry.list) {
      if (!l || typeof l !== "object") continue;
      l.type = asInt(l.type, 0);
      if (typeof l.name !== "string") l.name = "";
      if (typeof l.name2 !== "string") l.name2 = "";
    }
  }
  if (!Array.isArray(g.claims)) g.claims = [];
  if (!Array.isArray(g.taskClaims)) g.taskClaims = [];
  if (!g.taskProgress || typeof g.taskProgress !== "object" || Array.isArray(g.taskProgress)) g.taskProgress = {};
  if (!g.memberRewardTypes || typeof g.memberRewardTypes !== "object" || Array.isArray(g.memberRewardTypes)) {
    g.memberRewardTypes = {};
  }
  if (!Array.isArray(g.weeklyHistory)) g.weeklyHistory = [];
  if (!Array.isArray(g.mails)) g.mails = [];
}

function ensureDb(db) {
  if (!db || typeof db !== "object" || Array.isArray(db)) return freshDb();
  if (!db.guilds || typeof db.guilds !== "object" || Array.isArray(db.guilds)) db.guilds = {};
  for (const [key, g] of Object.entries(db.guilds)) ensureGuildRecord(g, key);
  if (!db.players || typeof db.players !== "object" || Array.isArray(db.players)) db.players = {};
  if (!Array.isArray(db.messages)) db.messages = [];
  for (const m of db.messages) {
    if (!m || typeof m !== "object") continue;
    if (!Array.isArray(m.likes)) m.likes = [];
    for (const l of m.likes) {
      if (!l || typeof l !== "object") continue;
      l.playerId = toNum(l.playerId);
      l.status = asInt(l.status, 1);
    }
    m.likes = m.likes.filter((l) => l.playerId);
  }
  if (!Array.isArray(db.reports)) db.reports = [];
  if (!Array.isArray(db.feedbacks)) db.feedbacks = [];
  db.nextGuildId = Math.max(asInt(db.nextGuildId, 1), 1);
  for (const gid of Object.keys(db.guilds)) {
    const g = db.guilds[gid];
    if (g && g.id >= db.nextGuildId) db.nextGuildId = g.id + 1;
  }
  db.nextMessageId = Math.max(asInt(db.nextMessageId, 1), 1);
  for (const m of db.messages) {
    if (m && m.seq >= db.nextMessageId) db.nextMessageId = m.seq + 1;
  }
  return db;
}

function loadDb(store) {
  let acc = store.getAccount(SYS_UID);
  if (!acc) acc = store.getOrCreateAccount(SYS_UID, { system: "social" });
  const existing = acc[DB_FIELD];
  const db = ensureDb(existing);
  if (db !== existing) acc[DB_FIELD] = db;
  return { acc, db };
}

function ensureSocialState(player) {
  if (!player || typeof player !== "object") return null;
  if (!player.state || typeof player.state !== "object" || Array.isArray(player.state)) player.state = {};
  let ps = player.state.social;
  if (!ps || typeof ps !== "object" || Array.isArray(ps)) ps = player.state.social = {};
  ps.friends = normalizeIdArray(ps.friends).filter((id) => !isGmBot(id));
  ps.blocked = normalizeIdArray(ps.blocked).filter((id) => !isGmBot(id));
  ps.guildApplied = normalizeIdArray(ps.guildApplied);
  if (!Array.isArray(ps.friendRequests)) ps.friendRequests = [];
  {
    const out = [];
    const seen = new Set();
    for (const r of ps.friendRequests) {
      const id = toNum(r && typeof r === "object" ? (r.id ?? r.playerId ?? r.p2l3ayer_id) : r);
      if (!id || isGmBot(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, time: Math.max(0, asInt(r && typeof r === "object" ? (r.time ?? r.t2i3me) : 0, 0)) });
    }
    ps.friendRequests = out;
  }
  if (!Array.isArray(ps.guildInvites)) ps.guildInvites = [];
  {
    const out = [];
    const seen = new Set();
    for (const inv of ps.guildInvites) {
      const gid = toNum(inv && typeof inv === "object" ? (inv.guildId ?? inv.g2u3ild_id) : inv);
      if (!gid || seen.has(gid)) continue;
      seen.add(gid);
      out.push({
        guildId: gid,
        time: Math.max(0, asInt(inv && typeof inv === "object" ? inv.time : 0, 0)),
        from: toNum(inv && typeof inv === "object" ? inv.from : 0),
      });
    }
    ps.guildInvites = out;
  }
  ps.guildId = Math.max(0, asInt(ps.guildId, 0));
  if (!ps.gifts || typeof ps.gifts !== "object" || Array.isArray(ps.gifts)) {
    ps.gifts = { day: 0, sent: {}, received: {}, inbox: [] };
  }
  if (!ps.gifts.sent || typeof ps.gifts.sent !== "object" || Array.isArray(ps.gifts.sent)) ps.gifts.sent = {};
  if (!ps.gifts.received || typeof ps.gifts.received !== "object" || Array.isArray(ps.gifts.received)) ps.gifts.received = {};
  if (!Array.isArray(ps.gifts.inbox)) ps.gifts.inbox = [];
  ps.gifts.day = asInt(ps.gifts.day, 0);
  {
    const out = [];
    for (const g of ps.gifts.inbox) {
      const from = toNum(g && typeof g === "object" ? g.from : g);
      if (!from) continue;
      out.push({ from, time: Math.max(0, asInt(g && typeof g === "object" ? g.time : 0, 0)) });
    }
    ps.gifts.inbox = out;
  }
  if (typeof ps.guildName !== "string") ps.guildName = "";
  return ps;
}

function normalizeGifts(ps, nowMs) {
  const day = Math.floor(nowMs / DAY_MS);
  if (ps.gifts.day !== day) {
    ps.gifts.day = day;
    ps.gifts.sent = {};
    ps.gifts.received = {};
  }
  return day;
}

function touchIndex(db, player) {
  if (!player || typeof player !== "object") return;
  const id = toNum(player.id);
  if (!id || isGmBot(id)) return;
  const ps = ensureSocialState(player);
  const snap = {
    id,
    uid: typeof player.uid === "string" ? player.uid : String(player.uid ?? ""),
    name: typeof player.name === "string" ? player.name : `玩家${id}`,
    sex: asInt(player.sex, 1),
    level: asInt(player.level, 1),
    exp: asInt(player.exp, 0),
    guildId: Math.max(0, asInt(ps.guildId, 0)),
    createdAt: Math.max(0, asInt(player.createdAt, 0)),
    lastLoginAt: Math.max(0, asInt(player.lastLoginAt, 0)),
  };
  const prev = db.players[String(id)];
  if (
    prev &&
    prev.uid === snap.uid &&
    prev.name === snap.name &&
    prev.sex === snap.sex &&
    prev.level === snap.level &&
    prev.exp === snap.exp &&
    prev.guildId === snap.guildId
  ) {
    prev.createdAt = snap.createdAt;
    prev.lastLoginAt = snap.lastLoginAt;
    return;
  }
  db.players[String(id)] = snap;
}

function resolvePlayer(store, db, rawId) {
  const id = toNum(rawId);
  if (!id || isGmBot(id)) return null;
  const live = store.getPlayer(id);
  if (live) {
    ensureSocialState(live);
    return live;
  }
  const snap = db.players[String(id)];
  if (!snap) return null;
  return {
    id,
    uid: snap.uid || "",
    name: snap.name || `玩家${id}`,
    sex: asInt(snap.sex, 1),
    level: asInt(snap.level, 1),
    exp: asInt(snap.exp, 0),
    createdAt: asInt(snap.createdAt, 0),
    lastLoginAt: asInt(snap.lastLoginAt, 0),
    openTime: Math.floor(asInt(snap.createdAt, 0) / 1000),
    loginCount: 1,
    state: {
      social: {
        guildId: asInt(snap.guildId, 0),
        friends: [],
        blocked: [],
        guildApplied: [],
        guildInvites: [],
        friendRequests: [],
        gifts: { day: 0, sent: {}, received: {}, inbox: [] },
      },
    },
    _synthetic: true,
  };
}

function guildIdOf(player) {
  const ps = ensureSocialState(player);
  return Math.max(0, asInt(ps.guildId, 0));
}

function guildOfPlayer(db, player) {
  const gid = guildIdOf(player);
  if (!gid) return null;
  return db.guilds[String(gid)] || null;
}

function memberOf(guild, playerId) {
  if (!guild) return null;
  const id = toNum(playerId);
  return guild.members.find((m) => m.playerId === id) || null;
}

function setGuildId(player, guildId, guildName, guildPost) {
  const ps = ensureSocialState(player);
  const gid = Math.max(0, asInt(guildId, 0));
  ps.guildId = gid;
  if (gid) {
    if (typeof guildName === "string") ps.guildName = guildName;
    if (guildPost !== undefined) ps.guildPost = Math.max(0, asInt(guildPost, 0));
    ps.guildApplied = ps.guildApplied.filter((x) => x !== gid);
    ps.guildInvites = ps.guildInvites.filter((inv) => inv.guildId !== gid);
  } else {
    ps.guildName = "";
    ps.guildPost = 0;
  }
}

function addGuildLog(guild, type, name, name2, nowSec) {
  const time = Math.max(0, asInt(nowSec, 0));
  let entry = guild.logs.find((e) => e.time === time);
  if (!entry) {
    entry = { time, list: [] };
    guild.logs.unshift(entry);
  }
  entry.list.unshift({ type, name, name2 });
  if (guild.logs.length > 50) guild.logs.length = 50;
}

function playerScore(player) {
  return asInt(player.level, 1) * 1000 + asInt(player.exp, 0);
}

function guildScore(guild) {
  return asInt(guild.exp, 0) + asInt(guild.level, 1) * 1000 + asInt(guild.donations, 0) * 10;
}

function playerInfo(db, player, hub) {
  const ps = ensureSocialState(player);
  const gid = Math.max(0, asInt(ps.guildId, 0));
  const guild = gid ? db.guilds[String(gid)] : null;
  const snap = db.players[String(player.id)] || {};
  const lastLogin = Math.max(asInt(player.lastLoginAt, 0), asInt(snap.lastLoginAt, 0));
  const totalFc = asInt(player.level, 1) * 1000 + asInt(player.exp, 0);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    p2l3ayer_id: player.id,
    n2a3me: player.name || snap.name || `玩家${player.id}`,
    g2u3ild_name: guild ? guild.name : "",
    p2l3atform: "android",
    z2o3ne_id: 0,
    t2y3pe: 0,
    s2e3x: clampInt(player.sex, 0, 255),
    l2e3vel: clampInt(player.level, 1, 65535),
    t2o3tal_fc: totalFc,
    i2s3_online: isPlayerOnline(hub, player.id) ? 1 : 0,
    l2a3st_login_sec: Math.max(0, Math.floor(lastLogin / 1000)),
    s2h3ow: [],
    o2f3ficer: 1,
    l2o3gout_time: Math.max(0, Math.floor(lastLogin / 1000)),
    v2i3gour_give_status: 1,
    v2i3gour_gain_status: 0,
  };
}

function begin(ctx) {
  if (!ctx || !ctx.player || !ctx.player.id) return null;
  const { acc, db } = loadDb(ctx.store);
  const ps = ensureSocialState(ctx.player);
  touchIndex(db, ctx.player);
  const nowMs = typeof ctx.now === "number" ? ctx.now : Date.now();
  return { acc, db, ps, player: ctx.player, nowMs, nowSec: Math.floor(nowMs / 1000) };
}

function persist(ctx, env, extras) {
  const seen = new Set();
  const list = [env.player].concat(Array.isArray(extras) ? extras : extras ? [extras] : []);
  for (const p of list) {
    if (!p || !p.id || p._synthetic) continue;
    const key = String(p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    ctx.store.savePlayer(p);
  }
  ctx.store.saveAccount(env.acc);
}

function ensureGuildMembership(guild, player, post, nowSec) {
  const id = toNum(player.id);
  let member = memberOf(guild, id);
  if (member) return member;
  member = {
    playerId: id,
    post: clampInt(post, 0, 255),
    joinTime: Math.max(0, asInt(nowSec, 0)),
    value: 0,
    dailyValue: 0,
    donateTimes: 0,
    donateSec: 0,
    weekVal: 0,
  };
  guild.members.push(member);
  return member;
}

export function createSocialHandlers(protocol) {
  const handlers = [];
  function add(id, fn, info = {}) {
    if (!protocol.c1tos2.has(id)) {
      throw new Error(`social handler ${id}: protocol c1tos2 entry is missing`);
    }
    handlers.push({
      id,
      fn,
      status: info.status || "implemented",
      path: "systems/social/index.js",
      note: info.note || "",
    });
  }
  const item = (id, arrayName, obj) => fillFields(sArrayFields(protocol, id, arrayName), obj || {});

  function guildListItem(db, guild, viewerPs) {
    return item(15306, "g2u3ild_list", {
      g2u3ild_id: guild.id,
      n2a3me: guild.name,
      l2e3vel: clampInt(guild.level, 0, 255),
      b2o3ard: guild.board,
      l2e3ader_name: guild.leaderName,
      l2e3ader_id: guild.leaderId,
      l2e3ader_lev: clampInt(guild.leaderLev, 1, 65535),
      o2f3ficer: Math.max(1, asInt(guild.leaderOfficer, 1)),
      m2e3m_num: clampInt(guild.members.length, 0, 65535),
      m2a3x_mem_num: clampInt(guild.maxMembers, 0, 65535),
      i2n3_apply: viewerPs && viewerPs.guildApplied.includes(guild.id) ? 1 : 0,
      j2o3in_type: clampInt(guild.joinType, 0, 255),
      j2o3in_lev: clampInt(guild.joinLev, 0, 255),
      f2c: Math.max(0, asInt(guild.fc, 0)),
      f2l3ag_id: Math.max(0, asInt(guild.flagId, 0)),
      b2a3nner: guild.banner || "",
      a2c3tive: 1,
      s2h3ow: [],
      m2e3dal: [],
    });
  }

  function guildApplications(db, store, guild, hub) {
    const out = [];
    for (const app of guild.applications) {
      const p = resolvePlayer(store, db, app.playerId);
      if (!p) continue;
      const info = playerInfo(db, p, hub);
      out.push(
        item(15312, "l2i3st", {
          p2l3ayer_id: app.playerId,
          n2a3me: info.n2a3me,
          s2e3x: info.s2e3x,
          l2e3v: clampInt(info.l2e3vel, 0, 65535),
          t2i3me: Math.max(0, asInt(app.time, 0)),
          f2c: info.t2o3tal_fc,
          s2t3atus: info.i2s3_online,
          l2a3st_login: info.l2a3st_login_sec,
          s2h3ow: [],
          o2f3ficer: 1,
        }),
      );
    }
    return out;
  }

  function guildMemberItems(db, store, guild, hub) {
    const out = [];
    for (const m of guild.members) {
      const p = resolvePlayer(store, db, m.playerId);
      const info = p ? playerInfo(db, p, hub) : null;
      out.push(
        item(15301, "m2e3mbers", {
          p2l3ayer_id: m.playerId,
          n2a3me: info ? info.n2a3me : `玩家${m.playerId}`,
          s2e3x: info ? info.s2e3x : 1,
          l2e3v: info ? clampInt(info.l2e3vel, 0, 65535) : 1,
          p2o3st: clampInt(m.post, 0, 255),
          e2n3ter_time: Math.max(0, asInt(m.joinTime, 0)),
          l2a3st_logout: info ? info.l2a3st_login_sec : 0,
          s2t3atus: isPlayerOnline(hub, m.playerId) ? 1 : 0,
          v2a3lue: Math.max(0, asInt(m.value, 0)),
          d2a3ily_value: Math.max(0, asInt(m.dailyValue, 0)),
          f2c: info ? info.t2o3tal_fc : 0,
          a2c3tive_lev: 1,
          s2h3ow: [],
          o2f3ficer: m.post >= 100 ? 1 : 0,
        }),
      );
    }
    return out;
  }

  function buildGuildInfo(guild, post) {
    return fillFields(sFields(protocol, 15300), {
      g2u3ild_id: guild.id,
      n2a3me: guild.name,
      l2e3v: clampInt(guild.level, 0, 255),
      e2x3p: Math.max(0, asInt(guild.exp, 0)),
      b2o3ard: guild.board,
      l2e3ader_name: guild.leaderName,
      l2e3ader_id: guild.leaderId,
      l2e3ader_lev: clampInt(guild.leaderLev, 1, 65535),
      l2e3ader_officer: 1,
      m2e3m_num: clampInt(guild.members.length, 0, 65535),
      m2a3x_mem_num: clampInt(guild.maxMembers, 0, 65535),
      c2r3eate_time: clampInt(guild.createdAt, 0, 4294967295),
      p2o3st: clampInt(post, 0, 255),
      j2o3in_type: clampInt(guild.joinType, 0, 255),
      j2o3in_lev: clampInt(guild.joinLev, 0, 255),
      f2c: Math.max(0, asInt(guild.fc, 0)),
      f2l3ag_id: Math.max(0, asInt(guild.flagId, 0)),
      b2a3nner: guild.banner || "",
      r2e3cruit_count: 0,
      m2a3il_count: guild.mails.length ? clampInt(guild.mails.length, 0, 255) : 0,
      l2i3st: [],
      a2c3tive: 1,
      n2e3w_notice: 0,
      s2h3ow: [],
    });
  }

  function buildSacrificeInfo(db, store, guild, hub) {
    const logs = guild.members
      .filter((m) => m.donateTimes > 0)
      .sort((a, b) => b.donateSec - a.donateSec || b.weekVal - a.weekVal)
      .slice(0, 30)
      .map((m) => {
        const p = resolvePlayer(store, db, m.playerId);
        const info = p ? playerInfo(db, p, hub) : null;
        return item(15324, "l2o3g", {
          p2l3ayer_id: m.playerId,
          p2l3ayer_name: info ? info.n2a3me : `玩家${m.playerId}`,
          l2e3v: info ? clampInt(info.l2e3vel, 0, 32767) : 1,
          s2h3ow: [],
          o2f3ficer: m.post >= 100 ? 1 : 0,
          t2i3mes: clampInt(m.donateTimes, 0, 32767),
          s2e3c: clampInt(m.donateSec, 0, 2147483647),
        });
      });
    return fillFields(sFields(protocol, 15324), {
      s2a3crifice_count: clampInt(guild.donateCount, 0, 255),
      s2a3crifice_num: clampInt(guild.donations, 0, 65535),
      r2a3ward_list: [],
      l2o3g: logs,
    });
  }

  function buildGuildInviteList(db, store, ps) {
    const list = [];
    for (const inv of ps.guildInvites) {
      const guild = db.guilds[String(inv.guildId)];
      if (!guild) continue;
      if (asInt(ps.guildId, 0) > 0) continue;
      const inviter = resolvePlayer(store, db, inv.from);
      list.push(
        item(15337, "g2u3ild_invite_list", {
          g2u3ild_id: guild.id,
          g2u3ild_name: guild.name,
          i2n3vite_id: inv.from || 0,
          i2n3vite_name: inviter ? inviter.name || `玩家${inviter.id}` : `玩家${inv.from || 0}`,
          i2n3vite_officer: 1,
          l2e3v: clampInt(guild.level, 0, 255),
          m2e3m_num: clampInt(guild.members.length, 0, 65535),
          m2a3x_mem_num: clampInt(guild.maxMembers, 0, 65535),
          f2l3ag_id: Math.max(0, asInt(guild.flagId, 0)),
          m2e3dal: [],
          s2h3ow: [],
        }),
      );
    }
    return list;
  }

  function pushGuildInfo(hub, guild, opts = {}) {
    if (!hub || !guild) return 0;
    const excl = toNum(opts.excludePlayerId);
    let sent = 0;
    for (const m of guild.members) {
      if (excl && m.playerId === excl) continue;
      sent += hubSendPlayer(hub, m.playerId, 15300, buildGuildInfo(guild, m.post));
    }
    return sent;
  }

  function pushGuildMembers(hub, store, db, guild, opts = {}) {
    if (!hub || !guild) return 0;
    const payload = fillFields(sFields(protocol, 15301), {
      g2u3ild_id: guild.id,
      m2e3mbers: guildMemberItems(db, store, guild, hub),
      m2e3dal: [],
    });
    return hubSendGuild(hub, guild.id, 15301, payload, opts);
  }

  function pushGuildMemCount(hub, guild, opts = {}) {
    if (!hub || !guild) return 0;
    return hubSendGuild(hub, guild.id, 15346, {
      m2e3m_num: clampInt(guild.members.length, 0, 65535),
      m2a3x_mem_num: clampInt(guild.maxMembers, 0, 65535),
    }, opts);
  }

  function pushGuildApplyList(hub, store, db, guild) {
    if (!hub || !guild) return 0;
    const officerIds = guild.members.filter((m) => m.post >= 60).map((m) => m.playerId);
    if (officerIds.length === 0) return 0;
    const payload = fillFields(sFields(protocol, 15312), {
      l2i3st: guildApplications(db, store, guild, hub),
    });
    return hubSendPlayers(hub, officerIds, 15312, payload);
  }

  // 日志是两层嵌套数组，需要按字段递归构造。
  function guildLogItemsFull(guild) {
    const logDef = sFields(protocol, 15340).find((f) => f.name === "g2u3ild_log_list");
    const entryFields = logDef && Array.isArray(logDef.fields) ? logDef.fields : [];
    const listField = entryFields.find((f) => f.name === "l2o3g_list");
    const subFields = listField && Array.isArray(listField.fields) ? listField.fields : [];
    return guild.logs.slice(0, 50).map((entry) =>
      fillFields(entryFields, {
        l2o3g_time: clampInt(entry.time, 0, 2147483647),
        l2o3g_list: (entry.list || []).slice(0, 20).map((l) =>
          fillFields(subFields, {
            t2y3pe: clampInt(l.type, -128, 127),
            l2o3g_name: l.name || "",
            l2o3g_name2: l.name2 || "",
          }),
        ),
      }),
    );
  }

  function friendJoinItem(store, db, ps, friendId, id, arrayName, nowMs, extras) {
    const p = resolvePlayer(store, db, friendId);
    if (!p) return null;
    const info = playerInfo(db, p);
    const key = String(friendId);
    return item(id, arrayName, {
      ...info,
      ...(extras || {}),
      v2i3gour_give_status: ps.gifts.sent[key] ? 1 : 0,
      v2i3gour_gain_status: ps.gifts.received[key] ? 1 : 0,
    });
  }

  function makeMessageRecord(env, ps, channel, targetId, text, opts = {}) {
    const seq = env.db.nextMessageId++;
    const guild = guildOfPlayer(env.db, env.player);
    return {
      seq,
      channel: clampInt(channel, 0, 255),
      talkTime: env.nowSec,
      targetPlayerId: targetId,
      targetSrvId: 0,
      playerId: env.player.id,
      serverId: 0,
      name: env.player.name || `玩家${env.player.id}`,
      sex: asInt(env.player.sex, 1),
      level: asInt(env.player.level, 1),
      bubbleId: 0,
      city: "",
      msg: text,
      show: [],
      officer: 1,
      offlineFlag: 0,
      onlyMsgId: opts.onlyMsgId !== undefined ? String(opts.onlyMsgId) : `${env.nowSec}-${seq}`,
      likes: [],
      guildId: guild ? guild.id : 0,
    };
  }

  function makeGmReplyRecord(env, bot, text) {
    const seq = env.db.nextMessageId++;
    return {
      seq,
      channel: PRIVATE_CHANNEL,
      talkTime: env.nowSec,
      targetPlayerId: env.player.id,
      targetSrvId: 0,
      playerId: GM_BOT_ID,
      serverId: 0,
      name: bot.n2a3me,
      sex: clampInt(bot.s2e3x, 0, 255),
      level: clampInt(bot.l2e3vel, 1, 65535),
      bubbleId: 0,
      city: "",
      msg: text,
      show: bot.s2h3ow,
      officer: Math.max(1, clampInt(bot.o2f3ficer, 1, 127)),
      offlineFlag: 0,
      onlyMsgId: "",
      likes: [],
      guildId: 0,
    };
  }

  function sendSelf(hub, ctx, playerId, id, payload) {
    if (!protocol.s1toc2.has(id)) return 0;
    const filled = fillFields(sFields(protocol, id), payload || {});
    const sent = hubSendPlayer(hub, playerId, id, filled);
    if (!sent) {
      try {
        return ctx.send(id, filled) ? 1 : 0;
      } catch {
        return 0;
      }
    }
    return sent;
  }

  function messageBase(record) {
    return {
      c2h3annel: clampInt(record.channel, 0, 255),
      t2a3lk_time: clampInt(record.talkTime, 0, 4294967295),
      t2a3r_player_id: record.targetPlayerId || 0,
      t2a3r_srv_id: 0,
      p2l3ayer_id: record.playerId,
      s2r3v_id: 0,
      n2a3me: record.name,
      s2e3x: clampInt(record.sex, 0, 255),
      l2e3v: clampInt(record.level, 0, 65535),
      b2u3bble_id: 0,
      c2i3ty: record.city || "",
      m2s3g: record.msg,
      s2h3ow: Array.isArray(record.show) ? record.show : [],
      o2f3ficer: Math.max(1, clampInt(record.officer, 1, 127)),
      only_msg_id: record.onlyMsgId ?? "",
      likes: (record.likes || []).map((l) => ({ player_id: l.playerId, likes_status: l.status })),
    };
  }

  function messageItem(record) {
    return item(11602, "m2s3g_list", { ...messageBase(record), o2f3fline_flag: 0 });
  }

  function messagePush(record) {
    return fillFields(sFields(protocol, 11606), messageBase(record));
  }

  function rankedGuilds(db) {
    return Object.values(db.guilds).sort((a, b) => {
      const d = guildScore(b) - guildScore(a);
      if (d !== 0) return d;
      return a.id - b.id;
    });
  }

  function allKnownPlayers(db, store) {
    const ids = new Set(Object.keys(db.players).map((x) => toNum(x)));
    const out = [];
    const seen = new Set();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const p = resolvePlayer(store, db, id);
      if (p) out.push(p);
    }
    return out;
  }

  // ---------------- 公会（15300-15346） ----------------

  add(
    15300,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return {};
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) {
        persist(ctx, env);
        return {};
      }
      const me = memberOf(guild, env.player.id);
      const info = buildGuildInfo(guild, me ? me.post : 0);
      persist(ctx, env);
      return info;
    },
    { note: "读我的公会信息；无公会时返回默认空壳（g2u3ild_id=0/name=''）" },
  );

  add(
    15301,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_id: 0, m2e3mbers: [], m2e3dal: [] };
      const requested = toNum(ctx.data.g2u3ild_id);
      const mine = guildOfPlayer(env.db, env.player);
      const guild = requested ? env.db.guilds[String(requested)] || null : mine;
      if (!guild) {
        persist(ctx, env);
        return { g2u3ild_id: requested || 0, m2e3mbers: [], m2e3dal: [] };
      }
      const reply = {
        g2u3ild_id: guild.id,
        m2e3mbers: guildMemberItems(env.db, ctx.store, guild, hubOf(ctx)),
        m2e3dal: [],
      };
      persist(ctx, env);
      return reply;
    },
    { note: "公会成员列表；g2u3ild_id=0 表示查询自己的公会，s2t3atus 为实时在线状态" },
  );

  add(
    15302,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_list: [] };
      const query = String(ctx.data.n2a3me ?? "").trim().toLowerCase();
      const list = Object.values(env.db.guilds)
        .filter((g) => !query || g.name.toLowerCase().includes(query))
        .sort((a, b) => guildScore(b) - guildScore(a) || a.id - b.id)
        .slice(0, MAX_GUILD_LIST)
        .map((g) => guildListItem(env.db, g, env.ps));
      persist(ctx, env);
      return { g2u3ild_list: list };
    },
    { note: "按名称搜索公会" },
  );

  add(
    15303,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const name = String(ctx.data.n2a3me ?? "").trim();
      if (!name) return { r2e3s: 0, m2s3g: "公会名称不能为空" };
      if ([...name].length > 16) return { r2e3s: 0, m2s3g: "公会名称过长" };
      if (guildOfPlayer(env.db, env.player)) return { r2e3s: 0, m2s3g: "已加入公会" };
      if (Object.values(env.db.guilds).some((g) => g.name === name)) {
        return { r2e3s: 0, m2s3g: "公会名称已存在" };
      }
      const nowSec = env.nowSec;
      const id = env.db.nextGuildId++;
      const guild = {
        id,
        name,
        board: String(ctx.data.b2o3ard ?? ""),
        banner: "",
        level: 1,
        exp: 0,
        buildVal: 0,
        flagId: Math.max(0, asInt(ctx.data.f2l3ag_id, 0)),
        joinType: clampInt(ctx.data.t2y3pe, 0, 255),
        joinLev: clampInt(ctx.data.l2e3v, 0, 65535),
        maxMembers: MAX_MEMBERS,
        createdAt: nowSec,
        leaderId: env.player.id,
        leaderName: env.player.name || `玩家${env.player.id}`,
        leaderLev: clampInt(env.player.level, 1, 65535),
        members: [],
        applications: [],
        logs: [],
        claims: [],
        taskClaims: [],
        taskProgress: {},
        memberRewardTypes: {},
        weeklyHistory: [],
        mails: [],
        donations: 0,
        donateCount: 0,
        fc: 0,
        notice: "",
        banner: "",
      };
      ensureGuildMembership(guild, env.player, 100, nowSec);
      env.db.guilds[String(id)] = guild;
      setGuildId(env.player, id);
      touchIndex(env.db, env.player);
      addGuildLog(guild, 1, name, "", nowSec);
      persist(ctx, env);
      return { r2e3s: 1, m2s3g: "ok", n2a3me: name, i2n3dex: 0 };
    },
    { note: "创建公会（写）；名称唯一，自动把创建者设为会长" },
  );

  add(
    15304,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { i2d: toNum(ctx.data.i2d), r2e3s: 0, m2s3g: "no player" };
      const gid = toNum(ctx.data.i2d);
      const guild = env.db.guilds[String(gid)];
      if (!guild) return { i2d: gid, r2e3s: 0, m2s3g: "公会不存在" };
      if (guildOfPlayer(env.db, env.player)) return { i2d: gid, r2e3s: 0, m2s3g: "已加入公会" };
      if (guild.members.length >= guild.maxMembers) {
        return { i2d: gid, r2e3s: 0, m2s3g: "公会成员已满" };
      }
      if (asInt(env.player.level, 1) < guild.joinLev) {
        return { i2d: gid, r2e3s: 0, m2s3g: "等级不符" };
      }
      if (guild.joinType === 0) {
        ensureGuildMembership(guild, env.player, 10, env.nowSec);
        setGuildId(env.player, gid, guild.name, 10);
        touchIndex(env.db, env.player);
        addGuildLog(guild, 2, env.player.name || `玩家${env.player.id}`, "", env.nowSec);
        persist(ctx, env);
        const hub = hubOf(ctx);
        pushGuildMembers(hub, ctx.store, env.db, guild, { excludePlayerId: env.player.id });
        pushGuildMemCount(hub, guild, { excludePlayerId: env.player.id });
        pushGuildInfo(hub, guild, { excludePlayerId: env.player.id });
        return { i2d: gid, r2e3s: 2, m2s3g: "ok" };
      }
      if (!guild.applications.some((a) => a.playerId === env.player.id)) {
        guild.applications.push({ playerId: env.player.id, time: env.nowSec });
      }
      if (!env.ps.guildApplied.includes(gid)) env.ps.guildApplied.push(gid);
      addGuildLog(guild, 3, env.player.name || `玩家${env.player.id}`, "", env.nowSec);
      persist(ctx, env);
      pushGuildApplyList(hubOf(ctx), ctx.store, env.db, guild);
      return { i2d: gid, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "申请/加入公会（写）；join_type=0 直接加入(res=2)，其余进入审批(res=1)" },
  );

  add(
    15305,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { e2x3pire: 0, r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { e2x3pire: 0, r2e3s: 0, m2s3g: "未加入公会" };
      const me = memberOf(guild, env.player.id);
      if (!me) {
        setGuildId(env.player, 0);
        persist(ctx, env);
        return { e2x3pire: 0, r2e3s: 1, m2s3g: "ok" };
      }
      const changed = [];
      if (me.post >= 100) {
        const others = guild.members.filter((m) => m.playerId !== env.player.id);
        if (others.length === 0) {
          for (const m of guild.members) {
            const p = ctx.store.getPlayer(m.playerId);
            if (p) {
              setGuildId(p, 0);
              touchIndex(env.db, p);
              changed.push(p);
            }
          }
          delete env.db.guilds[String(guild.id)];
        } else {
          guild.members = others;
          const next = others
            .slice()
            .sort((a, b) => b.post - a.post || a.joinTime - b.joinTime)[0];
          next.post = 100;
          const np = ctx.store.getPlayer(next.playerId);
          if (np) {
            guild.leaderId = np.id;
            guild.leaderName = np.name || `玩家${np.id}`;
            guild.leaderLev = clampInt(np.level, 1, 65535);
            setGuildId(np, guild.id);
            touchIndex(env.db, np);
            changed.push(np);
          } else {
            guild.leaderId = next.playerId;
            guild.leaderName = `玩家${next.playerId}`;
            setGuildId(env.player, 0);
          }
          addGuildLog(guild, 4, env.player.name || `玩家${env.player.id}`, guild.leaderName, env.nowSec);
        }
      } else {
        guild.members = guild.members.filter((m) => m.playerId !== env.player.id);
        addGuildLog(guild, 4, env.player.name || `玩家${env.player.id}`, "", env.nowSec);
      }
      setGuildId(env.player, 0);
      touchIndex(env.db, env.player);
      persist(ctx, env, changed);
      if (env.db.guilds[String(guild.id)]) {
        const hub = hubOf(ctx);
        pushGuildMembers(hub, ctx.store, env.db, guild);
        pushGuildMemCount(hub, guild);
        pushGuildInfo(hub, guild);
      }
      return { e2x3pire: 0, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "退出公会（写）；会长退出时移交给成员，最后一人则解散" },
  );

  add(
    15306,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_list: [] };
      const list = Object.values(env.db.guilds)
        .sort((a, b) => guildScore(b) - guildScore(a) || a.id - b.id)
        .slice(0, MAX_GUILD_LIST)
        .map((g) => guildListItem(env.db, g, env.ps));
      persist(ctx, env);
      return { g2u3ild_list: list };
    },
    { note: "公会列表（读）" },
  );

  add(
    15307,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { r2e3s: 0, m2s3g: "未加入公会" };
      const me = memberOf(guild, env.player.id);
      if (!me || me.post < 100) return { r2e3s: 0, m2s3g: "只有会长可以任命" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      const post = clampInt(ctx.data.p2o3st, 0, 255);
      const target = memberOf(guild, targetId);
      if (!target) return { r2e3s: 0, m2s3g: "成员不存在" };
      if (post === 100 || targetId === env.player.id) return { r2e3s: 0, m2s3g: "请使用转让会长" };
      if (![10, 20, 60, 80].includes(post)) return { r2e3s: 0, m2s3g: "职位不合法" };
      target.post = post;
      addGuildLog(guild, 5, env.player.name || "", `玩家${targetId}`, env.nowSec);
      persist(ctx, env);
      const hub = hubOf(ctx);
      pushGuildMembers(hub, ctx.store, env.db, guild);
      pushGuildInfo(hub, guild, { excludePlayerId: env.player.id });
      return { r2e3s: 1, m2s3g: "ok" };
    },
    { note: "任命公会职位（写）" },
  );

  add(
    15308,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { r2e3s: 0, m2s3g: "未加入公会" };
      const me = memberOf(guild, env.player.id);
      if (!me || me.post < 80) return { r2e3s: 0, m2s3g: "权限不足" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      if (!targetId || targetId === env.player.id) return { r2e3s: 0, m2s3g: "目标不合法" };
      const target = memberOf(guild, targetId);
      if (!target) return { r2e3s: 0, m2s3g: "成员不存在" };
      if (target.post >= me.post) return { r2e3s: 0, m2s3g: "不能踢出同级或上级成员" };
      guild.members = guild.members.filter((m) => m.playerId !== targetId);
      const tp = ctx.store.getPlayer(targetId);
      const extras = [];
      if (tp) {
        setGuildId(tp, 0);
        touchIndex(env.db, tp);
        extras.push(tp);
      }
      addGuildLog(guild, 6, env.player.name || "", tp ? tp.name : `玩家${targetId}`, env.nowSec);
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      pushGuildMembers(hub, ctx.store, env.db, guild);
      pushGuildMemCount(hub, guild);
      pushGuildInfo(hub, guild);
      hubSendPlayer(hub, targetId, 15369, { t2i3me: env.nowSec, t2y3pe: 1 });
      return { r2e3s: 1, m2s3g: "ok" };
    },
    { note: "踢出成员（写）" },
  );

  add(
    15310,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 80) return { r2e3s: 0, m2s3g: "权限不足" };
      const content = String(ctx.data.c2o3ntent ?? "").slice(0, POST_MAX);
      guild.board = content;
      persist(ctx, env);
      pushGuildInfo(hubOf(ctx), guild, { excludePlayerId: env.player.id });
      return { r2e3s: 1, m2s3g: "ok", c2o3ntent: content };
    },
    { note: "修改公会公告板（写）" },
  );

  add(
    15311,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 80) return { r2e3s: 0, m2s3g: "权限不足" };
      const type = clampInt(ctx.data.t2y3pe, 0, 255);
      const lev = clampInt(ctx.data.l2e3v, 0, 65535);
      guild.joinType = type;
      guild.joinLev = lev;
      persist(ctx, env);
      pushGuildInfo(hubOf(ctx), guild, { excludePlayerId: env.player.id });
      return { r2e3s: 1, m2s3g: "ok", t2y3pe: type, l2e3v: lev };
    },
    { note: "修改加入条件（写）" },
  );

  add(
    15312,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [] };
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      return { l2i3st: guild ? guildApplications(env.db, ctx.store, guild, hubOf(ctx)) : [] };
    },
    { note: "公会申请列表（读）" },
  );

  add(
    15313,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { r2e3s: 0, m2s3g: "未加入公会" };
      const me = memberOf(guild, env.player.id);
      if (!me || me.post < 80) return { r2e3s: 0, m2s3g: "权限不足" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      const type = clampInt(ctx.data.t2y3pe, 0, 255);
      const idx = guild.applications.findIndex((a) => a.playerId === targetId);
      const extras = [];
      if (idx < 0) return { r2e3s: 0, m2s3g: "申请不存在", p2l3ayer_id: targetId, t2y3pe: type };
      const target = ctx.store.getPlayer(targetId);
      if (type !== 0) {
        if (!target) return { r2e3s: 0, m2s3g: "玩家不存在" };
        if (guildOfPlayer(env.db, target)) return { r2e3s: 0, m2s3g: "玩家已加入其它公会" };
        if (guild.members.length >= guild.maxMembers) {
          return { r2e3s: 0, m2s3g: "公会成员已满", p2l3ayer_id: targetId, t2y3pe: type };
        }
        ensureGuildMembership(guild, target, 10, env.nowSec);
        setGuildId(target, guild.id, guild.name, 10);
        touchIndex(env.db, target);
        extras.push(target);
        addGuildLog(guild, 7, env.player.name || "", target.name || `玩家${targetId}`, env.nowSec);
      } else {
        addGuildLog(guild, 8, env.player.name || "", target ? target.name : `玩家${targetId}`, env.nowSec);
      }
      guild.applications.splice(idx, 1);
      const tp = target || ctx.store.getPlayer(targetId);
      if (tp) {
        ensureSocialState(tp).guildApplied = ensureSocialState(tp).guildApplied.filter((x) => x !== guild.id);
        if (!extras.includes(tp)) extras.push(tp);
      }
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      pushGuildApplyList(hub, ctx.store, env.db, guild);
      if (type !== 0) {
        pushGuildMembers(hub, ctx.store, env.db, guild);
        pushGuildMemCount(hub, guild);
        pushGuildInfo(hub, guild);
      }
      return { r2e3s: 1, m2s3g: "ok", p2l3ayer_id: targetId, t2y3pe: type };
    },
    { note: "处理入会申请（写）；type=0 拒绝，其余同意" },
  );

  add(
    15317,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { n2a3me: "", r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { n2a3me: "", r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 100) return { n2a3me: guild.name, r2e3s: 0, m2s3g: "只有会长可以改名" };
      const name = String(ctx.data.n2a3me ?? "").trim();
      if (!name) return { n2a3me: guild.name, r2e3s: 0, m2s3g: "名称不能为空" };
      if ([...name].length > 16) return { n2a3me: guild.name, r2e3s: 0, m2s3g: "名称过长" };
      const changedName = name !== guild.name;
      if (changedName) {
        if (Object.values(env.db.guilds).some((g) => g.id !== guild.id && g.name === name)) {
          return { n2a3me: guild.name, r2e3s: 0, m2s3g: "公会名称已存在" };
        }
        guild.name = name;
        addGuildLog(guild, 9, env.player.name || "", name, env.nowSec);
      }
      persist(ctx, env);
      if (changedName) {
        pushGuildInfo(hubOf(ctx), guild, { excludePlayerId: env.player.id });
      }
      return { n2a3me: guild.name, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "公会改名（写，仅会长）" },
  );

  add(
    15318,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { n2o3tice: "", r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { n2o3tice: "", r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 80) return { n2o3tice: "", r2e3s: 0, m2s3g: "权限不足" };
      const notice = String(ctx.data.n2o3tice ?? "").slice(0, 200);
      guild.notice = notice;
      persist(ctx, env);
      pushGuildInfo(hubOf(ctx), guild, { excludePlayerId: env.player.id });
      return { n2o3tice: notice, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "修改公会公告/招募（写）" },
  );

  add(
    15319,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 100) return { r2e3s: 0, m2s3g: "只有会长可以转让" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      if (!targetId || targetId === env.player.id) return { r2e3s: 0, m2s3g: "目标不合法" };
      const target = memberOf(guild, targetId);
      if (!target) return { r2e3s: 0, m2s3g: "成员不存在" };
      me.post = 80;
      target.post = 100;
      const tp = ctx.store.getPlayer(targetId);
      if (tp) {
        guild.leaderId = tp.id;
        guild.leaderName = tp.name || `玩家${tp.id}`;
        guild.leaderLev = clampInt(tp.level, 1, 65535);
      } else {
        guild.leaderId = targetId;
        guild.leaderName = `玩家${targetId}`;
      }
      addGuildLog(guild, 10, env.player.name || "", guild.leaderName, env.nowSec);
      persist(ctx, env);
      const hub = hubOf(ctx);
      pushGuildMembers(hub, ctx.store, env.db, guild);
      pushGuildInfo(hub, guild);
      return { r2e3s: 1, m2s3g: "ok" };
    },
    { note: "转让会长（写）" },
  );

  add(
    15321,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2e3v: 0, e2x3p: 0 };
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      return guild ? { l2e3v: clampInt(guild.level, 0, 255), e2x3p: guild.exp } : { l2e3v: 0, e2x3p: 0 };
    },
    { note: "读公会等级/经验" },
  );

  add(
    15323,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { f2l3ag_id: 0, r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { f2l3ag_id: 0, r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 80) return { f2l3ag_id: guild.flagId, r2e3s: 0, m2s3g: "权限不足" };
      const flag = Math.max(0, asInt(ctx.data.f2l3ag_id, 0));
      guild.flagId = flag;
      persist(ctx, env);
      pushGuildInfo(hubOf(ctx), guild, { excludePlayerId: env.player.id });
      return { f2l3ag_id: flag, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "修改公会旗帜（写）" },
  );

  add(
    15324,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { s2a3crifice_count: 0, s2a3crifice_num: 0, r2a3ward_list: [], l2o3g: [] };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) {
        persist(ctx, env);
        return { s2a3crifice_count: 0, s2a3crifice_num: 0, r2a3ward_list: [], l2o3g: [] };
      }
      const reply = buildSacrificeInfo(env.db, ctx.store, guild, hubOf(ctx));
      persist(ctx, env);
      return reply;
    },
    {
      status: "partial",
      note: "读公会捐献信息/捐献榜；奖励物品列表暂为空",
    },
  );

  add(
    15325,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3unt: 0, l2i3st: [], r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { c2o3unt: 0, l2i3st: [], r2e3s: 0, m2s3g: "未加入公会" };
      const count = clampInt(ctx.data.c2o3unt, 0, 255);
      if (count <= 0) return { c2o3unt: 0, l2i3st: [], r2e3s: 0, m2s3g: "数量不合法" };
      const me = memberOf(guild, env.player.id);
      if (!me) return { c2o3unt: 0, l2i3st: [], r2e3s: 0, m2s3g: "成员不存在" };
      guild.donations = Math.min(65535, Math.max(0, asInt(guild.donations, 0)) + count);
      guild.donateCount = clampInt(guild.donateCount + 1, 0, 255);
      me.donateTimes = clampInt(me.donateTimes + 1, 0, 32767);
      me.donateSec = env.nowSec;
      me.weekVal = Math.min(4294967295, Math.max(0, asInt(me.weekVal, 0)) + count);
      me.value = Math.max(0, asInt(me.value, 0)) + count;
      me.dailyValue = Math.max(0, asInt(me.dailyValue, 0)) + count;
      addGuildLog(guild, 11, env.player.name || "", String(count), env.nowSec);
      persist(ctx, env);
      const hub = hubOf(ctx);
      pushGuildMembers(hub, ctx.store, env.db, guild);
      hubSendGuild(hub, guild.id, 15324, buildSacrificeInfo(env.db, ctx.store, guild, hub), {
        excludePlayerId: env.player.id,
      });
      return { c2o3unt: count, l2i3st: [], r2e3s: 1, m2s3g: "ok" };
    },
    {
      status: "partial",
      note: "公会捐献（写）：计数/日志/周贡献持久化并实时推送公会成员；未扣道具/未发奖励",
    },
  );

  add(
    15335,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { b2a3tch: 0, p2l3ayer_list: [], r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) return { b2a3tch: 0, p2l3ayer_list: [], r2e3s: 0, m2s3g: "未加入公会" };
      const me = memberOf(guild, env.player.id);
      if (!me || me.post < 80) return { b2a3tch: 0, p2l3ayer_list: [], r2e3s: 0, m2s3g: "权限不足" };
      const batch = asInt(ctx.data.b2a3tch, 0);
      const page = Math.max(0, batch - 1);
      const pageSize = 10;
      const members = new Set(guild.members.map((m) => m.playerId));
      const candidates = allKnownPlayers(env.db, ctx.store)
        .filter((p) => p.id !== env.player.id && !members.has(p.id))
        .filter((p) => !guild.applications.some((a) => a.playerId === p.id))
        .sort((a, b) => playerScore(b) - playerScore(a) || a.id - b.id);
      const hub = hubOf(ctx);
      const list = candidates.slice(page * pageSize, (page + 1) * pageSize).map((p) => {
        const info = playerInfo(env.db, p, hub);
        return item(15335, "p2l3ayer_list", {
          p2l3ayer_id: p.id,
          p2l3ayer_name: info.n2a3me,
          l2e3v: clampInt(info.l2e3vel, 0, 255),
          f2c: info.t2o3tal_fc,
          s2t3atus: info.i2s3_online,
          o2f3ficer: Math.max(1, asInt(info.o2f3ficer, 1)),
          l2a3st_login: info.l2a3st_login_sec,
          s2h3ow: [],
        });
      });
      persist(ctx, env);
      return { b2a3tch: list.length ? batch : 0, p2l3ayer_list: list, r2e3s: 1, m2s3g: "ok" };
    },
    { note: "公会邀请候选玩家分页（读）" },
  );

  add(
    15336,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { p2l3ayer_list: [], r2e3s: 0, m2s3g: "no player" };
      const guild = guildOfPlayer(env.db, env.player);
      const me = guild && memberOf(guild, env.player.id);
      if (!guild || !me) return { p2l3ayer_list: [], r2e3s: 0, m2s3g: "未加入公会" };
      if (me.post < 80) return { p2l3ayer_list: [], r2e3s: 0, m2s3g: "权限不足" };
      const raw = Array.isArray(ctx.data.p2l3ayer_list) ? ctx.data.p2l3ayer_list : [];
      const ids = [];
      const extras = [];
      for (const row of raw) {
        const id = toNum(row && typeof row === "object" ? row.p2l3ayer_id ?? row.playerId ?? row.id : row);
        if (!id || ids.includes(id)) continue;
        if (guild.members.some((m) => m.playerId === id)) continue;
        const target = ctx.store.getPlayer(id);
        if (!target) continue;
        if (guildOfPlayer(env.db, target)) continue;
        const tps = ensureSocialState(target);
        if (!tps.guildInvites.some((inv) => inv.guildId === guild.id)) {
          tps.guildInvites.push({ guildId: guild.id, from: env.player.id, time: env.nowSec });
        }
        touchIndex(env.db, target);
        extras.push(target);
        ids.push(id);
      }
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      for (const target of extras) {
        hubSendPlayer(hub, target.id, 15337, {
          g2u3ild_invite_list: buildGuildInviteList(env.db, ctx.store, ensureSocialState(target)),
        });
      }
      return {
        p2l3ayer_list: ids.map((id) => item(15336, "p2l3ayer_list", { p2l3ayer_id: id })),
        r2e3s: 1,
        m2s3g: "ok",
      };
    },
    { note: "发送公会邀请（写）" },
  );

  add(
    15337,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_invite_list: [] };
      const list = buildGuildInviteList(env.db, ctx.store, env.ps);
      persist(ctx, env);
      return { g2u3ild_invite_list: list };
    },
    { note: "读我的公会邀请列表" },
  );

  add(
    15338,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [], a2g3ree: 0, r2e3s: 0, m2s3g: "no player" };
      const raw = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
      const agree = clampInt(ctx.data.a2g3ree, 0, 255);
      const ids = [];
      const extras = [];
      for (const row of raw) {
        const gid = toNum(row && typeof row === "object" ? row.g2u3ild_id ?? row.guildId ?? row.id : row);
        if (gid && !ids.includes(gid)) ids.push(gid);
      }
      if (agree === 0) {
        for (const gid of ids) {
          env.ps.guildInvites = env.ps.guildInvites.filter((inv) => inv.guildId !== gid);
        }
        persist(ctx, env);
        return { l2i3st: ids.map((id) => item(15338, "l2i3st", { g2u3ild_id: id })), a2g3ree: agree, r2e3s: 1, m2s3g: "ok" };
      }
      if (guildOfPlayer(env.db, env.player)) {
        return { l2i3st: ids.map((id) => item(15338, "l2i3st", { g2u3ild_id: id })), a2g3ree: agree, r2e3s: 0, m2s3g: "已加入公会" };
      }
      let joinedGuild = null;
      for (const gid of ids) {
        const guild = env.db.guilds[String(gid)];
        const exists = env.ps.guildInvites.some((inv) => inv.guildId === gid);
        if (!guild || !exists) continue;
        if (guild.members.length >= guild.maxMembers) continue;
        ensureGuildMembership(guild, env.player, 10, env.nowSec);
        setGuildId(env.player, guild.id, guild.name, 10);
        touchIndex(env.db, env.player);
        addGuildLog(guild, 12, env.player.name || "", "", env.nowSec);
        joinedGuild = guild;
        break;
      }
      persist(ctx, env, extras);
      if (joinedGuild) {
        const hub = hubOf(ctx);
        pushGuildMembers(hub, ctx.store, env.db, joinedGuild, { excludePlayerId: env.player.id });
        pushGuildMemCount(hub, joinedGuild, { excludePlayerId: env.player.id });
        pushGuildInfo(hub, joinedGuild, { excludePlayerId: env.player.id });
      }
      return {
        l2i3st: ids.map((id) => item(15338, "l2i3st", { g2u3ild_id: id })),
        a2g3ree: agree,
        r2e3s: joinedGuild ? 1 : 0,
        m2s3g: joinedGuild ? "ok" : "公会邀请已失效或已满",
      };
    },
    { note: "同意/拒绝公会邀请（写）；agree!=0 接受" },
  );

  add(
    15340,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_log_list: [] };
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      return { g2u3ild_log_list: guild ? guildLogItemsFull(guild) : [] };
    },
    { note: "公会日志（读）" },
  );

  add(
    15341,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { g2u3ild_list: [] };
      const raw = ctx.data.g2u3ild_id;
      const gid = toNum(raw);
      const guild = gid ? env.db.guilds[String(gid)] : null;
      persist(ctx, env);
      return { g2u3ild_list: guild ? [guildListItem(env.db, guild, env.ps)] : [] };
    },
    { note: "按公会 id 精确查询（读）" },
  );

  add(
    15342,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { e2x3pire_time: 0, l2e3ave_times: 0 };
      persist(ctx, env);
      return { e2x3pire_time: 0, l2e3ave_times: 0 };
    },
    { status: "partial", note: "公会过期/离开次数（本地无过期限制，固定返回 0）" },
  );

  add(
    15346,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { m2e3m_num: 0, m2a3x_mem_num: 0 };
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      return guild
        ? {
            m2e3m_num: clampInt(guild.members.length, 0, 65535),
            m2a3x_mem_num: clampInt(guild.maxMembers, 0, 65535),
          }
        : { m2e3m_num: 0, m2a3x_mem_num: 0 };
    },
    { note: "读公会成员数/上限" },
  );

  // 公会工资/排行（groups.social 内的 13000-13006，13002 属 core 不注册）
  // 真实配置来自 g4u5ild_build_cfg（sheet 1 常量 / 2 等级奖励 / 3 任务 / 4 排名比例 / 5 天数比例）
  const guildBuildCfg = (config) => {
    try {
      return (config && typeof config.get === "function" ? config.get("g4u5ild_build_cfg") : null) || {};
    } catch {
      return {};
    }
  };
  const guildBuildLevelFor = (cfg, buildVal) => {
    const rows = Object.values(cfg["2"] || {}).filter(Boolean).sort((a, b) => asInt(a.l2e3vel, 0) - asInt(b.l2e3vel, 0));
    let lv = 1;
    let rewardStr = "";
    for (const r of rows) {
      if (buildVal >= asInt(r.b2u3ild_val, 0)) {
        lv = clampInt(r.l2e3vel, 1, 6);
        rewardStr = String(r.r2e3ward || "");
      }
    }
    return { lv: clampInt(lv, 1, 6), rewardStr };
  };
  const guildRatioFor = (sheet, val, fallback) => {
    for (const r of Object.values(sheet || {})) {
      if (!r) continue;
      const mn = asInt(r.m2i3n, 0);
      const mx = asInt(r.m2a3x, 999999);
      if (val >= mn && val <= mx) return asInt(r.r2e3ward_ratio, fallback);
    }
    return fallback;
  };
  const memberJoinDays = (member, nowSec) => {
    const joinSec = Math.max(0, asInt(member?.joinTime, nowSec));
    const curSec = Math.max(joinSec, Math.max(0, asInt(nowSec, 0)));
    return Math.max(1, Math.floor((curSec - joinSec) / 86400) + 1);
  };
  const memberRewardTypeFor = (guild, playerId, fallback = 1) => {
    const rt = asInt(guild?.memberRewardTypes?.[String(toNum(playerId))], 0);
    return rt >= 1 && rt <= 3 ? rt : fallback;
  };
  const nextWeekResetSec = (nowSec) => {
    const nowS = asInt(nowSec, Math.floor(Date.now() / 1000));
    const shifted = nowS + 8 * 3600;
    const dayIdx = Math.floor(shifted / 86400);
    const dow = (dayIdx + 3) % 7; // 0=Mon..6=Sun
    const daysToMon = 7 - dow;
    return (dayIdx + daysToMon) * 86400 - 8 * 3600;
  };
  const guildTasksFor = (cfg, guild, player) => {
    const s3 = Object.values(cfg["3"] || {}).filter(Boolean).sort((a, b) => asInt(a.s2o3rt, 0) - asInt(b.s2o3rt, 0));
    const claimedSet = new Set(Array.isArray(guild.taskClaims) ? guild.taskClaims : []);
    const donations = Math.max(0, asInt(guild.donations, 0));
    const charged = asInt(player?.state?.core?.chargeGold, 0) > 0 ? 1 : 0;
    return s3.map((r) => {
      const tid = asInt(r.t2a3sk_id, 0);
      const target = Math.max(1, asInt(r.t2a3rget, 1));
      let prog = 0;
      if (tid === 1) prog = 1; // 每日登录
      else if (tid === 2) prog = Math.min(target, donations);
      else if (tid === 4) prog = charged;
      else prog = Math.min(target, Math.max(0, asInt(guild.taskProgress?.[tid], 0)));
      return {
        t2a3sk_id: tid,
        n2u3m: prog,
        i2s3_get: claimedSet.has(`${player?.id}:${tid}`) ? 1 : 0,
      };
    });
  };

  add(
    13000,
    (ctx) => {
      const env = begin(ctx);
      if (!env) {
        return {
          w2e3ek_val: 0,
          b2u3ild_val: 0,
          b2u3ild_level: 1,
          t2a3sks: [],
          d2a3y_ratio: 0,
          r2a3nk_ratio: 0,
          r2e3set_tick: nextWeekResetSec(),
          r2e3ward_type: 1,
        };
      }
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      if (!guild) {
        // 客户端 bc1p13000r 用 b2u3ild_level 查 g4u5ild_build_cfg[2]（仅键 1..6），无公会必须返回 1 避免 undefined.r2e3ward。
        return {
          w2e3ek_val: 0,
          b2u3ild_val: 0,
          b2u3ild_level: 1,
          t2a3sks: [],
          d2a3y_ratio: 0,
          r2a3nk_ratio: 0,
          r2e3set_tick: nextWeekResetSec(env.nowSec),
          r2e3ward_type: 1,
        };
      }
      const cfg = guildBuildCfg(ctx.config);
      const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
      const { lv } = guildBuildLevelFor(cfg, buildVal);
      const ranked = rankedGuilds(env.db);
      const rank = Math.max(1, ranked.findIndex((g) => g.id === guild.id) + 1);
      const joinDays = memberJoinDays(memberOf(guild, env.player.id), env.nowSec);
      const rankRatio = guildRatioFor(cfg["4"], rank, 300);
      const dayRatio = guildRatioFor(cfg["5"], joinDays, 7000);
      const minBuild = asInt(cfg["1"]?.m2i3n_build?.v2a3lue, 200);
      const rewardType = memberRewardTypeFor(guild, env.player.id, buildVal >= minBuild ? 1 : 0);
      return {
        w2e3ek_val: Math.max(0, asInt(guild.donations, 0)),
        b2u3ild_val: buildVal,
        b2u3ild_level: clampInt(lv, 1, 6),
        t2a3sks: guildTasksFor(cfg, guild, env.player),
        d2a3y_ratio: dayRatio,
        r2a3nk_ratio: rankRatio,
        r2e3set_tick: nextWeekResetSec(env.nowSec),
        r2e3ward_type: rewardType,
      };
    },
    {
      status: "implemented",
      note: "公会周贡献/经验概览（读）：接入 g4u5ild_build_cfg，修复无公会 b2u3ild_level=1 防止 bc1p13000r 崩溃，并修复 joinTime 秒单位计算",
    },
  );

  add(
    13001,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", t2a3sk_id: 0, w2e3ek_val: 0, b2u3ild_val: 0, b2u3ild_level: 1, r2a3nk: 0 };
      const guild = guildOfPlayer(env.db, env.player);
      const taskId = Math.max(0, asInt(ctx.data.t2a3sk_id, 0));
      if (!guild) return { c2o3de: 0, m2s3g: "未加入公会", t2a3sk_id: taskId, w2e3ek_val: 0, b2u3ild_val: 0, b2u3ild_level: 1, r2a3nk: 0 };
      const cfg = guildBuildCfg(ctx.config);
      const tasks = guildTasksFor(cfg, guild, env.player);
      const row = (cfg["3"] || {})[String(taskId)];
      if (row) {
        const claimKey = `${env.player.id}:${taskId}`;
        if (!Array.isArray(guild.taskClaims)) guild.taskClaims = [];
        const tView = tasks.find((t) => t.t2a3sk_id === taskId);
        if (tView && tView.n2u3m >= Math.max(1, asInt(row.t2a3rget, 1)) && !guild.taskClaims.includes(claimKey)) {
          guild.taskClaims.push(claimKey);
          guild.buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0))) + Math.max(0, asInt(row.b2u3ild_val, 0));
        }
      }
      const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
      const { lv } = guildBuildLevelFor(cfg, buildVal);
      const ranked = rankedGuilds(env.db);
      const rank = Math.max(1, ranked.findIndex((g) => g.id === guild.id) + 1);
      persist(ctx, env);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        t2a3sk_id: taskId,
        w2e3ek_val: Math.max(0, asInt(guild.donations, 0)),
        b2u3ild_val: buildVal,
        b2u3ild_level: clampInt(lv, 1, 6),
        r2a3nk: Math.max(0, rank),
      };
    },
    { status: "implemented", note: "公会周贡献任务领取与排名：按 g4u5ild_build_cfg[3] 累加 buildVal 并计算真实排名" },
  );

  add(
    13003,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [] };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) {
        persist(ctx, env);
        return { l2i3st: [] };
      }
      const cfg = guildBuildCfg(ctx.config);
      const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
      const minBuild = asInt(cfg["1"]?.m2i3n_build?.v2a3lue, 200);
      const members = guild.members
        .slice()
        .sort((a, b) => asInt(b.weekVal, 0) - asInt(a.weekVal, 0) || a.playerId - b.playerId);
      const list = members.map((m, idx) => {
        const joinDays = memberJoinDays(m, env.nowSec);
        return item(13003, "l2i3st", {
          p2l3ayer_id: m.playerId,
          w2e3ek_val: Math.max(0, asInt(m.weekVal, 0)),
          r2e3ward_type: memberRewardTypeFor(guild, m.playerId, buildVal >= minBuild ? 1 : 0),
          d2a3y_ratio: guildRatioFor(cfg["5"], joinDays, 7000),
          r2a3nk_ratio: guildRatioFor(cfg["4"], idx + 1, 300),
          r2a3nk: idx + 1,
        });
      });
      persist(ctx, env);
      return { l2i3st: list };
    },
    { status: "implemented", note: "公会成员周贡献排行：接入 g4u5ild_build_cfg[4]/[5] 计算真实比例" },
  );

  add(
    13004,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", p2l3ayer_id: 0, r2e3ward_type: 0 };
      const guild = guildOfPlayer(env.db, env.player);
      const targetId = toNum(ctx.data.p2l3ayer_id);
      const rewardType = clampInt(ctx.data.r2e3ward_type, 1, 3);
      if (!guild) return { c2o3de: 0, m2s3g: "未加入公会", p2l3ayer_id: targetId, r2e3ward_type: rewardType };
      const me = memberOf(guild, env.player.id);
      if (targetId !== toNum(env.player.id) && (!me || asInt(me.post, 0) < 80)) {
        return { c2o3de: 0, m2s3g: "权限不足", p2l3ayer_id: targetId, r2e3ward_type: rewardType };
      }
      if (!memberOf(guild, targetId)) {
        return { c2o3de: 0, m2s3g: "成员不存在", p2l3ayer_id: targetId, r2e3ward_type: rewardType };
      }
      guild.memberRewardTypes[String(targetId)] = rewardType;
      const key = `${targetId}`;
      if (!guild.claims.includes(key)) {
        guild.claims.push(key);
        const cfg = guildBuildCfg(ctx.config);
        const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
        const { rewardStr } = guildBuildLevelFor(cfg, buildVal);
        const core = env.player && env.player.state && env.player.state.core;
        if (core && core.currency && rewardStr && targetId === toNum(env.player.id)) {
          const re = /\{\s*(\d+)\s*,\s*(\d+)\s*\}/g;
          let m;
          while ((m = re.exec(rewardStr))) {
            const id = asInt(m[1], 0);
            const num = Math.max(1, Math.floor(asInt(m[2], 0) * 0.1));
            if (id === 10) core.currency.d2o3nate = asInt(core.currency.d2o3nate, 0) + num;
            else if (id === 2) core.currency.c2o3in = asInt(core.currency.c2o3in, 0) + num;
            else if (id === 1) core.currency.g2o3ld = asInt(core.currency.g2o3ld, 0) + num;
          }
        }
      }
      if (guild.claims.length > 500) guild.claims.splice(0, guild.claims.length - 500);
      persist(ctx, env);
      const reply = { c2o3de: 1, m2s3g: "ok", p2l3ayer_id: targetId, r2e3ward_type: rewardType };
      hubSendGuild(hubOf(ctx), guild.id, 13004, reply, { excludePlayerId: env.player.id });
      return reply;
    },
    { status: "implemented", note: "领取/设置公会工资类型：按 g4u5ild_build_cfg[2] 幂等发放、持久化并实时推送公会成员" },
  );

  add(
    13005,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [] };
      const guild = guildOfPlayer(env.db, env.player);
      if (!guild) {
        persist(ctx, env);
        return { l2i3st: [] };
      }
      const cfg = guildBuildCfg(ctx.config);
      const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
      const minBuild = asInt(cfg["1"]?.m2i3n_build?.v2a3lue, 200);
      const members = guild.members
        .slice()
        .sort((a, b) => asInt(b.weekVal, 0) - asInt(a.weekVal, 0) || a.playerId - b.playerId);
      const list = members.map((m, idx) => {
        const joinDays = memberJoinDays(m, env.nowSec);
        return item(13005, "l2i3st", {
          p2l3ayer_id: m.playerId,
          w2e3ek_val: Math.max(0, asInt(m.weekVal, 0)),
          r2e3ward_type: memberRewardTypeFor(guild, m.playerId, buildVal >= minBuild ? 1 : 0),
          d2a3y_ratio: guildRatioFor(cfg["5"], joinDays, 7000),
          r2a3nk_ratio: guildRatioFor(cfg["4"], idx + 1, 300),
        });
      });
      persist(ctx, env);
      return { l2i3st: list };
    },
    { status: "implemented", note: "公会成员周贡献列表（读）：接入 g4u5ild_build_cfg[4]/[5] 计算真实天数/排名比例与奖励槽位" },
  );

  add(
    13006,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { b2u3ild_val: 0, b2u3ild_level: 1 };
      const guild = guildOfPlayer(env.db, env.player);
      persist(ctx, env);
      if (!guild) return { b2u3ild_val: 0, b2u3ild_level: 1 };
      const cfg = guildBuildCfg(ctx.config);
      const buildVal = Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0)));
      const { lv } = guildBuildLevelFor(cfg, buildVal);
      return { b2u3ild_val: buildVal, b2u3ild_level: clampInt(lv, 1, 6) };
    },
    { status: "implemented", note: "读公会建设值/等级：按 g4u5ild_build_cfg[2] 映射 1..6 级" },
  );

  // ---------------- 好友（15000-15015；15001/15015 纯推送不注册） ----------------

  function friendListItems(env, store, schemaId, arrayName, hub, config) {
    const out = [item(schemaId, arrayName, gmBotPlayerInfo(env.nowSec, config))];
    for (const id of env.ps.friends) {
      if (isGmBot(id)) continue;
      const p = resolvePlayer(store, env.db, id);
      if (!p) continue;
      const info = playerInfo(env.db, p, hub);
      const key = String(id);
      out.push(
        item(schemaId, arrayName, {
          ...info,
          v2i3gour_give_status: env.ps.gifts.sent[key] ? 1 : 0,
          v2i3gour_gain_status: env.ps.gifts.received[key]
            ? 1
            : (env.ps.gifts.inbox && env.ps.gifts.inbox[key] ? 2 : 0),
        }),
      );
    }
    for (const id of env.ps.blocked || []) {
      const p = ctx.store.getPlayer(id);
      if (!p) continue;
      const info = playerInfo(env.db, p, hub);
      out.push(
        item(schemaId, arrayName, {
          ...info,
          t2y3pe: 1,
          v2i3gour_give_status: 1,
          v2i3gour_gain_status: 0,
        }),
      );
    }
    return out;
  }

  function applyFriend(env, ctx, targetId) {
    const id = toNum(targetId);
    if (isGmBot(id)) return { ok: false, msg: `${GM_BOT_NAME} 已是你的好友`, isBot: true };
    if (!id || id === env.player.id) return { ok: false, msg: "目标不合法" };
    if (env.ps.friends.includes(id)) return { ok: false, msg: "已经是好友" };
    if (env.ps.blocked.includes(id)) return { ok: false, msg: "已拉黑该玩家" };
    const target = ctx.store.getPlayer(id);
    if (!target) return { ok: false, msg: "玩家不存在" };
    const tps = ensureSocialState(target);
    if (tps.blocked.includes(env.player.id)) return { ok: false, msg: "对方已拉黑你" };
    if (tps.friends.includes(env.player.id)) {
      env.ps.friends.push(id);
      return { ok: true, msg: "ok", autoAdded: target };
    }
    if (!tps.friendRequests.some((r) => r.id === env.player.id)) {
      tps.friendRequests.push({ id: env.player.id, time: env.nowSec });
    }
    touchIndex(env.db, target);
    return { ok: true, msg: "ok", target };
  }

  function pushFriendSync(hub, targetId, syncType, db, player, relType = 0) {
    const info = playerInfo(db, player, hub);
    return hubSendPlayer(hub, targetId, 15001, fillFields(sFields(protocol, 15001), {
      t2y3pe: syncType,
      l2i3st: [item(15001, "l2i3st", { ...info, t2y3pe: relType })],
    }));
  }

  function pushFriendApply(hub, targetId, db, applicant) {
    const info = playerInfo(db, applicant, hub);
    return hubSendPlayer(hub, targetId, 15004, fillFields(sFields(protocol, 15004), {
      ...info,
      o2f3ficer: 1,
    }));
  }

  add(
    15000,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [], v2i3gour_give_num: 0, v2i3gour_gain_num: 0, m2a3x_gain_num: 0 };
      normalizeGifts(env.ps, env.nowMs);
      const list = friendListItems(env, ctx.store, 15000, "l2i3st", hubOf(ctx), ctx.config);
      persist(ctx, env);
      return {
        l2i3st: list,
        v2i3gour_give_num: clampInt(Object.keys(env.ps.gifts.sent).length, 0, 65535),
        v2i3gour_gain_num: clampInt(Object.keys(env.ps.gifts.received).length, 0, 65535),
        m2a3x_gain_num: 20,
      };
    },
    { note: "好友列表 + 今日赠送/收取计数（读）；恒含 OpenPixelCityServer 虚拟好友，i2s3_online 为实时在线状态" },
  );

  add(
    15002,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", p2l3ayer_id: 0 };
      const id = toNum(ctx.data.p2l3ayer_id);
      if (isGmBot(id)) return { c2o3de: 0, m2s3g: `${GM_BOT_NAME} 已是你的好友`, p2l3ayer_id: GM_BOT_ID };
      const r = applyFriend(env, ctx, id);
      persist(ctx, env, r.target);
      const hub = hubOf(ctx);
      if (r.target) pushFriendApply(hub, id, env.db, env.player);
      else if (r.autoAdded) pushFriendSync(hub, env.player.id, 1, env.db, r.autoAdded, 0);
      return { c2o3de: r.ok ? 1 : 0, m2s3g: r.msg, p2l3ayer_id: id };
    },
    { note: "申请添加好友（写）；实时推送 15004 给对方" },
  );

  add(
    15003,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", l2i3st: [] };
      const raw = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
      const accepted = [];
      const extras = [];
      const autoAdded = [];
      let any = false;
      let sawBot = false;
      for (const row of raw) {
        const id = toNum(row && typeof row === "object" ? row.p2l3ayer_id ?? row.playerId ?? row.id : row);
        if (isGmBot(id)) {
          sawBot = true;
          continue;
        }
        if (!id || env.ps.friends.includes(id)) continue;
        const r = applyFriend(env, ctx, id);
        if (r.ok) {
          any = true;
          if (!accepted.includes(id)) accepted.push(id);
          if (r.target) extras.push(r.target);
          else if (r.autoAdded) autoAdded.push(r.autoAdded);
        }
      }
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      for (const target of extras) pushFriendApply(hub, target.id, env.db, env.player);
      for (const target of autoAdded) pushFriendSync(hub, env.player.id, 1, env.db, target, 0);
      return {
        c2o3de: any ? 1 : 0,
        m2s3g: any ? "ok" : sawBot ? `${GM_BOT_NAME} 已是你的好友` : "没有可申请的玩家",
        l2i3st: accepted.map((id) => item(15003, "l2i3st", { p2l3ayer_id: id })),
      };
    },
    { note: "批量申请好友（写）；实时推送 15004 给目标玩家" },
  );

  add(
    15005,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [] };
      const hub = hubOf(ctx);
      const list = [];
      for (const req of env.ps.friendRequests) {
        if (isGmBot(req.id)) continue;
        const p = resolvePlayer(ctx.store, env.db, req.id);
        if (!p) continue;
        if (env.ps.friends.includes(req.id)) continue;
        const info = playerInfo(env.db, p, hub);
        list.push(item(15005, "l2i3st", { ...info, o2f3ficer: 1 }));
      }
      persist(ctx, env);
      return { l2i3st: list };
    },
    { note: "好友申请列表（读）" },
  );

  add(
    15006,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", t2y3pe: 0 };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      const type = clampInt(ctx.data.t2y3pe, 0, 255);
      if (isGmBot(targetId)) {
        env.ps.friendRequests = env.ps.friendRequests.filter((r) => !isGmBot(r.id));
        persist(ctx, env);
        return { c2o3de: 0, m2s3g: `${GM_BOT_NAME} 已是你的好友`, t2y3pe: type };
      }
      const idx = env.ps.friendRequests.findIndex((r) => r.id === targetId);
      if (idx < 0) return { c2o3de: 0, m2s3g: "没有该申请", t2y3pe: type };
      const target = ctx.store.getPlayer(targetId);
      if (type !== 0) {
        if (!target) return { c2o3de: 0, m2s3g: "玩家不存在", t2y3pe: type };
        if (!env.ps.friends.includes(targetId)) env.ps.friends.push(targetId);
        const tps = ensureSocialState(target);
        if (!tps.friends.includes(env.player.id)) tps.friends.push(env.player.id);
        touchIndex(env.db, target);
      }
      env.ps.friendRequests.splice(idx, 1);
      persist(ctx, env, target);
      if (type !== 0 && target) {
        pushFriendSync(hubOf(ctx), targetId, 1, env.db, env.player, 0);
      }
      return { c2o3de: 1, m2s3g: "ok", t2y3pe: type };
    },
    { note: "同意/拒绝好友申请（写）；type=0 拒绝，同意时实时推送 15001 给对方" },
  );

  add(
    15007,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", t2y3pe: 0, n2u3m: 0, k2f3_num: 0 };
      const type = clampInt(ctx.data.t2y3pe, 0, 255);
      const requests = env.ps.friendRequests.slice();
      const extras = [];
      let num = 0;
      if (type !== 0) {
        for (const req of requests) {
          if (isGmBot(req.id)) continue;
          const target = ctx.store.getPlayer(req.id);
          if (!target) continue;
          if (!env.ps.friends.includes(req.id)) env.ps.friends.push(req.id);
          const tps = ensureSocialState(target);
          if (!tps.friends.includes(env.player.id)) tps.friends.push(env.player.id);
          touchIndex(env.db, target);
          extras.push(target);
          num++;
        }
      } else {
        num = requests.length;
      }
      env.ps.friendRequests = [];
      persist(ctx, env, extras);
      if (type !== 0) {
        const hub = hubOf(ctx);
        for (const target of extras) {
          pushFriendSync(hub, target.id, 1, env.db, env.player, 0);
        }
      }
      return { c2o3de: 1, m2s3g: "ok", t2y3pe: type, n2u3m: clampInt(num, 0, 65535), k2f3_num: 0 };
    },
    { note: "一键处理全部好友申请（写）；type=0 全部拒绝，同意时实时推送 15001 给对方" },
  );

  add(
    15008,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      if (isGmBot(targetId)) return { c2o3de: 0, m2s3g: `${GM_BOT_NAME} 不可删除` };
      if (!targetId || targetId === env.player.id) return { c2o3de: 0, m2s3g: "目标不合法" };
      const target = ctx.store.getPlayer(targetId);
      env.ps.friends = env.ps.friends.filter((x) => x !== targetId);
      env.ps.friendRequests = env.ps.friendRequests.filter((r) => r.id !== targetId);
      if (!env.ps.blocked.includes(targetId)) env.ps.blocked.push(targetId);
      let wasFriend = false;
      if (target) {
        const tps = ensureSocialState(target);
        wasFriend = tps.friends.includes(env.player.id);
        tps.friends = tps.friends.filter((x) => x !== env.player.id);
        tps.friendRequests = tps.friendRequests.filter((r) => r.id !== env.player.id);
        touchIndex(env.db, target);
      }
      persist(ctx, env, target);
      if (target && wasFriend) {
        pushFriendSync(hubOf(ctx), targetId, 3, env.db, env.player, 0);
      }
      return { c2o3de: 1, m2s3g: "ok" };
    },
    { note: "拉黑/删除好友（写）；OpenPixelCityServer 不可删除/拉黑，实时推送 15001 移除通知给对方" },
  );

  add(
    15009,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player" };
      const ids = [];
      let hasBot = false;
      for (const field of ["l2i3st", "k2f3_list"]) {
        const arr = Array.isArray(ctx.data[field]) ? ctx.data[field] : [];
        for (const row of arr) {
          const id = toNum(row && typeof row === "object" ? row.p2l3ayer_id ?? row.playerId ?? row.id : row);
          if (isGmBot(id)) {
            hasBot = true;
            continue;
          }
          if (id && !ids.includes(id)) ids.push(id);
        }
      }
      const extras = [];
      const removedSelfTargets = [];
      for (const id of ids) {
        const wasSelfFriend = env.ps.friends.includes(id);
        env.ps.friends = env.ps.friends.filter((x) => x !== id);
        const target = ctx.store.getPlayer(id);
        if (target) {
          const tps = ensureSocialState(target);
          tps.friends = tps.friends.filter((x) => x !== env.player.id);
          touchIndex(env.db, target);
          extras.push(target);
          if (wasSelfFriend) removedSelfTargets.push(target);
        }
      }
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      for (const target of extras) {
        pushFriendSync(hub, target.id, 3, env.db, env.player, 0);
      }
      if (hasBot) {
        // c2o3de=0 triggers client toast and skips auto re-request of 15000, so push removed real friends directly.
        for (const target of removedSelfTargets) {
          pushFriendSync(hub, env.player.id, 3, env.db, target, 0);
        }
        return { c2o3de: 0, m2s3g: `${GM_BOT_NAME} 不可删除` };
      }
      return { c2o3de: 1, m2s3g: "ok" };
    },
    { note: "批量删除好友（写）；保留并拒绝删除 OpenPixelCityServer，其余目标照常删除并推送 15001" },
  );

  add(
    15010,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player" };
      const targetId = toNum(ctx.data.p2l3ayer_id);
      if (!targetId) return { c2o3de: 0, m2s3g: "目标不合法" };
      env.ps.blocked = env.ps.blocked.filter((x) => x !== targetId);
      persist(ctx, env);
      return { c2o3de: 1, m2s3g: "ok" };
    },
    { note: "移除黑名单（写）" },
  );

  add(
    15011,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player" };
      const query = String(ctx.data.n2a3me ?? "").trim();
      if (!query) return { c2o3de: 0, m2s3g: "名称不能为空" };
      if (isGmSearchQuery(query)) {
        persist(ctx, env);
        return { ...gmBotPlayerInfo(env.nowSec, ctx.config), c2o3de: 1, m2s3g: "ok" };
      }
      let found = null;
      for (const snap of Object.values(env.db.players)) {
        if (toNum(snap.id) === env.player.id) continue;
        if (!snap.name) continue;
        if (snap.name === query) {
          found = snap;
          break;
        }
        if (!found && snap.name.toLowerCase().includes(query.toLowerCase())) found = snap;
      }
      if (!found) return { c2o3de: 0, m2s3g: "玩家不存在" };
      const p = resolvePlayer(ctx.store, env.db, found.id);
      if (!p) return { c2o3de: 0, m2s3g: "玩家不存在" };
      const info = playerInfo(env.db, p, hubOf(ctx));
      persist(ctx, env);
      return { ...info, c2o3de: 1, m2s3g: "ok", o2f3ficer: 1 };
    },
    { note: "按名称搜索玩家（读）；优先精确匹配，再包含匹配" },
  );

  add(
    15012,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [] };
      const hub = hubOf(ctx);
      const friendSet = new Set(env.ps.friends);
      const blockedSet = new Set(env.ps.blocked);
      const requestSet = new Set(env.ps.friendRequests.map((r) => r.id));
      const candidates = allKnownPlayers(env.db, ctx.store)
        .filter((p) => p.id !== env.player.id)
        .filter((p) => !friendSet.has(p.id) && !blockedSet.has(p.id) && !requestSet.has(p.id))
        .sort((a, b) => playerScore(b) - playerScore(a) || a.id - b.id)
        .slice(0, MAX_GUILD_LIST);
      const list = candidates.map((p) => {
        const info = playerInfo(env.db, p, hub);
        return item(15012, "l2i3st", { ...info, o2f3ficer: 1 });
      });
      persist(ctx, env);
      return { l2i3st: list };
    },
    { note: "推荐好友列表（读）；来源为本地角色索引" },
  );

  add(
    15013,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", s2u3cc_list: [], v2i3gour_give_num: 0 };
      normalizeGifts(env.ps, env.nowMs);
      const ids = [];
      for (const field of ["l2i3st", "k2f3_list"]) {
        const arr = Array.isArray(ctx.data[field]) ? ctx.data[field] : [];
        for (const row of arr) {
          const id = toNum(row && typeof row === "object" ? row.p2l3ayer_id ?? row.playerId ?? row.id : row);
          if (id && !ids.includes(id)) ids.push(id);
        }
      }
      const succ = [];
      const extras = [];
      for (const id of ids) {
        if (isGmBot(id) || !env.ps.friends.includes(id)) continue;
        const key = String(id);
        if (env.ps.gifts.sent[key]) continue;
        const target = ctx.store.getPlayer(id);
        if (!target) continue;
        env.ps.gifts.sent[key] = 1;
        const tps = ensureSocialState(target);
        if (!tps.gifts.inbox.some((g) => g.from === env.player.id)) {
          tps.gifts.inbox.push({ from: env.player.id, time: env.nowSec });
        }
        touchIndex(env.db, target);
        extras.push(target);
        succ.push(id);
      }
      persist(ctx, env, extras);
      const hub = hubOf(ctx);
      for (const id of succ) {
        hubSendPlayer(hub, id, 15015, { p2l3ayer_id: env.player.id });
      }
      return {
        c2o3de: 1,
        m2s3g: "ok",
        s2u3cc_list: succ.map((id) => item(15013, "s2u3cc_list", { p2l3ayer_id: id })),
        v2i3gour_give_num: clampInt(Object.keys(env.ps.gifts.sent).length, 0, 65535),
      };
    },
    { note: "赠送好友活力（写）；对方状态落盘并实时推送 15015" },
  );

  add(
    15014,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player", s2u3cc_list: [], v2i3gour_gain_num: 0 };
      normalizeGifts(env.ps, env.nowMs);
      const filter = new Set();
      for (const field of ["l2i3st", "k2f3_list"]) {
        const arr = Array.isArray(ctx.data[field]) ? ctx.data[field] : [];
        for (const row of arr) {
          const id = toNum(row && typeof row === "object" ? row.p2l3ayer_id ?? row.playerId ?? row.id : row);
          if (id) filter.add(id);
        }
      }
      const succ = [];
      const kept = [];
      for (const gift of env.ps.gifts.inbox) {
        if (isGmBot(gift.from) || !env.ps.friends.includes(gift.from)) continue;
        if (filter.size > 0 && !filter.has(gift.from)) {
          kept.push(gift);
          continue;
        }
        const key = String(gift.from);
        if (!env.ps.gifts.received[key]) {
          env.ps.gifts.received[key] = 1;
          succ.push(gift.from);
        }
      }
      env.ps.gifts.inbox = kept;
      if (succ.length > 0) {
        grantItems(ctx, [{ id: 7, num: succ.length * 10 }]);
      }
      persist(ctx, env);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        s2u3cc_list: succ.map((id) => item(15014, "s2u3cc_list", { p2l3ayer_id: id })),
        v2i3gour_gain_num: clampInt(Object.keys(env.ps.gifts.received).length, 0, 65535),
      };
    },
    { note: "领取好友赠送的活力（写）" },
  );

  // ---------------- 聊天（groups.social：11601/11602/11650） ----------------

  add(
    11601,
    async (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2o3de: 0, m2s3g: "no player" };
      const channel = clampInt(ctx.data.c2h3annel, 0, 255);
      const targetId = toNum(ctx.data.t2a3r_player_id);
      const text = String(ctx.data.m2s3g ?? "").trim();
      if (!text) return { c2o3de: 0, m2s3g: "消息不能为空" };
      const hub = hubOf(ctx);
      if (isGmBot(targetId)) {
        if (text.length > MAX_GM_MSG_CHARS) return { c2o3de: 0, m2s3g: "消息过长" };
        // Keep only_msg_id empty on bot threads so the client hides AI like/dislike buttons (11650).
        const playerRecord = makeMessageRecord(env, env.ps, PRIVATE_CHANNEL, GM_BOT_ID, text, { onlyMsgId: "" });
        env.db.messages.push(playerRecord);
        if (env.db.messages.length > MAX_CHAT_MESSAGES) {
          env.db.messages.splice(0, env.db.messages.length - MAX_CHAT_MESSAGES);
        }
        persist(ctx, env);
        sendSelf(hub, ctx, env.player.id, 11606, messagePush(playerRecord));

        let gmResult;
        try {
          gmResult = await executeGmCommand(ctx, text, { push: false });
        } catch (err) {
          gmResult = {
            handled: true,
            ok: false,
            command: "",
            reply: `指令执行异常：${err && err.message ? err.message : String(err)}`,
            pushes: [],
          };
        }
        if (gmResult && Array.isArray(gmResult.pushes)) {
          for (const p of gmResult.pushes) {
            if (p && Number.isInteger(p.id) && p.id > 0 && protocol.s1toc2.has(p.id)) {
              sendSelf(hub, ctx, env.player.id, p.id, p.data || {});
            }
          }
        }
        const bot = gmBotPlayerInfo(env.nowSec, ctx.config);
        const chunks = splitBotReply(gmResult && gmResult.reply ? gmResult.reply : "已收到指令。");
        if (chunks.length === 0) chunks.push("已收到指令。");
        for (const chunk of chunks) {
          const replyRecord = makeGmReplyRecord(env, bot, chunk);
          env.db.messages.push(replyRecord);
          if (env.db.messages.length > MAX_CHAT_MESSAGES) {
            env.db.messages.splice(0, env.db.messages.length - MAX_CHAT_MESSAGES);
          }
          sendSelf(hub, ctx, env.player.id, 11606, messagePush(replyRecord));
        }
        // Save only the social account so we never overwrite player state updated by executeGmCommand.
        ctx.store.saveAccount(env.acc);
        return { c2o3de: 1, m2s3g: "ok" };
      }
      if (text.length > 200) return { c2o3de: 0, m2s3g: "消息过长" };
      if (channel === 4 || channel === 16) {
        const guild = guildOfPlayer(env.db, env.player);
        if (!guild) return { c2o3de: 0, m2s3g: "未加入公会" };
      }
      if (channel === PRIVATE_CHANNEL) {
        if (!targetId || targetId === env.player.id) return { c2o3de: 0, m2s3g: "私聊目标不合法" };
        const target = ctx.store.getPlayer(targetId);
        if (!target) return { c2o3de: 0, m2s3g: "玩家不存在" };
        if (ensureSocialState(target).blocked.includes(env.player.id)) {
          return { c2o3de: 0, m2s3g: "对方已拉黑你" };
        }
      }
      const record = makeMessageRecord(env, env.ps, channel, targetId, text);
      env.db.messages.push(record);
      if (env.db.messages.length > MAX_CHAT_MESSAGES) {
        env.db.messages.splice(0, env.db.messages.length - MAX_CHAT_MESSAGES);
      }
      persist(ctx, env);
      const push = messagePush(record);
      if (channel === PRIVATE_CHANNEL) {
        hubSendPlayer(hub, targetId, 11606, push);
      } else if (channel === 4 || channel === 16) {
        hubSendGuild(hub, record.guildId, 11606, push, { excludePlayerId: env.player.id });
      } else if (channel !== 25) {
        hubBroadcast(hub, 11606, push, { excludePlayerId: env.player.id });
      }
      const selfSent = hubSendPlayer(hub, env.player.id, 11606, push);
      if (!selfSent) {
        try {
          ctx.send(11606, push);
        } catch {
          // 推送失败不影响持久化与 11601 确认
        }
      }
      return { c2o3de: 1, m2s3g: "ok" };
    },
    { note: "发送聊天（写）；拦截 OpenPixelCityServer 私聊执行 GM 指令，记录最近 600 条并通过 ctx.hub 实时推送 11606" },
  );

  add(
    11602,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { m2s3g_list: [], p2r3ivate_tar: [] };
      const visible = env.db.messages.filter((m) => {
        const channel = asInt(m.channel, 0);
        if (channel === PRIVATE_CHANNEL) {
          const isMine = m.playerId === env.player.id || m.targetPlayerId === env.player.id;
          if (!isMine) return false;
          const other = m.playerId === env.player.id ? m.targetPlayerId : m.playerId;
          const delPeers = env.player.state?.socialExt?.chat?.deletedPeers;
          if (delPeers && typeof delPeers === "object") {
            const delAt = asInt(delPeers[String(other)], 0);
            if (delAt > 0 && asInt(m.talkTime, 0) * 1000 <= delAt) return false;
          }
          return true;
        }
        if (channel === 4 || channel === 16) {
          const guild = guildOfPlayer(env.db, env.player);
          return !!guild && m.guildId === guild.id;
        }
        if (channel === 25) return m.playerId === env.player.id;
        return true;
      });
      visible.sort((a, b) => asInt(a.talkTime, 0) - asInt(b.talkTime, 0) || asInt(a.seq, 0) - asInt(b.seq, 0));
      const recent = visible.slice(-MAX_CHAT_HISTORY);
      const privateTar = new Map([[GM_BOT_ID, { id: GM_BOT_ID, talkTime: 0 }]]);
      for (const m of visible) {
        if (asInt(m.channel, 0) !== PRIVATE_CHANNEL) continue;
        const other = m.playerId === env.player.id ? m.targetPlayerId : m.playerId;
        if (!other || other === env.player.id) continue;
        const prev = privateTar.get(other);
        if (!prev || asInt(m.talkTime, 0) >= asInt(prev.talkTime, 0)) {
          privateTar.set(other, { id: other, talkTime: asInt(m.talkTime, 0) });
        }
      }
      const botEntry = privateTar.get(GM_BOT_ID);
      if (botEntry && !botEntry.talkTime) botEntry.talkTime = env.nowSec;
      const bot = gmBotPlayerInfo(env.nowSec, ctx.config);
      const hub = hubOf(ctx);
      const tarList = [];
      for (const entry of privateTar.values()) {
        if (isGmBot(entry.id)) {
          tarList.push(
            item(11602, "p2r3ivate_tar", {
              t2a3r_player_id: GM_BOT_ID,
              t2a3r_name: bot.n2a3me,
              t2a3r_sex: bot.s2e3x,
              t2a3r_lev: clampInt(bot.l2e3vel, 0, 65535),
              t2a3r_show: bot.s2h3ow,
              o2f3ficer: bot.o2f3ficer,
              t2a3r_talk_time: clampInt(entry.talkTime, 0, 4294967295),
            }),
          );
          continue;
        }
        const p = resolvePlayer(ctx.store, env.db, entry.id);
        const info = p ? playerInfo(env.db, p, hub) : null;
        tarList.push(
          item(11602, "p2r3ivate_tar", {
            t2a3r_player_id: entry.id,
            t2a3r_name: info ? info.n2a3me : `玩家${entry.id}`,
            t2a3r_sex: info ? info.s2e3x : 1,
            t2a3r_lev: info ? clampInt(info.l2e3vel, 0, 65535) : 1,
            t2a3r_show: [],
            o2f3ficer: 1,
            t2a3r_talk_time: clampInt(entry.talkTime, 0, 4294967295),
          }),
        );
      }
      // 最后访问者刷新索引
      persist(ctx, env);
      return {
        m2s3g_list: recent.map((m) => {
          if (isGmBot(m.playerId)) {
            return messageItem({
              ...m,
              name: bot.n2a3me,
              sex: bot.s2e3x,
              level: bot.l2e3vel,
              show: bot.s2h3ow,
              officer: bot.o2f3ficer,
              onlyMsgId: "",
              likes: [],
            });
          }
          if (isGmBot(m.targetPlayerId)) {
            return messageItem({ ...m, onlyMsgId: "", likes: [] });
          }
          return messageItem(m);
        }),
        p2r3ivate_tar: tarList,
      };
    },
    { note: "聊天历史（读）；最近 80 条，恒含 OpenPixelCityServer 私聊会话，私聊仅本人相关、公会频道仅本公会" },
  );

  add(
    11650,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { res: 0, msg: "no player", type: 0, only_msg_id: "", channel: 0 };
      const type = clampInt(ctx.data.type, -128, 127);
      const onlyMsgId = String(ctx.data.only_msg_id ?? "");
      const channel = clampInt(ctx.data.channel, 0, 255);
      const msg = env.db.messages.find((m) => m.onlyMsgId === onlyMsgId);
      if (!msg) {
        return { res: 0, msg: "消息不存在", type, only_msg_id: onlyMsgId, channel };
      }
      if (type === 1) {
        if (!msg.likes.some((l) => l.playerId === env.player.id)) {
          msg.likes.push({ playerId: env.player.id, status: 1 });
        }
      } else if (type === 2) {
        env.db.feedbacks.push({
          at: env.nowSec,
          playerId: env.player.id,
          channel: asInt(msg.channel, 0),
          onlyMsgId,
          content: String(ctx.data.msg_info ?? "").slice(0, 200),
          msgType: String(ctx.data.msg_type ?? ""),
        });
        if (env.db.feedbacks.length > 500) env.db.feedbacks.splice(0, env.db.feedbacks.length - 500);
      }
      persist(ctx, env);
      return {
        res: 1,
        msg: "ok",
        type,
        only_msg_id: onlyMsgId,
        channel: asInt(msg.channel, channel),
      };
    },
    { note: "聊天消息点赞/反馈（写）；点赞与反馈保存在本地" },
  );

  // ---------------- 排行榜（groups.social：15611/15650/15651/15676） ----------------

  add(
    15611,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { i2s3_self: 0, m2e3m_list: [] };
      const isSelf = asInt(ctx.data.i2s3_self, 0);
      const players = allKnownPlayers(env.db, ctx.store)
        .sort((a, b) => playerScore(b) - playerScore(a) || a.id - b.id)
        .slice(0, 50);
      const list = players.map((p, idx) =>
        item(15611, "m2e3m_list", {
          i2d: p.id,
          n2a3me: p.name || `玩家${p.id}`,
          s2h3ow: [],
          l2e3vel: clampInt(p.level, 0, 32767),
          s2t3ar: 0,
          r2a3nk: idx + 1,
          s2c3ore: Math.max(0, Math.min(2147483647, playerScore(p))),
          s2e3rver_id: 0,
        }),
      );
      persist(ctx, env);
      return { i2s3_self: isSelf, m2e3m_list: list };
    },
    { note: "玩家榜（读）；按本地真实角色等级/经验排序" },
  );

  add(
    15650,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { c2i3ty_id: 0, a2c3tive_rank: 0, s2t3atus: 0, e2n3d_sec: 0, s2t3art_sec: 0, g2u3ild_rank: 0, p2l3ayer_rank: 0 };
      const rankedG = rankedGuilds(env.db);
      const rankedP = allKnownPlayers(env.db, ctx.store).sort(
        (a, b) => playerScore(b) - playerScore(a) || a.id - b.id,
      );
      const guild = guildOfPlayer(env.db, env.player);
      const gRank = guild ? rankedG.findIndex((g) => g.id === guild.id) + 1 : 0;
      const pRank = rankedP.findIndex((p) => p.id === env.player.id) + 1;
      persist(ctx, env);
      return {
        c2i3ty_id: 0,
        a2c3tive_rank: 0,
        s2t3atus: 0,
        e2n3d_sec: 0,
        s2t3art_sec: 0,
        g2u3ild_rank: clampInt(gRank, 0, 32767),
        p2l3ayer_rank: clampInt(pRank, 0, 32767),
      };
    },
    { note: "公会战城市状态（读）；无城市配置时返回本地公会/玩家名次" },
  );

  add(
    15651,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [], s2e3lf_rank: 0, s2e3lf_point: 0 };
      const ranked = rankedGuilds(env.db);
      const list = ranked.slice(0, MAX_GUILD_LIST).map((g, idx) =>
        item(15651, "l2i3st", {
          g2u3ild_id: g.id,
          g2u3ild_name: g.name,
          f2l3ag: clampInt(g.flagId, -128, 127),
          s2r3v_id: 0,
          f2c: Math.max(0, asInt(g.fc, 0)),
          c2o3lor: 0,
          i2n2it_pos: idx + 1,
          r2a3nk: idx + 1,
          p2o3int: clampInt(guildScore(g), 0, 32767),
        }),
      );
      const guild = guildOfPlayer(env.db, env.player);
      const myRank = guild ? ranked.findIndex((g) => g.id === guild.id) + 1 : 0;
      persist(ctx, env);
      return {
        l2i3st: list,
        s2e3lf_rank: clampInt(myRank, 0, 32767),
        s2e3lf_point: guild ? clampInt(guildScore(guild), 0, 32767) : 0,
      };
    },
    { note: "公会积分榜（读）；按公会建设值/等级/贡献排序" },
  );

  add(
    15676,
    (ctx) => {
      const env = begin(ctx);
      if (!env) return { l2i3st: [], s2e3lf_guild_id: 0, s2e3lf_guild_name: "", s2e3lf_flag: 0, s2e3lf_srv_id: 0, s2e3lf_rank: 0, s2e3lf_val: 0, s2e3lf_glory: 0 };
      const ranked = rankedGuilds(env.db);
      const list = ranked.slice(0, MAX_GUILD_LIST).map((g, idx) =>
        item(15676, "l2i3st", {
          g2u3ild_id: g.id,
          g2u3ild_name: g.name,
          f2l3ag: clampInt(g.flagId, -128, 127),
          s2r3v_id: 0,
          r2a3nk: idx + 1,
          v2a3l: clampInt(guildScore(g), 0, 32767),
          g2l3ory: clampInt(asInt(g.level, 1) * 100 + g.members.length, 0, 32767),
        }),
      );
      const guild = guildOfPlayer(env.db, env.player);
      const rank = guild ? ranked.findIndex((g) => g.id === guild.id) + 1 : 0;
      persist(ctx, env);
      return {
        l2i3st: list,
        s2e3lf_guild_id: guild ? guild.id : 0,
        s2e3lf_guild_name: guild ? guild.name : "",
        s2e3lf_flag: guild ? clampInt(guild.flagId, -128, 127) : 0,
        s2e3lf_srv_id: 0,
        s2e3lf_rank: clampInt(rank, 0, 32767),
        s2e3lf_val: guild ? clampInt(guildScore(guild), 0, 32767) : 0,
        s2e3lf_glory: guild ? clampInt(asInt(guild.level, 1) * 100 + guild.members.length, 0, 32767) : 0,
      };
    },
    { note: "公会荣耀榜（读）；按本地真实公会建设数据排序" },
  );

  return handlers;
}

export function cleanupDeletedPlayers(store, playerIds) {
  if (!store || !Array.isArray(playerIds) || playerIds.length === 0) return { removed: 0, guildsUpdated: 0, guildsDeleted: 0 };
  const dropSet = new Set(playerIds.map((x) => toNum(x)).filter((x) => x > 0));
  if (dropSet.size === 0) return { removed: 0, guildsUpdated: 0, guildsDeleted: 0 };

  const acc = store.getAccount(SYS_UID);
  const db = acc && ensureDb(acc[DB_FIELD]);
  let removed = 0;
  let guildsUpdated = 0;
  let guildsDeleted = 0;
  const touchedPlayers = new Set();

  if (db) {
    acc[DB_FIELD] = db;
    // 1) 删除社交索引快照，防止已删除角色以 _synthetic 形式留在搜索/推荐/排行中。
    for (const id of dropSet) {
      if (db.players && db.players[String(id)]) {
        delete db.players[String(id)];
        removed++;
      }
    }
    // 2) 从公会成员与申请中摘除；会长被删且无人时解散公会，否则顺位转让。
    for (const [gidKey, guild] of Object.entries(db.guilds || {})) {
      if (!guild || typeof guild !== "object") continue;
      const beforeMem = guild.members.length;
      const beforeApp = guild.applications.length;
      const leaderRemoved = dropSet.has(toNum(guild.leaderId));
      guild.members = guild.members.filter((m) => !dropSet.has(toNum(m.playerId)));
      guild.applications = guild.applications.filter((a) => !dropSet.has(toNum(a.playerId)));
      const changed = guild.members.length !== beforeMem || guild.applications.length !== beforeApp || leaderRemoved;
      if (!changed) continue;
      if (guild.members.length === 0) {
        delete db.guilds[gidKey];
        guildsDeleted++;
      } else {
        if (leaderRemoved) {
          const next = guild.members
            .slice()
            .sort((a, b) => b.post - a.post || a.joinTime - b.joinTime)[0];
          next.post = 100;
          const np = store.getPlayer(next.playerId);
          guild.leaderId = next.playerId;
          guild.leaderName = np ? (np.name || `玩家${np.id}`) : `玩家${next.playerId}`;
          if (np) guild.leaderLev = clampInt(np.level, 1, 65535);
        }
        guildsUpdated++;
      }
    }
    // 3) 清理存活玩家的社交引用（好友/黑名单/申请/邀请/赠礼）。
    for (const pidStr of Object.keys(db.players || {})) {
      const live = store.getPlayer(toNum(pidStr));
      if (!live) continue;
      const ps = ensureSocialState(live);
      let dirty = false;
      const fLen = ps.friends.length;
      ps.friends = ps.friends.filter((id) => !dropSet.has(id));
      if (ps.friends.length !== fLen) dirty = true;
      const bLen = ps.blocked.length;
      ps.blocked = ps.blocked.filter((id) => !dropSet.has(id));
      if (ps.blocked.length !== bLen) dirty = true;
      const rLen = ps.friendRequests.length;
      ps.friendRequests = ps.friendRequests.filter((r) => !dropSet.has(toNum(r.id)));
      if (ps.friendRequests.length !== rLen) dirty = true;
      const iLen = ps.gifts.inbox.length;
      ps.gifts.inbox = ps.gifts.inbox.filter((g) => !dropSet.has(toNum(g.from)));
      if (ps.gifts.inbox.length !== iLen) dirty = true;
      for (const id of dropSet) {
        const k = String(id);
        if (k in ps.gifts.sent) { delete ps.gifts.sent[k]; dirty = true; }
        if (k in ps.gifts.received) { delete ps.gifts.received[k]; dirty = true; }
      }
      if (dirty) touchedPlayers.add(live);
    }
    store.saveAccount(acc);
    for (const p of touchedPlayers) {
      store.savePlayer(p);
    }
  }
  return { removed, guildsUpdated, guildsDeleted };
}

export function runGuildWeeklyReset(store, hub, protocol, tickCtx = {}) {
  if (!store || typeof store.getAccount !== "function") {
    return { guildsReset: 0, membersReset: 0 };
  }
  const { acc, db } = loadDb(store);
  const weekKey = String(tickCtx.weekKey || "");
  const atSec = Math.max(0, asInt(tickCtx.nowSec, Math.floor(Date.now() / 1000)));
  let guildsReset = 0;
  let membersReset = 0;
  const resetGuilds = [];
  for (const guild of Object.values(db.guilds || {})) {
    if (!guild || typeof guild !== "object") continue;
    const archive = {
      weekKey,
      atSec,
      donations: Math.max(0, asInt(guild.donations, 0)),
      donateCount: Math.max(0, asInt(guild.donateCount, 0)),
      buildVal: Math.max(0, asInt(guild.buildVal, asInt(guild.exp, 0))),
      members: guild.members.map((m) => ({
        playerId: m.playerId,
        weekVal: Math.max(0, asInt(m.weekVal, 0)),
        value: Math.max(0, asInt(m.value, 0)),
        dailyValue: Math.max(0, asInt(m.dailyValue, 0)),
        donateTimes: Math.max(0, asInt(m.donateTimes, 0)),
      })),
    };
    guild.lastWeekArchive = archive;
    if (!Array.isArray(guild.weeklyHistory)) guild.weeklyHistory = [];
    guild.weeklyHistory.unshift(archive);
    if (guild.weeklyHistory.length > 12) guild.weeklyHistory.length = 12;
    guild.claims = [];
    guild.taskClaims = [];
    guild.donations = 0;
    guild.donateCount = 0;
    guild.buildVal = 0;
    guild.taskProgress = {};
    for (const m of guild.members) {
      m.weekVal = 0;
      m.dailyValue = 0;
      m.donateTimes = 0;
      membersReset++;
    }
    resetGuilds.push(guild);
    guildsReset++;
  }
  store.saveAccount(acc);
  const activeHub = hub && typeof hub === "object" ? hub : null;
  if (activeHub && resetGuilds.length > 0) {
    const memberFields = protocol ? sArrayFields(protocol, 15301, "m2e3mbers") : [];
    for (const guild of resetGuilds) {
      const memberItems = guild.members.map((m) => {
        const p = resolvePlayer(store, db, m.playerId);
        const info = p ? playerInfo(db, p, activeHub) : null;
        const obj = {
          p2l3ayer_id: m.playerId,
          n2a3me: info ? info.n2a3me : `玩家${m.playerId}`,
          s2e3x: info ? info.s2e3x : 1,
          l2e3v: info ? clampInt(info.l2e3vel, 0, 65535) : 1,
          p2o3st: clampInt(m.post, 0, 255),
          e2n3ter_time: Math.max(0, asInt(m.joinTime, 0)),
          l2a3st_logout: info ? info.l2a3st_login_sec : 0,
          s2t3atus: isPlayerOnline(activeHub, m.playerId) ? 1 : 0,
          v2a3lue: Math.max(0, asInt(m.value, 0)),
          d2a3ily_value: 0,
          f2c: info ? info.t2o3tal_fc : 0,
          a2c3tive_lev: 1,
          s2h3ow: [],
          o2f3ficer: m.post >= 100 ? 1 : 0,
        };
        return memberFields.length > 0 ? fillFields(memberFields, obj) : obj;
      });
      hubSendGuild(activeHub, guild.id, 15301, {
        g2u3ild_id: guild.id,
        m2e3mbers: memberItems,
        m2e3dal: [],
      });
      hubSendGuild(activeHub, guild.id, 15324, {
        s2a3crifice_count: 0,
        s2a3crifice_num: 0,
        r2a3ward_list: [],
        l2o3g: [],
      });
    }
  }
  return { guildsReset, membersReset };
}

export async function register(dispatch, deps) {
  const protocol = deps && deps.protocol;
  if (!protocol || !protocol.c1tos2 || !protocol.s1toc2) {
    throw new Error("social.register requires deps.protocol");
  }
  const handlers = createSocialHandlers(protocol);
  for (const h of handlers) {
    dispatch.register(h.id, h.fn, { status: h.status, path: h.path, note: h.note });
  }
  // dmbl 战斗团队数据（12016/12015）；分组文件把这两条划到 social，且不属于好友/公会语义。
  registerDmbl(dispatch, deps);
  // 主线章节完成（16005）；分组文件把该写协议划到 social。
  registerMainline(dispatch, deps);
  // 主城建筑 social 段（13303/13306/13310/13320/13321/13330/13332）。
  registerCity(dispatch, deps);
  // 冒险者公会/英雄派遣读取 16300。
  registerTravel(dispatch, deps);
  // 每周一 00:00（UTC+8）公会周建设/工资/捐献结算重置并推送在线成员。
  const scheduler = deps && deps.scheduler;
  if (scheduler && typeof scheduler.registerJob === "function") {
    scheduler.registerJob("social-guild-weekly-reset", {
      onWeek: (tickCtx) =>
        runGuildWeeklyReset(deps.store, (tickCtx && tickCtx.hub) || deps.hub || dispatch.hub || null, protocol, tickCtx),
    });
  }
  return handlers;
}

export default { register };
