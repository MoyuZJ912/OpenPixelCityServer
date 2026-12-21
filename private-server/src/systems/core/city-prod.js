// 主城建筑产出与英雄进驻（共享逻辑，不直接注册协议）。
// 产出：建筑等级配置 efficiency 为每 produce_sec 秒的产出表（多数为 60 秒）；
// produce_max_sec 为仓库累计上限；output_tick 为本次累计起点（秒）。
// 进驻：architecture_cfg[5] 的 10*buildId+pos 槽位校验 bulid_lev / city_lev，
// hero_ids 存于建筑，英雄按 base_id 全局互斥（同一英雄不能同时进驻两座建筑）。
import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  grantRewards,
  applyPlayerLevelUp,
  pushPlayerLevelUp,
  pushRewardTip,
  CURRENCY_NAMES,
  bagCount,
} from "./state.js";
import { recordProgressionEvent } from "../progression.js";
import {
  ARCH_STATE,
  effectiveState,
  tables,
  levelRow,
  buildingDef,
  buildingHeroes,
  heroesSummary,
  heroBonus,
  globalBuildBonus,
  productionEntries,
  cityLevel,
  savePlayer,
  okResult,
  failWith,
  findPlaced,
  ensureCityState,
  stationedMap,
  outputTimestamp,
  initArchPrevOutput,
  warehouseLimitMap,
} from "./city-logic.js";

function nowOf(ctx) {
  return ctx.serverNow || Math.floor(Date.now() / 1000);
}

function ensureCoreR(ctx) {
  return ensureCore(ctx.player, ctx.config);
}

// 只读协议直接返回响应对象（不是 commitCity 的 {response,save} 包装）。
function failRead(ctx, uid, msg, extra) {
  return { c2o3de: 0, m2s3g: msg, uid: toInt(uid, 0), ...(extra || {}) };
}

export function productionSnapshot(t, city, b, now) {
  const row = levelRow(t, b.id, Math.max(1, toInt(b.level, 0)));
  const entries = productionEntries(row);
  const produceSec = Math.max(0, toInt(row && row.produce_sec, 0));
  const maxSec = Math.max(0, toInt(row && row.produce_max_sec, 0));
  const heroAdd = heroBonus(buildingHeroes(b));
  const globalAdd = globalBuildBonus(t, city, now);
  const addRates = globalAdd > 0 ? [{ type: 3, add_rate: globalAdd }] : [];
  const factor = 1 + (heroAdd + globalAdd) / 10000;
  const baseTotal = entries.reduce((s, e) => s + e.num, 0);
  const nextRow = levelRow(t, b.id, Math.max(1, toInt(b.level, 0)) + 1);
  const nextEntries = productionEntries(nextRow);
  const nextTotal = nextEntries.reduce((s, e) => s + e.num, 0);
  return {
    row,
    entries,
    nextEntries,
    produceSec,
    maxSec,
    heroAdd,
    globalAdd,
    addRates,
    factor,
    baseOutput: baseTotal * 1000,
    perOutput: Math.round(baseTotal * factor * 1000),
    nextPerOutput: Math.round(nextTotal * factor * 1000),
    outputTick: outputTimestamp(row, b, now, initArchPrevOutput(t)),
  };
}

export function accumulatedProduction(t, city, b, now) {
  const snap = productionSnapshot(t, city, b, now);
  if (snap.produceSec <= 0 || snap.entries.length === 0) {
    return { snap, items: [], cycles: 0 };
  }
  const start = toInt(b.output_tick, 0);
  let elapsed = Math.max(0, now - start);
  if (snap.maxSec > 0) elapsed = Math.min(elapsed, snap.maxSec);
  const cycles = Math.floor(elapsed / snap.produceSec);
  if (cycles <= 0) return { snap, items: [], cycles: 0 };
  const items = [];
  for (const e of snap.entries) {
    const count = Math.floor(e.num * snap.factor * cycles);
    if (count > 0) items.push({ id: e.id, count });
  }
  return { snap, items, cycles };
}

export function capByWarehouse(ctx, t, city, items) {
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return items;
  const limits = warehouseLimitMap(t, city);
  if (!limits.size) return items;
  const out = [];
  for (const it of items) {
    let count = it.count;
    if (limits.has(it.id)) {
      const limit = limits.get(it.id);
      const name = CURRENCY_NAMES[it.id] || null;
      const current = name ? toInt(r.core.currency[name], 0) : bagCount(r.core, it.id);
      count = Math.min(count, Math.max(0, limit - current));
    }
    if (count > 0) out.push({ id: it.id, count });
  }
  return out;
}

export function opProductionRead(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failRead(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failRead(ctx, uid, "建筑不存在");
  const now = nowOf(ctx);
  const st = effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return failRead(ctx, uid, "建筑未完工", { state: st });
  const t = tables(ctx.config);
  const beforeTick = toInt(b.output_tick, 0);
  const snap = productionSnapshot(t, city, b, now);
  if (r.changed || beforeTick !== toInt(b.output_tick, 0)) savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    base_output: snap.baseOutput,
    per_output: snap.perOutput,
    next_per_output: snap.nextPerOutput,
    hero_ids: heroesSummary(b),
    hero_add_rate: snap.heroAdd,
    add_rates: snap.addRates,
    output_tick: toInt(b.output_tick, 0),
    prosperity: toInt(b.prosperity, 0),
    max_sec: snap.maxSec,
  };
}

export function opProductionPreview(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failRead(ctx, uid, "未进入主城", { items: [] });
  const b = findPlaced(city, uid);
  if (!b) return failRead(ctx, uid, "建筑不存在", { items: [] });
  const now = nowOf(ctx);
  const st = effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return failRead(ctx, uid, "建筑未完工", { state: st, items: [] });
  const t = tables(ctx.config);
  const beforeTick = toInt(b.output_tick, 0);
  const acc = accumulatedProduction(t, city, b, now);
  const capped = capByWarehouse(ctx, t, city, acc.items);
  if (r.changed || beforeTick !== toInt(b.output_tick, 0)) savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    items: capped.map((it) => ({ base_id: it.id, count: it.count })),
  };
}

export function opProductionCollect(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在");
  const now = nowOf(ctx);
  const st = effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return failWith(ctx, uid, "建筑未完工", { state: st });
  const coreR = ensureCoreR(ctx);
  if (!coreR) return failWith(ctx, uid, "未进入角色");
  const t = tables(ctx.config);
  const acc = accumulatedProduction(t, city, b, now);
  const capped = capByWarehouse(ctx, t, city, acc.items);
  const rewards = capped.map((it) => ({ id: it.id, num: it.count }));
  let grantedTotal = 0;
  let lvResult = null;
  if (rewards.length > 0) {
    const granted = grantRewards(coreR.core, rewards, ctx.config);
    grantedTotal = granted.reduce((s, g) => s + toInt(g.num, 0), 0);
    if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, coreR.core, ctx.config);
    }
  }
  const leveledUp = !!(lvResult && lvResult.leveledUp);
  b.output_tick = now;
  b.output_stop_tick = 0;
  const response = { c2o3de: 1, m2s3g: "ok", uid, output_tick: now };
  return okResult(ctx, city, now, response, {
    building: b,
    def: buildingDef(t, b.id),
    playerInfo: grantedTotal > 0,
    after: () => {
      if (grantedTotal > 0) {
        pushRewardTip(ctx, rewards, 1);
        try { recordProgressionEvent(ctx, 77, 1); } catch { /* ignore */ }
      }
      if (leveledUp) {
        pushPlayerLevelUp(ctx, lvResult);
        try { recordProgressionEvent(ctx, 86, toInt(ctx.player.level, 1), { mode: "max" }); } catch { /* ignore */ }
      }
    },
  });
}

export function opTransportTime(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failRead(ctx, uid, "未进入主城");
  const b = findPlaced(city, uid);
  if (!b) return failRead(ctx, uid, "建筑不存在");
  const now = nowOf(ctx);
  const t = tables(ctx.config);
  const snap = productionSnapshot(t, city, b, now);
  if (r.changed) savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    output_tick: snap.outputTick,
    max_sec: snap.maxSec,
    max_time: snap.maxSec,
  };
}

export function opMultiProduction(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failRead(ctx, uid, "未进入主城", { output_list: [], hero_ids: [] });
  const b = findPlaced(city, uid);
  if (!b) return failRead(ctx, uid, "建筑不存在", { output_list: [], hero_ids: [] });
  const now = nowOf(ctx);
  const t = tables(ctx.config);
  const snap = productionSnapshot(t, city, b, now);
  const outputList = snap.entries.map((e) => {
    const next = snap.nextEntries.find((x) => x.id === e.id);
    return {
      item_id: e.id,
      base_output: e.num * 1000,
      per_output: Math.round(e.num * snap.factor * 1000),
      next_per_output: next ? Math.round(next.num * snap.factor * 1000) : 0,
      add_rates: snap.addRates,
    };
  });
  if (r.changed) savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    output_list: outputList,
    hero_ids: heroesSummary(b),
    hero_add_rate: snap.heroAdd,
    output_tick: snap.outputTick,
    prosperity: toInt(b.prosperity, 0),
    max_sec: snap.maxSec,
  };
}

// ---------- 英雄进驻 ----------

function heroDefOf(config, baseId) {
  const h = readConfig(config, "h4e5ro_cfg");
  return (h && h["2"] && h["2"][String(toInt(baseId, 0))]) || {};
}

function parseIdCsv(raw) {
  return String(raw || "")
    .split(",")
    .map((x) => toInt(x.trim(), 0))
    .filter((x) => x > 0);
}

/**
 * 解析英雄经营/生活技能（hero_sl_skill_cfg["2"] 与 ["3"]）：
 * - 客户端 13315/13425 渲染进驻列表时查 hero_sl_skill_cfg["2"][skill_id].n2a3me
 *   和 hero_sl_skill_cfg["3"][100*skill_id+skill_lv].desc_br，不能传战斗技能 ID 或 skill_lv=0。
 */
export function heroLifeSkillInfo(config, hero, buildDef = null) {
  const baseId = toInt(hero && hero.b2a3se_id, 0);
  const star = Math.max(1, toInt(hero && hero.s2t3ar, 1));
  const def = heroDefOf(config, baseId);
  const skillIds = parseIdCsv(def.sl_skill);
  const slCfg = readConfig(config, "hero_sl_skill_cfg") || {};
  const s2 = slCfg["2"] || {};
  const s3 = slCfg["3"] || {};
  const validIds = skillIds.filter((id) => s2[String(id)]);
  const buildingLabs = new Set(parseIdCsv(buildDef && buildDef.skill_lab));
  const matched = validIds.find((id) => buildingLabs.has(id));
  const skillId = matched || validIds[0] || 1;

  let skillLv = 1;
  let produceAdd = 0;
  const maxLv = Math.max(1, toInt(s2[String(skillId)] && s2[String(skillId)].m2a3x_lev, 20));
  for (let lv = 1; lv <= maxLv; lv++) {
    const row = s3[String(100 * skillId + lv)];
    if (!row) continue;
    const reqStar = toInt(row.l2i3mit && row.l2i3mit.hero_star, 0);
    if (reqStar <= star) {
      skillLv = lv;
      produceAdd = toInt(row.a2t3tr && row.a2t3tr.produce_add, produceAdd);
    }
  }
  return {
    skillId,
    skillIds: validIds.length > 0 ? validIds : [skillId],
    skillLv,
    produceAdd,
    matched: Boolean(matched),
  };
}

export function opHeroList(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failRead(ctx, uid, "未进入主城", { heros: [] });
  const b = findPlaced(city, uid);
  if (!b) return failRead(ctx, uid, "建筑不存在", { heros: [] });
  const coreR = ensureCoreR(ctx);
  if (!coreR) return failRead(ctx, uid, "未进入角色", { heros: [] });
  const t = tables(ctx.config);
  const def = buildingDef(t, b.id);
  const map = stationedMap(city);
  const bestByBase = new Map();
  for (const h of coreR.core.heroes.list || []) {
    const baseId = toInt(h.b2a3se_id, 0);
    if (baseId <= 0) continue;
    const prev = bestByBase.get(baseId);
    if (!prev || toInt(h.s2t3ar, 1) > toInt(prev.s2t3ar, 1)) bestByBase.set(baseId, h);
  }
  const heros = [];
  for (const [baseId, h] of bestByBase) {
    const station = map.get(baseId);
    let state = 1;
    let archUid = 0;
    if (station) {
      if (station.uid === uid) state = 2;
      else { state = 3; archUid = station.uid; }
    }
    const star = Math.max(1, toInt(h.s2t3ar, 1));
    const sl = heroLifeSkillInfo(ctx.config, h, def);
    heros.push({
      hero_id: baseId,
      star,
      skill_id: sl.skillId,
      skill_lv: sl.skillLv,
      add_rate: toInt(sl.produceAdd, 0) || star * 100,
      state,
      arch_uid: archUid,
      skin_id: toInt(h.f2a3shion_id, 0),
    });
  }
  return { c2o3de: 1, m2s3g: "ok", uid, heros };
}

export function slotAllowed(t, buildId, pos, building, player) {
  const slot = t.slots[String(10 * toInt(buildId, 0) + toInt(pos, 0))];
  if (!slot) return true;
  if (toInt(slot.bulid_lev, 0) > toInt(building.level, 0)) return false;
  const cond = slot.c2o3nditions;
  if (cond && typeof cond === "object") {
    if (toInt(cond.city_lev, 0) > cityLevel(player)) return false;
  }
  return true;
}

export function opHeroSet(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, uid, "未进入主城", { heros: [] });
  const b = findPlaced(city, uid);
  if (!b) return failWith(ctx, uid, "建筑不存在", { heros: [] });
  const now = nowOf(ctx);
  const st = effectiveState(b, now);
  if (st !== ARCH_STATE.USE) return failWith(ctx, uid, "建筑未完工", { state: st, heros: [] });
  const t = tables(ctx.config);
  const def = buildingDef(t, b.id);
  const maxStationed = Math.max(0, toInt(def && def.max_stationed, 0));
  if (maxStationed <= 0) return failWith(ctx, uid, "该建筑不能进驻英雄", { heros: [] });
  const coreR = ensureCoreR(ctx);
  if (!coreR) return failWith(ctx, uid, "未进入角色", { heros: [] });
  const heroByBase = new Map();
  for (const h of coreR.core.heroes.list || []) {
    const id = toInt(h.b2a3se_id, 0);
    if (id <= 0) continue;
    const prev = heroByBase.get(id);
    if (!prev || toInt(h.s2t3ar, 1) > toInt(prev.s2t3ar, 1)) heroByBase.set(id, h);
  }
  const req = Array.isArray(ctx.data.heros) ? ctx.data.heros : [];
  const entries = [];
  const seenHero = new Set();
  const seenPos = new Set();
  const map = stationedMap(city);
  for (const item of req) {
    const heroId = toInt(item && item.hero_id, 0);
    const pos = toInt(item && item.pos, 0);
    if (heroId <= 0) continue;
    if (pos < 1 || pos > maxStationed) return failWith(ctx, uid, "英雄槽位不合法", { heros: [] });
    if (seenHero.has(heroId)) return failWith(ctx, uid, "英雄重复上阵", { heros: [] });
    if (seenPos.has(pos)) return failWith(ctx, uid, "槽位重复上阵", { heros: [] });
    const hero = heroByBase.get(heroId);
    if (!hero) return failWith(ctx, uid, "英雄不存在", { heros: [] });
    if (!slotAllowed(t, b.id, pos, b, ctx.player)) return failWith(ctx, uid, "英雄槽位未解锁", { heros: [] });
    const station = map.get(heroId);
    if (station && station.uid !== uid) return failWith(ctx, uid, "英雄已进驻其他建筑", { heros: [] });
    seenHero.add(heroId);
    seenPos.add(pos);
    entries.push({
      pos,
      hero_id: heroId,
      star: Math.max(1, toInt(hero.s2t3ar, 1)),
      red: 0,
      skin_id: toInt(hero.f2a3shion_id, 0),
    });
  }
  const prevHeroCount = buildingHeroes(b).filter((h) => toInt(h.hero_id, 0) > 0).length;
  b.heroes = entries;
  const response = {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    hero_add_rate: heroBonus(entries),
    heros: entries.map((e) => ({ hero_id: e.hero_id, pos: e.pos, star: e.star })),
    prosperity: toInt(b.prosperity, 0),
  };
  return okResult(ctx, city, now, response, {
    building: b,
    def,
    after: () => {
      if (entries.length > prevHeroCount) {
        try { recordProgressionEvent(ctx, 79, entries.length - prevHeroCount); } catch { /* ignore */ }
      }
    },
  });
}

export function opHeroRemove(ctx) {
  const heroId = toInt(ctx.data.hero_id, 0);
  if (heroId <= 0) return failWith(ctx, heroId, "英雄不存在", { hero_id: heroId });
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city) return failWith(ctx, heroId, "未进入主城", { hero_id: heroId });
  const now = nowOf(ctx);
  let removedFrom = 0;
  let removedBuilding = null;
  let removed = false;
  for (const b of [...(city.buildings || []), ...(city.packed || [])]) {
    const list = buildingHeroes(b);
    const next = list.filter((h) => toInt(h.hero_id, 0) !== heroId);
    if (next.length !== list.length) {
      b.heroes = next;
      removed = true;
      removedFrom = toInt(b.uid, 0);
      if (city.buildings.includes(b)) removedBuilding = b;
    }
  }
  if (!removed) return failWith(ctx, heroId, "英雄未进驻", { hero_id: heroId });
  const response = { c2o3de: 1, m2s3g: "ok", uid: removedFrom, hero_id: heroId };
  return okResult(ctx, city, now, response, { building: removedBuilding || undefined, playerInfo: false });
}

export default {
  productionSnapshot,
  accumulatedProduction,
};
