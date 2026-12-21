// SLG 核心与星境幻境（slglikectrl.ts + xkhjctrl.ts）共用状态与配置工具。
//
// 持久化约定：
//   - 玩家状态：player.state.slg.core.{slg, xkhj}
//   - 全服共享状态：store 系统账号 "__xk_slg_core_system__" 下的 slgCoreDb
//   - 货币与背包变动统一通过 ext-helpers.js 桥接到 core/state.js
import {
  toNum,
  clampInt,
  nowSec,
  todayKey,
  getBucket,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  safePlayerBrief,
  toInt64Str,
} from "../ext-helpers.js";
import { ensureCore, itemConfig } from "../core/state.js";

export const SYS_UID = "__xk_slg_core_system__";
export const DB_FIELD = "slgCoreDb";
export const DEFAULT_PATH = "systems/slg/core.js";
export const DAY_SEC = 86400;
export const SEASON_SEC = 14 * DAY_SEC;
export const REMOVED_TROOP_TTL_SEC = 300;

export function hasOwn(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key);
}

/** 仅在 store 提供 getPlayer 时过滤已删除角色；mock store 无此方法时放行。 */
export function isPlayerAlive(store, playerId) {
  const pid = toNum(playerId, 0);
  if (pid <= 0) return false;
  if (typeof store?.getPlayer !== "function") return true;
  return Boolean(store.getPlayer(pid));
}

export function recordRemovedTroop(worldDb, playerId, camp, now) {
  const pid = toNum(playerId, 0);
  const c = clampInt(camp, 0, 255);
  if (pid <= 0 || c <= 0 || !worldDb) return;
  if (!Array.isArray(worldDb.removedTroops)) worldDb.removedTroops = [];
  const existing = worldDb.removedTroops.find((it) => it.playerId === pid && it.camp === c);
  if (existing) {
    existing.at = now;
  } else {
    worldDb.removedTroops.unshift({ playerId: pid, camp: c, at: now });
  }
  if (worldDb.removedTroops.length > 50) worldDb.removedTroops.length = 50;
}

export function getActiveRemovedTroops(worldDb, now) {
  const list = Array.isArray(worldDb?.removedTroops) ? worldDb.removedTroops : [];
  return list
    .filter((it) => it && toNum(it.playerId, 0) > 0 && now - toNum(it.at, 0) <= REMOVED_TROOP_TTL_SEC)
    .slice(0, 50)
    .map((it) => ({ player_id: toNum(it.playerId, 0), camp: clampInt(it.camp, 0, 255) }));
}

/** 解析奖励串，同时兼容半角 `,` 和全角 `，`（demon_scroll_cfg 表 5 含全角逗号）。 */
export function parseGoodsFlex(input) {
  if (Array.isArray(input)) {
    const out = [];
    for (const g of input) {
      if (!g || typeof g !== "object") continue;
      const id = toNum(g.base_id ?? g.b2a3se_id ?? g.id ?? g.i2d ?? 0);
      const num = toNum(g.num ?? g.n2u3m ?? g.count ?? 0);
      if (id > 0 && num > 0) out.push({ id, num });
    }
    return out;
  }
  if (typeof input !== "string" || !input.trim()) return [];
  const normalized = input.replace(/，/g, ",");
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  while ((m = re.exec(normalized))) {
    const id = toNum(m[1], 0);
    const num = toNum(m[2], 0);
    if (id > 0 && num > 0) out.push({ id, num });
  }
  return out;
}

export function toBaseNumList(items) {
  return (Array.isArray(items) ? items : []).map((it) => ({
    base_id: toNum(it.id ?? it.base_id ?? it.b2a3se_id ?? 0),
    num: toNum(it.num ?? it.n2u3m ?? 0),
  })).filter((it) => it.base_id > 0 && it.num > 0);
}

/** 解析 "x;y" 坐标串。 */
export function parseCoords(str) {
  if (typeof str !== "string") return { x: 0, y: 0 };
  const parts = str.split(";");
  return { x: toNum(parts[0], 0), y: toNum(parts[1], 0) };
}

/** 解析 "{0,15,30,60}" 整数列表。 */
export function parseBracketInts(str) {
  if (typeof str !== "string") return [0, 15, 30, 60];
  const inner = str.replace(/[\{\}\[\]\s]/g, "");
  if (!inner) return [0];
  const arr = inner.split(",").map((s) => toNum(s, 0)).filter((n) => n >= 0);
  return arr.length > 0 ? arr : [0];
}

export function getSlgCfg(config) {
  return readConfig(config, "slg_cfg") || {};
}

export function getDsCfg(config) {
  return readConfig(config, "demon_scroll_cfg") || {};
}

export function validXkhjCycle(config, rawCycle) {
  const ds5 = getDsCfg(config)["5"];
  const n = Math.trunc(toNum(rawCycle, 0));
  if (ds5 && typeof ds5 === "object") {
    const valid = Object.keys(ds5).map((k) => Math.trunc(toNum(k, 0))).filter((k) => k > 0).sort((a, b) => a - b);
    if (valid.length > 0) {
      if (valid.includes(n)) return n;
      return valid[0];
    }
  }
  return n > 0 ? n : 1;
}

export function slgConst(config, key, fallback = 0) {
  const sheet = getSlgCfg(config)["1"] || {};
  const row = sheet[key];
  if (row === undefined || row === null) return fallback;
  return toNum(row.v2a3l, fallback);
}

export function slgMapConst(config, key, fallback = null) {
  const sheet = getSlgCfg(config)["4"] || {};
  const row = sheet[key];
  if (row === undefined || row === null) return fallback;
  return row.v2a3l;
}

export function dsConst(config, key, fallback = 0) {
  const sheet = getDsCfg(config)["1"] || {};
  const row = sheet[key];
  if (row === undefined || row === null) return fallback;
  return toNum(row.v2a3lue, fallback);
}

export function dsConstRaw(config, key, fallback = "") {
  const sheet = getDsCfg(config)["1"] || {};
  const row = sheet[key];
  if (row === undefined || row === null) return fallback;
  return row.v2a3lue ?? fallback;
}

export function playerRealm(player) {
  const id = Math.abs(toNum(player?.id, 1));
  return (id % 3) + 1;
}

export function realmHomeCityId(realm) {
  const r = clampInt(realm, 1, 3);
  return r * 10; // 10=冰冠城, 20=青霄城, 30=熔火城
}

export function buildShowStr(player) {
  const profile = player?.state?.core?.profile || {};
  const icon = String(profile.iconId ?? "0");
  const frame = String(profile.frameId ?? 0);
  const title = String(profile.titleId ?? 0);
  return [
    { key: 1, val: icon },
    { key: 2, val: frame },
    { key: 3, val: String(profile.figureId ?? 1) },
    { key: 4, val: title },
  ];
}

export function buildShowNum(player) {
  const profile = player?.state?.core?.profile || {};
  return [
    { key: 1, val: toNum(profile.iconId, 0) },
    { key: 2, val: toNum(profile.frameId, 0) },
    { key: 3, val: toNum(profile.figureId, 1) },
    { key: 4, val: toNum(profile.titleId, 0) },
  ];
}

export function buildCampList(player, config) {
  if (!player) return [];
  const { core } = ensureCore(player, config);
  const heroes = Array.isArray(core?.heroes?.list) ? core.heroes.list : [];
  return heroes.slice(0, 5).map((h) => ({
    id: toNum(h.i2d, 0),
    base_id: toNum(h.b2a3se_id, 0),
    star: clampInt(h.s2t3ar, 0, 127),
    stage: clampInt(h.s2t3age, 0, 127),
    level: clampInt(h.l2e3vel, 1, 32767),
    link_weapon: clampInt(h.l2i3nk_weapon, 0, 255),
  }));
}

export function computePlayerFc(player, config) {
  const brief = safePlayerBrief(player);
  const { core } = player ? ensureCore(player, config) : { core: null };
  let heroSum = 0;
  if (core && Array.isArray(core.heroes?.list)) {
    for (const h of core.heroes.list.slice(0, 5)) {
      heroSum += toNum(h.f2c, 0);
    }
  }
  const base = Math.max(brief.fc, heroSum, brief.level * 1500, 10000);
  // 附带星境幻境装备与熔炉加成
  const xkhj = player?.state?.slg?.core?.xkhj;
  let bonus = 0;
  if (xkhj) {
    bonus += toNum(xkhj.crLev, 1) * 500;
    bonus += toNum(xkhj.masterLevel, 0) * 300;
    const eqMap = xkhj.equips || {};
    for (const slot of Object.values(eqMap)) {
      if (!slot || !slot.baseId) continue;
      const cfg = itemConfig(config, slot.baseId);
      const color = toNum(cfg?.c2o3lor, 2);
      const lev = toNum(cfg?.l2e3v, 1);
      bonus += color * 400 + lev * 100;
    }
  }
  return base + bonus;
}

export function defaultPointShield(pointCfg) {
  const t = toNum(pointCfg?.t2y3pe, 1);
  if (t === 0) return 50000;
  if (t === 5) return 80000;
  return Math.max(10000, t * 15000);
}

function initPoints(config) {
  const points = {};
  const sheet2 = getSlgCfg(config)["2"] || {};
  for (const [k, row] of Object.entries(sheet2)) {
    const id = toNum(row?.i2d ?? k, 0);
    if (id <= 0) continue;
    const type = toNum(row.t2y3pe, 0);
    let initRealm = 0;
    if (id >= 10 && id <= 19) initRealm = 1;
    else if (id >= 20 && id <= 29) initRealm = 2;
    else if (id >= 30 && id <= 39) initRealm = 3;
    const totalShield = defaultPointShield(row);
    points[String(id)] = {
      id,
      type,
      name: String(row.n2a3me || `据点${id}`),
      realm: initRealm,
      initialRealm: initRealm,
      status: 0, // 0=空闲/安全 1=交战 2=保护
      unlock: 1,
      noFightTime: 0,
      leftShield: totalShield,
      totalShield,
      ownerId: 0,
      ownerCamp: 0,
      ownerName: initRealm > 0 && type === 0 ? `势力${initRealm}主城` : "",
      ownerShow: [],
      ownerDuration: initRealm > 0 ? { [String(initRealm)]: 0 } : {},
      remark: "",
      garrison: [],
      capturedAt: 0,
    };
  }
  return points;
}

function alignDayStartSec(now) {
  const d = todayKey(now * 1000);
  const ts = Date.parse(`${d}T00:00:00+08:00`);
  return Number.isFinite(ts) ? Math.floor(ts / 1000) : now;
}

export function loadWorldDb(ctx) {
  const now = nowSec(ctx);
  const { acc, db } = loadGlobalDb(ctx.store, SYS_UID, DB_FIELD, () => ({}));
  let dirty = false;

  if (!db.season || typeof db.season !== "object") {
    const start = alignDayStartSec(now);
    db.season = {
      id: 1,
      startTime: start,
      endTime: start + SEASON_SEC,
      battleStatus: 2, // 0=未开始 1=备战/停战 2=交战中 3=结算
      nextStatusTime: start + SEASON_SEC,
      dayKey: todayKey(now * 1000),
    };
    dirty = true;
  } else {
    // 若跨天，重置每日积分快照；若赛季结束则开启下一赛季
    const curDay = todayKey(now * 1000);
    if (db.season.dayKey !== curDay) {
      db.season.dayKey = curDay;
      if (db.playerIndex && typeof db.playerIndex === "object") {
        for (const p of Object.values(db.playerIndex)) {
          if (p && typeof p === "object") p.dailyScore = 0;
        }
      }
      dirty = true;
    }
    if (now >= toNum(db.season.endTime, 0)) {
      const start = alignDayStartSec(now);
      db.season.id = toNum(db.season.id, 1) + 1;
      db.season.startTime = start;
      db.season.endTime = start + SEASON_SEC;
      db.season.nextStatusTime = start + SEASON_SEC;
      db.season.battleStatus = 2;
      db.points = initPoints(ctx.config);
      db.masses = [];
      dirty = true;
    }
  }

  if (!db.points || typeof db.points !== "object" || Object.keys(db.points).length === 0) {
    db.points = initPoints(ctx.config);
    dirty = true;
  }

  if (!Array.isArray(db.masses)) { db.masses = []; dirty = true; }
  if (!db.reports || typeof db.reports !== "object") { db.reports = { 1: [], 2: [] }; dirty = true; }
  if (!Array.isArray(db.reports[1])) { db.reports[1] = []; dirty = true; }
  if (!Array.isArray(db.reports[2])) { db.reports[2] = []; dirty = true; }
  if (!db.playerIndex || typeof db.playerIndex !== "object") { db.playerIndex = {}; dirty = true; }
  if (!db.remarksSign || typeof db.remarksSign !== "string") { db.remarksSign = "1"; dirty = true; }

  if (!db.xkhjPeriod || typeof db.xkhjPeriod !== "object") {
    const start = alignDayStartSec(now);
    db.xkhjPeriod = {
      periodId: 1,
      cycle: validXkhjCycle(ctx.config, 1),
      startTime: start,
      endTime: start + SEASON_SEC,
      dayKey: todayKey(now * 1000),
    };
    dirty = true;
  } else if (now >= toNum(db.xkhjPeriod.endTime, 0)) {
    const start = alignDayStartSec(now);
    db.xkhjPeriod.periodId = Math.max(1, toNum(db.xkhjPeriod.periodId, 0) + 1);
    db.xkhjPeriod.cycle = validXkhjCycle(ctx.config, 1);
    db.xkhjPeriod.startTime = start;
    db.xkhjPeriod.endTime = start + SEASON_SEC;
    db.xkhjPeriod.dayKey = todayKey(now * 1000);
    db.xkhjAidList = [];
    dirty = true;
  } else {
    const normPid = Math.max(1, Math.trunc(toNum(db.xkhjPeriod.periodId, 1)));
    const normCycle = validXkhjCycle(ctx.config, db.xkhjPeriod.cycle);
    const rawStart = Math.trunc(toNum(db.xkhjPeriod.startTime, 0));
    const normStart = rawStart > 0 ? rawStart : alignDayStartSec(now);
    const rawEnd = Math.trunc(toNum(db.xkhjPeriod.endTime, 0));
    const normEnd = rawEnd > normStart ? rawEnd : normStart + SEASON_SEC;
    if (
      db.xkhjPeriod.periodId !== normPid
      || db.xkhjPeriod.cycle !== normCycle
      || db.xkhjPeriod.startTime !== normStart
      || db.xkhjPeriod.endTime !== normEnd
    ) {
      db.xkhjPeriod.periodId = normPid;
      db.xkhjPeriod.cycle = normCycle;
      db.xkhjPeriod.startTime = normStart;
      db.xkhjPeriod.endTime = normEnd;
      dirty = true;
    }
  }

  if (!Array.isArray(db.xkhjAidList)) { db.xkhjAidList = []; dirty = true; }
  if (!Array.isArray(db.xkhjLogs)) { db.xkhjLogs = []; dirty = true; }
  if (!Array.isArray(db.removedTroops)) { db.removedTroops = []; dirty = true; }
  if (!Number.isInteger(db.seq) || db.seq < 1) { db.seq = 1; dirty = true; }

  // 清理过期离场部队记录
  const freshRemoved = db.removedTroops.filter(
    (it) => it && toNum(it.playerId, 0) > 0 && now - toNum(it.at, 0) <= REMOVED_TROOP_TTL_SEC,
  );
  if (freshRemoved.length !== db.removedTroops.length) {
    db.removedTroops = freshRemoved;
    dirty = true;
  }

  // 若 store 支持 getPlayer，清理已删除角色的残留集结/驻防/索引
  if (typeof ctx.store?.getPlayer === "function") {
    const aliveMasses = [];
    for (const m of db.masses) {
      if (!m || !isPlayerAlive(ctx.store, m.playerId)) {
        if (m) recordRemovedTroop(db, m.playerId, m.camp, now);
        dirty = true;
        continue;
      }
      if (Array.isArray(m.members)) {
        const nextMembers = m.members.filter((mem) => mem && isPlayerAlive(ctx.store, mem.playerId));
        if (nextMembers.length !== m.members.length) {
          m.members = nextMembers;
          dirty = true;
        }
      }
      aliveMasses.push(m);
    }
    if (aliveMasses.length !== db.masses.length) db.masses = aliveMasses;

    for (const pt of Object.values(db.points)) {
      if (!pt || !Array.isArray(pt.garrison)) continue;
      const nextG = pt.garrison.filter((g) => g && isPlayerAlive(ctx.store, g.playerId));
      if (nextG.length !== pt.garrison.length) {
        pt.garrison = nextG;
        dirty = true;
      }
    }

    for (const key of Object.keys(db.playerIndex)) {
      if (!isPlayerAlive(ctx.store, db.playerIndex[key]?.playerId ?? key)) {
        delete db.playerIndex[key];
        dirty = true;
      }
    }
  }

  // 自动恢复据点护盾（轻量惰性推进）
  const recoverPerTick = Math.max(10, slgConst(ctx.config, "shield_recover", 500));
  for (const pt of Object.values(db.points)) {
    if (!pt || pt.status !== 0) continue;
    if (pt.leftShield < pt.totalShield && pt.lastRecoverAt && now - pt.lastRecoverAt >= 60) {
      const steps = Math.floor((now - pt.lastRecoverAt) / 60);
      pt.leftShield = Math.min(pt.totalShield, pt.leftShield + steps * recoverPerTick);
      pt.lastRecoverAt = now;
      dirty = true;
    }
  }

  if (dirty) saveGlobalDb(ctx.store, acc);
  return { acc, db };
}

export function saveWorldDb(ctx, acc) {
  saveGlobalDb(ctx.store, acc);
}

export function ensureSlgState(ctx, worldDb) {
  const now = nowSec(ctx);
  const curDay = todayKey(now * 1000);
  const seasonId = toNum(worldDb.season?.id, 1);
  const pRealm = playerRealm(ctx.player);
  const homeId = realmHomeCityId(pRealm);
  const homeCfg = getSlgCfg(ctx.config)["2"]?.[String(homeId)];
  const homePos = parseCoords(homeCfg?.p2o3s || "0;0");
  const campList = buildCampList(ctx.player, ctx.config);
  const baseFc = computePlayerFc(ctx.player, ctx.config);
  const baseShield = Math.max(5000, Math.floor(baseFc / 2));

  const slg = getBucket(ctx.player, "slg", "core", () => ({}));
  let changed = false;

  if (!slg.slg || typeof slg.slg !== "object") {
    const tasks = initSlgTasks(ctx.config);
    slg.slg = {
      dayKey: curDay,
      seasonId,
      realm: pRealm,
      score: 0,
      dailyScore: 0,
      energyCore: 30, // 初始能量核心，确保新角色可立即体验技能升级
      skills: [],
      holys: [],
      autoJoinSelfMass: 0,
      autoJoinOtherMass: 0,
      inScene: false,
      taskStage: 1,
      tasks,
      dailyRewardClaimedDay: "",
      personalReports: [],
      teams: {
        1: {
          camp: 1,
          status: 0,
          massStatus: 0,
          statusEndTime: 0,
          sheild: baseShield,
          shieldMax: baseShield,
          followMassId: 0,
          followMassCamp: 0,
          unlock: 1,
          x: homePos.x,
          y: homePos.y,
          massPointId: 0,
          moveList: [],
          targetPointId: 0,
        },
        2: {
          camp: 2,
          status: 0,
          massStatus: 0,
          statusEndTime: 0,
          sheild: baseShield,
          shieldMax: baseShield,
          followMassId: 0,
          followMassCamp: 0,
          unlock: campList.length >= 1 ? 1 : 0,
          x: homePos.x,
          y: homePos.y,
          massPointId: 0,
          moveList: [],
          targetPointId: 0,
        },
        3: {
          camp: 3,
          status: 0,
          massStatus: 0,
          statusEndTime: 0,
          sheild: baseShield,
          shieldMax: baseShield,
          followMassId: 0,
          followMassCamp: 0,
          unlock: 1,
          x: homePos.x,
          y: homePos.y,
          massPointId: 0,
          moveList: [],
          targetPointId: 0,
        },
      },
    };
    changed = true;
  }

  const st = slg.slg;
  if (st.seasonId !== seasonId) {
    st.seasonId = seasonId;
    st.score = 0;
    st.dailyScore = 0;
    st.tasks = initSlgTasks(ctx.config);
    st.taskStage = 1;
    st.dailyRewardClaimedDay = "";
    changed = true;
  }
  if (st.dayKey !== curDay) {
    st.dayKey = curDay;
    st.dailyScore = 0;
    changed = true;
  }
  if (!Array.isArray(st.skills)) { st.skills = []; changed = true; }
  if (!Array.isArray(st.holys)) { st.holys = []; changed = true; }
  if (!Array.isArray(st.personalReports)) { st.personalReports = []; changed = true; }
  if (!st.tasks || typeof st.tasks !== "object") { st.tasks = initSlgTasks(ctx.config); changed = true; }
  if (!st.teams || typeof st.teams !== "object") { st.teams = {}; changed = true; }
  for (let c = 1; c <= 3; c++) {
    if (!st.teams[c]) {
      st.teams[c] = {
        camp: c, status: 0, massStatus: 0, statusEndTime: 0,
        sheild: baseShield, shieldMax: baseShield,
        followMassId: 0, followMassCamp: 0, unlock: 1,
        x: homePos.x, y: homePos.y, massPointId: 0, moveList: [], targetPointId: 0,
      };
      changed = true;
    }
  }
  // 同步解锁、护盾上限（受技能 1 加成）、已到达的行军位置、被动护盾恢复与已解散集结引用
  const targetMaxShield = getTeamMaxShield(ctx.config, st, baseFc);
  const teamRecoverPerTick = Math.max(
    10,
    Math.floor(slgConst(ctx.config, "shield_recover", 500) * (1 + getSkillBonusVal(ctx.config, st, 7) / 100)),
  );
  if (!st.teams[2].unlock && campList.length >= 1) {
    st.teams[2].unlock = 1;
    changed = true;
  }
  for (let c = 1; c <= 3; c++) {
    const team = st.teams[c];
    if (toNum(team.shieldMax, 0) !== targetMaxShield) {
      const ratio = team.shieldMax > 0 ? Math.min(1, Math.max(0, toNum(team.sheild, targetMaxShield) / team.shieldMax)) : 1;
      team.shieldMax = targetMaxShield;
      team.sheild = Math.min(targetMaxShield, Math.max(0, Math.round(targetMaxShield * ratio)));
      changed = true;
    }
    if (team.status === 1 && team.statusEndTime > 0 && now >= team.statusEndTime) {
      if (Number.isFinite(team.targetX) && Number.isFinite(team.targetY)) {
        team.x = team.targetX;
        team.y = team.targetY;
        delete team.targetX;
        delete team.targetY;
      }
      team.status = 0;
      team.statusEndTime = 0;
      team.moveList = [];
      team.lastRecoverAt = now;
      changed = true;
    }
    if (team.status === 0 && team.sheild < team.shieldMax) {
      if (!team.lastRecoverAt) {
        team.lastRecoverAt = now;
        changed = true;
      } else if (now - team.lastRecoverAt >= 60) {
        const steps = Math.floor((now - team.lastRecoverAt) / 60);
        team.sheild = Math.min(team.shieldMax, team.sheild + steps * teamRecoverPerTick);
        team.lastRecoverAt = now;
        changed = true;
      }
    }
    if (team.massStatus !== 0 && team.followMassId > 0) {
      const alive = (worldDb.masses || []).some(
        (m) => m.playerId === team.followMassId && m.camp === team.followMassCamp,
      );
      if (!alive) {
        team.massStatus = 0;
        team.followMassId = 0;
        team.followMassCamp = 0;
        team.massPointId = 0;
        team.status = 0;
        team.statusEndTime = 0;
        team.moveList = [];
        delete team.targetX;
        delete team.targetY;
        changed = true;
      }
    }
  }

  // 同步全服玩家索引
  syncPlayerIndex(ctx, worldDb, st, null);
  return { state: st, changed };
}

function initSlgTasks(config) {
  const sheet10 = getSlgCfg(config)["10"] || {};
  const out = {};
  for (const [k, row] of Object.entries(sheet10)) {
    const id = toNum(row?.t2a3sk_id ?? k, 0);
    if (id <= 0) continue;
    out[String(id)] = {
      id,
      stage: clampInt(row.s2t3age, 1, 4),
      value: 0,
      targetValue: 1,
      status: 0,
    };
  }
  return out;
}

export function advanceSlgTask(slgState, taskKind, level = 0) {
  // slg_cfg["10"] 任务映射：
  // x01: 加入1次任意集结, x02/x03: 占领/攻击对应等级据点, x04: 提升1次任意技能
  const updates = [];
  if (taskKind === "rally") updates.push(101, 201, 301, 401);
  else if (taskKind === "skill") updates.push(104, 204, 304, 404);
  else if (taskKind === "occupy") {
    if (level >= 1) updates.push(102);
    if (level >= 2) updates.push(103, 202);
    if (level >= 3) updates.push(203, 302);
    if (level >= 4) updates.push(303, 402);
    if (level >= 5) updates.push(403);
  } else if (taskKind === "attack") {
    if (level >= 3) updates.push(302);
    if (level >= 4) updates.push(303, 402);
    if (level >= 5) updates.push(403);
  }
  for (const id of updates) {
    const t = slgState.tasks?.[String(id)];
    if (!t || t.status !== 0) continue;
    t.value = Math.min(t.targetValue, toNum(t.value, 0) + 1);
    if (t.value >= t.targetValue) t.status = 1;
  }
}

export function syncPlayerIndex(ctx, worldDb, slgState = null, xkhjState = null) {
  if (!ctx?.player || !worldDb?.playerIndex) return false;
  const brief = safePlayerBrief(ctx.player);
  if (brief.id <= 0) return false;
  const key = String(brief.id);
  const existing = worldDb.playerIndex[key] || {};
  const fc = computePlayerFc(ctx.player, ctx.config);
  const slg = slgState || ctx.player.state?.slg?.core?.slg;
  const xkhj = xkhjState || ctx.player.state?.slg?.core?.xkhj;

  worldDb.playerIndex[key] = {
    playerId: brief.id,
    serverId: toNum(ctx.player.serverId ?? ctx.account?.serverId, 1),
    name: brief.name,
    sex: brief.sex,
    lev: brief.level,
    show: buildShowNum(ctx.player),
    showStr: buildShowStr(ctx.player),
    guildName: brief.guildName || existing.guildName || "",
    guildPost: toNum(ctx.player.state?.social?.guildPost, existing.guildPost || 0),
    officer: toNum(existing.officer, 0),
    realm: toNum(slg?.realm, existing.realm || playerRealm(ctx.player)),
    score: toNum(slg?.score, existing.score || 0),
    dailyScore: toNum(slg?.dailyScore, existing.dailyScore || 0),
    xkhjScore: toNum(xkhj?.score, existing.xkhjScore || 0),
    fc,
    online: 1,
    lastLogout: nowSec(ctx),
    campCount: 3,
  };
  return true;
}

export function formatPlayerId(id) {
  return toInt64Str(id);
}

export function pushReport(worldDb, slgState, ctx, type, msg, targetRealm = 0) {
  const brief = safePlayerBrief(ctx.player);
  const realm = toNum(slgState?.realm, playerRealm(ctx.player));
  const entry = {
    player_id: brief.id,
    name: brief.name,
    lev: brief.level,
    fc: computePlayerFc(ctx.player, ctx.config),
    show: buildShowStr(ctx.player),
    type: clampInt(type, -128, 127),
    msg: String(msg || ""),
    time: nowSec(ctx),
    realm,
    targetRealm: toNum(targetRealm, 0),
  };
  slgState.personalReports.unshift(entry);
  if (slgState.personalReports.length > 50) slgState.personalReports.length = 50;
  worldDb.reports[1].unshift(entry);
  if (worldDb.reports[1].length > 50) worldDb.reports[1].length = 50;
  worldDb.reports[2].unshift(entry);
  if (worldDb.reports[2].length > 50) worldDb.reports[2].length = 50;
}

export function getTeamMaxShield(config, slgState, baseFc) {
  const base = Math.max(5000, Math.floor(toNum(baseFc, 10000) / 2));
  const bonusPct = getSkillBonusVal(config, slgState, 1);
  return Math.max(5000, Math.floor(base * (1 + bonusPct / 100)));
}

export function computeRealmHolys(config, worldDb, realm) {
  const sheet2 = getSlgCfg(config)["2"] || {};
  const sheet8 = getSlgCfg(config)["8"] || {};
  const maxLv = {};
  for (const row of Object.values(sheet8)) {
    const hid = toNum(row?.i2d, 0);
    const lv = toNum(row?.l2e3vel, 0);
    if (hid > 0 && lv > 0) maxLv[hid] = Math.max(maxLv[hid] || 0, lv);
  }
  const counts = {};
  for (const pt of Object.values(worldDb?.points || {})) {
    if (!pt || pt.realm !== realm) continue;
    const hid = toNum(sheet2[String(pt.id)]?.holy, 0);
    if (hid > 0) counts[hid] = (counts[hid] || 0) + 1;
  }
  return Object.entries(counts)
    .map(([hid, cnt]) => {
      const id = toNum(hid, 0);
      const cap = maxLv[id] || cnt;
      return { id, level: clampInt(Math.min(cnt, cap), 1, 255) };
    })
    .sort((a, b) => a.id - b.id);
}

export function getSkillBonusVal(config, slgState, skillId) {
  const s = (slgState.skills || []).find((x) => toNum(x.id, 0) === skillId);
  if (!s || toNum(s.level, 0) <= 0) return 0;
  const sheet6 = getSlgCfg(config)["6"] || {};
  for (const row of Object.values(sheet6)) {
    if (toNum(row?.i2d, 0) === skillId && toNum(row?.l2e3vel, 0) === toNum(s.level, 0)) {
      return toNum(row.v2a3l, 0);
    }
  }
  return 0;
}

export function maxMassTeamNum(config, slgState) {
  return Math.max(1, slgConst(config, "mass_team_max", 5) + getSkillBonusVal(config, slgState, 2));
}

export function sendPush(ctx, protocol, id, obj) {
  if (!ctx?.send) return;
  if (!protocol.s1toc2.has(id)) return;
  ctx.send(id, obj);
}

/** 获取指定阵营下的所有已知玩家 ID（供 hub 精准推送）。 */
export function realmPlayerIds(worldDb, realm) {
  const out = [];
  const target = toNum(realm, 0);
  if (target <= 0 || !worldDb?.playerIndex) return out;
  for (const p of Object.values(worldDb.playerIndex)) {
    if (p && toNum(p.realm, 0) === target && toNum(p.playerId, 0) > 0) {
      out.push(toNum(p.playerId, 0));
    }
  }
  return out;
}

/**
 * 向发起会话推送，并通过 ctx.hub 向其他在线客户端实时扇出（自动排除发起者避免重复）。
 * opts.playerIds: 仅推送给指定玩家列表；opts.guildId: 仅推送给指定公会成员；默认全服在线广播。
 */
export function fanoutPush(ctx, protocol, id, obj, opts = {}) {
  if (!protocol?.s1toc2?.has(id)) return 0;
  const selfPid = toNum(ctx?.player?.id, 0);
  let sent = 0;
  if (!opts.excludeSelf && typeof ctx?.send === "function") {
    ctx.send(id, obj);
    sent++;
  }
  const hub = ctx?.hub;
  if (!hub) return sent;
  const exclOpt = { excludePlayerId: selfPid };
  if (Array.isArray(opts.playerIds)) {
    if (opts.playerIds.length > 0 && typeof hub.sendToPlayers === "function") {
      sent += hub.sendToPlayers(opts.playerIds, id, obj, exclOpt);
    }
  } else if (opts.guildId && typeof hub.sendToGuild === "function") {
    sent += hub.sendToGuild(opts.guildId, id, obj, exclOpt);
  } else if (typeof hub.broadcast === "function") {
    sent += hub.broadcast(id, obj, exclOpt);
  }
  return sent;
}

// ---------- 星境幻境状态初始化 ----------

function initXkhjTasks(config, periodId) {
  const sheet14 = getDsCfg(config)["14"] || {};
  const periods = [...new Set(Object.values(sheet14).filter(Boolean).map((r) => toNum(r.period_id, 1)).filter((n) => n > 0))].sort((a, b) => a - b);
  const effectivePeriod = periods.length > 0 ? periods[(Math.max(1, periodId) - 1) % periods.length] : 1;
  const tasks = {};
  for (const [k, row] of Object.entries(sheet14)) {
    if (!row) continue;
    const p = toNum(row.period_id, 1);
    if (p !== effectivePeriod) continue;
    const id = toNum(row.t2a3sk_id ?? k, 0);
    if (id <= 0) continue;
    tasks[String(id)] = {
      id,
      type: toNum(row.t2y3pe, 0),
      reset: toNum(row.r2e3set, 0),
      targetValue: Math.max(1, toNum(row.v2a3l, 1)),
      value: 0,
      status: 0,
      gain: String(row.g2a3in || ""),
    };
  }
  return tasks;
}

export function ensureXkhjState(ctx, worldDb) {
  const now = nowSec(ctx);
  const curDay = todayKey(now * 1000);
  const periodId = Math.max(1, Math.trunc(toNum(worldDb.xkhjPeriod?.periodId, 1)));
  const cycle = validXkhjCycle(ctx.config, worldDb.xkhjPeriod?.cycle);
  const energyLimit = Math.max(1, dsConst(ctx.config, "energy_limit", 20));
  const recoverSec = Math.max(60, dsConst(ctx.config, "energy_recover_time", 1440));
  const aidLimit = Math.max(1, dsConst(ctx.config, "aid_limit", 5));

  const bucket = getBucket(ctx.player, "slg", "core", () => ({}));
  let changed = false;

  if (!bucket.xkhj || typeof bucket.xkhj !== "object") {
    const slotCount = Math.max(3, Object.keys(getDsCfg(ctx.config)["15"] || {}).length);
    const signs = [];
    for (let pos = 1; pos <= slotCount; pos++) {
      signs.push({
        pos,
        lock: 1,
        id: 0,
        cfgId: 0,
        type: 0,
        status: 0,
        isReward: 0,
        hp: 0,
        maxHp: 0,
        name: "",
        serverId: 0,
        lev: 0,
        show: [],
        cdTime: 0,
        reward: [],
      });
    }
    const equips = {};
    for (let pos = 1; pos <= 12; pos++) equips[String(pos)] = null;

    bucket.xkhj = {
      dayKey: curDay,
      periodId,
      cycle,
      layer: 0,
      layerList: {
        1: { layer: 1, status: 1, enter: 0, eventFin: {} },
      },
      score: 0,
      energy: energyLimit,
      energyEndTime: 0,
      leftAidCount: aidLimit,
      advLev: 1,
      advExp: 0,
      totalTalent: 1,
      leftTalent: 1,
      talentTree: {},
      buffs: [],
      selectList: [],
      selectBuff: [],
      currentEvent: null,
      eventSeq: 1,
      danList: {},
      boxList: {},
      shopList: [],
      giftPurchases: {},
      signs,
      aidedIds: {},
      tasks: initXkhjTasks(ctx.config, periodId),
      counters: {
        energySpent: 0,
        monKills: 0,
        dailyLogin: 1,
        dailyActive: 0,
        layerUnlocked: 1,
        meltCount: 0,
      },
      formation: { list: [], trialList: [], dsList: [], fc: 0 },
      crLev: 1,
      crExp: 0,
      equips,
      masterLevel: 0,
      logsSmall: [],
      logsAll: [],
      lastFc1: computePlayerFc(ctx.player, ctx.config),
      lastFc2: computePlayerFc(ctx.player, ctx.config),
      dailyAidBuyCount: 0,
    };
    changed = true;
  }

  const x = bucket.xkhj;
  if (x.periodId !== periodId) {
    x.periodId = periodId;
    x.cycle = cycle;
    x.layer = 0;
    x.layerList = { 1: { layer: 1, status: 1, enter: 0, eventFin: {} } };
    x.score = 0;
    x.energy = energyLimit;
    x.energyEndTime = 0;
    x.currentEvent = null;
    x.selectList = [];
    x.selectBuff = [];
    x.shopList = [];
    x.giftPurchases = {};
    x.tasks = initXkhjTasks(ctx.config, periodId);
    x.counters = { energySpent: 0, monKills: 0, dailyLogin: 1, dailyActive: 0, layerUnlocked: 1, meltCount: 0 };
    changed = true;
  } else if (x.cycle !== cycle) {
    x.cycle = cycle;
    changed = true;
  }
  if (!x.counters || typeof x.counters !== "object") {
    x.counters = { energySpent: 0, monKills: 0, dailyLogin: 1, dailyActive: 0, layerUnlocked: 1, meltCount: 0 };
    changed = true;
  }
  if (x.dayKey !== curDay) {
    x.dayKey = curDay;
    x.leftAidCount = aidLimit;
    x.dailyAidBuyCount = 0;
    x.counters.dailyLogin = 1;
    // 重置每日任务（r2e3set === 1）
    for (const t of Object.values(x.tasks || {})) {
      if (t && t.reset === 1) {
        t.value = 0;
        t.status = 0;
      }
    }
    changed = true;
  }

  // 惰性恢复体力
  if (x.energy < energyLimit) {
    if (!x.energyEndTime || x.energyEndTime <= 0) {
      x.energyEndTime = now + recoverSec;
      changed = true;
    } else if (now >= x.energyEndTime) {
      const gained = 1 + Math.floor((now - x.energyEndTime) / recoverSec);
      x.energy = Math.min(energyLimit, x.energy + gained);
      x.energyEndTime = x.energy < energyLimit ? now + recoverSec : 0;
      changed = true;
    }
  } else if (x.energyEndTime !== 0) {
    x.energyEndTime = 0;
    changed = true;
  }

  if (!x.equips || typeof x.equips !== "object") {
    x.equips = {};
    for (let pos = 1; pos <= 12; pos++) x.equips[String(pos)] = null;
    changed = true;
  }
  if (!x.talentTree || typeof x.talentTree !== "object") { x.talentTree = {}; changed = true; }
  if (!Array.isArray(x.buffs)) { x.buffs = []; changed = true; }
  if (!Array.isArray(x.selectList)) { x.selectList = []; changed = true; }
  if (!Array.isArray(x.selectBuff)) { x.selectBuff = []; changed = true; }
  if (!Array.isArray(x.shopList)) { x.shopList = []; changed = true; }
  if (!Array.isArray(x.signs)) { x.signs = []; changed = true; }
  if (!Array.isArray(x.logsSmall)) { x.logsSmall = []; changed = true; }
  if (!Array.isArray(x.logsAll)) { x.logsAll = []; changed = true; }
  if (!x.danList || typeof x.danList !== "object") { x.danList = {}; changed = true; }
  if (!x.boxList || typeof x.boxList !== "object") { x.boxList = {}; changed = true; }
  if (!x.giftPurchases || typeof x.giftPurchases !== "object") { x.giftPurchases = {}; changed = true; }
  if (!x.aidedIds || typeof x.aidedIds !== "object") { x.aidedIds = {}; changed = true; }
  if (!x.tasks || typeof x.tasks !== "object") {
    x.tasks = initXkhjTasks(ctx.config, periodId);
    changed = true;
  }

  // 同步大师等级与任务进度
  const nextMaster = computeMasterLevel(ctx.config, x.equips);
  if (nextMaster !== x.masterLevel) {
    x.masterLevel = nextMaster;
    changed = true;
  }
  syncXkhjTasks(x, ctx.player);
  syncPlayerIndex(ctx, worldDb, null, x);
  return { state: x, changed };
}

export function computeMasterLevel(config, equips) {
  const sheet35 = getDsCfg(config)["35"] || {};
  const maxMaster = dsConst(config, "max_master_lv", 120);
  let level = 0;
  for (let lv = 1; lv <= maxMaster; lv++) {
    const cond = sheet35[String(lv)];
    if (!cond) break;
    const needClass = toNum(cond.c2l3ass, 1);
    const needColor = toNum(cond.c2o3lor, 2);
    let ok = true;
    for (let pos = 1; pos <= 12; pos++) {
      const slot = equips?.[String(pos)];
      if (!slot || !slot.baseId) { ok = false; break; }
      const item = itemConfig(config, slot.baseId);
      const itemLv = toNum(item?.l2e3v, 1);
      const itemColor = toNum(item?.c2o3lor, 2);
      if (itemLv < needClass || itemColor < needColor) { ok = false; break; }
    }
    if (ok) level = lv;
    else break;
  }
  return level;
}

export function syncXkhjTasks(xkhj, player = null) {
  const c = xkhj.counters || {};
  const coreActive = toNum(player?.state?.core?.tasks?.activity?.active, 0);
  if (coreActive > toNum(c.dailyActive, 0)) c.dailyActive = coreActive;
  const maxScore = Math.max(toNum(c.maxScore, 0), toNum(xkhj.score, 0));
  c.maxScore = maxScore;
  xkhj.counters = c;

  let newlyCompleted = false;
  for (const t of Object.values(xkhj.tasks || {})) {
    if (!t || t.status === 2) continue;
    let v = t.value || 0;
    if (t.type === 1) v = toNum(c.energySpent, 0);
    else if (t.type === 11) v = toNum(c.dailyLogin, 1);
    else if (t.type === 12) v = toNum(c.dailyActive, 0);
    else if (t.type === 13) v = toNum(xkhj.advLev, 1);
    else if (t.type === 14) v = toNum(xkhj.crLev, 1);
    else if (t.type === 15) v = toNum(c.monKills, 0);
    else if (t.type === 16) v = toNum(c.layerUnlocked, 1);
    else if (t.type === 17) v = maxScore;
    t.value = Math.min(t.targetValue, v);
    if (t.value >= t.targetValue && t.status !== 1) {
      t.status = 1;
      newlyCompleted = true;
    }
  }
  return newlyCompleted;
}

export function pushXkhjLog(worldDb, xkhj, msg, reward = []) {
  const entry = {
    index: xkhj.logsSmall.length + 1,
    msg: String(msg || ""),
    reward: toBaseNumList(reward),
  };
  xkhj.logsSmall.unshift(entry);
  if (xkhj.logsSmall.length > 20) xkhj.logsSmall.length = 20;
  xkhj.logsSmall.forEach((it, idx) => { it.index = idx + 1; });

  xkhj.logsAll.unshift({ msg: String(msg || ""), reward: toBaseNumList(reward) });
  if (xkhj.logsAll.length > 50) xkhj.logsAll.length = 50;

  worldDb.xkhjLogs.unshift({ msg: String(msg || ""), reward: toBaseNumList(reward) });
  if (worldDb.xkhjLogs.length > 50) worldDb.xkhjLogs.length = 50;
}

export function addAdvExp(config, xkhj, expGain) {
  const maxLev = dsConst(config, "m2a3x_level", 100);
  const sheet22 = getDsCfg(config)["22"] || {};
  xkhj.advExp = toNum(xkhj.advExp, 0) + Math.max(0, toNum(expGain, 0));
  while (xkhj.advLev < maxLev) {
    const row = sheet22[String(xkhj.advLev)];
    const need = toNum(row?.e2x3p, 0);
    if (need <= 0 || xkhj.advExp < need) break;
    xkhj.advExp -= need;
    xkhj.advLev += 1;
    xkhj.totalTalent = toNum(xkhj.totalTalent, 0) + 1;
    xkhj.leftTalent = toNum(xkhj.leftTalent, 0) + 1;
  }
}

export function rollEquipExattr(config, baseId) {
  const item = itemConfig(config, baseId);
  const color = toNum(item?.c2o3lor, 2);
  const sheet31 = getDsCfg(config)["31"] || {};
  const posNum = toNum(sheet31[String(color)]?.p2o3s_num, 0);
  if (posNum <= 0) return [];
  const sheet33 = getDsCfg(config)["33"] || {};
  const candidates = Object.values(sheet33).filter((r) => toNum(r?.c2o3lor, 0) === color);
  const pool = candidates.length > 0 ? candidates : Object.values(sheet33);
  const out = [];
  for (let i = 0; i < posNum && pool.length > 0; i++) {
    const pick = pool[(baseId + i * 7) % pool.length];
    const min = Math.max(1, toNum(pick?.m2i3n, 1));
    const max = Math.max(min, toNum(pick?.m2a3x, min));
    const val = Math.floor((min + max) / 2);
    out.push({ k: toNum(pick?.a2t3tr_id, 2), v: val });
  }
  return out;
}
