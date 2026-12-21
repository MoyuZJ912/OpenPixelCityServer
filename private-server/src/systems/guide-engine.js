// 新账号引导引擎（g4u5ide_cfg）。
//
// 客户端 GuideCtrl 只接收 16010 的 t2r3igger_list，不评估条件；条件必须在服务端评估。
// 这里按 g4u5ide_cfg[1] 的顺序逐个触发主引导（t2y3pe=1）：
//   - 只推进当前最靠前且未完成的引导；前一个未完成/条件未满足时不跳过；
//   - 条件支持：main_task_*、kill_arch_mon、l2e3v、build_arch、主关卡（guard id /
//     m2a3in_guard）、货币/道具数量（数字 key）；
//   - 未支持的条件（公会/9999 哨兵等）返回 false，引导链会停在该节点，不会误触发。
//
// 16010 只需读取当前节点；事件驱动（16011 完成、击杀、任务推进/领奖、建造修复）后调用
// syncGuideTriggers，只有节点变化时才主动推送 16010。
import { ensureCore, toInt, readConfig, bagCount, CURRENCY_NAMES } from "./core/state.js";

const GUIDE_CFG = "g4u5ide_cfg";
const MAIN_TASK_CFG = "main_task_cfg";
const GUARD_CFG = "m4a5in_guard_cfg";
const ITEM_CFG = "i4t5em_cfg";

function table(config, name) {
  try {
    if (config && typeof config.get === "function") return config.get(name);
  } catch {
    // 配置缺失时由调用方走空表
  }
  return undefined;
}

function int(v, fallback = 0) {
  return v === undefined || v === null ? fallback : toInt(v, fallback);
}

export function ensureGuideState(player) {
  if (!player || typeof player !== "object") return { guides: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.battle || typeof player.state.battle !== "object") player.state.battle = {};
  let guides = player.state.battle.guides;
  let changed = false;
  if (!guides || typeof guides !== "object") {
    guides = { completed: {}, current: 0 };
    player.state.battle.guides = guides;
    changed = true;
  }
  if (!guides.completed || typeof guides.completed !== "object") {
    guides.completed = {};
    changed = true;
  }
  if (guides.current === undefined) {
    guides.current = 0;
    changed = true;
  }
  return { guides, changed };
}

export function isGuideCompleted(player, id) {
  const { guides } = ensureGuideState(player);
  return !!(guides && guides.completed && guides.completed[String(int(id, 0))]);
}

function guideRows(config) {
  const cfg = table(config, GUIDE_CFG);
  const rows = cfg && cfg["1"];
  if (!rows || typeof rows !== "object") return [];
  return Object.values(rows)
    .filter((row) => row && row.i2d !== undefined && int(row.t2y3pe, 0) === 1)
    .sort((a, b) => int(a.i2d) - int(b.i2d));
}

function mainRows(config) {
  const cfg = table(config, MAIN_TASK_CFG);
  const rows = cfg && cfg["2"];
  if (!rows || typeof rows !== "object") return [];
  return Object.values(rows)
    .filter((row) => row && row.t2a3sk_id !== undefined)
    .sort((a, b) => int(a.t2a3sk_id) - int(b.t2a3sk_id));
}

function officerLevel(player) {
  const v = player && player.state && player.state.economy && player.state.economy.officer;
  return Math.max(1, int(v && v.level, 1));
}

const ARCH_CFG = "architecture_cfg";
const OFFICER_CFG = "o4f5ficer_cfg";
const buildingTaskCache = new WeakMap();

function archNameMap(config) {
  const arch = table(config, ARCH_CFG);
  const defs = arch && arch["2"];
  const map = new Map();
  if (defs && typeof defs === "object") {
    for (const [id, row] of Object.entries(defs)) {
      if (row && row.n2a3me) map.set(String(row.n2a3me), int(id, 0));
    }
  }
  return map;
}

function parseBuildingTaskDesc(desc, nameToId) {
  const s = String(desc || "");
  if (!s || !nameToId || !nameToId.size) return null;
  const up = s.match(/升级(\d+)座(.+?)至(\d+)级/);
  if (up) {
    const archId = nameToId.get(up[2]);
    if (archId > 0) return { kind: "upgrade", archId, needLv: Math.max(1, int(up[3], 1)) };
  }
  const rep = s.match(/(?:完成(\d+)座(.+?)的(?:修复|建造)|修复(\d+)座(.+?))(?:。|$)/);
  if (rep) {
    const archId = nameToId.get(rep[2] || rep[4]);
    if (archId > 0) return { kind: "repair", archId, needLv: 1 };
  }
  return null;
}

/** 从 main_task_cfg[2] / o4f5ficer_cfg[2] 解析建筑 id -> 任务类型映射（含修复/建造/雕塑/升级）。 */
export function buildingTaskTypesForArch(config, archId, kind = "repair") {
  const id = int(archId, 0);
  if (!id || !config || typeof config !== "object") return [];
  let index = buildingTaskCache.get(config);
  if (!index) {
    index = { names: archNameMap(config), byArch: new Map() };
    const register = (taskType, meta) => {
      if (!taskType || !meta) return;
      let entry = index.byArch.get(meta.archId);
      if (!entry) {
        entry = { repair: new Set(), upgrade: new Set() };
        index.byArch.set(meta.archId, entry);
      }
      entry[meta.kind].add(taskType);
    };
    const mainCfg = table(config, MAIN_TASK_CFG);
    for (const row of Object.values((mainCfg && mainCfg["2"]) || {})) {
      if (!row) continue;
      register(int(row.t2a3sk_type, 0), parseBuildingTaskDesc(row.d2e3sc, index.names));
    }
    const offCfg = table(config, OFFICER_CFG);
    for (const row of Object.values((offCfg && offCfg["2"]) || {})) {
      if (!row) continue;
      register(int(row.t2a3sk_type, 0), parseBuildingTaskDesc(row.t2i3ps, index.names));
    }
    buildingTaskCache.set(config, index);
  }
  const entry = index.byArch.get(id);
  if (!entry) return [];
  return [...(kind === "upgrade" ? entry.upgrade : entry.repair)];
}

export function sumCompletedBuildingProsperity(player) {
  const city = player && player.state && player.state.battle && player.state.battle.city;
  const list = city && Array.isArray(city.buildings) ? city.buildings : [];
  let sum = 0;
  for (const b of list) {
    if (b && int(b.state, 0) >= 8) sum += Math.max(0, int(b.prosperity, 0));
  }
  return sum;
}

function countCompletedBuildings(player, archId, minLv) {
  const city = player && player.state && player.state.battle && player.state.battle.city;
  if (!city || typeof city !== "object") return 0;
  let count = 0;
  for (const list of [city.buildings, city.packed]) {
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      if (b && int(b.id, 0) === archId && int(b.state, 0) >= 8 && int(b.level, 0) >= minLv) {
        count += 1;
      }
    }
  }
  return count;
}

/** 与 task.js / officer.js 共用的状态派生值；返回 null 表示沿用持久化 progress。 */
export function deriveMainTaskValue(player, config, row, core) {
  const type = int(row && row.t2a3sk_type, 0);
  if (type === 86) return Math.max(1, int(player && player.level, 1));
  if (type === 81 || type === 100) return officerLevel(player);
  if (type === 1) {
    const guard = int(player && player.state && player.state.battle && player.state.battle.mainline &&
      player.state.battle.mainline.guard, 0);
    return guard > 0 ? guard : null;
  }
  if (type === 108) {
    const curProsp = Math.max(0, int(core && core.currency && core.currency.prosperity, 0));
    const total = Math.max(curProsp, sumCompletedBuildingProsperity(player));
    return total > 0 ? total : null;
  }
  if (type === 102) {
    const prospLv = int(player && player.state && player.state.miscExt &&
      player.state.miscExt.city && player.state.miscExt.city.prosperityLv, 0);
    return prospLv > 0 ? prospLv : null;
  }
  if (type === 83) {
    const unlocked = player && player.state && player.state.battle &&
      player.state.battle.areas && player.state.battle.areas.unlocked;
    if (!unlocked || typeof unlocked !== "object") return null;
    let count = 0;
    for (const [k, v] of Object.entries(unlocked)) {
      if (v && int(k, 0) > 0 && int(k, 0) !== 99) count += 1;
    }
    return count > 0 ? count : null;
  }
  if (type === 84) {
    const types = player && player.state && player.state.economy &&
      player.state.economy.recruit && player.state.economy.recruit.types;
    if (!types || typeof types !== "object") return null;
    let sum = 0;
    for (const st of Object.values(types)) {
      sum += Math.max(0, int(st && st.sum_count, 0));
    }
    return sum > 0 ? sum : null;
  }
  if (type === 105) {
    const ml = player && player.state && player.state.battle && player.state.battle.mainline;
    const rewarded = ml && Array.isArray(ml.rewarded) ? ml.rewarded.length : 0;
    const chapter = int(ml && ml.chapter, 0);
    const total = Math.max(rewarded, chapter);
    return total > 0 ? total : null;
  }
  if (type === 106) {
    const heroes = (core && core.heroes && Array.isArray(core.heroes.list)) ? core.heroes.list : [];
    const equipped = heroes.reduce((sum, h) => sum + (Array.isArray(h && h.e2q3uip_list) ? h.e2q3uip_list.length : 0), 0);
    return equipped > 0 ? equipped : null;
  }
  if (type === 79) {
    // 生产进驻：直接统计主城所有建筑当前已进驻的英雄总数，确保任务出现前提前进驻也能立即识别。
    const city = player && player.state && player.state.battle && player.state.battle.city;
    if (!city || typeof city !== "object") return 0;
    const seen = new Set();
    for (const list of [city.buildings, city.packed]) {
      if (!Array.isArray(list)) continue;
      for (const b of list) {
        const hs = b && Array.isArray(b.heroes) ? b.heroes : [];
        for (const h of hs) {
          const hid = int(h && h.hero_id, 0);
          if (hid > 0) seen.add(hid);
        }
      }
    }
    return seen.size > 0 ? seen.size : null;
  }
  if (type === 80) {
    const desc = String((row && row.d2e3sc) || "");
    const m = desc.match(/(\d+)\s*级英雄/);
    if (!m) return null;
    const need = Math.max(1, int(m[1], 1));
    const heroes = (core && core.heroes && Array.isArray(core.heroes.list)) ? core.heroes.list : [];
    return heroes.filter((h) => int(h && h.l2e3vel, 1) >= need).length;
  }
  if (type >= 2 && type <= 76) {
    const desc = String((row && (row.d2e3sc || row.t2i3ps)) || "");
    if (desc) {
      const meta = parseBuildingTaskDesc(desc, archNameMap(config));
      if (meta) {
        const count = countCompletedBuildings(player, meta.archId, meta.needLv);
        return count > 0 ? count : null;
      }
    }
  }
  return null;
}

function currentMainTask(player, config, core) {
  const rows = mainRows(config);
  if (!core || !core.tasks || !core.tasks.guide) return null;
  const claimed = core.tasks.guide.claimed || {};
  const progressMap = core.tasks.guide.progress || {};
  for (const row of rows) {
    const id = int(row.t2a3sk_id);
    if (claimed[String(id)]) continue;
    const target = Math.max(1, int(row.v2a3l, 1));
    const derived = deriveMainTaskValue(player, config, row, core);
    const stored = Math.max(0, int(progressMap[String(id)], 0));
    const progress = Math.min(target, derived === null ? stored : Math.max(0, derived));
    return {
      id,
      row,
      type: int(row.t2a3sk_type, 0),
      target,
      progress,
      status: progress >= target ? 1 : 0,
    };
  }
  return null;
}

function countCurrency(core, id) {
  const name = CURRENCY_NAMES[id];
  if (!name) return null;
  return Math.max(0, int(core && core.currency && core.currency[name], 0));
}

function itemExists(config, id) {
  const cfg = table(config, ITEM_CFG);
  const goods = cfg && cfg.g2o3odsData;
  return !!(goods && goods[String(id)]);
}

function buildingBuilt(player, buildId) {
  const city = player && player.state && player.state.battle && player.state.battle.city;
  const list = city && Array.isArray(city.buildings) ? city.buildings : [];
  return list.some((b) => b && int(b.id, 0) === buildId && int(b.state, 0) >= 2);
}

function conditionTrue(ctx, key, rawValue, currentTask) {
  const value = rawValue === undefined || rawValue === null ? "" : String(rawValue);
  if (value === "") return true;
  const n = Number(value);
  const numeric = Number.isFinite(n) ? Math.trunc(n) : null;
  const core = ctx.core;
  switch (key) {
    case "l2e3v":
      return numeric === null ? true : int(ctx.player.level, 1) >= numeric;
    case "main_task_no_fin":
      return currentTask && currentTask.id === numeric;
    case "main_task_doing":
    case "main_task_no_reward":
      return currentTask && currentTask.id === numeric && currentTask.status === 1;
    case "main_task":
      return currentTask && currentTask.id === numeric;
    case "kill_arch_mon": {
      const counters = core && core.tasks && core.tasks.guide && core.tasks.guide.counters;
      return int(counters && counters.kill_arch_mon, 0) >= (numeric === null ? 0 : numeric);
    }
    case "build_arch":
      return numeric !== null && buildingBuilt(ctx.player, numeric);
    case "m2a3in_guard":
      // 主关卡条件：100280 之后的引导按玩家已通关的 guard 进度判断。
      // 空字符串在上面的通用空值检查中已返回 true，保持旧节点兼容。
      if (/^\d+$/.test(value)) {
        const st = ctx.player && ctx.player.state && ctx.player.state.battle
          ? ctx.player.state.battle.mainline
          : null;
        return int(st && st.guard, 0) >= int(value, 0);
      }
      return false;
    case "n2o3_join_guild":
    case "j2o3in_guild":
    case "i2t3em":
      // 公会/自定义物品条件尚未接入；保留 false，避免误触发。
      if (key === "i2t3em" && value === "") return true;
      return false;
    case "9999":
      return false;
    default:
      break;
  }
  // 数值 key：先识别主关卡 ID（m4a5in_guard_cfg[3]），再识别货币/道具 ID。
  if (/^\d+$/.test(key)) {
    const guardCfg = table(ctx.config, GUARD_CFG);
    const guards = guardCfg && guardCfg["3"];
    if (guards && guards[key]) {
      // 数字 key 若是主线 guard：进度是“最后已通关 guard”，>= 条件即满足。
      const st = ctx.player && ctx.player.state && ctx.player.state.battle
        ? ctx.player.state.battle.mainline
        : null;
      return int(st && st.guard, 0) >= int(key, 0);
    }
    const id = Number(key);
    const cur = countCurrency(core, id);
    if (cur !== null) return cur >= (numeric === null ? 0 : numeric);
    if (itemExists(ctx.config, id)) return bagCount(core, id) >= (numeric === null ? 0 : numeric);
    return false;
  }
  return false;
}

function guideEligible(ctx, row, currentTask) {
  const cond = row && row.c2o3nditions;
  if (!cond || typeof cond !== "object" || Array.isArray(cond)) return true;
  const hasLevelRange = Object.prototype.hasOwnProperty.call(cond, "l2e3v") && String(cond.l2e3v ?? "") === "";
  for (const [key, value] of Object.entries(cond)) {
    if (hasLevelRange && /^\d+$/.test(key)) {
      const minLv = int(key, 0);
      if (int(ctx.player?.level, 1) < minLv) return false;
      continue;
    }
    if (!conditionTrue(ctx, key, value, currentTask)) return false;
  }
  return true;
}

function isGuideObsoleteByClaimedTask(row, core) {
  const cond = row && row.c2o3nditions;
  if (!cond || typeof cond !== "object" || Array.isArray(cond)) return false;
  const claimed = core && core.tasks && core.tasks.guide && core.tasks.guide.claimed;
  if (!claimed || typeof claimed !== "object") return false;
  for (const key of ["main_task_no_fin", "main_task_doing", "main_task_no_reward", "main_task"]) {
    const raw = cond[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const tid = int(raw, 0);
    if (tid > 0 && claimed[String(tid)]) return true;
  }
  return false;
}

function isObsoleteFinishRepairGuide(row, player, config) {
  const cond = row && row.c2o3nditions;
  if (!cond || typeof cond !== "object" || !cond.main_task_doing) return false;
  const g2 = table(config, GUIDE_CFG)?.["2"];
  if (!g2 || typeof g2 !== "object") return false;
  const mainId = int(row.i2d, 0);
  const step1 = Object.values(g2).find(
    (s) => s && int(s.m2a3inId, 0) === mainId && int(s.s2t3ep, 0) === 1,
  );
  if (!step1) return false;
  const linkId = int(step1.l2i3nk, 0);
  const isRepairDonePrompt = (linkId >= 8800 && linkId <= 8899) || /完成修复|看看成果/.test(String(step1.t2e3xt || ""));
  if (!isRepairDonePrompt) return false;
  const m = String(step1.p2a3th || "").match(/staticfloor\/(\d+)$/);
  if (!m) return false;
  const uid = int(m[1], 0);
  const city = player && player.state && player.state.battle && player.state.battle.city;
  if (!city || !Array.isArray(city.buildings)) return false;
  const b = city.buildings.find((x) => x && int(x.uid, 0) === uid);
  return !!(b && int(b.state, 0) === 8 && int(b.level, 0) >= 1);
}

function nextGuide(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return null;
  const { core } = r;
  const evalCtx = { ...ctx, core };
  ensureGuideState(ctx.player);
  const currentTask = currentMainTask(ctx.player, ctx.config, core);
  const completed = (ctx.player.state.battle.guides && ctx.player.state.battle.guides.completed) || {};
  for (const row of guideRows(ctx.config)) {
    const id = int(row.i2d);
    if (completed[String(id)]) continue;
    if (isGuideObsoleteByClaimedTask(row, core)) continue;
    // 100095(113)/100115(107)/100175(117)/100235(101) 等「完成修复」引导指向废墟(state=3)，
    // 若对应建筑已被 13303 自动结算为 state=8，跳过以免玩家点开完工界面被下一条 force 引导遮住关闭按钮。
    if (isObsoleteFinishRepairGuide(row, ctx.player, ctx.config)) continue;
    if (guideEligible(evalCtx, row, currentTask)) return { id, row };
    // 按 g4u5ide_cfg 顺序推进：当前节点条件未满足/不支持时停止，不跳到后续节点。
    return null;
  }
  return null;
}

/** 16010 回包：当前唯一可触发的引导（已由服务端按顺序/条件筛选）。 */
export function guideTriggerView(ctx) {
  if (!ctx.player) return { t2r3igger_list: [] };
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return { t2r3igger_list: [] };
  const { guides, changed } = ensureGuideState(ctx.player);
  const next = nextGuide(ctx);
  const id = next ? next.id : 0;
  const currentChanged = guides.current !== id;
  if (currentChanged) guides.current = id;
  if (changed || r.changed || currentChanged) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  }
  return { t2r3igger_list: next ? [{ i2d: id }] : [] };
}

export function markGuideCompleted(ctx, id) {
  if (!ctx.player) return false;
  const { guides, changed } = ensureGuideState(ctx.player);
  const gid = int(id, 0);
  if (gid > 0) guides.completed[String(gid)] = 1;
  guides.current = 0;
  try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
  return changed || gid > 0;
}

/**
 * 事件后重新计算当前引导，并把变化后的 16010 推给客户端。
 * 返回 {changed,id}；id=0 表示当前没有满足顺序/条件的引导。
 */
export function syncGuideTriggers(ctx, opts = {}) {
  if (!ctx || !ctx.player) return { changed: false, id: 0 };
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return { changed: false, id: 0 };
  const { guides, changed } = ensureGuideState(ctx.player);
  const next = nextGuide(ctx);
  const id = next ? next.id : 0;
  let outChanged = false;
  if (guides.current !== id) {
    guides.current = id;
    outChanged = true;
  }
  if (changed || r.changed || outChanged || opts.force) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
  }
  if (outChanged && opts.send !== false && typeof ctx.send === "function") {
    ctx.send(16010, { t2r3igger_list: next ? [{ i2d: id }] : [] });
  }
  return { changed: outChanged, id };
}

export const _internal = { guideRows, mainRows, nextGuide, currentMainTask, conditionTrue };
