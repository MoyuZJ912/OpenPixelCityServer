// systems/core · 英雄列表/升级/升星/装备
import {
  ensureCore, toInt, fromInt64, heroPower, heroMaxStar, itemConfig, itemClass, findBagItem,
  removeBagItem, addBagItem, parseGain, consumeRewards, addCurrency, getCurrency,
  readConfig, nowSec,
} from "./state.js";
import { playerInfo } from "./player.js";
import { syncGuideTriggers } from "../guide-engine.js";
import { captureBag, pushBagDiff, baseIdsOf } from "../economy/recruit-common.js";

function need(ctx) {
  if (!ctx.player) return null;
  return ensureCore(ctx.player, ctx.config);
}

function save(ctx, changed) {
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  }
}

function wireEquipList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((eq) => {
    const attrs = Array.isArray(eq.e2x3attr) ? eq.e2x3attr.map((a) => ({ k: toInt(a?.k, 0), v: toInt(a?.v, 0) })) : [];
    const lv = toInt(eq.p2o3s_level, 0);
    if (lv > 0 && !attrs.some((a) => a.k === 2)) {
      attrs.push({ k: 2, v: lv });
    }
    return {
      i2d: toInt(eq.i2d, 0),
      b2a3se_id: toInt(eq.b2a3se_id, 0),
      p2o3s: toInt(eq.p2o3s, 0),
      e2x3attr: attrs,
    };
  });
}

function heroView(hero, config) {
  const calcFc = heroPower(hero, config);
  const storedFc = fromInt64(hero.f2c, 0);
  return {
    i2d: toInt(hero.i2d, 0),
    b2a3se_id: toInt(hero.b2a3se_id, 0),
    s2t3age: toInt(hero.s2t3age, 0),
    l2e3vel: toInt(hero.l2e3vel, 1),
    c2o3lor: toInt(hero.c2o3lor, 3),
    c2a3reer: toInt(hero.c2a3reer, 1),
    r2e3alm: toInt(hero.r2e3alm, 1),
    s2t3ar: toInt(hero.s2t3ar, 1),
    f2c: Math.max(storedFc, calcFc),
    l2o3ck: toInt(hero.l2o3ck, 0),
    f2i3eld_list: Array.isArray(hero.f2i3eld_list) ? hero.f2i3eld_list : [],
    a2t3tr_list: Array.isArray(hero.a2t3tr_list) ? hero.a2t3tr_list : [],
    r2a3nk: toInt(hero.r2a3nk, 0),
    f2a3shion_id: toInt(hero.f2a3shion_id, 0),
    r2u3ne_list: Array.isArray(hero.r2u3ne_list) ? hero.r2u3ne_list : [],
    d2r3agon_soul_status: toInt(hero.d2r3agon_soul_status, 0),
    e2q3uip_list: wireEquipList(hero.e2q3uip_list),
    d2r3agon_equip_list: Array.isArray(hero.d2r3agon_equip_list) ? hero.d2r3agon_equip_list : [],
    j2x3_list: Array.isArray(hero.j2x3_list) ? hero.j2x3_list : [],
    a2w3aken: Array.isArray(hero.a2w3aken) ? hero.a2w3aken : [],
    l2i3nk_id: toInt(hero.l2i3nk_id, 0),
    l2i3nk_weapon: toInt(hero.l2i3nk_weapon, 0),
    g2e3ar_list: Array.isArray(hero.g2e3ar_list) ? hero.g2e3ar_list : [],
    e2x3tra_attr: Array.isArray(hero.e2x3tra_attr) ? hero.e2x3tra_attr : [],
    y2h3_active: toInt(hero.y2h3_active, 0),
    y2h3_level: toInt(hero.y2h3_level, 0),
    y2h3_level_status: 0,
    y2h3_star: toInt(hero.y2h3_star, 0),
    y2h3_star_status: 0,
  };
}

function findHero(core, id) {
  return core.heroes.list.find((h) => toInt(h.i2d, 0) === toInt(id, 0)) || null;
}

function maxExpForLevel(level, config) {
  const table = readConfig(config, "e4x5p_cfg");
  const row = table && table["1"] && table["1"][String(level)];
  return row ? toInt(row.e2x3p, 0) : Math.max(100, level * 100);
}

function heroLevelCostRow(hero, level, config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["3"];
  if (!tbl || typeof tbl !== "object") return null;
  const career = Math.max(1, toInt(hero && hero.c2a3reer, 1));
  return tbl[String(career * 10000 + level)] || tbl[String(10000 + level)] || null;
}

function heroLevelUpCosts(hero, level, config) {
  const row = heroLevelCostRow(hero, level, config);
  if (row) return parseGain(String(row.l2o3ss || ""));
  // 仅当 h4e5ro_cfg[3] 缺失时回退到旧逻辑，避免测试环境缺表崩溃。
  const exp = maxExpForLevel(level, config);
  return exp > 0 ? [{ id: 3, num: exp }] : [];
}

function heroMaxLevel(config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["3"];
  if (!tbl || typeof tbl !== "object") return 1000;
  let max = 1000;
  for (const row of Object.values(tbl)) {
    const lv = toInt(row && row.l2e3v, 0);
    if (lv > max) max = lv;
  }
  return max;
}

function pushHeroUpdate(ctx, heroes, flag = 2) {
  if (!ctx || typeof ctx.send !== "function") return;
  const list = (Array.isArray(heroes) ? heroes : [heroes]).filter(Boolean);
  if (!list.length) return;
  try {
    ctx.send(12002, {
      f2l3ag: flag,
      l2i3st: list.map((h) => heroView(h, ctx.config)),
    });
  } catch {
    // 推送失败不影响主流程
  }
}

function pushPlayerInfo(ctx) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const info = playerInfo(ctx);
    if (info) ctx.send(11101, info);
  } catch {
    // 推送失败不影响主流程
  }
}

function initHeroGridCount(config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["1"];
  if (tbl && typeof tbl === "object") {
    for (const row of Object.values(tbl)) {
      if (row && row.k2e3y === "init_gird_count") {
        const val = toInt(row.v2a3l, 0);
        if (val > 0) return val;
      }
    }
  }
  return 300;
}

// 12000 英雄列表
export function heroList(ctx) {
  const r = need(ctx);
  if (!r) return null;
  if (r.changed) save(ctx, r.changed);
  const list = r.core.heroes.list.map((h) => heroView(h, ctx.config));
  const ext = ctx.player && ctx.player.state && ctx.player.state.heroExt;
  const initGrid = initHeroGridCount(ctx.config);
  const storedGrid = ext && typeof ext === "object" ? toInt(ext.heroGridCount, 0) : 0;
  const gridCount = Math.max(initGrid, storedGrid);
  const addedCount = ext && typeof ext === "object" ? Math.max(0, toInt(ext.gridExpands, 0)) : 0;
  const trialList = ext && Array.isArray(ext.trials) ? ext.trials : [];
  return { l2i3st: list, g2i3rd_count: gridCount, a2d3d_count: addedCount, trial_list: trialList };
}

// 12001 单个英雄
export function heroDetail(ctx) {
  const r = need(ctx);
  if (!r) return null;
  if (r.changed) save(ctx, r.changed);
  const hero = findHero(r.core, ctx.data.i2d);
  if (!hero) return null;
  return heroView(hero, ctx.config);
}

// 12003 英雄升级（按 h4e5ro_cfg[3] 消耗 h2e3ro_exp=3 与 c2o3in=2，c2o3unt = 升几级）
export function heroLevelUp(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2d: 0 };
  const { core } = r;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) };
  let levels = toInt(ctx.data.c2o3unt, 1);
  if (levels <= 0) levels = 1;
  const maxLev = heroMaxLevel(ctx.config);
  levels = Math.min(levels, maxLev);
  let gained = 0;
  let lastFail = "英雄经验或金币不足";
  for (let i = 0; i < levels; i++) {
    const curLev = toInt(hero.l2e3vel, 1);
    if (curLev >= maxLev) {
      lastFail = "英雄已达最高等级";
      break;
    }
    const costs = heroLevelUpCosts(hero, curLev, ctx.config);
    if (costs.length === 0) break;
    if (!consumeCheckOnly(core, costs)) {
      lastFail = "英雄经验或金币不足";
      break;
    }
    consumeRewards(core, costs, ctx.config);
    hero.l2e3vel = curLev + 1;
    gained++;
  }
  if (gained <= 0) return { c2o3de: 0, m2s3g: lastFail, i2d: toInt(hero.i2d, 0) };
  hero.f2c = heroPower(hero, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, hero, 2);
  pushPlayerInfo(ctx);
  try { syncGuideTriggers(ctx); } catch { /* ignore */ }
  return { c2o3de: 1, m2s3g: "升级成功", i2d: toInt(hero.i2d, 0) };
}

function starCostId(entry) {
  return toInt(entry && typeof entry === "object" ? entry.c2o3st_id : entry, 0);
}

// 12012 英雄升星（s2t3ar_list:[{i2d,u2p3_star,c2o3st_ids}]）
// 客户端 c2o3st_ids 为狗粮英雄实例 i2d；需去重、禁吃本体、卸回装备与符文并推送 12002 删除。
export function heroStarUp(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2t3em_gain: [], h2e3ro_ids: [] };
  const { core } = r;
  const list = Array.isArray(ctx.data.s2t3ar_list) ? ctx.data.s2t3ar_list : [];
  if (list.length === 0) return { c2o3de: 0, m2s3g: "缺少英雄", i2t3em_gain: [], h2e3ro_ids: [] };
  const allTargetIds = new Set();
  const fodderIds = new Set();
  const returnedBagIds = [];
  for (const row of list) {
    const hero = findHero(core, row.i2d);
    if (!hero) return { c2o3de: 0, m2s3g: "英雄不存在", i2t3em_gain: [], h2e3ro_ids: [] };
    const hid = toInt(hero.i2d, 0);
    if (allTargetIds.has(hid)) return { c2o3de: 0, m2s3g: "目标英雄重复", i2t3em_gain: [], h2e3ro_ids: [] };
    allTargetIds.add(hid);
    const up = toInt(row.u2p3_star, 0);
    if (up <= 0) return { c2o3de: 0, m2s3g: "星级参数错误", i2t3em_gain: [], h2e3ro_ids: [] };
    if (toInt(hero.s2t3ar, 1) + up > heroMaxStar(hero, ctx.config)) {
      return { c2o3de: 0, m2s3g: "星级已达上限", i2t3em_gain: [], h2e3ro_ids: [] };
    }
    const costs = Array.isArray(row.c2o3st_ids) ? row.c2o3st_ids : [];
    for (const entry of costs) {
      const fid = starCostId(entry);
      if (fid <= 0) return { c2o3de: 0, m2s3g: "升星材料无效", i2t3em_gain: [], h2e3ro_ids: [] };
      if (allTargetIds.has(fid) || fid === hid) return { c2o3de: 0, m2s3g: "不能消耗升星目标自身", i2t3em_gain: [], h2e3ro_ids: [] };
      if (fodderIds.has(fid)) return { c2o3de: 0, m2s3g: "升星狗粮重复", i2t3em_gain: [], h2e3ro_ids: [] };
      const fHero = findHero(core, fid);
      if (!fHero) return { c2o3de: 0, m2s3g: "升星材料不足", i2t3em_gain: [], h2e3ro_ids: [] };
      fodderIds.add(fid);
    }
  }
  for (const tid of allTargetIds) {
    if (fodderIds.has(tid)) return { c2o3de: 0, m2s3g: "不能同时升级并消耗同一英雄", i2t3em_gain: [], h2e3ro_ids: [] };
  }
  // 先退回狗粮英雄的装备与符文
  const beforeBag = captureBag(core, []);
  const deletedList = [];
  for (const fid of fodderIds) {
    const idx = core.heroes.list.findIndex((h) => toInt(h.i2d, 0) === fid);
    if (idx < 0) continue;
    const fHero = core.heroes.list[idx];
    for (const eq of fHero.e2q3uip_list || []) {
      const bid = toInt(eq?.b2a3se_id, 0);
      if (bid > 0) {
        addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(eq.e2x3attr) ? eq.e2x3attr : [] });
        returnedBagIds.push(bid);
      }
    }
    for (const rn of fHero.r2u3ne_list || []) {
      const bid = toInt(rn?.b2a3se_id, 0);
      if (bid > 0) {
        addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(rn.e2x3attr) ? rn.e2x3attr : [] });
        returnedBagIds.push(bid);
      }
    }
    core.heroes.list.splice(idx, 1);
    deletedList.push({ i2d: fid });
  }
  const heroIds = [];
  const updated = [];
  for (const row of list) {
    const hero = findHero(core, row.i2d);
    const up = toInt(row.u2p3_star, 0);
    hero.s2t3ar = toInt(hero.s2t3ar, 1) + up;
    hero.f2c = heroPower(hero, ctx.config);
    heroIds.push({ h2e3ro_id: toInt(hero.i2d, 0) });
    updated.push(hero);
  }
  save(ctx, true);
  if (deletedList.length && typeof ctx.send === "function") {
    try { ctx.send(12002, { f2l3ag: 0, l2i3st: deletedList }); } catch { /* ignore */ }
  }
  pushHeroUpdate(ctx, updated, 2);
  if (returnedBagIds.length) pushBagDiff(ctx, beforeBag, returnedBagIds);
  pushPlayerInfo(ctx);
  return { c2o3de: 1, m2s3g: "升星成功", i2t3em_gain: [], h2e3ro_ids: heroIds };
}

function consumeCheckOnly(core, rewards) {
  for (const rw of rewards) {
    if (rw.id <= 0 || rw.num <= 0) continue;
    // 货币 id 1..40
    if (rw.id >= 1 && rw.id <= 40) {
      const names = {
        1: "g2o3ld", 2: "c2o3in", 3: "h2e3ro_exp", 4: "e2x3p", 5: "t2r3avel_value", 6: "h2e3ro_chip",
        7: "v2i3gour", 8: "p2u3b_score", 9: "f2a3me_exp", 10: "d2o3nate", 11: "j2a3de",
        14: "s2t3ar_coin", 15: "w2a3r_gain", 16: "s2t3rategy", 17: "s2i3lk_bag", 18: "s2t3age_silver",
        19: "s2t3age_gold", 20: "s2t3age_diamond", 21: "r2e3d_cliff", 22: "p2a3nacea",
        23: "g2u3ild_race_coin", 24: "b2e3ast_soul", 25: "g2e3ar_crystal", 26: "z2h3uan_book_coin",
        27: "a2r3ena_guard_coin", 28: "l2o3ver_coin", 29: "c2o3llection_coin", 30: "o2b3_coin",
        31: "s2u3n_coin", 32: "u2n3ion_coin", 34: "wood", 35: "prosperity", 36: "city_exp",
        37: "arena_guard_coin2", 38: "holy_land_coin", 39: "slg_top_count", 40: "dice_coin",
      };
      const name = names[rw.id];
      if (name && getCurrency(core, name) < rw.num) return false;
      continue;
    }
    let total = 0;
    for (const it of core.bag.items) if (toInt(it.b2a3se_id, 0) === rw.id) total += toInt(it.n2u3m, 0);
    if (total < rw.num) return false;
  }
  return true;
}

function equipEntry(hero, pos) {
  const list = Array.isArray(hero.e2q3uip_list) ? hero.e2q3uip_list : (hero.e2q3uip_list = []);
  return list.find((e) => toInt(e.p2o3s, 0) === toInt(pos, 0)) || null;
}

// 12031 装备升级（c1tos2: {h2e3ro_id, p2o3s, t2y3pe}，兼容旧测试字段名）
export function equipLevelUp(ctx) {
  const r = need(ctx);
  if (!r) return { h2e3ro_id: 0, p2o3s: 0, l2e3vel: 0, r2e3s: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const heroId = toInt(ctx.data.h2e3ro_id ?? ctx.data.hero_id, 0);
  const pos = toInt(ctx.data.p2o3s ?? ctx.data.pos, 0);
  const hero = findHero(core, heroId);
  if (!hero) return { h2e3ro_id: heroId, p2o3s: pos, l2e3vel: 0, r2e3s: 0, m2s3g: "英雄不存在" };
  const eq = equipEntry(hero, pos);
  if (!eq) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, l2e3vel: 0, r2e3s: 0, m2s3g: "该位置未穿戴装备" };
  const curLevel = toInt(eq.p2o3s_level, 1);
  const cfg = readConfig(ctx.config, "h4e5ro_equip_cfg");
  const maxLev = cfg && cfg["1"] ? Math.max(...Object.values(cfg["1"]).filter((x) => x && x.k2e3y === "max_lev").map((x) => toInt(x.v2a3l, 1000)), 1000) : 1000;
  if (curLevel >= maxLev) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, l2e3vel: curLevel, r2e3s: 0, m2s3g: "装备等级已满" };
  const ruleId = toInt(cfg && cfg["2"] && cfg["2"][String(pos)] && cfg["2"][String(pos)].r2u3le_id, 0);
  let costStr = "";
  if (cfg && cfg["3"]) {
    const rows = Object.values(cfg["3"]);
    const hit = (ruleId > 0 && rows.find((x) => x && toInt(x.r2u3le_id, 0) === ruleId && toInt(x.l2e3vel, -1) === curLevel))
      || rows.find((x) => x && toInt(x.l2e3vel, -1) === curLevel);
    if (hit) costStr = String(hit.c2o3st || "");
  }
  const costs = parseGain(costStr);
  const affected = costs.map((c) => toInt(c.id, 0)).filter((id) => id > 0);
  const before = captureBag(core, affected);
  if (costs.length && !consumeRewards(core, costs, ctx.config)) {
    return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, l2e3vel: curLevel, r2e3s: 0, m2s3g: "装备升级材料不足" };
  }
  eq.p2o3s_level = curLevel + 1;
  if (!Array.isArray(eq.e2x3attr)) eq.e2x3attr = [];
  const lvAttr = eq.e2x3attr.find((a) => toInt(a?.k, 0) === 2);
  if (lvAttr) lvAttr.v = eq.p2o3s_level;
  else eq.e2x3attr.push({ k: 2, v: eq.p2o3s_level });
  hero.f2c = heroPower(hero, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, hero, 2);
  pushPlayerInfo(ctx);
  if (affected.length) pushBagDiff(ctx, before, affected);
  return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, l2e3vel: eq.p2o3s_level, r2e3s: 1, m2s3g: "升级成功" };
}

function equipPosForItem(itemBase, config, requestedPos) {
  const cfg = itemConfig(config, itemBase);
  if (cfg && toInt(cfg.c2l3ass, 0) === 33 || (cfg && toInt(cfg.c2l3ass, 0) === 34)) {
    const sub = toInt(cfg.s2u3bclass, 0);
    if (sub > 0) return sub;
  }
  return toInt(requestedPos, 0);
}

function kindIsEquipment(base, config) {
  const cls = itemClass(config, base);
  return cls === 5 || cls === 33 || cls === 34;
}

// 12032 穿戴装备（c1tos2: {h2e3ro_id, p2o3s, i2t3em_id}，兼容旧测试字段名）
export function equipItem(ctx) {
  const r = need(ctx);
  if (!r) return { h2e3ro_id: 0, p2o3s: 0, i2t3em_id: 0, r2e3s: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const heroId = toInt(ctx.data.h2e3ro_id ?? ctx.data.hero_id, 0);
  const reqPos = toInt(ctx.data.p2o3s ?? ctx.data.pos, 0);
  const hero = findHero(core, heroId);
  const uid = toInt(ctx.data.i2t3em_id, 0);
  if (!hero) return { h2e3ro_id: heroId, p2o3s: reqPos, i2t3em_id: uid, r2e3s: 0, m2s3g: "英雄不存在" };
  const item = findBagItem(core, uid);
  if (!item) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: reqPos, i2t3em_id: uid, r2e3s: 0, m2s3g: "装备不存在" };
  const base = toInt(item.b2a3se_id, 0);
  if (!kindIsEquipment(base, ctx.config)) {
    return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: reqPos, i2t3em_id: uid, r2e3s: 0, m2s3g: "该物品不是装备" };
  }
  if (toInt(item.n2u3m, 0) < 1) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: reqPos, i2t3em_id: uid, r2e3s: 0, m2s3g: "装备数量不足" };
  const pos = equipPosForItem(base, ctx.config, reqPos);
  if (pos <= 0) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: 0, i2t3em_id: uid, r2e3s: 0, m2s3g: "装备部位错误" };
  const list = Array.isArray(hero.e2q3uip_list) ? hero.e2q3uip_list : (hero.e2q3uip_list = []);
  const oldIdx = list.findIndex((e) => toInt(e.p2o3s, 0) === pos);
  const affected = [base];
  if (oldIdx >= 0) affected.push(toInt(list[oldIdx].b2a3se_id, 0));
  const before = captureBag(core, affected);
  if (oldIdx >= 0) {
    const old = list[oldIdx];
    addBagItem(core, toInt(old.b2a3se_id, 0), 1, ctx.config, { forceNew: true, allowOverflow: true });
    list.splice(oldIdx, 1);
  }
  removeBagItem(core, uid, 1);
  list.push({ i2d: uid, b2a3se_id: base, p2o3s: pos, e2x3attr: [], p2o3s_level: 1 });
  hero.f2c = heroPower(hero, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, hero, 2);
  pushBagDiff(ctx, before, affected);
  return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, i2t3em_id: uid, r2e3s: 1, m2s3g: "穿戴成功" };
}

// 12033 卸下装备（c1tos2: {h2e3ro_id, p2o3s}，p2o3s=0 表示一键卸下全部部位）
export function unequipItem(ctx) {
  const r = need(ctx);
  if (!r) return { h2e3ro_id: 0, p2o3s: 0, r2e3s: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const heroId = toInt(ctx.data.h2e3ro_id ?? ctx.data.hero_id, 0);
  const pos = toInt(ctx.data.p2o3s ?? ctx.data.pos, 0);
  const hero = findHero(core, heroId);
  if (!hero) return { h2e3ro_id: heroId, p2o3s: pos, r2e3s: 0, m2s3g: "英雄不存在" };
  const list = Array.isArray(hero.e2q3uip_list) ? hero.e2q3uip_list : (hero.e2q3uip_list = []);
  if (pos === 0) {
    if (list.length === 0) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: 0, r2e3s: 0, m2s3g: "没有可卸下的装备" };
    const bases = list.map((e) => toInt(e.b2a3se_id, 0)).filter((b) => b > 0);
    const before = captureBag(core, bases);
    for (const eq of list.splice(0, list.length)) {
      const base = toInt(eq.b2a3se_id, 0);
      if (base > 0) addBagItem(core, base, 1, ctx.config, { forceNew: true, allowOverflow: true });
    }
    hero.f2c = heroPower(hero, ctx.config);
    save(ctx, true);
    pushHeroUpdate(ctx, hero, 2);
    pushBagDiff(ctx, before, bases);
    return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: 0, r2e3s: 1, m2s3g: "一键卸下成功" };
  }
  const idx = list.findIndex((e) => toInt(e.p2o3s, 0) === pos);
  if (idx < 0) return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, r2e3s: 0, m2s3g: "该位置没有装备" };
  const eq = list[idx];
  const base = toInt(eq.b2a3se_id, 0);
  const before = captureBag(core, [base]);
  list.splice(idx, 1);
  addBagItem(core, base, 1, ctx.config, { forceNew: true, allowOverflow: true });
  hero.f2c = heroPower(hero, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, hero, 2);
  pushBagDiff(ctx, before, [base]);
  return { h2e3ro_id: toInt(hero.i2d, 0), p2o3s: pos, r2e3s: 1, m2s3g: "卸下成功" };
}

// 12039 两个英雄同部位交换装备
export function swapEquip(ctx) {
  const r = need(ctx);
  if (!r) return { w2e3ar_hero_id: 0, r2o3b_hero_id: 0, p2o3s: 0, r2e3s: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const a = findHero(core, ctx.data.w2e3ar_hero_id);
  const b = findHero(core, ctx.data.r2o3b_hero_id);
  const pos = toInt(ctx.data.p2o3s, 0);
  if (!a || !b || !pos) return { w2e3ar_hero_id: toInt(ctx.data.w2e3ar_hero_id, 0), r2o3b_hero_id: toInt(ctx.data.r2o3b_hero_id, 0), p2o3s: pos, r2e3s: 0, m2s3g: "参数错误" };
  const la = Array.isArray(a.e2q3uip_list) ? a.e2q3uip_list : (a.e2q3uip_list = []);
  const lb = Array.isArray(b.e2q3uip_list) ? b.e2q3uip_list : (b.e2q3uip_list = []);
  const ia = la.findIndex((e) => toInt(e.p2o3s, 0) === pos);
  const ib = lb.findIndex((e) => toInt(e.p2o3s, 0) === pos);
  const ea = ia >= 0 ? la.splice(ia, 1)[0] : null;
  const eb = ib >= 0 ? lb.splice(ib, 1)[0] : null;
  if (ea) { ea.p2o3s = pos; lb.push(ea); }
  if (eb) { eb.p2o3s = pos; la.push(eb); }
  a.f2c = heroPower(a, ctx.config);
  b.f2c = heroPower(b, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, [a, b], 2);
  return { w2e3ar_hero_id: toInt(a.i2d, 0), r2o3b_hero_id: toInt(b.i2d, 0), p2o3s: pos, r2e3s: 1, m2s3g: "交换成功" };
}

// 12040 批量穿装备（c1tos2: {h2e3ro_id, p2o3s_list:[{p2o3s, i2t3em_id}]}，兼容旧测试字段名）
export function equipBatch(ctx) {
  const r = need(ctx);
  if (!r) return { h2e3ro_id: 0, r2e3s: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const heroId = toInt(ctx.data.h2e3ro_id ?? ctx.data.hero_id, 0);
  const hero = findHero(core, heroId);
  if (!hero) return { h2e3ro_id: heroId, r2e3s: 0, m2s3g: "英雄不存在" };
  const rawList = ctx.data.p2o3s_list ?? ctx.data.pos_list;
  const list = Array.isArray(rawList) ? rawList : [];
  if (list.length === 0) return { h2e3ro_id: toInt(hero.i2d, 0), r2e3s: 0, m2s3g: "缺少装备" };
  const prepared = [];
  const seenItemUids = new Set();
  const seenPositions = new Set();
  for (const row of list) {
    const uid = toInt(row && row.i2t3em_id, 0);
    if (uid <= 0 || seenItemUids.has(uid)) {
      return { h2e3ro_id: toInt(hero.i2d, 0), r2e3s: 0, m2s3g: "装备重复或无效" };
    }
    const item = findBagItem(core, uid);
    if (!item || !kindIsEquipment(toInt(item.b2a3se_id, 0), ctx.config)) {
      return { h2e3ro_id: toInt(hero.i2d, 0), r2e3s: 0, m2s3g: "存在无效装备" };
    }
    const base = toInt(item.b2a3se_id, 0);
    const pos = equipPosForItem(base, ctx.config, row.p2o3s ?? row.pos);
    if (pos <= 0 || seenPositions.has(pos)) return { h2e3ro_id: toInt(hero.i2d, 0), r2e3s: 0, m2s3g: "装备部位错误或重复" };
    seenItemUids.add(uid);
    seenPositions.add(pos);
    prepared.push({ pos, item });
  }
  const equips = Array.isArray(hero.e2q3uip_list) ? hero.e2q3uip_list : (hero.e2q3uip_list = []);
  const affected = [];
  for (const { pos, item } of prepared) {
    affected.push(toInt(item.b2a3se_id, 0));
    const old = equips.find((e) => toInt(e.p2o3s, 0) === pos);
    if (old) affected.push(toInt(old.b2a3se_id, 0));
  }
  const before = captureBag(core, affected);
  for (const { pos, item } of prepared) {
    const base = toInt(item.b2a3se_id, 0);
    const oldIdx = equips.findIndex((e) => toInt(e.p2o3s, 0) === pos);
    if (oldIdx >= 0) {
      const old = equips[oldIdx];
      addBagItem(core, toInt(old.b2a3se_id, 0), 1, ctx.config, { forceNew: true, allowOverflow: true });
      equips.splice(oldIdx, 1);
    }
    removeBagItem(core, item.i2d, 1);
    equips.push({ i2d: toInt(item.i2d, 0), b2a3se_id: base, p2o3s: pos, e2x3attr: [], p2o3s_level: 1 });
  }
  hero.f2c = heroPower(hero, ctx.config);
  save(ctx, true);
  pushHeroUpdate(ctx, hero, 2);
  pushBagDiff(ctx, before, affected);
  return { h2e3ro_id: toInt(hero.i2d, 0), r2e3s: 1, m2s3g: "穿戴成功" };
}

export const HERO_HANDLERS = [
  { id: 12000, fn: heroList, status: "implemented", path: "systems/core/hero.js", note: "英雄列表（真实 state.core.heroes）" },
  { id: 12001, fn: heroDetail, status: "implemented", path: "systems/core/hero.js", note: "单个英雄详情" },
  { id: 12003, fn: heroLevelUp, status: "implemented", path: "systems/core/hero.js", note: "按 h4e5ro_cfg[3] 消耗 h2e3ro_exp/c2o3in 升级英雄，推 12002/11101 并刷新引导" },
  { id: 12012, fn: heroStarUp, status: "partial", path: "systems/core/hero.js", note: "英雄升星；按客户端 c2o3st_ids({c2o3st_id}) 扣材料并推 12002/11101/背包变化，c2o3st_ids 为空时未按星数表强制扣费" },
  { id: 12031, fn: equipLevelUp, status: "implemented", path: "systems/core/hero.js", note: "装备升级（兼容 h2e3ro_id/p2o3s），按 r2u3le_id 查 h4e5ro_equip_cfg[3] 并推 12002/11101/背包变化" },
  { id: 12032, fn: equipItem, status: "implemented", path: "systems/core/hero.js", note: "穿戴装备（兼容 h2e3ro_id/p2o3s），推 12002/背包变化" },
  { id: 12033, fn: unequipItem, status: "implemented", path: "systems/core/hero.js", note: "卸下装备（兼容 h2e3ro_id/p2o3s），推 12002/背包变化" },
  { id: 12039, fn: swapEquip, status: "implemented", path: "systems/core/hero.js", note: "两个英雄同部位交换装备，推 12002" },
  { id: 12040, fn: equipBatch, status: "implemented", path: "systems/core/hero.js", note: "批量穿戴装备（兼容 h2e3ro_id/p2o3s_list），推 12002/背包变化" },
];
