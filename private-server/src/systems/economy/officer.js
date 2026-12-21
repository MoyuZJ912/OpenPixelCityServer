// 官职/领地（16500/16501/16502，group-assignment: economy）。
//
// 客户端 Bc1cgzsj 模型（officialmdl）：
//   curOfId = 16500.i2d（当前官职/领地等级；新号从 1 开始）
//   当前任务 = ofData[curOfId + 1].gzrw（等级 1 时是 o4f5ficer_cfg[1][2].t2a3sk_list=201..204）
//   升级条件 = city_exp（货币/道具 36）>= ofData[curOfId].upgrade；
//       4/8/12... 是累计门槛，升级不扣 city_exp（xkfFrNews 的进度条按累计值计算）。
// 16501 领任务奖励（奖励含 {36,1} 城市经验），16502 升级并返回 level。
const PATH = "systems/economy/officer.js";

import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  grantRewards,
  pushRewardTip,
} from "../core/state.js";
import { recordMainTaskEvent } from "../core/task.js";
import { syncGuideTriggers, deriveMainTaskValue } from "../guide-engine.js";
import { playerInfo } from "../core/player.js";
import { configIndex, pushBattlePassMapping } from "../battle/common.js";

const MAX_OFFICER_LEVEL = 40;

function table(config, name) {
  try {
    if (config && typeof config.get === "function") return config.get(name);
  } catch {
    // ignore
  }
  return undefined;
}

function ensureOfficer(player) {
  if (!player || typeof player !== "object") return { officer: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.economy || typeof player.state.economy !== "object") player.state.economy = {};
  let officer = player.state.economy.officer;
  let changed = false;
  if (!officer || typeof officer !== "object") {
    officer = { level: 1, progress: {}, claimed: {} };
    player.state.economy.officer = officer;
    changed = true;
  }
  const level = toInt(officer.level, 1);
  if (level < 1) {
    officer.level = 1;
    changed = true;
  }
  if (!officer.progress || typeof officer.progress !== "object") {
    officer.progress = {};
    changed = true;
  }
  if (!officer.claimed || typeof officer.claimed !== "object") {
    officer.claimed = {};
    changed = true;
  }
  return { officer, changed };
}

function configParts(config) {
  const cfg = table(config, "o4f5ficer_cfg") || {};
  const levels = cfg["1"] && typeof cfg["1"] === "object" ? cfg["1"] : {};
  const taskCfg = cfg["2"] && typeof cfg["2"] === "object" ? cfg["2"] : {};
  return { levels, taskCfg };
}

function maxLevelOf(levels) {
  let max = 1;
  for (const key of Object.keys(levels)) {
    const n = toInt(key, 0);
    if (n > max) max = n;
  }
  return Math.min(MAX_OFFICER_LEVEL, max);
}

function activeLevelOf(level, maxLevel) {
  return level < maxLevel ? level + 1 : level;
}

function taskIdsOf(levelRow) {
  if (!levelRow || !levelRow.t2a3sk_list) return [];
  return String(levelRow.t2a3sk_list)
    .split(",")
    .map((x) => toInt(x, 0))
    .filter((x) => x > 0);
}

function activeTasks(player, config, officer, core) {
  const { levels, taskCfg } = configParts(config);
  const maxLevel = maxLevelOf(levels);
  const level = Math.max(1, Math.min(maxLevel, toInt(officer.level, 1)));
  const activeLevel = activeLevelOf(level, maxLevel);
  const row = levels[String(activeLevel)] || {};
  return {
    level,
    maxLevel,
    activeLevel,
    currentRow: levels[String(level)] || {},
    nextRow: levels[String(level + 1)] || null,
    tasks: taskIdsOf(row).map((id) => taskCfg[String(id)] || { t2a3sk_id: id }),
  };
}

function officerTaskProgress(player, config, row, officer, core) {
  const id = toInt(row.t2a3sk_id, 0);
  const limit = Math.max(1, toInt(row.l2i3mit, 1));
  const derived = deriveMainTaskValue(player, config, row, core);
  const stored = Math.max(0, toInt(officer.progress[String(id)], 0));
  const value = derived === null ? stored : Math.max(0, derived);
  return Math.min(limit, value);
}

function officerView(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return { i2d: 1, t2a3sk_list: [], t2a3sk_gain: [] };
  const { core } = r;
  const { officer, changed } = ensureOfficer(ctx.player);
  const { levels, taskCfg } = configParts(ctx.config);
  const maxLevel = maxLevelOf(levels);
  if (toInt(officer.level, 1) > maxLevel) {
    officer.level = maxLevel;
  }
  const active = activeTasks(ctx.player, ctx.config, officer, core);
  const taskList = active.tasks
    .map((row) => ({
      t2a3sk_id: toInt(row.t2a3sk_id, 0),
      t2a3sk_val: officerTaskProgress(ctx.player, ctx.config, row, officer, core),
    }))
    .sort((a, b) => b.t2a3sk_id - a.t2a3sk_id);
  const gained = Object.keys(officer.claimed)
    .filter((id) => officer.claimed[id])
    .map((id) => ({ t2a3sk_id: toInt(id, 0) }))
    .sort((a, b) => a.t2a3sk_id - b.t2a3sk_id);
  if (changed || r.changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
  }
  return { i2d: active.level, t2a3sk_list: taskList, t2a3sk_gain: gained };
}

function pushPlayerInfo(ctx) {
  if (typeof ctx.send !== "function") return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch {
    // 客户端数据刷新失败不应影响领奖回包
  }
}

/**
 * 官职任务事件推进：领取生产/进驻/修复仓库等当前等级任务。
 * 条件进度已由任务视图按状态派生（86 魔王等级等）；其余按次数累加。
 */
export function recordOfficerTaskEvent(ctx, type, value = 1, opts = {}) {
  if (!ctx || !ctx.player) return { changed: false };
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return { changed: false };
  const { core } = r;
  const { officer, changed: stateChanged } = ensureOfficer(ctx.player);
  const active = activeTasks(ctx.player, ctx.config, officer, core);
  const t = toInt(type, 0);
  const raw = value === undefined ? 1 : toInt(value, 0);
  let changed = stateChanged || r.changed;
  const maxTypes = new Set([80, 81, 85, 86, 88, 100, 102, 108]);
  for (const row of active.tasks) {
    const id = toInt(row.t2a3sk_id, 0);
    if (officer.claimed[String(id)]) continue;
    if (toInt(row.t2a3sk_type, 0) !== t) continue;
    const limit = Math.max(1, toInt(row.l2i3mit, 1));
    const old = Math.max(0, toInt(officer.progress[String(id)], 0));
    const mode = opts.mode || (maxTypes.has(t) ? "max" : "add");
    let next = old;
    if (mode === "max") next = Math.min(limit, Math.max(old, raw));
    else if (mode === "set") next = Math.min(limit, Math.max(0, raw));
    else next = Math.min(limit, old + Math.max(0, raw));
    if (next !== old) {
      officer.progress[String(id)] = next;
      changed = true;
    }
  }
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
  }
  if (changed && opts.push !== false && typeof ctx.send === "function") {
    ctx.send(16500, officerView(ctx));
  }
  if (opts.sync !== false) syncGuideTriggers(ctx);
  return { changed };
}

export function registerOfficer(dispatch) {
  dispatch.register(16500, (ctx) => officerView(ctx), {
    status: "implemented",
    path: PATH,
    note: "16500 官职/领地任务：按等级动态返回当前任务/进度/已领（新号 i2d=1、201-204；204=当前魔王等级）",
  });

  dispatch.register(16501, (ctx) => {
    const r = ensureCore(ctx.player, ctx.config);
    if (!r) return { c2o3de: 0, m2s3g: "未进入角色", t2a3sk_id: toInt(ctx.data.t2a3sk_id, 0) };
    const { core } = r;
    const { officer, changed: stateChanged } = ensureOfficer(ctx.player);
    const id = toInt(ctx.data.t2a3sk_id, 0);
    const active = activeTasks(ctx.player, ctx.config, officer, core);
    const row = active.tasks.find((x) => toInt(x.t2a3sk_id, 0) === id);
    if (!row) {
      return { c2o3de: 0, m2s3g: "任务不属于当前官职等级", t2a3sk_id: id };
    }
    if (officer.claimed[String(id)]) {
      return { c2o3de: 0, m2s3g: "任务奖励已领取", t2a3sk_id: id };
    }
    const limit = Math.max(1, toInt(row.l2i3mit, 1));
    if (officerTaskProgress(ctx.player, ctx.config, row, officer, core) < limit) {
      return { c2o3de: 0, m2s3g: "任务未完成", t2a3sk_id: id };
    }
    const rewards = parseGain(String(row.g2a3in || ""));
    if (rewards.length) grantRewards(core, rewards, ctx.config);
    officer.claimed[String(id)] = 1;
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
    const view = officerView(ctx);
    const response = { c2o3de: 1, m2s3g: "领取成功", t2a3sk_id: id };
    if (typeof ctx.reply === "function") {
      ctx.reply(response);
      if (typeof ctx.send === "function") {
        ctx.send(16500, view);
        pushPlayerInfo(ctx);
        pushRewardTip(ctx, rewards, 1);
      }
      syncGuideTriggers(ctx);
      return null;
    }
    if (typeof ctx.send === "function") {
      ctx.send(16500, view);
      pushPlayerInfo(ctx);
      pushRewardTip(ctx, rewards, 1);
    }
    syncGuideTriggers(ctx);
    return response;
  }, {
    status: "implemented",
    path: PATH,
    note: "16501 官职任务领奖：校验当前等级任务/进度，按 g2a3in 发奖（含 city_exp=36），记录已领并刷新 16500/11101",
  });

  dispatch.register(16502, (ctx) => {
    const r = ensureCore(ctx.player, ctx.config);
    if (!r) return { c2o3de: 0, m2s3g: "未进入角色", level: 0 };
    const { core } = r;
    const { officer } = ensureOfficer(ctx.player);
    const { levels } = configParts(ctx.config);
    const maxLevel = maxLevelOf(levels);
    const level = Math.max(1, Math.min(maxLevel, toInt(officer.level, 1)));
    const currentRow = levels[String(level)] || {};
    const nextRow = levels[String(level + 1)] || null;
    if (!nextRow) {
      return { c2o3de: 0, m2s3g: "已达最高官职等级", level };
    }
    const need = toInt(currentRow.upgrade, 0);
    const cityExp = Math.max(0, toInt(core.currency.city_exp, 0));
    if (need <= 0 || cityExp < need) {
      return {
        c2o3de: 0,
        m2s3g: need > 0 ? `城市经验不足（${cityExp}/${need}）` : "当前等级不可升级",
        level,
      };
    }
    const nextLevel = level + 1;
    officer.level = nextLevel;
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
    // 主城等级类主线（type 81/100 等）使用官职等级派生；同步 11101 更新 o2f3ficer 并触发引导重算。
    recordMainTaskEvent(ctx, 81, nextLevel, { mode: "max", sync: false });
    recordMainTaskEvent(ctx, 100, nextLevel, { mode: "max", sync: false });
    pushBattlePassMapping(ctx.player, 3, configIndex(ctx.config), ctx, ctx.now || Date.now());
    pushPlayerInfo(ctx);
    syncGuideTriggers(ctx);
    return { c2o3de: 1, m2s3g: "ok", level: nextLevel };
  }, {
    status: "implemented",
    path: PATH,
    note: "16502 领地升级：city_exp(36)>=当前等级 upgrade 门槛（4/8/12...，累计不扣），等级持久化并刷新主线/引导",
  });
}

export default { register: registerOfficer };
