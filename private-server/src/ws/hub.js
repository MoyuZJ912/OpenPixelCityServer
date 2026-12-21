// 实时多客户端会话推送中心（Session Hub）。
// 维护在线 WS 会话集合，支持按玩家 ID、玩家列表、公会 ID 或全服广播实时 S->C 推送。
// 所有编码均走 dispatch.sendTo / protocol.s1toc2；单会话发送失败不影响其他在线玩家。
import { defaultForFields, normalizeFields } from "../systems/dispatch.js";

const SOCIAL_SYS_UID = "__xk_social_system__";

function toPid(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    const s = v.trim();
    if (s.includes("~")) {
      const [h, l] = s.split("~").map((x) => Number(x) || 0);
      return h * 4294967296 + (l >>> 0);
    }
    if (/^-?\d+$/.test(s)) return Number(s);
  }
  return 0;
}

function buildPayload(protocol, id, obj) {
  const fields = protocol && protocol.s1toc2 ? protocol.s1toc2.get(id) : null;
  if (!fields) return null;
  const now = Math.floor(Date.now() / 1000);
  const base = defaultForFields(fields, now);
  const out = { ...base };
  if (obj && typeof obj === "object") {
    for (const f of fields) {
      if (obj[f.name] !== undefined && obj[f.name] !== null) {
        out[f.name] = normalizeFields([f], { [f.name]: obj[f.name] })[f.name];
      }
    }
    for (const k of Object.keys(obj)) {
      if (!(k in out) && obj[k] !== undefined) out[k] = obj[k];
    }
  }
  return out;
}

export function createSessionHub({ protocol, store, log = () => {} } = {}) {
  const sessions = new Set();

  function attach(session) {
    if (session) sessions.add(session);
    return session;
  }

  function detach(session) {
    if (session) sessions.delete(session);
  }

  function safeSend(session, id, payload) {
    try {
      if (!session || typeof session.send !== "function") return false;
      if (session.ws && session.ws.readyState !== undefined && session.ws.readyState !== 1) return false;
      session.send(id, payload);
      return true;
    } catch (e) {
      try { log(`[hub] send failed id=${id} sid=${session?.sid}: ${e.message}`); } catch {}
      return false;
    }
  }

  function sessionsForPlayer(playerId) {
    const pid = toPid(playerId);
    if (!pid) return [];
    const out = [];
    for (const s of sessions) {
      if (s && s.player && toPid(s.player.id) === pid) out.push(s);
    }
    return out;
  }

  function isOnline(playerId) {
    return sessionsForPlayer(playerId).length > 0;
  }

  function onlinePlayerIds() {
    const ids = new Set();
    for (const s of sessions) {
      if (s && s.player) {
        const pid = toPid(s.player.id);
        if (pid > 0) ids.add(pid);
      }
    }
    return [...ids];
  }

  function onlineCount() {
    return onlinePlayerIds().length;
  }

  function sendToPlayer(playerId, id, obj) {
    const targets = sessionsForPlayer(playerId);
    if (targets.length === 0) return 0;
    const payload = buildPayload(protocol, id, obj);
    if (!payload) return 0;
    let sent = 0;
    for (const s of targets) {
      if (safeSend(s, id, payload)) sent++;
    }
    return sent;
  }

  function sendToPlayers(playerIds, id, obj, opts = {}) {
    if (!Array.isArray(playerIds) || playerIds.length === 0) return 0;
    const payload = buildPayload(protocol, id, obj);
    if (!payload) return 0;
    const excl = toPid(opts.excludePlayerId);
    const wanted = new Set(playerIds.map(toPid).filter((n) => n > 0 && n !== excl));
    if (wanted.size === 0) return 0;
    let sent = 0;
    for (const s of sessions) {
      if (!s || !s.player) continue;
      const pid = toPid(s.player.id);
      if (wanted.has(pid) && safeSend(s, id, payload)) sent++;
    }
    return sent;
  }

  function guildMemberIds(guildId) {
    const gid = toPid(guildId);
    if (!gid || !store || typeof store.getAccount !== "function") return [];
    try {
      const acc = store.getAccount(SOCIAL_SYS_UID);
      const guilds = acc && acc.xkSocialDb && acc.xkSocialDb.guilds;
      if (!guilds) return [];
      const g = Array.isArray(guilds)
        ? guilds.find((x) => toPid(x && x.id) === gid)
        : (guilds[String(gid)] || Object.values(guilds).find((x) => toPid(x && x.id) === gid));
      if (!g || !Array.isArray(g.members)) return [];
      return g.members.map((m) => toPid(m && (m.playerId ?? m.id))).filter((n) => n > 0);
    } catch {
      return [];
    }
  }

  function sendToGuild(guildId, id, obj, opts = {}) {
    const members = guildMemberIds(guildId);
    if (members.length === 0) return 0;
    return sendToPlayers(members, id, obj, opts);
  }

  function broadcast(id, obj, opts = {}) {
    const payload = buildPayload(protocol, id, obj);
    if (!payload) return 0;
    const excl = toPid(opts.excludePlayerId);
    let sent = 0;
    for (const s of sessions) {
      if (!s || !s.player) continue;
      if (excl && toPid(s.player.id) === excl) continue;
      if (safeSend(s, id, payload)) sent++;
    }
    return sent;
  }

  function forEachOnline(fn) {
    for (const s of [...sessions]) {
      if (!s || !s.player) continue;
      try { fn(s); } catch (e) { try { log(`[hub] forEachOnline err: ${e.message}`); } catch {} }
    }
  }

  return {
    sessions,
    attach,
    detach,
    isOnline,
    onlinePlayerIds,
    onlineCount,
    sessionsForPlayer,
    guildMemberIds,
    sendToPlayer,
    sendToPlayers,
    sendToGuild,
    broadcast,
    forEachOnline,
  };
}

export const NOOP_HUB = Object.freeze({
  sessions: new Set(),
  attach: () => {},
  detach: () => {},
  isOnline: () => false,
  onlinePlayerIds: () => [],
  onlineCount: () => 0,
  sessionsForPlayer: () => [],
  guildMemberIds: () => [],
  sendToPlayer: () => 0,
  sendToPlayers: () => 0,
  sendToGuild: () => 0,
  broadcast: () => 0,
  forEachOnline: () => {},
});

export default { createSessionHub, NOOP_HUB };
