// SLG 领地 / 领土系统共用工具（jxjz / hilltop / granary / holyland）。
//
// 持久化策略：
//   - 玩家状态：player.state.slg.land.{jxjz, hilltop, granary, holyland}（getBucket + savePlayer）
//   - 跨玩家共享状态：__xk_slg_land_system__ 的 slgLandDb（loadGlobalDb + saveGlobalDb）
//   - 只读读取 __xk_social_system__ 的 xkSocialDb.guilds（绝不写入社交 DB）
import {
  toNum,
  clampInt,
  toInt64Str,
  nowSec,
  todayKey,
  getBucket,
  loadGlobalDb,
  readConfig,
  parseGoodsStr,
  safePlayerBrief,
} from "../ext-helpers.js";

export const SLG_LAND_SYS_UID = "__xk_slg_land_system__";
export const SLG_LAND_DB_FIELD = "slgLandDb";
export const SOCIAL_SYS_UID = "__xk_social_system__";
export const SOCIAL_DB_FIELD = "xkSocialDb";
export const SERVER_ID = 1;
export const DAY_SEC = 86400;

export const DEFAULT_HERO_IDS = [101010, 102010, 102020, 103010, 103020, 104010];
export const DEFAULT_BEAST_IDS = [4001, 4002, 5001, 5002];

export const NPC_PROFILES = Object.freeze([
  { id: 930001, name: "星穹守望", level: 65, fc: 32000, serverId: 1, sex: 1, officer: 1 },
  { id: 930002, name: "霜狼领主", level: 62, fc: 28500, serverId: 1, sex: 1, officer: 2 },
  { id: 930003, name: "绯月琴师", level: 60, fc: 25800, serverId: 1, sex: 2, officer: 1 },
  { id: 930004, name: "铁壁重骑", level: 58, fc: 23000, serverId: 1, sex: 1, officer: 1 },
  { id: 930005, name: "晨露祭司", level: 56, fc: 20500, serverId: 1, sex: 2, officer: 1 },
  { id: 930006, name: "暗影游侠", level: 54, fc: 18200, serverId: 1, sex: 1, officer: 1 },
  { id: 930007, name: "苍雷法师", level: 52, fc: 16400, serverId: 1, sex: 2, officer: 1 },
  { id: 930008, name: "荒原旅者", level: 50, fc: 14800, serverId: 1, sex: 1, officer: 1 },
]);

export function hashInt(seed) {
  const s = String(seed ?? "0");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRand(seed, index = 0) {
  let x = (hashInt(`${seed}:${index}`) ^ 0x9e3779b9) >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return (x >>> 0) / 4294967296;
}

export function loadLandDb(store) {
  return loadGlobalDb(store, SLG_LAND_SYS_UID, SLG_LAND_DB_FIELD, () => ({
    nextReplayId: 700001,
    nextLogId: 1,
    nextHeroUid: 101,
    jxjz: {
      rankings: {},
      snapshots: {},
      logs: {},
    },
    hilltop: {
      season: 1,
      ladders: {},
      knockout: null,
      guessPools: {},
      topLikes: {},
      logs: {},
    },
    granary: {
      carts: {},
    },
    holyland: {
      period: 1,
      topLikes: {},
      guessTotals: {},
      matches: null,
      prelimRanks: null,
      myHistory: {},
    },
  }));
}

export function allocReplayId(db) {
  if (!Number.isFinite(db.nextReplayId) || db.nextReplayId < 1) db.nextReplayId = 700001;
  return db.nextReplayId++;
}

export function allocLogId(db) {
  if (!Number.isFinite(db.nextLogId) || db.nextLogId < 1) db.nextLogId = 1;
  return db.nextLogId++;
}

export function allocHeroUid(db) {
  // jxjz 31724 的 i2d 是 int16，这里将 uid 保持在 1..30000 安全范围
  if (!Number.isFinite(db.nextHeroUid) || db.nextHeroUid < 101 || db.nextHeroUid > 30000) {
    db.nextHeroUid = 101;
  }
  return db.nextHeroUid++;
}

export function getLandState(player) {
  return getBucket(player, "slg", "land", () => ({
    jxjz: null,
    hilltop: null,
    granary: null,
    holyland: null,
  }));
}

export function dayKeyOf(ctx) {
  const sec = nowSec(ctx);
  return todayKey(sec * 1000);
}

export function parseRange(raw, fallbackMin = 0, fallbackMax = 0) {
  if (typeof raw !== "string") return [fallbackMin, fallbackMax];
  const nums = raw.replace(/[\[\]]/g, "").split(",").map((s) => toNum(s.trim(), NaN));
  if (nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
    return [nums[0], nums[1]];
  }
  return [fallbackMin, fallbackMax];
}

export function parseItems(raw) {
  if (!raw) return [];
  return parseGoodsStr(raw);
}

export function buildShowStr(player) {
  const show = player?.state?.core?.show;
  if (Array.isArray(show) && show.length > 0) {
    return show.map((it) => ({
      k2e3y: clampInt(it.k2e3y ?? it.key ?? it.k, 0, 32767),
      v2a3l: String(it.v2a3l ?? it.val ?? it.v ?? ""),
    }));
  }
  return [];
}

export function buildShowKeyValStr(player) {
  const arr = buildShowStr(player);
  return arr.map((it) => ({ key: it.k2e3y, val: it.v2a3l }));
}

export function buildShowUint(player) {
  const arr = buildShowStr(player);
  return arr.map((it) => ({ key: it.k2e3y, val: Math.max(0, toNum(it.v2a3l, 0)) }));
}

export function readSocialGuild(store, player) {
  const gid = Math.max(0, toNum(player?.state?.social?.guildId, 0));
  if (!gid) return null;
  const acc = store?.getAccount ? store.getAccount(SOCIAL_SYS_UID) : null;
  const socialDb = acc && typeof acc[SOCIAL_DB_FIELD] === "object" ? acc[SOCIAL_DB_FIELD] : null;
  const g = socialDb?.guilds?.[String(gid)] || socialDb?.guilds?.[gid];
  if (!g || typeof g !== "object") return null;
  const members = (Array.isArray(g.members) ? g.members : []).map((m) => {
    const pid = toNum(m.playerId, 0);
    const snap = socialDb.players?.[String(pid)] || socialDb.players?.[pid] || null;
    const live = pid && store?.getPlayer ? store.getPlayer(pid) : null;
    const level = clampInt(live?.level ?? snap?.level ?? 1, 1, 65535);
    const fc = Math.max(1000, toNum(live?.state?.core?.f2c ?? snap?.fc ?? level * 1200, level * 1200));
    const post = clampInt(m.post, 0, 255);
    return {
      playerId: pid,
      name: live?.name || snap?.name || `成员${pid}`,
      sex: clampInt(live?.sex ?? snap?.sex ?? 1, 0, 255),
      level,
      post,
      enterTime: Math.max(0, toNum(m.enterTime ?? m.joinTime, 0)),
      lastLogout: Math.max(0, toNum(live?.lastLogout ?? snap?.lastLogout, 0)),
      status: live ? 1 : 0,
      value: Math.max(0, toNum(m.value ?? m.donate, 0)),
      dailyValue: Math.max(0, toNum(m.dailyValue, 0)),
      fc,
      activeLev: clampInt(m.activeLev, 0, 255),
      show: buildShowUint(live),
      officer: post >= 100 ? 1 : post >= 80 ? 2 : 0,
    };
  }).filter((m) => m.playerId > 0);
  return {
    id: toNum(g.id, gid),
    name: typeof g.name === "string" && g.name ? g.name : `公会${gid}`,
    members,
  };
}

export function getHeroBaseIds(config) {
  const tbl = readConfig(config, "h4e5ro_cfg");
  // h4e5ro_cfg["1"] 是常量表，["2"] 才是真实英雄配置表
  const pool = tbl?.["2"] || null;
  if (pool && typeof pool === "object") {
    const ids = Object.values(pool)
      .map((row) => toNum(row?.b2a3se_id, 0))
      .filter((n) => n > 0);
    if (ids.length >= 6) return ids.slice(0, 48);
  }
  return DEFAULT_HERO_IDS.slice();
}

export function getHeroMeta(config, baseId) {
  const row = readConfig(config, "h4e5ro_cfg")?.["2"]?.[String(baseId)];
  return {
    name: typeof row?.n2a3me === "string" && row.n2a3me ? row.n2a3me : `英雄${baseId}`,
    job: clampInt(row?.c2a3reer, 0, 255),
    realm: clampInt(row?.r2e3alm, 0, 255),
  };
}

export function getBeastName(config, beastId) {
  const row = readConfig(config, "b4e5ast_cfg")?.["2"]?.[String(beastId)];
  return typeof row?.b2e3ast_name === "string" && row.b2e3ast_name ? row.b2e3ast_name : `魔宠${beastId}`;
}

export function toUnobfuscatedHeroes(heroes) {
  return (Array.isArray(heroes) ? heroes : []).map((h, idx) => ({
    id: Math.max(1, toNum(h.id ?? h.i2d, idx + 1)),
    base_id: Math.max(1, toNum(h.base_id ?? h.b2a3se_id, DEFAULT_HERO_IDS[idx % DEFAULT_HERO_IDS.length])),
    stage: clampInt(h.stage ?? h.s2t3age, 0, 32767),
    lev: clampInt(h.lev ?? h.l2e3v ?? h.l2e3vel, 1, 32767),
    star: clampInt(h.star ?? h.s2t3ar, 1, 127),
    pos: clampInt(h.pos ?? h.p2o3s, 1, 127),
    extra_attr: Array.isArray(h.extra_attr ?? h.e2x3tra_attr) ? (h.extra_attr ?? h.e2x3tra_attr) : [],
    hn_base_id: toNum(h.hn_base_id ?? h.h2n3_base_id, 0),
  }));
}

export function getBeastBaseIds(config) {
  const tbl = readConfig(config, "b4e5ast_cfg")?.["2"];
  if (tbl && typeof tbl === "object") {
    const ids = Object.keys(tbl).map((k) => toNum(k, 0)).filter((n) => n > 0);
    if (ids.length > 0) return ids;
  }
  return DEFAULT_BEAST_IDS.slice();
}

export function calcHeroAttrs(star = 8, level = 300) {
  const atk = Math.round(800 + level * 12 + star * 180);
  const pdef = Math.round(320 + level * 5 + star * 70);
  const mdef = Math.round(300 + level * 5 + star * 65);
  const hp = Math.round(6000 + level * 120 + star * 1400);
  const fc = Math.ceil(atk + 3 * pdef + 3 * mdef + 0.15 * hp);
  return {
    attrs: [
      { k2e3y: 1, v2a3lue: atk },
      { k2e3y: 2, v2a3lue: hp },
      { k2e3y: 3, v2a3lue: pdef },
      { k2e3y: 4, v2a3lue: mdef },
    ],
    hp,
    fc,
  };
}

export function buildLineupHeroes(player, config, maxCount = 6) {
  const list = player?.state?.core?.heroes?.list;
  const result = [];
  if (Array.isArray(list) && list.length > 0) {
    const sorted = [...list].sort((a, b) => toNum(b.f2c, 0) - toNum(a.f2c, 0)).slice(0, maxCount);
    sorted.forEach((h, idx) => {
      const star = clampInt(h.s2t3ar ?? 5, 1, 30);
      const lev = clampInt(h.l2e3v ?? h.l2e3vel ?? player?.level ?? 1, 1, 1000);
      const baseId = Math.max(1, toNum(h.b2a3se_id ?? h.base_id, DEFAULT_HERO_IDS[idx % DEFAULT_HERO_IDS.length]));
      result.push({
        i2d: Math.max(1, toNum(h.i2d ?? h.id, idx + 1)),
        b2a3se_id: baseId,
        h2e3ro_realm: clampInt(h.r2e3alm, 0, 10),
        s2t3age: clampInt(h.s2t3age, 0, 20),
        l2e3v: lev,
        s2t3ar: star,
        c2o3lor: clampInt(Math.min(6, Math.max(3, Math.floor(star / 2) + 2)), 1, 6),
        p2o3s: idx + 1,
        e2x3tra_attr: [],
        h2n3_base_id: 0,
      });
    });
    return result;
  }
  const baseIds = getHeroBaseIds(config);
  const lev = clampInt(player?.level ?? 30, 1, 500);
  for (let i = 0; i < Math.min(3, maxCount); i++) {
    result.push({
      i2d: i + 1,
      b2a3se_id: baseIds[i % baseIds.length],
      h2e3ro_realm: 0,
      s2t3age: 1,
      l2e3v: lev,
      s2t3ar: 5,
      c2o3lor: 4,
      p2o3s: i + 1,
      e2x3tra_attr: [],
      h2n3_base_id: 0,
    });
  }
  return result;
}

export function buildNpcLineupHeroes(seed, config, level = 60, count = 4) {
  const baseIds = getHeroBaseIds(config);
  const out = [];
  for (let i = 0; i < count; i++) {
    const pick = Math.floor(seededRand(seed, i + 1) * baseIds.length);
    out.push({
      i2d: 5000 + i + 1,
      b2a3se_id: baseIds[pick % baseIds.length],
      h2e3ro_realm: 0,
      s2t3age: 2,
      l2e3v: clampInt(level, 1, 600),
      s2t3ar: 8,
      c2o3lor: 5,
      p2o3s: i + 1,
      e2x3tra_attr: [],
      h2n3_base_id: 0,
    });
  }
  return out;
}

export function buildLineupBeasts(seed, config, count = 1) {
  const ids = getBeastBaseIds(config);
  const out = [];
  for (let i = 0; i < count; i++) {
    const pick = Math.floor(seededRand(seed, 50 + i) * ids.length);
    out.push({
      b2e3ast_id: ids[pick % ids.length],
      s2t3ar_stage: 1,
      b2e3ast_star: 3,
      b2e3ast_lev: 10,
      b2e3ast_pos: i + 1,
      a2w3ake: 0,
    });
  }
  return out;
}

export function simulateBattleWin(atkFc, defFc, seed) {
  const a = Math.max(100, toNum(atkFc, 1000));
  const d = Math.max(100, toNum(defFc, 1000));
  const ratio = a / (a + d);
  const bonus = (seededRand(seed, 99) - 0.5) * 0.16;
  return ratio + bonus >= 0.48;
}

export function selfSummary(ctx) {
  const b = safePlayerBrief(ctx.player);
  return {
    ...b,
    serverId: SERVER_ID,
    show: buildShowStr(ctx.player),
    showKV: buildShowKeyValStr(ctx.player),
  };
}

export function cycleBounds(nowS, durationDays = 7) {
  const periodSec = durationDays * DAY_SEC;
  // 以 UTC+8 零点对齐周期边界，保证跨重启一致且处于活动进行中
  const offset = 8 * 3600;
  const shifted = nowS + offset;
  const periodIdx = Math.floor(shifted / periodSec);
  const start = periodIdx * periodSec - offset;
  const over = start + periodSec;
  const openDay = Math.max(1, Math.min(durationDays, Math.floor((nowS - start) / DAY_SEC) + 1));
  return { periodIdx, start, over, openDay };
}

export function playerIdStr(v) {
  return toInt64Str(toNum(v, 0));
}

export function readOpenDay(ctx) {
  const p = ctx?.player;
  const openRaw = p?.openTime ?? p?.createdAt ?? 0;
  const openMs = typeof openRaw === "string" ? Date.parse(openRaw) : (openRaw > 1e12 ? openRaw : openRaw * 1000);
  if (Number.isFinite(openMs) && openMs > 0) {
    const nowS = nowSec(ctx);
    const offset = 8 * 3600;
    const openDayIdx = Math.floor((Math.floor(openMs / 1000) + offset) / DAY_SEC);
    const nowDayIdx = Math.floor((nowS + offset) / DAY_SEC);
    return Math.max(1, nowDayIdx - openDayIdx + 1);
  }
  return Math.max(1, toNum(p?.state?.core?.openDay, 1));
}
