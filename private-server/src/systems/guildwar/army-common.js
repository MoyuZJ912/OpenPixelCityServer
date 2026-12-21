// Guild / Army extended protocol shared helpers.
// Reads __xk_social_system__ (xkSocialDb.guilds) strictly READ-ONLY;
// all writes go to player.state.guildwar.army and __xk_army_ext_system__ (armyExtDb).
import {
  asInt,
  clampInt,
  getBucket,
  loadGlobalDb,
  nowMs,
  nowSec,
  parseGoodsStr,
  readConfig,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  toInt64Str,
  toNum,
  todayKey,
  weekKey,
} from "../ext-helpers.js";

export const ARMY_SYS_UID = "__xk_army_ext_system__";
export const ARMY_DB_FIELD = "armyExtDb";
export const SOCIAL_SYS_UID = "__xk_social_system__";
export const SOCIAL_DB_FIELD = "xkSocialDb";
export const ARMY_PATH = "systems/guildwar/army.js";

export function readSocialDb(store) {
  const acc = store?.getAccount?.(SOCIAL_SYS_UID);
  const db = acc?.[SOCIAL_DB_FIELD];
  return db && typeof db === "object" && !Array.isArray(db) ? db : null;
}

export function toEpochSec(v, fallback = 0) {
  const n = toNum(v, fallback);
  if (!Number.isFinite(n) || n <= 0) return Math.max(0, Math.trunc(fallback) || 0);
  // storage timestamps (createdAt / lastLoginAt) are in milliseconds
  return n >= 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

export function snapshotBrief(store, socialDb, playerId, fallback = {}) {
  const pid = toNum(playerId);
  const p = pid > 0 ? store?.getPlayer?.(pid) || null : null;
  const snap = pid > 0 ? socialDb?.players?.[String(pid)] || null : null;
  if (p) {
    const b = safePlayerBrief(p);
    return {
      id: b.id,
      name: b.name,
      sex: b.sex,
      level: b.level,
      fc: b.fc,
      guildId: b.guildId,
      lastLogin: toEpochSec(p.lastLoginAt ?? snap?.lastLogin ?? snap?.lastLoginAt ?? fallback.lastLogin, 0),
      player: p,
    };
  }
  const rawName = snap?.name ?? snap?.n2a3me ?? fallback.name;
  const name = typeof rawName === "string" && rawName ? rawName : `玩家${pid}`;
  const sex = clampInt(snap?.sex ?? snap?.s2e3x ?? fallback.sex ?? 1, 0, 255);
  const level = clampInt(snap?.level ?? snap?.l2e3vel ?? fallback.level ?? 1, 1, 65535);
  const fc = Math.max(0, toNum(snap?.fc ?? snap?.f2c ?? fallback.fc, Math.max(1000, level * 1000)));
  const guildId = Math.max(0, toNum(snap?.guildId ?? fallback.guildId, 0));
  const lastLogin = toEpochSec(snap?.lastLogin ?? snap?.lastLoginAt ?? fallback.lastLogin, 0);
  return { id: pid, name, sex, level, fc, guildId, lastLogin, player: null };
}

export function readGuildOfPlayer(store, player) {
  const brief = safePlayerBrief(player);
  const socialDb = readSocialDb(store);
  if (!socialDb || !socialDb.guilds || typeof socialDb.guilds !== "object") {
    return { guild: null, member: null, socialDb };
  }
  const gid = brief.guildId;
  if (gid > 0 && socialDb.guilds[String(gid)]) {
    const guild = socialDb.guilds[String(gid)];
    const member = Array.isArray(guild.members)
      ? guild.members.find((m) => m && typeof m === "object" && toNum(m.playerId) === brief.id) || null
      : null;
    if (member) return { guild, member, socialDb };
  }
  for (const guild of Object.values(socialDb.guilds)) {
    if (!guild || typeof guild !== "object" || !Array.isArray(guild.members)) continue;
    const member = guild.members.find((m) => m && typeof m === "object" && toNum(m.playerId) === brief.id);
    if (member) return { guild, member, socialDb };
  }
  return { guild: null, member: null, socialDb };
}

export function syncGuildMembershipSnapshot(pa, guild, ctx, opts = {}) {
  if (!pa || typeof pa !== "object") return false;
  const curGid = guild ? toNum(guild.id) : 0;
  const prevGid = toNum(pa.lastKnownGuildId, 0);
  if (curGid > 0) {
    pa.lastKnownGuildId = curGid;
    return false;
  }
  if (prevGid > 0) {
    const socialDb = readSocialDb(ctx?.store);
    const guildStillExists = Boolean(socialDb?.guilds && socialDb.guilds[String(prevGid)]);
    const leaveType = opts.leaveType || (guildStillExists ? 1 : 2);
    const leaveSec = nowSec(ctx);
    pa.lastLeaveSec = leaveSec;
    pa.lastLeaveType = leaveType;
    pa.lastKnownGuildId = 0;
    if (!opts.skipPush && ctx?.player) {
      pushGuildLeaveNotification(ctx?.hub, toNum(ctx.player.id), leaveSec, leaveType);
    }
    return true;
  }
  return false;
}

export function notifyPlayer(hubOrCtx, playerId, id, obj) {
  const hub = hubOrCtx?.hub || hubOrCtx;
  const pid = toNum(playerId);
  if (!pid || !hub || typeof hub.sendToPlayer !== "function") return 0;
  try { return hub.sendToPlayer(pid, id, obj || {}) || 0; } catch { return 0; }
}

export function notifyGuild(hubOrCtx, guildId, id, obj, opts = {}) {
  const hub = hubOrCtx?.hub || hubOrCtx;
  const gid = toNum(guildId);
  if (!gid || !hub || typeof hub.sendToGuild !== "function") return 0;
  try { return hub.sendToGuild(gid, id, obj || {}, opts) || 0; } catch { return 0; }
}

export function notifyAll(hubOrCtx, id, obj, opts = {}) {
  const hub = hubOrCtx?.hub || hubOrCtx;
  if (!hub || typeof hub.broadcast !== "function") return 0;
  try { return hub.broadcast(id, obj || {}, opts) || 0; } catch { return 0; }
}

export function pushGuildLeaveNotification(hub, playerId, timeSec = Math.floor(Date.now() / 1000), leaveType = 1) {
  return notifyPlayer(hub, playerId, 15369, {
    t2i3me: Math.max(0, asInt(timeSec, 0)),
    t2y3pe: clampInt(leaveType, 1, 127),
  });
}

export function buildScaledEngineHeroes(player, targetFc, config) {
  const rawList = Array.isArray(player?.state?.core?.heroes?.list)
    ? player.state.core.heroes.list.filter((h) => h && typeof h === "object").slice(0, 6)
    : [];
  const safeTarget = Math.max(100, Math.round(toNum(targetFc, 1000)));
  if (rawList.length > 0) {
    const rawSum = rawList.reduce((s, h) => s + Math.max(0, toNum(h.f2c, 0)), 0);
    const scale = rawSum > 0 && safeTarget > rawSum ? safeTarget / rawSum : 1;
    const evenShare = Math.max(100, Math.round(safeTarget / rawList.length));
    return rawList.map((h, i) => ({
      ...h,
      i2d: Math.max(1, asInt(h.i2d, i + 1)),
      b2a3se_id: asInt(h.b2a3se_id, 202020),
      l2e3vel: Math.max(1, asInt(h.l2e3vel ?? h.l2e3v, 1)),
      s2t3ar: Math.max(1, asInt(h.s2t3ar, 1)),
      f2c: rawSum > 0 ? Math.max(100, Math.round(Math.max(100, toNum(h.f2c, evenShare)) * scale)) : evenShare,
    }));
  }
  const lv = clampInt(player?.level ?? 1, 1, 32767);
  const pool = [202020, 102010, 101010, 203010, 301010];
  const eachFc = Math.max(100, Math.round(safeTarget / pool.length));
  return pool.map((bid, i) => ({
    i2d: i + 1,
    b2a3se_id: bid,
    s2t3age: 0,
    l2e3vel: lv,
    s2t3ar: 3 + (i % 2),
    r2e3alm: (i % 4) + 1,
    c2a3reer: (i % 4) + 1,
    f2c: eachFc,
  }));
}

export function checkOnlineGuildDepartures(store, hub, sec = Math.floor(Date.now() / 1000)) {
  if (!store || !hub || typeof hub.onlinePlayerIds !== "function") return 0;
  let pushed = 0;
  const ids = hub.onlinePlayerIds();
  for (const pid of ids) {
    const p = store.getPlayer?.(pid);
    if (!p) continue;
    const pa = p?.state?.guildwar?.army;
    if (!pa || typeof pa !== "object") continue;
    const { guild } = readGuildOfPlayer(store, p);
    const curGid = guild ? toNum(guild.id) : 0;
    const prevGid = toNum(pa.lastKnownGuildId, 0);
    if (curGid > 0) {
      if (prevGid !== curGid) {
        pa.lastKnownGuildId = curGid;
        store.savePlayer(p);
      }
      continue;
    }
    if (prevGid > 0) {
      const socialDb = readSocialDb(store);
      const guildStillExists = Boolean(socialDb?.guilds && socialDb.guilds[String(prevGid)]);
      const leaveType = guildStillExists ? 1 : 2;
      pa.lastLeaveSec = Math.max(0, asInt(sec, 0));
      pa.lastLeaveType = leaveType;
      pa.lastKnownGuildId = 0;
      store.savePlayer(p);
      pushed += pushGuildLeaveNotification(hub, pid, pa.lastLeaveSec, leaveType);
    }
  }
  return pushed;
}

export function readGuildMembers(store, guild, socialDb) {
  if (!guild || !Array.isArray(guild.members)) return [];
  const out = [];
  for (const m of guild.members) {
    if (!m || typeof m !== "object") continue;
    const pid = toNum(m.playerId);
    if (!pid) continue;
    const brief = snapshotBrief(store, socialDb, pid, { lastLogin: m.joinTime });
    out.push({
      playerId: pid,
      name: brief.name,
      sex: brief.sex,
      level: brief.level,
      fc: brief.fc,
      post: clampInt(m.post, 0, 255),
      joinTime: toEpochSec(m.joinTime, 0),
      value: Math.max(0, asInt(m.value, 0)),
      dailyValue: Math.max(0, asInt(m.dailyValue, 0)),
      weekVal: Math.max(0, asInt(m.weekVal, 0)),
      donateTimes: Math.max(0, asInt(m.donateTimes, 0)),
      donateSec: toEpochSec(m.donateSec, 0),
      lastLogin: brief.lastLogin || toEpochSec(m.joinTime, 0),
      player: brief.player,
    });
  }
  return out;
}

export function playerShow(player, keyType = "int16", valType = "string") {
  const b = safePlayerBrief(player);
  const kField = keyType === "int8" ? "k2e3y" : "k2e3y";
  const entries = [
    { [kField]: 1, v2a3l: valType === "uint32" ? b.sex : String(b.sex) },
    { [kField]: 2, v2a3l: valType === "uint32" ? b.level : String(b.level) },
  ];
  return entries;
}

export function loadArmyDb(store) {
  const res = loadGlobalDb(store, ARMY_SYS_UID, ARMY_DB_FIELD, () => ({
    version: 1,
    guilds: {},
    bossSeason: {
      day: "",
      week: "",
      seasonId: 1,
      guilds: {},
      players: {},
      nextReplayId: 1,
      nextRecordId: 1,
    },
    escort: {
      day: "",
      stage: 1,
      startSec: 0,
      lastTickSec: 0,
      guilds: {},
      events: [],
      nextEventId: 1,
    },
    gwarCity: {
      day: "",
      points: {},
      players: {},
      atkLogs: [],
      defLogs: [],
      cities: {},
      nextRecordId: 1,
    },
  }));
  const db = res.db;
  if (!db.guilds || typeof db.guilds !== "object") db.guilds = {};
  if (!db.bossSeason || typeof db.bossSeason !== "object") {
    db.bossSeason = {
      day: "",
      week: "",
      seasonId: 1,
      guilds: {},
      players: {},
      nextReplayId: 1,
      nextRecordId: 1,
    };
  }
  if (!db.bossSeason.guilds || typeof db.bossSeason.guilds !== "object") db.bossSeason.guilds = {};
  if (!db.bossSeason.players || typeof db.bossSeason.players !== "object") db.bossSeason.players = {};
  db.bossSeason.seasonId = Math.max(1, asInt(db.bossSeason.seasonId, 1));
  db.bossSeason.nextReplayId = Math.max(1, asInt(db.bossSeason.nextReplayId, 1));
  db.bossSeason.nextRecordId = Math.max(1, asInt(db.bossSeason.nextRecordId, 1));
  if (!db.escort || typeof db.escort !== "object") {
    db.escort = { day: "", stage: 1, startSec: 0, lastTickSec: 0, guilds: {}, events: [], nextEventId: 1 };
  }
  if (!db.escort.guilds || typeof db.escort.guilds !== "object") db.escort.guilds = {};
  if (!Array.isArray(db.escort.events)) db.escort.events = [];
  if (!db.gwarCity || typeof db.gwarCity !== "object") {
    db.gwarCity = { day: "", points: {}, players: {}, atkLogs: [], defLogs: [], cities: {}, nextRecordId: 1 };
  }
  if (!db.gwarCity.points || typeof db.gwarCity.points !== "object") db.gwarCity.points = {};
  if (!db.gwarCity.players || typeof db.gwarCity.players !== "object") db.gwarCity.players = {};
  if (!Array.isArray(db.gwarCity.atkLogs)) db.gwarCity.atkLogs = [];
  if (!Array.isArray(db.gwarCity.defLogs)) db.gwarCity.defLogs = [];
  if (!db.gwarCity.cities || typeof db.gwarCity.cities !== "object") db.gwarCity.cities = {};
  db.escort.nextEventId = Math.max(1, asInt(db.escort.nextEventId, 1));
  db.gwarCity.nextRecordId = Math.max(1, asInt(db.gwarCity.nextRecordId, 1));
  return res;
}

export function dungeonStageMaxHp(stageId) {
  const id = Math.max(1, asInt(stageId, 1));
  return 100000 + (id - 1) * 50000;
}

export function ensureGuildArmy(db, guildId, ctx) {
  const key = String(Math.max(0, toNum(guildId)));
  const day = todayKey(nowMs(ctx));
  const wk = weekKey(nowMs(ctx));
  if (!db.guilds[key] || typeof db.guilds[key] !== "object") {
    db.guilds[key] = {
      day,
      week: wk,
      bargain: null,
      mails: [],
      nextMailId: 1,
      dungeon: {
        day,
        curId: 1,
        hp: dungeonStageMaxHp(1),
        maxHp: dungeonStageMaxHp(1),
        ranks: {},
        stageRanks: {},
        passLog: [],
        stageStartSec: nowSec(ctx),
        firstHit: {},
        pool: {
          day,
          stageId: 1,
          overTime: nowSec(ctx) + 86400,
          slots: [],
          claimedBy: {},
        },
      },
      aid: {
        day,
        requests: [],
        likes: {},
        autoList: {},
      },
      medalClaims: {},
      bossOpenCount: 0,
    };
  }
  const g = db.guilds[key];
  if (!Array.isArray(g.mails)) g.mails = [];
  g.nextMailId = Math.max(g.mails.length + 1, asInt(g.nextMailId, 1));
  if (!g.dungeon || typeof g.dungeon !== "object") {
    g.dungeon = {
      day,
      curId: 1,
      hp: dungeonStageMaxHp(1),
      maxHp: dungeonStageMaxHp(1),
      ranks: {},
      stageRanks: {},
      passLog: [],
      stageStartSec: nowSec(ctx),
      firstHit: {},
      pool: { day, stageId: 1, overTime: nowSec(ctx) + 86400, slots: [], claimedBy: {} },
    };
  }
  if (!g.dungeon.ranks || typeof g.dungeon.ranks !== "object") g.dungeon.ranks = {};
  if (!g.dungeon.stageRanks || typeof g.dungeon.stageRanks !== "object") g.dungeon.stageRanks = {};
  if (!Array.isArray(g.dungeon.passLog)) g.dungeon.passLog = [];
  if (!g.dungeon.firstHit || typeof g.dungeon.firstHit !== "object") g.dungeon.firstHit = {};
  if (!g.dungeon.pool || typeof g.dungeon.pool !== "object") {
    g.dungeon.pool = { day, stageId: asInt(g.dungeon.curId, 1), overTime: nowSec(ctx) + 86400, slots: [], claimedBy: {} };
  }
  if (!Array.isArray(g.dungeon.pool.slots)) g.dungeon.pool.slots = [];
  if (!g.dungeon.pool.claimedBy || typeof g.dungeon.pool.claimedBy !== "object") g.dungeon.pool.claimedBy = {};
  if (!g.aid || typeof g.aid !== "object") g.aid = { day, requests: [], likes: {}, autoList: {} };
  if (!Array.isArray(g.aid.requests)) g.aid.requests = [];
  if (!g.aid.likes || typeof g.aid.likes !== "object") g.aid.likes = {};
  if (!g.aid.autoList || typeof g.aid.autoList !== "object") g.aid.autoList = {};
  if (!g.medalClaims || typeof g.medalClaims !== "object") g.medalClaims = {};

  if (g.day !== day) {
    g.day = day;
    if (g.bargain && g.bargain.day !== day) g.bargain = null;
    if (g.aid.day !== day) {
      g.aid.day = day;
      g.aid.requests = [];
    }
    g.dungeon.day = day;
  }
  if (g.week !== wk) {
    g.week = wk;
    // Weekly medal (id=3) resets on Monday.
    for (const pid of Object.keys(g.medalClaims)) {
      if (Array.isArray(g.medalClaims[pid])) {
        g.medalClaims[pid] = g.medalClaims[pid].filter((id) => {
          const lvCfg = readConfig(ctx?.config, "g4u5ild_medal_cfg")?.[3]?.[id];
          return toNum(lvCfg?.m2e3dal_id) !== 3;
        });
      }
    }
  }
  return g;
}

export function ensurePlayerArmy(player, ctx) {
  const day = todayKey(nowMs(ctx));
  const wk = weekKey(nowMs(ctx));
  const pa = getBucket(player, "guildwar", "army", () => ({
    day,
    week: wk,
    lastTouchSec: 0,
    lastKnownGuildId: 0,
    lastLeaveSec: 0,
    lastLeaveType: 0,
    mailAckCount: 0,
    salaryTasks: {},
    dailyMailSent: 0,
    sacBoxClaimed: [],
    guildLevClaimed: [],
    bossSeason: {
      day,
      week: wk,
      score: 0,
      dailyChallenge: 0,
      stageChallenge: 0,
      dailyHurt: 0,
      stageHurt: 0,
      maxHurt: 0,
      dailySnatch: 0,
      stageSnatch: 0,
      snatchUsed: 0,
      snatchBuy: 0,
      claimedDailyTasks: [],
      claimedStageTasks: [],
      claimedHurtTargets: [],
      lastBossBattle: null,
      lastSnatchBattle: null,
      snatchLogs: [],
      challengeLogs: [],
    },
    dungeon: {
      day,
      usedTimes: 0,
      buyTimes: 0,
      claimedRewards: [],
      totalHurt: 0,
    },
    tech: {
      day,
      buildTimes: 0,
      nextEquipId: 1,
      items: {
        1: { step: 0, culture: 0, eqm: null, bag: [], floors: {} },
        2: { step: 0, culture: 0, eqm: null, bag: [], floors: {} },
        3: { step: 0, culture: 0, eqm: null, bag: [], floors: {} },
        4: { step: 0, culture: 0, eqm: null, bag: [], floors: {} },
      },
    },
    medalClaims: [],
    jade: {
      1: {},
      2: {},
      3: {},
      4: {},
    },
    escort: {
      day,
      items: {},
      dmg: 0,
    },
    aid: {
      day,
      slots: [],
      helpTimes: 0,
      usedByType: {},
      likesStatus: 0,
      logs: [],
    },
    gwarCity: {
      day,
      score: 0,
      kills: 0,
      moves: 0,
      claimedTasks: [],
      lastMoveSec: 0,
      lastBattleSec: 0,
    },
  }));

  if (!pa.salaryTasks || typeof pa.salaryTasks !== "object") pa.salaryTasks = {};
  if (!Array.isArray(pa.sacBoxClaimed)) pa.sacBoxClaimed = [];
  if (!Array.isArray(pa.guildLevClaimed)) pa.guildLevClaimed = [];
  if (!pa.dungeon || typeof pa.dungeon !== "object") {
    pa.dungeon = { day, usedTimes: 0, buyTimes: 0, claimedRewards: [], totalHurt: 0 };
  }
  if (!Array.isArray(pa.dungeon.claimedRewards)) pa.dungeon.claimedRewards = [];
  if (!pa.tech || typeof pa.tech !== "object") {
    pa.tech = { day, buildTimes: 0, nextEquipId: 1, items: {} };
  }
  if (!pa.tech.items || typeof pa.tech.items !== "object") pa.tech.items = {};
  for (let k = 1; k <= 4; k++) {
    if (!pa.tech.items[k] || typeof pa.tech.items[k] !== "object") {
      pa.tech.items[k] = { step: 0, culture: 0, eqm: null, bag: [], floors: {} };
    }
    if (!Array.isArray(pa.tech.items[k].bag)) pa.tech.items[k].bag = [];
    if (!pa.tech.items[k].floors || typeof pa.tech.items[k].floors !== "object") pa.tech.items[k].floors = {};
  }
  pa.tech.nextEquipId = Math.max(1, asInt(pa.tech.nextEquipId, 1));
  if (!Array.isArray(pa.medalClaims)) pa.medalClaims = [];
  if (!pa.jade || typeof pa.jade !== "object") pa.jade = {};
  for (let j = 1; j <= 4; j++) {
    if (!pa.jade[j] || typeof pa.jade[j] !== "object") pa.jade[j] = {};
  }
  if (!pa.escort || typeof pa.escort !== "object") pa.escort = { day, items: {}, dmg: 0 };
  if (!pa.escort.items || typeof pa.escort.items !== "object") pa.escort.items = {};
  if (!pa.aid || typeof pa.aid !== "object") {
    pa.aid = { day, slots: [], helpTimes: 0, usedByType: {}, likesStatus: 0, logs: [] };
  }
  if (!Array.isArray(pa.aid.slots)) pa.aid.slots = [];
  if (!pa.aid.usedByType || typeof pa.aid.usedByType !== "object") pa.aid.usedByType = {};
  if (!Array.isArray(pa.aid.logs)) pa.aid.logs = [];
  if (!pa.gwarCity || typeof pa.gwarCity !== "object") {
    pa.gwarCity = { day, score: 0, kills: 0, moves: 0, claimedTasks: [], lastMoveSec: 0, lastBattleSec: 0 };
  }
  if (!Array.isArray(pa.gwarCity.claimedTasks)) pa.gwarCity.claimedTasks = [];
  if (!pa.bossSeason || typeof pa.bossSeason !== "object") {
    pa.bossSeason = {
      day,
      week: wk,
      score: 0,
      dailyChallenge: 0,
      stageChallenge: 0,
      dailyHurt: 0,
      stageHurt: 0,
      maxHurt: 0,
      dailySnatch: 0,
      stageSnatch: 0,
      snatchUsed: 0,
      snatchBuy: 0,
      claimedDailyTasks: [],
      claimedStageTasks: [],
      claimedHurtTargets: [],
      lastBossBattle: null,
      lastSnatchBattle: null,
      snatchLogs: [],
      challengeLogs: [],
    };
  }
  if (!Array.isArray(pa.bossSeason.claimedDailyTasks)) pa.bossSeason.claimedDailyTasks = [];
  if (!Array.isArray(pa.bossSeason.claimedStageTasks)) pa.bossSeason.claimedStageTasks = [];
  if (!Array.isArray(pa.bossSeason.claimedHurtTargets)) pa.bossSeason.claimedHurtTargets = [];
  if (!Array.isArray(pa.bossSeason.snatchLogs)) pa.bossSeason.snatchLogs = [];
  if (!Array.isArray(pa.bossSeason.challengeLogs)) pa.bossSeason.challengeLogs = [];

  // Daily resets
  if (pa.day !== day) {
    pa.day = day;
    pa.dailyMailSent = 0;
    pa.sacBoxClaimed = [];
    pa.salaryTasks = { 1: 1 };
  }
  if (pa.bossSeason.day !== day) {
    pa.bossSeason.day = day;
    pa.bossSeason.dailyChallenge = 0;
    pa.bossSeason.dailyHurt = 0;
    pa.bossSeason.dailySnatch = 0;
    pa.bossSeason.snatchUsed = 0;
    pa.bossSeason.snatchBuy = 0;
    pa.bossSeason.claimedDailyTasks = [];
  }
  if (pa.bossSeason.week !== wk) {
    pa.bossSeason.week = wk;
    pa.bossSeason.score = 0;
    pa.bossSeason.stageChallenge = 0;
    pa.bossSeason.stageHurt = 0;
    pa.bossSeason.stageSnatch = 0;
    pa.bossSeason.claimedStageTasks = [];
    pa.bossSeason.claimedHurtTargets = [];
  }
  if (pa.dungeon.day !== day) {
    pa.dungeon.day = day;
    pa.dungeon.usedTimes = 0;
    pa.dungeon.buyTimes = 0;
  }
  if (pa.tech.day !== day) {
    pa.tech.day = day;
    pa.tech.buildTimes = 0;
  }
  if (pa.escort.day !== day) {
    pa.escort.day = day;
    pa.escort.items = { 1: 10, 2: 10, 3: 3, 4: 3 };
    pa.escort.dmg = 0;
  }
  if (pa.aid.day !== day) {
    pa.aid.day = day;
    pa.aid.helpTimes = 0;
    pa.aid.usedByType = {};
    pa.aid.likesStatus = 0;
    for (const s of pa.aid.slots) {
      if (s && typeof s === "object") s.times = 0;
    }
  }
  if (pa.gwarCity.day !== day) {
    pa.gwarCity.day = day;
    pa.gwarCity.score = 0;
    pa.gwarCity.kills = 0;
    pa.gwarCity.moves = 0;
    pa.gwarCity.claimedTasks = [];
  }
  if (pa.week !== wk) {
    pa.week = wk;
    pa.medalClaims = pa.medalClaims.filter((id) => {
      const lvCfg = readConfig(ctx?.config, "g4u5ild_medal_cfg")?.[3]?.[id];
      return toNum(lvCfg?.m2e3dal_id) !== 3;
    });
  }
  return pa;
}

export function guildConst(config, key, fallback = 0) {
  const tbl = readConfig(config, "g4u5ild_cfg")?.[1];
  if (!tbl || typeof tbl !== "object") return fallback;
  for (const row of Object.values(tbl)) {
    if (row && row.k2e3y === key) {
      return row.v2a3l !== undefined ? row.v2a3l : fallback;
    }
  }
  return fallback;
}

export function bumpSalaryTask(pa, taskId, delta = 1) {
  const k = String(taskId);
  pa.salaryTasks[k] = Math.max(0, asInt(pa.salaryTasks[k], 0) + asInt(delta, 1));
  return pa.salaryTasks[k];
}

export function rewardListFromStr(str) {
  return parseGoodsStr(str);
}

export function persistBoth(ctx, acc) {
  savePlayer(ctx);
  if (acc) saveGlobalDb(ctx.store, acc);
}

export {
  asInt,
  clampInt,
  nowMs,
  nowSec,
  readConfig,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  toInt64Str,
  toNum,
  todayKey,
  weekKey,
};
