// 塔防 / 试炼塔 / 守卫战共用辅助逻辑（配置索引、状态初始化、属性与战力计算、榜单持久化）。
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  canAffordItems,
  spendItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import { ensureCore, addBagItem, bagCount } from "../core/state.js";

export const HANDLER_PATH = "systems/towerdef/index.js";
export const SYS_UID = "__xk_towerdef_system__";
export const DB_FIELD = "towerdefDb";

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const DEFAULT_HERO_ID = 115040;
const DEFAULT_STAGE_ID = 1001;
const DEFAULT_DUN_STAGE_ID = 10001;
const DEFAULT_MAX_POWER = 30;
const DEFAULT_POWER_RECOVER_SEC = 900;
const DEFAULT_HANG_UP_MAX_HOURS = 36;
const DEFAULT_MAX_EQUIP_LEV = 100;
const DEFAULT_MAX_WEAPON_STAR = 20;
const DEFAULT_MAX_SKILL_STAR = 20;
const DEFAULT_MAX_MAGIC_LV = 20;
const DEFAULT_RAPID_MAX_TIMES = 20;
const DEFAULT_GUARD_CHALLENGE_TIMES = 2;
const DEFAULT_GUARD_MON_BASE = 210101;
const LOCK_ATTR_KEY = 9100;

export {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  canAffordItems,
  spendItems,
  safePlayerBrief,
  LOCK_ATTR_KEY,
};

/** 确定性线性同余 PRNG（状态持久化在玩家 td.rngState 中） */
export function nextRand(stateObj) {
  const prev = (toNum(stateObj?.rngState, 2463534242) >>> 0) || 2463534242;
  const next = (Math.imul(prev, 1664525) + 1013904223) >>> 0;
  if (stateObj && typeof stateObj === "object") stateObj.rngState = next;
  return next / 4294967296;
}

/** 解析配置中 "{{2026,6,4},{7,59,59}}" 形式的时间为 unix 秒（UTC+8） */
export function parseTupleTimeSec(raw, fallback = 0) {
  if (typeof raw !== "string") return fallback;
  const m = raw.match(/\{\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}\s*,\s*\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}\}/);
  if (!m) return fallback;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return fallback;
  const utcMs = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0) - TZ_OFFSET_MS;
  return Math.max(0, Math.floor(utcMs / 1000));
}

/** 计算当天 23:59:59（UTC+8）的 unix 秒 */
export function endOfTodaySec(ms) {
  const shifted = new Date(Number(ms) + TZ_OFFSET_MS);
  shifted.setUTCHours(23, 59, 59, 0);
  return Math.floor((shifted.getTime() - TZ_OFFSET_MS) / 1000);
}

/** 安全读取物品配置 */
export function getItemCfg(config, baseId) {
  const tbl = readConfig(config, "i4t5em_cfg");
  const goods = tbl?.g2o3odsData;
  if (!goods) return null;
  return goods[String(toNum(baseId, 0))] || null;
}

/** 读取 TD 主配置常量（td_main_cfg[1]） */
export function getTdConst(config, key, fallback) {
  const tbl = readConfig(config, "td_main_cfg");
  const row = tbl?.["1"]?.[key];
  if (!row || row.v2a3lue === undefined || row.v2a3lue === "") return fallback;
  return row.v2a3lue;
}

/** 构建属性 define -> numeric id 映射 */
export function getAttrIdMap(config) {
  const tbl = readConfig(config, "td_attr_cfg");
  const rows = tbl?.["1"] || {};
  const map = new Map();
  for (const [k, v] of Object.entries(rows)) {
    const id = toNum(v?.i2d ?? k, 0);
    if (id > 0 && typeof v?.define === "string" && v.define) {
      map.set(v.define, id);
    }
  }
  return map;
}

/** 解析 "[{td_atk,10},{td_hp_max,1000}]" 形式的基础属性串 */
function parseUserAttrStr(raw) {
  const out = {};
  if (typeof raw !== "string") return out;
  const re = /\{\s*([a-zA-Z0-9_]+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  while ((m = re.exec(raw))) {
    out[m[1]] = (out[m[1]] || 0) + toNum(m[2], 0);
  }
  return out;
}

function addAttrObj(acc, obj) {
  if (!obj || typeof obj !== "object") return;
  for (const [k, v] of Object.entries(obj)) {
    const n = toNum(v, 0);
    if (n !== 0) acc[k] = (acc[k] || 0) + n;
  }
}

/** 获取宝石池（i4t5em_cfg 中 class === 35 的全部宝石） */
export function getGemPool(config) {
  const tbl = readConfig(config, "i4t5em_cfg");
  const goods = tbl?.g2o3odsData || {};
  const list = [];
  for (const [idStr, v] of Object.entries(goods)) {
    if (toNum(v?.c2l3ass, 0) === 35) {
      list.push({
        id: toNum(idStr, 0),
        color: toNum(v?.c2o3lor, 2),
        subClass: toNum(v?.s2u3bclass, 1),
      });
    }
  }
  list.sort((a, b) => a.id - b.id);
  return list;
}

/** 读取 exattr 里的 k/key 与 v/val */
export function normalizeExattrPairs(arr, mode = "kv") {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const key = toNum(entry.k ?? entry.key ?? entry.i2d ?? 0, 0);
    const val = toNum(entry.v ?? entry.val ?? entry.v2a3l ?? 0, 0);
    if (key <= 0) continue;
    if (mode === "keyval") out.push({ key, val });
    else out.push({ k: key, v: val });
  }
  return out;
}

export function getLockValueFromExattr(arr) {
  if (!Array.isArray(arr)) return 0;
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const key = toNum(entry.k ?? entry.key ?? 0, 0);
    if (key === LOCK_ATTR_KEY) return toNum(entry.v ?? entry.val ?? 0, 0) ? 1 : 0;
  }
  return 0;
}

export function setLockInExattr(arr, lockType) {
  const locked = lockType ? 1 : 0;
  const list = Array.isArray(arr) ? arr.map((e) => ({ k: toNum(e.k ?? e.key, 0), v: toNum(e.v ?? e.val, 0) })).filter((e) => e.k > 0) : [];
  const hit = list.find((e) => e.k === LOCK_ATTR_KEY);
  if (hit) hit.v = locked;
  else list.push({ k: LOCK_ATTR_KEY, v: locked });
  return list;
}

/** 解析 "{260,100},{221,50}" -> [{id, weight}] */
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

/** 为指定部位与品质的宝石生成词条（严格读取 td_equip_cfg[12] & [13]） */
export function rollGemExattr(config, equipPos, color, td, lockValue = 0) {
  const eqCfg = readConfig(config, "td_equip_cfg");
  const pos = clampInt(equipPos, 1, 6);
  const col = clampInt(color, 2, 7);
  const ruleRows = Object.values(eqCfg?.["12"] || {});
  const rule = ruleRows.find((r) => toNum(r?.p2o3s, 0) === pos && toNum(r?.c2o3lor, 0) === col)
    || ruleRows.find((r) => toNum(r?.p2o3s, 0) === pos);
  let libId = 0;
  if (rule) {
    const pairs = parseWeightPairs(rule.skill_rand);
    const totalW = pairs.reduce((s, p) => s + p.weight, 0);
    if (totalW > 0) {
      let r = nextRand(td) * totalW;
      for (const p of pairs) {
        r -= p.weight;
        if (r <= 0) { libId = p.id; break; }
      }
      if (!libId) libId = pairs[0].id;
    }
  }
  const skillRows = Object.values(eqCfg?.["13"] || {});
  const rawCandidates = libId ? skillRows.filter((r) => toNum(r?.lib, 0) === libId) : [];
  const weightedCandidates = rawCandidates.filter((r) => toNum(r?.w2e3ight, 0) > 0);
  const candidates = weightedCandidates.length > 0 ? weightedCandidates : rawCandidates;
  let skillId = 0;
  if (candidates.length > 0) {
    const totalW = candidates.reduce((s, r) => s + Math.max(1, toNum(r?.w2e3ight, 0)), 0);
    let r = nextRand(td) * totalW;
    for (const c of candidates) {
      r -= Math.max(1, toNum(c?.w2e3ight, 0));
      if (r <= 0) { skillId = toNum(c?.s2k3ill_id, 0); break; }
    }
    if (!skillId) skillId = toNum(candidates[0]?.s2k3ill_id, 0);
  }
  const out = [];
  if (skillId > 0) {
    out.push({ k: skillId, v: 1 });
  } else {
    // 配置未命中时给一条稳定基础攻击词条
    out.push({ k: 6, v: Math.max(1, col * 2) });
  }
  if (lockValue) out.push({ k: LOCK_ATTR_KEY, v: 1 });
  return out;
}

/** 找出角色装备强化大师等级（6 个槽位最小强化等级） */
export function computeEquipMasterLev(td) {
  let min = Infinity;
  for (let p = 1; p <= 6; p++) {
    const slot = td.equips[String(p)];
    min = Math.min(min, toNum(slot?.pos_level, 0));
  }
  return Number.isFinite(min) ? min : 0;
}

/** 查找 td_equip_cfg[3] 指定部位与目标等级的行 */
export function findEquipUpRow(config, pos, level) {
  const tbl = readConfig(config, "td_equip_cfg")?.["3"] || {};
  const direct = tbl[String(pos * 10000 + level)];
  if (direct && toNum(direct.r2u3le_id, 0) === pos && toNum(direct.l2e3vel, -1) === level) {
    return direct;
  }
  for (const row of Object.values(tbl)) {
    if (toNum(row?.r2u3le_id, 0) === pos && toNum(row?.l2e3vel, -1) === level) return row;
  }
  return null;
}

/** 计算武器大师等级（所有已激活武器星级之和） */
export function computeWeaponMasterLev(td) {
  let sum = 0;
  for (const w of Object.values(td.weapons || {})) {
    sum += 1 + toNum(w?.star, 0);
  }
  return sum;
}

/** 计算技能（印记）大师等级 */
export function computeSkillMasterLev(td) {
  let sum = 0;
  for (const s of Object.values(td.skills || {})) {
    sum += 1 + toNum(s?.star, 0);
  }
  return sum;
}

/** 计算魔典大师等级 */
export function computeMagicMasterLev(td) {
  let sum = 0;
  for (const m of Object.values(td.magics || {})) {
    sum += toNum(m?.lv, 0);
  }
  return sum;
}

/** 计算角色当前全部 TD 属性（按 td_attr_cfg[1] 的 numeric id 输出）与战力 */
export function recomputeTdAttrs(td, config) {
  const prevAttrs = Array.isArray(td.lastAttrs) ? td.lastAttrs.map((a) => ({ k: toNum(a.k, 0), v: toNum(a.v, 0) })) : [];
  const attrMap = getAttrIdMap(config);
  const sums = parseUserAttrStr(getTdConst(config, "user_att", "[{td_atk,10},{td_hp_max,1000},{td_def,0},{td_crit,2000},{td_crit_dmg,0}]"));

  // 等级加成
  const levRow = readConfig(config, "td_lev_cfg")?.["2"]?.[String(td.lev)];
  if (levRow?.a2t3tr) addAttrObj(sums, levRow.a2t3tr);

  // 英雄星级加成
  const heroCfg3 = readConfig(config, "td_hero_cfg")?.["3"] || {};
  for (const h of Object.values(td.heroes || {})) {
    const key = `${h.hero_id}${String(clampInt(h.star, 0, 99)).padStart(2, "0")}`;
    const row = heroCfg3[key] || Object.values(heroCfg3).find((r) => toNum(r?.b2a3se_id, 0) === toNum(h.hero_id, 0) && toNum(r?.s2t3ar, -1) === toNum(h.star, 0));
    if (row?.a2t3tr) addAttrObj(sums, row.a2t3tr);
  }

  // 装备与部位强化加成
  const eqCfg16 = readConfig(config, "td_equip_cfg")?.["16"] || {};
  for (let p = 1; p <= 6; p++) {
    const slot = td.equips[String(p)];
    if (!slot) continue;
    if (slot.pos_level > 0) {
      const upRow = findEquipUpRow(config, p, slot.pos_level);
      if (upRow?.a2t3tr) addAttrObj(sums, upRow.a2t3tr);
    }
    if (slot.base_id > 0) {
      const eqRow = eqCfg16[String(slot.base_id)];
      if (eqRow?.a2t3tr) addAttrObj(sums, eqRow.a2t3tr);
    }
    for (const st of Object.values(slot.stones || {})) {
      if (st?.stone_base_id > 0) {
        const gCfg = getItemCfg(config, st.stone_base_id);
        const col = Math.max(1, toNum(gCfg?.c2o3lor, 2));
        sums.td_atk = (sums.td_atk || 0) + col * 3;
      }
    }
  }

  // 武器基础 & 星级加成
  const wCfg2 = readConfig(config, "td_weapon_cfg")?.["2"] || {};
  const wCfg3 = readConfig(config, "td_weapon_cfg")?.["3"] || {};
  for (const w of Object.values(td.weapons || {})) {
    const base = wCfg2[String(w.id)];
    if (base?.a2t3tr) addAttrObj(sums, base.a2t3tr);
    const sKey = `${w.id}${String(clampInt(w.star, 0, 999)).padStart(3, "0")}`;
    const sRow = wCfg3[sKey] || Object.values(wCfg3).find((r) => toNum(r?.weapon_id, 0) === toNum(w.id, 0) && toNum(r?.s2t3ar, -1) === toNum(w.star, 0));
    if (sRow?.a2t3tr) addAttrObj(sums, sRow.a2t3tr);
  }

  // 技能星级加成
  const skCfg2 = readConfig(config, "td_skill_star_cfg")?.["2"] || {};
  for (const sk of Object.values(td.skills || {})) {
    const sKey = `${sk.id}${String(clampInt(sk.star, 0, 999)).padStart(3, "0")}`;
    const sRow = skCfg2[sKey] || Object.values(skCfg2).find((r) => toNum(r?.s2k3ill_id, 0) === toNum(sk.id, 0) && toNum(r?.s2t3ar, -1) === toNum(sk.star, 0));
    if (sRow?.a2t3tr) addAttrObj(sums, sRow.a2t3tr);
  }

  // 魔典等级加成
  const magicCfg5 = readConfig(config, "td_magic_cfg")?.["5"] || {};
  const magicMasterLv = computeMagicMasterLev(td);
  if (magicMasterLv > 0) {
    const mRow = magicCfg5[String(magicMasterLv)];
    if (mRow?.t2o3tal_attr) addAttrObj(sums, mRow.t2o3tal_attr);
    else sums.td_atk = (sums.td_atk || 0) + magicMasterLv * 5;
  }

  const newAttrs = [];
  for (const [define, val] of Object.entries(sums)) {
    const k = attrMap.get(define) || 0;
    if (k > 0 && val > 0) newAttrs.push({ k, v: Math.max(0, Math.trunc(val)) });
  }
  newAttrs.sort((a, b) => a.k - b.k);

  const atk = Math.max(10, toNum(sums.td_atk, 10));
  const hp = Math.max(100, toNum(sums.td_hp_max, 1000));
  const def = Math.max(0, toNum(sums.td_def, 0));
  const dmgBonus = Math.max(0, toNum(sums.td_dmg_add, 0)) + Math.max(0, toNum(sums.td_crit_dmg, 0));
  const fc = Math.max(
    1,
    Math.trunc(
      atk * 10 +
      hp * 0.5 +
      def * 5 +
      dmgBonus * 0.5 +
      computeEquipMasterLev(td) * 20 +
      computeWeaponMasterLev(td) * 50 +
      computeSkillMasterLev(td) * 40 +
      magicMasterLv * 30,
    ),
  );

  td.oldAttrs = prevAttrs;
  td.lastAttrs = newAttrs;
  td.fc = fc;
  if (fc > toNum(td.maxFc, 0)) td.maxFc = fc;

  return { oldAttrs: prevAttrs, newAttrs, fc, maxFc: td.maxFc };
}

/** 推送 32201 属性刷新和 32280 属性变更对比 */
export function pushTdAttrUpdate(ctx, td) {
  const { oldAttrs, newAttrs } = recomputeTdAttrs(td, ctx.config);
  ctx.send(32201, { attrs: newAttrs });
  ctx.send(32280, { old_attrs: oldAttrs, new_attrs: newAttrs });
}

/** 计算当前被动技能列表（供 32273 / 32241 复用） */
export function computePassiveIds(td, config) {
  const out = new Set();
  const wCfg2 = readConfig(config, "td_weapon_cfg")?.["2"] || {};
  for (const w of Object.values(td.weapons || {})) {
    const p = toNum(wCfg2[String(w.id)]?.passive_id, 0);
    if (p > 0) out.add(p);
  }
  const mCfg2 = readConfig(config, "td_magic_cfg")?.["2"] || {};
  for (const m of Object.values(td.magics || {})) {
    if (toNum(m.lv, 0) > 0 && mCfg2[String(m.id)]) {
      const pid = toNum(mCfg2[String(m.id)]?.passive_id, 0);
      if (pid > 0) out.add(pid);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** 按 td_lev_cfg[2] 增加 TD 经验并处理升级 */
export function grantTdExp(ctx, td, gainExp) {
  const amount = toNum(gainExp, 0);
  if (amount <= 0) return { leveledUp: false, lev: td.lev, exp: td.exp };
  const tbl = readConfig(ctx.config, "td_lev_cfg")?.["2"] || {};
  const maxCfgLv = Object.keys(tbl).map(Number).filter((n) => Number.isFinite(n)).reduce((m, n) => Math.max(m, n), 100);
  const oldLv = td.lev;
  td.exp = toNum(td.exp, 0) + amount;
  while (td.lev < maxCfgLv) {
    const row = tbl[String(td.lev)];
    const need = toNum(row?.m2a3x_exp, 0);
    if (!need || td.exp < need) break;
    td.lev += 1;
    const reward = parseGoodsStr(tbl[String(td.lev)]?.a2w3ard);
    if (reward.length) grantItems(ctx, reward);
  }
  return { leveledUp: td.lev > oldLv, lev: td.lev, exp: td.exp };
}

/** 初始化/每日刷新/体力恢复 player.state.towerdef.td */
export function ensureTdState(player, config, ms = Date.now()) {
  const initGuard = toNum(getTdConst(config, "i2n3it_guard", DEFAULT_STAGE_ID), DEFAULT_STAGE_ID);
  const initDunGuard = toNum(getTdConst(config, "init_guard1", DEFAULT_DUN_STAGE_ID), DEFAULT_DUN_STAGE_ID);
  const initPower = toNum(getTdConst(config, "init_power", DEFAULT_MAX_POWER), DEFAULT_MAX_POWER);
  const maxPower = toNum(getTdConst(config, "max_power", DEFAULT_MAX_POWER), DEFAULT_MAX_POWER);
  const recoverSec = Math.max(60, toNum(getTdConst(config, "power_recover_time", DEFAULT_POWER_RECOVER_SEC), DEFAULT_POWER_RECOVER_SEC));
  const rapidMax = toNum(getTdConst(config, "rapid_max_times", DEFAULT_RAPID_MAX_TIMES), DEFAULT_RAPID_MAX_TIMES);
  const sec = Math.floor(Number(ms) / 1000);
  const day = todayKey(ms);

  const td = getBucket(player, "towerdef", "td", () => ({
    periodId: 1,
    heroId: DEFAULT_HERO_ID,
    heroes: {
      [String(DEFAULT_HERO_ID)]: { hero_id: DEFAULT_HERO_ID, star: 0, color: 5 },
    },
    lev: 1,
    exp: 0,
    fc: 0,
    maxFc: 0,
    oldAttrs: [],
    lastAttrs: [],
    equips: {
      "1": { pos: 1, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
      "2": { pos: 2, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
      "3": { pos: 3, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
      "4": { pos: 4, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
      "5": { pos: 5, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
      "6": { pos: 6, base_id: 0, exattr: [], stones: {}, pos_level: 0 },
    },
    seenGems: {},
    equippedWeaponId: 0,
    weapons: {},
    skills: {},
    skillSlots: {},
    magics: {},
    stageId: initGuard,
    dunStageId: initDunGuard,
    dunStages: [],
    stages: {},
    power: initPower,
    powerAtSec: sec,
    autoSign: 1,
    autoTimes: Math.min(3, rapidMax),
    buyAutoTimes: 0,
    autoStartSec: sec,
    buffRefreshTimes: toNum(getTdConst(config, "option_refresh_times", 1), 1),
    boxRefreshTimes: toNum(getTdConst(config, "all_refresh_times", 1), 1),
    activeBattle: null,
    gifts: {},
    dayKey: day,
    lotteryCount: 0,
    lotteryHistory: [],
    rngState: (toNum(player?.id, 1) * 2654435761) >>> 0 || 2463534242,
  }));

  // 补齐缺省字段，防止旧存档损坏
  if (!td.heroes || typeof td.heroes !== "object") td.heroes = {};
  if (Object.keys(td.heroes).length === 0) {
    td.heroes[String(DEFAULT_HERO_ID)] = { hero_id: DEFAULT_HERO_ID, star: 0, color: 5 };
  }
  if (!td.heroId || !td.heroes[String(td.heroId)]) {
    td.heroId = toNum(Object.keys(td.heroes)[0], DEFAULT_HERO_ID);
  }
  if (!td.equips || typeof td.equips !== "object") td.equips = {};
  for (let p = 1; p <= 6; p++) {
    const k = String(p);
    if (!td.equips[k] || typeof td.equips[k] !== "object") {
      td.equips[k] = { pos: p, base_id: 0, exattr: [], stones: {}, pos_level: 0 };
    }
    td.equips[k].pos = p;
    if (!td.equips[k].stones || typeof td.equips[k].stones !== "object") td.equips[k].stones = {};
    if (!Array.isArray(td.equips[k].exattr)) td.equips[k].exattr = [];
  }
  if (!td.seenGems || typeof td.seenGems !== "object") td.seenGems = {};
  if (!td.weapons || typeof td.weapons !== "object") td.weapons = {};
  if (!td.skills || typeof td.skills !== "object") td.skills = {};
  if (!td.skillSlots || typeof td.skillSlots !== "object") td.skillSlots = {};
  if (!td.magics || typeof td.magics !== "object") td.magics = {};
  if (!td.stages || typeof td.stages !== "object") td.stages = {};
  if (!Array.isArray(td.dunStages)) td.dunStages = [];
  if (!td.gifts || typeof td.gifts !== "object") td.gifts = {};
  if (!Array.isArray(td.lotteryHistory)) td.lotteryHistory = [];
  if (!td.stageId) td.stageId = initGuard;
  if (!td.dunStageId) td.dunStageId = initDunGuard;
  if (typeof td.lev !== "number" || td.lev < 1) td.lev = 1;
  if (typeof td.exp !== "number" || td.exp < 0) td.exp = 0;
  if (typeof td.power !== "number" || td.power < 0) td.power = initPower;
  if (typeof td.powerAtSec !== "number" || td.powerAtSec <= 0) td.powerAtSec = sec;
  if (typeof td.autoStartSec !== "number" || td.autoStartSec <= 0) td.autoStartSec = sec;
  if (typeof td.activityEndTime !== "number" || !Number.isFinite(td.activityEndTime)) td.activityEndTime = 0;

  // 体力自然恢复
  if (td.power < maxPower && sec > td.powerAtSec) {
    const elapsed = sec - td.powerAtSec;
    const gained = Math.floor(elapsed / recoverSec);
    if (gained > 0) {
      td.power = Math.min(maxPower, td.power + gained);
      td.powerAtSec = td.power >= maxPower ? sec : td.powerAtSec + gained * recoverSec;
    }
  } else if (td.power >= maxPower) {
    td.powerAtSec = sec;
  }

  // 每日重置
  if (td.dayKey !== day) {
    td.dayKey = day;
    td.buyAutoTimes = 0;
    td.autoTimes = Math.max(td.autoTimes || 0, Math.min(3, rapidMax));
    const giftCfg = readConfig(config, "td_rank_cfg")?.["4"] || {};
    for (const [gid, row] of Object.entries(giftCfg)) {
      if (toNum(row?.d2a3ily_reset, 0) === 1 && td.gifts[gid]) {
        td.gifts[gid] = 0;
      }
    }
  }

  if (!Array.isArray(td.lastAttrs) || td.lastAttrs.length === 0 || !td.fc) {
    recomputeTdAttrs(td, config);
  }
  return td;
}

/** 计算体力下次恢复时间（0 表示已满） */
export function getPowerNextTime(td, config, sec) {
  const maxPower = toNum(getTdConst(config, "max_power", DEFAULT_MAX_POWER), DEFAULT_MAX_POWER);
  if (td.power >= maxPower) return 0;
  const recoverSec = Math.max(60, toNum(getTdConst(config, "power_recover_time", DEFAULT_POWER_RECOVER_SEC), DEFAULT_POWER_RECOVER_SEC));
  return Math.max(sec, td.powerAtSec + recoverSec);
}

/** 获取守卫配置常量 */
export function getGuardConst(config, keyName, fallback) {
  const tbl = readConfig(config, "g4u5ard_cfg")?.["1"] || {};
  for (const row of Object.values(tbl)) {
    if (row?.k2e3y === keyName && row.v2a3l !== undefined) return row.v2a3l;
  }
  return fallback;
}

/** 计算玩家守卫等级档位（g4u5ard_cfg[2]） */
export function getGuardLevelBracket(config, playerLevel) {
  const tbl = readConfig(config, "g4u5ard_cfg")?.["2"] || {};
  const lv = Math.max(1, toNum(playerLevel, 1));
  const rows = Object.values(tbl).sort((a, b) => toNum(a?.l2e3vel, 0) - toNum(b?.l2e3vel, 0));
  for (const row of rows) {
    if (lv >= toNum(row?.m2i3n_level, 0) && lv <= toNum(row?.m2a3x_level, 999)) {
      return toNum(row.l2e3vel, 1);
    }
  }
  return rows.length > 0 ? toNum(rows[0].l2e3vel, 1) : 1;
}

/** 初始化/每日刷新守卫战状态 player.state.towerdef.guard */
export function ensureGuardState(player, config, ms = Date.now()) {
  const day = todayKey(ms);
  const g = getBucket(player, "towerdef", "guard", () => ({
    grade: 1,
    oldGrade: 1,
    stage: 1,
    state: 1,
    oldState: 1,
    monBase: DEFAULT_GUARD_MON_BASE,
    dailyCount: 0,
    selfHurt: 0,
    isNotice: 0,
    isGain: 0,
    dayKey: day,
    logs: [],
    nextRecordId: 1,
    lastResult: null,
  }));
  if (!Array.isArray(g.logs)) g.logs = [];
  if (typeof g.grade !== "number" || g.grade < 1) g.grade = 1;
  if (typeof g.oldGrade !== "number" || g.oldGrade < 1) g.oldGrade = g.grade;
  if (typeof g.stage !== "number" || g.stage < 1) g.stage = 1;
  if (typeof g.state !== "number") g.state = 1;
  if (typeof g.oldState !== "number") g.oldState = g.state;
  if (!g.monBase) g.monBase = DEFAULT_GUARD_MON_BASE;
  if (g.dayKey !== day) {
    g.dayKey = day;
    g.dailyCount = 0;
    g.isGain = 0;
  }
  return g;
}

/** 加载全服塔防/守卫榜单数据库 */
export function loadTowerdefDb(store) {
  return loadGlobalDb(store, SYS_UID, DB_FIELD, () => ({
    guardRanks: {},
    personalRanks: {},
    guildRanks: {},
  }));
}

export { saveGlobalDb };

/** 在全服守卫榜单中记录/刷新当前玩家伤害 */
export function recordGuardRank(store, player, guardState) {
  if (!store || !player?.id) return [];
  const { acc, db } = loadTowerdefDb(store);
  if (!db.guardRanks || typeof db.guardRanks !== "object") db.guardRanks = {};
  const brief = safePlayerBrief(player);
  const key = String(brief.id);
  const prev = db.guardRanks[key];
  const hurt = Math.max(toNum(prev?.hurt, 0), toNum(guardState.selfHurt, 0));
  db.guardRanks[key] = {
    player_id: brief.id,
    server_id: toNum(player.serverId ?? player.server_id, 1),
    name: brief.name,
    level: brief.level,
    hurt,
    state: toNum(guardState.state, 1),
    show: [],
  };
  saveGlobalDb(store, acc);
  return getSortedGuardRanks(store);
}

export function getSortedGuardRanks(store) {
  if (!store) return [];
  const { db } = loadTowerdefDb(store);
  const rows = Object.values(db.guardRanks || {});
  rows.sort((a, b) => toNum(b.hurt, 0) - toNum(a.hurt, 0) || toNum(a.player_id, 0) - toNum(b.player_id, 0));
  return rows.slice(0, 50).map((r, i) => ({
    r2a3nk: clampInt(i + 1, 1, 255),
    p2l3ayer_id: toNum(r.player_id, 0),
    n2a3me: r.name || "",
    h2u3rt: Math.max(0, toNum(r.hurt, 0)),
    s2t3ate: clampInt(r.state, 0, 255),
    l2e3vel: clampInt(r.level, 1, 65535),
    s2h3ow: Array.isArray(r.show) ? r.show : [],
    s2e3rver_id: toNum(r.server_id, 1),
  }));
}

/** 更新塔防个人与公会排行榜 */
export function recordTdRank(store, player, td, ms = Date.now()) {
  if (!store || !player?.id) return;
  const { acc, db } = loadTowerdefDb(store);
  if (!db.personalRanks || typeof db.personalRanks !== "object") db.personalRanks = {};
  if (!db.guildRanks || typeof db.guildRanks !== "object") db.guildRanks = {};
  const brief = safePlayerBrief(player);
  const pid = String(brief.id);
  const clearedCount = Object.values(td.stages || {}).filter((s) => toNum(s?.pass_status, 0) >= 1).length;
  const scoreStage = Math.max(toNum(td.stageId, 0), clearedCount > 0 ? toNum(td.stageId, 0) : 0);
  const prev = db.personalRanks[pid];
  const bestStage = Math.max(toNum(prev?.stage_id, 0), scoreStage);
  db.personalRanks[pid] = {
    player_id: brief.id,
    server_id: toNum(player.serverId ?? player.server_id, 1),
    name: brief.name,
    lev: brief.level,
    stage_id: bestStage,
    guild_id: brief.guildId,
    guild_name: brief.guildName,
    officer: Math.max(1, toNum(player?.state?.economy?.officer?.level, 1)),
    updatedAt: Math.floor(Number(ms) / 1000),
  };

  // 重新汇总公会榜（基于当前已记录的个人最高关）
  const guildAgg = {};
  for (const row of Object.values(db.personalRanks)) {
    const gid = toNum(row?.guild_id, 0);
    if (gid <= 0) continue;
    const gkey = String(gid);
    if (!guildAgg[gkey]) {
      guildAgg[gkey] = {
        guild_id: gid,
        server_id: toNum(row.server_id, 1),
        name: row.guild_name || `公会${gid}`,
        flag: 1,
        score: 0,
      };
    }
    guildAgg[gkey].score += Math.max(0, toNum(row.stage_id, 0) - DEFAULT_STAGE_ID + 1);
  }
  db.guildRanks = guildAgg;
  saveGlobalDb(store, acc);
}

export function getSortedTdPersonalRanks(store, selfPlayerId) {
  if (!store) return { list: [], pos: 0 };
  const { db } = loadTowerdefDb(store);
  const rows = Object.values(db.personalRanks || {});
  rows.sort((a, b) => toNum(b.stage_id, 0) - toNum(a.stage_id, 0) || toNum(a.updatedAt, 0) - toNum(b.updatedAt, 0));
  let pos = 0;
  const list = rows.slice(0, 100).map((r, i) => {
    const rank = i + 1;
    if (toNum(r.player_id, 0) === toNum(selfPlayerId, -1)) pos = rank;
    return {
      player_id: toNum(r.player_id, 0),
      server_id: toNum(r.server_id, 1),
      name: r.name || "",
      lev: clampInt(r.lev, 1, 65535),
      show: [],
      stage_id: toNum(r.stage_id, 0),
      pos: rank,
      officer: clampInt(r.officer, -128, 127),
    };
  });
  return { list, pos };
}

export function getSortedTdGuildRanks(store, selfGuildId) {
  if (!store) return { list: [], pos: 0, score: 0 };
  const { db } = loadTowerdefDb(store);
  const rows = Object.values(db.guildRanks || {});
  rows.sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0) || toNum(a.guild_id, 0) - toNum(b.guild_id, 0));
  let pos = 0;
  let score = 0;
  const list = rows.slice(0, 100).map((r, i) => {
    const rank = i + 1;
    if (toNum(selfGuildId, 0) > 0 && toNum(r.guild_id, 0) === toNum(selfGuildId, 0)) {
      pos = rank;
      score = toNum(r.score, 0);
    }
    return {
      guild_id: toNum(r.guild_id, 0),
      server_id: toNum(r.server_id, 1),
      name: r.name || "",
      flag: clampInt(r.flag, -128, 127),
      score: toNum(r.score, 0),
    };
  });
  return { list, pos, score };
}

/** 构造玩家 TD 武器/技能/装备上限常量 */
export const TD_LIMITS = Object.freeze({
  maxEquipLev: (cfg) => toNum(readConfig(cfg, "td_equip_cfg")?.["1"]?.m2a3x_lev?.v2a3l, DEFAULT_MAX_EQUIP_LEV),
  maxWeaponStar: (cfg) => toNum(readConfig(cfg, "td_weapon_cfg")?.["1"]?.m2a3x_star?.v2a3l, DEFAULT_MAX_WEAPON_STAR),
  maxSkillStar: (cfg) => toNum(readConfig(cfg, "td_skill_star_cfg")?.["1"]?.m2a3x_star?.v2a3l, DEFAULT_MAX_SKILL_STAR),
  maxMagicLv: (cfg) => toNum(readConfig(cfg, "td_magic_cfg")?.["1"]?.["1"]?.v2a3l, DEFAULT_MAX_MAGIC_LV),
  maxPower: (cfg) => toNum(getTdConst(cfg, "max_power", DEFAULT_MAX_POWER), DEFAULT_MAX_POWER),
  hangUpMaxHours: (cfg) => toNum(getTdConst(cfg, "hang_up_max_hours", DEFAULT_HANG_UP_MAX_HOURS), DEFAULT_HANG_UP_MAX_HOURS),
  rapidMaxTimes: (cfg) => toNum(getTdConst(cfg, "rapid_max_times", DEFAULT_RAPID_MAX_TIMES), DEFAULT_RAPID_MAX_TIMES),
  guardChallengeTimes: (cfg) => toNum(getGuardConst(cfg, "challenge_times", DEFAULT_GUARD_CHALLENGE_TIMES), DEFAULT_GUARD_CHALLENGE_TIMES),
});

/** 将物品安全添加到 core.bag（宝石等带词条实例强制独立 UID） */
export function addUniqueTdBagItem(ctx, baseId, exattr = [], num = 1) {
  const { core } = ensureCore(ctx.player, ctx.config);
  return addBagItem(core, baseId, num, ctx.config, {
    forceNew: true,
    allowOverflow: true,
    exattr: normalizeExattrPairs(exattr, "kv"),
  });
}

/** 在 core.bag 中查找 TD 装备或宝石 */
export function findTdBagItem(ctx, idOrUid, expectedClass = 0) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const target = toNum(idOrUid, 0);
  if (target <= 0) return { core, item: null };
  let item = core.bag.items.find((it) => toNum(it.i2d, 0) === target) || null;
  if (!item) {
    item = core.bag.items.find((it) => {
      if (toNum(it.b2a3se_id, 0) !== target) return false;
      if (!expectedClass) return true;
      return toNum(getItemCfg(ctx.config, it.b2a3se_id)?.c2l3ass, 0) === expectedClass;
    }) || null;
  }
  if (item && expectedClass && toNum(getItemCfg(ctx.config, item.b2a3se_id)?.c2l3ass, 0) !== expectedClass) {
    return { core, item: null };
  }
  return { core, item };
}

/** 从 core.bag 中移除 1 个指定 uid 的物品（或扣减堆叠数量 1） */
export function removeOneBagEntry(core, item) {
  if (!item) return false;
  const idx = core.bag.items.indexOf(item);
  if (idx < 0) return false;
  const n = toNum(item.n2u3m, 1);
  if (n > 1) {
    item.n2u3m = n - 1;
  } else {
    core.bag.items.splice(idx, 1);
  }
  return true;
}

export { ensureCore, bagCount };
