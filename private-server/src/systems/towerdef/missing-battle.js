// 塔防/副本/巅峰之战/神域/任务成就/兑换补充协议处理器（23 个真实 C→S 协议）。
// 覆盖：
//   - 巅峰之战 (peakctrl.ts): 15700, 15701, 15702（推送 15703；15703 为纯 S→C 不注册）
//   - 活跃宝箱与成就 (taskctrl.ts): 16102, 16201, 16202
//   - 日常/试炼副本 SLFB (slfbctrl.ts): 16820, 16821, 16822（推送 16823）, 16825, 16826, 16827, 16858
//   - 神域/魔物森林 BDGN (bdgnctrl.ts): 16830, 16831（推送 16832/16841）, 16833, 16834, 16835, 16836, 16839
//   - 守卫远征推荐阵容 (guardjzctrl.ts): 16901
//   - 背包兑换 (bagctrl.ts): 32310
//   - 主城条件任务统计 (maincityctrl.ts): 32315
import { registerHandlers, getBucket, weekKey } from "../ext-helpers.js";
import {
  HANDLER_PATH,
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  endOfTodaySec,
  parseTupleTimeSec,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
  ensureCore,
  loadTowerdefDb,
  saveGlobalDb,
  nextRand,
} from "./helpers.js";

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const SLFB_DEFAULT_IDS = [201, 301, 401, 501];

function monthKey(ms) {
  return new Date(Number(ms) + TZ_OFFSET_MS).toISOString().slice(0, 7);
}

function endOfWeekSec(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  const daysToSun = (7 - d.getUTCDay()) % 7;
  d.setUTCDate(d.getUTCDate() + daysToSun);
  d.setUTCHours(23, 59, 59, 0);
  return Math.floor((d.getTime() - TZ_OFFSET_MS) / 1000);
}

function endOfMonthSec(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  d.setUTCHours(23, 59, 59, 0);
  return Math.floor((d.getTime() - TZ_OFFSET_MS) / 1000);
}

function parseIntListStr(raw, fallback = []) {
  if (typeof raw !== "string") return fallback;
  const nums = raw.match(/\d+/g);
  if (!nums || nums.length === 0) return fallback;
  return nums.map((x) => toNum(x, 0)).filter((n) => n > 0);
}

function parseWeightPairs(raw) {
  const out = [];
  if (typeof raw !== "string") return out;
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(raw))) {
    const id = toNum(m[1], 0);
    const weight = toNum(m[2], 0);
    if (id > 0 && weight > 0) out.push({ id, weight });
  }
  return out;
}

function buildCoreHeroLineup(player, config, mode = "dungeon") {
  const { core } = ensureCore(player, config);
  const src = (core.heroes?.list || []).slice(0, 6);
  const brief = safePlayerBrief(player);
  const fallbackBase = [105010, 105020, 105030];
  const heroes = src.length > 0
    ? src
    : fallbackBase.map((bid, idx) => ({
      i2d: idx + 1,
      b2a3se_id: bid,
      s2t3age: 1,
      l2e3vel: Math.max(1, brief.level),
      s2t3ar: 5,
      l2i3nk_id: 0,
      l2i3nk_weapon: 0,
    }));
  if (mode === "peak") {
    return heroes.map((h, idx) => ({
      b2a3se_id: toNum(h.b2a3se_id, 105010),
      l2e3vel: clampInt(h.l2e3vel, 1, 32767),
      s2t3ar: clampInt(h.s2t3ar, 0, 32767),
      p2o3s: clampInt(idx + 1, 1, 6),
      f2c: Math.max(100, Math.trunc(brief.fc / Math.max(1, heroes.length))),
      f2a3shion_id: 0,
      e2x3tra_attr: [],
    }));
  }
  const heroList = heroes.map((h, idx) => ({
    i2d: toNum(h.i2d, idx + 1),
    b2a3se_id: toNum(h.b2a3se_id, 105010),
    s2t3age: clampInt(h.s2t3age, 0, 32767),
    l2e3vel: clampInt(h.l2e3vel, 1, 32767),
    s2t3ar: clampInt(h.s2t3ar, 0, 255),
    l2i3nk_id: toNum(h.l2i3nk_id, 0),
    l2i3nk_weapon: clampInt(h.l2i3nk_weapon, -128, 127),
    e2x3tra_attr: [],
  }));
  const posList = heroList.map((h, idx) => ({ p2o3s: clampInt(idx + 1, 1, 6), i2d: h.i2d }));
  return { heroList, posList };
}

// ---------- 1. 巅峰之战（15700-15702，推送 15703）----------
function getPeakCfgConst(config, key, fallback) {
  const row = readConfig(config, "p4e5ak_race_cfg")?.["1"]?.[key];
  return row?.v2a3l !== undefined ? row.v2a3l : fallback;
}

function ensurePeakPoint(db, pointId, config) {
  if (!db.peakPoints || typeof db.peakPoints !== "object") db.peakPoints = {};
  const key = String(pointId);
  const row = readConfig(config, "p4e5ak_race_cfg")?.["2"]?.[key];
  if (!db.peakPoints[key] || typeof db.peakPoints[key] !== "object") {
    const level = toNum(row?.l2e3vel, 1);
    db.peakPoints[key] = {
      point_id: pointId,
      occupy_id: 0,
      occupy_name: row?.n2a3me ? `${row.n2a3me}守卫` : `巅峰守卫${pointId}`,
      occupy_show: [],
      occupy_fc: Math.max(10000, (4 - Math.min(3, level)) * 50000),
      occupy_level: 50 + (4 - Math.min(3, level)) * 10,
      occupy_officer: 0,
      step: 1,
      heroes: [
        { b2a3se_id: 105010, l2e3vel: 60, s2t3ar: 5, p2o3s: 1, f2c: 20000, f2a3shion_id: 0, e2x3tra_attr: [] },
        { b2a3se_id: 105020, l2e3vel: 60, s2t3ar: 5, p2o3s: 2, f2c: 20000, f2a3shion_id: 0, e2x3tra_attr: [] },
      ],
      logs: [],
    };
  }
  if (!Array.isArray(db.peakPoints[key].logs)) db.peakPoints[key].logs = [];
  if (!Array.isArray(db.peakPoints[key].heroes)) db.peakPoints[key].heroes = [];
  return db.peakPoints[key];
}

function ensurePeakState(player) {
  return getBucket(player, "towerdef", "peak", () => ({
    battleCd: 0,
    nextRecordId: 1,
  }));
}

// ---------- 2. 活跃宝箱与成就（16102, 16201, 16202）----------
function ensureAchieveState(player) {
  const st = getBucket(player, "towerdef", "achieve", () => ({
    claimed: {},
    progress: {},
    exp: 0,
    lev: 0,
  }));
  if (!st.claimed || typeof st.claimed !== "object") st.claimed = {};
  if (!st.progress || typeof st.progress !== "object") st.progress = {};
  if (typeof st.exp !== "number" || st.exp < 0) st.exp = 0;
  if (typeof st.lev !== "number" || st.lev < 0) st.lev = 0;
  return st;
}

function deriveAchieveProgress(player, core, mapping, achState) {
  const explicit = achState.progress?.[String(mapping)];
  const stored = toNum(explicit, 0);
  const brief = safePlayerBrief(player);
  const heroList = Array.isArray(core.heroes?.list) ? core.heroes.list : [];
  switch (toNum(mapping, 0)) {
    case 101: return Math.max(stored, 1, toNum(player?.loginDays, 1));
    case 501: return Math.max(stored, brief.level);
    case 1501: {
      const sumLv = heroList.reduce((s, h) => s + Math.max(0, toNum(h?.l2e3vel, 0)), 0);
      return Math.max(stored, sumLv);
    }
    case 4601: return Math.max(stored, toNum(core.f2c, 0) || brief.fc);
    case 1417: {
      const cnt5 = heroList.filter((h) => toNum(h?.s2t3ar, 0) >= 5).length;
      return Math.max(stored, cnt5);
    }
    case 1201: return Math.max(stored, toNum(core.recruit?.total, 0));
    default: return stored;
  }
}

// ---------- 3. SLFB 试炼/日常副本（16820-16822, 16825-16827, 16858）----------
function getSlfbTypeIds(config) {
  const grp = readConfig(config, "d4a5ily_dungeon_cfg")?.["1"] || {};
  const ids = Object.values(grp)
    .filter((r) => toNum(r?.t2y3pe, 0) >= 2)
    .map((r) => toNum(r?.d2u3n_id, 0))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  return ids.length > 0 ? ids : SLFB_DEFAULT_IDS;
}

function getSlfbGuardMap(config, dunId) {
  const grp = readConfig(config, "d4a5ily_dungeon_cfg")?.["2"] || {};
  const list = [];
  for (const row of Object.values(grp)) {
    if (toNum(row?.d2u3n_id, 0) === dunId) {
      list.push(row);
    }
  }
  list.sort((a, b) => toNum(a.g2u3ard, 0) - toNum(b.g2u3ard, 0));
  return list;
}

function getSlfbMopCost(config, dunId, nextGoldIndex) {
  const tbl = readConfig(config, "d4a5ily_dungeon_cfg")?.["3"] || {};
  const key = String(dunId * 100 + clampInt(nextGoldIndex, 1, 99));
  const row = tbl[key];
  const parsed = parseGoodsStr(row?.c2o3st);
  return parsed.length > 0 ? parsed : [{ id: 1, num: 20 }];
}

function getSlfbMilestoneRows(config, dunId) {
  const raw = readConfig(config, "d4a5ily_dungeon_cfg")?.["5"]?.[String(dunId)];
  if (!raw || typeof raw !== "object") return [];
  const arr = Array.isArray(raw) ? raw : Object.values(raw);
  return arr
    .filter((r) => r && toNum(r.g2u3ard_id, 0) > 0)
    .sort((a, b) => toNum(a.g2u3ard_id, 0) - toNum(b.g2u3ard_id, 0));
}

function ensureSharedDungeon(player, dunId, ms) {
  const day = todayKey(ms);
  const dun = getBucket(player, "battle", "dungeon", () => ({}));
  const key = String(toNum(dunId, 0));
  if (!dun[key] || typeof dun[key] !== "object") {
    dun[key] = {
      guard: 0,
      freeMop: 0,
      goldMop: 0,
      reward: [],
      battleTimes: 0,
      isDaily: 0,
      dailyRate: 0,
      lastGuard: 0,
      day,
    };
  }
  const st = dun[key];
  if (!Array.isArray(st.reward)) st.reward = [];
  if (st.day !== day) {
    st.day = day;
    st.freeMop = 0;
    st.goldMop = 0;
    st.battleTimes = 0;
    st.isDaily = 0;
    st.dailyRate = 0;
  }
  return st;
}

function buildSlfbPassEntry(dunId, st) {
  return {
    d2u3n_id: dunId,
    g2u3ard: toNum(st.guard, 0),
    f2r3ee_mop_num: clampInt(st.freeMop, 0, 127),
    g2o3ld_mop_num: clampInt(st.goldMop, 0, 127),
    r2e3ward: (Array.isArray(st.reward) ? st.reward : []).map((id) => ({ g2u3ard_id: toNum(id, 0) })),
    b2a3ttle_times: clampInt(st.battleTimes, 0, 127),
  };
}

function ensureSlfbMeta(player) {
  const meta = getBucket(player, "towerdef", "slfbMeta", () => ({
    isRed: 1,
  }));
  if (meta.isRed === undefined) meta.isRed = 1;
  return meta;
}

// ---------- 4. 神域/魔物森林 BDGN（16830, 16831, 16833-16836, 16839）----------
function getBdgnConst(config, key, fallback) {
  const row = readConfig(config, "g4o5d_dungeon_cfg")?.["1"]?.[key];
  return row?.v2a3lue !== undefined ? row.v2a3lue : fallback;
}

function pickBdgnMonType(config, stateObj, slotType) {
  const monCfg = readConfig(config, "g4o5d_dungeon_cfg")?.["2"] || {};
  const list = Object.values(monCfg).filter((r) => toNum(r?.t2y3pe, 0) === slotType);
  if (list.length === 0) return slotType === 2 ? 3 : 1;
  const idx = Math.floor(nextRand(stateObj) * list.length) % list.length;
  return toNum(list[idx]?.m2o3n_type, slotType === 2 ? 3 : 1);
}

function seedBdgnShop(config) {
  const shopTbl = readConfig(config, "g4o5d_dungeon_cfg")?.["7"] || {};
  const rows = Object.values(shopTbl)
    .sort((a, b) => toNum(a?.i2d, 0) - toNum(b?.i2d, 0))
    .slice(0, 6);
  return rows.map((row, idx) => ({
    p2o3s: idx + 1,
    i2d: toNum(row.i2d, idx + 1),
    b2u3y_times: 0,
  }));
}

function seedBdgnSlots(config, stateObj) {
  const slots = [];
  // 1..3 日常守卫 (type=1), 4..5 周常守卫 (type=2), 6 神秘商店占位
  for (let p = 1; p <= 5; p++) {
    const type = p <= 3 ? 1 : 2;
    const monType = pickBdgnMonType(config, stateObj, type);
    slots.push({
      p2o3s: p,
      t2y3pe: type,
      m2o3n_type: monType,
      m2o3n_id: 210100 + monType * 10 + p,
      f2c: 20000 * monType + p * 1000,
      i2s3_done: 0,
    });
  }
  return slots;
}

function ensureBdgnState(player, config, ms) {
  const day = todayKey(ms);
  const wk = weekKey(ms);
  const mo = monthKey(ms);
  const defaultGod = toNum(getBdgnConst(config, "g2o3d_id", 4001), 4001);
  const bdgn = getBucket(player, "towerdef", "bdgn", () => ({
    dayKey: day,
    weekKey: wk,
    monthKey: mo,
    godId: defaultGod,
    times: 0,
    dailyKills: 0,
    shopPos: 6,
    shopList: seedBdgnShop(config),
    slots: [],
    weekTasks: {},
    weekClaimed: {},
    active: 0,
    monthRewards: [],
    attrs: {},
    rngState: (toNum(player?.id, 1) * 1103515245 + 12345) >>> 0,
  }));
  if (!Array.isArray(bdgn.slots) || bdgn.slots.length === 0) {
    bdgn.slots = seedBdgnSlots(config, bdgn);
  }
  if (!Array.isArray(bdgn.shopList) || bdgn.shopList.length === 0) {
    bdgn.shopList = seedBdgnShop(config);
  }
  if (!bdgn.weekTasks || typeof bdgn.weekTasks !== "object") bdgn.weekTasks = {};
  if (!bdgn.weekClaimed || typeof bdgn.weekClaimed !== "object") bdgn.weekClaimed = {};
  if (!Array.isArray(bdgn.monthRewards)) bdgn.monthRewards = [];
  if (!bdgn.attrs || typeof bdgn.attrs !== "object") bdgn.attrs = {};
  if (!bdgn.godId) bdgn.godId = defaultGod;
  if (!bdgn.shopPos) bdgn.shopPos = 6;

  if (bdgn.dayKey !== day) {
    bdgn.dayKey = day;
    bdgn.times = 0;
    bdgn.dailyKills = 0;
    bdgn.slots = seedBdgnSlots(config, bdgn);
    bdgn.shopList = seedBdgnShop(config);
  }
  if (bdgn.weekKey !== wk) {
    bdgn.weekKey = wk;
    bdgn.weekTasks = {};
    bdgn.weekClaimed = {};
    bdgn.attrs = {};
  }
  if (bdgn.monthKey !== mo) {
    bdgn.monthKey = mo;
    bdgn.active = 0;
    bdgn.monthRewards = [];
  }
  return bdgn;
}

function bdgnAttrPairs(bdgn) {
  return Object.entries(bdgn.attrs || {})
    .map(([k, v]) => ({ k2e3y: toNum(k, 0), v2a3l: toNum(v, 0) }))
    .filter((p) => p.k2e3y > 0 && p.v2a3l !== 0)
    .sort((a, b) => a.k2e3y - b.k2e3y);
}

function addBdgnTaskProgress(bdgn, taskId, delta = 1) {
  const k = String(taskId);
  bdgn.weekTasks[k] = toNum(bdgn.weekTasks[k], 0) + delta;
  return { t2a3sk_id: toNum(taskId, 0), v2a3l: clampInt(bdgn.weekTasks[k], 0, 32767) };
}

export function registerMissingBattle(dispatch, protocol) {
  const defs = [
    // ---------- 巅峰之战 (peakctrl.ts) ----------
    {
      id: 15700,
      status: "implemented",
      note: "巅峰之战信息（6 个据点占领态、挑战冷却、战报日志，全服持久化）",
      fn: (ctx) => {
        const peak = ensurePeakState(ctx.player);
        const { db } = loadTowerdefDb(ctx.store);
        const pointList = [];
        for (let pid = 1; pid <= 6; pid++) {
          const pt = ensurePeakPoint(db, pid, ctx.config);
          pointList.push({
            p2o3int_id: pid,
            o2c3cupy_id: toNum(pt.occupy_id, 0),
            o2c3cupy_name: pt.occupy_name || "",
            o2c3cupy_show: Array.isArray(pt.occupy_show) ? pt.occupy_show : [],
            o2c3cupy_fc: toNum(pt.occupy_fc, 0),
            o2c3cupy_level: clampInt(pt.occupy_level, 1, 32767),
            o2c3cupy_officer: clampInt(pt.occupy_officer, 0, 32767),
            l2o3g_list: pt.logs.slice(0, 10),
          });
        }
        return fillReply(ctx.proto, 15700, {
          b2a3ttle_cd: Math.max(0, toNum(peak.battleCd, 0)),
          p2o3int_list: pointList,
        });
      },
    },
    {
      id: 15701,
      status: "implemented",
      note: "巅峰之战据点挑战预览（返回占领者与防守阵容）",
      fn: (ctx) => {
        const pointId = clampInt(ctx.data.p2o3int_id, 1, 6);
        const count = clampInt(ctx.data.c2o3unt, 1, 10);
        const { db } = loadTowerdefDb(ctx.store);
        const pt = ensurePeakPoint(db, pointId, ctx.config);
        return fillReply(ctx.proto, 15701, {
          c2o3unt: count,
          p2o3int_id: pointId,
          s2t3ep: toNum(pt.step, 1),
          o2c3cupy_id: toNum(pt.occupy_id, 0),
          o2c3cupy_name: pt.occupy_name || "",
          o2c3cupy_show: Array.isArray(pt.occupy_show) ? pt.occupy_show : [],
          o2c3cupy_level: clampInt(pt.occupy_level, 1, 32767),
          o2c3cupy_officer: clampInt(pt.occupy_officer, 0, 32767),
          h2e3ros: pt.heroes,
        });
      },
    },
    {
      id: 15702,
      status: "implemented",
      note: "巅峰之战发起挑战（校验 CD 与自身占领态、结算占领/战报、推送 15703）",
      fn: (ctx) => {
        const sec = nowSec(ctx);
        const pointId = toNum(ctx.data.p2o3int_id, 0);
        if (pointId < 1 || pointId > 6) {
          return fillReply(ctx.proto, 15702, { r2e3s: 0, m2s3g: "无效的巅峰据点" });
        }
        const steps = parseIntListStr(getPeakCfgConst(ctx.config, "b2a3ttle_step", "[1,5,10]"), [1, 5, 10]);
        const countRaw = toNum(ctx.data.c2o3unt, steps[0] || 1);
        const count = steps.includes(countRaw) ? countRaw : (steps[0] || 1);
        const peak = ensurePeakState(ctx.player);
        if (toNum(peak.battleCd, 0) > sec) {
          return fillReply(ctx.proto, 15702, { r2e3s: 0, m2s3g: "挑战冷却中" });
        }
        const brief = safePlayerBrief(ctx.player);
        const { acc, db } = loadTowerdefDb(ctx.store);
        const pt = ensurePeakPoint(db, pointId, ctx.config);
        if (toNum(pt.occupy_id, 0) === brief.id) {
          return fillReply(ctx.proto, 15702, { r2e3s: 0, m2s3g: "你已占领该据点" });
        }
        const failCd = Math.max(1, toNum(getPeakCfgConst(ctx.config, "b2a3ttle_fail_cd", 10), 10));
        const maxRound = clampInt(getPeakCfgConst(ctx.config, "b2a3ttle_max_round", 20), 1, 255);
        const win = toNum(pt.occupy_id, 0) === 0 || brief.fc >= toNum(pt.occupy_fc, 0);
        const recId = peak.nextRecordId++;
        const playId = sec * 1000 + (recId % 1000);
        if (win) {
          const lineup = buildCoreHeroLineup(ctx.player, ctx.config, "peak");
          pt.occupy_id = brief.id;
          pt.occupy_name = brief.name;
          pt.occupy_fc = brief.fc;
          pt.occupy_level = brief.level;
          pt.occupy_show = [];
          pt.step = count;
          pt.heroes = lineup;
          pt.logs.unshift({
            r2e3cord_id: playId,
            s2t3ep: count,
            t2i3me: sec,
            i2d: brief.id,
            l2e3vel: brief.level,
            n2a3me: brief.name,
            f2c: brief.fc,
            s2h3ow: [],
            h2e3ros: lineup,
          });
          if (pt.logs.length > 10) pt.logs.length = 10;
          peak.battleCd = 0;
          const ptCfg = readConfig(ctx.config, "p4e5ak_race_cfg")?.["2"]?.[String(pointId)];
          const gainId = toNum(ptCfg?.g2a3in, 0);
          if (gainId > 0) grantItems(ctx, [{ id: gainId, num: 1 }]);
          saveGlobalDb(ctx.store, acc);
        } else {
          peak.battleCd = sec + failCd;
        }
        savePlayer(ctx);
        ctx.send(15703, fillReply(ctx.proto, 15703, {
          p2o3int_id: pointId,
          s2t3ep: count,
          r2e3play_id: playId,
          b2a3ttle_type: 1,
          r2e3sult: win ? 1 : 0,
          r2o3und_end: 1,
          r2o3und_max: maxRound,
          o2b3jects: [],
          p2_3stat: [],
        }));
        return fillReply(ctx.proto, 15702, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // ---------- 活跃宝箱与成就 (taskctrl.ts) ----------
    {
      id: 16102,
      status: "implemented",
      note: "领取每日活跃宝箱奖励（复用 core.tasks.activity，按 t4a5sk_cfg[1] 校验活跃度并发奖）",
      fn: (ctx) => {
        const { core } = ensureCore(ctx.player, ctx.config);
        const act = core.tasks.activity;
        const day = todayKey(nowMs(ctx));
        if (act.dayKey !== day) {
          act.dayKey = day;
          act.progress = {};
          act.claimed = {};
          act.active = 0;
          act.boxCount = 0;
        }
        const cfg1 = readConfig(ctx.config, "t4a5sk_cfg")?.["1"] || {};
        const needActive = Math.max(1, toNum(cfg1.d2a3ily_box_active?.v2a3l, 100));
        const activeLimit = Math.max(needActive, toNum(cfg1.d2a3ily_active_limit?.v2a3l, 1000));
        const maxBoxes = Math.max(1, Math.floor(activeLimit / needActive));
        if (toNum(act.boxCount, 0) >= maxBoxes) {
          return fillReply(ctx.proto, 16102, { c2o3de: 0, m2s3g: "今日宝箱已达领取上限", a2c3tive: toNum(act.active, 0) });
        }
        if (toNum(act.active, 0) < needActive) {
          return fillReply(ctx.proto, 16102, { c2o3de: 0, m2s3g: "活跃度不足", a2c3tive: toNum(act.active, 0) });
        }
        const rewards = parseGoodsStr(cfg1.d2a3ily_box?.v2a3l || "[{20210100,1}]");
        if (rewards.length > 0) grantItems(ctx, rewards);
        act.active = toNum(act.active, 0) - needActive;
        act.boxCount = toNum(act.boxCount, 0) + 1;
        savePlayer(ctx);
        return fillReply(ctx.proto, 16102, {
          c2o3de: 1,
          m2s3g: "ok",
          a2c3tive: clampInt(act.active, 0, 32767),
        });
      },
    },
    {
      id: 16201,
      status: "implemented",
      note: "领取成就任务奖励（校验 a4c5hieve_cfg[1] 进度、幂等发放道具与成就经验）",
      fn: (ctx) => {
        const id = toNum(ctx.data.i2d, 0);
        const row = readConfig(ctx.config, "a4c5hieve_cfg")?.["1"]?.[String(id)];
        const ach = ensureAchieveState(ctx.player);
        if (!row) {
          return fillReply(ctx.proto, 16201, { c2o3de: 0, m2s3g: "成就不存在", n2e3xt_id: 0, e2x3p: ach.exp });
        }
        if (ach.claimed[String(id)]) {
          return fillReply(ctx.proto, 16201, { c2o3de: 0, m2s3g: "成就奖励已领取", n2e3xt_id: toNum(row.n2e3xt_id, 0) || id, e2x3p: ach.exp });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        const curVal = deriveAchieveProgress(ctx.player, core, row.m2a3pping, ach);
        const target = Math.max(1, toNum(row.t2a3rget, 1));
        if (curVal < target) {
          return fillReply(ctx.proto, 16201, { c2o3de: 0, m2s3g: "成就未达成", n2e3xt_id: id, e2x3p: ach.exp });
        }
        const rewards = parseGoodsStr(row.g2a3in);
        if (rewards.length > 0) grantItems(ctx, rewards);
        ach.claimed[String(id)] = 1;
        ach.exp += Math.max(1, toNum(row.n2u3m, 1));
        savePlayer(ctx);
        return fillReply(ctx.proto, 16201, {
          c2o3de: 1,
          m2s3g: "ok",
          n2e3xt_id: toNum(row.n2e3xt_id, 0) || id,
          e2x3p: ach.exp,
        });
      },
    },
    {
      id: 16202,
      status: "implemented",
      note: "领取成就荣耀等级奖励（按 a4c5hieve_cfg[2] 校验经验并升级）",
      fn: (ctx) => {
        const ach = ensureAchieveState(ctx.player);
        const nextLev = ach.lev + 1;
        const row = readConfig(ctx.config, "a4c5hieve_cfg")?.["2"]?.[String(nextLev)];
        if (!row) {
          return fillReply(ctx.proto, 16202, { c2o3de: 0, m2s3g: "已达最高成就等级", l2e3v: ach.lev });
        }
        const needExp = Math.max(1, toNum(row.e2x3p, 20));
        if (ach.exp < needExp) {
          return fillReply(ctx.proto, 16202, { c2o3de: 0, m2s3g: "成就经验不足", l2e3v: ach.lev });
        }
        const rewards = parseGoodsStr(row.g2a3in);
        if (rewards.length > 0) grantItems(ctx, rewards);
        ach.lev = nextLev;
        savePlayer(ctx);
        return fillReply(ctx.proto, 16202, { c2o3de: 1, m2s3g: "ok", l2e3v: ach.lev });
      },
    },

    // ---------- SLFB 日常/试炼副本 (slfbctrl.ts) ----------
    {
      id: 16820,
      status: "implemented",
      note: "日常/试炼副本 SLFB 总览（复用 battle.dungeon，读取 d4a5ily_dungeon_cfg[1]）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const cfg1 = readConfig(ctx.config, "d4a5ily_dungeon_cfg")?.["1"] || {};
        const meta = ensureSlfbMeta(ctx.player);
        const ids = getSlfbTypeIds(ctx.config);
        const passList = [];
        const limitList = [];
        for (const dunId of ids) {
          const st = ensureSharedDungeon(ctx.player, dunId, ms);
          const row = cfg1[String(dunId)];
          passList.push(buildSlfbPassEntry(dunId, st));
          limitList.push({
            d2u3n_id: dunId,
            t2o3tal_free: clampInt(row?.f2r3ee_num, 0, 127),
            t2o3tal_gold: clampInt(row?.g2o3ld_num, 0, 127),
          });
        }
        return fillReply(ctx.proto, 16820, {
          p2a3ss_list: passList,
          l2i3st: limitList,
          i2s3_red: meta.isRed ? 1 : 0,
        });
      },
    },
    {
      id: 16821,
      status: "implemented",
      note: "单个 SLFB 副本进度与剩余扫荡次数查询",
      fn: (ctx) => {
        const dunId = toNum(ctx.data.d2u3n_id, 201);
        const cfgRow = readConfig(ctx.config, "d4a5ily_dungeon_cfg")?.["1"]?.[String(dunId)];
        const st = ensureSharedDungeon(ctx.player, dunId, nowMs(ctx));
        return fillReply(ctx.proto, 16821, {
          ...buildSlfbPassEntry(dunId, st),
          f2r3ee_num: clampInt(cfgRow?.f2r3ee_num, 0, 127),
          g2o3ld_num: clampInt(cfgRow?.g2o3ld_num, 0, 127),
        });
      },
    },
    {
      id: 16822,
      status: "implemented",
      note: "发起 SLFB 副本挑战（推进关卡、发首通/通关奖、记录全服通关日志并推 16823）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const dunId = toNum(ctx.data.d2u3n_id, 0);
        const guards = getSlfbGuardMap(ctx.config, dunId);
        if (guards.length === 0) {
          return fillReply(ctx.proto, 16822, { c2o3de: 0, m2s3g: "副本未开放", d2u3n_id: dunId, g2u3ard: 0, b2a3ttle_times: 0 });
        }
        const st = ensureSharedDungeon(ctx.player, dunId, ms);
        const guardIds = guards.map((g) => toNum(g.g2u3ard, 0));
        const curIdx = st.guard ? guardIds.indexOf(st.guard) : -1;
        let reqGuard = toNum(ctx.data.g2u3ard, 0);
        if (!guardIds.includes(reqGuard)) {
          reqGuard = guardIds[Math.min(guardIds.length - 1, curIdx + 1)];
        }
        const tgtIdx = guardIds.indexOf(reqGuard);
        if (tgtIdx < 0 || tgtIdx > curIdx + 1) {
          return fillReply(ctx.proto, 16822, { c2o3de: 0, m2s3g: "前置关卡未通关", d2u3n_id: dunId, g2u3ard: st.guard, b2a3ttle_times: st.battleTimes });
        }
        const gRow = guards[tgtIdx];
        const isFirst = tgtIdx > curIdx;
        const reward = parseGoodsStr(isFirst && gRow.f2i3rst_reward ? gRow.f2i3rst_reward : gRow.r2e3ward);
        if (reward.length > 0) grantItems(ctx, reward);
        st.battleTimes = clampInt(st.battleTimes + 1, 0, 127);
        st.lastGuard = reqGuard;
        if (isFirst) st.guard = reqGuard;
        savePlayer(ctx);

        // 写入全服通关战报日志（供 16826 读取）
        const brief = safePlayerBrief(ctx.player);
        const { acc, db } = loadTowerdefDb(ctx.store);
        if (!db.slfbLogs || typeof db.slfbLogs !== "object") db.slfbLogs = {};
        const logKey = `${dunId}:${reqGuard}`;
        if (!Array.isArray(db.slfbLogs[logKey])) db.slfbLogs[logKey] = [];
        const { heroList, posList } = buildCoreHeroLineup(ctx.player, ctx.config, "dungeon");
        const playId = sec * 1000 + (st.battleTimes % 1000);
        db.slfbLogs[logKey].unshift({
          d2u3n_id: dunId,
          g2u3ard: reqGuard,
          p2l3ayer_id: brief.id,
          p2l3ayer_name: brief.name,
          l2e3vel: brief.level,
          s2h3ow: [],
          c2a3mp_fc: clampInt(brief.fc, 0, 2147483647),
          h2e3ro_list: heroList,
          p2o3s_list: posList,
          p2a3ss_time: sec,
          r2e3play_id: playId,
        });
        if (db.slfbLogs[logKey].length > 10) db.slfbLogs[logKey].length = 10;
        saveGlobalDb(ctx.store, acc);

        ctx.send(16823, fillReply(ctx.proto, 16823, {
          d2u3n_id: dunId,
          g2u3ard: reqGuard,
          r2e3sult: 1,
          r2e3ward: reward.map((it) => ({ b2a3se_id: it.id, n2u3m: it.num })),
          r2e3play_id: playId,
          b2a3ttle_type: 1,
          r2e3sult1: 1,
          r2o3und_end: 1,
          r2o3und_max: 15,
          o2b3jects: [],
          p2_3stat: [],
          is_battle_skip: 0,
        }));
        return fillReply(ctx.proto, 16822, {
          c2o3de: 1,
          m2s3g: "ok",
          d2u3n_id: dunId,
          g2u3ard: st.guard,
          b2a3ttle_times: st.battleTimes,
        });
      },
    },
    {
      id: 16825,
      status: "implemented",
      note: "领取 SLFB 副本通关里程碑奖励（幂等校验 d4a5ily_dungeon_cfg[5]）",
      fn: (ctx) => {
        const dunId = toNum(ctx.data.d2u3n_id, 0);
        const guard = toNum(ctx.data.g2u3ard, 0);
        const st = ensureSharedDungeon(ctx.player, dunId, nowMs(ctx));
        const rows = getSlfbMilestoneRows(ctx.config, dunId);
        const row = rows.find((r) => toNum(r.g2u3ard_id, 0) === guard);
        if (!row) {
          return fillReply(ctx.proto, 16825, { c2o3de: 0, m2s3g: "奖励档位不存在", d2u3n_id: dunId, g2u3ard: guard });
        }
        if (toNum(st.guard, 0) < guard) {
          return fillReply(ctx.proto, 16825, { c2o3de: 0, m2s3g: "尚未通关对应关卡", d2u3n_id: dunId, g2u3ard: guard });
        }
        if (st.reward.includes(guard)) {
          return fillReply(ctx.proto, 16825, { c2o3de: 0, m2s3g: "奖励已领取", d2u3n_id: dunId, g2u3ard: guard });
        }
        const rewards = parseGoodsStr(row.r2e3ward);
        if (rewards.length > 0) grantItems(ctx, rewards);
        st.reward.push(guard);
        savePlayer(ctx);
        return fillReply(ctx.proto, 16825, { c2o3de: 1, m2s3g: "ok", d2u3n_id: dunId, g2u3ard: guard });
      },
    },
    {
      id: 16826,
      status: "implemented",
      note: "SLFB 副本通关录像/战报列表（读取全服 slfbLogs）",
      fn: (ctx) => {
        const dunId = toNum(ctx.data.d2u3n_id, 0);
        const guard = toNum(ctx.data.g2u3ard, 0);
        const { db } = loadTowerdefDb(ctx.store);
        const list = Array.isArray(db.slfbLogs?.[`${dunId}:${guard}`]) ? db.slfbLogs[`${dunId}:${guard}`] : [];
        return fillReply(ctx.proto, 16826, { p2o3s_list: list });
      },
    },
    {
      id: 16827,
      status: "implemented",
      note: "清除 SLFB 副本登录红点（持久化 slfbMeta.isRed = 0）",
      fn: (ctx) => {
        const meta = ensureSlfbMeta(ctx.player);
        meta.isRed = 0;
        savePlayer(ctx);
        return fillReply(ctx.proto, 16827, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 16858,
      status: "implemented",
      note: "SLFB 日常副本一键扫荡（先用免费次数，再按 d4a5ily_dungeon_cfg[3] 消耗金币扫荡已通关关卡）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const cfg1 = readConfig(ctx.config, "d4a5ily_dungeon_cfg")?.["1"] || {};
        const ids = getSlfbTypeIds(ctx.config);
        let swept = 0;
        for (const dunId of ids) {
          const st = ensureSharedDungeon(ctx.player, dunId, ms);
          if (toNum(st.guard, 0) <= 0) continue;
          const guards = getSlfbGuardMap(ctx.config, dunId);
          const gRow = guards.find((g) => toNum(g.g2u3ard, 0) === toNum(st.guard, 0)) || guards[0];
          if (!gRow) continue;
          const reward = parseGoodsStr(gRow.r2e3ward);
          const totalFree = Math.max(0, toNum(cfg1[String(dunId)]?.f2r3ee_num, 0));
          const totalGold = Math.max(0, toNum(cfg1[String(dunId)]?.g2o3ld_num, 0));
          while (toNum(st.freeMop, 0) < totalFree) {
            if (reward.length > 0) grantItems(ctx, reward);
            st.freeMop += 1;
            st.battleTimes = clampInt(st.battleTimes + 1, 0, 127);
            swept += 1;
          }
          while (toNum(st.goldMop, 0) < totalGold) {
            const cost = getSlfbMopCost(ctx.config, dunId, st.goldMop + 1);
            if (!spendItems(ctx, cost)) break;
            if (reward.length > 0) grantItems(ctx, reward);
            st.goldMop += 1;
            st.battleTimes = clampInt(st.battleTimes + 1, 0, 127);
            swept += 1;
          }
        }
        if (swept === 0) {
          return fillReply(ctx.proto, 16858, { code: 0, msg: "暂无可一键扫荡的副本或次数/货币不足" });
        }
        savePlayer(ctx);
        return fillReply(ctx.proto, 16858, { code: 1, msg: "ok" });
      },
    },

    // ---------- 神域/魔物森林 BDGN (bdgnctrl.ts) ----------
    {
      id: 16830,
      status: "implemented",
      note: "神域/魔物森林信息总览（守卫列表、神秘商店、周常任务、月度活跃与属性加成）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, ms);
        const taskCfg = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["4"] || {};
        const weekList = Object.values(taskCfg)
          .sort((a, b) => toNum(a?.i2d, 0) - toNum(b?.i2d, 0))
          .map((row) => {
            const tid = toNum(row?.i2d, 0);
            return {
              i2d: tid,
              v2a3l: clampInt(bdgn.weekTasks[String(tid)], 0, 32767),
              i2s3_done: bdgn.weekClaimed[String(tid)] ? 1 : 0,
            };
          });
        return fillReply(ctx.proto, 16830, {
          m2o3n_list: bdgn.slots.map((s) => ({
            m2o3n_id: toNum(s.m2o3n_id, 0),
            p2o3s: clampInt(s.p2o3s, 1, 127),
            t2y3pe: clampInt(s.t2y3pe, 1, 127),
            m2o3n_type: clampInt(s.m2o3n_type, 1, 127),
            f2c: toNum(s.f2c, 0),
            i2s3_done: s.i2s3_done ? 1 : 0,
          })),
          t2i3mes: clampInt(bdgn.times, 0, 127),
          g2o3d_id: clampInt(bdgn.godId, 0, 32767),
          s2h3op_pos: clampInt(bdgn.shopPos, 0, 127),
          s2h3op_list: bdgn.shopList,
          e2n3d_sec: endOfTodaySec(ms),
          a2c3tive: clampInt(bdgn.active, 0, 32767),
          r2e3ward: bdgn.monthRewards.map((n) => ({ n2u3m: toNum(n, 0) })),
          m2o3nth_sec: endOfMonthSec(ms),
          w2e3ek_list: weekList,
          a2t3tr: bdgnAttrPairs(bdgn),
          w2e3ek_end_sec: endOfWeekSec(ms),
        });
      },
    },
    {
      id: 16831,
      status: "implemented",
      note: "挑战/扫荡神域守卫（校验每日次数、更新周常任务推 16841、推送 16832）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const pos = toNum(ctx.data.p2o3s, 0);
        const isDoneFlag = ctx.data.i2s3_done ? 1 : 0;
        const bdgn = ensureBdgnState(ctx.player, ctx.config, ms);
        const slot = bdgn.slots.find((s) => toNum(s.p2o3s, 0) === pos);
        if (!slot) {
          return fillReply(ctx.proto, 16831, { c2o3de: 0, m2s3g: "目标守卫不存在", p2o3s: pos, i2s3_done: 0 });
        }
        if (slot.i2s3_done) {
          return fillReply(ctx.proto, 16831, { c2o3de: 0, m2s3g: "该守卫已击败", p2o3s: pos, i2s3_done: 1 });
        }
        const dailyLimit = Math.max(1, toNum(getBdgnConst(ctx.config, "d2a3ily_limit", 8), 8));
        if (toNum(bdgn.dailyKills, 0) >= dailyLimit) {
          return fillReply(ctx.proto, 16831, { c2o3de: 0, m2s3g: "今日挑战次数已用完", p2o3s: pos, i2s3_done: 0 });
        }
        const monCfg = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["2"]?.[String(slot.m2o3n_type)];
        const reward = parseGoodsStr(monCfg?.w2i3n);
        if (reward.length > 0) grantItems(ctx, reward);
        slot.i2s3_done = 1;
        bdgn.dailyKills = toNum(bdgn.dailyKills, 0) + 1;

        const updates = [];
        const mt = toNum(slot.m2o3n_type, 1);
        if (mt === 1) updates.push(addBdgnTaskProgress(bdgn, 1, 1));
        if (mt === 2) updates.push(addBdgnTaskProgress(bdgn, 2, 1));
        if (slot.t2y3pe === 1) updates.push(addBdgnTaskProgress(bdgn, 3, 1));
        if (mt >= 3) {
          updates.push(addBdgnTaskProgress(bdgn, 5, 1));
          updates.push(addBdgnTaskProgress(bdgn, 8, 1));
        }
        if (mt >= 4) updates.push(addBdgnTaskProgress(bdgn, 6, 1));
        if (mt === 5) updates.push(addBdgnTaskProgress(bdgn, 7, 1));

        savePlayer(ctx);
        if (!isDoneFlag) {
          ctx.send(16832, fillReply(ctx.proto, 16832, {
            p2o3s: pos,
            r2e3sult: 1,
            r2e3ward: reward.map((it) => ({ b2a3se_id: it.id, n2u3m: it.num })),
            r2e3play_id: sec * 1000 + (pos % 100),
            b2a3ttle_type: 1,
            r2e3sult1: 1,
            r2o3und_end: 1,
            r2o3und_max: Math.max(1, toNum(getBdgnConst(ctx.config, "b2a3ttle_round", 20), 20)),
            o2b3jects: [],
            p2_3stat: [],
          }));
        }
        if (updates.length > 0) {
          ctx.send(16841, fillReply(ctx.proto, 16841, { l2i3st: updates }));
        }
        return fillReply(ctx.proto, 16831, {
          c2o3de: 1,
          m2s3g: "ok",
          p2o3s: pos,
          i2s3_done: 1,
        });
      },
    },
    {
      id: 16833,
      status: "implemented",
      note: "刷新神域指定位置守卫（按 g4o5d_dungeon_cfg[3] 扣费并重随怪物）",
      fn: (ctx) => {
        const pos = toNum(ctx.data.p2o3s, 0);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, nowMs(ctx));
        const slot = bdgn.slots.find((s) => toNum(s.p2o3s, 0) === pos);
        if (!slot) {
          return fillReply(ctx.proto, 16833, { c2o3de: 0, m2s3g: "目标位置不存在", p2o3s: pos, m2o3n_type: 0, m2o3n_id: 0, f2c: 0, t2i3mes: bdgn.times });
        }
        const maxTimes = Math.max(1, toNum(getBdgnConst(ctx.config, "m2a3x_times", 10), 10));
        if (toNum(bdgn.times, 0) >= maxTimes) {
          return fillReply(ctx.proto, 16833, { c2o3de: 0, m2s3g: "今日刷新次数已用完", p2o3s: pos, m2o3n_type: slot.m2o3n_type, m2o3n_id: slot.m2o3n_id, f2c: slot.f2c, t2i3mes: bdgn.times });
        }
        const nextIdx = toNum(bdgn.times, 0) + 1;
        const costRow = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["3"]?.[String(nextIdx)];
        const cost = parseGoodsStr(costRow?.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 16833, { c2o3de: 0, m2s3g: "刷新货币不足", p2o3s: pos, m2o3n_type: slot.m2o3n_type, m2o3n_id: slot.m2o3n_id, f2c: slot.f2c, t2i3mes: bdgn.times });
        }
        const nextType = pickBdgnMonType(ctx.config, bdgn, slot.t2y3pe);
        slot.m2o3n_type = nextType;
        slot.m2o3n_id = 210100 + nextType * 10 + pos;
        slot.f2c = 20000 * nextType + pos * 1000;
        slot.i2s3_done = 0;
        bdgn.times = nextIdx;
        savePlayer(ctx);
        return fillReply(ctx.proto, 16833, {
          c2o3de: 1,
          m2s3g: "ok",
          p2o3s: pos,
          m2o3n_type: slot.m2o3n_type,
          m2o3n_id: slot.m2o3n_id,
          f2c: slot.f2c,
          t2i3mes: bdgn.times,
        });
      },
    },
    {
      id: 16834,
      status: "implemented",
      note: "购买神域神秘商店商品（校验限购、扣费发奖并推进周常任务 4）",
      fn: (ctx) => {
        const pos = toNum(ctx.data.p2o3s, 0);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, nowMs(ctx));
        const item = bdgn.shopList.find((x) => toNum(x.p2o3s, 0) === pos);
        if (!item) {
          return fillReply(ctx.proto, 16834, { c2o3de: 0, m2s3g: "商品不存在", p2o3s: pos, b2u3y_times: 0 });
        }
        const cfg = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["7"]?.[String(item.i2d)];
        if (!cfg) {
          return fillReply(ctx.proto, 16834, { c2o3de: 0, m2s3g: "商品配置缺失", p2o3s: pos, b2u3y_times: item.b2u3y_times });
        }
        const limit = Math.max(1, toNum(cfg.l2i3mit, 1));
        if (toNum(item.b2u3y_times, 0) >= limit) {
          return fillReply(ctx.proto, 16834, { c2o3de: 0, m2s3g: "商品已售罄", p2o3s: pos, b2u3y_times: item.b2u3y_times });
        }
        const cost = parseGoodsStr(cfg.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 16834, { c2o3de: 0, m2s3g: "货币不足", p2o3s: pos, b2u3y_times: item.b2u3y_times });
        }
        const gain = parseGoodsStr(cfg.g2a3in);
        if (gain.length > 0) grantItems(ctx, gain);
        item.b2u3y_times = toNum(item.b2u3y_times, 0) + 1;
        const upd = addBdgnTaskProgress(bdgn, 4, 1);
        savePlayer(ctx);
        ctx.send(16841, fillReply(ctx.proto, 16841, { l2i3st: [upd] }));
        return fillReply(ctx.proto, 16834, {
          c2o3de: 1,
          m2s3g: "ok",
          p2o3s: pos,
          b2u3y_times: item.b2u3y_times,
        });
      },
    },
    {
      id: 16835,
      status: "implemented",
      note: "领取神域周常任务奖励（幂等、发放道具/活跃度/属性加成）",
      fn: (ctx) => {
        const id = toNum(ctx.data.i2d, 0);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, nowMs(ctx));
        const row = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["4"]?.[String(id)];
        if (!row) {
          return fillReply(ctx.proto, 16835, { c2o3de: 0, m2s3g: "任务不存在", i2d: id, a2t3tr: bdgnAttrPairs(bdgn), a2c3tive: bdgn.active });
        }
        if (bdgn.weekClaimed[String(id)]) {
          return fillReply(ctx.proto, 16835, { c2o3de: 0, m2s3g: "奖励已领取", i2d: id, a2t3tr: bdgnAttrPairs(bdgn), a2c3tive: bdgn.active });
        }
        const target = Math.max(1, toNum(row.v2a3l, 1));
        if (toNum(bdgn.weekTasks[String(id)], 0) < target) {
          return fillReply(ctx.proto, 16835, { c2o3de: 0, m2s3g: "任务未达成", i2d: id, a2t3tr: bdgnAttrPairs(bdgn), a2c3tive: bdgn.active });
        }
        const reward = parseGoodsStr(row.r2e3ward);
        if (reward.length > 0) grantItems(ctx, reward);
        bdgn.weekClaimed[String(id)] = 1;
        bdgn.active = toNum(bdgn.active, 0) + toNum(row.a2c3tive, 0);
        if (row.a2t3tr && typeof row.a2t3tr === "object") {
          for (const [k, v] of Object.entries(row.a2t3tr)) {
            bdgn.attrs[k] = toNum(bdgn.attrs[k], 0) + toNum(v, 0);
          }
        }
        savePlayer(ctx);
        return fillReply(ctx.proto, 16835, {
          c2o3de: 1,
          m2s3g: "ok",
          i2d: id,
          a2t3tr: bdgnAttrPairs(bdgn),
          a2c3tive: bdgn.active,
        });
      },
    },
    {
      id: 16836,
      status: "implemented",
      note: "领取神域月度活跃度档位奖励（幂等校验 g4o5d_dungeon_cfg[5]）",
      fn: (ctx) => {
        const num = toNum(ctx.data.n2u3m, 0);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, nowMs(ctx));
        const row = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["5"]?.[String(num)];
        if (!row) {
          return fillReply(ctx.proto, 16836, { c2o3de: 0, m2s3g: "活跃档位不存在", n2u3m: num });
        }
        if (bdgn.monthRewards.includes(num)) {
          return fillReply(ctx.proto, 16836, { c2o3de: 0, m2s3g: "奖励已领取", n2u3m: num });
        }
        if (toNum(bdgn.active, 0) < num) {
          return fillReply(ctx.proto, 16836, { c2o3de: 0, m2s3g: "月度活跃度不足", n2u3m: num });
        }
        const reward = parseGoodsStr(row.r2e3ward);
        if (reward.length > 0) grantItems(ctx, reward);
        bdgn.monthRewards.push(num);
        savePlayer(ctx);
        return fillReply(ctx.proto, 16836, { c2o3de: 1, m2s3g: "ok", n2u3m: num });
      },
    },
    {
      id: 16839,
      status: "implemented",
      note: "查询神域指定位置守卫详情（怪物阵容与预计奖励）",
      fn: (ctx) => {
        const pos = toNum(ctx.data.p2o3s, 0);
        const bdgn = ensureBdgnState(ctx.player, ctx.config, nowMs(ctx));
        const slot = bdgn.slots.find((s) => toNum(s.p2o3s, 0) === pos) || bdgn.slots[0];
        if (!slot) {
          return fillReply(ctx.proto, 16839, { p2o3s: pos, t2y3pe: 0, m2o3n_type: 0, f2c: 0, p2l3ayer_name: "", l2e3vel: 1, s2h3ow: [], h2e3ro_list: [], a2w3ard: [] });
        }
        const monCfg = readConfig(ctx.config, "g4o5d_dungeon_cfg")?.["2"]?.[String(slot.m2o3n_type)];
        const rewards = parseGoodsStr(monCfg?.w2i3n).map((it) => ({ g2o3ods_bid: it.id, n2u3m: it.num }));
        const { heroList } = buildCoreHeroLineup(ctx.player, ctx.config, "dungeon");
        return fillReply(ctx.proto, 16839, {
          p2o3s: slot.p2o3s,
          t2y3pe: slot.t2y3pe,
          m2o3n_type: slot.m2o3n_type,
          f2c: slot.f2c,
          p2l3ayer_name: monCfg?.n2a3me || "神域守卫",
          l2e3vel: clampInt(ctx.player?.level, 1, 32767),
          s2h3ow: [],
          h2e3ro_list: heroList.slice(0, 3),
          a2w3ard: rewards,
        });
      },
    },

    // ---------- 守卫远征推荐阵容 (guardjzctrl.ts) ----------
    {
      id: 16901,
      status: "implemented",
      note: "守卫远征推荐通关阵容（读取全服 expeditionLogs，若自身已通关则含自身快照）",
      fn: (ctx) => {
        const guard = toNum(ctx.data.g2u3ard, 1);
        const { db } = loadTowerdefDb(ctx.store);
        const list = Array.isArray(db.expeditionLogs?.[String(guard)])
          ? db.expeditionLogs[String(guard)].slice(0, 10)
          : [];
        const exp = ctx.player?.state?.battle?.expedition;
        if (list.length === 0 && exp && toNum(exp.guard, 0) > guard) {
          const brief = safePlayerBrief(ctx.player);
          const { heroList, posList } = buildCoreHeroLineup(ctx.player, ctx.config, "dungeon");
          list.push({
            p2l3ayer_id: brief.id,
            p2l3ayer_name: brief.name,
            l2e3vel: brief.level,
            s2h3ow: [],
            c2a3mp_fc: clampInt(brief.fc, 0, 2147483647),
            h2e3ro_list: heroList,
            p2o3s_list: posList,
            t2o3tal_star: 15,
            p2a3ss_time: nowSec(ctx),
            r2e3play_id: 0,
            b2u3ff: [],
          });
        }
        return fillReply(ctx.proto, 16901, { g2u3ard: guard, l2i3st: list });
      },
    },

    // ---------- 背包限时道具兑换 (bagctrl.ts) ----------
    {
      id: 32310,
      status: "implemented",
      note: "背包道具兑换（按 exchange_item_cfg[2] 校验有效期、扣原道具并发放目标道具）",
      fn: (ctx) => {
        const id = toNum(ctx.data.id, 0);
        const row = readConfig(ctx.config, "exchange_item_cfg")?.["2"]?.[String(id)];
        if (!row) {
          return fillReply(ctx.proto, 32310, { code: 0, msg: "道具不可兑换", id });
        }
        const sec = nowSec(ctx);
        const startSec = parseTupleTimeSec(row.s2t3art_time, 0);
        const endSec = parseTupleTimeSec(row.e2n3d_time, 0);
        if ((startSec > 0 && sec < startSec) || (endSec > 0 && sec > endSec)) {
          return fillReply(ctx.proto, 32310, { code: 0, msg: "不在兑换时间内", id });
        }
        const targetId = toNum(row.exchange_item, 0);
        if (targetId <= 0) {
          return fillReply(ctx.proto, 32310, { code: 0, msg: "兑换配置无效", id });
        }
        if (!spendItems(ctx, [{ id, num: 1 }])) {
          return fillReply(ctx.proto, 32310, { code: 0, msg: "道具数量不足", id });
        }
        grantItems(ctx, [{ id: targetId, num: 1 }]);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32310, { code: 1, msg: "ok", id });
      },
    },

    // ---------- 主城条件任务统计 (maincityctrl.ts) ----------
    {
      id: 32315,
      status: "implemented",
      note: "主城条件任务计数（对应客户端 XkCondType 1/2/3：飞天/关卡/守卫战次数）",
      fn: (ctx) => {
        const b = ctx.player?.state?.battle || {};
        const td = ctx.player?.state?.towerdef || {};
        const feitianWeek = toNum(b.travel?.weekBattleCount ?? td.cond?.feitianWeek, 0);
        const stageRaceWeek = toNum(b.stage?.weekBattleCount ?? td.cond?.stageRaceWeek, 0);
        const arenaGuardDay = toNum(td.guard?.dailyCount, 0) + toNum(b.arena?.dailyCount, 0);
        return fillReply(ctx.proto, 32315, {
          task_list: [
            { type: 1, count: clampInt(feitianWeek, 0, 32767) },
            { type: 2, count: clampInt(stageRaceWeek, 0, 32767) },
            { type: 3, count: clampInt(arenaGuardDay, 0, 32767) },
          ],
        });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, HANDLER_PATH);
}
