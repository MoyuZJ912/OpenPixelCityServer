// Shared helpers for systems/core-ext/hero-ext*.
// Strictly reuses core/state.js and ext-helpers.js without modifying core files.
import {
  ensureCore,
  toInt,
  toStr,
  heroPower,
  heroMaxStar,
  parseGain,
  grantRewards,
  consumeRewards,
  readConfig,
  bagCount,
  getCurrency,
  addCurrency,
  addBagItem,
  findBagItem,
  removeBagItem,
  itemConfig,
  itemClass,
  nowSec,
  todayKey,
  CURRENCY_NAMES,
} from "../core/state.js";
import { fillReply, toInt64Str } from "../ext-helpers.js";

export const HERO_EXT_PATH = "systems/core-ext/hero-ext.js";

export const PURE_PUSH_IDS = Object.freeze([12002, 12006, 12007, 12011, 12093, 12200]);

export function parseBracketGoods(input) {
  if (!input) return [];
  if (typeof input === "string") return parseGain(input);
  if (Array.isArray(input)) {
    const out = [];
    for (const row of input) {
      if (!row || typeof row !== "object") continue;
      const id = toInt(row.b2a3se_id ?? row.i2t3em_id ?? row.id ?? 0, 0);
      const num = toInt(row.n2u3m ?? row.num ?? 0, 0);
      if (id > 0 && num > 0) out.push({ id, num });
    }
    return out;
  }
  return [];
}

export function canAfford(core, rewards) {
  const totals = new Map();
  for (const rw of rewards || []) {
    const id = toInt(rw && rw.id, 0);
    const num = toInt(rw && rw.num, 0);
    if (id <= 0 || num <= 0) continue;
    totals.set(id, (totals.get(id) || 0) + num);
  }
  for (const [id, need] of totals.entries()) {
    if (CURRENCY_NAMES[id]) {
      if (getCurrency(core, CURRENCY_NAMES[id]) < need) return false;
    } else if (bagCount(core, id) < need) {
      return false;
    }
  }
  return true;
}

export function mergeRewards(...lists) {
  const map = new Map();
  for (const list of lists) {
    for (const rw of list || []) {
      const id = toInt(rw && rw.id, 0);
      const num = toInt(rw && rw.num, 0);
      if (id <= 0 || num <= 0) continue;
      map.set(id, (map.get(id) || 0) + num);
    }
  }
  return [...map.entries()].map(([id, num]) => ({ id, num }));
}

export function toItemGainView(rewards) {
  return (rewards || [])
    .filter((rw) => toInt(rw && rw.id, 0) > 0 && toInt(rw && rw.num, 0) > 0)
    .map((rw) => ({ b2a3se_id: toInt(rw.id, 0), n2u3m: toInt(rw.num, 0) }));
}

export function getHeroConst(config, key, fallback = 0) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["1"];
  if (!tbl) return fallback;
  for (const row of Object.values(tbl)) {
    if (row && row.k2e3y === key) return row.v2a3l;
  }
  return fallback;
}

export function getTableConst(config, tableName, section, key, fallback = 0) {
  const tbl = readConfig(config, tableName)?.[section];
  if (!tbl) return fallback;
  for (const row of Object.values(tbl)) {
    if (row && row.k2e3y === key) return row.v2a3l;
  }
  return fallback;
}

export function heroBaseDef(config, baseId) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["2"];
  return (tbl && tbl[String(toInt(baseId, 0))]) || null;
}

export function ensureHeroExt(player, config) {
  const coreRes = ensureCore(player, config);
  if (!coreRes) return null;
  const { core } = coreRes;
  if (!player.state.heroExt || typeof player.state.heroExt !== "object" || Array.isArray(player.state.heroExt)) {
    player.state.heroExt = {};
  }
  const ext = player.state.heroExt;
  const day = todayKey(nowSec());

  if (!ext.codex || typeof ext.codex !== "object") ext.codex = {};
  if (!ext.reset || typeof ext.reset !== "object") {
    ext.reset = { dayKey: day, used: 0 };
  } else if (ext.reset.dayKey !== day) {
    ext.reset.dayKey = day;
    ext.reset.used = 0;
  }
  if (ext.autoResolve === undefined) ext.autoResolve = 0;
  if (ext.backFreeTime === undefined) ext.backFreeTime = 0;
  if (ext.backCount === undefined) ext.backCount = 0;
  if (ext.gridExpands === undefined) ext.gridExpands = 0;
  if (ext.heroGridCount === undefined) {
    ext.heroGridCount = toInt(getHeroConst(config, "init_gird_count", 300), 300);
  }
  if (!ext.fashions || typeof ext.fashions !== "object") ext.fashions = {};
  if (!ext.starMap || typeof ext.starMap !== "object") {
    ext.starMap = { maps: {}, resetSec: 0, spentVal: 0 };
  }
  if (!ext.starMap.maps || typeof ext.starMap.maps !== "object") ext.starMap.maps = {};
  if (!ext.clueCodex || typeof ext.clueCodex !== "object") ext.clueCodex = { claimed: {} };
  if (!ext.clueCodex.claimed || typeof ext.clueCodex.claimed !== "object") ext.clueCodex.claimed = {};
  if (!ext.plans || typeof ext.plans !== "object") ext.plans = {};
  if (!ext.formationBuff || typeof ext.formationBuff !== "object") ext.formationBuff = {};
  if (ext.formationStrength === undefined) ext.formationStrength = 0;
  if (!ext.campConfigs || typeof ext.campConfigs !== "object") ext.campConfigs = {};
  if (!ext.equipComb || typeof ext.equipComb !== "object") ext.equipComb = { lev: 0, starValue: 0, locked: {} };
  if (!ext.equipComb.locked || typeof ext.equipComb.locked !== "object") ext.equipComb.locked = {};
  if (!ext.jx || typeof ext.jx !== "object") {
    ext.jx = {
      runes: {},
      buyNum: 0,
      schemes: {},
      step: 0,
      lev: 0,
      colors: {},
    };
  }
  if (!ext.jx.runes || typeof ext.jx.runes !== "object") ext.jx.runes = {};
  if (!ext.jx.schemes || typeof ext.jx.schemes !== "object") ext.jx.schemes = {};
  if (!ext.jx.colors || typeof ext.jx.colors !== "object") ext.jx.colors = {};
  if (!ext.links || typeof ext.links !== "object") ext.links = {};
  if (!ext.henshin || typeof ext.henshin !== "object") {
    ext.henshin = {
      trammels: {},
      julingLvl: 0,
      julingExp: 0,
      julingAccExp: 0,
      groupTimes: {},
      groupFree: {},
      acts: [],
      henshinLvl: 0,
    };
  }
  if (!ext.lordEquips || typeof ext.lordEquips !== "object") {
    ext.lordEquips = { slots: {}, locked: {}, lastBuildTime: 0 };
  }
  if (!ext.lordEquips.slots || typeof ext.lordEquips.slots !== "object") ext.lordEquips.slots = {};
  if (!ext.lordEquips.locked || typeof ext.lordEquips.locked !== "object") ext.lordEquips.locked = {};
  if (!ext.trials || typeof ext.trials !== "object") ext.trials = {};
  if (!ext.godHall || typeof ext.godHall !== "object") ext.godHall = {};
  if (!ext.preset || typeof ext.preset !== "object") ext.preset = { heroId: 0, baseId: 0, flagged: false };

  syncCodex(core, ext);
  return { core, ext, changed: coreRes.changed };
}

export function syncCodex(core, ext) {
  let dirty = false;
  for (const h of core.heroes.list || []) {
    const baseId = toInt(h.b2a3se_id, 0);
    if (baseId <= 0) continue;
    const star = toInt(h.s2t3ar, 1);
    const key = String(baseId);
    const cur = ext.codex[key];
    if (!cur) {
      ext.codex[key] = { b2a3se_id: baseId, i2s3_award: 0, m2a3x_star: star };
      dirty = true;
    } else if (star > toInt(cur.m2a3x_star, 0)) {
      cur.m2a3x_star = star;
      dirty = true;
    }
  }
  return dirty;
}

export function savePlayerState(ctx) {
  if (ctx?.player && ctx?.store?.savePlayer) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* logged by store */ }
  }
}

export function findHero(core, heroId) {
  const id = toInt(heroId, 0);
  if (id <= 0) return null;
  return (core.heroes.list || []).find((h) => toInt(h.i2d, 0) === id) || null;
}

export function isHeroDeployed(ext, heroId) {
  const id = toInt(heroId, 0);
  if (id <= 0) return false;
  for (const plan of Object.values(ext.plans || {})) {
    for (const pos of plan?.p2o3s_list || []) {
      if (toInt(pos.i2d, 0) === id) return true;
    }
  }
  return false;
}

export function heroDeployedFields(ext, heroId) {
  const id = toInt(heroId, 0);
  const out = [];
  for (const plan of Object.values(ext.plans || {})) {
    if ((plan?.p2o3s_list || []).some((p) => toInt(p.i2d, 0) === id)) {
      out.push({ t2y3pe: toInt(plan.t2y3pe || plan.n2u3m, 1) });
    }
  }
  return out;
}

export function heroView(hero, config) {
  return {
    i2d: toInt(hero.i2d, 0),
    b2a3se_id: toInt(hero.b2a3se_id, 0),
    s2t3age: toInt(hero.s2t3age, 0),
    l2e3vel: toInt(hero.l2e3vel, 1),
    c2o3lor: toInt(hero.c2o3lor, 3),
    c2a3reer: toInt(hero.c2a3reer, 1),
    r2e3alm: toInt(hero.r2e3alm, 1),
    s2t3ar: toInt(hero.s2t3ar, 1),
    f2c: toInt64Str(Math.max(heroPower(hero, config), toInt(hero.f2c, 0))),
    l2o3ck: toInt(hero.l2o3ck, 0),
    f2i3eld_list: Array.isArray(hero.f2i3eld_list) ? hero.f2i3eld_list : [],
    a2t3tr_list: Array.isArray(hero.a2t3tr_list) ? hero.a2t3tr_list : [],
    r2a3nk: toInt(hero.r2a3nk, 0),
    f2a3shion_id: toInt(hero.f2a3shion_id, 0),
    r2u3ne_list: Array.isArray(hero.r2u3ne_list) ? hero.r2u3ne_list : [],
    d2r3agon_soul_status: toInt(hero.d2r3agon_soul_status, 0),
    e2q3uip_list: Array.isArray(hero.e2q3uip_list) ? hero.e2q3uip_list : [],
    d2r3agon_equip_list: Array.isArray(hero.d2r3agon_equip_list) ? hero.d2r3agon_equip_list : [],
    j2x3_list: Array.isArray(hero.j2x3_list) ? hero.j2x3_list : [],
    a2w3aken: Array.isArray(hero.a2w3aken) ? hero.a2w3aken : [],
    l2i3nk_id: toInt(hero.l2i3nk_id, 0),
    l2i3nk_weapon: toInt(hero.l2i3nk_weapon, 0),
    g2e3ar_list: Array.isArray(hero.g2e3ar_list) ? hero.g2e3ar_list : [],
    e2x3tra_attr: Array.isArray(hero.e2x3tra_attr) ? hero.e2x3tra_attr : [],
    y2h3_active: toInt(hero.y2h3_active, 0),
    y2h3_level: toInt(hero.y2h3_level, 0),
    y2h3_level_status: toInt(hero.y2h3_level, 0) > 0 ? 1 : 0,
    y2h3_star: toInt(hero.y2h3_star, 0),
    y2h3_star_status: toInt(hero.y2h3_star, 0) > 0 ? 1 : 0,
  };
}

export function recalcHeroFc(hero, config) {
  let base = heroPower(hero, config);
  const starBonus = Math.max(0, toInt(hero.s2t3ar, 1) - 1) * 500;
  const stageBonus = Math.max(0, toInt(hero.s2t3age, 0)) * 300;
  const jxBonus = Array.isArray(hero.j2x3_list) ? hero.j2x3_list.length * 400 : 0;
  const yhBonus = toInt(hero.y2h3_active, 0) ? (toInt(hero.y2h3_level, 0) * 120 + toInt(hero.y2h3_star, 0) * 1500) : 0;
  const linkBonus = toInt(hero.l2i3nk_weapon, 0) * 1000;
  const total = Math.max(1, base + starBonus + stageBonus + jxBonus + yhBonus + linkBonus);
  hero.f2c = total;
  return total;
}

export function pushHeroUpdate(ctx, hero, flag = 2) {
  if (!ctx?.send || !hero) return;
  ctx.send(12002, {
    f2l3ag: flag,
    l2i3st: [heroView(hero, ctx.config)],
  });
}

export function heroLevelReturnRewards(config, level) {
  const lv = toInt(level, 1);
  if (lv <= 1) return [];
  const tbl = readConfig(config, "h4e5ro_cfg")?.["3"];
  if (!tbl) return [];
  for (const row of Object.values(tbl)) {
    if (row && toInt(row.l2e3v, 0) === lv && row.r2e3turn) {
      return parseGain(String(row.r2e3turn));
    }
  }
  return [];
}

export function heroStageReturnRewards(config, career, stage) {
  const st = toInt(stage, 0);
  if (st <= 0) return [];
  const tbl = readConfig(config, "h4e5ro_cfg")?.["16"];
  if (!tbl) return [];
  for (const row of Object.values(tbl)) {
    if (row && toInt(row.c2a3reer, 0) === toInt(career, 1) && toInt(row.s2t3age, -1) === st && row.r2e3turn) {
      return parseGain(String(row.r2e3turn));
    }
  }
  return [];
}

export function heroFreeResetRemaining(config, ext) {
  const freeMax = toInt(getHeroConst(config, "reset_free_count", 5), 5);
  return Math.max(0, freeMax - toInt(ext.reset?.used, 0));
}

export function calcJxTotalFc(config, ext) {
  const cfg9 = readConfig(config, "h4e5ro_jiangxing_cfg")?.["9"] || {};
  const row = cfg9[String(toInt(ext.jx.step, 0) * 1000 + toInt(ext.jx.lev, 0))];
  let score = toInt(ext.jx.lev, 0) * 500 + toInt(ext.jx.step, 0) * 2000;
  if (row && row.t2o3tal_attr && typeof row.t2o3tal_attr === "object") {
    for (const v of Object.values(row.t2o3tal_attr)) score += toInt(v, 0);
  }
  for (const [col, num] of Object.entries(ext.jx.colors || {})) {
    const attrKey = `color_${col}_attr`;
    const colAttr = getTableConst(config, "h4e5ro_jiangxing_cfg", "1", attrKey, null);
    if (colAttr && typeof colAttr === "object") {
      let sum = 0;
      for (const v of Object.values(colAttr)) sum += toInt(v, 0);
      score += sum * toInt(num, 0);
    } else {
      score += toInt(num, 0) * 100;
    }
  }
  for (const r of Object.values(ext.jx.runes || {})) {
    score += 300 + toInt(r.s2t3ar, 0) * 400;
  }
  return Math.max(0, Math.trunc(score));
}

export function replyFor(ctx, id, payload) {
  return fillReply(ctx.proto, id, payload);
}

export function registerHeroExtHandlers(dispatch, protocol, defs) {
  let count = 0;
  for (const h of defs) {
    if (!protocol.c1tos2.has(h.id)) continue;
    if (PURE_PUSH_IDS.includes(h.id)) continue;
    if (dispatch.handlers.has(h.id)) continue;
    dispatch.register(h.id, h.fn, {
      status: h.status || "implemented",
      path: h.path || HERO_EXT_PATH,
      note: h.note || "",
    });
    count++;
  }
  return count;
}

export {
  ensureCore,
  toInt,
  toStr,
  heroPower,
  heroMaxStar,
  parseGain,
  grantRewards,
  consumeRewards,
  readConfig,
  bagCount,
  getCurrency,
  addCurrency,
  addBagItem,
  findBagItem,
  removeBagItem,
  itemConfig,
  itemClass,
  nowSec,
  todayKey,
  CURRENCY_NAMES,
};
