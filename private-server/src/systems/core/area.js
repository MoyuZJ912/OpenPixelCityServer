// 主城区域解锁（protocol 13324/13325/13326，group-assignment: core）。
//
// 配置来源 architecture2_cfg[5]：区域名/范围/解锁奖励 g2a3in/条件文案键 d2e3sc。
// 当前版本条件键为 city_lev 与 main_guard，但配置里只给语言键，没有具体门槛；
// 门槛从真实主线配置推导：main_task_cfg[2] 中 t2a3sk_type=83 且描述
// “解锁区域N。”的任务，其任务号“章节*100+步骤”对应主关卡“章节*1000+步骤”，
// 章节号同时就是城市/领地等级门槛（如 407 -> 领地 4 级 + 通关 104007）。
// 缺少配置行时使用同一推导结果的静态兜底。
//
// 状态持久化在 player.state.battle.areas.unlocked（区域 id -> 1）。
// 13324/13325 返回所有区域的真实状态：1=未满足条件、2=条件达成可解锁、
// 3=已解锁；conds 项为客户端需要的 {key,is_finish,req_val}。
import { ensureCore, toInt, readConfig, parseGain, grantRewards, applyPlayerLevelUp, pushPlayerLevelUp } from "./state.js";
import { recordProgressionEvent } from "../progression.js";
import { playerInfo } from "./player.js";

const PATH = "systems/core/area.js";
const AREA_CFG = "architecture2_cfg";
const AREA_GROUP = "5";
const MAIN_TASK_CFG = "main_task_cfg";
const AREA_UNLOCK_TASK_TYPE = 83;
const MAIN_ISLAND = 99;

// 与当前 main_task_cfg 推导结果一致；仅配置缺失时启用。
const FALLBACK_REQ = Object.freeze({
  1: Object.freeze({ city_lev: 4, main_guard: 104007 }),
  2: Object.freeze({ city_lev: 5, main_guard: 105005 }),
  3: Object.freeze({ city_lev: 7, main_guard: 107007 }),
  4: Object.freeze({ city_lev: 15, main_guard: 115006 }),
  5: Object.freeze({ city_lev: 20, main_guard: 120005 }),
});

const reqCache = new WeakMap();

export function areaRows(config) {
  const cfg = readConfig(config, AREA_CFG);
  const rows = cfg && cfg[AREA_GROUP];
  return rows && typeof rows === "object" ? rows : {};
}

function mainTaskRows(config) {
  const cfg = readConfig(config, MAIN_TASK_CFG);
  const rows = cfg && cfg["2"];
  return rows && typeof rows === "object" ? rows : {};
}

/** 从主线“解锁区域N”任务推导每个区域的 {city_lev, main_guard} 门槛。 */
export function areaRequirements(config) {
  if (config && typeof config === "object" && reqCache.has(config)) return reqCache.get(config);
  const out = new Map();
  for (const [key, row] of Object.entries(mainTaskRows(config))) {
    if (!row || toInt(row.t2a3sk_type, 0) !== AREA_UNLOCK_TASK_TYPE) continue;
    const text = String(row.d2e3sc || row.n2a3me || "");
    const m = text.match(/解锁区域\s*(\d+)/);
    if (!m) continue;
    const areaId = toInt(m[1], 0);
    const taskId = toInt(row.t2a3sk_id ?? key, 0);
    const chapter = Math.floor(taskId / 100);
    const step = taskId % 100;
    if (areaId <= 0 || chapter <= 0 || step <= 0) continue;
    // 主关卡 id 形如 105005（1xx=城市/章节前缀，后 3 位=章节内步骤）。
    out.set(areaId, { city_lev: chapter, main_guard: (100 + chapter) * 1000 + step });
  }
  if (config && typeof config === "object") reqCache.set(config, out);
  return out;
}

function requirementFor(config, areaId) {
  const derived = areaRequirements(config).get(areaId);
  if (derived) return derived;
  return FALLBACK_REQ[areaId] || {};
}

function conditionRows(config, areaId) {
  const row = areaRows(config)[String(areaId)];
  const req = requirementFor(config, areaId);
  const labels = row && row.d2e3sc && typeof row.d2e3sc === "object" ? Object.keys(row.d2e3sc) : [];
  const keys = labels.length > 0 ? labels : Object.keys(req);
  return keys.map((label) => {
    // 配置字段是混淆名，客户端 xkfGLockAreaInfo 对 main_guard 有专门分支。
    const key = label === "m2a3in_guard" || label === "main_guard" ? "main_guard" : label;
    const value = req[key] !== undefined ? req[key] : req[label];
    return { key, req_val: toInt(value, 0) };
  });
}

export function playerCityLevel(player) {
  const level = player && player.state && player.state.economy && player.state.economy.officer &&
    player.state.economy.officer.level;
  return Math.max(1, toInt(level, 1));
}

export function playerMainGuard(player) {
  const guard = player && player.state && player.state.battle && player.state.battle.mainline &&
    player.state.battle.mainline.guard;
  return Math.max(0, toInt(guard, 0));
}

function conditionFinished(player, key, reqVal) {
  if (key === "city_lev") return playerCityLevel(player) >= reqVal;
  if (key === "main_guard") return playerMainGuard(player) >= reqVal;
  // 未知条件类型不在当前配置中；不阻塞区域，避免误锁。
  return true;
}

export function areaConditions(player, config, areaId) {
  return conditionRows(config, areaId).map(({ key, req_val }) => ({
    key,
    is_finish: conditionFinished(player, key, req_val) ? 1 : 0,
    req_val,
  }));
}

export function ensureAreaState(player, config = null) {
  if (!player || typeof player !== "object") return { st: null, unlocked: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.battle || typeof player.state.battle !== "object") player.state.battle = {};
  let st = player.state.battle.areas;
  let changed = false;
  if (!st || typeof st !== "object" || Array.isArray(st)) {
    st = { unlocked: {} };
    player.state.battle.areas = st;
    changed = true;
  }
  if (!st.unlocked || typeof st.unlocked !== "object" || Array.isArray(st.unlocked)) {
    st.unlocked = {};
    changed = true;
  }
  // 初始默认：区域 1 开放（主岛 99 始终开放，不落盘）；其余区域走 13326 解锁。
  const rows = areaRows(config);
  const hasRows = Object.keys(rows).length > 0;
  const defaults = [1];
  for (const id of defaults) {
    if (hasRows && rows[String(id)] && !st.unlocked[String(id)]) {
      st.unlocked[String(id)] = 1;
      changed = true;
    }
  }
  for (const [key, value] of Object.entries(st.unlocked)) {
    const id = toInt(key, 0);
    if (id <= 0 || id === MAIN_ISLAND || !value || (hasRows && !rows[String(id)])) {
      delete st.unlocked[key];
      changed = true;
    }
  }
  return { st, unlocked: st.unlocked, changed };
}

export function areaUnlockedSet(player, config = null) {
  const { st, changed } = ensureAreaState(player, config);
  const set = new Set();
  if (st && st.unlocked) {
    for (const key of Object.keys(st.unlocked)) {
      const id = toInt(key, 0);
      if (id > 0 && st.unlocked[key]) set.add(id);
    }
  }
  set.add(MAIN_ISLAND);
  return { set, changed };
}

export function isAreaUnlocked(player, areaId) {
  const id = toInt(areaId, 0);
  if (id <= 0 || id === MAIN_ISLAND) return true;
  const { unlocked } = ensureAreaState(player);
  return !!(unlocked && unlocked[String(id)]);
}

export function areaUnlockedCount(player, config = null) {
  const { set } = areaUnlockedSet(player, config);
  let count = 0;
  const rows = areaRows(config);
  for (const id of set) {
    if (id !== MAIN_ISLAND && rows[String(id)]) count += 1;
  }
  return count;
}

function saveAreaState(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
}

export function areaView(ctx) {
  const { changed } = ensureAreaState(ctx.player, ctx.config);
  if (changed) saveAreaState(ctx);
  const st = ctx.player.state.battle.areas;
  const rows = areaRows(ctx.config);
  const areas = [];
  for (const key of Object.keys(rows)) {
    const id = toInt(key, 0);
    if (id <= 0) continue;
    const unlocked = id === MAIN_ISLAND || !!(st.unlocked && st.unlocked[String(id)]);
    // 客户端 recvLockAreaDatas 不检查 state===3，会把 13324/13325 返回的所有区域画灰雾并拦截建筑点击；
    // 因此已解锁区域（含主岛 99、默认开放区域 1 与 13326 已解锁区域）必须从回包中省略。
    if (unlocked) continue;
    const conds = areaConditions(ctx.player, ctx.config, id);
    const state = conds.every((c) => c.is_finish === 1) ? 2 : 1;
    areas.push({
      area_id: id,
      state,
      conds,
    });
  }
  areas.sort((a, b) => a.area_id - b.area_id);
  return { areas };
}

export function opUnlockArea(ctx) {
  const areaId = toInt(ctx.data && ctx.data.area_id, 0);
  if (!ctx.player) return { c2o3de: 0, m2s3g: "角色未登录", area_id: areaId };
  const rows = areaRows(ctx.config);
  const row = rows[String(areaId)];
  if (!row || areaId <= 0) {
    return { c2o3de: 0, m2s3g: "区域不存在", area_id: areaId };
  }
  if (areaId === MAIN_ISLAND) {
    return { c2o3de: 1, m2s3g: "主岛默认开放", area_id: areaId };
  }
  const { st, changed } = ensureAreaState(ctx.player, ctx.config);
  if (st.unlocked[String(areaId)]) {
    if (changed) saveAreaState(ctx);
    return { c2o3de: 1, m2s3g: "区域已解锁", area_id: areaId };
  }
  const conds = areaConditions(ctx.player, ctx.config, areaId);
  if (!conds.every((c) => c.is_finish === 1)) {
    if (changed) saveAreaState(ctx);
    const pending = conds.filter((c) => !c.is_finish).map((c) => c.key).join(",");
    return { c2o3de: 0, m2s3g: `解锁条件未满足${pending ? `:${pending}` : ""}`, area_id: areaId };
  }
  st.unlocked[String(areaId)] = 1;
  const coreResult = ensureCore(ctx.player, ctx.config);
  const gains = parseGain(String(row.g2a3in || ""));
  let lvResult = null;
  if (coreResult && coreResult.core && gains.length) {
    try {
      grantRewards(coreResult.core, gains, ctx.config);
      if (gains.some((rw) => toInt(rw.id, 0) === 4)) {
        lvResult = applyPlayerLevelUp(ctx.player, coreResult.core, ctx.config);
      }
    } catch { /* ignore */ }
  }
  saveAreaState(ctx);
  try {
    recordProgressionEvent(ctx, AREA_UNLOCK_TASK_TYPE, areaUnlockedCount(ctx.player, ctx.config), {
      mode: "max",
      push: false,
    });
  } catch { /* 主线推进失败不影响解锁成功 */ }
  if (typeof ctx.send === "function") {
    try {
      const info = playerInfo(ctx);
      if (info) ctx.send(11101, info);
    } catch { /* ignore */ }
    pushPlayerLevelUp(ctx, lvResult);
  }
  return { c2o3de: 1, m2s3g: "解锁成功", area_id: areaId };
}

export const AREA_HANDLERS = [
  {
    id: 13324,
    status: "implemented",
    path: PATH,
    note: "区域解锁列表（登录读取）：按 architecture2_cfg[5] 仅返回未解锁区域 {area_id,state(1锁定/2可解锁),conds[{key,is_finish,req_val}]}；已解锁区域（含区域1与主岛99）省略以免客户端覆盖灰雾",
    fn: (ctx) => areaView(ctx),
  },
  {
    id: 13325,
    status: "implemented",
    path: PATH,
    note: "区域解锁列表（刷新读取）：与 13324 同一真实区域状态，仅返回未解锁区域供客户端刷新锁定区",
    fn: (ctx) => areaView(ctx),
  },
  {
    id: 13326,
    status: "implemented",
    path: PATH,
    note: "解锁区域：校验区域存在与 city_lev/main_guard 前置（门槛由主线 type=83 解锁区域任务推导）、已解锁幂等、成功后发 g2a3in 奖励并推进主线区域计数；无额外消耗配置",
    fn: (ctx) => opUnlockArea(ctx),
  },
];

export default { AREA_HANDLERS };
