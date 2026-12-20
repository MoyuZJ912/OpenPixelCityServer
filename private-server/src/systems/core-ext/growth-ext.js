// Growth Ext (Pet/Beast, Gear Pub/Dice, Gear/Relic/Stone, Barrier, Dragon Soul,
// Henshin Lottery, Girl/Lover/Park, Collection/Trammels).
//
// Registers 82 active C->S protocol handlers across 6 submodules:
//   - growth-ext-beast.js:      12401,12402,12404,12406,12407,12408,12423..12426,
//                               12431,12433..12437, 12440,12441,12443..12446 (22)
//   - growth-ext-gear-pub.js:   12501..12509 (9)
//   - growth-ext-gear.js:       12521..12525,12530,12531,12534,12535,12538..12548 (20)
//   - growth-ext-barrier.js:    12570..12572, 12601..12605, 12711 (9)
//   - growth-ext-girl.js:       12800..12809, 12822..12826,12828,12829 (17)
//   - growth-ext-collection.js: 12900..12903,12906 (5)
//
// Intentionally unregistered (17 of 99):
//   - 12710: index.71f58.js has empty stub `bc1p12710s=function(){}` and no `bc1ZcNet(12710)`.
//   - 12409: pure S->C push (no `bc1ToSer(12409)`, pushed after 12402 level-up).
//   - 12432: pure S->C push (no `bc1ToSer(12432)`, pushed after 12433..12437).
//   - 12821: pure S->C push (`bc1p12821s=function(){}` empty stub, pushed after 12826).
//   - 12403,12410,12420,12421,12422,12526,12527,12528,12529,12532,12533,12536,12713:
//            0 references anywhere in index.71f58.js (legacy/unused protocols).
import {
  ensureCore,
  findBagItem,
  addBagItem,
  removeBagItem,
  bagCount,
  itemConfig,
  heroPower,
} from "../core/state.js";
import {
  toNum,
  clampInt,
  fillReply,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  canAffordItems,
  spendItems,
  registerHandlers,
} from "../ext-helpers.js";
import { registerBeastExt } from "./growth-ext-beast.js";
import { registerGearPubExt } from "./growth-ext-gear-pub.js";
import { registerGearExt } from "./growth-ext-gear.js";
import { registerBarrierSoulExt } from "./growth-ext-barrier.js";
import { registerGirlExt } from "./growth-ext-girl.js";
import { registerCollectionExt } from "./growth-ext-collection.js";

export {
  toNum,
  clampInt,
  fillReply,
  nowSec,
  todayKey,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  canAffordItems,
  spendItems,
  registerHandlers,
  ensureCore,
  findBagItem,
  addBagItem,
  removeBagItem,
  bagCount,
  itemConfig,
  heroPower,
};

export const ATTR_KEY_BY_NAME = {
  hp_max: 2,
  atk: 3,
  phy_def: 4,
  spell_def: 5,
  speed: 6,
  crit: 7,
  crit_def: 8,
  crit_dmg: 9,
  hp_max_per: 10,
  atk_per: 11,
  phy_def_per: 12,
  spell_def_per: 13,
  hp_max_per_beast: 20,
  atk_per_beast: 21,
  all_per_beast: 22,
  hp_max_per_lover: 20,
  atk_per_lover: 21,
  def_per_lover: 22,
  all_per_lover: 23,
};

export function getGrowth(player, key, factory = () => ({})) {
  return getBucket(player, "growthExt", key, factory);
}

export function nextRand(stateObj) {
  let s = toNum(stateObj.rng, 0) >>> 0;
  if (s === 0) s = 2463534242;
  s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  stateObj.rng = s;
  return s / 4294967296;
}

export function randInt(stateObj, min, max) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return lo + Math.floor(nextRand(stateObj) * (hi - lo + 1));
}

export function pickWeighted(rows, stateObj, weightFn = (r) => toNum(r.weight ?? r.w2e3ight, 1)) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  let total = 0;
  for (const r of rows) total += Math.max(0, weightFn(r));
  if (total <= 0) return rows[Math.floor(nextRand(stateObj) * rows.length)];
  let roll = nextRand(stateObj) * total;
  for (const r of rows) {
    roll -= Math.max(0, weightFn(r));
    if (roll <= 0) return r;
  }
  return rows[rows.length - 1];
}

export function parseWeightedPool(str) {
  if (typeof str !== "string" || !str.trim()) return [];
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  while ((m = re.exec(str))) {
    const id = toNum(m[1], 0);
    const num = toNum(m[2], 0);
    const weight = toNum(m[3], 0);
    if (id > 0 && num > 0 && weight > 0) out.push({ id, num, weight });
  }
  return out;
}

export function parseAttrMap(input, target = {}) {
  if (!input) return target;
  if (typeof input === "object" && !Array.isArray(input)) {
    for (const [k, v] of Object.entries(input)) {
      const key = /^\d+$/.test(k) ? toNum(k, 0) : (ATTR_KEY_BY_NAME[k] || 0);
      const val = toNum(v, 0);
      if (key > 0 && val !== 0) target[key] = (target[key] || 0) + val;
    }
    return target;
  }
  if (typeof input === "string") {
    const re = /\{\s*([a-zA-Z0-9_]+)\s*,\s*(-?\d+)\s*\}/g;
    let m;
    while ((m = re.exec(input))) {
      const rawKey = m[1];
      const key = /^\d+$/.test(rawKey) ? toNum(rawKey, 0) : (ATTR_KEY_BY_NAME[rawKey] || 0);
      const val = toNum(m[2], 0);
      if (key > 0 && val !== 0) target[key] = (target[key] || 0) + val;
    }
  }
  return target;
}

export function attrMapToList(map, keyField = "k2e3y", valField = "v2a3l") {
  const out = [];
  const keys = Object.keys(map || {}).map((k) => toNum(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
  for (const k of keys) {
    const v = toNum(map[k], 0);
    if (v !== 0) out.push({ [keyField]: k, [valField]: v });
  }
  return out;
}

export function pushMsg(ctx, protocol, id, obj) {
  if (!ctx?.session || typeof ctx.session.send !== "function") return;
  const payload = fillReply(protocol, id, obj);
  if (payload) ctx.session.send(id, payload);
}

export function findHero(core, heroId) {
  const id = toNum(heroId, 0);
  if (!core?.heroes?.list || id <= 0) return null;
  return core.heroes.list.find((h) => toNum(h.i2d, 0) === id) || null;
}

export function returnBagItemWithUid(core, uid, baseId, config, opts = {}) {
  const id = toNum(uid, 0);
  if (id > 0 && core?.bag && Array.isArray(core.bag.items) && !core.bag.items.some((it) => toNum(it.i2d, 0) === id)) {
    const item = {
      i2d: id,
      b2a3se_id: toNum(baseId, 0),
      b2i3nd: toNum(opts.bind, 1),
      p2o3s: toNum(opts.pos, 0),
      n2u3m: 1,
      e2x3attr: Array.isArray(opts.exattr) ? opts.exattr : [],
    };
    core.bag.items.push(item);
    if (!Number.isInteger(core.bag.nextUid) || core.bag.nextUid <= id) {
      core.bag.nextUid = id + 1;
    }
    return item;
  }
  return addBagItem(core, baseId, 1, config, { forceNew: true, allowOverflow: true, ...opts });
}

export function safeReply(protocol, id, obj) {
  return fillReply(protocol, id, obj);
}

export function parseIntList(str) {
  if (Array.isArray(str)) return str.map((x) => toNum(x, 0)).filter((x) => x > 0);
  if (typeof str !== "string") return [];
  return str
    .replace(/[\[\]]/g, "")
    .split(/[,\s;]+/)
    .map((x) => toNum(x, 0))
    .filter((x) => x > 0);
}

export default {
  async register(dispatch, deps) {
    let count = 0;
    count += registerBeastExt(dispatch, deps);
    count += registerGearPubExt(dispatch, deps);
    count += registerGearExt(dispatch, deps);
    count += registerBarrierSoulExt(dispatch, deps);
    count += registerGirlExt(dispatch, deps);
    count += registerCollectionExt(dispatch, deps);
    return count;
  },
};
