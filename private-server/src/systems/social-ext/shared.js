// Shared state & read-only integration helpers for social-ext.
// Reads existing __xk_social_system__ (xkSocialDb) read-only; persists all
// extended social state in player.state.socialExt and __xk_social_ext_system__.
import {
  toNum,
  clampInt,
  todayKey,
  weekKey,
  nowSec,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  safePlayerBrief,
} from "../ext-helpers.js";

export const EXT_SYS_UID = "__xk_social_ext_system__";
export const EXT_DB_FIELD = "socialExtDb";
export const SOCIAL_SYS_UID = "__xk_social_system__";
export const SOCIAL_DB_FIELD = "xkSocialDb";

export function freshExtDb() {
  return {
    version: 1,
    nextCacheId: 1,
    nextSwornId: 1,
    nextLikeId: 1,
    nextUnionId: 1,
    nextSupportId: 1,
    nextMsgSeq: 1,
    reports: [],
    shares: [],
    privateMessages: [],
    shareCaches: {},
    guildLikes: {},
    guildAids: {},
    guildAidStats: {},
    unionAids: {},
    unionAidStats: {},
    supportMsgs: [],
    swornTeams: {},
    swornInvites: {},
    unions: {},
    guildToUnion: {},
    unionDungeons: {},
  };
}

export function ensureExtDb(db) {
  if (!db || typeof db !== "object" || Array.isArray(db)) return freshExtDb();
  const base = freshExtDb();
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "number") {
      db[k] = Math.max(1, toNum(db[k], v));
    } else if (Array.isArray(v)) {
      if (!Array.isArray(db[k])) db[k] = [];
    } else if (v && typeof v === "object") {
      if (!db[k] || typeof db[k] !== "object" || Array.isArray(db[k])) db[k] = {};
    }
  }
  return db;
}

export function loadExtDb(store) {
  const { acc, db } = loadGlobalDb(store, EXT_SYS_UID, EXT_DB_FIELD, freshExtDb);
  ensureExtDb(db);
  return { acc, db };
}

export function saveExtDb(store, acc) {
  if (!store || !acc) return;
  saveGlobalDb(store, acc);
}

export function pushIfSchema(ctx, protocol, id, payload) {
  if (!ctx || typeof ctx.send !== "function" || !protocol?.s1toc2?.has(id)) return false;
  const fields = protocol.s1toc2.get(id);
  if (!fields) return false;
  ctx.send(id, payload || {});
  return true;
}

// Read-only view of existing social system DB (__xk_social_system__.xkSocialDb).
// Never mutates or saves that account.
export function readSocialDb(store) {
  if (!store || typeof store.getAccount !== "function") {
    return { guilds: {}, players: {}, messages: [] };
  }
  const acc = store.getAccount(SOCIAL_SYS_UID);
  const db = acc && acc[SOCIAL_DB_FIELD];
  if (!db || typeof db !== "object") {
    return { guilds: {}, players: {}, messages: [] };
  }
  return {
    guilds: db.guilds && typeof db.guilds === "object" ? db.guilds : {},
    players: db.players && typeof db.players === "object" ? db.players : {},
    messages: Array.isArray(db.messages) ? db.messages : [],
  };
}

// Parse JSON-ish config arrays such as "[{1,500}]" or "[{100,[{20110101,20}]},...]"
export function parseCostList(raw) {
  if (Array.isArray(raw)) return parseGoodsStr(raw);
  if (typeof raw !== "string") return [];
  const inner = raw.trim();
  if (!inner) return [];
  return parseGoodsStr(inner);
}

export function parseAidAwardPool(raw, fallback) {
  if (typeof raw === "string") {
    const out = [];
    const re = /\{\s*(\d+)\s*,\s*\[\s*\{([^}]+)\}\s*\]\s*\}/g;
    let m;
    while ((m = re.exec(raw))) {
      const awardId = toNum(m[1], 0);
      const goods = parseGoodsStr(`{${m[2]}}`);
      if (awardId > 0 && goods.length > 0) {
        out.push({ awardId, rewards: goods });
      }
    }
    if (out.length > 0) return out;
  }
  return fallback;
}

export function resolvePlayerSnapshot(store, socialDb, playerId) {
  const id = toNum(playerId, 0);
  if (!id) return null;
  const live = store && typeof store.getPlayer === "function" ? store.getPlayer(id) : null;
  if (live) {
    const b = safePlayerBrief(live);
    return {
      ...b,
      lastLogoutSec: Math.max(0, Math.floor(toNum(live.lastLoginAt, 0) / 1000)),
      online: 1,
    };
  }
  const snap = socialDb?.players?.[String(id)];
  if (!snap) return null;
  const gid = toNum(snap.guildId, 0);
  const g = gid ? socialDb.guilds?.[String(gid)] : null;
  return {
    id,
    name: typeof snap.name === "string" && snap.name ? snap.name : `玩家${id}`,
    sex: clampInt(snap.sex, 0, 255),
    level: clampInt(snap.level, 1, 65535),
    exp: toNum(snap.exp, 0),
    fc: Math.max(1000, toNum(snap.level, 1) * 1000 + toNum(snap.exp, 0)),
    guildId: gid,
    guildName: g && typeof g.name === "string" ? g.name : "",
    lastLogoutSec: Math.max(0, Math.floor(toNum(snap.lastLoginAt, 0) / 1000)),
    online: 0,
  };
}

export function getGuildOfPlayer(store, socialDb, player) {
  if (!player) return null;
  const gid = toNum(player.state?.social?.guildId, 0);
  if (gid && socialDb?.guilds?.[String(gid)]) {
    return socialDb.guilds[String(gid)];
  }
  if (gid) {
    return {
      id: gid,
      name: typeof player.state?.social?.guildName === "string" && player.state.social.guildName
        ? player.state.social.guildName
        : `公会${gid}`,
      level: 1,
      exp: 0,
      flagId: 1,
      leaderId: toNum(player.id, 0),
      leaderName: typeof player.name === "string" && player.name ? player.name : `玩家${player.id}`,
      donations: 0,
      fc: safePlayerBrief(player).fc,
      members: [{ playerId: toNum(player.id, 0), post: 100, value: 0 }],
    };
  }
  return null;
}

export function getGuildPost(guild, playerId) {
  if (!guild || !Array.isArray(guild.members)) return 0;
  const id = toNum(playerId, 0);
  if (!id) return 0;
  const m = guild.members.find((x) => x && typeof x === "object" && toNum(x.playerId, 0) === id);
  return m ? clampInt(m.post, 0, 255) : 0;
}

export function getUnionCfg(config) {
  const cfg = readConfig(config, "u4n5ion_cfg") || {};
  const c1 = cfg["1"] || {};
  const val = (k, def) => (c1[k] && c1[k].v2a3l !== undefined ? c1[k].v2a3l : def);
  const authMap = {};
  if (cfg["3"] && typeof cfg["3"] === "object") {
    for (const row of Object.values(cfg["3"])) {
      if (row && typeof row === "object" && row.a2u3th) {
        authMap[String(row.a2u3th)] = clampInt(row.p2o3st, 0, 255);
      }
    }
  }
  return {
    initName: String(val("u2n3ion_init_name", "少年名将")),
    initNotice: String(val("u2n3ion_notice", "欢迎加入联盟大家族")),
    initFlag: clampInt(val("u2n3ion_init_flag", 1), 1, 127),
    seasonDays: Math.max(1, toNum(val("u2n3ion_day", 25), 25)),
    maxMemberNum: Math.max(1, toNum(val("u2n3ion_max_num", 100), 100)),
    flagIds: (() => {
      try {
        const arr = JSON.parse(String(val("u2n3ion_cfg_flag_ids", "[1,2,3,4,5,6,7,8]")));
        return Array.isArray(arr) ? arr.map((x) => toNum(x, 0)).filter((x) => x > 0) : [1, 2, 3, 4, 5, 6, 7, 8];
      } catch {
        return [1, 2, 3, 4, 5, 6, 7, 8];
      }
    })(),
    auth: {
      rename: authMap.rename ?? 100,
      flag: authMap.flag ?? 80,
      notice: authMap.notice ?? 80,
      mail: authMap.mail ?? 60,
    },
    renameCost: parseCostList(val("u2n3ion_cfg_rename_cost", "[{1,500}]")),
    flagCost: parseCostList(val("u2n3ion_flag_cost", "[{1,100}]")),
    mailCost: parseCostList(val("u2n3ion_cfg_mail_cost", "[{1,50}]")),
    mailLimit: toNum(val("u2n3ion_cfg_mail_limit", 5), 5),
    mailFree: toNum(val("u2n3ion_cfg_mail_free", 1), 1),
    aidTime: toNum(val("u2n3ion_aid_time", 86400), 86400),
    dailyAidCount: toNum(val("u2n3ion_daily_aid_count", 5), 5),
    dailyCostAidCount: toNum(val("u2n3ion_daily_cost_aid_count", 5), 5),
    aidSomeOneLimit: toNum(val("u2n3ion_aid_some_ome", 5), 5),
    aidCost: parseCostList(val("u2n3ion_aid_cost", "[{1,20}]")),
    needTimes: toNum(val("u2n3ion_need_times", 5), 5),
    donateExp: toNum(val("u2n3ion_donate_exp", 1), 1),
    donateUnionExp: toNum(val("u2n3ion_donate_union_exp", 10), 10),
    contributeDonate: toNum(val("u2n3ion_contribute_donate", 10), 10),
    aidAwardPool: parseAidAwardPool(val("u2n3ion_aid_rand_award", ""), [
      { awardId: 100, rewards: [{ id: 20110101, num: 20 }] },
      { awardId: 200, rewards: [{ id: 2, num: 48880 }] },
      { awardId: 300, rewards: [{ id: 20110201, num: 20 }] },
      { awardId: 400, rewards: [{ id: 20130100, num: 1 }] },
    ]),
    levels: cfg["4"] && typeof cfg["4"] === "object" ? cfg["4"] : {},
    donateTiers: cfg["6"] && typeof cfg["6"] === "object" ? cfg["6"] : {},
    donateChests: cfg["7"] && typeof cfg["7"] === "object" ? cfg["7"] : {},
  };
}

export function getGuildAidCfg(config) {
  const cfg = readConfig(config, "g4u5ild_cfg") || {};
  const c1 = cfg["1"] || {};
  const byKey = {};
  for (const row of Object.values(c1)) {
    if (row && typeof row === "object" && row.k2e3y) byKey[row.k2e3y] = row.v2a3l;
  }
  return {
    needTimes: toNum(byKey.guild_need_times, 5),
    aidTime: toNum(byKey.guild_aid_time, 86400),
    dailyAidCount: toNum(byKey.daily_guild_aid_count, 5),
    dailyCostAidCount: toNum(byKey.daily_cost_guild_aid_count, 5),
    aidSomeOneLimit: toNum(byKey.guild_aid_some_ome, 5),
    aidCost: parseCostList(byKey.guild_aid_cost || "[{1,20}]"),
    aidAwardPool: parseAidAwardPool(byKey.guild_aid_rand_award || "", [
      { awardId: 100, rewards: [{ id: 20110101, num: 20 }] },
      { awardId: 200, rewards: [{ id: 2, num: 48880 }] },
      { awardId: 300, rewards: [{ id: 20110201, num: 20 }] },
      { awardId: 400, rewards: [{ id: 20130100, num: 1 }] },
    ]),
  };
}

export function ensureUnionRecord(extDb, unionId, ucfg, seedLeaderId = 0, seedLeaderName = "") {
  const key = String(unionId);
  let u = extDb.unions[key];
  if (!u || typeof u !== "object") {
    u = extDb.unions[key] = {
      id: toNum(unionId, 1),
      name: ucfg.initName,
      lev: 1,
      exp: 0,
      flag: ucfg.initFlag,
      notice: ucfg.initNotice,
      renameCount: 0,
      donate: 0,
      donateDay: "",
      mailDay: "",
      mailCount: 0,
      leaderId: toNum(seedLeaderId, 0),
      leaderName: seedLeaderName || "",
      guildIds: [],
      memberDonates: {},
      logs: [],
      mails: [],
      createdAt: 0,
    };
  }
  if (!Array.isArray(u.guildIds)) u.guildIds = [];
  if (!u.memberDonates || typeof u.memberDonates !== "object") u.memberDonates = {};
  if (!Array.isArray(u.logs)) u.logs = [];
  if (!Array.isArray(u.mails)) u.mails = [];
  return u;
}

export function addUnionLog(union, timeSec, type, name, name2 = "") {
  const t = Math.max(0, toNum(timeSec, 0));
  let bucket = union.logs.find((e) => toNum(e.time, 0) === t);
  if (!bucket) {
    bucket = { time: t, list: [] };
    union.logs.unshift(bucket);
  }
  bucket.list.unshift({ type: clampInt(type, -128, 127), name: String(name || ""), name2: String(name2 || "") });
  if (bucket.list.length > 20) bucket.list.length = 20;
  if (union.logs.length > 50) union.logs.length = 50;
}

export function getPlayerUnionPost(union, guild, playerId) {
  const pid = toNum(playerId, 0);
  if (!pid || !union) return 0;
  if (toNum(union.leaderId, 0) === pid) return 100;
  const gPost = getGuildPost(guild, pid);
  if (gPost >= 100) return 100;
  if (gPost >= 80) return 80;
  if (gPost >= 60) return 60;
  return gPost > 0 ? 10 : 0;
}

export function getUnionSeasonEndSec(config, sec) {
  const ucfg = getUnionCfg(config);
  const periodSec = Math.max(1, ucfg.seasonDays) * 86400;
  // Anchor at 2023-01-02 00:00:00 UTC+8 (1672588800) for a deterministic countdown.
  const anchor = 1672588800;
  const cur = Math.max(anchor, toNum(sec, anchor));
  const elapsed = cur - anchor;
  const cycle = Math.floor(elapsed / periodSec);
  return anchor + (cycle + 1) * periodSec;
}

export function resolveUnionForPlayer(ctx, extDb, socialDb) {
  const ucfg = getUnionCfg(ctx.config);
  const player = ctx.player;
  const guild = getGuildOfPlayer(ctx.store, socialDb, player);
  if (!guild) {
    return { union: null, guild: null, ucfg };
  }
  const gid = toNum(guild.id, 0);
  const gKey = String(gid);
  let unionId = toNum(extDb.guildToUnion[gKey], 0);
  if (!unionId) {
    unionId = 1;
    extDb.guildToUnion[gKey] = unionId;
  }
  const union = ensureUnionRecord(extDb, unionId, ucfg, guild.leaderId || player.id, guild.leaderName || player.name);
  if (gid > 0 && !union.guildIds.some((x) => toNum(x, 0) === gid)) union.guildIds.push(gid);
  if (!union.leaderId) {
    union.leaderId = toNum(guild.leaderId || player.id, 0);
    union.leaderName = guild.leaderName || player.name || `玩家${union.leaderId}`;
  }
  if (!union.createdAt) union.createdAt = nowSec(ctx);
  const day = todayKey(nowSec(ctx) * 1000);
  if (union.mailDay !== day) {
    union.mailDay = day;
    union.mailCount = 0;
  }
  if (union.donateDay !== day) {
    union.donateDay = day;
    union.donate = 0;
  }
  return { union, guild, ucfg };
}

export function ensureAidWeekBucket(statsMap, scopeId, ms) {
  const key = String(scopeId);
  if (!statsMap[key] || typeof statsMap[key] !== "object") {
    statsMap[key] = { week: weekKey(ms), members: {} };
  }
  const wk = weekKey(ms);
  if (statsMap[key].week !== wk) {
    statsMap[key].week = wk;
    if (statsMap[key].members && typeof statsMap[key].members === "object") {
      for (const m of Object.values(statsMap[key].members)) {
        if (m && typeof m === "object") m.weekVal = 0;
      }
    }
  }
  if (!statsMap[key].members || typeof statsMap[key].members !== "object") {
    statsMap[key].members = {};
  }
  return statsMap[key].members;
}
