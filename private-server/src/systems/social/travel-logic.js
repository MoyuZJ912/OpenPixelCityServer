// 冒险者公会 / 英雄派遣（Travel 163xx）共享逻辑。
//
// 16300 读取在 social/travel.js，16301/16302/16303/16304/16306/16307/16309
// 写协议在 battle/travel.js。
// 状态持久化在 player.state.social.travel：任务列表、营地等级、刷新次数、
// 自动派遣开关、总派遣次数与线索点溢出值。任务、条件、稀有度耗时/消耗、
// 事件与奖励池全部来自真实配置 t4r5avel_cfg（group 1/2/4/6/7/9）。
import {
  ensureCore, toInt, readConfig, parseGain, grantRewards, consumeRewards, todayKey, bagCount,
} from "../core/state.js";

const TRAVEL_CFG = "t4r5avel_cfg";
const DEFAULT_SLOTS = 6;

function travelTable(config, group) {
  const cfg = readConfig(config, TRAVEL_CFG);
  const rows = cfg && cfg[String(group)];
  return rows && typeof rows === "object" ? rows : {};
}

function cfgValue(config, group, key) {
  const row = travelTable(config, group)[String(key)];
  return row && typeof row === "object" ? row.v2a3lue : undefined;
}

export function travelSlots(config) {
  return Math.max(1, Math.min(12, toInt(cfgValue(config, 1, 1), DEFAULT_SLOTS)));
}

export function travelFreeTimes(config) {
  return Math.max(0, toInt(cfgValue(config, 1, 2), 2));
}

export function travelMaxHeroes(config) {
  return Math.max(1, toInt(cfgValue(config, 1, 6), 4));
}

export function travelClueMax(config) {
  const rows = travelTable(config, 9);
  const row = rows["1"];
  return Math.max(0, toInt(row && row.m2a3x_value, 18000));
}

export function travelRefreshItemId(config) {
  return Math.max(0, toInt(cfgValue(config, 1, 4), 20130100));
}

export function travelFlushMax(config) {
  return Math.max(0, toInt(cfgValue(config, 1, 3), 999));
}

/** t4r5avel_cfg[10]：按已付费刷新次数（1..999）取本次刷新消耗。 */
export function travelRefreshCost(config, flushTimes) {
  const next = Math.max(1, toInt(flushTimes, 0) + 1);
  const rows = travelTable(config, 10);
  for (const row of Object.values(rows)) {
    if (!row || typeof row !== "object") continue;
    const min = toInt(row.t2i3mes_min, 0);
    const max = toInt(row.t2i3mes_max, 0);
    if (next >= min && next <= max) {
      return parseGain(String(row.l2o3ss || ""))
        .map((item) => ({ id: toInt(item.id, 0), num: toInt(item.num, 0) }))
        .filter((item) => item.id > 0 && item.num > 0);
    }
  }
  return [];
}

/** t4r5avel_cfg[5]：按剩余秒数取加速消耗。 */
export function travelSpeedCost(config, remainingSec) {
  const remain = Math.max(0, toInt(remainingSec, 0));
  const rows = travelTable(config, 5);
  let fallback = null;
  for (const row of Object.values(rows)) {
    if (!row || typeof row !== "object") continue;
    const min = toInt(row.m2i3n_sec, 0);
    const max = toInt(row.m2a3x_sec, 0);
    const cost = parseGain(String(row.l2o3ss || ""))
      .map((item) => ({ id: toInt(item.id, 0), num: toInt(item.num, 0) }))
      .filter((item) => item.id > 0 && item.num > 0);
    if (!fallback && cost.length > 0) fallback = cost;
    if (remain >= min && remain <= max) return cost;
  }
  if (fallback) return fallback;
  return [];
}

function eventRows(config) {
  return Object.values(travelTable(config, 7)).filter((row) => row && toInt(row.b2a3se_id, 0) > 0);
}

function rarityRow(config, rareId) {
  return travelTable(config, 4)[String(toInt(rareId, 0))] || null;
}

function conditionRow(config, condId) {
  return travelTable(config, 6)[String(toInt(condId, 0))] || null;
}

function rewardPool(config) {
  const raw = cfgValue(config, 1, 9);
  if (typeof raw !== "string") return [];
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  while ((m = re.exec(raw))) {
    const id = toInt(m[1], 0);
    const num = toInt(m[2], 0);
    const weight = toInt(m[3], 0);
    if (id > 0 && num > 0) out.push({ id, num, weight });
  }
  return out;
}

function rewardFor(config, rareId, seed) {
  const row = rarityRow(config, rareId);
  const fixed = row ? parseGain(String(row.a2w3ard || "")) : [];
  if (fixed.length > 0) {
    return fixed
      .filter((it) => toInt(it.id, 0) > 0 && toInt(it.num, 0) > 0)
      .map((it) => ({ b2a3se_id: toInt(it.id, 0), n2u3m: toInt(it.num, 0) }));
  }
  const pool = rewardPool(config);
  if (pool.length === 0) return [];
  // 低稀有度只用奖励池前段（低档奖励），高稀有度逐步放宽。
  const limit = Math.min(pool.length, Math.max(1, Math.max(1, rareId) * 8));
  const pick = pool[Math.abs(seed * 7 + rareId * 3) % limit];
  return [{ b2a3se_id: pick.id, n2u3m: pick.num }];
}

function conditionsFor(config, rareId) {
  // t4r5avel_cfg[6] 的 1..5 是“需要上阵一个2..6星武将”，按任务稀有度取对应星级。
  const condId = Math.max(1, Math.min(5, toInt(rareId, 1)));
  if (!conditionRow(config, condId)) return [];
  return [{ c2o3nd_id: condId }];
}

function makeTask(config, tr, id) {
  const events = eventRows(config);
  if (events.length === 0) return null;
  const rarity = ((Math.max(1, id) - 1) % 6) + 1;
  const byRarity = events.filter((row) => toInt(row.r2a3re_id, 0) === rarity);
  const pool = byRarity.length > 0 ? byRarity : events;
  const event = pool[Math.abs(id * 5 + Math.floor(id / 6)) % pool.length];
  return {
    i2d: id,
    b2a3se_id: toInt(event.b2a3se_id, 0),
    r2a3re_id: toInt(event.r2a3re_id, rarity),
    c2o3nds: conditionsFor(config, rarity),
    f2i3nish: 0,
    h2e3ro_list: [],
    r2e3ward: rewardFor(config, rarity, id),
    m2a3x_num: travelMaxHeroes(config),
  };
}

function generateTasks(config, tr, count) {
  let added = 0;
  for (let i = 0; i < count; i++) {
    const id = Math.max(1, toInt(tr.nextId, 1));
    const task = makeTask(config, tr, id);
    if (!task) break;
    tr.nextId = id + 1;
    tr.tasks.push(task);
    added += 1;
  }
  return added;
}

export function ensureTravelState(player, config, opts = {}) {
  if (!player || typeof player !== "object") return { tr: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.social || typeof player.state.social !== "object") player.state.social = {};
  let tr = player.state.social.travel;
  let changed = false;
  if (!tr || typeof tr !== "object" || Array.isArray(tr)) {
    tr = {};
    player.state.social.travel = tr;
    changed = true;
  }
  if (!Array.isArray(tr.tasks)) {
    tr.tasks = [];
    changed = true;
  }
  const fields = {
    nextId: 1,
    f2a3me_lev: 1,
    f2r3ee_times: travelFreeTimes(config),
    f2l3ush_times: 0,
    i2s3_auto: 0,
    t2o3tal_times: 0,
    o2v3erflow: 0,
  };
  for (const [key, fallback] of Object.entries(fields)) {
    const value = Math.max(0, toInt(tr[key], fallback));
    if (tr[key] !== value) {
      tr[key] = value;
      changed = true;
    }
  }
  // 每日重置：免费刷新次数回到配置值，付费刷新计数归零，任务与在途派遣保留。
  const now = Number.isFinite(opts && opts.now) ? opts.now : Math.floor(Date.now() / 1000);
  const today = todayKey(now);
  if (typeof tr.day !== "string" || tr.day.length === 0) {
    tr.day = today;
    changed = true;
  } else if (tr.day !== today) {
    tr.day = today;
    tr.f2r3ee_times = travelFreeTimes(config);
    tr.f2l3ush_times = 0;
    changed = true;
  }
  if (tr.nextId < 1) {
    tr.nextId = 1;
    changed = true;
  }

  const events = new Map(eventRows(config).map((row) => [toInt(row.b2a3se_id, 0), row]));
  if (events.size > 0) {
    const kept = [];
    for (const task of tr.tasks) {
      const baseId = toInt(task && task.b2a3se_id, 0);
      const event = events.get(baseId);
      if (!task || typeof task !== "object" || !event) {
        changed = true;
        continue;
      }
      task.i2d = Math.max(1, toInt(task.i2d, 0));
      task.r2a3re_id = toInt(task.r2a3re_id, event.r2a3re_id) || toInt(event.r2a3re_id, 1);
      task.f2i3nish = Math.max(0, toInt(task.f2i3nish, 0));
      task.m2a3x_num = Math.max(1, toInt(task.m2a3x_num, travelMaxHeroes(config)));
      if (!Array.isArray(task.c2o3nds)) task.c2o3nds = conditionsFor(config, task.r2a3re_id);
      if (!Array.isArray(task.h2e3ro_list)) task.h2e3ro_list = [];
      if (!Array.isArray(task.r2e3ward)) task.r2e3ward = rewardFor(config, task.r2a3re_id, task.i2d);
      kept.push(task);
    }
    if (kept.length !== tr.tasks.length) {
      tr.tasks = kept;
    }
    if (tr.tasks.length === 0) {
      if (generateTasks(config, tr, travelSlots(config)) > 0) changed = true;
    }
  }
  let maxId = 0;
  for (const task of tr.tasks) maxId = Math.max(maxId, toInt(task.i2d, 0));
  if (tr.nextId <= maxId) {
    tr.nextId = maxId + 1;
    changed = true;
  }
  return { tr, changed };
}

function save(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
}

function nowSec(ctx) {
  return toInt(ctx && ctx.serverNow, 0) || Math.floor(Date.now() / 1000);
}

function sendTravelPush(ctx, id, payload) {
  if (!ctx || typeof ctx.send !== "function") return false;
  try {
    return ctx.send(id, payload);
  } catch {
    return false;
  }
}

/** 已到完成时间但尚未领取的任务，英雄已返回，清空占用并推送 16310。 */
function settleFinishedTasks(ctx, tr, now) {
  const cleared = [];
  for (const task of tr.tasks || []) {
    if (!task || typeof task !== "object") continue;
    const finish = toInt(task.f2i3nish, 0);
    if (finish <= 0 || now < finish) continue;
    if (!Array.isArray(task.h2e3ro_list) || task.h2e3ro_list.length === 0) continue;
    task.h2e3ro_list = [];
    cleared.push(toInt(task.i2d, 0));
  }
  for (const id of cleared) sendTravelPush(ctx, 16310, { i2d: id });
  return cleared.length > 0;
}

/**
 * 线索点上限/溢出同步：超过 m2a3x_num 的部分进入 o2v3erflow；
 * 消耗后若低于上限则优先从 overflow 回流，避免溢出资源丢失。
 */
function normalizeTravelOverflow(ctx, tr) {
  const coreResult = ensureCore(ctx.player, ctx.config);
  const core = coreResult && coreResult.core;
  if (!core) return { changed: false, core: null, overflow: toInt(tr.o2v3erflow, 0) };
  const cap = travelClueMax(ctx.config);
  const prev = Math.max(0, toInt(tr.o2v3erflow, 0));
  let overflow = prev;
  if (cap > 0) {
    const cur = Math.max(0, toInt(core.currency.t2r3avel_value, 0));
    if (cur > cap) {
      overflow += cur - cap;
      core.currency.t2r3avel_value = cap;
    } else if (cur < cap && overflow > 0) {
      const move = Math.min(overflow, cap - cur);
      core.currency.t2r3avel_value = cur + move;
      overflow -= move;
    }
  } else {
    overflow = 0;
  }
  const changed = overflow !== prev;
  if (changed) {
    tr.o2v3erflow = overflow;
    sendTravelPush(ctx, 16308, { s2e3c: overflow });
  }
  return { changed, core, overflow };
}

/** 每个 Travel 操作共用：结算完成任务英雄、同步溢出。 */
function syncTravelState(ctx, tr, now) {
  let changed = settleFinishedTasks(ctx, tr, now);
  const over = normalizeTravelOverflow(ctx, tr);
  if (over.changed) changed = true;
  return { changed, core: over.core };
}

/** 与客户端 bc1finitTourlRed 一致：有可领取任务、线索点 >= 2000 或溢出 > 0 时红点。 */
export function travelRedDot(ctx, tr, core, now) {
  const tasks = tr && Array.isArray(tr.tasks) ? tr.tasks : [];
  const claimable = tasks.some((task) => {
    const finish = toInt(task && task.f2i3nish, 0);
    return finish > 0 && now >= finish;
  });
  const cur = core ? Math.max(0, toInt(core.currency.t2r3avel_value, 0)) : 0;
  const overflow = tr ? Math.max(0, toInt(tr.o2v3erflow, 0)) : 0;
  return claimable || cur >= 2000 || overflow > 0 ? 1 : 0;
}

function taskView(task) {
  return {
    i2d: toInt(task.i2d, 0),
    b2a3se_id: toInt(task.b2a3se_id, 0),
    r2a3re_id: toInt(task.r2a3re_id, 1),
    c2o3nds: (task.c2o3nds || []).map((cond) => ({
      c2o3nd_id: toInt(cond && cond.c2o3nd_id, 0),
    })),
    f2i3nish: toInt(task.f2i3nish, 0),
    h2e3ro_list: (task.h2e3ro_list || []).map((hero) => ({
      h2e3ro_id: toInt(hero && hero.h2e3ro_id, 0),
    })),
    r2e3ward: (task.r2e3ward || []).map((reward) => ({
      b2a3se_id: toInt(reward && reward.b2a3se_id, 0),
      n2u3m: toInt(reward && reward.n2u3m, 0),
    })),
    m2a3x_num: toInt(task.m2a3x_num, travelMaxHeroesSafe(task)),
  };
}

function travelMaxHeroesSafe(task) {
  return Math.max(1, toInt(task && task.m2a3x_num, 4));
}

export function travelView(ctx) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  let changed = stateChanged;
  if (!tr) {
    if (changed) save(ctx);
    return {
      l2i3st: [],
      f2a3me_lev: 1,
      f2r3ee_times: 0,
      f2l3ush_times: 0,
      r2e3d_dot: 0,
      o2v3erflow: 0,
      i2s3_auto: 0,
      t2o3tal_times: 0,
      m2a3x_num: 0,
    };
  }
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  if (changed) save(ctx);
  const redDot = travelRedDot(ctx, tr, sync.core, now);
  return {
    l2i3st: tr.tasks.map(taskView),
    f2a3me_lev: toInt(tr.f2a3me_lev, 1),
    f2r3ee_times: toInt(tr.f2r3ee_times, 0),
    f2l3ush_times: toInt(tr.f2l3ush_times, 0),
    r2e3d_dot: redDot,
    o2v3erflow: toInt(tr.o2v3erflow ?? tr.o2v3rflow, 0),
    i2s3_auto: toInt(tr.i2s3_auto, 0),
    t2o3tal_times: toInt(tr.t2o3tal_times, 0),
    m2a3x_num: travelClueMax(ctx.config),
  };
}

function findTask(tr, id) {
  const target = toInt(id, 0);
  return tr && Array.isArray(tr.tasks)
    ? tr.tasks.find((task) => toInt(task.i2d, 0) === target) || null
    : null;
}

function heroAssigned(tr, heroId, exceptTaskId = 0) {
  const id = toInt(heroId, 0);
  if (id <= 0) return false;
  return tr.tasks.some((task) => {
    if (toInt(task.i2d, 0) === toInt(exceptTaskId, 0)) return false;
    return (task.h2e3ro_list || []).some((hero) => toInt(hero && hero.h2e3ro_id, 0) === id);
  });
}

function heroMeetsCondition(hero, condRow) {
  if (!hero || !condRow) return false;
  const realm = toInt(condRow.r2e3alm, 0);
  const star = toInt(condRow.s2t3ar, 0);
  if (realm > 0 && toInt(hero.r2e3alm, 0) !== realm) return false;
  if (star > 0 && toInt(hero.s2t3ar, 0) < star) return false;
  return true;
}

function normalizeHeroIds(input) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(input) ? input : [];
  for (const item of list) {
    const id = toInt(item && typeof item === "object" ? (item.h2e3ro_id ?? item.hero_id ?? item.i2d) : item, 0);
    if (id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function validateHeroSelection(ctx, tr, task, heroIds) {
  const coreResult = ensureCore(ctx.player, ctx.config);
  if (!coreResult || !coreResult.core) return { ok: false, msg: "角色数据不存在" };
  const maxHeroes = Math.max(1, toInt(task.m2a3x_num, travelMaxHeroes(ctx.config)));
  if (heroIds.length === 0) return { ok: false, msg: "没选择英雄" };
  if (heroIds.length > maxHeroes) return { ok: false, msg: "选择已上限" };
  const heroes = [];
  for (const id of heroIds) {
    const hero = (coreResult.core.heroes.list || []).find((h) => toInt(h && h.i2d, 0) === id);
    if (!hero) return { ok: false, msg: "英雄不存在" };
    if (heroAssigned(tr, id, task.i2d)) return { ok: false, msg: "当前英雄已派遣，无法选择" };
    heroes.push(hero);
  }
  for (const cond of task.c2o3nds || []) {
    const row = conditionRow(ctx.config, cond && cond.c2o3nd_id);
    const need = Math.max(1, toInt(row && row.n2u3m, 1));
    const matched = heroes.filter((hero) => heroMeetsCondition(hero, row)).length;
    if (matched < need) return { ok: false, msg: "没有满足条件的英雄" };
  }
  return { ok: true, msg: "ok", heroes, core: coreResult.core };
}

function dispatchCost(config, task) {
  const row = rarityRow(config, task.r2a3re_id);
  return parseGain(String(row && row.l2o3ss ? row.l2o3ss : ""))
    .map((item) => ({ id: toInt(item.id, 0), num: toInt(item.num, 0) }))
    .filter((item) => item.id > 0 && item.num > 0);
}

function dispatchSeconds(config, task) {
  const row = rarityRow(config, task.r2a3re_id);
  return Math.max(1, toInt(row && row.n2e3ed_sec, 7200));
}

function fail(id, msg, extra = {}) {
  return { c2o3de: 0, m2s3g: msg, i2d: toInt(id, 0), ...extra };
}

export function setTravelHeroes(ctx, id, heroList) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return fail(id, "角色未登录");
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  const task = findTask(tr, id);
  if (!task) {
    if (changed) save(ctx);
    return fail(id, "任务不存在");
  }
  if (toInt(task.f2i3nish, 0) > 0) {
    if (changed) save(ctx);
    return fail(id, "任务已派出");
  }
  const heroIds = normalizeHeroIds(heroList);
  const check = validateHeroSelection(ctx, tr, task, heroIds);
  if (!check.ok) {
    if (changed) save(ctx);
    return fail(id, check.msg);
  }
  const cost = dispatchCost(ctx.config, task);
  if (cost.length > 0 && !consumeRewards(check.core, cost, ctx.config)) {
    if (changed) save(ctx);
    return fail(id, "线索点不足");
  }
  task.h2e3ro_list = heroIds.map((heroId) => ({ h2e3ro_id: heroId }));
  task.f2i3nish = now + dispatchSeconds(ctx.config, task);
  tr.t2o3tal_times = Math.max(0, toInt(tr.t2o3tal_times, 0)) + 1;
  save(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    i2d: toInt(task.i2d, 0),
    h2e3ro_list: heroIds.map((heroId) => ({ h2e3ro_id: heroId })),
    f2i3nish: task.f2i3nish,
  };
}

export function claimTravelTasks(ctx, idList) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return { c2o3de: 0, m2s3g: "角色未登录", l2i3st: [] };
  let changed = stateChanged;
  const ids = [];
  const seen = new Set();
  for (const item of Array.isArray(idList) ? idList : []) {
    const id = toInt(item && typeof item === "object" ? (item.i2d ?? item.id) : item, 0);
    if (id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const coreResult = ensureCore(ctx.player, ctx.config);
  const core = coreResult && coreResult.core;
  const claimed = [];
  for (const id of ids) {
    const task = findTask(tr, id);
    if (!task) continue;
    const finish = toInt(task.f2i3nish, 0);
    if (finish <= 0 || now < finish) continue;
    const rewards = (task.r2e3ward || [])
      .map((reward) => ({ id: toInt(reward.b2a3se_id, 0), num: toInt(reward.n2u3m, 0) }))
      .filter((reward) => reward.id > 0 && reward.num > 0);
    if (core && rewards.length > 0) {
      try { grantRewards(core, rewards, ctx.config); } catch { /* ignore */ }
    }
    tr.tasks = tr.tasks.filter((row) => toInt(row.i2d, 0) !== id);
    claimed.push(id);
  }
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  if (claimed.length === 0) {
    if (changed) save(ctx);
    return { c2o3de: 0, m2s3g: "没有可领取的任务", l2i3st: [] };
  }
  save(ctx);
  return {
    c2o3de: 1,
    m2s3g: "领取成功",
    l2i3st: claimed.map((id) => ({ i2d: id })),
  };
}

function autoPickHeroes(ctx, tr, task) {
  const coreResult = ensureCore(ctx.player, ctx.config);
  if (!coreResult || !coreResult.core) return null;
  const maxHeroes = Math.max(1, toInt(task.m2a3x_num, travelMaxHeroes(ctx.config)));
  const available = (coreResult.core.heroes.list || [])
    .filter((hero) => hero && !heroAssigned(tr, hero.i2d, task.i2d))
    .sort((a, b) => toInt(b.s2t3ar, 0) - toInt(a.s2t3ar, 0) || toInt(a.i2d, 0) - toInt(b.i2d, 0));
  const chosen = [];
  const chosenIds = new Set();
  for (const cond of task.c2o3nds || []) {
    const row = conditionRow(ctx.config, cond && cond.c2o3nd_id);
    const need = Math.max(1, toInt(row && row.n2u3m, 1));
    let picked = 0;
    for (const hero of available) {
      if (picked >= need) break;
      const id = toInt(hero.i2d, 0);
      if (chosenIds.has(id) || !heroMeetsCondition(hero, row)) continue;
      chosenIds.add(id);
      chosen.push(id);
      picked += 1;
    }
    if (picked < need) return null;
  }
  if (chosen.length === 0) {
    if (available.length === 0) return null;
    chosen.push(toInt(available[0].i2d, 0));
  }
  if (chosen.length > maxHeroes) return null;
  return chosen;
}

export function autoDispatchTravelTask(ctx, id, sign) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return fail(id, "角色未登录", { f2i3nish: 0, sign: toInt(sign, 0) });
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  const task = findTask(tr, id);
  if (!task) {
    if (changed) save(ctx);
    return fail(id, "任务不存在", { f2i3nish: 0, sign: toInt(sign, 0) });
  }
  if (toInt(task.f2i3nish, 0) > 0) {
    if (changed) save(ctx);
    return fail(id, "任务已派出", { f2i3nish: toInt(task.f2i3nish, 0), sign: toInt(sign, 0) });
  }
  const heroIds = autoPickHeroes(ctx, tr, task);
  if (!heroIds) {
    if (changed) save(ctx);
    return fail(id, "没有满足条件的英雄", { f2i3nish: 0, sign: toInt(sign, 0) });
  }
  const check = validateHeroSelection(ctx, tr, task, heroIds);
  if (!check.ok) {
    if (changed) save(ctx);
    return fail(id, check.msg, { f2i3nish: 0, sign: toInt(sign, 0) });
  }
  const cost = dispatchCost(ctx.config, task);
  if (cost.length > 0 && !consumeRewards(check.core, cost, ctx.config)) {
    if (changed) save(ctx);
    return fail(id, "线索点不足", { f2i3nish: 0, sign: toInt(sign, 0) });
  }
  task.h2e3ro_list = heroIds.map((heroId) => ({ h2e3ro_id: heroId }));
  task.f2i3nish = now + dispatchSeconds(ctx.config, task);
  tr.t2o3tal_times = Math.max(0, toInt(tr.t2o3tal_times, 0)) + 1;
  save(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    i2d: toInt(task.i2d, 0),
    f2i3nish: task.f2i3nish,
    sign: toInt(sign, 0),
  };
}

/**
 * 16303 加速/立即完成：对进行中的任务按剩余时间消耗 t4r5avel_cfg[5] 的星钻，
 * 立即发放任务奖励并移除任务（释放英雄），重复请求因任务不存在而失败。
 */
export function speedUpTravelTask(ctx, id) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return fail(id, "角色未登录");
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  const task = findTask(tr, id);
  if (!task) {
    if (changed) save(ctx);
    return fail(id, "任务不存在");
  }
  const finish = toInt(task.f2i3nish, 0);
  if (finish <= 0) {
    if (changed) save(ctx);
    return fail(id, "任务未派出");
  }
  if (now >= finish) {
    if (changed) save(ctx);
    return fail(id, "任务已完成，请领取奖励");
  }
  const cost = travelSpeedCost(ctx.config, finish - now);
  const coreResult = ensureCore(ctx.player, ctx.config);
  const core = (coreResult && coreResult.core) || sync.core;
  if (!core) {
    if (changed) save(ctx);
    return fail(id, "角色数据不存在");
  }
  if (cost.length > 0 && !consumeRewards(core, cost, ctx.config)) {
    if (changed) save(ctx);
    return fail(id, "星钻不足");
  }
  const rewards = (task.r2e3ward || [])
    .map((reward) => ({ id: toInt(reward.b2a3se_id, 0), num: toInt(reward.n2u3m, 0) }))
    .filter((reward) => reward.id > 0 && reward.num > 0);
  if (rewards.length > 0) {
    try { grantRewards(core, rewards, ctx.config); } catch { /* ignore */ }
  }
  tr.tasks = tr.tasks.filter((row) => toInt(row.i2d, 0) !== toInt(id, 0));
  const after = normalizeTravelOverflow(ctx, tr);
  if (after.changed) changed = true;
  save(ctx);
  return { c2o3de: 1, m2s3g: "加速完成", i2d: toInt(id, 0) };
}

/**
 * 16304 刷新任务：替换全部未派出任务，在途/待领取任务保留。
 * 消耗优先级与客户端一致：免费刷新次数 -> 刷新卷 20130100 -> 星钻（按次数档位）。
 */
export function refreshTravelTasks(ctx) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return { c2o3de: 0, m2s3g: "角色未登录" };
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  const idle = tr.tasks.filter((task) => toInt(task.f2i3nish, 0) === 0);
  if (idle.length === 0) {
    if (changed) save(ctx);
    return { c2o3de: 0, m2s3g: "没有可刷新的任务" };
  }
  const coreResult = ensureCore(ctx.player, ctx.config);
  const core = (coreResult && coreResult.core) || sync.core;
  if (!core) {
    if (changed) save(ctx);
    return { c2o3de: 0, m2s3g: "角色数据不存在" };
  }
  const free = toInt(tr.f2r3ee_times, 0);
  if (free > 0) {
    tr.f2r3ee_times = free - 1;
  } else {
    const itemId = travelRefreshItemId(ctx.config);
    if (itemId > 0 && bagCount(core, itemId) > 0) {
      if (!consumeRewards(core, [{ id: itemId, num: 1 }], ctx.config)) {
        if (changed) save(ctx);
        return { c2o3de: 0, m2s3g: "刷新卷不足" };
      }
    } else {
      const maxTimes = travelFlushMax(ctx.config);
      const used = toInt(tr.f2l3ush_times, 0);
      if (maxTimes > 0 && used >= maxTimes) {
        if (changed) save(ctx);
        return { c2o3de: 0, m2s3g: "刷新次数已达上限" };
      }
      const cost = travelRefreshCost(ctx.config, used);
      if (cost.length === 0) {
        if (changed) save(ctx);
        return { c2o3de: 0, m2s3g: "刷新配置缺失" };
      }
      if (!consumeRewards(core, cost, ctx.config)) {
        if (changed) save(ctx);
        return { c2o3de: 0, m2s3g: "星钻不足" };
      }
      tr.f2l3ush_times = used + 1;
    }
  }
  const kept = tr.tasks.filter((task) => toInt(task.f2i3nish, 0) > 0);
  const slots = travelSlots(ctx.config);
  const need = Math.max(0, slots - kept.length);
  tr.tasks = kept;
  generateTasks(ctx.config, tr, need);
  const after = normalizeTravelOverflow(ctx, tr);
  if (after.changed) changed = true;
  save(ctx);
  return { c2o3de: 1, m2s3g: "刷新成功" };
}

/** 16306：查询红点（有可领取任务 / 线索点 >= 2000 / 溢出 > 0）。 */
export function travelRedDotView(ctx) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return { r2e3d_dot: 0 };
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  if (changed) save(ctx);
  return { r2e3d_dot: travelRedDot(ctx, tr, sync.core, now) };
}

/** 16307：切换自动派遣开关，持久化 i2s_auto 并回显。 */
export function toggleTravelAuto(ctx) {
  const now = nowSec(ctx);
  const { tr, changed: stateChanged } = ensureTravelState(ctx.player, ctx.config, { now });
  if (!tr) return { c2o3de: 0, m2s3g: "角色未登录", i2s3_auto: 0 };
  let changed = stateChanged;
  const sync = syncTravelState(ctx, tr, now);
  if (sync.changed) changed = true;
  tr.i2s3_auto = toInt(tr.i2s3_auto, 0) ? 0 : 1;
  save(ctx);
  return {
    c2o3de: 1,
    m2s3g: tr.i2s3_auto ? "已开启自动派遣" : "已关闭自动派遣",
    i2s3_auto: tr.i2s3_auto,
  };
}

export default {
  ensureTravelState,
  travelView,
  setTravelHeroes,
  claimTravelTasks,
  autoDispatchTravelTask,
  speedUpTravelTask,
  refreshTravelTasks,
  travelRedDotView,
  toggleTravelAuto,
  travelRedDot,
};
