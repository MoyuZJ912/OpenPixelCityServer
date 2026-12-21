// 福利页 P2：
//   22204/22205 每日首充档位（w4e5lfare_cfg[4]）
//   22206/22207 超值首充占位读（客户端当前无 22206 回包处理）
//   23134/23135/23137 超值首充特殊礼包（a4c5tivity_gift_cfg[1][10] 列表 + [3] 每日奖励）
//   23677/23678/23679 新春首充（yy_sf_first_charge_cfg）
//   23800-23806/23809/23810 好友分享（s4h5are_cfg）
//   23400/23148/22209/22211-22217/12084 福利页预取（真实配置驱动的入口/空列表）
//   23423/23424/23535 其它活动最小读
import {
  getEconomy,
  safeInt,
  parseGoods,
  grantItems,
  dayKey,
  weekKey,
  monthKey,
  openDay,
  isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/welfare-p2.js";
const DAY_SECONDS = 86400;

function save(ctx) {
  if (ctx.player) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 上层记录 */ }
  }
}

function welfareRows(api, section) {
  const conf = api.welfareCfg() || {};
  return conf[String(section)] || {};
}

function specialGiftIds(api) {
  const conf = (api.activityGift() || {})["1"] || {};
  return String((conf["10"] || {}).v2a3l || "")
    .split(",")
    .map((x) => safeInt(x, 0))
    .filter((x) => x > 0);
}

function specialGift(api, id) {
  const g = ((api.activityGift() || {})["2"] || {})[String(id)];
  return isObject(g) ? g : null;
}

function specialDayRows(api, id) {
  const rows = [];
  for (const [key, row] of Object.entries((api.activityGift() || {})["3"] || {})) {
    if (!isObject(row)) continue;
    if (safeInt(row.g2i3ft_id, 0) !== safeInt(id, 0)) continue;
    rows.push({ key, day: safeInt(row.d2a3y, 0), goods: parseGoods(row.a2w3ard) });
  }
  rows.sort((a, b) => a.day - b.day);
  return rows;
}

function ensureFirstCharge(econ) {
  if (!isObject(econ.firstCharge)) econ.firstCharge = { bought: {}, claimed: {}, gifts: {}, springBought: {} };
  const fc = econ.firstCharge;
  if (!isObject(fc.gifts)) fc.gifts = {};
  if (!isObject(fc.springBought)) fc.springBought = {};
  if (!isObject(fc.bought)) fc.bought = {};
  if (!isObject(fc.claimed)) fc.claimed = {};
  return fc;
}

function ensureShare(econ) {
  if (!isObject(econ.share)) {
    econ.share = {
      weekKey: "", monthKey: "", weekCount: 0, monthCount: 0,
      weekGain: [], monthGain: [], friendGain: [], team: [], dsf: 0,
    };
  }
  const st = econ.share;
  for (const key of ["weekGain", "monthGain", "friendGain", "team"]) {
    if (!Array.isArray(st[key])) st[key] = [];
  }
  return st;
}

function refreshSharePeriods(econ, nowMs) {
  const st = ensureShare(econ);
  const wk = weekKey(nowMs);
  const mk = monthKey(nowMs);
  if (st.weekKey !== wk) {
    st.weekKey = wk;
    st.weekCount = 0;
    st.weekGain = [];
  }
  if (st.monthKey !== mk) {
    st.monthKey = mk;
    st.monthCount = 0;
    st.monthGain = [];
    st.friendGain = [];
  }
  return st;
}

function socialFriends(ctx) {
  const ps = ctx.player && ctx.player.state ? ctx.player.state.social : null;
  const ids = Array.isArray(ps && ps.friends) ? ps.friends : [];
  const out = [];
  for (const raw of ids) {
    const id = safeInt(raw, 0);
    if (id <= 0) continue;
    let p = null;
    try { p = ctx.store && typeof ctx.store.getPlayer === "function" ? ctx.store.getPlayer(id) : null; } catch { p = null; }
    if (!p) continue;
    out.push({
      p2l3ayer_id: p.id,
      n2a3me: String(p.name || ""),
      l2e3vel: safeInt(p.level, 1),
      s2h3ow: [],
    });
  }
  return out;
}

export function registerWelfareP2(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(22204, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const core = econ.__core;
    const day = openDay(ctx.player, ctx.now);
    const claimed = new Set((econ.welfare.claimed || []).map(Number));
    const list = [];
    for (const [key, row] of Object.entries(welfareRows(api, 4))) {
      if (!isObject(row)) continue;
      const id = safeInt(row.i2d ?? key, 0);
      if (id <= 0) continue;
      if (day < safeInt(row.m2i3n, 0) || day > safeInt(row.m2a3x, 99999)) continue;
      if (claimed.has(id)) list.push({ i2d: id });
    }
    if (dirty) save(ctx);
    return {
      c2h3arge: Math.max(0, safeInt(core && core.chargeGold, 0)),
      r2e3ward: list,
    };
  }, "每日首充档位列表：w4e5lfare_cfg[4] 按开服天数过滤并返回已领档位");

  reg(22205, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const fail = (msg) => ({ r2e3s: 0, m2s3g: msg, i2d: id });
    const row = Object.values(welfareRows(api, 4)).find((r) => isObject(r) && safeInt(r.i2d, 0) === id);
    if (!isObject(row)) return fail("奖励不存在");
    const day = openDay(ctx.player, ctx.now);
    if (day < safeInt(row.m2i3n, 0) || day > safeInt(row.m2a3x, 99999)) return fail("档位未开放");
    const core = econ.__core;
    if (safeInt(core && core.chargeGold, 0) < safeInt(row.c2n3y, 0)) return fail("累计充值未达标");
    if (!Array.isArray(econ.welfare.claimed)) econ.welfare.claimed = [];
    if (econ.welfare.claimed.map(Number).includes(id)) return fail("奖励已领取");
    const cfg1 = welfareRows(api, 1);
    const endText = cfg1["16"] && cfg1["16"].v2a3lue;
    const endAt = parseCfgTime(endText);
    const expired = endAt > 0 && Math.floor(Number(ctx.now) / 1000) > endAt;
    const rewards = parseGoods(expired ? row.n2e3w_gain : row.g2a3in);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    econ.welfare.claimed.push(id);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { r2e3s: 1, m2s3g: "ok", i2d: id };
  }, "每日首充档位领取：按开服天数/累计充值校验，幂等发奖");

  reg(22206, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const core = econ.__core;
    return {
      e2n3d_sec: 0,
      c2h3arge: Math.max(0, safeInt(core && core.chargeGold, 0)),
      l2i3st: [],
      r2e3ward: [],
      i2s3_flag: 0,
    };
  }, "超值首充占位读（客户端当前无 22206 回包处理逻辑）");

  reg(22207, async (ctx) => {
    const grade = safeInt(ctx.data.g2r3ade, 0);
    return { r2e3s: 1, m2s3g: "ok", g2r3ade: grade, r2e3ward: [], e2n3d_sec: 0 };
  }, "超值首充档位占位读");

  // 23134 超值首充礼包列表
  reg(23134, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const fc = ensureFirstCharge(econ);
    const special = specialGiftIds(api);
    const day = openDay(ctx.player, ctx.now);
    const lv = safeInt(ctx.player && ctx.player.level, 1);
    const giftList = [];
    let last = 0;
    let flag = 0;
    for (const id of special) {
      const gift = specialGift(api, id);
      if (!gift) continue;
      const open = day >= safeInt(gift.o2p3en_day_min, 0) &&
        day <= safeInt(gift.o2p3en_day_max, 99999) &&
        lv >= safeInt(gift.l2e3vel_min, 0) &&
        lv <= safeInt(gift.l2e3vel_max, 999);
      const st = isObject(fc.gifts[String(id)]) ? fc.gifts[String(id)] : {};
      const buyTime = safeInt(st.buyTime, 0);
      if (buyTime > 0) last = id;
      if (open) flag = 1;
      giftList.push({
        gift_id: id,
        buy_time: Math.max(0, buyTime),
        day_list: (Array.isArray(st.days) ? st.days : [])
          .map((d) => safeInt(d, 0))
          .filter((d) => d > 0)
          .map((d) => ({ day: d })),
        open: open ? 1 : 0,
      });
    }
    save(ctx);
    return {
      gift_list: giftList,
      i2s3_last: last ? 1 : 0,
      f2l3ag: flag,
      end_time: 0,
    };
  }, "超值首充礼包列表：返回购买日与已领每日奖励");

  // 23135 领取超值首充所有当前可领每日奖励
  reg(23135, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const fc = ensureFirstCharge(econ);
    const st = fc.gifts[String(id)];
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, n2e3xt_gift_id: 0, i2s3_last: 0 });
    if (!specialGift(api, id)) return fail("礼包不存在");
    if (!isObject(st) || safeInt(st.buyTime, 0) <= 0) return fail("礼包尚未购买");
    const today = openDay(ctx.player, ctx.now);
    if (!Array.isArray(st.days)) st.days = [];
    const rows = specialDayRows(api, id);
    let next = 0;
    const allGoods = [];
    for (const row of rows) {
      if (row.day <= 0 || st.days.includes(row.day)) continue;
      if (today < safeInt(st.buyTime, 0) + row.day - 1) continue;
      allGoods.push(...row.goods);
    }
    const affected = baseIdsOf(allGoods);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    for (const row of rows) {
      if (row.day <= 0 || st.days.includes(row.day)) continue;
      if (today < safeInt(st.buyTime, 0) + row.day - 1) continue;
      grantItems(econ, row.goods);
      st.days.push(row.day);
      if (!next) next = row.day;
    }
    save(ctx);
    if (allGoods.length) {
      pushPlayerInfo(ctx);
      if (affected.length) pushBagDiff(ctx, before, affected);
    }
    return { c2o3de: 1, m2s3g: "ok", n2e3xt_gift_id: 0, i2s3_last: 1 };
  }, "超值首充批量领奖：按购买日逐日解锁，幂等入包");

  // 23137 领取指定超值首充每日奖励
  reg(23137, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.id, 0);
    const day = safeInt(ctx.data.day, 0);
    const fail = (msg) => ({ code: 0, msg, id, day });
    const fc = ensureFirstCharge(econ);
    const st = fc.gifts[String(id)];
    if (!specialGift(api, id)) return fail("礼包不存在");
    if (!isObject(st) || safeInt(st.buyTime, 0) <= 0) return fail("礼包尚未购买");
    const row = specialDayRows(api, id).find((r) => r.day === day);
    if (!row) return fail("奖励不存在");
    const today = openDay(ctx.player, ctx.now);
    if (today < safeInt(st.buyTime, 0) + day - 1) return fail("奖励尚未开放");
    if (!Array.isArray(st.days)) st.days = [];
    if (st.days.includes(day)) return fail("奖励已领取");
    const affected = baseIdsOf(row.goods);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, row.goods);
    st.days.push(day);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { code: 1, msg: "ok", id, day };
  }, "超值首充每日奖励领取：购买日/天数/幂等校验");

  // 23679 新春首充活动结束时间/活动 id（当前配置无进行中活动时返回 0）
  reg(23679, async (ctx) => {
    return { activity_id: 0, end_sec: 0 };
  }, "新春首充活动探测：无进行中活动返回 activity_id=0");

  reg(23677, async (ctx) => {
    const activityId = safeInt(ctx.data.activity_id, 0);
    const fail = { activity_id: activityId, one_list: [], two_list: [], buy_sec: 0 };
    if (!activityId) return fail;
    const { econ } = getEconomy(ctx.player, ctx.now);
    const fc = ensureFirstCharge(econ);
    const conf = api.firstChargeCfg() || {};
    const one = Object.entries(conf["2"] || {}).map(([key, row]) => {
      const id = safeInt(row && row.i2d, safeInt(key, 0));
      const bought = safeInt(fc.springBought[`2:${id}`], 0);
      return { gift_id: id, status: bought ? 2 : 0 };
    });
    const two = Object.entries(conf["3"] || {}).map(([key, row]) => {
      const id = safeInt(row && row.i2d, safeInt(key, 0));
      const bought = safeInt(fc.springBought[`3:${id}`], 0);
      return { gift_id: id, status: bought ? 2 : 0 };
    });
    return { activity_id: activityId, one_list: one, two_list: two, buy_sec: 0 };
  }, "新春首充列表：按已购档位返回状态");

  reg(23678, async (ctx) => {
    const activityId = safeInt(ctx.data.activity_id, 0);
    const giftId = safeInt(ctx.data.gift_id, 0);
    const fail = (msg) => ({ code: 0, msg, activity_id: activityId });
    const conf = api.firstChargeCfg() || {};
    let row = null;
    for (const section of ["2", "3"]) {
      row = Object.values(conf[section] || {}).find((r) => isObject(r) && safeInt(r.i2d, 0) === giftId) || row;
    }
    if (!row) return fail("礼包不存在");
    const { econ } = getEconomy(ctx.player, ctx.now);
    const fc = ensureFirstCharge(econ);
    const chargeId = safeInt(row.c2h3arge_id, 0);
    if (chargeId > 0 && !safeInt(fc.springBought[String(giftId)], 0)) return fail("礼包尚未购买");
    if (!isObject(fc.claimed)) fc.claimed = {};
    if (safeInt(fc.claimed[`spring_${giftId}`], 0)) return fail("礼包已领取");
    const rewards = parseGoods(row.g2a3in);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    fc.claimed[`spring_${giftId}`] = 1;
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { code: 1, msg: "ok", activity_id: activityId };
  }, "新春首充领取：免费档需先购首档，按档位幂等");

  // 23800 好友分享主信息
  reg(23800, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = refreshSharePeriods(econ, ctx.now);
    const friends = socialFriends(ctx);
    const monthLevel = safeInt((((api.shareCfg() || {})["1"] || {})["6"] || {}).v2a3l, 0);
    const monthList = friends.filter((f) => f.l2e3vel >= monthLevel);
    save(ctx);
    return {
      w2e3ek_count: Math.max(0, safeInt(st.weekCount, 0)),
      w2e3ek_gain: (st.weekGain || []).map((id) => ({ i2d: safeInt(id, 0) })),
      m2o3nth_list: monthList,
      m2o3nth_gain: (st.monthGain || []).map((id) => ({ i2d: safeInt(id, 0) })),
      f2r3iend_list: friends,
      f2r3iend_gain: (st.friendGain || []).map((x) => ({
        i2d: safeInt(x && x.i2d, 0),
        g2a3in: safeInt(x && x.g2a3in, 0),
      })),
      m2a3rk: st.weekCount > 0 ? 1 : 0,
    };
  }, "好友分享主信息：周期分享次数/已领奖励/好友列表");

  // 23801 分享一次
  reg(23801, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = refreshSharePeriods(econ, ctx.now);
    const effectHours = Math.max(0, safeInt((((api.shareCfg() || {})["1"] || {})["1"] || {}).v2a3l, 0));
    const nowS = Math.floor(Number(ctx.now) / 1000);
    const last = safeInt(st.lastShareAt, 0);
    if (effectHours > 0 && last > 0 && nowS - last < effectHours * 3600) {
      return { w2e3ek_count: safeInt(st.weekCount, 0), r2e3s: 0, m2s3g: "分享冷却中" };
    }
    st.weekCount = safeInt(st.weekCount, 0) + 1;
    st.monthCount = safeInt(st.monthCount, 0) + 1;
    st.lastShareAt = nowS;
    save(ctx);
    return { w2e3ek_count: st.weekCount, r2e3s: 1, m2s3g: "ok" };
  }, "好友分享：按 effect_time 小时冷却，累计周/月分享次数");

  // 23802 领取周分享奖励
  reg(23802, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = refreshSharePeriods(econ, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const fail = (msg) => ({ i2d: id, r2e3s: 0, m2s3g: msg });
    const conf = (api.shareCfg() || {})["2"] || {};
    if (!isObject(conf[String(id)])) return fail("奖励不存在");
    const need = safeInt(conf[String(id)].c2o3unt, 0);
    if (safeInt(st.weekCount, 0) < need) return fail("分享次数不足");
    if (st.weekGain.map(Number).includes(id)) return fail("奖励已领取");
    const rewards = parseGoods(conf[String(id)].a2w3ard);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    st.weekGain.push(id);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { i2d: id, r2e3s: 1, m2s3g: "ok" };
  }, "周分享奖励领取：按 c2o3unt 门槛校验并幂等");

  // 23803 领取月分享奖励
  reg(23803, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = refreshSharePeriods(econ, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const fail = (msg) => ({ i2d: id, r2e3s: 0, m2s3g: msg });
    const conf = (api.shareCfg() || {})["3"] || {};
    if (!isObject(conf[String(id)])) return fail("奖励不存在");
    const need = safeInt(conf[String(id)].c2o3unt, 0);
    if (safeInt(st.monthCount, 0) < need) return fail("分享次数不足");
    if (st.monthGain.map(Number).includes(id)) return fail("奖励已领取");
    const rewards = parseGoods(conf[String(id)].a2w3ard);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    st.monthGain.push(id);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { i2d: id, r2e3s: 1, m2s3g: "ok" };
  }, "月分享奖励领取：按 c2o3unt 门槛校验并幂等");

  // 23804 领取好友分享奖励（s4h5are_cfg[4] 按好友等级/数量）
  reg(23804, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = refreshSharePeriods(econ, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const fail = (msg) => ({ i2d: id, r2e3s: 0, m2s3g: msg });
    const conf = (api.shareCfg() || {})["4"] || {};
    const row = conf[String(id)];
    if (!isObject(row)) return fail("奖励不存在");
    if (st.friendGain.some((x) => safeInt(x && x.i2d, 0) === id)) return fail("奖励已领取");
    const needLevel = safeInt(row.l2e3vel, 0);
    const needCount = safeInt(row.c2o3unt, 0);
    const count = socialFriends(ctx).filter((f) => f.l2e3vel >= needLevel).length;
    if (count < needCount) return fail("好友数量不足");
    const rewards = parseGoods(row.a2w3ard);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    st.friendGain.push({ i2d: id, g2a3in: needCount });
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { i2d: id, r2e3s: 1, m2s3g: "ok" };
  }, "好友分享奖励领取：按好友等级/数量门槛校验并幂等");

  // 23805 游戏圈/组队列表
  reg(23805, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = ensureShare(econ);
    return {
      l2i3st: (st.team || []).map((id) => ({ i2d: safeInt(id, 0) })),
    };
  }, "游戏圈/组队列表");

  // 23806 绑定游戏圈/组队
  reg(23806, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = ensureShare(econ);
    const id = safeInt(ctx.data.i2d, 0);
    const fail = (msg) => ({ r2e3s: 0, m2s3g: msg, i2d: id });
    const conf = (api.shareCfg() || {})["5"] || {};
    const row = Object.values(conf).find((r) => isObject(r) && safeInt(r.i2d, 0) === id);
    if (!row) return fail("配置不存在");
    if (st.team.includes(id)) return fail("奖励已领取");
    const rewards = parseGoods(row.r2e3ward);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (rewards.length) grantItems(econ, rewards);
    st.team.push(id);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { r2e3s: 1, m2s3g: "ok", i2d: id };
  }, "游戏圈/组队绑定：校验 s4h5are_cfg[5] 并幂等");

  // 23809 DSF 状态 / 23810 DSF 绑定
  reg(23809, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = ensureShare(econ);
    return { s2t3atus: safeInt(st.dsf, 0) ? 1 : 0 };
  }, "DSF 状态读取");

  reg(23810, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = ensureShare(econ);
    st.dsf = 1;
    save(ctx);
    return { c2o3de: 1, m2s3g: "ok" };
  }, "DSF 绑定/跳转确认");

  // 23400 福利页入口/活动预取（同时下发活动列表，避免登录时活动中心空白）
  reg(23400, async (ctx) => {
    const entrance = [];
    for (const [key, row] of Object.entries(welfareRows(api, 6))) {
      if (!isObject(row)) continue;
      const id = safeInt(row.t2y3pe ?? key, 0);
      if (id <= 0) continue;
      entrance.push({
        i2d: id,
        e2n3trance: safeInt(row.e2n3trance, 0),
        n2a3me: String(row.n2a3me || ""),
        i2c3on_id: 0,
        i2c3on_res: String(row.i2c3on || ""),
        s2t3art_sec: 0,
        e2n3d_sec: 0,
      });
    }
    entrance.sort((a, b) => a.i2d - b.i2d);
    let actList = [];
    if (typeof ctx._getActivityCatalog === "function") {
      try { actList = ctx._getActivityCatalog(ctx) || []; } catch { actList = []; }
    } else if (globalThis.__xkBuildActivityCatalog) {
      try { actList = globalThis.__xkBuildActivityCatalog(ctx) || []; } catch { actList = []; }
    }
    return { e2n3trance_list: entrance, a2c3tivity_list: actList };
  }, "福利页预取：w4e5lfare_cfg[6] 入口列表 + 动态活动目录");

  // 23148 奖励列表 / 22209-22217 福利活动读 / 12084 英雄转换：按客户端协议返回空列表。
  reg(23148, async () => ({ r2e3ward_list: [] }), "福利页 23148 奖励预取（当前无进行中配置）");
  for (const id of [22209, 22211, 22212, 22213, 22214, 22215, 22216, 22217]) {
    reg(id, async () => ({ l2i3st: [] }), `福利活动 ${id} 预取（当前无进行中配置）`);
  }
  reg(12084, async () => ({ l2i3st: [] }), "英雄转换 12084 列表（当前无进行中配置）");

  // 其它活动最小读
  reg(23423, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const core = econ.__core;
    return {
      a2c3tivity_id: safeInt(ctx.data.a2c3tivity_id, 0),
      v2a3lue: Math.max(0, safeInt(core && core.chargeGold, 0)),
      l2i3st: [],
    };
  }, "累计充值活动 23423 最小读");
  reg(23424, async (ctx) => ({
    c2o3de: 0,
    m2s3g: "奖励不存在",
    a2c3tivity_id: safeInt(ctx.data.a2c3tivity_id, 0),
    i2d: safeInt(ctx.data.i2d, 0),
  }), "累计充值活动 23424 领取占位");
  reg(23535, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const core = econ.__core;
    return {
      activity_id: safeInt(ctx.data.activity_id, 0),
      value: Math.max(0, safeInt(core && core.vipExp, 0)),
      old_items: [],
      stage: 0,
    };
  }, "其它活动 23535 最小读");
}

/** 解析配置里 "{{2023,11,9},{8,0,0}}" 形式为 UTC+8 秒级时间戳。 */
function parseCfgTime(text) {
  if (typeof text !== "string") return 0;
  const m = text.match(/\{\s*\{?(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\}\s*,\s*\{?\s*(\d{1,2})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\}?\s*\}/);
  if (!m) return 0;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

