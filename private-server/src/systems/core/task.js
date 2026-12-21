// systems/core · 主线引导任务(16030/16031) 与 每日活跃任务(16100/16101)
import { ensureCore, toInt, todayKey, parseGain, grantRewards, applyPlayerLevelUp, pushPlayerLevelUp, pushRewardTip, readConfig } from "./state.js";
import { syncGuideTriggers, deriveMainTaskValue } from "../guide-engine.js";
import { playerInfo } from "./player.js";

// 官服 16200 初始回包中的成就/成长任务进度（2026-12-20 抓取）。
const ACHIEVEMENT_TASKS = [
  { m2a3pping: 501, t2a3sk_val: 5 },
  { m2a3pping: 1501, t2a3sk_val: 19 },
  { m2a3pping: 4601, t2a3sk_val: 8085 },
  { m2a3pping: 1417, t2a3sk_val: 1 },
  { m2a3pping: 1201, t2a3sk_val: 1 },
];

function need(ctx) {
  if (!ctx.player) return null;
  return ensureCore(ctx.player, ctx.config);
}

function save(ctx, changed) {
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  }
}

function readConfigTable(ctx, name) {
  return readConfig(ctx.config, name);
}

function pushPlayerInfo(ctx) {
  if (typeof ctx.send !== "function") return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch {
    // ignore
  }
}

// t4a5sk_cfg 的 group 2 是每日活跃任务（含 t2y3pe / t2a3sk_type / t2a3rget / a2c3tive / n2o3rmal_gain）
function dailyTaskRows(ctx) {
  const cfg = readConfigTable(ctx, "t4a5sk_cfg");
  const group = cfg && cfg["2"];
  if (!group || typeof group !== "object") return [];
  return Object.values(group)
    .filter((row) => row && row.t2a3sk_id !== undefined)
    .map((row) => ({
      id: toInt(row.t2a3sk_id, 0),
      name: String(row.t2a3sk_name || ""),
      type: toInt(row.t2y3pe, 1),
      taskType: toInt(row.t2a3sk_type, 0),
      target: Math.max(1, toInt(row.t2a3rget, 1)),
      active: toInt(row.a2c3tive, 0),
      normalGain: String(row.n2o3rmal_gain || ""),
      ratioGain: String(row.r2a3tio_gain || ""),
    }))
    .sort((a, b) => a.id - b.id);
}

// 每日重置 + 自动完成"每日登录"类任务（t2a3sk_type=1）
function ensureActivity(ctx, core) {
  let changed = false;
  const act = core.tasks.activity;
  const today = todayKey();
  if (act.dayKey !== today) {
    act.dayKey = today;
    act.progress = {};
    act.claimed = {};
    act.active = 0;
    changed = true;
  }
  for (const row of dailyTaskRows(ctx)) {
    if (row.type !== 1) continue;
    if (row.taskType === 1 && !act.claimed[row.id]) {
      const prev = toInt(act.progress[row.id], 0);
      if (prev < row.target) {
        act.progress[row.id] = row.target;
        changed = true;
      }
    }
  }
  return changed;
}

function buildActivityView(ctx, core) {
  const rows = dailyTaskRows(ctx);
  const act = core.tasks.activity;
  const make = (row) => ({
    t2a3sk_id: row.id,
    n2u3m: Math.min(32767, toInt(act.progress[row.id], 0)),
    i2s3_get: act.claimed[row.id] ? 1 : 0,
  });
  const daily = rows.filter((r) => r.type === 1).map(make);
  const week = rows.filter((r) => r.type === 2).map(make);
  const all = rows.map((r) => ({
    t2a3sk_id: r.id,
    f2i3x: [],
    r2a3tio: [],
    d2a3te: [],
  }));
  return {
    d2a3ily_list: daily,
    w2e3ek_list: week,
    a2c3tive: Math.max(0, Math.min(32767, toInt(act.active, 0))),
    a2l3l_task_list: all,
    n2e3xt_eight: 0,
    n2e3xt_week_eight: 0,
  };
}

// 主线任务类型中，值表示“当前最大值/等级/数量”的类型；
// 其余类型按事件次数累加。主线任务进度只推进当前未领取的那一条。
const MAIN_TASK_MAX_TYPES = new Set([1, 80, 81, 83, 86, 88, 91, 100, 102, 108]);

function mainTaskRows(ctx) {
  const cfg = readConfigTable(ctx, "main_task_cfg");
  const group = cfg && cfg["2"];
  if (!group || typeof group !== "object") return [];
  return Object.values(group)
    .filter((row) => row && row.t2a3sk_id !== undefined)
    .sort((a, b) => toInt(a.t2a3sk_id, 0) - toInt(b.t2a3sk_id, 0));
}

function mainTaskTarget(row) {
  return Math.max(1, toInt(row && row.v2a3l, 1));
}

function currentMainTask(ctx, core) {
  const claimed = (core.tasks.guide && core.tasks.guide.claimed) || {};
  const progress = (core.tasks.guide && core.tasks.guide.progress) || {};
  for (const row of mainTaskRows(ctx)) {
    const id = toInt(row.t2a3sk_id, 0);
    if (claimed[String(id)]) continue;
    const target = mainTaskTarget(row);
    const stored = Math.max(0, toInt(progress[String(id)], 0));
    const derived = deriveMainTaskValue(ctx.player, ctx.config, row, core);
    const value = Math.min(target, derived === null ? stored : Math.max(0, derived));
    return {
      id,
      row,
      type: toInt(row.t2a3sk_type, 0),
      target,
      progress: value,
      status: value >= target ? 1 : 0,
      claimed: false,
    };
  }
  return null;
}

function buildGuideTaskView(ctx, core) {
  const task = currentMainTask(ctx, core);
  if (!task) return { sign: 0, task_list: [] };
  return {
    sign: task.status === 1 ? 1 : 0,
    task_list: [{
      id: task.id,
      value: Math.min(task.progress, 2147483647),
      target_value: task.target,
      status: task.status,
    }],
  };
}

/**
 * 一次性迁移：旧版 13417 无条件推进主线 101（忽略 architecture2_cfg[6].t2a3sk_id），
 * 导致击杀无任务归属的引导怪 1/2/3 就提前把 101 标为 2/2。
 * 对尚未领取 101 且存在 archMonsters.killed 记录的老存档，按真实 t2a3sk_id===101（4/5）重算进度。
 */
function reconcileTask101FromArchKills(ctx, core) {
  if (!core || !core.tasks || !core.tasks.guide) return false;
  if (!core.migrations || typeof core.migrations !== "object" || Array.isArray(core.migrations)) {
    core.migrations = {};
  }
  if (core.migrations.task101ArchFixV1) return false;
  core.migrations.task101ArchFixV1 = true;

  if (core.tasks.guide.claimed && core.tasks.guide.claimed["101"]) return true;
  const killed = ctx.player && ctx.player.state && ctx.player.state.battle &&
    ctx.player.state.battle.archMonsters && ctx.player.state.battle.archMonsters.killed;
  if (!killed || typeof killed !== "object") return true;
  const killedIds = Object.entries(killed).filter(([, v]) => !!v).map(([k]) => String(toInt(k, 0)));
  if (!killedIds.length) return true;

  const archCfg = readConfigTable(ctx, "architecture2_cfg");
  const monRows = archCfg && archCfg["6"];
  if (!monRows || typeof monRows !== "object") return true;

  let actual = 0;
  for (const id of killedIds) {
    const row = monRows[id];
    if (row && toInt(row.t2a3sk_id, 0) === 101) actual += 1;
  }
  if (!core.tasks.guide.progress || typeof core.tasks.guide.progress !== "object") {
    core.tasks.guide.progress = {};
  }
  const prev = Math.max(0, toInt(core.tasks.guide.progress["101"], 0));
  if (prev !== actual) {
    core.tasks.guide.progress["101"] = actual;
  }
  return true;
}

/** 把状态派生型主线（城市等级/玩家等级/英雄数量等）同步进 progress。 */
export function refreshMainTaskDerived(ctx, opts = {}) {
  const r = need(ctx);
  if (!r) return false;
  const { core } = r;
  const migrated = reconcileTask101FromArchKills(ctx, core);
  const task = currentMainTask(ctx, core);
  if (!task) {
    if (migrated && opts.save !== false) save(ctx, true);
    return migrated;
  }
  const row = task.row;
  const derived = deriveMainTaskValue(ctx.player, ctx.config, row, core);
  if (derived === null) {
    if (migrated && opts.save !== false) save(ctx, true);
    if (migrated && opts.push && typeof ctx.send === "function") {
      ctx.send(16030, buildGuideTaskView(ctx, core));
    }
    return migrated;
  }
  const target = mainTaskTarget(row);
  const value = Math.min(target, Math.max(0, derived));
  const old = toInt(core.tasks.guide.progress[String(task.id)], 0);
  if (value === old) {
    if (migrated && opts.save !== false) save(ctx, true);
    if (migrated && opts.push && typeof ctx.send === "function") {
      ctx.send(16030, buildGuideTaskView(ctx, core));
    }
    return migrated;
  }
  core.tasks.guide.progress[String(task.id)] = value;
  if (opts.save !== false) save(ctx, true);
  if (opts.push && typeof ctx.send === "function") {
    ctx.send(16030, buildGuideTaskView(ctx, core));
  }
  return true;
}

// 16030 主线引导任务列表：只回当前未领取的一条（客户端 mainTaskMdl 无 status=1 时会选择
// task_list 中最后一条 status=0，因此不能把 518 条未来任务一起下发）。
export function guideTaskList(ctx) {
  const r = need(ctx);
  if (!r) return null;
  const { core } = r;
  let changed = r.changed;
  if (refreshMainTaskDerived(ctx, { save: false })) changed = true;
  const view = buildGuideTaskView(ctx, core);
  if (changed) save(ctx, true);
  if (changed) syncGuideTriggers(ctx, { send: false });
  return view;
}

// 16031 领取主线引导任务奖励
export function claimGuideTask(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", id: toInt(ctx.data.id, 0) };
  const { core } = r;
  const id = toInt(ctx.data.id, 0);
  refreshMainTaskDerived(ctx, { save: false });
  const task = currentMainTask(ctx, core);
  if (!task) return { c2o3de: 0, m2s3g: "任务已全部完成", id };
  if (task.id !== id) {
    if (core.tasks.guide.claimed[String(id)]) {
      return { c2o3de: 0, m2s3g: "任务奖励已领取", id };
    }
    return { c2o3de: 0, m2s3g: "任务未开启", id };
  }
  if (core.tasks.guide.claimed[id]) return { c2o3de: 0, m2s3g: "任务奖励已领取", id };
  if (task.progress < task.target) return { c2o3de: 0, m2s3g: "任务未完成", id };
  const rewards = parseGain(String(task.row.g2a3in || ""));
  let lvResult = null;
  if (rewards.length) {
    grantRewards(core, rewards, ctx.config);
    if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, core, ctx.config);
    }
  }
  core.tasks.guide.claimed[String(id)] = 1;
  refreshMainTaskDerived(ctx, { save: false });
  const nextView = buildGuideTaskView(ctx, core);
  save(ctx, true);
  const response = { c2o3de: 1, m2s3g: "领取成功", id };
  if (typeof ctx.reply === "function") {
    ctx.reply(response);
    if (typeof ctx.send === "function") ctx.send(16030, nextView);
    pushPlayerInfo(ctx);
    pushBagRewardsDiff(ctx, core, rewards);
    pushPlayerLevelUp(ctx, lvResult);
    pushRewardTip(ctx, rewards, 1);
    syncGuideTriggers(ctx);
    return null;
  }
  if (typeof ctx.send === "function") ctx.send(16030, nextView);
  pushPlayerInfo(ctx);
  pushBagRewardsDiff(ctx, core, rewards);
  pushPlayerLevelUp(ctx, lvResult);
  pushRewardTip(ctx, rewards, 1);
  syncGuideTriggers(ctx);
  return response;
}

function pushBagRewardsDiff(ctx, core, rewards) {
  if (!ctx || typeof ctx.send !== "function" || !core || !Array.isArray(rewards) || !rewards.length) return;
  try {
    const ids = new Set();
    for (const rw of rewards) {
      const id = toInt(rw && (rw.id ?? rw.b2a3se_id ?? rw.base_id), 0);
      if (id > 0 && !CURRENCY_NAMES[id]) ids.add(id);
    }
    if (!ids.size) return;
    const byType = new Map();
    for (const it of core.bag?.items || []) {
      const bid = toInt(it && it.b2a3se_id, 0);
      if (!ids.has(bid)) continue;
      const t = bagTypeForBase(bid, ctx.config);
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(bagItemView(it));
    }
    for (const [t, list] of byType) ctx.send(11303, { t2y3pe: t, l2i3st: list });
  } catch { /* ignore */ }
}

/**
 * 主线任务事件推进（击杀/建设/生产/进驻/冒险/等级等动作统一入口）。
 * 只推进当前主线任务；82=击杀 arch 怪同时累计引导条件 kill_arch_mon。
 */
export function recordMainTaskEvent(ctx, type, value = 1, opts = {}) {
  const r = need(ctx);
  if (!r) return { changed: false, taskId: 0 };
  const { core } = r;
  const t = toInt(type, 0);
  const raw = value === undefined ? 1 : toInt(value, 0);
  let changed = r.changed;
  let viewChanged = false;
  if (refreshMainTaskDerived(ctx, { save: false })) {
    changed = true;
    viewChanged = true;
  }
  if (!core.tasks.guide.counters || typeof core.tasks.guide.counters !== "object") {
    core.tasks.guide.counters = {};
    changed = true;
  }
  if (core.tasks.guide.counters.kill_arch_mon === undefined) {
    core.tasks.guide.counters.kill_arch_mon = 0;
    changed = true;
  }
  if (t === 82 && opts.skipCounter !== true) {
    const add = Math.max(1, raw);
    core.tasks.guide.counters.kill_arch_mon = toInt(core.tasks.guide.counters.kill_arch_mon, 0) + add;
    changed = true;
  }
  const task = currentMainTask(ctx, core);
  const taskFilter = toInt(opts.taskId, 0);
  if (task && task.type === t && opts.skipTask !== true && (!taskFilter || task.id === taskFilter)) {
    const target = task.target;
    const old = Math.max(0, toInt(core.tasks.guide.progress[String(task.id)], 0));
    const mode = opts.mode || (MAIN_TASK_MAX_TYPES.has(t) ? "max" : "add");
    let next = old;
    if (mode === "max") next = Math.min(target, Math.max(old, raw));
    else if (mode === "set") next = Math.min(target, Math.max(0, raw));
    else next = Math.min(target, old + Math.max(0, raw));
    if (next !== old) {
      core.tasks.guide.progress[String(task.id)] = next;
      changed = true;
      viewChanged = true;
    }
  }
  if (changed) save(ctx, true);
  if (viewChanged && opts.push !== false && typeof ctx.send === "function") {
    ctx.send(16030, buildGuideTaskView(ctx, core));
  }
  if (changed && opts.sync !== false) syncGuideTriggers(ctx);
  const after = currentMainTask(ctx, core);
  return {
    changed,
    taskId: after ? after.id : 0,
    progress: after ? after.progress : 0,
    target: after ? after.target : 0,
    status: after ? after.status : 0,
    killArchMon: toInt(core.tasks.guide.counters.kill_arch_mon, 0),
  };
}

// 16100 每日/每周活跃任务列表
export function activityTaskList(ctx) {
  const r = need(ctx);
  if (!r) return null;
  const { core } = r;
  let changed = r.changed;
  if (ensureActivity(ctx, core)) changed = true;
  const out = buildActivityView(ctx, core);
  if (changed) save(ctx, true);
  return out;
}

// 16101 领取活跃任务奖励
export function claimActivityTask(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", t2y3pe: 0, i2d3s: [], a2c3tive: 0 };
  const { core } = r;
  const type = toInt(ctx.data.t2y3pe, 1);
  ensureActivity(ctx, core);
  const rows = dailyTaskRows(ctx).filter((row) => row.type === type);
  const act = core.tasks.activity;
  const requested = Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s.map((x) => toInt(x.t2a3sk_id, 0)) : [];
  const oneKey = !!toInt(ctx.data.o2n3e_key, 0);
  const targets = [];
  if (oneKey || requested.length === 0) {
    for (const row of rows) {
      if (!act.claimed[row.id] && toInt(act.progress[row.id], 0) >= row.target) targets.push(row);
    }
  } else {
    for (const id of requested) {
      const row = rows.find((x) => x.id === id);
      if (row) targets.push(row);
    }
  }
  if (targets.length === 0) {
    return { c2o3de: 0, m2s3g: "没有可领取的任务", t2y3pe: type, i2d3s: [], a2c3tive: toInt(act.active, 0) };
  }
  const claimedIds = [];
  const allRewards = [];
  let gotPlayerExp = false;
  for (const row of targets) {
    if (act.claimed[row.id]) continue;
    if (toInt(act.progress[row.id], 0) < row.target) continue;
    const rewards = [...parseGain(row.normalGain), ...parseGain(row.ratioGain)];
    if (rewards.length) {
      grantRewards(core, rewards, ctx.config);
      allRewards.push(...rewards);
      if (rewards.some((rw) => toInt(rw.id, 0) === 4)) gotPlayerExp = true;
    }
    act.active = toInt(act.active, 0) + row.active;
    act.claimed[row.id] = 1;
    claimedIds.push({ t2a3sk_id: row.id });
  }
  if (claimedIds.length === 0) {
    return { c2o3de: 0, m2s3g: "任务未完成或已领取", t2y3pe: type, i2d3s: [], a2c3tive: toInt(act.active, 0) };
  }
  const lvResult = gotPlayerExp ? applyPlayerLevelUp(ctx.player, core, ctx.config) : null;
  save(ctx, true);
  pushPlayerInfo(ctx);
  pushBagRewardsDiff(ctx, core, allRewards);
  if (lvResult && lvResult.leveledUp) {
    pushPlayerLevelUp(ctx, lvResult);
  }
  pushRewardTip(ctx, allRewards, 1);
  return {
    c2o3de: 1,
    m2s3g: "领取成功",
    t2y3pe: type,
    i2d3s: claimedIds,
    a2c3tive: toInt(act.active, 0),
  };
}

// 16200 成就/成长任务进度（以官服初始快照为底，叠加玩家真实养成数据）
export function achievementTaskList(ctx) {
  const r = ctx && ctx.player ? need(ctx) : null;
  const tasks = ACHIEVEMENT_TASKS.map((t) => ({ ...t }));
  let lev = 0;
  let exp = 0;
  if (r && r.core) {
    const heroCount = Array.isArray(r.core.heroes?.list) ? r.core.heroes.list.length : 0;
    const playerLv = Math.max(1, toInt(ctx.player?.level, 1));
    const maxFc = Math.max(0, toInt(r.core.maxFc, toInt(r.core.f2c, 0)));
    const guard = Math.max(0, toInt(ctx.player?.state?.battle?.mainline?.guard, 0));
    const byMap = new Map(tasks.map((t) => [t.m2a3pping, t]));
    if (byMap.has(501)) byMap.get(501).t2a3sk_val = Math.max(byMap.get(501).t2a3sk_val, playerLv);
    if (byMap.has(1201)) byMap.get(1201).t2a3sk_val = Math.max(byMap.get(1201).t2a3sk_val, heroCount);
    if (byMap.has(4601)) byMap.get(4601).t2a3sk_val = Math.max(byMap.get(4601).t2a3sk_val, maxFc);
    if (guard > 0 && byMap.has(1417)) byMap.get(1417).t2a3sk_val = Math.max(byMap.get(1417).t2a3sk_val, guard);
    lev = Math.max(0, Math.floor((playerLv + heroCount) / 10));
    exp = Math.max(0, (playerLv + heroCount) % 10);
  }
  return {
    l2i3st: [],
    t2a3sk_list: tasks,
    l2e3v: lev,
    e2x3p: exp,
  };
}

const registeredSchedulers = new WeakSet();

export function pushDailyTasksToOnline({ store, config, hub } = {}) {
  if (!hub || typeof hub.forEachOnline !== "function") return 0;
  let pushed = 0;
  hub.forEachOnline((session) => {
    const player = session?.player;
    if (!player) return;
    const r = ensureCore(player, config);
    if (!r) return;
    const fakeCtx = { player, config, store };
    const changed = ensureActivity(fakeCtx, r.core) || r.changed;
    if (changed && store && typeof store.savePlayer === "function") {
      try { store.savePlayer(player); } catch { /* ignore */ }
    }
    const view = buildActivityView(fakeCtx, r.core);
    if (typeof hub.sendToPlayer === "function") {
      pushed += hub.sendToPlayer(player.id, 16100, view);
    }
  });
  return pushed;
}

export function registerDailyResetJob(scheduler, deps = {}) {
  if (!scheduler || typeof scheduler.registerJob !== "function") return false;
  if (registeredSchedulers.has(scheduler)) return false;
  registeredSchedulers.add(scheduler);
  scheduler.registerJob("core.dailyTaskReset", {
    onDay: (tickCtx) => {
      pushDailyTasksToOnline({
        store: tickCtx?.store || deps.store,
        config: tickCtx?.config || deps.config,
        hub: tickCtx?.hub || deps.hub,
      });
    },
  });
  return true;
}

export const TASK_HANDLERS = [
  { id: 16030, fn: guideTaskList, status: "implemented", path: "systems/core/task.js", note: "主线追踪：只下发当前未领取任务（status=0/1，sign=可领），进度/领奖后推送 16030" },
  { id: 16031, fn: claimGuideTask, status: "implemented", path: "systems/core/task.js", note: "主线任务领奖：校验当前任务与进度，发 g2a3in，回包后推送下一任务与 11101" },
  { id: 16100, fn: activityTaskList, status: "implemented", path: "systems/core/task.js", note: "每日活跃任务列表（t4a5sk_cfg[2] + 每日重置；登录任务自动完成）" },
  { id: 16101, fn: claimActivityTask, status: "implemented", path: "systems/core/task.js", note: "每日/每周活跃任务领奖（按 n2o3rmal_gain 发奖并累计活跃度）" },
  { id: 16200, fn: achievementTaskList, status: "partial", path: "systems/core/task.js", note: "16200 成就/成长任务进度：回放官服初始任务进度（静态）；成就领奖/写协议未实现" },
];
