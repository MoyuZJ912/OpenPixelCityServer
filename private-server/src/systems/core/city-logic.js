// 主城建筑系统共享逻辑（不直接注册协议）。
// 分组：core 注册 13301/13304/13305/13307/13309/13311 推送/13312/13313/13314/
// 13315/13316/13319/13323/13333/13401/13405；battle 注册 13300/13404；
// social 注册 13303/13306/13310/13320/13321/13330/13332。
// 状态与字段全部按客户端 maincitymdl（architecture_cfg 1/2/3/5/7）与真实协议表实现。
import { ensureCity } from "../battle/city-data.js";
import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  consumeRewards,
  grantRewards,
  CURRENCY_NAMES,
  bagCount,
} from "./state.js";
import { recordProgressionEvent } from "../progression.js";
import { syncGuideTriggers, buildingTaskTypesForArch } from "../guide-engine.js";
import { playerInfo } from "./player.js";

// 客户端 ArchState：0 None、1 ToRepair、2 Repairing、3 RepairEnd、
// 4 Building、5 BuildEnd、6 Upgrade、7 UpgradeEnd、8 Use。
export const ARCH_STATE = Object.freeze({
  NONE: 0,
  TO_REPAIR: 1,
  REPAIRING: 2,
  REPAIR_END: 3,
  BUILDING: 4,
  BUILD_END: 5,
  UPGRADE: 6,
  UPGRADE_END: 7,
  USE: 8,
});

const END_STATE = { 2: 3, 4: 5, 6: 7 };
export const BUILD_QUEUE_LIMIT = 1;
const repairTypeCache = new WeakMap();

export function tables(config) {
  const arch = readConfig(config, "architecture_cfg") || {};
  const arch2 = readConfig(config, "architecture2_cfg") || {};
  return {
    accel: arch["1"] && typeof arch["1"] === "object" ? arch["1"] : {},
    defs: arch["2"] && typeof arch["2"] === "object" ? arch["2"] : {},
    levels: arch["3"] && typeof arch["3"] === "object" ? arch["3"] : {},
    slots: arch["5"] && typeof arch["5"] === "object" ? arch["5"] : {},
    models: arch["6"] && typeof arch["6"] === "object" ? arch["6"] : {},
    uidCfg: arch["7"] && typeof arch["7"] === "object" ? arch["7"] : {},
    addTypes: arch["8"] && typeof arch["8"] === "object" ? arch["8"] : {},
    categories: arch["9"] && typeof arch["9"] === "object" ? arch["9"] : {},
    warehouse: arch2["1"] && typeof arch2["1"] === "object" ? arch2["1"] : {},
    houses: arch2["2"] && typeof arch2["2"] === "object" ? arch2["2"] : {},
    workCfg: arch2["4"] && typeof arch2["4"] === "object" ? arch2["4"] : {},
  };
}

export function savePlayer(ctx) {
  try {
    if (ctx && ctx.store && typeof ctx.store.savePlayer === "function") {
      ctx.store.savePlayer(ctx.player);
    }
  } catch {
    // 持久化失败由上层日志记录；业务响应仍按内存状态返回
  }
}

export function pushPlayerInfo(ctx) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch {
    // 刷新失败不影响业务回包
  }
}

export function ensureCityState(player) {
  const r = ensureCity(player);
  if (!r.city) return r;
  let changed = r.changed;
  const city = r.city;
  if (!Array.isArray(city.packed)) {
    city.packed = [];
    changed = true;
  }
  let maxUid = 0;
  for (const b of [...city.buildings, ...city.packed]) {
    maxUid = Math.max(maxUid, toInt(b && b.uid, 0));
  }
  if (!Number.isInteger(city.nextUid) || city.nextUid <= maxUid) {
    city.nextUid = maxUid + 1;
    changed = true;
  }
  return { city, changed };
}

export function findPlaced(city, uid) {
  if (!city || !Array.isArray(city.buildings)) return null;
  return city.buildings.find((b) => toInt(b.uid, 0) === toInt(uid, 0)) || null;
}

export function findPacked(city, uid) {
  if (!city || !Array.isArray(city.packed)) return null;
  return city.packed.find((b) => toInt(b.uid, 0) === toInt(uid, 0)) || null;
}

export function findAny(city, uid) {
  return findPlaced(city, uid) || findPacked(city, uid);
}

export function cityLevel(player) {
  const lev = player && player.state && player.state.economy && player.state.economy.officer &&
    player.state.economy.officer.level;
  return Math.max(1, toInt(lev, 1));
}

export function effectiveState(b, now) {
  if (!b) return ARCH_STATE.NONE;
  const st = toInt(b.state, 0);
  const end = END_STATE[st];
  if (end) {
    const fin = toInt(b.finish_tick, 0);
    if (fin > 0 && now >= fin) return end;
  }
  return st;
}

export function isWorkingState(st) {
  return st === ARCH_STATE.REPAIRING || st === ARCH_STATE.BUILDING || st === ARCH_STATE.UPGRADE;
}

export function computeIsFree(t, player, b, now) {
  if (!b || !t) return 0;
  const st = now === undefined ? toInt(b.state, 0) : effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return 0;
  const def = buildingDef(t, b.id);
  const maxStationed = Math.max(0, toInt(def && def.max_stationed, 0));
  if (maxStationed <= 0) return 0;
  const bLv = toInt(b.level, 0);
  const cLv = cityLevel(player);
  let unlocked = 0;
  for (let pos = 1; pos <= maxStationed; pos++) {
    const slot = t.slots && t.slots[String(10 * toInt(b.id, 0) + pos)];
    if (!slot) { unlocked += 1; continue; }
    if (toInt(slot.bulid_lev, 0) > bLv) continue;
    const cond = slot.c2o3nditions;
    if (cond && typeof cond === "object" && toInt(cond.city_lev, 0) > cLv) continue;
    unlocked += 1;
  }
  const used = buildingHeroes(b).filter((h) => toInt(h && h.hero_id, 0) > 0).length;
  return used < unlocked ? 1 : 0;
}

export function buildingView(b, now, t = null, player = null) {
  const st = now === undefined ? toInt(b.state, 0) : effectiveState(b, now);
  const isFree = t ? computeIsFree(t, player, b, now) : toInt(b.is_free, 0);
  return {
    uid: toInt(b.uid, 0),
    id: toInt(b.id, 0),
    level: toInt(b.level, 0),
    state: st,
    direction: toInt(b.direction, 1),
    pos_x: toInt(b.pos_x, 0),
    pos_y: toInt(b.pos_y, 0),
    total_sec: toInt(b.total_sec, 0),
    finish_tick: toInt(b.finish_tick, 0),
    build_tick: toInt(b.build_tick, 0),
    prosperity: toInt(b.prosperity, 0),
    output_tick: toInt(b.output_tick, 0),
    output_stop_tick: toInt(b.output_stop_tick, 0),
    is_free: isFree,
  };
}

export function cityView(city, now, t = null, player = null) {
  if (!city || !Array.isArray(city.buildings)) return [];
  return city.buildings.map((b) => buildingView(b, now, t, player));
}

export function levelRow(t, buildId, level) {
  return t.levels[String(100 * toInt(buildId, 0) + toInt(level, 0))] || null;
}

export function buildingDef(t, buildId) {
  return t.defs[String(toInt(buildId, 0))] || null;
}

export function productionEntries(row) {
  if (!row) return [];
  const out = [];
  for (const g of parseGain(String(row.efficiency || ""))) {
    if (g.id > 0 && g.num > 0) out.push({ id: g.id, num: g.num });
  }
  return out;
}

export function buildingHeroes(b) {
  if (!b) return [];
  if (!Array.isArray(b.heroes)) b.heroes = [];
  return b.heroes;
}

export function heroesSummary(b) {
  return buildingHeroes(b).map((h) => ({
    pos: toInt(h.pos, 0),
    hero_id: toInt(h.hero_id, 0),
    star: toInt(h.star, 0),
    red: toInt(h.red, 0),
    skin_id: toInt(h.skin_id, 0),
  }));
}

export function heroBonus(entries) {
  let sum = 0;
  for (const h of entries || []) {
    const star = Math.max(1, toInt(h.star, 1));
    sum += star * 100; // 比例单位为 0.01%（100 = +1%）
  }
  return sum;
}

export function stationedMap(city) {
  const map = new Map();
  if (!city || !Array.isArray(city.buildings)) return map;
  for (const b of city.buildings) {
    for (const h of buildingHeroes(b)) {
      const id = toInt(h.hero_id, 0);
      if (id > 0) map.set(id, { uid: toInt(b.uid, 0), pos: toInt(h.pos, 0), star: toInt(h.star, 0) });
    }
  }
  return map;
}

export function settledHeroCount(city) {
  let n = 0;
  if (!city || !Array.isArray(city.buildings)) return 0;
  for (const b of city.buildings) {
    for (const h of buildingHeroes(b)) if (toInt(h.hero_id, 0) > 0) n += 1;
  }
  return n;
}

export function heroCount(player) {
  const list = player && player.state && player.state.core && player.state.core.heroes &&
    player.state.core.heroes.list;
  return Array.isArray(list) ? list.length : 0;
}

export function activeBuildCount(city, now) {
  let n = 0;
  for (const b of city && Array.isArray(city.buildings) ? city.buildings : []) {
    if (isWorkingState(effectiveState(b, now))) n += 1;
  }
  return n;
}

export function globalBuildBonus(t, city, now) {
  let sum = 0;
  for (const b of city && Array.isArray(city.buildings) ? city.buildings : []) {
    // 只有已完工并处于 Use 状态的建筑才提供全局产出加成；
    // 待修复/建造中建筑不能把 level0 误读成 level1 的 global_add_att。
    if (toInt(b.level, 0) <= 0) continue;
    if (now !== undefined ? effectiveState(b, now) !== ARCH_STATE.USE : toInt(b.state, 0) !== ARCH_STATE.USE) continue;
    const row = levelRow(t, b.id, toInt(b.level, 0));
    const att = row && row.global_add_att;
    if (att && typeof att === "object") {
      for (const v of Object.values(att)) sum += toInt(v, 0);
    }
  }
  return sum;
}

export function repairTypeMap(config) {
  if (config && typeof config === "object" && repairTypeCache.has(config)) {
    return repairTypeCache.get(config);
  }
  const map = new Map();
  const mainCfg = readConfig(config, "main_task_cfg");
  const rows = mainCfg && mainCfg["2"];
  const arch = readConfig(config, "architecture_cfg");
  const builds = arch && arch["2"];
  if (rows && builds) {
    const nameToId = new Map();
    for (const [id, row] of Object.entries(builds)) {
      if (row && row.n2a3me) nameToId.set(String(row.n2a3me), toInt(id, 0));
    }
    for (const row of Object.values(rows)) {
      if (!row) continue;
      const m = String(row.d2e3sc || "").match(/完成1座(.+?)的修复/);
      if (!m) continue;
      const id = nameToId.get(m[1]);
      if (id) map.set(id, toInt(row.t2a3sk_type, 0));
    }
  }
  if (config && typeof config === "object") repairTypeCache.set(config, map);
  return map;
}

export function syncCityProsperity(player, city, config) {
  if (!player || !city || !Array.isArray(city.buildings)) {
    return { total: 0, increased: false, changed: false };
  }
  const r = ensureCore(player, config);
  if (!r || !r.core || !r.core.currency) {
    return { total: 0, increased: false, changed: false };
  }
  let fromBuildings = 0;
  for (const b of city.buildings) {
    if (b && toInt(b.state, 0) >= ARCH_STATE.USE) {
      fromBuildings += Math.max(0, toInt(b.prosperity, 0));
    }
  }
  const prev = Math.max(0, toInt(r.core.currency.prosperity, 0));
  const next = Math.max(prev, fromBuildings);
  const changed = next !== prev;
  if (changed) r.core.currency.prosperity = next;
  return { total: next, increased: next > prev, changed: changed || r.changed };
}

export function recordRepairProgress(ctx, buildId, kind = "repair", totalProsperity = 0) {
  const types = buildingTaskTypesForArch(ctx.config, toInt(buildId, 0), kind === "upgrade" ? "upgrade" : "repair");
  const fallback = types.length ? types : (() => {
    const t = repairTypeMap(ctx.config).get(toInt(buildId, 0)) || 0;
    return t ? [t] : [];
  })();
  let fired = false;
  for (const type of fallback) {
    if (type) {
      recordProgressionEvent(ctx, type, 1, { sync: false });
      fired = true;
    }
  }
  if (totalProsperity > 0) {
    recordProgressionEvent(ctx, 108, totalProsperity, { mode: "max", sync: false });
    fired = true;
  }
  try { syncGuideTriggers(ctx); } catch { /* ignore */ }
  return fired;
}

export function requiredCityLev(t, def, row, uid) {
  let req = toInt(def && def.u2n3lock && def.u2n3lock.city_lev, 0);
  if (row && row.upgrade && typeof row.upgrade === "object") {
    req = Math.max(req, toInt(row.upgrade.city_lev, 0));
  }
  const uidRow = t.uidCfg[String(toInt(uid, 0))];
  const cond = uidRow && uidRow.c2o3nditions;
  if (cond && typeof cond === "object") req = Math.max(req, toInt(cond.city_lev, 0));
  return req;
}

export function costOf(row) {
  return parseGain(String(row && row.c2o3st ? row.c2o3st : ""));
}

export function payCost(ctx, cost) {
  if (!cost || cost.length === 0) return true;
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return false;
  return consumeRewards(r.core, cost, ctx.config);
}

export function refundCost(ctx, cost) {
  if (!cost || cost.length === 0) return;
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return;
  try { grantRewards(r.core, cost, ctx.config); } catch { /* ignore */ }
}

export function pushCityUpdate(ctx, city, now, opts = {}) {
  if (!ctx || typeof ctx.send !== "function") return;
  const building = opts.building || null;
  const t = tables(ctx.config);
  if (building) building.is_free = computeIsFree(t, ctx.player, building, now);
  const archs = cityView(city, now, t, ctx.player);
  try { ctx.send(13311, { archs }); } catch { /* ignore */ }
  if (building) {
    const kv = [];
    const add = (key, value) => { if (Number.isFinite(value)) kv.push({ key, value: Math.trunc(value) }); };
    add(2, toInt(building.level, 0));
    add(3, effectiveState(building, now));
    add(7, toInt(building.total_sec, 0));
    add(8, toInt(building.finish_tick, 0));
    add(10, toInt(building.prosperity, 0));
    add(11, toInt(building.output_tick, 0));
    add(13, toInt(building.is_free, 0));
    try { ctx.send(13302, { datas: [{ uid: toInt(building.uid, 0), update_kvs: kv }] }); } catch { /* ignore */ }
  }
  if (opts.catalog && building) {
    const def = opts.def || null;
    const type = toInt(def && def.t2y3pe, 0);
    if (type > 0) {
      const cat = catalogEntry(city, building.id, def);
      try {
        ctx.send(13329, {
          type,
          arch_id: cat.arch_id,
          have_count: cat.have_count,
          max_count: cat.max_count,
        });
      } catch { /* ignore */ }
    }
  }
  // 13307 队列/英雄统计变化（推送，客户端会刷新 xkaLeftD）。
  try {
    ctx.send(13307, cityMeta(ctx, city, now));
  } catch { /* ignore */ }
}

export function catalogEntry(city, buildId, def) {
  const id = toInt(buildId, 0);
  let have = 0;
  const all = city ? [...(city.buildings || []), ...(city.packed || [])] : [];
  for (const b of all) if (toInt(b.id, 0) === id) have += 1;
  return {
    arch_id: id,
    have_count: have,
    max_count: toInt(def && def.m2a3x_count, 0),
  };
}

export function cityMeta(ctx, city, now) {
  return {
    settled_hero_count: settledHeroCount(city),
    hero_count: heroCount(ctx.player),
    build_arch_count: activeBuildCount(city, now),
    arch_count: BUILD_QUEUE_LIMIT,
  };
}

export function commitCity(ctx, result) {
  if (!result) return null;
  if (result.save) savePlayer(ctx);
  const response = result.response;
  if (typeof ctx.reply === "function") {
    ctx.reply(response);
    if (result.after) result.after();
    return null;
  }
  if (result.after) result.after();
  return response;
}

export function fail(response, extra) {
  return { response: { ...(extra || {}), ...response }, save: false };
}

export function failWith(ctx, uid, msg, extra) {
  return fail({ c2o3de: 0, m2s3g: msg, uid: toInt(uid, 0), ...(extra || {}) });
}

export function okResult(ctx, city, now, response, opts = {}) {
  const building = opts.building || null;
  const t = tables(ctx.config);
  const def = opts.def || (building ? buildingDef(t, building.id) : null);
  if (building) building.is_free = computeIsFree(t, ctx.player, building, now);
  // 先同步繁荣度进 core.currency.prosperity，确保 save 与 11101 推送均携带最新值。
  const prosp = building ? syncCityProsperity(ctx.player, city, ctx.config) : { total: 0, increased: false, changed: false };
  const after = () => {
    if (!opts.noPush) pushCityUpdate(ctx, city, now, {
      building,
      def,
      catalog: !!opts.catalog,
    });
    if (opts.playerInfo || prosp.increased) pushPlayerInfo(ctx);
    if (opts.progression || prosp.increased) {
      recordRepairProgress(
        ctx,
        opts.progressionBuildId || (building && building.id),
        opts.progressionKind || "repair",
        prosp.increased ? prosp.total : 0,
      );
    }
    if (typeof opts.after === "function") opts.after();
  };
  return { response, save: true, after };
}

// ---------- 主城写操作 ----------

function activeElsewhere(city, self, now) {
  for (const b of city.buildings || []) {
    if (b === self) continue;
    if (isWorkingState(effectiveState(b, now))) return b;
  }
  return null;
}

export function opStartWork(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在");
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const st = effectiveState(b, now);
  if (st === ARCH_STATE.REPAIR_END || st === ARCH_STATE.BUILD_END || st === ARCH_STATE.UPGRADE_END) {
    return failWith(ctx, uid, "建筑已完工，请先结算", { state: st });
  }
  if (st !== ARCH_STATE.TO_REPAIR && st !== ARCH_STATE.USE) {
    return failWith(ctx, uid, "建筑当前不可修复或升级", { state: st });
  }
  const t = tables(ctx.config);
  const id = toInt(b.id, 0);
  const def = buildingDef(t, id);
  if (!def) return failWith(ctx, uid, "建筑配置不存在", { state: st });
  let target = 0;
  let kind = "";
  if (st === ARCH_STATE.TO_REPAIR) {
    target = Math.max(1, toInt(b.level, 0));
    kind = "repair";
  } else {
    const cur = toInt(b.level, 0);
    const maxLevel = toInt(def.m2a3x_level, 0);
    if (maxLevel > 0 && cur >= maxLevel) return failWith(ctx, uid, "已达最高等级", { state: st });
    target = cur + 1;
    kind = "upgrade";
  }
  const row = levelRow(t, id, target);
  if (!row) return failWith(ctx, uid, "建筑等级配置不存在", { state: st });
  const need = requiredCityLev(t, def, row, uid);
  if (need > cityLevel(ctx.player)) {
    return failWith(ctx, uid, `领地等级不足（需要${need}）`, { state: st });
  }
  const blocker = activeElsewhere(city, b, now);
  if (blocker) return failWith(ctx, uid, "建造队列已满", { state: st });
  const cost = costOf(row);
  if (!payCost(ctx, cost)) return failWith(ctx, uid, kind === "repair" ? "修复资源不足" : "升级资源不足", { state: st });
  const duration = Math.max(0, toInt(row.second, 0));
  const finish = duration > 0 ? now + duration : now;
  b.pending_from = st;
  b.pending_target = target;
  b.pending_cost = cost;
  b.total_sec = duration;
  b.build_tick = now;
  if (duration <= 0) {
    finishWork(b, row, target, now, initArchPrevOutput(t));
    return okResult(ctx, city, now, {
      c2o3de: 1, m2s3g: "ok", uid, state: ARCH_STATE.USE, total_sec: 0, finish_tick: 0,
    }, { building: b, def, progression: true, progressionKind: kind, playerInfo: true });
  }
  b.state = kind === "repair" ? ARCH_STATE.REPAIRING : ARCH_STATE.UPGRADE;
  b.finish_tick = finish;
  return okResult(ctx, city, now, {
    c2o3de: 1, m2s3g: "ok", uid, state: b.state, total_sec: duration, finish_tick: finish,
  }, { building: b, def, playerInfo: true });
}

export function initArchPrevOutput(t) {
  const entry = t && t.accel && t.accel.init_arch_prev_output;
  return Math.max(0, toInt(entry && entry.v2a3lue, 300));
}

export function finishWork(b, row, target, now, initPrev = 0) {
  b.state = ARCH_STATE.USE;
  b.level = toInt(target, Math.max(1, toInt(b.level, 0)));
  b.prosperity = toInt(row && row.prosperity, toInt(b.prosperity, 0));
  b.total_sec = 0;
  b.finish_tick = 0;
  b.build_tick = 0;
  b.is_free = 0;
  b.pending_from = undefined;
  b.pending_target = undefined;
  b.pending_cost = [];
  if (!Array.isArray(b.heroes)) b.heroes = [];
  const produceSec = toInt(row && row.produce_sec, 0);
  if (produceSec > 0 && toInt(b.output_tick, 0) <= 0) {
    b.output_tick = Math.max(1, now - Math.max(0, toInt(initPrev, 0)));
  }
  b.output_stop_tick = 0;
}

export function opSettleWork(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在");
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const raw = toInt(b.state, 0);
  const eff = effectiveState(b, now);
  if (eff === ARCH_STATE.USE) return failWith(ctx, uid, "建筑已完工", { state: eff });
  if (raw === ARCH_STATE.TO_REPAIR || raw === ARCH_STATE.NONE) {
    return failWith(ctx, uid, "建筑尚未开始", { state: eff });
  }
  if (isWorkingState(raw) && now < toInt(b.finish_tick, 0)) {
    return failWith(ctx, uid, "建筑尚未完成", { state: eff });
  }
  const from = b.pending_from !== undefined ? toInt(b.pending_from, 0) : (raw === 2 || raw === 3 ? ARCH_STATE.TO_REPAIR : raw === 4 || raw === 5 ? 4 : ARCH_STATE.USE);
  const target = b.pending_target !== undefined
    ? toInt(b.pending_target, 0)
    : (from === 4 ? 1 : from === 8 ? toInt(b.level, 0) + 1 : Math.max(1, toInt(b.level, 0)));
  const t = tables(ctx.config);
  const row = levelRow(t, b.id, target) || {};
  const oldProsperity = toInt(b.prosperity, 0);
  finishWork(b, row, target, now, initArchPrevOutput(t));
  const response = {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    level: toInt(b.level, 0),
    state: ARCH_STATE.USE,
    prosperity: toInt(b.prosperity, 0),
    pops: [],
  };
  const kind = from === ARCH_STATE.TO_REPAIR || from === 1 ? "repair" : from === 4 ? "build" : "upgrade";
  // 修复、新建、升级均同步对应主线/官职任务及繁荣度(108)。
  return okResult(ctx, city, now, response, {
    building: b,
    def: buildingDef(t, b.id),
    progression: true,
    progressionKind: kind,
    playerInfo: true,
    after: () => {
      if (oldProsperity !== toInt(b.prosperity, 0)) {
        // 繁荣度已写入建筑并同步 core.currency.prosperity；相关推送由 13311/11101 刷新。
      }
    },
  });
}

export function opSpeedWork(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在");
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const st = effectiveState(b, now);
  if (!isWorkingState(st)) {
    return failWith(ctx, uid, "建筑不在建造中", { state: st });
  }
  const remain = Math.max(0, toInt(b.finish_tick, 0) - now);
  const t = tables(ctx.config);
  const a = t.accel;
  const unit = Math.max(1, toInt(a.acc_unit_second && a.acc_unit_second.v2a3lue, 60));
  const free = Math.max(0, toInt(a.acc_free && a.acc_free.v2a3lue, 60));
  const type = toInt(ctx.data.type, 0);
  let reduce = 0;
  const itemCfg = parseGain(String(a.acc_per_item_cost && a.acc_per_item_cost.v2a3lue || ""))[0];
  const moneyCfg = parseGain(String(a.acc_per_money_cost && a.acc_per_money_cost.v2a3lue || ""))[0];
  if (type === 3) {
    if (remain > free) return failWith(ctx, uid, "免费加速时间不足", { state: st });
    reduce = remain;
  } else if (type === 1 || type === 2) {
    const propct = Math.max(0, toInt(ctx.data.propct, 0));
    const money = Math.max(0, toInt(ctx.data.money, 0));
    if (type === 2 && money <= 0) return failWith(ctx, uid, "加速数量不足", { state: st });
    if (type === 1 && propct <= 0 && money <= 0) return failWith(ctx, uid, "加速数量不足", { state: st });
    if (propct > 0 && !itemCfg) return failWith(ctx, uid, "加速道具配置缺失", { state: st });
    if (money > 0 && !moneyCfg) return failWith(ctx, uid, "加速货币配置缺失", { state: st });
    const rewards = [];
    if (propct > 0) rewards.push({ id: itemCfg.id, num: itemCfg.num * propct });
    if (money > 0) rewards.push({ id: moneyCfg.id, num: moneyCfg.num * money });
    if (!payCost(ctx, rewards)) return failWith(ctx, uid, "加速资源不足", { state: st });
    reduce = (propct + money) * unit;
  } else {
    return failWith(ctx, uid, "加速类型不支持", { state: st });
  }
  reduce = Math.min(remain, Math.max(unit, reduce));
  const newFinish = Math.max(now, toInt(b.finish_tick, 0) - reduce);
  b.finish_tick = newFinish;
  if (newFinish <= now) {
    const from = b.pending_from !== undefined ? toInt(b.pending_from, 0) : (st === ARCH_STATE.REPAIRING ? ARCH_STATE.TO_REPAIR : st === ARCH_STATE.UPGRADE ? ARCH_STATE.USE : 4);
    const target = b.pending_target !== undefined
      ? toInt(b.pending_target, 0)
      : (from === 4 ? 1 : from === 8 ? toInt(b.level, 0) + 1 : Math.max(1, toInt(b.level, 0)));
    const row = levelRow(t, b.id, target) || {};
    finishWork(b, row, target, now, initArchPrevOutput(t));
    const kind = from === ARCH_STATE.TO_REPAIR || from === 1 ? "repair" : from === 4 ? "build" : "upgrade";
    return okResult(ctx, city, now, {
      c2o3de: 1, m2s3g: "ok", uid, state: ARCH_STATE.USE, total_sec: 0, finish_tick: 0,
    }, {
      building: b,
      def: buildingDef(t, b.id),
      progression: true,
      progressionKind: kind,
      playerInfo: true,
    });
  }
  b.total_sec = Math.max(0, toInt(b.total_sec, 0));
  return okResult(ctx, city, now, {
    c2o3de: 1, m2s3g: "ok", uid, state: st, total_sec: toInt(b.total_sec, 0), finish_tick: newFinish,
  }, { building: b, def: buildingDef(t, b.id), playerInfo: true });
}

export function opCancelWork(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城", { state: 0 });
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在", { state: 0 });
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const st = effectiveState(b, now);
  if (!isWorkingState(st)) return failWith(ctx, uid, "建筑不在建造中", { state: st });
  if (now >= toInt(b.finish_tick, 0)) {
    return failWith(ctx, uid, "建筑已完成，不能取消", { state: effectiveState(b, now) });
  }
  const from = b.pending_from !== undefined
    ? toInt(b.pending_from, 0)
    : (st === ARCH_STATE.REPAIRING ? ARCH_STATE.TO_REPAIR : st === ARCH_STATE.UPGRADE ? ARCH_STATE.USE : 4);
  const cost = Array.isArray(b.pending_cost) ? b.pending_cost : [];
  refundCost(ctx, cost);
  if (from === 4) {
    const idx = city.buildings.indexOf(b);
    if (idx >= 0) city.buildings.splice(idx, 1);
    const def = buildingDef(tables(ctx.config), b.id);
    return okResult(ctx, city, now, {
      c2o3de: 1, m2s3g: "ok", uid, state: 0,
    }, { building: b, def, playerInfo: true, catalog: true });
  }
  b.state = from === ARCH_STATE.TO_REPAIR || from === 1 ? ARCH_STATE.TO_REPAIR : ARCH_STATE.USE;
  b.total_sec = 0;
  b.finish_tick = 0;
  b.build_tick = 0;
  b.pending_from = undefined;
  b.pending_target = undefined;
  b.pending_cost = [];
  return okResult(ctx, city, now, {
    c2o3de: 1, m2s3g: "ok", uid, state: toInt(b.state, 0),
  }, { building: b, def: buildingDef(tables(ctx.config), b.id), playerInfo: true });
}

export function placementFree(city, def, posX, posY, ignore, t) {
  const sx = Math.max(1, toInt(def && def.size_x, 1));
  const sy = Math.max(1, toInt(def && def.size_y, 1));
  const x = toInt(posX, -1);
  const y = toInt(posY, -1);
  if (x < 0 || y < 0 || x >= 100 || y >= 100) return false;
  if (x + sx > 100 || y - (sy - 1) < 0) return false;
  const game = t || null;
  for (const b of city.buildings || []) {
    if (b === ignore) continue;
    const d = game ? buildingDef(game, b.id) : null;
    const bsx = Math.max(1, toInt(d && d.size_x, 1));
    const bsy = Math.max(1, toInt(d && d.size_y, 1));
    const bx = toInt(b.pos_x, 0);
    const by = toInt(b.pos_y, 0);
    const overlap = x < bx + bsx && x + sx > bx && y - (sy - 1) < by + 1 && y + 1 > by - (bsy - 1);
    if (overlap) return false;
  }
  return true;
}

export function opBuild(ctx) {
  const buildId = toInt(ctx.data.id, 0);
  const posX = toInt(ctx.data.pos_x, 0);
  const posY = toInt(ctx.data.pos_y, 0);
  const dir = toInt(ctx.data.direction, 1);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, buildId, "未进入主城", { arch: [] });
  const t = tables(ctx.config);
  const def = buildingDef(t, buildId);
  if (!def) return failWith(ctx, buildId, "建筑配置不存在", { arch: [] });
  const all = [...city.buildings, ...city.packed];
  const have = all.filter((b) => toInt(b.id, 0) === buildId).length;
  const maxCount = toInt(def.m2a3x_count, 0);
  if (maxCount > 0 && have >= maxCount) return failWith(ctx, buildId, "已达建造上限", { arch: [] });
  const need = requiredCityLev(t, def, levelRow(t, buildId, 1), 0);
  if (need > cityLevel(ctx.player)) {
    return failWith(ctx, buildId, `领地等级不足（需要${need}）`, { arch: [] });
  }
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  if (activeElsewhere(city, null, now)) return failWith(ctx, buildId, "建造队列已满", { arch: [] });
  const row = levelRow(t, buildId, 1);
  if (!row) return failWith(ctx, buildId, "建筑等级配置不存在", { arch: [] });
  if (!placementFree(city, def, posX, posY, null, t)) return failWith(ctx, buildId, "位置不可用", { arch: [] });
  const cost = costOf(row);
  if (!payCost(ctx, cost)) return failWith(ctx, buildId, "建造资源不足", { arch: [] });
  const duration = Math.max(0, toInt(row.second, 0));
  const b = {
    uid: city.nextUid++,
    id: buildId,
    level: 0,
    state: ARCH_STATE.BUILDING,
    direction: dir,
    pos_x: posX,
    pos_y: posY,
    total_sec: duration,
    finish_tick: now + duration,
    build_tick: now,
    prosperity: 0,
    output_tick: 0,
    output_stop_tick: 0,
    is_free: 0,
    heroes: [],
    pending_from: 4,
    pending_target: 1,
    pending_cost: cost,
  };
  if (duration <= 0) {
    finishWork(b, row, 1, now, initArchPrevOutput(t));
  }
  city.buildings.push(b);
  const response = {
    c2o3de: 1,
    m2s3g: "ok",
    arch: [buildingView(b, now)],
  };
  return okResult(ctx, city, now, response, {
    building: b,
    def,
    progression: duration <= 0,
    progressionKind: "build",
    playerInfo: true,
    catalog: true,
  });
}

export function opPack(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在");
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const st = effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return failWith(ctx, uid, "建筑未完工", { state: st });
  const t = tables(ctx.config);
  const def = buildingDef(t, b.id);
  if (!def) return failWith(ctx, uid, "建筑配置不存在");
  if (toInt(def.is_pack, 0) !== 1) return failWith(ctx, uid, "该建筑不可放入背包");
  if (buildingHeroes(b).some((h) => toInt(h.hero_id, 0) > 0)) return failWith(ctx, uid, "建筑内有英雄进驻", { state: st });
  const idx = city.buildings.indexOf(b);
  if (idx >= 0) city.buildings.splice(idx, 1);
  city.packed.push(b);
  return okResult(ctx, city, now, {
    c2o3de: 1, m2s3g: "ok", uid: toInt(b.uid, 0), id: toInt(b.id, 0),
  }, { building: b, def, playerInfo: true });
}

export function opUnpack(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const posX = toInt(ctx.data.pos_x, 0);
  const posY = toInt(ctx.data.pos_y, 0);
  const dir = toInt(ctx.data.direction, 1);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城", { archs: [] });
  const b = findPacked(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不在背包中", { archs: [] });
  const t = tables(ctx.config);
  const def = buildingDef(t, b.id);
  if (!def) return failWith(ctx, uid, "建筑配置不存在", { archs: [] });
  if (!placementFree(city, def, posX, posY, null, t)) return failWith(ctx, uid, "位置不可用", { archs: [] });
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const idx = city.packed.indexOf(b);
  if (idx >= 0) city.packed.splice(idx, 1);
  b.pos_x = posX;
  b.pos_y = posY;
  b.direction = dir;
  b.state = ARCH_STATE.USE;
  b.total_sec = 0;
  b.finish_tick = 0;
  b.build_tick = 0;
  if (!Array.isArray(b.heroes)) b.heroes = [];
  const row = levelRow(t, b.id, Math.max(1, toInt(b.level, 0)));
  if (row && toInt(row.produce_sec, 0) > 0 && toInt(b.output_tick, 0) <= 0) {
    b.output_tick = Math.max(1, now - initArchPrevOutput(t));
  }
  city.buildings.push(b);
  return okResult(ctx, city, now, {
    c2o3de: 1, m2s3g: "ok", archs: [buildingView(b, now)],
  }, { building: b, def, playerInfo: true });
}

export function opRepairOrMove(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城", { pos_x: 0, pos_y: 0, direction: 0 });
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在", { pos_x: 0, pos_y: 0, direction: 0 });
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  const st = effectiveState(b, now);
  const curX = toInt(b.pos_x, 0);
  const curY = toInt(b.pos_y, 0);
  const curDir = toInt(b.direction, 1);
  const hasPos = ctx.data.pos_x !== undefined || ctx.data.pos_y !== undefined;
  const posX = ctx.data.pos_x === undefined ? curX : toInt(ctx.data.pos_x, curX);
  const posY = ctx.data.pos_y === undefined ? curY : toInt(ctx.data.pos_y, curY);
  const dir = ctx.data.direction === undefined ? curDir : toInt(ctx.data.direction, curDir);
  const t = tables(ctx.config);
  const def = buildingDef(t, b.id);
  if (!def) return failWith(ctx, uid, "建筑配置不存在", { pos_x: curX, pos_y: curY, direction: curDir });

  if (st === ARCH_STATE.TO_REPAIR) {
    const target = Math.max(1, toInt(b.level, 0));
    const row = levelRow(t, b.id, target);
    if (!row) return failWith(ctx, uid, "建筑等级配置不存在", { pos_x: curX, pos_y: curY, direction: curDir });
    const need = requiredCityLev(t, def, row, uid);
    if (need > cityLevel(ctx.player)) {
      return failWith(ctx, uid, `领地等级不足（需要${need}）`, { pos_x: curX, pos_y: curY, direction: curDir });
    }
    if ((posX !== curX || posY !== curY) && !placementFree(city, def, posX, posY, b, t)) {
      return failWith(ctx, uid, "位置不可用", { pos_x: curX, pos_y: curY, direction: curDir });
    }
    const cost = costOf(row);
    if (!payCost(ctx, cost)) return failWith(ctx, uid, "修复资源不足", { pos_x: curX, pos_y: curY, direction: curDir });
    b.pos_x = posX;
    b.pos_y = posY;
    b.direction = dir;
    finishWork(b, row, target, now, initArchPrevOutput(t));
    b.level = target;
    return okResult(ctx, city, now, {
      c2o3de: 1, m2s3g: "ok", uid, pos_x: posX, pos_y: posY, direction: dir,
    }, { building: b, def, progression: true, playerInfo: true });
  }

  if (st === ARCH_STATE.USE && (posX !== curX || posY !== curY || dir !== curDir)) {
    if (toInt(def.is_move, 1) !== 1) {
      return failWith(ctx, uid, "该建筑不可移动", { pos_x: curX, pos_y: curY, direction: curDir });
    }
    if ((posX !== curX || posY !== curY) && !placementFree(city, def, posX, posY, b, t)) {
      return failWith(ctx, uid, "位置不可用", { pos_x: curX, pos_y: curY, direction: curDir });
    }
    b.pos_x = posX;
    b.pos_y = posY;
    b.direction = dir;
    return okResult(ctx, city, now, {
      c2o3de: 1, m2s3g: "ok", uid, pos_x: posX, pos_y: posY, direction: dir,
    }, { building: b, def, playerInfo: false });
  }

  return failWith(ctx, uid, "建筑当前不可修复", { pos_x: curX, pos_y: curY, direction: curDir });
}

// ---------- 只读/视图 ----------

export function opPackRead(ctx) {
  const r = ensureCityState(ctx.player);
  const city = r.city || { packed: [] };
  const groups = [];
  const index = new Map();
  for (const b of city.packed || []) {
    const id = toInt(b.id, 0);
    let g = index.get(id);
    if (!g) {
      g = { arch_id: id, uids: [] };
      index.set(id, g);
      groups.push(g);
    }
    g.uids.push({ uid: toInt(b.uid, 0) });
  }
  return { pack_archs: groups };
}

export function opCatalog(ctx) {
  const type = toInt(ctx.data.type, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  const t = tables(ctx.config);
  const archs = [];
  if (type !== 101) {
    const ids = Object.keys(t.defs).map((x) => toInt(x, 0)).sort((a, b) => a - b);
    for (const id of ids) {
      const def = t.defs[String(id)];
      if (!def || toInt(def.t2y3pe, 0) !== type) continue;
      const e = catalogEntry(city, id, def);
      archs.push(e);
    }
  }
  return { type, archs };
}

export function opMeta(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  const prosp = city ? syncCityProsperity(ctx.player, city, ctx.config) : { changed: false };
  if ((coreR && coreR.changed) || r.changed || prosp.changed) savePlayer(ctx);
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  return city ? cityMeta(ctx, city, now) : {
    settled_hero_count: 0, hero_count: heroCount(ctx.player), build_arch_count: 0, arch_count: BUILD_QUEUE_LIMIT,
  };
}

export function warehouseLimitMap(t, city) {
  // 仓库容量按每座已建造仓库(2003, level>=1)的等级从 architecture2_cfg[1] 取并求和；
  // 尚未修复任何仓库时回退到官方 store_base（避免 level=0 的 0 上限截断所有产出）。
  const map = new Map();
  const buildings = city && city.buildings ? city.buildings : [];
  let hasBuilt = false;
  for (const b of buildings) {
    if (toInt(b.id, 0) !== 2003) continue;
    const level = toInt(b.level, 0);
    if (level <= 0) continue;
    let row = null;
    for (const v of Object.values(t.warehouse)) {
      if (v && toInt(v.i2d, 0) === 2003 && toInt(v.l2e3vel, 0) === level) { row = v; break; }
    }
    if (!row) continue;
    hasBuilt = true;
    for (const g of parseGain(String(row.l2i3mit || ""))) {
      if (g.id > 0) map.set(g.id, (map.get(g.id) || 0) + Math.max(0, g.num));
    }
  }
  if (!hasBuilt) {
    const baseStr = String(t && t.accel && t.accel.store_base ? t.accel.store_base.v2a3lue || "" : "");
    for (const g of parseGain(baseStr)) {
      if (g.id > 0 && g.num > 0) map.set(g.id, Math.max(0, g.num));
    }
  }
  return map;
}

export function opWarehouse(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  const city = ensureCityState(ctx.player).city;
  if (!r) return { list: [] };
  const t = tables(ctx.config);
  const limits = warehouseLimitMap(t, city || { buildings: [] });
  const list = [];
  for (const [id, limit] of limits) {
    const name = CURRENCY_NAMES[id] || null;
    let num = 0;
    if (name) num = toInt(r.core.currency[name], 0);
    else num = bagCount(r.core, id);
    list.push({ id, num, limit });
  }
  return { list };
}

function houseRow(t, level) {
  for (const v of Object.values(t.houses)) {
    if (v && toInt(v.i2d, 0) === 2004 && toInt(v.l2e3vel, 0) === toInt(level, 0)) return v;
  }
  return null;
}

export function opHouseLimit(ctx) {
  const city = ensureCityState(ctx.player).city;
  const t = tables(ctx.config);
  let limit = 0;
  for (const b of city && city.buildings ? city.buildings : []) {
    if (toInt(b.id, 0) !== 2004) continue;
    const row = houseRow(t, toInt(b.level, 0));
    if (row) limit += Math.max(0, toInt(row.n2u3m, 0));
  }
  return { limit };
}

function workRow(t, level) {
  for (const v of Object.values(t.workCfg)) {
    if (v && toInt(v.i2d, 0) === 2010 && toInt(v.l2e3vel, 0) === toInt(level, 0)) return v;
  }
  return null;
}

export function opWorkBuilding(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  const t = tables(ctx.config);
  const b = findPlaced(city, uid);
  const now = ctx.serverNow || Math.floor(Date.now() / 1000);
  if (!b) return { uid, limit: 0, rate: 0, hero_ids: [] };
  const row = workRow(t, toInt(b.level, 0));
  const base = toInt(t.accel.work_base && t.accel.work_base.v2a3lue, 1);
  const limit = Math.max(0, base + toInt(row && row.n2u3m, 0));
  return {
    uid: toInt(b.uid, 0),
    limit,
    rate: heroBonus(buildingHeroes(b)),
    hero_ids: heroesSummary(b),
  };
}

export function outputTimestamp(row, b, now, initPrev = 0) {
  if (toInt(b.output_tick, 0) <= 0 && row && toInt(row.produce_sec, 0) > 0) {
    b.output_tick = Math.max(1, now - Math.max(0, toInt(initPrev, 0)));
  }
  return toInt(b.output_tick, 0);
}

export default {
  ARCH_STATE,
  ensureCityState,
  commitCity,
  tables,
  levelRow,
};
