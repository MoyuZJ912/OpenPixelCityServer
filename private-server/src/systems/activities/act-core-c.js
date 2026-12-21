// Activities Core Batch C (`actctrl.ts`, IDs >= 23650 — 43 protocol IDs).
//
// Persistent state:
//   - Per-player: `player.state.activities.coreC`
//   - Cross-player rankings & lottery logs: global system account `__xk_activities_c_system__` (`actCoreCDb`)
//   - Read-only guild/member lookup: `__xk_social_system__` (`xkSocialDb`)
//
// Success code conventions verified against `指尖像素城/app/src/bundle-scripts/main/index.71f58.js`:
//   - All `code` (uint8) replies in this batch: `1` = success, `0` = failure.
//   - All `c2o3de` (int8/uint8) replies in this batch (23681, 23682, 23683): `1` = success, `0` = failure.
import {
  toNum,
  clampInt,
  toInt64Str,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  weekKey,
  dayNumber,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
  registerHandlers,
} from "../ext-helpers.js";
import { ensureCore, heroPower } from "../core/state.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";

const MODULE_PATH = "systems/activities/act-core-c.js";
const SYS_UID = "__xk_activities_c_system__";
const DB_FIELD = "actCoreCDb";
const SOCIAL_SYS_UID = "__xk_social_system__";
const SOCIAL_DB_FIELD = "xkSocialDb";

const DEFAULT_LB_BOSS_ACT = 10011250;
const DEFAULT_LB_BOSS_HERO = 505160;
const DEFAULT_WISH_ACT = 10011290;
const DEFAULT_WISH_HERO_POOL = [1505100, 1505110, 1505120, 1505130, 1505140, 1505150];
const DEFAULT_WISH_HERO_IDS = [505160, 505140, 505150, 102010, 101010];
const DEFAULT_WISH_TICKET = 20210610; // 新春招募卷
const DEFAULT_LORDER_ACT = 10011300;
const DEFAULT_RED_BAG_ACT = 10011310;
const DEFAULT_RED_BAG_TICKET = 20211060;
const DEFAULT_CALENDAR_ACT = 10041320;
const DEFAULT_HERO_ACC_ACT = 10011340;
const DEFAULT_TD_TASK_ACT = 10011360;
const DEFAULT_LUCKY_CAT_ACT = 10011500;
const DEFAULT_LUCKY_CAT_ITEM = 9999995; // 礼品券
const DEFAULT_GH_SEVEN_ACT = 10011390;
const DICE_BOARD_SIZE = 32; // yy_roll_dice_cfg[2] indices span up to 31
const DICE_SPECIAL_COIN = 40; // CurrencyId.dice_coin

const FEST_SIGN_DAILY_REWARDS = [
  [{ base_id: 1, num: 66 }],
  [{ base_id: 2, num: 10000 }],
  [{ base_id: 20210610, num: 1 }],
  [{ base_id: 1, num: 88 }],
  [{ base_id: 20300300, num: 10 }],
  [{ base_id: 20210610, num: 2 }],
  [{ base_id: 1, num: 128 }],
  [{ base_id: 20300401, num: 500 }],
  [{ base_id: 20210610, num: 3 }],
  [{ base_id: 1, num: 288 }],
];

const RED_BAG_REWARD_TABLE = [
  { val: 66, weight: 30 },
  { val: 88, weight: 25 },
  { val: 168, weight: 20 },
  { val: 288, weight: 12 },
  { val: 666, weight: 8 },
  { val: 1888, weight: 4 },
  { val: 8888, weight: 1 },
];

const LUCKY_CAT_WEIGHTS = [
  { mutId: 2, weight: 30 },
  { mutId: 3, weight: 24 },
  { mutId: 4, weight: 18 },
  { mutId: 5, weight: 12 },
  { mutId: 6, weight: 8 },
  { mutId: 7, weight: 5 },
  { mutId: 8, weight: 3 },
];

const DICE_PROGRESS_MILESTONES = [
  { id: 1, need: 100, reward: [{ id: 1, num: 50 }] },
  { id: 2, need: 300, reward: [{ id: 1, num: 100 }] },
  { id: 3, need: 500, reward: [{ id: 1, num: 150 }] },
  { id: 4, need: 1000, reward: [{ id: 1, num: 300 }] },
];

// Parses 2-tuples `{id,num}` and 3-tuples `{id,num,lev}` as well as arrays.
function parseAwardTuples(input) {
  if (Array.isArray(input)) return parseGoodsStr(input);
  if (typeof input !== "string" || !input.trim()) return [];
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)(?:\s*,\s*(-?\d+))?\s*\}/g;
  let m;
  while ((m = re.exec(input))) {
    const id = toNum(m[1], 0);
    const num = toNum(m[2], 0);
    if (id > 0 && num > 0) out.push({ id, num });
  }
  return out;
}

function toWireItems(list, obfuscated = false) {
  return (Array.isArray(list) ? list : []).map((it) => {
    const id = toNum(it?.id ?? it?.base_id ?? it?.b2a3se_id ?? 0);
    const num = toNum(it?.num ?? it?.n2u3m ?? 0);
    return obfuscated ? { b2a3se_id: id, n2u3m: num } : { base_id: id, num };
  });
}

function getCoreC(player) {
  const b = getBucket(player, "activities", "coreC", () => ({}));
  for (const k of [
    "lbBoss",
    "nyBoss",
    "festSign",
    "wishRecruit",
    "lOrder",
    "nyLottery",
    "calendar",
    "share",
    "heroAcc",
    "multiToken",
    "tdTask",
    "luckyCat",
    "ghSeven",
    "dice",
  ]) {
    if (!b[k] || typeof b[k] !== "object" || Array.isArray(b[k])) b[k] = {};
  }
  if (!Array.isArray(b.lbLineup)) b.lbLineup = [];
  if (typeof b.lbFc !== "number") b.lbFc = 0;
  if (typeof b.lbLev !== "number") b.lbLev = 1;
  return b;
}

function freshGlobalDb() {
  return {
    nextReplayId: 1,
    lbRanks: {},
    nyPlayerRanks: {},
    nyGuildRanks: {},
    nyLotteryLogs: {},
  };
}

function loadActDb(store) {
  const { acc, db } = loadGlobalDb(store, SYS_UID, DB_FIELD, freshGlobalDb);
  if (!Number.isFinite(db.nextReplayId) || db.nextReplayId < 1) db.nextReplayId = 1;
  for (const k of ["lbRanks", "nyPlayerRanks", "nyGuildRanks", "nyLotteryLogs"]) {
    if (!db[k] || typeof db[k] !== "object" || Array.isArray(db[k])) db[k] = {};
  }
  return { acc, db };
}

function readSocialDb(store) {
  try {
    const acc = store?.getAccount?.(SOCIAL_SYS_UID);
    const db = acc && acc[SOCIAL_DB_FIELD];
    if (!db || typeof db !== "object") return { guilds: {}, players: {} };
    return {
      guilds: db.guilds && typeof db.guilds === "object" ? db.guilds : {},
      players: db.players && typeof db.players === "object" ? db.players : {},
    };
  } catch {
    return { guilds: {}, players: {} };
  }
}

function playerShow(player) {
  const s = player?.state?.core?.profile?.shows || player?.state?.core?.profile?.show || player?.state?.core?.s2h3ow;
  if (Array.isArray(s)) {
    return s.map((e) => ({ key: toNum(e?.key ?? e?.k2e3y, 0), val: toNum(e?.val ?? e?.v2a3l, 0) }));
  }
  return [];
}

function playerServerId(player) {
  return Math.max(1, toNum(player?.serverId ?? player?.state?.core?.serverId, 1));
}

function playerOfficer(player) {
  return clampInt(player?.state?.economy?.officer?.level ?? player?.officer ?? 0, -128, 127);
}

function weightedPick(entries, weightFn = (e) => e.weight) {
  const total = entries.reduce((sum, e) => sum + Math.max(0, weightFn(e)), 0);
  if (total <= 0) return entries[0];
  let r = Math.random() * total;
  for (const e of entries) {
    r -= Math.max(0, weightFn(e));
    if (r <= 0) return e;
  }
  return entries[entries.length - 1];
}

function heroBaseIdsFromCfg(config) {
  const h = readConfig(config, "h4e5ro_cfg");
  const sheet2 = h?.["2"];
  if (!sheet2 || typeof sheet2 !== "object") return DEFAULT_WISH_HERO_IDS;
  const ids = [];
  for (const row of Object.values(sheet2)) {
    const id = toNum(row?.b2a3se_id, 0);
    if (id > 0 && toNum(row?.i2n3it_color, 0) >= 5) ids.push(id);
    if (ids.length >= 12) break;
  }
  return ids.length ? ids : DEFAULT_WISH_HERO_IDS;
}

function isValidHeroBase(config, baseId) {
  if (baseId <= 0) return false;
  const h = readConfig(config, "h4e5ro_cfg");
  const sheet2 = h?.["2"];
  if (!sheet2 || typeof sheet2 !== "object") return true;
  return Boolean(sheet2[String(baseId)]);
}

function okCode(extra = {}) {
  return { code: 1, msg: "ok", ...extra };
}

function failCode(msg, extra = {}) {
  return { code: 0, msg: String(msg || "error"), ...extra };
}

function okObf(extra = {}) {
  return { c2o3de: 1, m2s3g: "ok", ...extra };
}

function failObf(msg, extra = {}) {
  return { c2o3de: 0, m2s3g: String(msg || "error"), ...extra };
}

// ---------------------------------------------------------------------------
// 1. Linkage Boss (`yy_byp_boss_cfg`) — 23650, 23651, 23652, 23654, 23657
// ---------------------------------------------------------------------------
function getLbBossCfg(config, actId) {
  const cfg = readConfig(config, "yy_byp_boss_cfg");
  const s1 = cfg?.["1"] || {};
  const s2 = cfg?.["2"] || {};
  const s4 = cfg?.["4"] || {};
  const s5 = cfg?.["5"] || {};
  const s6 = cfg?.["6"] || {};
  const s9 = cfg?.["9"] || {};
  const maxWave = Math.max(1, toNum(s1.max_wave?.v2a3lue, 20));
  const maxLimit = Math.max(1, toNum(s1.max_limit?.v2a3lue, 19));
  const battleRound = Math.max(1, toNum(s1.b2a3ttle_round?.v2a3lue, 15));
  let bossRow = null;
  for (const r of Object.values(s2)) {
    if (toNum(r?.a2c3t_id, 0) === actId) {
      bossRow = r;
      break;
    }
  }
  if (!bossRow) bossRow = Object.values(s2)[0] || null;
  const bossId = toNum(bossRow?.m2o3del_id, DEFAULT_LB_BOSS_HERO);
  const skillId = Math.max(1, toNum(bossRow?.s2k3ill_id, 1));
  const rewards = Object.values(s5)
    .filter((r) => r && toNum(r.i2d, 0) > 0)
    .sort((a, b) => toNum(a.i2d, 0) - toNum(b.i2d, 0))
    .slice(0, maxLimit + 1);
  const gainRows = Object.values(s4).filter((r) => toNum(r?.s2k3ill_id, 0) === skillId);
  const waveRows = Object.values(s9)
    .filter((r) => toNum(r?.w2a3ve, 0) > 0)
    .sort((a, b) => toNum(a.w2a3ve, 0) - toNum(b.w2a3ve, 0));
  return { maxWave, battleRound, bossId, skillId, rewards, gainRows, waveRows, replaceMap: s6 };
}

function getPurchasedMap(player) {
  const p = player?.state?.economy?.recharge?.purchased;
  return p && typeof p === "object" && !Array.isArray(p) ? p : {};
}

function getDailyChargeState(player) {
  const dc = player?.state?.economy?.dailyCharge;
  return dc && typeof dc === "object" && !Array.isArray(dc) ? dc : null;
}

function isSameDayKey(key, ms) {
  if (!key || typeof key !== "string") return false;
  if (key === todayKey(ms)) return true;
  // core/state.js uses UTC day keys while ext-helpers.js uses UTC+8.
  return key === new Date(Number(ms)).toISOString().slice(0, 10);
}

function getDailyActiveValue(player, ms) {
  const act = player?.state?.core?.tasks?.activity;
  if (!act || typeof act !== "object") return 0;
  return isSameDayKey(act.dayKey, ms) ? Math.max(0, toNum(act.active, 0)) : 0;
}

function getDailyChargedValue(player, ms) {
  const dc = getDailyChargeState(player);
  if (!dc) return 0;
  return isSameDayKey(dc.day, ms) ? Math.max(0, toNum(dc.charged, 0)) : 0;
}

function resolveLbRewardItems(row, cfg, actId) {
  const exId = toNum(row?.exchange_id, 0);
  if (exId > 0) {
    for (const rep of Object.values(cfg.replaceMap || {})) {
      const repAct = toNum(rep?.a2c3tivity_id ?? rep?.activity, 0);
      if (toNum(rep?.i2d, 0) === exId && (!repAct || repAct === actId)) {
        const parsed = parseAwardTuples(rep.r2e3ward);
        if (parsed.length) return parsed;
      }
    }
  }
  return parseAwardTuples(row?.a2w3ard);
}

function ensureLbBossState(coreC, actId, today) {
  const key = String(actId);
  if (!coreC.lbBoss[key] || typeof coreC.lbBoss[key] !== "object") {
    coreC.lbBoss[key] = {
      dayKey: today,
      maxHistoryHurt: 0,
      todayAccHurt: 0,
      wave: 1,
      soulLv: 1,
      skill: 1,
      claimedIds: {},
      lastChallengeAt: 0,
      lastHurt: 0,
    };
  }
  const st = coreC.lbBoss[key];
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.todayAccHurt = 0;
    st.wave = 1;
    st.claimedIds = {};
  }
  if (!st.claimedIds || typeof st.claimedIds !== "object") st.claimedIds = {};
  return st;
}

function computePlayerRankList(bucketMap, callerId) {
  const rows = Object.values(bucketMap || {})
    .filter((r) => r && toNum(r.playerId, 0) > 0)
    .sort((a, b) => toNum(b.historyScore, 0) - toNum(a.historyScore, 0) || toNum(a.updatedAt, 0) - toNum(b.updatedAt, 0));
  let myPos = 0;
  let myScore = 0;
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const pos = i + 1;
    const pid = toNum(r.playerId, 0);
    const sc = Math.max(0, toNum(r.historyScore, 0));
    if (pid === callerId) {
      myPos = pos;
      myScore = sc;
    }
    if (i < 50) {
      list.push({
        player_id: toInt64Str(pid),
        server_id: Math.max(1, toNum(r.serverId, 1)),
        name: String(r.name || `玩家${pid}`),
        lev: clampInt(r.lev, 1, 65535),
        show: Array.isArray(r.show) ? r.show : [],
        history_score: toInt64Str(sc),
        pos,
        officer: clampInt(r.officer, -128, 127),
      });
    }
  }
  return { list, myPos, myScore };
}

function resolveLbLineupHeroes(player, config, coreC) {
  const { core } = ensureCore(player, config);
  const owned = Array.isArray(core.heroes?.list) ? core.heroes.list : [];
  const byBase = new Map();
  const byUid = new Map();
  for (const h of owned) {
    const uid = toNum(h?.i2d, 0);
    if (uid > 0) byUid.set(uid, h);
    const bid = toNum(h?.b2a3se_id, 0);
    if (bid <= 0) continue;
    const prev = byBase.get(bid);
    if (!prev || toNum(h.f2c, 0) > toNum(prev.f2c, 0)) byBase.set(bid, h);
  }
  const picked = [];
  for (const entry of Array.isArray(coreC.lbLineup) ? coreC.lbLineup : []) {
    const id = toNum(entry?.id, 0);
    const hero = byUid.get(id) || byBase.get(id);
    if (hero) picked.push(hero);
  }
  return picked.length > 0 ? picked.slice(0, 6) : owned.slice(0, 6);
}

function computeLbLineupPower(player, config, reqList) {
  const { core } = ensureCore(player, config);
  const owned = Array.isArray(core.heroes?.list) ? core.heroes.list : [];
  const byBase = new Map();
  const byUid = new Map();
  for (const h of owned) {
    const uid = toNum(h?.i2d, 0);
    if (uid > 0) byUid.set(uid, h);
    const bid = toNum(h?.b2a3se_id, 0);
    if (bid <= 0) continue;
    const prev = byBase.get(bid);
    if (!prev || toNum(h.f2c, 0) > toNum(prev.f2c, 0)) byBase.set(bid, h);
  }
  const h2 = readConfig(config, "h4e5ro_cfg")?.["2"] || {};
  let fc = 0;
  let maxLv = 1;
  const saved = [];
  const seenPos = new Set();
  const seenId = new Set();
  for (const item of Array.isArray(reqList) ? reqList : []) {
    const pos = clampInt(item?.pos, 0, 255);
    const id = Math.max(0, toNum(item?.id, 0));
    if (id <= 0 || seenPos.has(pos) || seenId.has(id)) continue;
    seenPos.add(pos);
    seenId.add(id);
    saved.push({ pos, id });
    const hero = byUid.get(id) || byBase.get(id);
    if (hero) {
      const hFc = toNum(hero.f2c, 0) > 0 ? toNum(hero.f2c, 0) : heroPower(hero, config);
      fc += Math.max(100, hFc);
      maxLv = Math.max(maxLv, toNum(hero.l2e3vel, 1));
    } else {
      const def = h2[String(id)];
      const lv = Math.max(1, toNum(player?.level, 1));
      fc += def ? Math.max(500, heroPower({ b2a3se_id: id, l2e3vel: lv }, config)) : Math.max(500, lv * 200);
      maxLv = Math.max(maxLv, lv);
    }
  }
  if (!saved.length) {
    fc = safePlayerBrief(player).fc;
    maxLv = Math.max(1, toNum(player?.level, 1));
  }
  return { saved, fc: Math.max(1, Math.trunc(fc)), lev: clampInt(maxLv, 1, 32767) };
}

// ---------------------------------------------------------------------------
// 2. New Year Boss (`yy_sf_nian_cfg`) — 23662, 23664, 23665, 23666
// ---------------------------------------------------------------------------
function getNyBossCfg(config) {
  const cfg = readConfig(config, "yy_sf_nian_cfg");
  const s5 = cfg?.["5"] || {};
  const s6 = cfg?.["6"] || {};
  const rewards = Object.values(s5)
    .filter((r) => r && toNum(r.i2d, 0) > 0)
    .sort((a, b) => toNum(a.i2d, 0) - toNum(b.i2d, 0));
  return { rewards, replaceMap: s6 };
}

function ensureNyBossState(coreC, actId, today, player = null, ms = Date.now()) {
  const key = String(actId);
  if (!coreC.nyBoss[key] || typeof coreC.nyBoss[key] !== "object") {
    coreC.nyBoss[key] = { dayKey: today, maxTodayHurt: 0, maxHistoryHurt: 0, claimedIds: {} };
  }
  const st = coreC.nyBoss[key];
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.maxTodayHurt = 0;
    st.claimedIds = {};
  }
  if (!st.claimedIds || typeof st.claimedIds !== "object") st.claimedIds = {};
  // Sync read-only from battle/boss.js (23661) persistent bucket.
  const bSt = player?.state?.battle?.boss?.acts?.[key];
  if (bSt && typeof bSt === "object") {
    if (isSameDayKey(bSt.day, ms)) {
      st.maxTodayHurt = Math.max(
        toNum(st.maxTodayHurt, 0),
        toNum(bSt.maxToday, 0),
        toNum(bSt.todayHurt, 0),
      );
    }
    st.maxHistoryHurt = Math.max(
      toNum(st.maxHistoryHurt, 0),
      toNum(bSt.maxHistory, 0),
      toNum(st.maxTodayHurt, 0),
    );
  }
  return st;
}

function syncNyBossRankFromBattle(ctx, actId, today) {
  if (actId <= 0 || !ctx?.player) return;
  const ms = nowMs(ctx);
  const coreC = getCoreC(ctx.player);
  const st = ensureNyBossState(coreC, actId, today, ctx.player, ms);
  const brief = safePlayerBrief(ctx.player);
  if (brief.id <= 0 || st.maxHistoryHurt <= 0) return;

  const { acc: dbAcc, db } = loadActDb(ctx.store);
  const rKey = String(actId);
  if (!db.nyPlayerRanks[rKey] || typeof db.nyPlayerRanks[rKey] !== "object") db.nyPlayerRanks[rKey] = {};
  const pKey = String(brief.id);
  const prev = db.nyPlayerRanks[rKey][pKey];
  const prevScore = toNum(prev?.historyScore, 0);
  let dirty = false;

  if (!prev || st.maxHistoryHurt > prevScore) {
    db.nyPlayerRanks[rKey][pKey] = {
      playerId: brief.id,
      serverId: playerServerId(ctx.player),
      name: brief.name,
      lev: brief.level,
      show: playerShow(ctx.player),
      historyScore: Math.max(prevScore, st.maxHistoryHurt),
      officer: playerOfficer(ctx.player),
      updatedAt: nowSec(ctx),
    };
    dirty = true;
  }

  if (brief.guildId > 0) {
    const social = readSocialDb(ctx.store);
    const guild = social.guilds[String(brief.guildId)];
    if (!db.nyGuildRanks[rKey] || typeof db.nyGuildRanks[rKey] !== "object") db.nyGuildRanks[rKey] = {};
    const gKey = String(brief.guildId);
    const prevG = db.nyGuildRanks[rKey][gKey];
    let memberTotal = 0;
    if (guild && Array.isArray(guild.members)) {
      for (const m of guild.members) {
        const pid = toNum(m?.id ?? m?.player_id ?? m?.playerId, 0);
        if (pid > 0) memberTotal += Math.max(0, toNum(db.nyPlayerRanks[rKey][String(pid)]?.historyScore, 0));
      }
    } else {
      memberTotal = Math.max(0, toNum(db.nyPlayerRanks[rKey][pKey]?.historyScore, 0));
    }
    const nextScore = Math.max(toNum(prevG?.score, 0), memberTotal);
    if (!prevG || nextScore > toNum(prevG.score, 0)) {
      db.nyGuildRanks[rKey][gKey] = {
        guildId: brief.guildId,
        serverId: playerServerId(ctx.player),
        name: String(prevG?.name || guild?.name || brief.guildName || `公会${brief.guildId}`),
        flag: clampInt(prevG?.flag ?? guild?.flag, -128, 127),
        score: nextScore,
        updatedAt: nowSec(ctx),
      };
      dirty = true;
    }
  }

  if (dirty) saveGlobalDb(ctx.store, dbAcc);
}

// ---------------------------------------------------------------------------
// 3. Festival Sign (`yy_sf_sign_cfg`) — 23675, 23676
// ---------------------------------------------------------------------------
function getFestSignProgressRows(config, actId) {
  const s3 = readConfig(config, "yy_sf_sign_cfg")?.["3"] || {};
  const all = Object.values(s3).filter((r) => r && toNum(r.t2a3sk_id, 0) > 0);
  let matched = all.filter((r) => toNum(r.a2c3t_id, 0) === actId);
  if (!matched.length) {
    const firstAct = all[0] ? toNum(all[0].a2c3t_id, 0) : 0;
    matched = firstAct ? all.filter((r) => toNum(r.a2c3t_id, 0) === firstAct) : [];
  }
  return matched.sort((a, b) => toNum(a.v2a3l, 0) - toNum(b.v2a3l, 0));
}

function ensureFestSignState(coreC, actId, curDayNum) {
  const key = String(actId);
  if (!coreC.festSign[key] || typeof coreC.festSign[key] !== "object") {
    coreC.festSign[key] = { startDayNum: curDayNum, signedDays: [], claimedProgress: {} };
  }
  const st = coreC.festSign[key];
  if (!Number.isFinite(st.startDayNum)) st.startDayNum = curDayNum;
  if (!Array.isArray(st.signedDays)) st.signedDays = [];
  if (!st.claimedProgress || typeof st.claimedProgress !== "object") st.claimedProgress = {};
  const curDay = clampInt(curDayNum - st.startDayNum + 1, 1, FEST_SIGN_DAILY_REWARDS.length);
  return { st, curDay };
}

// ---------------------------------------------------------------------------
// 4. Wish Recruit (`yy_sf_recruit_cfg` + `a4c5tivity_gift_cfg`) — 23680..23683
// ---------------------------------------------------------------------------
function getWishGifts(config, actId) {
  const s3 = readConfig(config, "yy_sf_recruit_cfg")?.["3"] || {};
  const g2 = readConfig(config, "a4c5tivity_gift_cfg")?.["2"] || {};
  let rows = Object.values(s3).filter((r) => toNum(r?.a2c3t_id, 0) === actId);
  if (!rows.length) {
    rows = Object.values(s3).filter((r) => toNum(r?.a2c3t_id, 0) === DEFAULT_WISH_ACT);
  }
  const out = [];
  for (const r of rows) {
    const giftId = toNum(r?.g2i3ft_id, 0);
    const g = g2[String(giftId)];
    if (!giftId || !g) continue;
    const sellPrice = Math.max(0, toNum(g.s2e3ll_price, 0));
    const sellBid = Math.max(1, toNum(g.s2e3ll_bid, 1));
    const chargeId = Math.max(0, toNum(g.c2h3arge_id, 0));
    out.push({
      giftId,
      resetType: toNum(r.r2e3set_type, 2),
      name: String(g.g2i3ft_name || `礼包${giftId}`),
      buyLev: clampInt(g.b2u3y_lev, 1, 32767),
      limit: clampInt(g.l2i3mit_num, 1, 32767),
      chargeId,
      loss: chargeId === 0 && sellPrice > 0 ? [{ id: sellBid, num: sellPrice }] : [],
      gain: parseAwardTuples(g.a2w3ard),
    });
  }
  return out.sort((a, b) => a.giftId - b.giftId);
}

function ensureWishState(coreC, actId, today, config) {
  const key = String(actId);
  const heroPool = heroBaseIdsFromCfg(config);
  if (!coreC.wishRecruit[key] || typeof coreC.wishRecruit[key] !== "object") {
    coreC.wishRecruit[key] = {
      dayKey: today,
      selectId: heroPool[0] || DEFAULT_WISH_HERO_IDS[0],
      recordId: 1,
      todayTimes: 0,
      goldTimes: 0,
      ensureTimes: 50,
      totalTimes: 0,
      giftBuys: {},
    };
  }
  const st = coreC.wishRecruit[key];
  if (!st.giftBuys || typeof st.giftBuys !== "object") st.giftBuys = {};
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.todayTimes = 0;
    st.goldTimes = 0;
    const gifts = getWishGifts(config, actId);
    for (const g of gifts) {
      if (g.resetType === 1) delete st.giftBuys[String(g.giftId)];
    }
  }
  if (toNum(st.ensureTimes, 0) <= 0) st.ensureTimes = 50;
  if (toNum(st.selectId, 0) <= 0) st.selectId = heroPool[0] || DEFAULT_WISH_HERO_IDS[0];
  return { st, heroPool };
}

// ---------------------------------------------------------------------------
// 5. Linkage Order / New Year Battle Pass (`yy_byp_token_cfg`) — 23685..23688
// ---------------------------------------------------------------------------
function getLOrderCfg(config, actId) {
  const cfg = readConfig(config, "yy_byp_token_cfg");
  const s1 = cfg?.["1"] || {};
  const s2 = cfg?.["2"] || {};
  const s3 = cfg?.["3"] || {};
  const s4 = cfg?.["4"] || {};
  const limitCount = Math.max(1, toNum(s1.limit_count?.v2a3l, 5));
  let rows = Object.values(s2).filter((r) => toNum(r?.a2c3tivity_id, 0) === actId);
  if (!rows.length) {
    rows = Object.values(s2).filter((r) => toNum(r?.a2c3tivity_id, 0) === DEFAULT_LORDER_ACT);
  }
  rows.sort((a, b) => toNum(a.l2e3v, 0) - toNum(b.l2e3v, 0) || toNum(a.i2d, 0) - toNum(b.i2d, 0));
  const expCfg = s3[String(actId)] || s3[String(DEFAULT_LORDER_ACT)] || { c2o3st: 2000, b2u3y_exp: 1, e2x3p: 0 };
  let taskCfg = null;
  for (const r of Object.values(s4)) {
    if (toNum(r?.a2c3t_id, 0) === actId) {
      taskCfg = r;
      break;
    }
  }
  if (!taskCfg) taskCfg = Object.values(s4)[0] || null;
  return { limitCount, rows, expCfg, taskCfg };
}

function ensureLOrderState(coreC, actId, today, week, player = null, expCfg = null) {
  const key = String(actId);
  if (!coreC.lOrder[key] || typeof coreC.lOrder[key] !== "object") {
    coreC.lOrder[key] = {
      dayKey: today,
      weekKey: week,
      lev: 1,
      exp: 0,
      stage: 1,
      buyStatue: 0,
      dayCount: 0,
      weekCount: 0,
      taskStatus: 0,
      claimedFree: {},
      claimedCharge: {},
    };
  }
  const st = coreC.lOrder[key];
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.dayCount = 0;
    if (st.taskStatus === 2) st.taskStatus = 0;
  }
  if (st.weekKey !== week) {
    st.weekKey = week;
    st.weekCount = 0;
  }
  if (!st.claimedFree || typeof st.claimedFree !== "object") st.claimedFree = {};
  if (!st.claimedCharge || typeof st.claimedCharge !== "object") st.claimedCharge = {};
  const chargeId = toNum(expCfg?.c2h3arge, 0);
  if (chargeId > 0 && toNum(getPurchasedMap(player)[String(chargeId)], 0) > 0) {
    st.buyStatue = 1;
  }
  if (toNum(st.exp, 0) < toNum(st.lev, 0)) st.exp = toNum(st.lev, 0);
  return st;
}

// ---------------------------------------------------------------------------
// 6. New Year Red Bag Lottery (`yy_red_bag_cfg`) — 23691, 23692
// ---------------------------------------------------------------------------
function getRedBagCfg(config, actId) {
  const cfg = readConfig(config, "yy_red_bag_cfg");
  const s1 = cfg?.["1"] || {};
  const s2 = cfg?.["2"] || {};
  const cost = parseAwardTuples(s1.c2o3st?.v2a3lue);
  const costItems = cost.length ? cost : [{ id: DEFAULT_RED_BAG_TICKET, num: 1 }];
  let tasks = Object.values(s2).filter((r) => toNum(r?.a2c3t_id, 0) === actId);
  if (!tasks.length) {
    tasks = Object.values(s2).filter((r) => toNum(r?.a2c3t_id, 0) === DEFAULT_RED_BAG_ACT);
  }
  return { costItems, tasks };
}

function ensureNyLotteryState(coreC, actId, today, player = null, ms = Date.now()) {
  const key = String(actId);
  if (!coreC.nyLottery[key] || typeof coreC.nyLottery[key] !== "object") {
    coreC.nyLottery[key] = { dayKey: today, tasks: {}, lotteryCount: 0, totalWon: 0 };
  }
  const st = coreC.nyLottery[key];
  if (!st.tasks || typeof st.tasks !== "object") st.tasks = {};
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.tasks = {};
  }
  if (player) {
    // Task 2: daily activity >= 150 (from core.tasks.activity.active)
    const activeVal = getDailyActiveValue(player, ms);
    const t2 = st.tasks["2"] || { value: 0, status: 0 };
    if (t2.status !== 2) {
      t2.value = Math.max(toNum(t2.value, 0), activeVal);
      if (t2.value >= 150) t2.status = 1;
      st.tasks["2"] = t2;
    }
    // Task 3: daily charge >= 120 (from economy.dailyCharge.charged)
    const chargedVal = getDailyChargedValue(player, ms);
    const t3 = st.tasks["3"] || { value: 0, status: 0 };
    if (t3.status !== 2) {
      t3.value = Math.max(toNum(t3.value, 0), chargedVal);
      if (t3.value >= 120) t3.status = 1;
      st.tasks["3"] = t3;
    }
  }
  return st;
}

// ---------------------------------------------------------------------------
// 7. Event Calendar (`yy_act_calendar_cfg`) — 23695, 23696
// ---------------------------------------------------------------------------
function getCalendarReward(config, actId) {
  const s2 = readConfig(config, "yy_act_calendar_cfg")?.["2"] || {};
  let row = Object.values(s2).find((r) => toNum(r?.a2c3t_id, 0) === actId);
  if (!row) row = s2["1"] || Object.values(s2)[0];
  const items = parseAwardTuples(row?.r2e3ward);
  return items.length ? items : [{ id: 1, num: 66 }, { id: 2, num: 6666 }];
}

function ensureCalendarState(coreC, actId, today) {
  const key = String(actId);
  if (!coreC.calendar[key] || typeof coreC.calendar[key] !== "object") {
    coreC.calendar[key] = { dayKey: today, signed: 0 };
  }
  const st = coreC.calendar[key];
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.signed = 0;
  }
  return st;
}

// ---------------------------------------------------------------------------
// 8. Share Tasks (`yy_act_share_cfg`) — 23697, 23698, 23699
// ---------------------------------------------------------------------------
function getShareTasks(config) {
  const s2 = readConfig(config, "yy_act_share_cfg")?.["2"] || {};
  return Object.values(s2)
    .filter((r) => r && toNum(r.t2a3sk_id, 0) > 0)
    .sort((a, b) => toNum(a.t2a3sk_id, 0) - toNum(b.t2a3sk_id, 0));
}

function ensureShareState(coreC, actId) {
  const key = String(actId);
  if (!coreC.share[key] || typeof coreC.share[key] !== "object") {
    coreC.share[key] = { lastShareDay: "", shareCount: 0, claimedIds: {} };
  }
  const st = coreC.share[key];
  if (!st.claimedIds || typeof st.claimedIds !== "object") st.claimedIds = {};
  return st;
}

// ---------------------------------------------------------------------------
// 9. Hero Acc Gift (`yy_hero_acc_gift_cfg`) — 32300, 32301
// ---------------------------------------------------------------------------
function getHeroAccRows(config, actId) {
  const s2 = readConfig(config, "yy_hero_acc_gift_cfg")?.["2"] || {};
  let rows = Object.values(s2).filter((r) => toNum(r?.a2c3tivity_id, 0) === actId);
  if (!rows.length) {
    rows = Object.values(s2).filter((r) => toNum(r?.a2c3tivity_id, 0) === DEFAULT_HERO_ACC_ACT);
  }
  return rows.sort((a, b) => toNum(a.key_id, 0) - toNum(b.key_id, 0));
}

function ensureHeroAccState(coreC, actId, today, rows, player = null, ms = Date.now()) {
  const key = String(actId);
  if (!coreC.heroAcc[key] || typeof coreC.heroAcc[key] !== "object") {
    coreC.heroAcc[key] = { dayKey: today, todayCharge: 0, completedDays: 0, lastCountedDay: "", claimedIds: {} };
  }
  const st = coreC.heroAcc[key];
  if (!st.claimedIds || typeof st.claimedIds !== "object") st.claimedIds = {};
  const dailyRow = rows[0];
  const dailyTarget = Math.max(1, toNum(dailyRow?.v2a3lue, 680));
  if (st.dayKey !== today) {
    // Credit the previous day if it reached the daily target and was not yet counted.
    if (toNum(st.todayCharge, 0) >= dailyTarget && st.lastCountedDay !== st.dayKey) {
      st.completedDays = toNum(st.completedDays, 0) + 1;
      st.lastCountedDay = st.dayKey;
    }
    st.dayKey = today;
    st.todayCharge = 0;
    if (dailyRow) delete st.claimedIds[String(toNum(dailyRow.key_id, 0))];
  }
  if (player) {
    const econCharged = getDailyChargedValue(player, ms);
    if (econCharged > toNum(st.todayCharge, 0)) st.todayCharge = econCharged;
  }
  if (toNum(st.todayCharge, 0) >= dailyTarget && st.lastCountedDay !== today) {
    st.completedDays = toNum(st.completedDays, 0) + 1;
    st.lastCountedDay = today;
  }
  return st;
}

// ---------------------------------------------------------------------------
// 10. Multi-Task Token (`yy_multi_task_token_cfg`) — 32305, 32306, 32307
// ---------------------------------------------------------------------------
function getMultiTokenCfg(config, actId) {
  const s4 = readConfig(config, "yy_multi_task_token_cfg")?.["4"] || {};
  const expRow = s4[String(actId)] || Object.values(s4)[0] || { c2o3st: 100, b2u3y_exp: 1 };
  const costPer = Math.max(1, toNum(expRow.c2o3st, 100));
  const buyExp = Math.max(1, toNum(expRow.b2u3y_exp, 1));
  const gradeList = [
    { grade: 1, charge_id: 106301 },
    { grade: 2, charge_id: 106501 },
  ];
  const tiers = [];
  for (let i = 1; i <= 10; i++) {
    tiers.push({
      giftId: i,
      giftLev: i,
      freeAward: [{ id: 20300300, num: 10 }],
      grade1Award: [{ id: 1, num: 50 * i }],
      grade2Award: [{ id: 20210620, num: 1 }],
    });
  }
  return { costPer, buyExp, gradeList, tiers };
}

function ensureMultiTokenState(coreC, actId, player = null, cfg = null) {
  const key = String(actId);
  if (!coreC.multiToken[key] || typeof coreC.multiToken[key] !== "object") {
    coreC.multiToken[key] = { lev: 1, exp: 0, stage: 1, unlockedGrades: { "0": 1 }, claimed: {} };
  }
  const st = coreC.multiToken[key];
  if (!st.unlockedGrades || typeof st.unlockedGrades !== "object") st.unlockedGrades = { "0": 1 };
  st.unlockedGrades["0"] = 1;
  if (player && cfg?.gradeList) {
    const purchased = getPurchasedMap(player);
    for (const g of cfg.gradeList) {
      if (g.charge_id > 0 && toNum(purchased[String(g.charge_id)], 0) > 0) {
        st.unlockedGrades[String(g.grade)] = 1;
      }
    }
  }
  if (!st.claimed || typeof st.claimed !== "object") st.claimed = {};
  if (Array.isArray(cfg?.tiers) && cfg.tiers.length) {
    st.stage = Math.max(1, cfg.tiers.filter((t) => toNum(st.lev, 1) >= t.giftLev).length || 1);
  }
  return st;
}

// ---------------------------------------------------------------------------
// 11. TD Limit Tasks (`td_task_cfg`) — 32311, 32312
// ---------------------------------------------------------------------------
function getTdTaskRows(config, actId) {
  const s2 = readConfig(config, "td_task_cfg")?.["2"] || {};
  let rows = Object.values(s2).filter((r) => toNum(r?.a2c3t_id, 0) === actId);
  if (!rows.length) {
    rows = Object.values(s2).filter((r) => toNum(r?.a2c3t_id, 0) === DEFAULT_TD_TASK_ACT);
  }
  return rows.sort((a, b) => toNum(a.t2a3sk_id, 0) - toNum(b.t2a3sk_id, 0));
}

function deriveTdTaskProgress(player, ms) {
  const td = player?.state?.towerdef?.td;
  const active = getDailyActiveValue(player, ms);
  const lev = Math.max(1, toNum(td?.lev, 1));
  let boxCount = 0;
  for (const rec of Object.values(td?.stages || {})) {
    if (Array.isArray(rec?.award_ids)) boxCount += rec.award_ids.length;
  }
  let maxEquipLv = 0;
  for (const slot of Object.values(td?.equips || {})) {
    maxEquipLv = Math.max(maxEquipLv, toNum(slot?.pos_level, 0));
  }
  let magicMasterLv = 0;
  for (const m of Object.values(td?.magics || {})) {
    magicMasterLv += toNum(m?.lv, 0);
  }
  return { active, lev, boxCount, maxEquipLv, magicMasterLv };
}

function ensureTdTaskState(coreC, actId, today, rows, player = null, ms = Date.now()) {
  const key = String(actId);
  if (!coreC.tdTask[key] || typeof coreC.tdTask[key] !== "object") {
    coreC.tdTask[key] = { dayKey: today, progress: {}, claimedIds: {} };
  }
  const st = coreC.tdTask[key];
  if (!st.progress || typeof st.progress !== "object") st.progress = {};
  if (!st.claimedIds || typeof st.claimedIds !== "object") st.claimedIds = {};
  if (st.dayKey !== today) {
    st.dayKey = today;
    for (const r of rows) {
      if (toNum(r.tab, 0) === 1 && !String(r.d2e3sc || "").includes("不重置")) {
        const tid = String(toNum(r.t2a3sk_id, 0));
        delete st.progress[tid];
        delete st.claimedIds[tid];
      }
    }
  }
  const derived = deriveTdTaskProgress(player, ms);
  for (const r of rows) {
    const tid = String(toNum(r.t2a3sk_id, 0));
    const tab = toNum(r.tab, 0);
    const desc = String(r.d2e3sc || "");
    const target = Math.max(1, toNum(r.v2a3l, 1));
    let val = 0;
    if (tab === 1 && desc.includes("登录")) val = target;
    else if (tab === 1 && desc.includes("活跃度")) val = derived.active;
    else if (tab === 2) val = derived.lev;
    else if (tab === 3) val = derived.boxCount;
    else if (tab === 4) val = derived.maxEquipLv;
    else if (tab === 5) val = derived.magicMasterLv;
    else if (desc.includes("登录")) val = target;
    if (val > toNum(st.progress[tid], 0)) st.progress[tid] = val;
  }
  return st;
}

// ---------------------------------------------------------------------------
// 12. Lucky Cat (`yy_lucky_cat_cfg`) — 32325..32328
// ---------------------------------------------------------------------------
function getLuckyCatCfg(config, actId) {
  const cfg = readConfig(config, "yy_lucky_cat_cfg");
  const s1 = cfg?.["1"] || {};
  const s2 = cfg?.["2"] || {};
  const s3 = cfg?.["3"] || {};
  const s4 = cfg?.["4"] || {};
  const s5 = cfg?.["5"] || {};
  const itemId = toNum(s1.i2t3em_id?.v2a3l, DEFAULT_LUCKY_CAT_ITEM);
  let chargeTiers = Object.values(s2).filter((r) => toNum(r?.a2c3tivity_id, 0) === actId);
  if (!chargeTiers.length) chargeTiers = Object.values(s2);
  chargeTiers.sort((a, b) => toNum(a.c2o3unt, 0) - toNum(b.c2o3unt, 0));
  let tiers = Object.values(s3).filter((r) => toNum(r?.a2c3tivity_id, 0) === actId);
  if (!tiers.length) tiers = Object.values(s3);
  let gifts = Object.values(s5).filter((r) => toNum(r?.a2c3t_id, 0) === actId);
  if (!gifts.length) gifts = Object.values(s5);
  return { itemId, chargeTiers, tiers, muts: s4, gifts };
}

function ensureLuckyCatState(coreC, actId, player = null, cfg = null) {
  const key = String(actId);
  if (!coreC.luckyCat[key] || typeof coreC.luckyCat[key] !== "object") {
    coreC.luckyCat[key] = { num: 0, chargeVal: 0, lotteryTimes: 0, giftBuys: {}, claimedChargeTiers: {}, log: [] };
  }
  const st = coreC.luckyCat[key];
  if (!st.giftBuys || typeof st.giftBuys !== "object") st.giftBuys = {};
  if (!st.claimedChargeTiers || typeof st.claimedChargeTiers !== "object") st.claimedChargeTiers = {};
  if (!Array.isArray(st.log)) st.log = [];
  if (player) {
    const coreCharge = Math.max(0, toNum(player?.state?.core?.chargeGold, 0));
    if (coreCharge > toNum(st.chargeVal, 0)) st.chargeVal = coreCharge;
    if (Array.isArray(cfg?.chargeTiers)) {
      for (const ct of cfg.chargeTiers) {
        const tid = String(toNum(ct?.i2d, 0));
        const need = Math.max(1, toNum(ct?.c2o3unt, 1));
        if (tid !== "0" && !st.claimedChargeTiers[tid] && toNum(st.chargeVal, 0) >= need) {
          st.claimedChargeTiers[tid] = 1;
          st.num = toNum(st.num, 0) + Math.max(1, toNum(ct?.lottery_num, 1));
        }
      }
    }
  }
  return st;
}

// ---------------------------------------------------------------------------
// 13. Gh Seven Hero (`yy_seven_hero_cfg`) — 32330
// ---------------------------------------------------------------------------
function getSevenHeroRows(config, actId) {
  const s2 = readConfig(config, "yy_seven_hero_cfg")?.["2"] || {};
  return Object.values(s2)
    .filter((r) => r && toNum(r.a2c3t_id, 0) === actId && toNum(r.i2d, 0) > 0)
    .sort((a, b) => toNum(a.i2d, 0) - toNum(b.i2d, 0));
}

// ---------------------------------------------------------------------------
// 14. Treasure Dice Board (`yy_roll_dice_cfg`) — 32335..32338, 32340
// ---------------------------------------------------------------------------
function ensureDiceState(coreC, actId, today) {
  const key = String(actId);
  if (!coreC.dice[key] || typeof coreC.dice[key] !== "object") {
    coreC.dice[key] = {
      dayKey: today,
      process: 0,
      round: 1,
      pos: 0,
      normalDice: [],
      claimedProgress: {},
    };
  }
  const st = coreC.dice[key];
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.dailyRolls = 0;
  }
  if (!Number.isFinite(Number(st.dailyRolls))) st.dailyRolls = 0;
  if (!Array.isArray(st.normalDice)) st.normalDice = [];
  if (!st.claimedProgress || typeof st.claimedProgress !== "object") st.claimedProgress = {};
  st.round = Math.max(1, toNum(st.round, 1));
  st.pos = ((toNum(st.pos, 0) % DICE_BOARD_SIZE) + DICE_BOARD_SIZE) % DICE_BOARD_SIZE;
  return st;
}

function advanceDicePos(ctx, st, steps) {
  const oldPos = ((toNum(st.pos, 0) % DICE_BOARD_SIZE) + DICE_BOARD_SIZE) % DICE_BOARD_SIZE;
  let total = oldPos + steps;
  while (total >= DICE_BOARD_SIZE) {
    total -= DICE_BOARD_SIZE;
    st.round = clampInt(st.round + 1, 1, 127);
  }
  let pos = total;
  let bonusProcess = steps * 10;

  // Apply tile effect described in yy_roll_dice_cfg[2]
  const tileCfg = readConfig(ctx.config, "yy_roll_dice_cfg")?.["2"] || {};
  const desc = String(tileCfg[String(pos)]?.d2e3sc || "");
  if (desc === "积分+100") bonusProcess += 100;
  else if (desc === "积分+200") bonusProcess += 200;
  else if (desc === "前进3步") {
    const moved = pos + 3;
    if (moved >= DICE_BOARD_SIZE) st.round = clampInt(st.round + 1, 1, 127);
    pos = moved % DICE_BOARD_SIZE;
  } else if (desc === "后退3步") {
    pos = ((pos - 3) % DICE_BOARD_SIZE + DICE_BOARD_SIZE) % DICE_BOARD_SIZE;
  }

  st.pos = pos;
  st.process = clampInt(toNum(st.process, 0) + bonusProcess, 0, 32767);

  // Grant newly crossed milestone rewards idempotently
  const grants = [{ id: 2, num: steps * 500 }];
  for (const ms of DICE_PROGRESS_MILESTONES) {
    if (st.process >= ms.need && !st.claimedProgress[String(ms.id)]) {
      st.claimedProgress[String(ms.id)] = 1;
      grants.push(...ms.reward);
    }
  }
  grantItems(ctx, grants);
  return pos;
}

export default {
  async register(dispatch, deps) {
    const protocol = deps.protocol;

    const defs = [
      // ---- 1. Linkage Boss (yy_byp_boss_cfg) ----
      {
        id: 23650,
        status: "implemented",
        note: "Linkage boss status from yy_byp_boss_cfg",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, DEFAULT_LB_BOSS_ACT) || DEFAULT_LB_BOSS_ACT;
          const cfg = getLbBossCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLbBossState(coreC, actId, todayKey(nowMs(ctx)));
          const reward = cfg.rewards.map((r) => {
            const rid = toNum(r.i2d, 0);
            const need = toNum(r.hurt, 0);
            const state = st.claimedIds[String(rid)] ? 2 : st.todayAccHurt >= need ? 1 : 0;
            return { id: rid, hurt: toInt64Str(need), state };
          });
          return fillReply(protocol, 23650, {
            act_id: actId,
            boss_list: [{ boss_id: cfg.bossId }],
            max_history_hurt: toInt64Str(st.maxHistoryHurt),
            today_acc_hurt: toInt64Str(st.todayAccHurt),
            soul_lv: Math.max(0, toNum(st.soulLv, 1)),
            skill: Math.max(1, toNum(st.skill, cfg.skillId)),
            reward,
            wave: clampInt(st.wave, 1, cfg.maxWave),
            dan_list: [],
          });
        },
      },
      {
        id: 23651,
        status: "implemented",
        note: "Linkage boss challenge via simulateBattle (yy_byp_boss_cfg[1,4], battle_type=97), replay saved, rank updated, and 23655 replay pushed",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          if (actId <= 0) return fillReply(protocol, 23651, failCode("活动不存在", { hurt: "0~0" }));
          const cfg = getLbBossCfg(ctx.config, actId);
          const bossId = toNum(ctx.data?.boss_id, cfg.bossId) || cfg.bossId;
          const coreC = getCoreC(ctx.player);
          const st = ensureLbBossState(coreC, actId, todayKey(nowMs(ctx)));
          const brief = safePlayerBrief(ctx.player);
          const baseFc = Math.max(brief.fc, toNum(coreC.lbFc, 0));
          const skillRow = cfg.gainRows.find((r) => toNum(r.soul_level, -1) === toNum(st.soulLv, 1));
          const atkBonusPct = skillRow?.b2a3se_attr?.["27"] ? toNum(skillRow.b2a3se_attr["27"], 0) / 100 : 25;

          const { acc: dbAcc, db } = loadActDb(ctx.store);
          const replayId = db.nextReplayId++;
          const atkHeroes = resolveLbLineupHeroes(ctx.player, ctx.config, coreC);
          const sim = simulateBattle({
            player: ctx.player,
            config: ctx.config,
            atkHeroes: atkHeroes.length > 0 ? atkHeroes : undefined,
            atkFc: baseFc,
            atkBonusPct,
            defHeroes: [{
              i2d: 9001,
              b2a3se_id: bossId,
              n2a3me: "联动BOSS",
              l2e3vel: Math.max(1, toNum(coreC.lbLev, brief.level)),
              s2t3ar: 10,
              s2t3age: 5,
              f2c: Math.max(5000, Math.round(baseFc * 0.6)),
              a2t3tr_list: [
                { k2e3y: 2, v2a3lue: Math.max(25000, baseFc * 3) },
                { k2e3y: 3, v2a3lue: Math.max(10, Math.round(baseFc * 0.01)) },
                { k2e3y: 4, v2a3lue: Math.max(5, Math.round(baseFc * 0.008)) },
                { k2e3y: 5, v2a3lue: 10 },
              ],
            }],
            monId: bossId,
            enemyName: "联动BOSS",
            isBoss: true,
            maxRounds: cfg.battleRound,
            playId: replayId,
            battleType: 58, // bc1eBzZdTp.linkageboss
            seed: brief.id * 100003 + actId + replayId,
            saveReplay: true,
          });
          const hurt = Math.max(1000, sim.totalDamageDealt);
          st.todayAccHurt += hurt;
          st.lastHurt = hurt;
          st.lastReplayId = replayId;
          st.lastChallengeAt = nowSec(ctx);
          if (st.todayAccHurt > st.maxHistoryHurt) st.maxHistoryHurt = st.todayAccHurt;
          let wave = 1;
          let acc = 0;
          for (const wr of cfg.waveRows) {
            acc += toNum(wr.s2c3ore, 1000);
            if (st.todayAccHurt >= acc) wave = Math.min(cfg.maxWave, toNum(wr.w2a3ve, wave) + 1);
          }
          st.wave = Math.max(toNum(st.wave, 1), clampInt(wave, 1, cfg.maxWave));
          savePlayer(ctx);

          const rKey = String(actId);
          if (!db.lbRanks[rKey] || typeof db.lbRanks[rKey] !== "object") db.lbRanks[rKey] = {};
          const pKey = String(brief.id);
          const prev = db.lbRanks[rKey][pKey];
          db.lbRanks[rKey][pKey] = {
            playerId: brief.id,
            serverId: playerServerId(ctx.player),
            name: brief.name,
            lev: brief.level,
            show: playerShow(ctx.player),
            historyScore: Math.max(toNum(prev?.historyScore, 0), st.maxHistoryHurt),
            officer: playerOfficer(ctx.player),
            updatedAt: nowSec(ctx),
          };
          saveGlobalDb(ctx.store, dbAcc);

          const push23655 = {
            result: sim.resultCode,
            reward: [],
            replay_id: toInt64Str(sim.playId),
            battle_type: 58,
            round_end: clampInt(sim.roundEnd, 1, 255),
            round_max: clampInt(sim.roundMax, 1, 255),
            objects: sim.o2b3jects,
            p_stat: sim.p2_3stat,
            hurt: toInt64Str(hurt),
            max_history_hurt: toInt64Str(st.maxHistoryHurt),
            act_id: actId,
            add_score: clampInt(hurt, 0, 2147483647),
            wave: clampInt(st.wave, 1, cfg.maxWave),
          };
          if (typeof ctx.send === "function") {
            ctx.send(30001, build30001Packet(sim, { battleType: 58 }));
            ctx.send(23655, push23655);
          } else if (ctx.session && typeof ctx.session.send === "function") {
            ctx.session.send(30001, fillReply(protocol, 30001, build30001Packet(sim, { battleType: 58 })));
            ctx.session.send(23655, fillReply(protocol, 23655, push23655));
          }

          return fillReply(protocol, 23651, okCode({ hurt: toInt64Str(hurt) }));
        },
      },
      {
        id: 23652,
        status: "implemented",
        note: "Linkage boss claim all eligible daily hurt rewards",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          if (actId <= 0) return fillReply(protocol, 23652, failCode("活动不存在"));
          const cfg = getLbBossCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLbBossState(coreC, actId, todayKey(nowMs(ctx)));
          const toGrant = [];
          let claimedCount = 0;
          for (const r of cfg.rewards) {
            const rid = String(toNum(r.i2d, 0));
            const need = toNum(r.hurt, 0);
            if (!st.claimedIds[rid] && st.todayAccHurt >= need) {
              const items = resolveLbRewardItems(r, cfg, actId);
              toGrant.push(...items);
              st.claimedIds[rid] = 1;
              claimedCount++;
            }
          }
          if (!claimedCount) return fillReply(protocol, 23652, failCode("暂无可领取奖励"));
          grantItems(ctx, toGrant);
          savePlayer(ctx);
          return fillReply(protocol, 23652, okCode());
        },
      },
      {
        id: 23654,
        status: "implemented",
        note: "Linkage boss global personal ranking from actCoreCDb",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, DEFAULT_LB_BOSS_ACT) || DEFAULT_LB_BOSS_ACT;
          const brief = safePlayerBrief(ctx.player);
          const { db } = loadActDb(ctx.store);
          const { list, myPos, myScore } = computePlayerRankList(db.lbRanks[String(actId)], brief.id);
          return fillReply(protocol, 23654, {
            rank_list: list,
            pos: myPos,
            history_score: toInt64Str(myScore),
            act_id: actId,
          });
        },
      },
      {
        id: 23657,
        status: "implemented",
        note: "Linkage boss lineup save using real hero f2c / heroPower and consumed by 23651 simulateBattle",
        fn(ctx) {
          const coreC = getCoreC(ctx.player);
          const { saved, fc, lev } = computeLbLineupPower(ctx.player, ctx.config, ctx.data?.list);
          coreC.lbLineup = saved;
          coreC.lbFc = fc;
          coreC.lbLev = lev;
          savePlayer(ctx);
          return fillReply(protocol, 23657, { fc: toInt64Str(fc), lev });
        },
      },

      // ---- 2. New Year Boss (yy_sf_nian_cfg) ----
      {
        id: 23662,
        status: "implemented",
        note: "Nian boss daily hurt reward claim from yy_sf_nian_cfg[5] (synced with battle/boss.js 23661)",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          if (actId <= 0) return fillReply(protocol, 23662, failCode("活动不存在"));
          const cfg = getNyBossCfg(ctx.config);
          const coreC = getCoreC(ctx.player);
          const st = ensureNyBossState(coreC, actId, todayKey(nowMs(ctx)), ctx.player, nowMs(ctx));
          const toGrant = [];
          let count = 0;
          for (const r of cfg.rewards) {
            const rid = String(toNum(r.i2d, 0));
            const need = toNum(r.hurt, 0);
            if (!st.claimedIds[rid] && st.maxTodayHurt >= need) {
              toGrant.push(...resolveLbRewardItems(r, cfg, actId));
              st.claimedIds[rid] = 1;
              count++;
            }
          }
          if (!count) return fillReply(protocol, 23662, failCode("暂无可领取奖励"));
          grantItems(ctx, toGrant);
          savePlayer(ctx);
          return fillReply(protocol, 23662, okCode());
        },
      },
      {
        id: 23664,
        status: "implemented",
        note: "Nian boss personal ranking from actCoreCDb (synced with battle/boss.js 23661)",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          syncNyBossRankFromBattle(ctx, actId, todayKey(nowMs(ctx)));
          const brief = safePlayerBrief(ctx.player);
          const { db } = loadActDb(ctx.store);
          const { list, myPos, myScore } = computePlayerRankList(db.nyPlayerRanks[String(actId)], brief.id);
          return fillReply(protocol, 23664, {
            rank_list: list,
            pos: myPos,
            history_score: toInt64Str(myScore),
            act_id: actId,
          });
        },
      },
      {
        id: 23665,
        status: "implemented",
        note: "Nian boss guild ranking from actCoreCDb + read-only social DB (synced with 23661)",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          syncNyBossRankFromBattle(ctx, actId, todayKey(nowMs(ctx)));
          const brief = safePlayerBrief(ctx.player);
          const { db } = loadActDb(ctx.store);
          const social = readSocialDb(ctx.store);
          const gMap = db.nyGuildRanks[String(actId)] || {};
          const rows = Object.values(gMap)
            .filter((r) => r && toNum(r.guildId, 0) > 0)
            .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0));
          let myPos = 0;
          let myScore = 0;
          let myFlag = toNum(social.guilds[String(brief.guildId)]?.flag, 0);
          const list = [];
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const gid = toNum(r.guildId, 0);
            const pos = i + 1;
            const sc = Math.max(0, toNum(r.score, 0));
            const sGuild = social.guilds[String(gid)];
            const flag = clampInt(r.flag ?? sGuild?.flag, -128, 127);
            if (gid === brief.guildId && brief.guildId > 0) {
              myPos = pos;
              myScore = sc;
              myFlag = flag;
            }
            if (i < 50) {
              list.push({
                guild_id: toInt64Str(gid),
                server_id: Math.max(1, toNum(r.serverId, 1)),
                name: String(r.name || sGuild?.name || `公会${gid}`),
                flag,
                score: toInt64Str(sc),
                pos,
              });
            }
          }
          return fillReply(protocol, 23665, {
            rank_list: list,
            pos: myPos,
            score: toInt64Str(myScore),
            flag: clampInt(myFlag, -128, 127),
            act_id: actId,
          });
        },
      },
      {
        id: 23666,
        status: "implemented",
        note: "Nian boss guild members ranking joining read-only social DB & actCoreCDb",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          syncNyBossRankFromBattle(ctx, actId, todayKey(nowMs(ctx)));
          const brief = safePlayerBrief(ctx.player);
          const { db } = loadActDb(ctx.store);
          const pRanks = db.nyPlayerRanks[String(actId)] || {};
          const social = readSocialDb(ctx.store);
          const guild = brief.guildId > 0 ? social.guilds[String(brief.guildId)] : null;
          let rawMembers = [];
          if (guild && Array.isArray(guild.members)) {
            rawMembers = guild.members.map((m) => {
              const pid = toNum(m?.id ?? m?.player_id ?? m?.playerId, 0);
              const pr = pRanks[String(pid)];
              return {
                player_id: pid,
                name: String(m?.name || pr?.name || `玩家${pid}`),
                lev: clampInt(m?.lev ?? m?.level ?? pr?.lev ?? 1, 1, 65535),
                post: clampInt(m?.post ?? 0, 0, 255),
                show: Array.isArray(pr?.show) ? pr.show : [],
                officer: clampInt(pr?.officer ?? 0, -128, 127),
                score: Math.max(0, toNum(pr?.historyScore, 0)),
              };
            });
          } else if (brief.id > 0) {
            const pr = pRanks[String(brief.id)];
            rawMembers = [{
              player_id: brief.id,
              name: brief.name,
              lev: brief.level,
              post: 0,
              show: playerShow(ctx.player),
              officer: playerOfficer(ctx.player),
              score: Math.max(0, toNum(pr?.historyScore, 0)),
            }];
          }
          rawMembers.sort((a, b) => b.score - a.score || a.player_id - b.player_id);
          let myPos = 0;
          let myScore = 0;
          const members = rawMembers.map((m, idx) => {
            const pos = idx + 1;
            if (m.player_id === brief.id) {
              myPos = pos;
              myScore = m.score;
            }
            return {
              player_id: toInt64Str(m.player_id),
              name: m.name,
              lev: m.lev,
              post: m.post,
              show: m.show,
              officer: m.officer,
              score: toInt64Str(m.score),
              pos,
            };
          });
          return fillReply(protocol, 23666, {
            members,
            pos: myPos,
            score: toInt64Str(myScore),
            act_id: actId,
          });
        },
      },

      // ---- 3. Festival Sign (yy_sf_sign_cfg) ----
      {
        id: 23675,
        status: "partial",
        note: "Festival sign info (sheet 3 milestones real; daily grid uses defaults as sheets 1/2 absent)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 10011270) || 10011270;
          const coreC = getCoreC(ctx.player);
          const { st, curDay } = ensureFestSignState(coreC, actId, dayNumber(nowMs(ctx)));
          savePlayer(ctx);
          const list = FEST_SIGN_DAILY_REWARDS.map((item, idx) => ({
            only_id: idx + 1,
            day: idx + 1,
            item,
          }));
          const progressRows = getFestSignProgressRows(ctx.config, actId);
          const signCount = st.signedDays.length;
          const progress_list = progressRows.map((r) => {
            const tid = toNum(r.t2a3sk_id, 0);
            const target = toNum(r.v2a3l, 0);
            const status = st.claimedProgress[String(tid)] ? 2 : signCount >= target ? 1 : 0;
            return { id: tid, target_value: target, status };
          });
          return fillReply(protocol, 23675, {
            activity_id: actId,
            list,
            progress_list,
            cur_day: curDay,
            reward: st.signedDays.map((d) => ({ day: d })),
          });
        },
      },
      {
        id: 23676,
        status: "partial",
        note: "Festival sign day check-in (sign=1) & milestone claim (sign=2)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const sign = toNum(ctx.data?.sign, 0);
          const day = toNum(ctx.data?.day, 0);
          if (actId <= 0) return fillReply(protocol, 23676, failCode("活动不存在", { activity_id: actId }));
          const coreC = getCoreC(ctx.player);
          const { st, curDay } = ensureFestSignState(coreC, actId, dayNumber(nowMs(ctx)));

          if (sign === 1) {
            if (day !== 0 && (day < 1 || day > FEST_SIGN_DAILY_REWARDS.length)) {
              return fillReply(protocol, 23676, failCode("签到天数无效", { activity_id: actId }));
            }
            const targetDay = day >= 1 ? day : curDay;
            if (targetDay > curDay) {
              return fillReply(protocol, 23676, failCode("尚未到达签到天数", { activity_id: actId }));
            }
            if (st.signedDays.includes(targetDay)) {
              return fillReply(protocol, 23676, failCode("该天已签到", { activity_id: actId }));
            }
            st.signedDays.push(targetDay);
            st.signedDays.sort((a, b) => a - b);
            grantItems(ctx, FEST_SIGN_DAILY_REWARDS[targetDay - 1]);
            savePlayer(ctx);
            return fillReply(protocol, 23676, okCode({ activity_id: actId }));
          }

          if (sign === 2) {
            const progressRows = getFestSignProgressRows(ctx.config, actId);
            const signCount = st.signedDays.length;
            const toGrant = [];
            let claimed = 0;
            for (const r of progressRows) {
              const tid = String(toNum(r.t2a3sk_id, 0));
              const need = toNum(r.v2a3l, 0);
              if (!st.claimedProgress[tid] && signCount >= need) {
                toGrant.push(...parseAwardTuples(r.g2a3in));
                st.claimedProgress[tid] = 1;
                claimed++;
              }
            }
            if (!claimed) {
              return fillReply(protocol, 23676, failCode("暂无可领取阶段奖励", { activity_id: actId }));
            }
            grantItems(ctx, toGrant);
            savePlayer(ctx);
            return fillReply(protocol, 23676, okCode({ activity_id: actId }));
          }

          return fillReply(protocol, 23676, failCode("参数错误", { activity_id: actId }));
        },
      },

      // ---- 4. Wish Recruit (yy_sf_recruit_cfg + a4c5tivity_gift_cfg) ----
      {
        id: 23680,
        status: "implemented",
        note: "Wish recruit info joined with yy_sf_recruit_cfg & a4c5tivity_gift_cfg",
        fn(ctx) {
          const actId = toNum(ctx.data?.a2c3tivity_id, DEFAULT_WISH_ACT) || DEFAULT_WISH_ACT;
          const coreC = getCoreC(ctx.player);
          const { st, heroPool } = ensureWishState(coreC, actId, todayKey(nowMs(ctx)), ctx.config);
          savePlayer(ctx);
          const gifts = getWishGifts(ctx.config, actId);
          return fillReply(protocol, 23680, {
            a2c3tivity_id: actId,
            s2e3lect_id: st.selectId,
            r2e3ocrd_id: toInt64Str(st.recordId),
            t2o3day_times: st.todayTimes,
            i2s3_use_gold: 1,
            g2o3ld_times: st.goldTimes,
            e2n3sure_times: st.ensureTimes,
            m2a3x_times: 500,
            m2a3x_g_times: 100,
            o2n3e_loss: [{ b2a3se_id: DEFAULT_WISH_TICKET, n2u3m: 1 }],
            t2e3n_loss: [{ b2a3se_id: DEFAULT_WISH_TICKET, n2u3m: 10 }],
            o2n3e_gloss: [{ b2a3se_id: 1, n2u3m: 300 }],
            t2e3n_gloss: [{ b2a3se_id: 1, n2u3m: 2700 }],
            r2e3ward_list: [
              { p2o3s: 1, r2e3ward: [{ b2a3se_id: DEFAULT_WISH_HERO_POOL[0], n2u3m: 50 }] },
              { p2o3s: 2, r2e3ward: [{ b2a3se_id: 20300300, n2u3m: 20 }] },
            ],
            h2e3ro_list: heroPool.map((bid) => ({ b2a3se_id: bid })),
            l2i3st: gifts.map((g) => ({
              g2i3ft_id: g.giftId,
              g2i3ft_name: g.name,
              b2u3y_lev: g.buyLev,
              l2i3mit: g.limit,
              c2h3arge_id: g.chargeId,
              l2o3ss: toWireItems(g.loss, true),
              g2a3in: toWireItems(g.gain, true),
              b2u3y_times: toNum(st.giftBuys[String(g.giftId)], 0),
            })),
          });
        },
      },
      {
        id: 23681,
        status: "implemented",
        note: "Wish recruit 1x/10x draw with ticket/gold spend and pity counter",
        fn(ctx) {
          const actId = toNum(ctx.data?.a2c3tivity_id, DEFAULT_WISH_ACT) || DEFAULT_WISH_ACT;
          const times = toNum(ctx.data?.t2i3mes, 1);
          if (times !== 1 && times !== 10) {
            return fillReply(protocol, 23681, failObf("招募次数无效", { t2i3mes: times, a2c3tivity_id: actId }));
          }
          const coreC = getCoreC(ctx.player);
          const { st } = ensureWishState(coreC, actId, todayKey(nowMs(ctx)), ctx.config);
          if (st.todayTimes + times > 500) {
            return fillReply(protocol, 23681, failObf("今日招募次数已达上限", {
              t2i3mes: times,
              t2o3day_times: st.todayTimes,
              g2o3ld_times: st.goldTimes,
              e2n3sure_times: st.ensureTimes,
              a2c3tivity_id: actId,
            }));
          }
          const ticketCost = [{ id: DEFAULT_WISH_TICKET, num: times }];
          let usedGold = false;
          if (!spendItems(ctx, ticketCost)) {
            if (st.goldTimes + times > 100) {
              return fillReply(protocol, 23681, failObf("招募券不足且星钻次数已达上限", {
                t2i3mes: times,
                t2o3day_times: st.todayTimes,
                g2o3ld_times: st.goldTimes,
                e2n3sure_times: st.ensureTimes,
                a2c3tivity_id: actId,
              }));
            }
            const goldCost = [{ id: 1, num: times === 10 ? 2700 : 300 }];
            if (!spendItems(ctx, goldCost)) {
              return fillReply(protocol, 23681, failObf("招募券和星钻均不足", {
                t2i3mes: times,
                t2o3day_times: st.todayTimes,
                g2o3ld_times: st.goldTimes,
                e2n3sure_times: st.ensureTimes,
                a2c3tivity_id: actId,
              }));
            }
            usedGold = true;
          }

          const grants = [];
          for (let i = 0; i < times; i++) {
            st.ensureTimes -= 1;
            if (st.ensureTimes <= 0) {
              st.ensureTimes = 50;
              const pityId = toNum(st.selectId, 0) > 0 ? toNum(st.selectId, 0) : DEFAULT_WISH_HERO_POOL[0];
              grants.push({ id: pityId, num: 50 });
            } else if (Math.random() < 0.08) {
              grants.push({ id: 20300300, num: 20 });
            } else {
              grants.push({ id: 2, num: 10000 });
            }
          }
          grantItems(ctx, grants);
          st.todayTimes += times;
          st.totalTimes += times;
          if (usedGold) st.goldTimes += times;
          savePlayer(ctx);

          return fillReply(protocol, 23681, okObf({
            t2i3mes: times,
            t2o3day_times: st.todayTimes,
            g2o3ld_times: st.goldTimes,
            e2n3sure_times: st.ensureTimes,
            a2c3tivity_id: actId,
          }));
        },
      },
      {
        id: 23682,
        status: "implemented",
        note: "Wish recruit select target hero",
        fn(ctx) {
          const actId = toNum(ctx.data?.a2c3tivity_id, DEFAULT_WISH_ACT) || DEFAULT_WISH_ACT;
          const baseId = toNum(ctx.data?.b2a3se_id, 0);
          if (!isValidHeroBase(ctx.config, baseId)) {
            return fillReply(protocol, 23682, failObf("英雄不存在", { b2a3se_id: baseId, a2c3tivity_id: actId }));
          }
          const coreC = getCoreC(ctx.player);
          const { st } = ensureWishState(coreC, actId, todayKey(nowMs(ctx)), ctx.config);
          st.selectId = baseId;
          st.recordId = toNum(st.recordId, 0) + 1;
          savePlayer(ctx);
          return fillReply(protocol, 23682, okObf({
            b2a3se_id: st.selectId,
            r2e3ocrd_id: toInt64Str(st.recordId),
            a2c3tivity_id: actId,
          }));
        },
      },
      {
        id: 23683,
        status: "implemented",
        note: "Wish recruit gift purchase (limit & daily reset enforced; paid charge_id rejected)",
        fn(ctx) {
          const actId = toNum(ctx.data?.a2c3tivity_id, DEFAULT_WISH_ACT) || DEFAULT_WISH_ACT;
          const giftId = toNum(ctx.data?.g2i3ft_id, 0);
          const gifts = getWishGifts(ctx.config, actId);
          const gift = gifts.find((g) => g.giftId === giftId);
          if (!gift) {
            return fillReply(protocol, 23683, failObf("礼包不存在", { g2i3ft_id: giftId, a2c3tivity_id: actId }));
          }
          const coreC = getCoreC(ctx.player);
          const { st } = ensureWishState(coreC, actId, todayKey(nowMs(ctx)), ctx.config);
          const gKey = String(giftId);
          const bought = toNum(st.giftBuys[gKey], 0);
          if (bought >= gift.limit) {
            return fillReply(protocol, 23683, failObf("购买次数已达上限", {
              g2i3ft_id: giftId,
              b2u3y_times: bought,
              a2c3tivity_id: actId,
            }));
          }
          if (gift.chargeId > 0) {
            return fillReply(protocol, 23683, failObf("请通过充值购买", {
              g2i3ft_id: giftId,
              b2u3y_times: bought,
              a2c3tivity_id: actId,
            }));
          }
          if (toNum(ctx.player?.level, 1) < gift.buyLev) {
            return fillReply(protocol, 23683, failObf("等级不足", {
              g2i3ft_id: giftId,
              b2u3y_times: bought,
              a2c3tivity_id: actId,
            }));
          }
          if (gift.loss.length && !spendItems(ctx, gift.loss)) {
            return fillReply(protocol, 23683, failObf("货币不足", {
              g2i3ft_id: giftId,
              b2u3y_times: bought,
              a2c3tivity_id: actId,
            }));
          }
          grantItems(ctx, gift.gain);
          st.giftBuys[gKey] = bought + 1;
          savePlayer(ctx);
          return fillReply(protocol, 23683, okObf({
            g2i3ft_id: giftId,
            b2u3y_times: st.giftBuys[gKey],
            a2c3tivity_id: actId,
          }));
        },
      },

      // ---- 5. Linkage Order / New Year Battle Pass (yy_byp_token_cfg) ----
      {
        id: 23685,
        status: "implemented",
        note: "Linkage order battle pass status from yy_byp_token_cfg (auto-syncs charge unlock)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LORDER_ACT) || DEFAULT_LORDER_ACT;
          const cfg = getLOrderCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLOrderState(coreC, actId, todayKey(nowMs(ctx)), weekKey(nowMs(ctx)), ctx.player, cfg.expCfg);
          savePlayer(ctx);
          const list = cfg.rows.map((r) => {
            const gid = toNum(r.i2d, 0);
            const needLv = toNum(r.l2e3v, 0);
            const freeStatue = st.claimedFree[String(gid)] ? 2 : st.lev >= needLv ? 1 : 0;
            const statue = st.claimedCharge[String(gid)] ? 2 : st.buyStatue === 1 && st.lev >= needLv ? 1 : 0;
            return { gift_id: gid, free_statue: freeStatue, statue };
          });
          const lev_data = cfg.rows.map((r) => ({ lev: toNum(r.l2e3v, 0), num: 1 }));
          return fillReply(protocol, 23685, {
            activity_id: actId,
            lev: st.lev,
            exp: st.exp,
            buy_statue: st.buyStatue,
            stage: st.stage,
            lev_data,
            list,
            task_status: st.taskStatus,
            week_count: clampInt(st.weekCount, 0, 127),
            day_count: clampInt(st.dayCount, 0, 127),
          });
        },
      },
      {
        id: 23686,
        status: "implemented",
        note: "Linkage order batch claim free & unlocked charge rewards",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LORDER_ACT) || DEFAULT_LORDER_ACT;
          const cfg = getLOrderCfg(ctx.config, actId);
          const rowById = new Map(cfg.rows.map((r) => [toNum(r.i2d, 0), r]));
          const coreC = getCoreC(ctx.player);
          const st = ensureLOrderState(coreC, actId, todayKey(nowMs(ctx)), weekKey(nowMs(ctx)), ctx.player, cfg.expCfg);
          const claimedNormal = [];
          const claimedCharge = [];
          const toGrant = [];

          for (const entry of Array.isArray(ctx.data?.normal) ? ctx.data.normal : []) {
            const gid = toNum(entry?.id, 0);
            const row = rowById.get(gid);
            if (!row || st.claimedFree[String(gid)] || st.lev < toNum(row.l2e3v, 0)) continue;
            toGrant.push(...parseAwardTuples(row.f2r3ee_awards));
            st.claimedFree[String(gid)] = 1;
            claimedNormal.push({ id: gid });
          }
          if (st.buyStatue === 1) {
            for (const entry of Array.isArray(ctx.data?.charge) ? ctx.data.charge : []) {
              const gid = toNum(entry?.id, 0);
              const row = rowById.get(gid);
              if (!row || st.claimedCharge[String(gid)] || st.lev < toNum(row.l2e3v, 0)) continue;
              toGrant.push(...parseAwardTuples(row.a2w3ards));
              st.claimedCharge[String(gid)] = 1;
              claimedCharge.push({ id: gid });
            }
          }
          if (!claimedNormal.length && !claimedCharge.length) {
            return fillReply(protocol, 23686, failCode("暂无可领取战令奖励", {
              activity_id: actId,
              normal: [],
              charge: [],
            }));
          }
          grantItems(ctx, toGrant);
          savePlayer(ctx);
          return fillReply(protocol, 23686, okCode({
            activity_id: actId,
            normal: claimedNormal,
            charge: claimedCharge,
          }));
        },
      },
      {
        id: 23687,
        status: "implemented",
        note: "Linkage order buy levels with gold from yy_byp_token_cfg[3]",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LORDER_ACT) || DEFAULT_LORDER_ACT;
          const rawBuy = Number(ctx.data?.buy_num);
          const buyNum = Number.isInteger(rawBuy) ? rawBuy : 0;
          if (buyNum <= 0 || buyNum > 100) {
            return fillReply(protocol, 23687, failCode("购买数量无效", { activity_id: actId, buy_num: toNum(ctx.data?.buy_num, 0) }));
          }
          const cfg = getLOrderCfg(ctx.config, actId);
          const costPer = Math.max(1, toNum(cfg.expCfg?.c2o3st, 2000));
          const buyExp = Math.max(1, toNum(cfg.expCfg?.b2u3y_exp, 1));
          if (!spendItems(ctx, [{ id: 1, num: costPer * buyNum }])) {
            return fillReply(protocol, 23687, failCode("星钻不足", { activity_id: actId, buy_num: buyNum }));
          }
          const coreC = getCoreC(ctx.player);
          const st = ensureLOrderState(coreC, actId, todayKey(nowMs(ctx)), weekKey(nowMs(ctx)), ctx.player, cfg.expCfg);
          st.lev += buyNum * buyExp;
          st.exp = Math.max(toNum(st.exp, 0), st.lev);
          savePlayer(ctx);
          return fillReply(protocol, 23687, okCode({ activity_id: actId, buy_num: buyNum }));
        },
      },
      {
        id: 23688,
        status: "implemented",
        note: "Linkage order claim weekly-capped task reward",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LORDER_ACT) || DEFAULT_LORDER_ACT;
          const taskId = toNum(ctx.data?.id, 0);
          const cfg = getLOrderCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLOrderState(coreC, actId, todayKey(nowMs(ctx)), weekKey(nowMs(ctx)), ctx.player, cfg.expCfg);
          if (st.weekCount >= cfg.limitCount) {
            return fillReply(protocol, 23688, failCode("本周任务领取已达上限", { activity_id: actId, id: taskId }));
          }
          if (st.taskStatus !== 1) {
            return fillReply(protocol, 23688, failCode("任务暂未达成或已领取", { activity_id: actId, id: taskId }));
          }
          st.taskStatus = 2;
          st.weekCount += 1;
          st.lev += Math.max(1, toNum(cfg.taskCfg?.s2c3ore, 1));
          st.exp = Math.max(toNum(st.exp, 0), st.lev);
          const extraGain = parseAwardTuples(cfg.taskCfg?.g2a3in);
          if (extraGain.length) grantItems(ctx, extraGain);
          savePlayer(ctx);
          return fillReply(protocol, 23688, okCode({ activity_id: actId, id: taskId }));
        },
      },

      // ---- 6. New Year Red Bag Lottery (yy_red_bag_cfg) ----
      {
        id: 23691,
        status: "implemented",
        note: "New year red bag lottery task claim from yy_red_bag_cfg[2] (synced with share/active/charge)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_RED_BAG_ACT) || DEFAULT_RED_BAG_ACT;
          const tid = toNum(ctx.data?.id, 0);
          const cfg = getRedBagCfg(ctx.config, actId);
          const row = cfg.tasks.find((r) => toNum(r.t2a3sk_id, 0) === tid);
          if (!row) {
            return fillReply(protocol, 23691, failCode("任务不存在", { activity_id: actId, id: tid }));
          }
          const coreC = getCoreC(ctx.player);
          const ms = nowMs(ctx);
          const st = ensureNyLotteryState(coreC, actId, todayKey(ms), ctx.player, ms);
          const tState = st.tasks[String(tid)] || { value: 0, status: 0 };
          if (tState.status !== 1) {
            return fillReply(protocol, 23691, failCode("任务未完成或已领取", { activity_id: actId, id: tid }));
          }
          tState.status = 2;
          st.tasks[String(tid)] = tState;
          grantItems(ctx, parseAwardTuples(row.g2a3in));
          savePlayer(ctx);
          return fillReply(protocol, 23691, okCode({ activity_id: actId, id: tid }));
        },
      },
      {
        id: 23692,
        status: "implemented",
        note: "New year red bag lottery draw spending yy_red_bag_cfg[1].cost",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_RED_BAG_ACT) || DEFAULT_RED_BAG_ACT;
          const cfg = getRedBagCfg(ctx.config, actId);
          if (!spendItems(ctx, cfg.costItems)) {
            return fillReply(protocol, 23692, failCode("抽奖道具不足", { activity_id: actId, val: 0 }));
          }
          const pick = weightedPick(RED_BAG_REWARD_TABLE);
          const val = pick.val;
          grantItems(ctx, [{ id: 1, num: val }]);
          const coreC = getCoreC(ctx.player);
          const st = ensureNyLotteryState(coreC, actId, todayKey(nowMs(ctx)));
          st.lotteryCount += 1;
          st.totalWon += val;
          savePlayer(ctx);

          const brief = safePlayerBrief(ctx.player);
          const { acc: dbAcc, db } = loadActDb(ctx.store);
          const lKey = String(actId);
          if (!Array.isArray(db.nyLotteryLogs[lKey])) db.nyLotteryLogs[lKey] = [];
          db.nyLotteryLogs[lKey].unshift({
            playerId: brief.id,
            name: brief.name,
            val,
            sec: nowSec(ctx),
          });
          if (db.nyLotteryLogs[lKey].length > 30) db.nyLotteryLogs[lKey].length = 30;
          saveGlobalDb(ctx.store, dbAcc);

          return fillReply(protocol, 23692, okCode({ activity_id: actId, val }));
        },
      },

      // ---- 7. Event Calendar (yy_act_calendar_cfg) ----
      {
        id: 23695,
        status: "implemented",
        note: "Event calendar daily sign status",
        fn(ctx) {
          if (ctx.data?.act_id !== undefined && toNum(ctx.data.act_id, 0) <= 0) {
            return fillReply(protocol, 23696, failCode("活动不存在"));
          }
          const actId = toNum(ctx.data?.act_id, DEFAULT_CALENDAR_ACT) || DEFAULT_CALENDAR_ACT;
          const coreC = getCoreC(ctx.player);
          const st = ensureCalendarState(coreC, actId, todayKey(nowMs(ctx)));
          savePlayer(ctx);
          return fillReply(protocol, 23695, { act_id: actId, sign: clampInt(st.signed, 0, 1) });
        },
      },
      {
        id: 23696,
        status: "implemented",
        note: "Event calendar daily sign reward from yy_act_calendar_cfg[2]",
        fn(ctx) {
          if (ctx.data?.act_id !== undefined && toNum(ctx.data.act_id, 0) <= 0) {
            return fillReply(protocol, 23696, failCode("活动不存在"));
          }
          const actId = toNum(ctx.data?.act_id, DEFAULT_CALENDAR_ACT) || DEFAULT_CALENDAR_ACT;
          const coreC = getCoreC(ctx.player);
          const st = ensureCalendarState(coreC, actId, todayKey(nowMs(ctx)));
          if (st.signed === 1) return fillReply(protocol, 23696, failCode("今日已签到"));
          st.signed = 1;
          grantItems(ctx, getCalendarReward(ctx.config, actId));
          savePlayer(ctx);
          return fillReply(protocol, 23696, okCode());
        },
      },

      // ---- 8. Share Tasks (yy_act_share_cfg) ----
      {
        id: 23697,
        status: "implemented",
        note: "Share task list from yy_act_share_cfg[2]",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          const coreC = getCoreC(ctx.player);
          const st = ensureShareState(coreC, actId);
          const tasks = getShareTasks(ctx.config);
          const task_list = tasks.map((r) => {
            const tid = toNum(r.t2a3sk_id, 0);
            const target = toNum(r.v2a3l, 1);
            const status = st.claimedIds[String(tid)] ? 2 : st.shareCount >= target ? 1 : 0;
            return { id: tid, value: st.shareCount, target_value: target, status };
          });
          return fillReply(protocol, 23697, { act_id: actId, task_list });
        },
      },
      {
        id: 23698,
        status: "implemented",
        note: "Share task claim from yy_act_share_cfg[2]",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const tid = toNum(ctx.data?.id, 0);
          const row = getShareTasks(ctx.config).find((r) => toNum(r.t2a3sk_id, 0) === tid);
          if (!row) return fillReply(protocol, 23698, failCode("任务不存在", { activity_id: actId, id: tid }));
          const coreC = getCoreC(ctx.player);
          const st = ensureShareState(coreC, actId);
          const target = toNum(row.v2a3l, 1);
          if (st.claimedIds[String(tid)]) {
            return fillReply(protocol, 23698, failCode("奖励已领取", { activity_id: actId, id: tid }));
          }
          if (st.shareCount < target) {
            return fillReply(protocol, 23698, failCode("分享次数不足", { activity_id: actId, id: tid }));
          }
          st.claimedIds[String(tid)] = 1;
          grantItems(ctx, parseAwardTuples(row.g2a3in));
          savePlayer(ctx);
          return fillReply(protocol, 23698, okCode({ activity_id: actId, id: tid }));
        },
      },
      {
        id: 23699,
        status: "implemented",
        note: "Daily-limited share completion report (advances share tasks & red bag task 1)",
        fn(ctx) {
          const actId = toNum(ctx.data?.act_id, 0);
          const today = todayKey(nowMs(ctx));
          const coreC = getCoreC(ctx.player);
          const st = ensureShareState(coreC, actId);
          if (st.lastShareDay === today) {
            return fillReply(protocol, 23699, failCode("今日已分享"));
          }
          st.lastShareDay = today;
          st.shareCount += 1;

          // Also advance New Year Red Bag lottery daily share task (task_id = 1)
          const lSt = ensureNyLotteryState(coreC, actId || DEFAULT_RED_BAG_ACT, today);
          if (!lSt.tasks["1"] || lSt.tasks["1"].status === 0) {
            lSt.tasks["1"] = { value: 1, status: 1 };
          }
          if (actId !== DEFAULT_RED_BAG_ACT) {
            const defLSt = ensureNyLotteryState(coreC, DEFAULT_RED_BAG_ACT, today);
            if (!defLSt.tasks["1"] || defLSt.tasks["1"].status === 0) {
              defLSt.tasks["1"] = { value: 1, status: 1 };
            }
          }
          savePlayer(ctx);
          return fillReply(protocol, 23699, okCode());
        },
      },

      // ---- 9. Hero Acc Gift (yy_hero_acc_gift_cfg) ----
      {
        id: 32300,
        status: "implemented",
        note: "Hero acc gift status from yy_hero_acc_gift_cfg[2] synced with economy.dailyCharge",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_HERO_ACC_ACT) || DEFAULT_HERO_ACC_ACT;
          const rows = getHeroAccRows(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const ms = nowMs(ctx);
          const st = ensureHeroAccState(coreC, actId, todayKey(ms), rows, ctx.player, ms);
          savePlayer(ctx);
          const list = rows.map((r, idx) => {
            const tid = toNum(r.key_id, 0);
            const target = toNum(r.v2a3lue, 0);
            const value = idx === 0 ? st.todayCharge : st.completedDays;
            const statue = st.claimedIds[String(tid)] ? 2 : value >= target ? 1 : 0;
            return { task_id: tid, value, statue };
          });
          return fillReply(protocol, 32300, { activity_id: actId, list });
        },
      },
      {
        id: 32301,
        status: "implemented",
        note: "Hero acc gift claim from yy_hero_acc_gift_cfg[2] synced with economy.dailyCharge",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_HERO_ACC_ACT) || DEFAULT_HERO_ACC_ACT;
          const tid = toNum(ctx.data?.id, 0);
          const rows = getHeroAccRows(ctx.config, actId);
          const idx = rows.findIndex((r) => toNum(r.key_id, 0) === tid);
          if (idx < 0) return fillReply(protocol, 32301, failCode("任务不存在", { activity_id: actId, id: tid }));
          const row = rows[idx];
          const coreC = getCoreC(ctx.player);
          const ms = nowMs(ctx);
          const st = ensureHeroAccState(coreC, actId, todayKey(ms), rows, ctx.player, ms);
          if (st.claimedIds[String(tid)]) {
            return fillReply(protocol, 32301, failCode("奖励已领取", { activity_id: actId, id: tid }));
          }
          const value = idx === 0 ? st.todayCharge : st.completedDays;
          if (value < toNum(row.v2a3lue, 0)) {
            return fillReply(protocol, 32301, failCode("未达成领取条件", { activity_id: actId, id: tid }));
          }
          st.claimedIds[String(tid)] = 1;
          grantItems(ctx, parseAwardTuples(row.a2w3ards));
          savePlayer(ctx);
          return fillReply(protocol, 32301, okCode({ activity_id: actId, id: tid }));
        },
      },

      // ---- 10. Multi-Task Token (yy_multi_task_token_cfg) ----
      {
        id: 32305,
        status: "partial",
        note: "Multi-task token status using yy_multi_task_token_cfg[4] (fallback reward tiers; syncs recharge unlocks)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 10011350) || 10011350;
          const cfg = getMultiTokenCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureMultiTokenState(coreC, actId, ctx.player, cfg);
          const grade_list = cfg.gradeList.map((g) => ({
            grade: g.grade,
            charge_id: g.charge_id,
            buy_state: st.unlockedGrades[String(g.grade)] ? 1 : 0,
          }));
          const list = cfg.tiers.map((t) => {
            const makeInfo = (grade, award) => {
              const cKey = `${t.giftId}:${grade}`;
              const unlocked = grade === 0 || Boolean(st.unlockedGrades[String(grade)]);
              const statue = st.claimed[cKey] ? 2 : unlocked && st.lev >= t.giftLev ? 1 : 0;
              const wireAward = (Array.isArray(award) ? award : []).map((a) => ({
                base_id: toNum(a?.base_id ?? a?.id, 0),
                num: toNum(a?.num, 0),
              }));
              return { grade, gift_lev: t.giftLev, award: wireAward, statue };
            };
            return {
              gift_id: t.giftId,
              grade_info: [
                makeInfo(0, t.freeAward),
                makeInfo(1, t.grade1Award),
                makeInfo(2, t.grade2Award),
              ],
            };
          });
          return fillReply(protocol, 32305, {
            activity_id: actId,
            lev: st.lev,
            exp: st.exp,
            stage: st.stage,
            grade_list,
            list,
            lev_data: cfg.tiers.map((t) => ({ lev: t.giftLev, num: 1 })),
          });
        },
      },
      {
        id: 32306,
        status: "partial",
        note: "Multi-task token claim unlocked grade/gift rewards (fallback reward tiers)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 10011350) || 10011350;
          const cfg = getMultiTokenCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureMultiTokenState(coreC, actId, ctx.player, cfg);
          const tierById = new Map(cfg.tiers.map((t) => [t.giftId, t]));
          const claimed = [];
          const toGrant = [];
          for (const entry of Array.isArray(ctx.data?.grade_rewards) ? ctx.data.grade_rewards : []) {
            const grade = toNum(entry?.grade, -1);
            const giftId = toNum(entry?.gift_id, 0);
            const tier = tierById.get(giftId);
            if (!tier || (grade !== 0 && grade !== 1 && grade !== 2)) continue;
            if (grade !== 0 && !st.unlockedGrades[String(grade)]) continue;
            if (st.lev < tier.giftLev) continue;
            const cKey = `${giftId}:${grade}`;
            if (st.claimed[cKey]) continue;
            const award = grade === 0 ? tier.freeAward : grade === 1 ? tier.grade1Award : tier.grade2Award;
            toGrant.push(...award);
            st.claimed[cKey] = 1;
            claimed.push({ grade, gift_id: giftId });
          }
          if (!claimed.length) {
            return fillReply(protocol, 32306, failCode("暂无可领取战令奖励", {
              activity_id: actId,
              grade_rewards: [],
            }));
          }
          grantItems(ctx, toGrant);
          savePlayer(ctx);
          return fillReply(protocol, 32306, okCode({ activity_id: actId, grade_rewards: claimed }));
        },
      },
      {
        id: 32307,
        status: "implemented",
        note: "Multi-task token buy exp spending gold per yy_multi_task_token_cfg[4]",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 10011350) || 10011350;
          const rawBuy = Number(ctx.data?.buy_num);
          const buyNum = Number.isInteger(rawBuy) ? rawBuy : 0;
          if (buyNum <= 0 || buyNum > 100) {
            return fillReply(protocol, 32307, failCode("购买数量无效", { activity_id: actId, buy_num: toNum(ctx.data?.buy_num, 0) }));
          }
          const cfg = getMultiTokenCfg(ctx.config, actId);
          if (!spendItems(ctx, [{ id: 1, num: cfg.costPer * buyNum }])) {
            return fillReply(protocol, 32307, failCode("星钻不足", { activity_id: actId, buy_num: buyNum }));
          }
          const coreC = getCoreC(ctx.player);
          const st = ensureMultiTokenState(coreC, actId, ctx.player, cfg);
          st.lev += buyNum * cfg.buyExp;
          st.stage = Math.max(1, cfg.tiers.filter((t) => toNum(st.lev, 1) >= t.giftLev).length || 1);
          savePlayer(ctx);
          return fillReply(protocol, 32307, okCode({ activity_id: actId, buy_num: buyNum }));
        },
      },

      // ---- 11. TD Limit Tasks (td_task_cfg) ----
      {
        id: 32311,
        status: "implemented",
        note: "TD limit task list from td_task_cfg[2] derived from login, daily active, and towerdef.td state",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_TD_TASK_ACT) || DEFAULT_TD_TASK_ACT;
          const rows = getTdTaskRows(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const ms = nowMs(ctx);
          const st = ensureTdTaskState(coreC, actId, todayKey(ms), rows, ctx.player, ms);
          savePlayer(ctx);
          const task_list = rows.map((r) => {
            const tid = toNum(r.t2a3sk_id, 0);
            const target = Math.max(1, toNum(r.v2a3l, 1));
            const value = toNum(st.progress[String(tid)], 0);
            const status = st.claimedIds[String(tid)] ? 2 : value >= target ? 1 : 0;
            return { id: tid, value, target_value: target, status };
          });
          return fillReply(protocol, 32311, { activity_id: actId, task_list });
        },
      },
      {
        id: 32312,
        status: "implemented",
        note: "TD limit task claim from td_task_cfg[2]",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_TD_TASK_ACT) || DEFAULT_TD_TASK_ACT;
          const tid = toNum(ctx.data?.id, 0);
          const rows = getTdTaskRows(ctx.config, actId);
          const row = rows.find((r) => toNum(r.t2a3sk_id, 0) === tid);
          if (!row) return fillReply(protocol, 32312, failCode("任务不存在", { activity_id: actId, id: tid }));
          const coreC = getCoreC(ctx.player);
          const ms = nowMs(ctx);
          const st = ensureTdTaskState(coreC, actId, todayKey(ms), rows, ctx.player, ms);
          const tKey = String(tid);
          if (st.claimedIds[tKey]) {
            return fillReply(protocol, 32312, failCode("奖励已领取", { activity_id: actId, id: tid }));
          }
          const target = Math.max(1, toNum(row.v2a3l, 1));
          if (toNum(st.progress[tKey], 0) < target) {
            return fillReply(protocol, 32312, failCode("任务未完成", { activity_id: actId, id: tid }));
          }
          st.claimedIds[tKey] = 1;
          grantItems(ctx, parseAwardTuples(row.g2a3in));
          savePlayer(ctx);
          return fillReply(protocol, 32312, okCode({ activity_id: actId, id: tid }));
        },
      },

      // ---- 12. Lucky Cat (yy_lucky_cat_cfg) ----
      {
        id: 32325,
        status: "implemented",
        note: "Lucky cat status from yy_lucky_cat_cfg (syncs chargeGold tiers)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LUCKY_CAT_ACT) || DEFAULT_LUCKY_CAT_ACT;
          const cfg = getLuckyCatCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLuckyCatState(coreC, actId, ctx.player, cfg);
          savePlayer(ctx);
          return fillReply(protocol, 32325, {
            activity_id: actId,
            num: clampInt(st.num, 0, 32767),
            charge_val: clampInt(st.chargeVal, 0, 32767),
            lottery_times: clampInt(st.lotteryTimes, 0, 32767),
          });
        },
      },
      {
        id: 32326,
        status: "implemented",
        note: "Lucky cat spin (first bonus 300%, weighted multipliers, real item spend/grant & log)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LUCKY_CAT_ACT) || DEFAULT_LUCKY_CAT_ACT;
          const cfg = getLuckyCatCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLuckyCatState(coreC, actId, ctx.player, cfg);
          if (st.num <= 0) {
            return fillReply(protocol, 32326, failCode("抽奖次数不足", { activity_id: actId, mut_id: 0, num: 0 }));
          }
          const nextTry = st.lotteryTimes + 1;
          const tier = cfg.tiers.find((t) => nextTry >= toNum(t.min_val, 0) && nextTry <= toNum(t.max_val, 9999))
            || cfg.tiers[cfg.tiers.length - 1];
          const cost = Math.max(1, toNum(tier?.c2o3st, 6));
          if (!spendItems(ctx, [{ id: cfg.itemId, num: cost }])) {
            return fillReply(protocol, 32326, failCode("礼品券不足", { activity_id: actId, mut_id: 0, num: 0 }));
          }
          const mutId = st.lotteryTimes === 0 ? 1 : weightedPick(LUCKY_CAT_WEIGHTS).mutId;
          const mutPct = Math.max(100, toNum(cfg.muts[String(mutId)]?.mut_num, 110));
          const gainNum = clampInt(Math.floor((cost * mutPct) / 100), 1, 32767);
          grantItems(ctx, [{ id: cfg.itemId, num: gainNum }]);
          st.num -= 1;
          st.lotteryTimes += 1;
          st.log.unshift({ cost_num: cost, mut_id: mutId, gain_num: gainNum, sec: nowSec(ctx) });
          if (st.log.length > 20) st.log.length = 20;
          savePlayer(ctx);
          return fillReply(protocol, 32326, okCode({ activity_id: actId, mut_id: mutId, num: gainNum }));
        },
      },
      {
        id: 32327,
        status: "implemented",
        note: "Lucky cat spin log",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LUCKY_CAT_ACT) || DEFAULT_LUCKY_CAT_ACT;
          const cfg = getLuckyCatCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLuckyCatState(coreC, actId, ctx.player, cfg);
          return fillReply(protocol, 32327, { activity_id: actId, log: st.log });
        },
      },
      {
        id: 32328,
        status: "implemented",
        note: "Lucky cat gift purchase counts from yy_lucky_cat_cfg[5] merged with economy.recharge.purchased",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_LUCKY_CAT_ACT) || DEFAULT_LUCKY_CAT_ACT;
          const cfg = getLuckyCatCfg(ctx.config, actId);
          const coreC = getCoreC(ctx.player);
          const st = ensureLuckyCatState(coreC, actId, ctx.player, cfg);
          const purchased = getPurchasedMap(ctx.player);
          const list = cfg.gifts.map((g) => {
            const gid = toNum(g.i2d, 0);
            const cid = toNum(g.c2h3arge, 0);
            const count = Math.max(
              toNum(st.giftBuys[String(gid)], 0),
              cid > 0 ? toNum(purchased[String(cid)], 0) : 0,
            );
            return { gift_id: gid, count: clampInt(count, 0, 127) };
          });
          return fillReply(protocol, 32328, { activity_id: actId, list });
        },
      },

      // ---- 13. Gh Seven Hero (yy_seven_hero_cfg) ----
      {
        id: 32330,
        status: "implemented",
        note: "Gh seven hero purchased pack IDs joined from yy_seven_hero_cfg[2] and economy.recharge.purchased",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, DEFAULT_GH_SEVEN_ACT) || DEFAULT_GH_SEVEN_ACT;
          const coreC = getCoreC(ctx.player);
          const key = String(actId);
          if (!coreC.ghSeven[key] || !Array.isArray(coreC.ghSeven[key].boughtIds)) {
            coreC.ghSeven[key] = { boughtIds: [] };
          }
          const idSet = new Set(coreC.ghSeven[key].boughtIds.map((id) => toNum(id, 0)).filter((id) => id > 0));
          const purchased = getPurchasedMap(ctx.player);
          for (const r of getSevenHeroRows(ctx.config, actId)) {
            const cid = toNum(r.c2h3arge, 0);
            if (cid > 0 && toNum(purchased[String(cid)], 0) > 0) {
              idSet.add(toNum(r.i2d, 0));
            }
          }
          const ids = [...idSet].sort((a, b) => a - b).map((id) => ({ id }));
          return fillReply(protocol, 32330, { activity_id: actId, ids });
        },
      },

      // ---- 14. Treasure Roll Dice Board (yy_roll_dice_cfg) ----
      {
        id: 32335,
        status: "partial",
        note: "Treasure dice board status (sheet 2 tile effects used; award_list empty as sheet 4 absent)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const coreC = getCoreC(ctx.player);
          const st = ensureDiceState(coreC, actId, todayKey(nowMs(ctx)));
          savePlayer(ctx);
          const progress_list = DICE_PROGRESS_MILESTONES
            .filter((m) => st.claimedProgress[String(m.id)])
            .map((m) => ({ id: m.id }));
          return fillReply(protocol, 32335, {
            activity_id: actId,
            process: st.process,
            round: st.round,
            pos: st.pos,
            normal_dice: st.normalDice,
            progress_list,
            award_list: [],
          });
        },
      },
      {
        id: 32336,
        status: "partial",
        note: "Treasure dice roll 3 candidate normal dice",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const coreC = getCoreC(ctx.player);
          const st = ensureDiceState(coreC, actId, todayKey(nowMs(ctx)));
          const pending = st.normalDice.filter((d) => toNum(d.status, 0) === 0);
          if (pending.length > 0) {
            return fillReply(protocol, 32336, failCode("请先选择当前骰子", {
              activity_id: actId,
              dice_list: pending.map((d) => ({ id: d.id, num: d.num })),
            }));
          }
          if (toNum(st.dailyRolls, 0) >= 20) {
            return fillReply(protocol, 32336, failCode("今日投掷次数已达上限", {
              activity_id: actId,
              dice_list: [],
            }));
          }
          const rolled = [1, 2, 3].map((id) => ({
            id,
            num: 1 + Math.floor(Math.random() * 6),
            status: 0,
          }));
          st.normalDice = rolled;
          st.dailyRolls = toNum(st.dailyRolls, 0) + 1;
          savePlayer(ctx);
          return fillReply(protocol, 32336, okCode({
            activity_id: actId,
            dice_list: rolled.map((d) => ({ id: d.id, num: d.num })),
          }));
        },
      },
      {
        id: 32337,
        status: "partial",
        note: "Treasure dice select normal die, move mod 32, apply sheet 2 tile effect & milestones",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const id = toNum(ctx.data?.id, 0);
          const coreC = getCoreC(ctx.player);
          const st = ensureDiceState(coreC, actId, todayKey(nowMs(ctx)));
          const chosen = st.normalDice.find((d) => toNum(d.id, 0) === id && toNum(d.status, 0) === 0);
          if (!chosen) {
            return fillReply(protocol, 32337, failCode("骰子不存在或已使用", {
              activity_id: actId,
              id,
              pos: st.pos,
            }));
          }
          // Consume the rolled pool once the player picks one die.
          for (const d of st.normalDice) d.status = 1;
          const pos = advanceDicePos(ctx, st, clampInt(chosen.num, 1, 6));
          savePlayer(ctx);
          return fillReply(protocol, 32337, okCode({ activity_id: actId, id, pos }));
        },
      },
      {
        id: 32338,
        status: "partial",
        note: "Treasure dice special fixed-step roll consuming dice_coin (id 40)",
        fn(ctx) {
          const actId = toNum(ctx.data?.activity_id, 0);
          const coreC = getCoreC(ctx.player);
          const st = ensureDiceState(coreC, actId, todayKey(nowMs(ctx)));
          const rawNum = Number(ctx.data?.num);
          const num = Number.isInteger(rawNum) ? rawNum : 0;
          if (num < 1 || num > 6) {
            return fillReply(protocol, 32338, failCode("骰子点数必须在1-6之间", { activity_id: actId, pos: st.pos }));
          }
          if (!spendItems(ctx, [{ id: DICE_SPECIAL_COIN, num: 1 }])) {
            return fillReply(protocol, 32338, failCode("万能骰子不足", { activity_id: actId, pos: st.pos }));
          }
          const pos = advanceDicePos(ctx, st, num);
          savePlayer(ctx);
          return fillReply(protocol, 32338, okCode({ activity_id: actId, pos }));
        },
      },
      {
        id: 32340,
        status: "implemented",
        note: "Treasure dice current position sync from persisted player state",
        fn(ctx) {
          const coreC = getCoreC(ctx.player);
          let actId = toNum(ctx.data?.activity_id, 0);
          if (!actId) {
            const keys = Object.keys(coreC.dice);
            actId = keys.length ? toNum(keys[keys.length - 1], 0) : 0;
          }
          const st = ensureDiceState(coreC, actId, todayKey(nowMs(ctx)));
          return fillReply(protocol, 32340, { activity_id: actId, pos: st.pos });
        },
      },
    ];

    const count = registerHandlers(dispatch, protocol, defs, MODULE_PATH);
    const scheduler = deps?.scheduler || dispatch?.scheduler;
    if (scheduler && typeof scheduler.registerJob === "function") {
      scheduler.registerJob("act-core-c:daily-reset", {
        onDay(tickCtx) {
          const hub = tickCtx?.hub || deps?.hub || dispatch?.hub;
          if (!hub || typeof hub.forEachOnline !== "function") return;
          const ms = tickCtx?.nowMs ?? Date.now();
          const dk = todayKey(ms);
          hub.forEachOnline((onlineSession) => {
            const op = onlineSession?.player;
            const cc = op?.state?.activities?.coreC;
            if (!cc) return;
            for (const actIdStr of Object.keys(cc.lbBoss || {})) {
              const actId = toNum(actIdStr, DEFAULT_LB_BOSS_ACT);
              const cfg = getLbBossCfg(deps?.config, actId);
              const st = ensureLbBossState(cc, actId, dk);
              hub.sendToPlayer(op.id, 23650, {
                act_id: actId,
                boss_list: [{ boss_id: cfg.bossId }],
                max_history_hurt: toInt64Str(st.maxHistoryHurt),
                today_acc_hurt: toInt64Str(st.todayAccHurt),
                soul_lv: Math.max(0, toNum(st.soulLv, 1)),
                skill: Math.max(1, toNum(st.skill, cfg.skillId)),
                reward: cfg.rewards.map((r) => {
                  const rid = toNum(r.i2d, 0);
                  const need = toNum(r.hurt, 0);
                  const state = st.claimedIds[String(rid)] ? 2 : st.todayAccHurt >= need ? 1 : 0;
                  return { id: rid, hurt: toInt64Str(need), state };
                }),
                wave: clampInt(st.wave, 1, cfg.maxWave),
                dan_list: [],
              });
            }
            for (const actIdStr of Object.keys(cc.calendar || {})) {
              const actId = toNum(actIdStr, DEFAULT_CALENDAR_ACT);
              const st = ensureCalendarState(cc, actId, dk);
              hub.sendToPlayer(op.id, 23695, { act_id: actId, sign: clampInt(st.signed, 0, 1) });
            }
            for (const actIdStr of Object.keys(cc.heroAcc || {})) {
              const actId = toNum(actIdStr, DEFAULT_HERO_ACC_ACT);
              const rows = getHeroAccRows(deps?.config, actId);
              const st = ensureHeroAccState(cc, actId, dk, rows, op, ms);
              hub.sendToPlayer(op.id, 32300, {
                activity_id: actId,
                list: rows.map((r, idx) => {
                  const tid = toNum(r.key_id, 0);
                  const target = toNum(r.v2a3lue, 0);
                  const value = idx === 0 ? st.todayCharge : st.completedDays;
                  return { task_id: tid, value, statue: st.claimedIds[String(tid)] ? 2 : value >= target ? 1 : 0 };
                }),
              });
            }
            for (const actIdStr of Object.keys(cc.tdTask || {})) {
              const actId = toNum(actIdStr, DEFAULT_TD_TASK_ACT);
              const rows = getTdTaskRows(deps?.config, actId);
              const st = ensureTdTaskState(cc, actId, dk, rows, op, ms);
              hub.sendToPlayer(op.id, 32311, {
                activity_id: actId,
                task_list: rows.map((r) => {
                  const tid = toNum(r.t2a3sk_id, 0);
                  const target = Math.max(1, toNum(r.v2a3l, 1));
                  const value = toNum(st.progress[String(tid)], 0);
                  return { id: tid, value, target_value: target, status: st.claimedIds[String(tid)] ? 2 : value >= target ? 1 : 0 };
                }),
              });
            }
            const store = tickCtx?.store || deps?.store;
            if (store && typeof store.savePlayer === "function") store.savePlayer(op);
          });
        },
        onWeek(tickCtx) {
          const hub = tickCtx?.hub || deps?.hub || dispatch?.hub;
          if (!hub || typeof hub.forEachOnline !== "function") return;
          const ms = tickCtx?.nowMs ?? Date.now();
          const dk = todayKey(ms);
          const wk = weekKey(ms);
          hub.forEachOnline((onlineSession) => {
            const op = onlineSession?.player;
            const cc = op?.state?.activities?.coreC;
            if (!cc) return;
            for (const actIdStr of Object.keys(cc.lOrder || {})) {
              const actId = toNum(actIdStr, DEFAULT_LORDER_ACT);
              const cfg = getLOrderCfg(deps?.config, actId);
              const st = ensureLOrderState(cc, actId, dk, wk, op, cfg.expCfg);
              hub.sendToPlayer(op.id, 23685, {
                activity_id: actId,
                lev: st.lev,
                exp: st.exp,
                buy_statue: st.buyStatue,
                stage: st.stage,
                lev_data: cfg.rows.map((r) => ({ lev: toNum(r.l2e3v, 0), num: 1 })),
                list: cfg.rows.map((r) => {
                  const gid = toNum(r.i2d, 0);
                  const needLv = toNum(r.l2e3v, 0);
                  return {
                    gift_id: gid,
                    free_statue: st.claimedFree[String(gid)] ? 2 : st.lev >= needLv ? 1 : 0,
                    statue: st.claimedCharge[String(gid)] ? 2 : st.buyStatue === 1 && st.lev >= needLv ? 1 : 0,
                  };
                }),
                task_status: st.taskStatus,
                week_count: clampInt(st.weekCount, 0, 127),
                day_count: clampInt(st.dayCount, 0, 127),
              });
            }
            const store = tickCtx?.store || deps?.store;
            if (store && typeof store.savePlayer === "function") store.savePlayer(op);
          });
        },
      });
    }
    return count;
  },
};
