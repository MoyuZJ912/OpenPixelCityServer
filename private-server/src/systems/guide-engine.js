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

/** 与 task.js 共用的状态/等级派生值；返回 null 表示用持久化 progress。 */
export function deriveMainTaskValue(player, config, row, core) {
  const type = int(row && row.t2a3sk_type, 0);
  if (type === 86) return Math.max(1, int(player && player.level, 1));
  if (type === 81 || type === 100) return officerLevel(player);
  if (type === 80) {
    const desc = String((row && row.d2e3sc) || "");
    const m = desc.match(/(\d+)\s*级英雄/);
    if (!m) return null;
    const need = Math.max(1, int(m[1], 1));
    const heroes = (core && core.heroes && Array.isArray(core.heroes.list)) ? core.heroes.list : [];
    return heroes.filter((h) => int(h && h.l2e3vel, 1) >= need).length;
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
  for (const [key, value] of Object.entries(cond)) {
    if (!conditionTrue(ctx, key, value, currentTask)) return false;
  }
  return true;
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
