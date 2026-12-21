// 主线冒险（16000 状态、16001 战斗、16021/16022 分支、16400 挂机读取）。
//
// 主线状态统一存放在 player.state.battle.mainline：
//   guard       已通关的最后一个 guard id（102001 之前的初始值是 0）
//   city        当前已解锁城市
//   chapter     已完成的章节（16000 的 c2h3apter_id / 客户端 locked chapter）
//   rewarded    已领取 point reward 的 guard id 列表（16000 r2e3ward）
//   branches    分支任务状态（配置 m4a5in_guard_cfg[10] 存在时使用）
//   hangUp      挂机状态（gainTime / 快速次数 / 统计次数）
//
// 16001 的结算直接由服务端判定并主动推送 16002；16002 不是 C→S 协议。
import { ensureCore, toInt, parseGain, grantRewards, consumeRewards, pushPlayerLevelUp, pushRewardTip } from "../core/state.js";
import { playerInfo } from "../core/player.js";
import { ensureCityState, tables as cityTables, globalBuildBonus } from "../core/city-logic.js";
import { recordProgressionEvent } from "../progression.js";
import { recordMainTaskEvent } from "../core/task.js";
import { syncGuideTriggers } from "../guide-engine.js";
import { simulateBattle, build30001Packet } from "./engine.js";

const PATH = "systems/battle/mainline.js";
const GUARD_CFG = "m4a5in_guard_cfg";
const HANG_CFG = "h4a5ng_up_cfg";
const EXP_CFG = "e4x5p_cfg";

function table(config, name) {
  try {
    if (config && typeof config.get === "function") return config.get(name);
  } catch {
    // 配置缺失时按空表处理，避免协议 handler 抛错
  }
  return undefined;
}

function configTable(config, name, group) {
  const cfg = table(config, name);
  if (!cfg || typeof cfg !== "object") return {};
  const rows = cfg[group];
  return rows && typeof rows === "object" ? rows : {};
}

function guardRows(config) {
  return configTable(config, GUARD_CFG, "3");
}

function guardRow(config, id) {
  return guardRows(config)[String(toInt(id, 0))] || null;
}

function parseGainRows(value) {
  return parseGain(typeof value === "string" ? value : "").map((row) => ({
    id: toInt(row.id, 0),
    num: toInt(row.num, 0),
  })).filter((row) => row.id > 0 && row.num > 0);
}

function int64(value) {
  const n = Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0;
  const lo = n >= 0 ? n % 4294967296 : (n >>> 0);
  const hi = Math.trunc(n / 4294967296);
  return `${hi}~${lo}`;
}

function save(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try {
    ctx.store.savePlayer(ctx.player);
  } catch {
    // 持久化异常由上层日志记录
  }
}

export function ensureMainlineState(player) {
  if (!player || typeof player !== "object") return { st: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.battle || typeof player.state.battle !== "object") player.state.battle = {};
  let st = player.state.battle.mainline;
  let changed = false;
  if (!st || typeof st !== "object") {
    st = {};
    player.state.battle.mainline = st;
    changed = true;
  }
  const guard = toInt(st.guard, 0);
  if (st.guard !== guard) {
    st.guard = guard;
    changed = true;
  }
  const city = Math.max(1, toInt(st.city, 1));
  if (st.city !== city) {
    st.city = city;
    changed = true;
  }
  const chapter = Math.max(0, toInt(st.chapter, 0));
  if (st.chapter !== chapter) {
    st.chapter = chapter;
    changed = true;
  }
  if (!Array.isArray(st.rewarded)) {
    st.rewarded = [];
    changed = true;
  } else {
    const rewarded = st.rewarded.map((id) => toInt(id, 0)).filter((id) => id > 0);
    if (rewarded.length !== st.rewarded.length || rewarded.some((id, i) => id !== st.rewarded[i])) {
      st.rewarded = rewarded;
      changed = true;
    }
  }
  if (!st.branches || typeof st.branches !== "object") {
    st.branches = {};
    changed = true;
  }
  if (!st.hangUp || typeof st.hangUp !== "object") {
    st.hangUp = {
      gainTime: 0,
      freeUsed: 0,
      paidUsed: 0,
      doneCount: 0,
      fastCount: 0,
      repairCount: 0,
    };
    changed = true;
  }
  for (const key of ["gainTime", "freeUsed", "paidUsed", "doneCount", "fastCount", "repairCount"]) {
    const value = Math.max(0, toInt(st.hangUp[key], 0));
    if (st.hangUp[key] !== value) {
      st.hangUp[key] = value;
      changed = true;
    }
  }
  if (typeof st.hangUp.day !== "string") {
    st.hangUp.day = "";
    changed = true;
  }
  return { st, changed };
}

function hangupDayKey(nowSec) {
  const shifted = Math.floor(Number(nowSec) || 0) + 8 * 3600;
  const d = new Date(shifted * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function syncHangupDay(h, nowSec) {
  const dk = hangupDayKey(nowSec);
  if (!h.day) {
    h.day = dk;
    return true;
  }
  if (h.day !== dk) {
    h.day = dk;
    h.freeUsed = 0;
    h.paidUsed = 0;
    h.doneCount = 0;
    h.fastCount = 0;
    return true;
  }
  return false;
}

/** 读取 h4a5ng_up_cfg[3]：与客户端 bc1fgQkHgxx 一致，按 paidUsed + extraUsed + 1 取星钻消耗。 */
function quickHangupPaidCost(config, paidUsed, extraUsed = 0) {
  const table = configTable(config, HANG_CFG, "3");
  const keys = Object.keys(table).map((k) => toInt(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
  if (!keys.length) return [];
  const step = Math.min(keys.length, Math.max(1, toInt(paidUsed, 0) + toInt(extraUsed, 0) + 1));
  const row = table[String(keys[step - 1])] || table[String(step)];
  if (!row) return [];
  return parseGainRows(row.l2o3ss);
}

export function mainlineNextGuard(config, st) {
  const guards = guardRows(config);
  if (!st || !toInt(st.guard, 0)) {
    if (guards["101001"]) return 101001;
    const first = Object.values(guards)
      .map((row) => toInt(row && row.g2u3ard_id, 0))
      .filter((id) => id > 0)
      .sort((a, b) => a - b)[0];
    return first || 0;
  }
  const row = guards[String(toInt(st.guard, 0))];
  return toInt(row && row.n2e3xt_guard, 0);
}

function lastGuardOfChapter(config, chapter) {
  const target = toInt(chapter, 0);
  let last = 0;
  for (const row of Object.values(guardRows(config))) {
    if (!row || toInt(row.c2h3apter_id, 0) !== target) continue;
    last = Math.max(last, toInt(row.g2u3ard_id, 0));
  }
  return last;
}

function lastGuardOfCity(config, city) {
  const target = toInt(city, 0);
  let last = 0;
  for (const row of Object.values(guardRows(config))) {
    if (!row || toInt(row.c2i3ty_id, 0) !== target) continue;
    last = Math.max(last, toInt(row.g2u3ard_id, 0));
  }
  return last;
}

function cityConditionOk(ctx, cityCfg) {
  const cond = cityCfg && cityCfg.c2o3nditions;
  if (!cond || typeof cond !== "object" || Array.isArray(cond)) return true;
  for (const [key, raw] of Object.entries(cond)) {
    if (key === "l2e3v") {
      if (toInt(ctx.player && ctx.player.level, 1) < toInt(raw, 0)) return false;
    } else {
      // 城市配置目前只有 l2e3v；未知条件不放行，避免误解锁
      return false;
    }
  }
  return true;
}

/**
 * 发放奖励并处理玩家等级（魔王经验 e2x3p）。
 * 返回 old/new 等级与经验，供 16002 的 old_l2e3v/l2e3v 字段使用。
 */
function grantRewardAndLevel(ctx, gains) {
  const oldLevel = toInt(ctx.player && ctx.player.level, 1);
  const r = ensureCore(ctx.player, ctx.config);
  const oldExp = r ? toInt(r.core.currency && r.core.currency.e2x3p, 0) : 0;
  if (r && Array.isArray(gains) && gains.length) {
    grantRewards(r.core, gains, ctx.config);
  }
  if (!r) return { oldLevel, oldExp, level: oldLevel, exp: oldExp };
  const rows = configTable(ctx.config, EXP_CFG, "1");
  let level = Math.max(1, oldLevel);
  let exp = Math.max(0, toInt(r.core.currency && r.core.currency.e2x3p, 0));
  while (level < 300) {
    const row = rows[String(level)];
    if (!row) break;
    const need = Math.max(1, toInt(row.e2x3p, 0));
    if (exp < need) break;
    exp -= need;
    level += 1;
  }
  ctx.player.level = level;
  r.core.currency.e2x3p = exp;
  return { oldLevel, oldExp, level, exp };
}

function taskView() {
  // 客户端 16000/16001 的 t2a3sk 是城市解锁任务进度；当前主线 1485 关都在
  // 城市 1，城市任务不参与章节推进，保持与官服初始抓包一致的默认空列表。
  return [];
}

export function mainlineView(ctx) {
  const { st, changed } = ensureMainlineState(ctx.player);
  if (!st) return { g2u3ard_id: 0, c2i3ty_id: 1, c2h3apter_id: 0, t2a3sk: [], r2e3ward: [], b2u3y_times: 0, s2e3conds: 0 };
  if (changed) save(ctx);
  return {
    g2u3ard_id: toInt(st.guard, 0),
    c2i3ty_id: Math.max(1, toInt(st.city, 1)),
    c2h3apter_id: Math.max(0, toInt(st.chapter, 0)),
    t2a3sk: taskView(),
    r2e3ward: st.rewarded.map((id) => ({ g2u3ard: toInt(id, 0) })),
    b2u3y_times: Math.max(0, toInt(st.buyTimes, 0)),
    s2e3conds: Math.max(0, toInt(st.seconds, 0)),
  };
}

export function mainlineStartGuard(ctx) {
  const requested = toInt(ctx.data && ctx.data.g2u3ard_id, 0);
  const { st } = ensureMainlineState(ctx.player);
  if (!st) return { c2o3de: 0, m2s3g: "未进入角色", g2u3ard_id: requested, t2a3sk: [] };
  if (!requested) {
    return { c2o3de: 0, m2s3g: "关卡参数缺失", g2u3ard_id: 0, t2a3sk: taskView() };
  }
  const row = guardRow(ctx.config, requested);
  if (!row) {
    return { c2o3de: 0, m2s3g: "关卡不存在", g2u3ard_id: requested, t2a3sk: taskView() };
  }
  const next = mainlineNextGuard(ctx.config, st);
  if (!next || requested !== next) {
    return { c2o3de: 0, m2s3g: "关卡未按顺序解锁", g2u3ard_id: requested, t2a3sk: taskView() };
  }

  st.guard = requested;
  const gains = parseGainRows(row.r2e3ward);
  const levels = grantRewardAndLevel(ctx, gains);
  save(ctx);

  const rewardView = gains.map((row) => ({ b2a3se_id: row.id, n2u3m: row.num }));
  const playId = (toInt(ctx.player && ctx.player.id, 0) * 100027 + (toInt(ctx.serverNow, 0) % 1000003) + requested) % 4294967296;
  const enemyFc = Math.max(200, toInt(row.f2c, Math.max(500, requested % 1000 * 300)));
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    enemyFc,
    enemyName: String(row.n2a3me || `关卡${requested}`),
    playId,
    battleType: 1,
  });
  const push = {
    g2u3ard: requested,
    l2e3v: levels.level,
    e2x3p: levels.exp,
    r2e3sult: 1,
    r2e3ward: rewardView,
    r2e3play_id: int64(sim.playId),
    b2a3ttle_type: sim.battleType,
    r2e3sult1: 1,
    r2o3und_end: sim.roundEnd,
    r2o3und_max: sim.roundMax,
    o2b3jects: sim.o2b3jects,
    p2_3stat: sim.p2_3stat,
    old_l2e3v: levels.oldLevel,
    old_e2x3p: levels.oldExp,
  };
  const response = { c2o3de: 1, m2s3g: "ok", g2u3ard_id: requested, t2a3sk: taskView() };

  // 先回 16001，再推 30001 启动回合动画（win:true 与 16002.r2e3sult=1 保持一致），随后推 16002 结算、11101 属性同步、11112 升级弹窗，最后推进主线 type=1。
  const warPkt = build30001Packet(sim, { battleType: sim.battleType, win: true });
  if (typeof ctx.reply === "function") {
    ctx.reply(response);
    if (typeof ctx.send === "function") {
      ctx.send(30001, warPkt);
      ctx.send(16002, push);
    }
    pushPlayerSync(ctx);
    pushPlayerLevelUp(ctx, levels);
    recordProgressionEvent(ctx, 1, requested);
    return null;
  }
  if (typeof ctx.send === "function") {
    ctx.send(30001, warPkt);
    ctx.send(16002, push);
  }
  pushPlayerSync(ctx);
  pushPlayerLevelUp(ctx, levels);
  recordProgressionEvent(ctx, 1, requested);
  return response;
}

function pushPlayerSync(ctx) {
  if (typeof ctx.send !== "function") return;
  try {
    const info = playerInfo(ctx);
    if (info) ctx.send(11101, info);
  } catch {
    // 刷新推送失败不影响战斗/领奖结算
  }
}

function rewardRow(ctx, guardId) {
  return configTable(ctx.config, GUARD_CFG, "5")[String(toInt(guardId, 0))] || null;
}

function claimGuardRewardsCore(ctx, requestedIds, batch) {
  const { st } = ensureMainlineState(ctx.player);
  if (!st) {
    return batch
      ? { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [] }
      : { c2o3de: 0, m2s3g: "未进入角色", g2u3ard_id: toInt(requestedIds[0], 0) };
  }
  const oldLevel = toInt(ctx.player && ctx.player.level, 1);
  const claimed = [];
  const allRewards = [];
  const seen = new Set();
  for (const raw of requestedIds) {
    const id = toInt(raw, 0);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = rewardRow(ctx, id);
    if (!row) {
      if (!batch) return { c2o3de: 0, m2s3g: "奖励不存在", g2u3ard_id: id };
      continue;
    }
    if (st.rewarded.includes(id)) {
      if (!batch) return { c2o3de: 0, m2s3g: "奖励已领取", g2u3ard_id: id };
      continue;
    }
    if (toInt(st.guard, 0) < id) {
      if (!batch) return { c2o3de: 0, m2s3g: "关卡未通关", g2u3ard_id: id };
      continue;
    }
    const rws = parseGainRows(row.r2e3ward);
    grantRewardAndLevel(ctx, rws);
    allRewards.push(...rws);
    st.rewarded.push(id);
    claimed.push(id);
  }
  if (!claimed.length) {
    return batch
      ? { c2o3de: 0, m2s3g: "没有可领取的奖励", l2i3st: [] }
      : { c2o3de: 0, m2s3g: "奖励不存在或已领取", g2u3ard_id: toInt(requestedIds[0], 0) };
  }
  save(ctx);
  pushPlayerSync(ctx);
  pushPlayerLevelUp(ctx, { oldLevel, level: toInt(ctx.player && ctx.player.level, oldLevel) });
  pushRewardTip(ctx, allRewards, 1);
  // 章节奖励领取会推进主线 type=105，同时刷新引导（可能因等级提升满足 l2e3v）。
  recordMainTaskEvent(ctx, 105, 1);
  syncGuideTriggers(ctx);
  return batch
    ? { c2o3de: 1, m2s3g: "ok", l2i3st: claimed.map((id) => ({ g2u3ard_id: id })) }
    : { c2o3de: 1, m2s3g: "ok", g2u3ard_id: claimed[0] };
}

export function mainlineClaimGuardReward(ctx) {
  return claimGuardRewardsCore(ctx, [toInt(ctx.data && ctx.data.g2u3ard_id, 0)], false);
}

export function mainlineClaimGuardRewards(ctx) {
  const list = Array.isArray(ctx.data && ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  return claimGuardRewardsCore(ctx, list.map((row) => toInt(row && row.g2u3ard_id, 0)), true);
}

export function mainlineCity(ctx) {
  const { st, changed } = ensureMainlineState(ctx.player);
  if (!st) return { c2o3de: 0, m2s3g: "未进入角色", c2i3ty_id: 1, t2a3sk: [] };
  let dirty = changed;
  const cityCfg = configTable(ctx.config, GUARD_CFG, "2");
  const current = Math.max(1, toInt(st.city, 1));
  const nextCfg = cityCfg[String(current + 1)];
  if (nextCfg) {
    const last = lastGuardOfCity(ctx.config, current);
    if (last && toInt(st.guard, 0) >= last && cityConditionOk(ctx, nextCfg)) {
      st.city = toInt(nextCfg.c2i3ty_id, current + 1);
      dirty = true;
    }
  }
  if (dirty) save(ctx);
  syncGuideTriggers(ctx);
  return { c2o3de: 1, m2s3g: "ok", c2i3ty_id: Math.max(1, toInt(st.city, 1)), t2a3sk: taskView() };
}

export function mainlineCompleteChapter(ctx) {
  const chapter = toInt(ctx.data && ctx.data.c2h3apter_id, 0);
  if (!chapter) return { c2o3de: 0, m2s3g: "章节不存在" };
  const chapterCfg = configTable(ctx.config, GUARD_CFG, "11")[String(chapter)];
  if (!chapterCfg) return { c2o3de: 0, m2s3g: "章节不存在" };
  const { st } = ensureMainlineState(ctx.player);
  if (!st) return { c2o3de: 0, m2s3g: "未进入角色" };
  if (toInt(st.chapter, 0) >= chapter) return { c2o3de: 0, m2s3g: "章节已完成" };
  const last = lastGuardOfChapter(ctx.config, chapter);
  if (!last) return { c2o3de: 0, m2s3g: "章节关卡不存在" };
  if (toInt(st.guard, 0) < last) return { c2o3de: 0, m2s3g: "章节关卡未通关" };
  st.chapter = chapter;
  save(ctx);
  recordMainTaskEvent(ctx, 105, 1);
  syncGuideTriggers(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

function branchRows(config) {
  return configTable(config, GUARD_CFG, "10");
}

export function mainlineBranchView(ctx) {
  const { st, changed } = ensureMainlineState(ctx.player);
  if (!st) return { l2i3st: [] };
  if (changed) save(ctx);
  const rows = branchRows(ctx.config);
  if (!Object.keys(rows).length) return { l2i3st: [] };
  const branches = new Map();
  for (const [key, row] of Object.entries(rows)) {
    if (!row || typeof row !== "object") continue;
    const branchId = toInt(row.b2r3anch_id, toInt(key, 0));
    const taskId = toInt(row.t2a3sk_id, toInt(key, 0));
    if (!branchId || !taskId) continue;
    if (!branches.has(branchId)) branches.set(branchId, []);
    const branch = st.branches[String(branchId)] || {};
    const task = branch[String(taskId)] || {};
    branches.get(branchId).push({
      t2a3sk_id: taskId,
      b2u3y_times: Math.max(0, toInt(task.buyTimes, 0)),
      s2e3conds: Math.max(0, toInt(task.seconds, 0)),
      i2s3_done: toInt(task.done, 0) ? 1 : 0,
    });
  }
  return {
    l2i3st: [...branches.entries()].map(([branchId, tasks]) => ({
      b2r3anch_id: branchId,
      t2a3sk_list: tasks,
    })),
  };
}

export function mainlineBranchAction(ctx, mode) {
  const branchId = toInt(ctx.data && ctx.data.b2r3anch_id, 0);
  const taskId = toInt(ctx.data && ctx.data.t2a3sk_id, 0);
  const base = {
    c2o3de: 0,
    m2s3g: "分支任务不存在",
    b2r3anch_id: branchId,
    t2a3sk_id: taskId,
  };
  if (!branchId || !taskId) return base;
  const rows = branchRows(ctx.config);
  const found = Object.values(rows).some(
    (row) => row && toInt(row.b2r3anch_id, 0) === branchId && toInt(row.t2a3sk_id, 0) === taskId,
  );
  if (!found) return base;
  const { st } = ensureMainlineState(ctx.player);
  if (!st) return { ...base, m2s3g: "未进入角色" };
  if (!st.branches[String(branchId)] || typeof st.branches[String(branchId)] !== "object") {
    st.branches[String(branchId)] = {};
  }
  const branch = st.branches[String(branchId)];
  if (!branch[String(taskId)] || typeof branch[String(taskId)] !== "object") {
    branch[String(taskId)] = { buyTimes: 0, seconds: 0, done: 0 };
  }
  const task = branch[String(taskId)];
  if (mode === 16021) {
    task.done = 1;
  } else {
    task.buyTimes = Math.max(0, toInt(task.buyTimes, 0)) + 1;
    task.seconds = Math.max(0, toInt(task.seconds, 0));
  }
  save(ctx);
  syncGuideTriggers(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    b2r3anch_id: branchId,
    t2a3sk_id: taskId,
    ...(mode === 16022
      ? { b2u3y_times: task.buyTimes, s2e3conds: task.seconds }
      : {}),
  };
}

function hangConfig(config, key, fallback) {
  const tableCfg = configTable(config, HANG_CFG, "1");
  const row = tableCfg[String(key)];
  return toInt(row && row.v2a3l, fallback);
}

function hangupRates(ctx, guardId) {
  const row = guardRow(ctx.config, guardId || 101001);
  const rates = new Map();
  for (const raw of [row && row.h2a3ng_up_normal, row && row.build_hang_up]) {
    for (const gain of parseGainRows(raw)) {
      rates.set(gain.id, (rates.get(gain.id) || 0) + gain.num);
    }
  }
  // 接入主城已完工建筑全局加成(global_add_att)与繁荣度加成（每 100 繁荣 +1%，上限 +50%）
  let bonusPct = 0;
  try {
    const cityR = ensureCityState(ctx.player);
    if (cityR && cityR.city) {
      const now = toInt(ctx.serverNow, Math.floor(Date.now() / 1000));
      const gAdd = globalBuildBonus(cityTables(ctx.config), cityR.city, now);
      if (gAdd > 0) bonusPct += gAdd / 100;
    }
    const prosp = toInt(ctx.player?.state?.core?.currency?.prosperity, 0);
    if (prosp > 0) bonusPct += Math.min(50, Math.floor(prosp / 100));
  } catch { /* ignore */ }
  const factor = 1 + bonusPct / 100;
  return [...rates.entries()].map(([id, num]) => ({
    id,
    num: Math.max(1, Math.round(num * factor)),
  }));
}

function produceGoods(rates, seconds) {
  const out = [];
  for (const rate of rates) {
    const num = Math.floor((rate.num * Math.max(0, seconds)) / 60);
    if (num > 0) out.push({ id: rate.id, num });
  }
  return out;
}

function hangupCounts(st) {
  const h = (st && st.hangUp) || {};
  const freeUsed = Math.min(3, Math.max(0, toInt(h.freeUsed, 0)));
  const paidUsed = Math.min(3, Math.max(0, toInt(h.paidUsed, 0)));
  const done = Math.min(3, Math.max(0, toInt(h.doneCount, 0)));
  return [
    { t2y3pe: 1, c2o3unt: freeUsed, t2o3tal: 3 },
    { t2y3pe: 2, c2o3unt: paidUsed, t2o3tal: 3 },
    { t2y3pe: 3, c2o3unt: done, t2o3tal: 3 },
  ];
}

function hangupLevels(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  return {
    level: toInt(ctx.player && ctx.player.level, 1),
    exp: r ? toInt(r.core.currency && r.core.currency.e2x3p, 0) : 0,
  };
}

export function mainlineHangupView(ctx) {
  const { st, changed } = ensureMainlineState(ctx.player);
  if (!st) {
    return {
      s2u3m_goods: [], g2a3in_time: 0, f2a3st_count: 0, r2e3pair_count: 0,
      c2o3st_count: hangupCounts(null), m2a3x_time: 0, i2t3em_list: [],
    };
  }
  const h = st.hangUp;
  let dirty = changed;
  const now = toInt(ctx.serverNow, Math.floor(Date.now() / 1000));
  if (syncHangupDay(h, now)) dirty = true;
  if (!h.gainTime) {
    h.gainTime = now;
    dirty = true;
  }
  const maxSec = Math.max(60, hangConfig(ctx.config, 3, 720) * 60);
  const elapsed = Math.max(0, Math.min(maxSec, now - h.gainTime));
  const goods = produceGoods(hangupRates(ctx, st.guard), elapsed);
  if (dirty) save(ctx);
  return {
    s2u3m_goods: goods.map((row) => ({ i2t3em_id: row.id, n2u3m: row.num })),
    g2a3in_time: h.gainTime,
    f2a3st_count: Math.min(127, toInt(h.fastCount, 0)),
    r2e3pair_count: Math.min(127, toInt(h.repairCount, 0)),
    c2o3st_count: hangupCounts(st),
    m2a3x_time: maxSec,
    i2t3em_list: [],
  };
}

export function mainlineHangupClaim(ctx) {
  const { st, changed } = ensureMainlineState(ctx.player);
  if (!st) {
    return { c2o3de: 0, m2s3g: "未进入角色", g2a3in_time: 0, g2o3ods: [], l2e3vel: 1, e2x3p: 0, get_time: 0 };
  }
  const h = st.hangUp;
  const now = toInt(ctx.serverNow, Math.floor(Date.now() / 1000));
  if (!h.gainTime) h.gainTime = now;
  const maxSec = Math.max(60, hangConfig(ctx.config, 3, 720) * 60);
  const elapsed = Math.max(0, Math.min(maxSec, now - h.gainTime));
  const goods = produceGoods(hangupRates(ctx, st.guard), elapsed);
  if (!goods.length) {
    if (changed) save(ctx);
    const levels = hangupLevels(ctx);
    return {
      c2o3de: 0, m2s3g: "暂无可领取的挂机收益", g2a3in_time: h.gainTime,
      g2o3ods: [], l2e3vel: levels.level, e2x3p: levels.exp, get_time: elapsed,
    };
  }
  const oldLevels = hangupLevels(ctx);
  const levels = grantRewardAndLevel(ctx, goods);
  h.gainTime = now;
  save(ctx);
  pushPlayerSync(ctx);
  pushPlayerLevelUp(ctx, levels);
  recordProgressionEvent(ctx, 77, 1);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    g2a3in_time: now,
    g2o3ods: goods.map((row) => ({ i2t3em_id: row.id, n2u3m: row.num })),
    // 16401 没有 old_* 字段：客户端用这两个值 + goods 中的经验自行计算等级提升。
    l2e3vel: oldLevels.level,
    e2x3p: oldLevels.exp,
    get_time: elapsed,
  };
}

export function mainlineHangupQuick(ctx) {
  const { st } = ensureMainlineState(ctx.player);
  if (!st) {
    return {
      c2o3de: 0, m2s3g: "未进入角色", f2a3st_count: 0, r2e3pair_count: 0,
      c2o3st_count: hangupCounts(null), g2o3ods: [], l2e3vel: 1, e2x3p: 0,
    };
  }
  const h = st.hangUp;
  const now = toInt(ctx.serverNow, Math.floor(Date.now() / 1000));
  const dayReset = syncHangupDay(h, now);
  let usedFree = Math.min(3, Math.max(0, toInt(h.freeUsed, 0)));
  let usedPaid = Math.min(3, Math.max(0, toInt(h.paidUsed, 0)));
  const doneUsed = Math.min(3, Math.max(0, toInt(h.doneCount, 0)));
  if (usedFree >= 3 && usedPaid >= 3) {
    if (dayReset) save(ctx);
    return {
      c2o3de: 0, m2s3g: "快速挂机次数已用完",
      f2a3st_count: Math.min(127, toInt(h.fastCount, 0)),
      r2e3pair_count: Math.min(127, toInt(h.repairCount, 0)),
      c2o3st_count: hangupCounts(st),
      g2o3ods: [],
      l2e3vel: toInt(ctx.player.level, 1),
      e2x3p: hangupLevels(ctx).exp,
    };
  }
  if (usedFree < 3) {
    usedFree += 1;
    h.freeUsed = usedFree;
  } else {
    const cost = quickHangupPaidCost(ctx.config, usedPaid, doneUsed);
    const coreR = ensureCore(ctx.player, ctx.config);
    if (!coreR || !cost.length || !consumeRewards(coreR.core, cost, ctx.config)) {
      if (dayReset) save(ctx);
      return {
        c2o3de: 0, m2s3g: cost.length ? "星钻不足" : "快速挂机消耗配置缺失",
        f2a3st_count: Math.min(127, toInt(h.fastCount, 0)),
        r2e3pair_count: Math.min(127, toInt(h.repairCount, 0)),
        c2o3st_count: hangupCounts(st),
        g2o3ods: [],
        l2e3vel: toInt(ctx.player.level, 1),
        e2x3p: hangupLevels(ctx).exp,
      };
    }
    usedPaid += 1;
    h.paidUsed = usedPaid;
  }
  h.fastCount = Math.min(127, toInt(h.fastCount, 0) + 1);
  const quickSec = Math.max(60, hangConfig(ctx.config, 6, 120) * 60);
  const goods = produceGoods(hangupRates(ctx, st.guard), quickSec);
  const oldLevels = hangupLevels(ctx);
  const levels = goods.length ? grantRewardAndLevel(ctx, goods) : null;
  h.gainTime = now;
  save(ctx);
  pushPlayerSync(ctx);
  if (levels) pushPlayerLevelUp(ctx, levels);
  if (goods.length) recordProgressionEvent(ctx, 78, 1);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    f2a3st_count: Math.min(127, toInt(h.fastCount, 0)),
    r2e3pair_count: Math.min(127, toInt(h.repairCount, 0)),
    c2o3st_count: hangupCounts(st),
    g2o3ods: goods.map((row) => ({ i2t3em_id: row.id, n2u3m: row.num })),
    l2e3vel: oldLevels.level,
    e2x3p: oldLevels.exp,
  };
}

export function registerMainlineBattle(dispatch) {
  dispatch.register(16001, (ctx) => mainlineStartGuard(ctx), {
    status: "implemented",
    path: PATH,
    note: "16001 开始主线 guard 战斗：校验下一关、发放奖励/经验、主动推送 16002 并推进主线 type=1",
  });
  dispatch.register(16021, (ctx) => mainlineBranchAction(ctx, 16021), {
    status: "partial",
    path: PATH,
    note: "16021 分支任务操作：m4a5in_guard_cfg[10] 存在时记录任务完成；当前内容无分支配置，返回不存在",
  });
  dispatch.register(16022, (ctx) => mainlineBranchAction(ctx, 16022), {
    status: "partial",
    path: PATH,
    note: "16022 分支任务次数：配置存在时累计购买次数；当前内容无分支配置，返回不存在",
  });
  dispatch.register(16400, (ctx) => mainlineHangupView(ctx), {
    status: "implemented",
    path: PATH,
    note: "16400 挂机读取：按当前 guard 的 build_hang_up 速率并叠加主城建筑/繁荣度加成计算累计收益",
  });
  return 4;
}

export default {
  register(dispatch) {
    return registerMainlineBattle(dispatch);
  },
};

export const _internal = {
  grantRewardAndLevel,
  hangupRates,
  produceGoods,
  parseGainRows,
  lastGuardOfChapter,
  quickHangupPaidCost,
};
