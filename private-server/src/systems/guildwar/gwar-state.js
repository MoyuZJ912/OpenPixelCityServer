// 公会战 / 公会竞技场 / 公会Boss 状态与配置工具
//
// 持久化策略：
//   - 玩家个人状态：player.state.guildwar.gwar（通过 getBucket + savePlayer）
//   - 跨玩家共享状态：__xk_guildwar_system__ 的 guildwarDb 字段（通过 loadGlobalDb + saveGlobalDb）
//   - 只读访问 __xk_social_system__ 的 xkSocialDb.guilds / xkSocialDb.players（绝不修改社交 DB）
import {
  toNum,
  clampInt,
  toInt64Str,
  nowMs,
  nowSec,
  todayKey,
  weekKey,
  dayNumber,
  getBucket,
  loadGlobalDb,
  readConfig,
  parseGoodsStr,
  safePlayerBrief,
} from "../ext-helpers.js";
import { simulateBattle } from "../battle/engine.js";

export const GW_SYS_UID = "__xk_guildwar_system__";
export const GW_DB_FIELD = "guildwarDb";
const SOCIAL_SYS_UID = "__xk_social_system__";
const SOCIAL_DB_FIELD = "xkSocialDb";
const SERVER_ID = 1;
const DAY_SEC = 86400;
const DEFAULT_HERO_IDS = [101010, 102010, 102020, 103010, 103020, 104010];
const RIVAL_GUILDS = [
  { id: 910001, name: "星辉远征军", flagId: 1, serverId: 1, baseFc: 18000, baseScore: 320000, star: 420 },
  { id: 910002, name: "绯焰守望者", flagId: 2, serverId: 1, baseFc: 15500, baseScore: 260000, star: 340 },
  { id: 910003, name: "苍穹黎明", flagId: 3, serverId: 1, baseFc: 13200, baseScore: 210000, star: 280 },
  { id: 910004, name: "永夜蔷薇", flagId: 4, serverId: 1, baseFc: 11800, baseScore: 175000, star: 220 },
  { id: 910005, name: "铁壁之誓", flagId: 5, serverId: 1, baseFc: 10500, baseScore: 140000, star: 160 },
  { id: 910006, name: "霜语骑士团", flagId: 6, serverId: 1, baseFc: 9600, baseScore: 115000, star: 120 },
  { id: 910007, name: "赤霄联盟", flagId: 7, serverId: 1, baseFc: 8800, baseScore: 95000, star: 80 },
  { id: 910008, name: "晨曦旅团", flagId: 8, serverId: 1, baseFc: 8000, baseScore: 72000, star: 40 },
];
const NPC_NAMES = [
  "艾莉丝", "凯尔", "米拉", "罗兰", "塞西莉亚", "加雷斯", "莉娅", "奥古斯都",
  "维多利亚", "莱恩", "伊芙", "巴尔德", "苏菲亚", "马库斯", "希露薇", "赫克托",
];

// ---------- 配置读取 ----------

export function getRaceCfg(config) {
  return readConfig(config, "g4u5ild_race_cfg") || {};
}

export function getRaceConst(config, key, fallback) {
  const c = getRaceCfg(config)?.["1"];
  if (c && c[key] && c[key].v2a3l !== undefined) return c[key].v2a3l;
  return fallback;
}

export function getRacePointMap(config) {
  return getRaceCfg(config)?.["2"] || {};
}

export function getRacePointCfg(config, pointId) {
  const map = getRacePointMap(config);
  return map[String(pointId)] || map[pointId] || null;
}

export function getRaceDanMap(config) {
  return getRaceCfg(config)?.["3"] || {};
}

export function getRaceDanCfg(config, step) {
  const map = getRaceDanMap(config);
  return map[String(step)] || map[step] || map["1"] || {
    s2t3ep: clampInt(step, 1, 15),
    m2i3n_star: 0,
    m2a3x_star: 300,
    w2i3n_award: "{23,1000},{2,600000}",
    f2a3il_award: "{23,700},{2,400000}",
    d2r3aw_award: "{23,800},{2,500000}",
    f2i3rst_award: "",
    f2i3nish_award: "{20140101,240},{23,3200}",
  };
}

export function resolveValidDanStep(config, rawStep) {
  const map = getRaceDanMap(config);
  const s = clampInt(rawStep, 1, 15);
  if (map && typeof map === "object") {
    const keys = Object.keys(map).map((k) => toNum(k, 0)).filter((k) => k >= 1 && k <= 15).sort((a, b) => a - b);
    if (keys.length > 0) {
      if (map[String(s)] || map[s]) return s;
      return keys[0];
    }
  }
  return s;
}

export function stepForStar(config, star) {
  const s = Math.max(0, toNum(star, 0));
  const map = getRaceDanMap(config);
  let matched = 1;
  const rows = Object.values(map).sort((a, b) => toNum(a.s2t3ep) - toNum(b.s2t3ep));
  for (const r of rows) {
    const st = toNum(r.s2t3ep, 1);
    const min = toNum(r.m2i3n_star, 0);
    const max = toNum(r.m2a3x_star, 9999999);
    if (s >= min && s <= max) return resolveValidDanStep(config, st);
    if (s >= min) matched = st;
  }
  return resolveValidDanStep(config, matched);
}

export function getArenaCfg(config) {
  return readConfig(config, "g4u5ild_arena_cfg") || {};
}

export function getArenaConst(config, key, fallback) {
  const c = getArenaCfg(config)?.["1"];
  if (c && c[key] && c[key].v2a3l !== undefined) return toNum(c[key].v2a3l, fallback);
  return fallback;
}

export function getBossCfg(config) {
  return readConfig(config, "g4u5ild_boss_new_cfg") || {};
}

export function getBossConst(config, key, fallback) {
  const rows = getBossCfg(config)?.["1"];
  if (rows && typeof rows === "object") {
    for (const row of Object.values(rows)) {
      if (row && row.k2e3y === key) return toNum(row.v2a3lue, fallback);
    }
  }
  return fallback;
}

export function getBossRewardCfg(config, id) {
  const rows = getBossCfg(config)?.["2"];
  if (!rows) return null;
  return rows[String(id)] || rows[id] || null;
}

export function getBossNameCfg(config, bossId) {
  const rows = getBossCfg(config)?.["4"];
  if (!rows) return null;
  return rows[String(bossId)] || rows[bossId] || null;
}

export function parseRaceGoods(raw) {
  if (!raw) return [];
  const s = typeof raw === "string" ? raw.replace(/^\[|\]$/g, "") : raw;
  return parseGoodsStr(s);
}

export function validHeroIds(config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["2"];
  if (tbl && typeof tbl === "object") {
    const keys = Object.keys(tbl).map((k) => toNum(k, 0)).filter((n) => n > 0);
    if (keys.length >= 6) return keys.slice(0, 24);
  }
  return DEFAULT_HERO_IDS;
}

function resolveHeroBaseId(config, rawId, fallbackIds, idx) {
  const bid = toNum(rawId, 0);
  const fallback = fallbackIds[idx % fallbackIds.length] || DEFAULT_HERO_IDS[idx % DEFAULT_HERO_IDS.length];
  if (bid <= 0) return fallback;
  const tbl = readConfig(config, "h4e5ro_cfg")?.["2"];
  if (tbl && typeof tbl === "object" && Object.keys(tbl).length > 0) {
    if (!tbl[String(bid)] && !tbl[bid]) return fallback;
  }
  return bid;
}

function safeGetPlayer(store, pid) {
  if (!pid || !store || typeof store.getPlayer !== "function") return null;
  try {
    const live = store.getPlayer(pid);
    if (!live || typeof live !== "object" || live.deleted === true) return null;
    return live;
  } catch {
    return null;
  }
}

function pickRivalGuild(ownId, offset = 0) {
  const len = RIVAL_GUILDS.length;
  const start = Math.abs(toNum(ownId, 0) + toNum(offset, 0)) % len;
  for (let i = 0; i < len; i++) {
    const cand = RIVAL_GUILDS[(start + i) % len];
    if (cand.id !== ownId) return cand;
  }
  return RIVAL_GUILDS[0];
}

// ---------- 只读社会系统公会 ----------

export function readSocialDb(store) {
  const acc = store?.getAccount ? store.getAccount(SOCIAL_SYS_UID) : null;
  const db = acc && acc[SOCIAL_DB_FIELD] && typeof acc[SOCIAL_DB_FIELD] === "object" && !Array.isArray(acc[SOCIAL_DB_FIELD])
    ? acc[SOCIAL_DB_FIELD]
    : null;
  return {
    guilds: db?.guilds && typeof db.guilds === "object" && !Array.isArray(db.guilds) ? db.guilds : {},
    players: db?.players && typeof db.players === "object" && !Array.isArray(db.players) ? db.players : {},
  };
}

function mapSocialMembers(store, socialDb, rawMembers) {
  if (!Array.isArray(rawMembers)) return [];
  const seen = new Set();
  const out = [];
  for (const m of rawMembers) {
    if (!m || typeof m !== "object") continue;
    const pid = toNum(m.playerId, 0);
    if (pid <= 0 || seen.has(pid)) continue;
    seen.add(pid);
    const snapRaw = socialDb.players?.[String(pid)] || socialDb.players?.[pid];
    const snap = snapRaw && typeof snapRaw === "object" ? snapRaw : null;
    const live = safeGetPlayer(store, pid);
    const name = (typeof live?.name === "string" && live.name)
      || (typeof snap?.name === "string" && snap.name)
      || `成员${pid}`;
    const level = clampInt(live?.level ?? snap?.level ?? 1, 1, 32767);
    const fc = Math.max(1000, toNum(live?.state?.core?.f2c ?? snap?.fc ?? level * 1200, level * 1200));
    const post = clampInt(m.post, 0, 127);
    out.push({
      playerId: pid,
      name,
      level,
      fc,
      post,
      officer: post >= 100 ? 1 : post >= 80 ? 2 : 0,
      serverId: SERVER_ID,
      show: [],
    });
  }
  return out;
}

function normalizeSocialGuild(store, socialDb, g, fallbackId) {
  if (!g || typeof g !== "object") return null;
  const id = toNum(g.id, fallbackId);
  if (id <= 0) return null;
  const mapped = mapSocialMembers(store, socialDb, g.members);
  return {
    id,
    name: typeof g.name === "string" && g.name ? g.name : `公会${id}`,
    flagId: clampInt(g.flagId, 1, 127) || 1,
    level: Math.max(1, toNum(g.level, 1)),
    fc: Math.max(1000, toNum(g.fc, 0) || mapped.reduce((s, m) => s + m.fc, 0) || 1000),
    serverId: SERVER_ID,
    members: mapped,
    isReal: true,
  };
}

export function readPlayerSocialGuild(store, player) {
  const gid = Math.max(0, toNum(player?.state?.social?.guildId, 0));
  if (!gid) return null;
  const socialDb = readSocialDb(store);
  const g = socialDb.guilds[String(gid)] || socialDb.guilds[gid];
  return normalizeSocialGuild(store, socialDb, g, gid);
}

export function listAllSocialGuilds(store) {
  const socialDb = readSocialDb(store);
  const out = [];
  for (const [key, g] of Object.entries(socialDb.guilds)) {
    const normalized = normalizeSocialGuild(store, socialDb, g, toNum(key, 0));
    if (normalized) out.push(normalized);
  }
  return out;
}

// ---------- 英雄与阵容构建 ----------

export function buildPlayerHeroes(player, config) {
  const list = player?.state?.core?.heroes?.list;
  const fallbackIds = validHeroIds(config);
  const validList = Array.isArray(list)
    ? list.filter((h) => h && typeof h === "object").slice(0, 6)
    : [];
  if (validList.length > 0) {
    return validList.map((h, i) => ({
      id: toNum(h.i2d, i + 1) || i + 1,
      baseId: resolveHeroBaseId(config, h.b2a3se_id, fallbackIds, i),
      stage: clampInt(h.s2t3age, 0, 32767),
      level: clampInt(h.l2e3vel, 1, 32767),
      star: clampInt(h.s2t3ar, 1, 127),
      color: clampInt(h.c2o3lor, 1, 127),
      realm: clampInt(h.r2e3alm, 1, 127),
      pos: i + 1,
      fc: Math.max(500, toNum(h.f2c, 1000)),
      fashionId: toNum(h.f2a3shion_id, 0),
      linkId: toNum(h.l2i3nk_id, 0),
      linkWeapon: clampInt(h.l2i3nk_weapon, 0, 127),
      extraAttr: Array.isArray(h.e2x3tra_attr) ? h.e2x3tra_attr : [],
    }));
  }
  const lv = clampInt(player?.level, 1, 32767);
  return fallbackIds.slice(0, 5).map((bid, i) => ({
    id: i + 1,
    baseId: bid,
    stage: 0,
    level: lv,
    star: 3 + (i % 2),
    color: 3,
    realm: (i % 4) + 1,
    pos: i + 1,
    fc: Math.max(500, lv * 600 + i * 120),
    fashionId: 0,
    linkId: 0,
    linkWeapon: 0,
    extraAttr: [],
  }));
}

export function buildNpcHeroes(config, seed = 1, level = 20, baseFc = 1000) {
  const ids = validHeroIds(config);
  const out = [];
  for (let i = 0; i < 5; i++) {
    const baseId = ids[(seed + i) % ids.length];
    out.push({
      id: 5000 + seed * 10 + i,
      baseId,
      stage: Math.min(10, Math.floor(level / 10)),
      level: clampInt(level, 1, 32767),
      star: clampInt(3 + ((seed + i) % 4), 1, 15),
      color: clampInt(3 + ((seed + i) % 3), 1, 6),
      realm: ((seed + i) % 4) + 1,
      pos: i + 1,
      fc: Math.max(400, Math.round((baseFc / 5) * (0.9 + i * 0.05))),
      fashionId: 0,
      linkId: 0,
      linkWeapon: 0,
      extraAttr: [],
    });
  }
  return out;
}

export function playerPowerOf(player, config) {
  const heroes = buildPlayerHeroes(player, config);
  const sum = heroes.reduce((s, h) => s + toNum(h.fc, 0), 0);
  const brief = safePlayerBrief(player);
  return Math.max(sum, brief.fc, 1000);
}

// ---------- 时间窗口 ----------

export function toEngineHeroes(heroes) {
  if (!Array.isArray(heroes)) return [];
  return heroes
    .filter((h) => h && typeof h === "object")
    .slice(0, 6)
    .map((h, i) => ({
      i2d: toNum(h.i2d ?? h.id, i + 1) || i + 1,
      b2a3se_id: toNum(h.b2a3se_id ?? h.baseId, DEFAULT_HERO_IDS[i % DEFAULT_HERO_IDS.length]),
      s2t3age: clampInt(h.s2t3age ?? h.stage, 0, 32767),
      l2e3vel: clampInt(h.l2e3vel ?? h.l2e3v ?? h.level, 1, 32767),
      s2t3ar: clampInt(h.s2t3ar ?? h.star, 1, 127),
      c2o3lor: clampInt(h.c2o3lor ?? h.color, 1, 127),
      r2e3alm: clampInt(h.r2e3alm ?? h.realm, 1, 127),
      p2o3s: clampInt(h.p2o3s ?? h.pos ?? i + 1, 1, 6),
      f2c: Math.max(100, toNum(h.f2c ?? h.fc, 1000)),
      f2a3shion_id: toNum(h.f2a3shion_id ?? h.fashionId, 0),
    }));
}

export function currentSeasonBounds(ctx) {
  const rawNow = nowMs(ctx);
  const now = Number.isFinite(rawNow) && rawNow > 0 ? rawNow : Date.now();
  const d = new Date(now + 8 * 3600 * 1000);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = 周一
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - dow);
  const runDay = Math.max(1, Math.min(7, getBossConst(ctx?.config, "run_day", 5)));
  const startSec = Math.floor((d.getTime() - 8 * 3600 * 1000) / 1000);
  const endSec = startSec + runDay * DAY_SEC;
  const nextStartSec = startSec + 7 * DAY_SEC;
  const seasonOverSec = startSec + 14 * DAY_SEC;
  const dayInWeek = dow + 1;
  const turn = Math.min(runDay, Math.max(1, dayInWeek));
  const rawSec = nowSec(ctx);
  return {
    week: weekKey(now),
    day: todayKey(now),
    dayNum: dayNumber(now),
    seasonNum: Math.max(1, Math.floor((startSec - 1682870400) / (14 * DAY_SEC)) + 1),
    turn,
    startSec,
    endSec,
    nextStartSec,
    seasonOverSec,
    sec: Number.isFinite(rawSec) && rawSec > 0 ? rawSec : Math.floor(now / 1000),
  };
}

// ---------- 数据库与玩家桶 ----------

function freshDb() {
  return {
    version: 1,
    nextReplayId: 10001,
    boss: {
      week: "",
      bossId: 1,
      guilds: {},
      matchLogs: [],
    },
    war: {
      week: "",
      season: 1,
      turn: 1,
      guilds: {},
    },
    arena: {
      week: "",
      bracketVersion: 2,
      stage: 3,
      status: 1, // 1=竞猜中, 2=战斗中
      guildPos: {}, // guildKey -> { [playerId]: pos }
      guessPool: {}, // `${stage}_${room}_${guildId}` -> totalCoins
      matches: [],
    },
  };
}

export function loadGwDb(store) {
  const { acc, db } = loadGlobalDb(store, GW_SYS_UID, GW_DB_FIELD, freshDb);
  if (!Number.isInteger(db.nextReplayId) || db.nextReplayId < 1) db.nextReplayId = 10001;
  if (!db.boss || typeof db.boss !== "object" || Array.isArray(db.boss)) db.boss = { week: "", bossId: 1, guilds: {}, matchLogs: [] };
  if (!db.boss.guilds || typeof db.boss.guilds !== "object" || Array.isArray(db.boss.guilds)) db.boss.guilds = {};
  if (!Array.isArray(db.boss.matchLogs)) db.boss.matchLogs = [];
  if (!db.war || typeof db.war !== "object" || Array.isArray(db.war)) db.war = { week: "", season: 1, turn: 1, guilds: {} };
  if (!db.war.guilds || typeof db.war.guilds !== "object" || Array.isArray(db.war.guilds)) db.war.guilds = {};
  if (!db.arena || typeof db.arena !== "object" || Array.isArray(db.arena)) db.arena = { week: "", bracketVersion: 2, stage: 3, status: 1, guildPos: {}, guessPool: {}, matches: [] };
  if (!db.arena.guildPos || typeof db.arena.guildPos !== "object" || Array.isArray(db.arena.guildPos)) db.arena.guildPos = {};
  if (!db.arena.guessPool || typeof db.arena.guessPool !== "object" || Array.isArray(db.arena.guessPool)) db.arena.guessPool = {};
  if (!Array.isArray(db.arena.matches)) db.arena.matches = [];
  return { acc, db };
}

export function allocReplayId(db) {
  const id = db.nextReplayId;
  db.nextReplayId = id + 1;
  return id;
}

export function getPlayerGwState(ctx, db) {
  const bounds = currentSeasonBounds(ctx);
  const maxAtk = toNum(getRaceConst(ctx.config, "a2t3k_count", 3), 3);
  const maxTry = toNum(getRaceConst(ctx.config, "t2r3y_count", 3), 3);
  const guessInit = getArenaConst(ctx.config, "g2u3ess_init_num", 100);
  const st = getBucket(ctx.player, "guildwar", "gwar", () => ({
    boss: {
      dayKey: bounds.day,
      weekKey: bounds.week,
      times: 0,
      hits: [],
      myScore: 0,
      isWindows: 0,
      claimedAwardIds: [],
      logs: [],
    },
    war: {
      season: bounds.seasonNum,
      turn: bounds.turn,
      dayKey: bounds.day,
      atkCount: maxAtk,
      tryCount: maxTry,
      claimedSteps: [],
      claimedTurnKeys: [],
      pendingTry: null,
      lastBattle: null,
    },
    arena: {
      weekKey: bounds.week,
      guessCoin: Math.max(1000, guessInit),
      bets: {}, // `${stage}_${room}` -> { guildId, num, stage, room, rate }
      history: [],
    },
  }));

  if (!st.boss || typeof st.boss !== "object") st.boss = {};
  if (st.boss.weekKey !== bounds.week) {
    st.boss.weekKey = bounds.week;
    st.boss.hits = [];
    st.boss.myScore = 0;
    st.boss.isWindows = 0;
    st.boss.claimedAwardIds = [];
    st.boss.logs = [];
  }
  if (st.boss.dayKey !== bounds.day) {
    st.boss.dayKey = bounds.day;
    st.boss.times = 0;
  }
  if (!Array.isArray(st.boss.hits)) st.boss.hits = [];
  if (!Array.isArray(st.boss.claimedAwardIds)) st.boss.claimedAwardIds = [];
  if (!Array.isArray(st.boss.logs)) st.boss.logs = [];
  st.boss.times = Math.max(0, toNum(st.boss.times, 0));
  st.boss.myScore = Math.max(0, toNum(st.boss.myScore, 0));
  st.boss.isWindows = clampInt(st.boss.isWindows, 0, 1);

  if (!st.war || typeof st.war !== "object") st.war = {};
  if (!Array.isArray(st.war.claimedSteps)) st.war.claimedSteps = [];
  if (!Array.isArray(st.war.claimedTurnKeys)) st.war.claimedTurnKeys = [];
  if (st.war.season !== bounds.seasonNum) {
    st.war.season = bounds.seasonNum;
    st.war.claimedSteps = [];
    st.war.claimedTurnKeys = [];
  }
  if (st.war.dayKey !== bounds.day || st.war.turn !== bounds.turn) {
    st.war.dayKey = bounds.day;
    st.war.turn = bounds.turn;
    st.war.atkCount = maxAtk;
    st.war.tryCount = maxTry;
    st.war.pendingTry = null;
  }
  st.war.atkCount = clampInt(st.war.atkCount, 0, 10);
  st.war.tryCount = clampInt(st.war.tryCount, 0, 10);

  if (!st.arena || typeof st.arena !== "object") st.arena = {};
  if (st.arena.weekKey !== bounds.week) {
    st.arena.weekKey = bounds.week;
    st.arena.guessCoin = Math.max(1000, guessInit);
    st.arena.bets = {};
  }
  if (!st.arena.bets || typeof st.arena.bets !== "object") st.arena.bets = {};
  if (!Array.isArray(st.arena.history)) st.arena.history = [];
  st.arena.guessCoin = Math.max(0, toNum(st.arena.guessCoin, Math.max(1000, guessInit)));

  void db;
  return st;
}

// ---------- 公会战 / Boss / 竞技场 实体同步 ----------

export function resolvePlayerGuild(ctx) {
  const real = readPlayerSocialGuild(ctx.store, ctx.player);
  if (real) {
    return {
      key: `g_${real.id}`,
      guild: real,
      isReal: true,
    };
  }
  const brief = safePlayerBrief(ctx.player);
  const fc = playerPowerOf(ctx.player, ctx.config);
  return {
    key: `solo_${brief.id}`,
    guild: {
      id: 0,
      name: brief.guildName || `${brief.name}的远征队`,
      flagId: 1,
      level: 1,
      fc,
      serverId: SERVER_ID,
      members: [
        {
          playerId: brief.id,
          name: brief.name,
          level: brief.level,
          fc,
          post: 100,
          officer: 1,
          serverId: SERVER_ID,
          show: [],
        },
      ],
      isReal: false,
    },
    isReal: false,
  };
}

export function ensureBossWeek(ctx, db) {
  const bounds = currentSeasonBounds(ctx);
  if (db.boss.week !== bounds.week) {
    db.boss.week = bounds.week;
    db.boss.bossId = ((bounds.seasonNum - 1) % 8) + 1;
    db.boss.guilds = {};
    db.boss.matchLogs = [];
  }
  return bounds;
}

export function ensureBossGuildRecord(ctx, db, resolved) {
  ensureBossWeek(ctx, db);
  const g = resolved.guild;
  let rec = db.boss.guilds[resolved.key];
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
    const rival = pickRivalGuild(g.id, 0);
    rec = {
      key: resolved.key,
      id: g.id,
      name: g.name,
      flagId: g.flagId,
      serverId: g.serverId,
      members: {}, // playerId -> { id, name, serverId, level, score, show }
      score: 0,
      rival: {
        id: rival.id,
        name: rival.name,
        flagId: rival.flagId,
        serverId: rival.serverId,
        score: Math.round(rival.baseScore * 0.6),
      },
    };
    db.boss.guilds[resolved.key] = rec;
  }
  if (!rec.rival || typeof rec.rival !== "object" || Array.isArray(rec.rival)) {
    const rival = pickRivalGuild(g.id, 0);
    rec.rival = {
      id: rival.id,
      name: rival.name,
      flagId: rival.flagId,
      serverId: rival.serverId,
      score: Math.round(rival.baseScore * 0.6),
    };
  }
  rec.id = g.id;
  rec.name = g.name;
  rec.flagId = clampInt(g.flagId, 1, 127) || 1;
  rec.serverId = toNum(rec.serverId, SERVER_ID);
  if (!rec.members || typeof rec.members !== "object" || Array.isArray(rec.members)) rec.members = {};
  const brief = safePlayerBrief(ctx.player);
  const myKey = String(brief.id);
  const existingMem = rec.members[myKey];
  if (!existingMem || typeof existingMem !== "object" || Array.isArray(existingMem)) {
    rec.members[myKey] = {
      id: brief.id,
      name: brief.name,
      serverId: SERVER_ID,
      level: brief.level,
      score: 0,
      show: [],
    };
  } else {
    existingMem.id = brief.id;
    existingMem.name = brief.name;
    existingMem.level = brief.level;
    existingMem.serverId = toNum(existingMem.serverId, SERVER_ID);
    existingMem.score = Math.max(0, toNum(existingMem.score, 0));
  }
  rec.score = Object.values(rec.members).reduce(
    (s, m) => s + (m && typeof m === "object" ? Math.max(0, toNum(m.score, 0)) : 0),
    0,
  );
  return rec;
}

function buildPoints(config, ownerMembers, baseFc, seedOffset = 0, isNpc = false) {
  const pointMap = getRacePointMap(config);
  const ids = Object.keys(pointMap).map((k) => toNum(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  const pointIds = ids.length > 0 ? ids : Array.from({ length: 30 }, (_, i) => i + 1);
  const out = [];
  for (let idx = 0; idx < pointIds.length; idx++) {
    const pid = pointIds[idx];
    const pcfg = pointMap[String(pid)] || {};
    const maxStar = Math.max(1, toNum(pcfg.s2t3ar, 5));
    const score = Math.max(10, toNum(pcfg.s2c3ore, 50));
    const mem = ownerMembers[idx % Math.max(1, ownerMembers.length)];
    const factor = 1.25 - (idx / Math.max(1, pointIds.length)) * 0.65;
    const npcName = NPC_NAMES[(idx + seedOffset) % NPC_NAMES.length];
    const isRealMem = !isNpc && idx < ownerMembers.length && mem;
    const fc = Math.max(
      800,
      Math.round((isRealMem ? mem.fc : baseFc / Math.max(1, Math.min(5, ownerMembers.length || 1))) * factor),
    );
    out.push({
      pointId: pid,
      playerId: isRealMem ? mem.playerId : (950000 + seedOffset * 100 + pid),
      name: isRealMem ? mem.name : npcName,
      level: isRealMem ? mem.level : clampInt(20 + Math.floor((30 - idx) / 2), 10, 120),
      fc,
      serverId: SERVER_ID,
      maxStar,
      score,
      destroyCount: 0,
      defLogs: [],
      show: [],
      heroes: isRealMem && mem.heroes
        ? mem.heroes
        : buildNpcHeroes(config, pid + seedOffset, 20 + Math.floor((30 - idx) / 2), fc),
    });
  }
  return out;
}

export function ensureWarGuildRecord(ctx, db, resolved) {
  const bounds = currentSeasonBounds(ctx);
  if (db.war.week !== bounds.week || db.war.season !== bounds.seasonNum || db.war.turn !== bounds.turn) {
    if (db.war.season !== bounds.seasonNum) {
      db.war.guilds = {};
    } else {
      for (const rec of Object.values(db.war.guilds)) {
        rec.turnInitialized = "";
      }
    }
    db.war.week = bounds.week;
    db.war.season = bounds.seasonNum;
    db.war.turn = bounds.turn;
  }

  const g = resolved.guild;
  const initStar = toNum(getRaceConst(ctx.config, "i2n3it_star", 0), 0);
  let rec = db.war.guilds[resolved.key];
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
    rec = {
      key: resolved.key,
      id: g.id,
      name: g.name,
      flagId: g.flagId,
      serverId: SERVER_ID,
      fc: g.fc,
      star: clampInt(initStar, 0, 32767),
      step: stepForStar(ctx.config, initStar),
      turnStar: 0,
      curAtk: 0,
      winCount: 0,
      totalCount: 0,
      contine: 0,
      turnInitialized: "",
      selfPoints: [],
      enemyGuild: null,
      atkLogs: [],
      memberLogs: {},
    };
    db.war.guilds[resolved.key] = rec;
  }
  rec.id = g.id;
  rec.name = g.name;
  rec.flagId = clampInt(g.flagId, 1, 127) || 1;
  rec.serverId = toNum(rec.serverId, SERVER_ID);
  rec.fc = Math.max(rec.fc || 1000, g.fc);
  rec.star = clampInt(rec.star, 0, 32767);
  rec.step = stepForStar(ctx.config, rec.star);
  if (!Array.isArray(rec.atkLogs)) rec.atkLogs = [];
  if (!rec.memberLogs || typeof rec.memberLogs !== "object" || Array.isArray(rec.memberLogs)) rec.memberLogs = {};

  const turnTag = `${bounds.seasonNum}_${bounds.turn}`;
  const enemyValid = rec.enemyGuild
    && typeof rec.enemyGuild === "object"
    && Array.isArray(rec.enemyGuild.points)
    && rec.enemyGuild.points.length > 0;
  if (rec.turnInitialized !== turnTag || !Array.isArray(rec.selfPoints) || rec.selfPoints.length === 0 || !enemyValid) {
    const membersWithHeroes = g.members.map((m) => {
      const live = safeGetPlayer(ctx.store, m.playerId);
      const heroes = live ? buildPlayerHeroes(live, ctx.config) : buildNpcHeroes(ctx.config, m.playerId, m.level, m.fc);
      return {
        ...m,
        heroes: heroes.length > 0 ? heroes : buildNpcHeroes(ctx.config, m.playerId, m.level, m.fc),
      };
    });
    const rival = pickRivalGuild(g.id, bounds.turn);
    const rivalBaseFc = Math.max(1000, Math.round(g.fc * 0.9));
    rec.turnStar = 0;
    rec.curAtk = 0;
    rec.turnInitialized = turnTag;
    rec.selfPoints = buildPoints(ctx.config, membersWithHeroes, g.fc, 1, false);
    rec.enemyGuild = {
      id: rival.id,
      name: rival.name,
      flagId: rival.flagId,
      serverId: rival.serverId,
      fc: rivalBaseFc,
      star: clampInt(rival.star, 0, 32767),
      step: stepForStar(ctx.config, rival.star),
      turnStar: Math.max(1, Math.min(20, Math.floor(bounds.turn * 2))),
      curAtk: 2,
      points: buildPoints(ctx.config, [], rivalBaseFc, 10 + bounds.turn, true),
    };
  }
  return rec;
}

export function buildArenaGuildList(ctx) {
  const real = listAllSocialGuilds(ctx.store);
  const combined = [...real];
  const usedIds = new Set(combined.map((g) => g.id));
  for (const r of RIVAL_GUILDS) {
    if (combined.length >= 8) break;
    if (usedIds.has(r.id)) continue;
    combined.push({
      id: r.id,
      name: r.name,
      flagId: r.flagId,
      serverId: r.serverId,
      fc: r.baseFc,
      level: 5,
      members: buildArenaNpcMembers(r.id, r.baseFc),
      isReal: false,
    });
  }
  return combined.slice(0, 8).map((g, i) => ({
    ...g,
    rank: i + 1,
  }));
}

export function buildArenaNpcMembers(guildId, guildFc = 10000) {
  const count = 5;
  const out = [];
  for (let i = 0; i < count; i++) {
    const pid = guildId * 10 + i + 1;
    out.push({
      playerId: pid,
      name: NPC_NAMES[(guildId + i) % NPC_NAMES.length],
      level: clampInt(35 + (count - i) * 3, 1, 120),
      fc: Math.max(1000, Math.round(guildFc / count)),
      post: i === 0 ? 100 : i === 1 ? 80 : 20,
      officer: i === 0 ? 1 : i === 1 ? 2 : 0,
      serverId: SERVER_ID,
      show: [],
    });
  }
  return out;
}

function guildSnapshot(g) {
  return {
    id: toNum(g.id, 0),
    name: typeof g.name === "string" && g.name ? g.name : `公会${g.id}`,
    flagId: clampInt(g.flagId, 1, 127) || 1,
    serverId: clampInt(g.serverId, 1, 32767) || SERVER_ID,
    fc: Math.max(1000, toNum(g.fc, 1000)),
  };
}

function mapArenaRecordHero(h, i) {
  return {
    i2d: toNum(h.i2d ?? h.id, i + 1) || i + 1,
    b2a3se_id: toNum(h.b2a3se_id ?? h.baseId, DEFAULT_HERO_IDS[i % DEFAULT_HERO_IDS.length]),
    h2e3ro_realm: clampInt(h.r2e3alm ?? h.h2e3ro_realm ?? h.realm, 1, 127),
    s2t3age: clampInt(h.s2t3age ?? h.stage, 0, 32767),
    l2e3v: clampInt(h.l2e3vel ?? h.l2e3v ?? h.level, 1, 32767),
    s2t3ar: clampInt(h.s2t3ar ?? h.star, 1, 127),
    c2o3lor: clampInt(h.c2o3lor ?? h.color, 1, 127),
    p2o3s: clampInt(h.p2o3s ?? h.pos ?? i + 1, 1, 6),
    e2x3tra_attr: [],
  };
}

function snapshotArenaFighter(m) {
  const heroes = Array.isArray(m.h2e3ro) ? m.h2e3ro : [];
  return {
    id: toNum(m.p2l3ayer_id, 0),
    name: typeof m.n2a3me === "string" && m.n2a3me ? m.n2a3me : `成员${m.p2l3ayer_id}`,
    lev: clampInt(m.l2e3v, 1, 32767),
    officer: clampInt(m.o2f3ficer, 0, 127),
    srvId: clampInt(m.s2r3v_id ?? SERVER_ID, 1, 32767),
    show: [],
    fc: Math.max(1000, toNum(m.f2c, 1000)),
    heroes: heroes.slice(0, 6).map(mapArenaRecordHero),
  };
}

export function simulateArenaRelay(ctx, db, guildA, guildB) {
  const maxWins = Math.max(1, getArenaConst(ctx.config, "m2a3x_session", 2));
  const rosterA = getMemberArenaList(ctx, db, { key: guildA.isReal ? `g_${guildA.id}` : `npc_${guildA.id}`, guild: guildA });
  const rosterB = getMemberArenaList(ctx, db, { key: guildB.isReal ? `g_${guildB.id}` : `npc_${guildB.id}`, guild: guildB });
  const records = [];
  let ai = 0;
  let bi = 0;
  let aStreak = 0;
  let bStreak = 0;
  let lastWinSide = guildA.fc >= guildB.fc ? "A" : "B";
  for (let loop = 1; loop <= 40 && ai < rosterA.length && bi < rosterB.length; loop++) {
    const aMem = rosterA[ai];
    const bMem = rosterB[bi];
    const aPow = Math.max(1000, toNum(aMem.f2c, 1000)) * (1 - aStreak * 0.08);
    const bPow = Math.max(1000, toNum(bMem.f2c, 1000)) * (1 - bStreak * 0.08);
    const atkSnap = snapshotArenaFighter(aMem);
    const defSnap = snapshotArenaFighter(bMem);
    const recordId = allocReplayId(db);
    const sim = simulateBattle({
      player: { id: atkSnap.id, name: atkSnap.name, level: atkSnap.lev, sex: 1 },
      config: ctx.config,
      atkHeroes: toEngineHeroes(atkSnap.heroes),
      atkFc: Math.max(1000, Math.round(aPow)),
      defHeroes: toEngineHeroes(defSnap.heroes),
      enemyId: defSnap.id,
      enemyName: defSnap.name,
      enemyFc: Math.max(1000, Math.round(bPow)),
      isBoss: false,
      maxRounds: 15,
      seed: recordId * 31 + loop * 17 + atkSnap.id + defSnap.id,
      playId: recordId,
      saveReplay: false,
    });
    const aWins = sim.win;
    records.push({
      loop,
      recordId,
      winId: aWins ? atkSnap.id : defSnap.id,
      atk: atkSnap,
      def: defSnap,
    });
    if (aWins) {
      lastWinSide = "A";
      bi += 1;
      aStreak += 1;
      bStreak = 0;
      if (aStreak >= maxWins) {
        ai += 1;
        aStreak = 0;
      }
    } else {
      lastWinSide = "B";
      ai += 1;
      bStreak += 1;
      aStreak = 0;
      if (bStreak >= maxWins) {
        bi += 1;
        bStreak = 0;
      }
    }
  }
  const winId = (ai < rosterA.length && bi >= rosterB.length)
    ? guildA.id
    : (bi < rosterB.length && ai >= rosterA.length)
      ? guildB.id
      : (lastWinSide === "A" ? guildA.id : guildB.id);
  const loserId = winId === guildA.id ? guildB.id : guildA.id;
  return {
    winId,
    loserId,
    counts: [rosterA.length, rosterB.length],
    records,
  };
}

function makeArenaMatch(ctx, db, stage, room, guildA, guildB) {
  const outcome = simulateArenaRelay(ctx, db, guildA, guildB);
  return {
    stage,
    room,
    guilds: [guildSnapshot(guildA), guildSnapshot(guildB)],
    counts: outcome.counts,
    winId: outcome.winId,
    records: outcome.records,
    _winner: outcome.winId === guildA.id ? guildA : guildB,
    _loser: outcome.loserId === guildA.id ? guildA : guildB,
  };
}

function stripArenaMatch(m) {
  return {
    stage: m.stage,
    room: m.room,
    guilds: m.guilds,
    counts: m.counts,
    winId: m.winId,
    records: m.records,
  };
}

export function ensureArenaWeek(ctx, db) {
  const bounds = currentSeasonBounds(ctx);
  const hasCompleteBracket = db.arena.bracketVersion === 2
    && Array.isArray(db.arena.matches)
    && db.arena.matches.length >= 4
    && db.arena.matches.some((m) => m && m.stage === 3);
  if (db.arena.week !== bounds.week || !hasCompleteBracket) {
    if (db.arena.week !== bounds.week) {
      db.arena.guessPool = {};
    }
    db.arena.week = bounds.week;
    db.arena.bracketVersion = 2;
    db.arena.stage = 3; // 8强赛
    db.arena.status = 1; // 竞猜阶段
    const guilds = buildArenaGuildList(ctx);
    const matches = [];
    const qf = [];
    for (let i = 0; i < guilds.length; i += 2) {
      const a = guilds[i];
      const b = guilds[i + 1];
      if (!a || !b) continue;
      const room = Math.floor(i / 2) + 1;
      const m = makeArenaMatch(ctx, db, 3, room, a, b);
      qf.push(m);
      matches.push(stripArenaMatch(m));
    }
    // 完整单服淘汰赛签表：8强(stage=3) -> 半决赛(stage=5) -> 季军赛(stage=6) & 决赛(stage=7)
    const sf = [];
    for (let i = 0; i + 1 < qf.length; i += 2) {
      const room = Math.floor(i / 2) + 1;
      const m = makeArenaMatch(ctx, db, 5, room, qf[i]._winner, qf[i + 1]._winner);
      sf.push(m);
      matches.push(stripArenaMatch(m));
    }
    if (sf.length >= 2) {
      matches.push(stripArenaMatch(makeArenaMatch(ctx, db, 6, 1, sf[0]._loser, sf[1]._loser)));
      matches.push(stripArenaMatch(makeArenaMatch(ctx, db, 7, 1, sf[0]._winner, sf[1]._winner)));
    }
    db.arena.matches = matches;
  }
  return bounds;
}

export function ensureArenaMatchRecords(ctx, db, match) {
  if (!match || !Array.isArray(match.guilds) || match.guilds.length < 2) return [];
  if (Array.isArray(match.records) && match.records.length > 0) return match.records;
  const allGuilds = buildArenaGuildList(ctx);
  const findGuild = (snap) => allGuilds.find((g) => g.id === snap.id) || {
    ...snap,
    level: 5,
    members: buildArenaNpcMembers(snap.id, snap.fc),
    isReal: false,
  };
  const ga = findGuild(match.guilds[0]);
  const gb = findGuild(match.guilds[1]);
  const outcome = simulateArenaRelay(ctx, db, ga, gb);
  match.counts = outcome.counts;
  match.records = outcome.records;
  if (!toNum(match.winId, 0)) match.winId = outcome.winId;
  return match.records;
}

export function computeOdds(db, stage, room, guildA, guildB) {
  const poolA = Math.max(0, toNum(db.arena.guessPool[`${stage}_${room}_${guildA.id}`], 0));
  const poolB = Math.max(0, toNum(db.arena.guessPool[`${stage}_${room}_${guildB.id}`], 0));
  const baseA = Math.max(100, poolA + Math.round(guildA.fc / 100));
  const baseB = Math.max(100, poolB + Math.round(guildB.fc / 100));
  const total = baseA + baseB;
  // 客户端赔率常用千分位或万分位整数（如 180 = 1.80 倍）
  const rateA = clampInt(Math.round((total / baseA) * 100), 110, 500);
  const rateB = clampInt(Math.round((total / baseB) * 100), 110, 500);
  return {
    [String(guildA.id)]: { rate: rateA, totalNum: poolA },
    [String(guildB.id)]: { rate: rateB, totalNum: poolB },
  };
}

export function buildBattleObjects(attacker, atkHeroes, defender, defHeroes, isBoss = true) {
  const safeAtk = Array.isArray(atkHeroes) ? atkHeroes : [];
  const safeDef = Array.isArray(defHeroes) ? defHeroes : [];
  return [
    {
      i2d: toInt64Str(attacker.id),
      g2r3oup: 1,
      s2e3rver_id: SERVER_ID,
      n2a3me: attacker.name,
      s2e3x: clampInt(attacker.sex ?? 1, 0, 255),
      h2e3ros: safeAtk.map((h) => ({
        i2d: h.id,
        b2a3seid: h.baseId,
        n2a3me: "",
        s2t3age: h.stage,
        l2e3v: h.level,
        s2t3ar: h.star,
        s2t3and: h.pos,
        a2n3ger: 0,
        h2p: toInt64Str(Math.max(100, h.fc * 2)),
        m2a3php: toInt64Str(Math.max(100, h.fc * 2)),
        j2o3b: 1,
        s2k3inid: h.fashionId,
        b2u3ff_list: [],
        b2o3ss: 0,
        m2t3ype: 0,
        s2h3ow_type: 0,
        e2x3tra_attr: [],
        l2o3ver_units: [],
      })),
      s2h3ow: [],
      r2e3lation: 0,
    },
    {
      i2d: toInt64Str(defender.id),
      g2r3oup: 2,
      s2e3rver_id: SERVER_ID,
      n2a3me: defender.name,
      s2e3x: 1,
      h2e3ros: safeDef.map((h) => ({
        i2d: h.id,
        b2a3seid: h.baseId,
        n2a3me: "",
        s2t3age: h.stage,
        l2e3v: h.level,
        s2t3ar: h.star,
        s2t3and: h.pos,
        a2n3ger: 0,
        h2p: toInt64Str(Math.max(100, h.fc * 2)),
        m2a3php: toInt64Str(Math.max(100, h.fc * 2)),
        j2o3b: 1,
        s2k3inid: h.fashionId,
        b2u3ff_list: [],
        b2o3ss: isBoss ? 1 : 0,
        m2t3ype: 0,
        s2h3ow_type: 0,
        e2x3tra_attr: [],
        l2o3ver_units: [],
      })),
      s2h3ow: [],
      r2e3lation: 0,
    },
  ];
}

export function buildBattleStats(atkHeroes, defHeroes, result) {
  const mk = (h, group, isDie) => ({
    i2d: h.id,
    g2r3oup: group,
    t2y3pe: 1,
    b2a3se_id: h.baseId,
    n2a3me: "",
    s2t3age: h.stage,
    l2e3v: h.level,
    s2t3ar: h.star,
    i2s3_die: isDie ? 1 : 0,
    s2t3at: [{ k: 1, v: toInt64Str(Math.max(500, h.fc * 3)) }],
    r2e3alm: h.realm,
    j2x3_list: [],
    g2e3ar_list: [],
  });
  return [
    ...atkHeroes.map((h) => mk(h, 1, result === 2)),
    ...defHeroes.map((h) => mk(h, 2, result === 1)),
  ];
}

export function getMemberArenaList(ctx, db, resolved) {
  const g = resolved.guild;
  const maxMem = Math.max(1, getArenaConst(ctx.config, "b2a3ttle_member", 20));
  const posMap = db.arena.guildPos[resolved.key] && typeof db.arena.guildPos[resolved.key] === "object"
    ? db.arena.guildPos[resolved.key]
    : {};
  const rawMembers = Array.isArray(g.members) && g.members.length > 0
    ? g.members.filter((m) => m && typeof m === "object" && toNum(m.playerId, 0) > 0)
    : buildArenaNpcMembers(g.id || 910001, g.fc);
  const members = rawMembers.slice(0, maxMem);

  // 去重分配站位：先保留合法且未冲突的持久化站位，再为其余成员分配最小空位
  const usedPos = new Set();
  const assignedPos = new Array(members.length).fill(0);
  for (let i = 0; i < members.length; i++) {
    const saved = toNum(posMap[String(members[i].playerId)], 0);
    if (saved >= 1 && saved <= maxMem && !usedPos.has(saved)) {
      assignedPos[i] = saved;
      usedPos.add(saved);
    }
  }
  let nextSlot = 1;
  for (let i = 0; i < members.length; i++) {
    if (assignedPos[i] > 0) continue;
    while (usedPos.has(nextSlot) && nextSlot < maxMem) nextSlot++;
    assignedPos[i] = clampInt(nextSlot, 1, maxMem);
    usedPos.add(assignedPos[i]);
  }

  return members.map((m, idx) => {
    const live = safeGetPlayer(ctx.store, m.playerId);
    const heroesRaw = live
      ? buildPlayerHeroes(live, ctx.config)
      : buildNpcHeroes(ctx.config, m.playerId, m.level, m.fc);
    const heroes = heroesRaw.length > 0 ? heroesRaw : buildNpcHeroes(ctx.config, m.playerId, m.level, m.fc);
    return {
      p2l3ayer_id: toInt64Str(m.playerId),
      n2a3me: typeof m.name === "string" && m.name ? m.name : `成员${m.playerId}`,
      l2e3v: clampInt(m.level, 1, 32767),
      f2c: toInt64Str(Math.max(1000, toNum(m.fc, 1000))),
      o2f3ficer: clampInt(m.officer, 0, 127),
      s2r3v_id: clampInt(m.serverId || SERVER_ID, 1, 32767),
      s2h3ow: Array.isArray(m.show) ? m.show : [],
      g2u3ild_pos: assignedPos[idx],
      h2e3ro: heroes.map((h) => ({
        i2d: h.id,
        b2a3se_id: h.baseId,
        r2e3alm: h.realm,
        s2t3age: h.stage,
        l2e3vel: h.level,
        s2t3ar: h.star,
        c2o3lor: h.color,
        p2o3s: h.pos,
        e2x3tra_attr: [],
      })),
      d2e3f_beast: [],
      d2e3f_lovers: [],
    };
  }).sort((a, b) => a.g2u3ild_pos - b.g2u3ild_pos);
}

export { RIVAL_GUILDS, SERVER_ID, DAY_SEC };
