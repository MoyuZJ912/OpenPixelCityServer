// 右上角充值/福利页 P1：月卡 21121、VIP 礼包 21123-21125、每日 VIP 礼包 21124、
// 终身卡 21150、周/月限购免费领取 23121、每日充值 21133/21134。
//
// 所有发货都按 c4h5arge_cfg / a4c5tivity_gift_cfg / m4o5nth_card_cfg /
// v4i5p_cfg / forever_card_cfg 的真实字段校验（等级、开放日、限购、付费档）。
import {
  getEconomy,
  safeInt,
  parseGoods,
  grantItems,
  canAfford,
  payCosts,
  addItem,
  dayKey,
  openDay,
  isObject,
} from "./state.js";
import { buildLimitedGiftResponse, buildVipGiftList, limitedBucket } from "./charge-tabs.js";
import { playerInfo } from "../core/player.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/charge-p1.js";

function save(ctx) {
  if (!ctx.player) return;
  try { ctx.store.savePlayer(ctx.player); } catch { /* 上层记录保存异常 */ }
}

function send(ctx, id, data) {
  try { ctx.send(id, data); } catch { /* 推送失败不影响主流程 */ }
}

function vipRow(api, level) {
  const rows = (api.vipCfg() || {})["2"] || {};
  for (const [key, row] of Object.entries(rows)) {
    if (!isObject(row)) continue;
    if (safeInt(row.p2o3ol_id ?? key, 0) === safeInt(level, 0)) return row;
  }
  return null;
}

function vipGiftIds(api, level) {
  const row = vipRow(api, level);
  if (!row) return [];
  return String(row.g2i3ft ?? "")
    .split(",")
    .map((x) => safeInt(x, 0))
    .filter((x) => x > 0);
}

function giftRow(api, giftId) {
  const g = ((api.activityGift() || {})["2"] || {})[String(giftId)];
  return isObject(g) ? g : null;
}

/** 对 13=VIP 经验做真实 VIP 升级，返回 {oldLev,newLev,changed}。 */
export function addVipExp(econ, api, amount) {
  const core = econ.__core;
  if (!core || !amount) return { oldLev: safeInt(core && core.vipLev, 0), newLev: safeInt(core && core.vipLev, 0), changed: false };
  const oldLev = safeInt(core.vipLev, 0);
  core.vipExp = safeInt(core.vipExp, 0) + safeInt(amount, 0);
  const rows = (api.vipCfg() || {})["2"] || {};
  let level = 0;
  for (const [key, row] of Object.entries(rows)) {
    if (!isObject(row)) continue;
    if (core.vipExp >= safeInt(row.e2x3p, 0)) {
      level = Math.max(level, safeInt(row.p2o3ol_id ?? key, 0));
    }
  }
  core.vipLev = level;
  return { oldLev, newLev: level, changed: level !== oldLev };
}

function grantRewards(econ, api, rewards) {
  // VIP 经验必须写入 core.vipExp，而不是只加 currency 表。
  let vipExp = 0;
  const rest = [];
  for (const r of rewards || []) {
    if (safeInt(r.base_id, 0) === 13) vipExp += safeInt(r.num, 0);
    else rest.push(r);
  }
  if (rest.length) grantItems(econ, rest);
  if (vipExp) return addVipExp(econ, api, vipExp);
  return null;
}

function pushVipRefresh(ctx, api, econ, vipChange) {
  if (vipChange && vipChange.changed) {
    send(ctx, 21126, {
      o2l3d_lev: vipChange.oldLev,
      n2e3w_lev: vipChange.newLev,
      g2i3rd_count: 0,
    });
  }
  const info = (() => { try { return playerInfo(ctx); } catch { return null; } })();
  if (info) send(ctx, 11101, info);
}

function maxKey(obj) {
  let out = 0;
  for (const k of Object.keys(obj || {})) {
    const n = safeInt(k, 0);
    if (n > out) out = n;
  }
  return out;
}

/** 每日充值配置：c4h5arge_cfg[3]（r2e3ward_type 1=每日档、2=高档）。 */
function dailyChargeConfig(api) {
  const cfg = api.chargeCfg() || {};
  const rows = [];
  for (const row of Object.values(cfg["3"] || {})) {
    if (!isObject(row)) continue;
    const day = safeInt(row.r2e3ward_day, 0);
    if (day <= 0) continue;
    rows.push({
      day,
      type: safeInt(row.r2e3ward_type, 0),
      threshold: Math.max(0, safeInt(row.a2c3c_gold, 0)),
      goods: parseGoods(row.a2c3c_goods),
    });
  }
  const maxDay = rows.reduce((m, r) => Math.max(m, r.day), 0);
  const tier1 = rows.filter((r) => r.type === 1).map((r) => r.threshold);
  const thresholds = (tier1.length ? tier1 : rows.map((r) => r.threshold)).filter((n) => Number.isFinite(n));
  const minThreshold = thresholds.length ? Math.min(...thresholds) : 0;
  return { rows, maxDay, minThreshold };
}

export function registerChargeP1(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  // 21121 月卡激活/领取：累计充值达到 c2n3y 后激活，一次性发放 d2a3aily_reward*天数。
  reg(21121, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const conf = (api.monthCardCfg() || {})["1"] || {};
    const cfg = conf[String(id)];
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, i2d: id, t2i3mes: 0 });
    if (!isObject(cfg)) return fail("月卡不存在");
    const core = econ.__core;
    const progress = safeInt(core && core.chargeGold, 0);
    const need = safeInt(cfg.c2n3y, 0);
    if (progress < need) return fail("累计充值未达标");
    if (!isObject(econ.monthCards)) econ.monthCards = {};
    const st = isObject(econ.monthCards[String(id)]) ? econ.monthCards[String(id)] : {};
    const times = Math.max(0, safeInt(st.times, 0));
    const limit = Math.max(1, safeInt(cfg.t2i3mes, 1));
    const nowS = Math.floor(Number(ctx.now) / 1000);
    if (times >= limit && safeInt(st.expireAt, 0) > nowS) return fail("月卡已激活");
    const days = Math.max(1, safeInt(cfg.d2a3y, 1));
    const daily = parseGoods(cfg.d2a3ily_reward).map((g) => ({
      base_id: g.base_id,
      num: g.num * days,
    }));
    const affected = baseIdsOf(daily);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    const vipChange = grantRewards(econ, api, daily);
    econ.monthCards[String(id)] = {
      ...st,
      times: times + 1,
      expireAt: Math.floor(Number(ctx.now) / 1000) + days * 86400,
      g2o3ld: progress,
    };
    save(ctx);
    pushVipRefresh(ctx, api, econ, vipChange);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { c2o3de: 1, m2s3g: "ok", i2d: id, t2i3mes: times + 1 };
  }, "月卡激活：累计充值达标后领取 30 天奖励，记录到期时间并幂等");

  // 21123 VIP 礼包：用货币/免费方式领取（c2h3arge_id 为空）。
  reg(21123, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const level = safeInt(ctx.data.v2i3p_lev, 0);
    const giftId = safeInt(ctx.data.g2i3ft_id, 0);
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, v2i3p_lev: level, g2i3ft_id: giftId, t2i3mes: 0 });
    const core = econ.__core;
    if (safeInt(core && core.vipLev, 0) < level) return fail("VIP 等级不足");
    if (!vipGiftIds(api, level).includes(giftId)) return fail("礼包不属于该 VIP 等级");
    const gift = giftRow(api, giftId);
    if (!gift || safeInt(gift.g2i3ft_type, 0) !== 7) return fail("礼包不存在");
    if (safeInt(gift.c2h3arge_id, 0) > 0) return fail("该礼包需充值购买");
    if (!isObject(econ.vipGifts)) econ.vipGifts = {};
    const count = Math.max(0, safeInt(econ.vipGifts[String(giftId)], 0));
    const limit = Math.max(1, safeInt(gift.l2i3mit_num, 1));
    if (count >= limit) return fail("礼包已领取");
    const bid = safeInt(gift.s2e3ll_bid, 0);
    const price = safeInt(gift.s2e3ll_price, 0);
    const cost = (bid > 0 && price > 0) ? [{ base_id: bid, num: price }] : [];
    if (cost.length && !canAfford(econ, cost)) return fail("货币不足");
    const rewards = parseGoods(gift.a2w3ard);
    const affected = baseIdsOf([...cost, ...rewards]);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (cost.length && !payCosts(econ, cost)) return fail("货币不足");
    const vipChange = grantRewards(econ, api, rewards);
    econ.vipGifts[String(giftId)] = count + 1;
    save(ctx);
    pushVipRefresh(ctx, api, econ, vipChange);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { c2o3de: 1, m2s3g: "ok", v2i3p_lev: level, g2i3ft_id: giftId, t2i3mes: count + 1 };
  }, "VIP 礼包免费/货币领取：校验 VIP 等级、限购、成本并入包");

  // 21125 VIP 礼包：仅校验并返回成功，客户端随后发起本地充值 11117。
  reg(21125, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const level = safeInt(ctx.data.v2i3p_lev, 0);
    const giftId = safeInt(ctx.data.g2i3ft_id, 0);
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, v2i3p_lev: level, g2i3ft_id: giftId });
    const core = econ.__core;
    if (safeInt(core && core.vipLev, 0) < level) return fail("VIP 等级不足");
    if (!vipGiftIds(api, level).includes(giftId)) return fail("礼包不属于该 VIP 等级");
    const gift = giftRow(api, giftId);
    if (!gift || safeInt(gift.g2i3ft_type, 0) !== 7) return fail("礼包不存在");
    const chargeId = safeInt(gift.c2h3arge_id, 0);
    if (!chargeId) return fail("该礼包无需充值");
    const products = (api.chargeCfg() || {})["1"] || {};
    if (!isObject(products[String(chargeId)])) return fail("充值商品不存在");
    const count = Math.max(0, safeInt(isObject(econ.vipGifts) ? econ.vipGifts[String(giftId)] : 0, 0));
    const limit = Math.max(1, safeInt(gift.l2i3mit_num, 1));
    if (count >= limit) return fail("礼包已领取");
    return { c2o3de: 1, m2s3g: "ok", v2i3p_lev: level, g2i3ft_id: giftId };
  }, "VIP 礼包付费校验：等级/限购/充值与商品存在性；成功由本地充值发货");

  // 21124 每日 VIP 礼包：按累计充值天数解锁 v4i5p_cfg[4] 奖励，每日一次。
  reg(21124, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const today = dayKey(ctx.now);
    if (!isObject(econ.vipDaily)) econ.vipDaily = { lastRechargeDay: "", days: 0, claimedDay: "" };
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, i2s3_done: 0 });
    if (econ.vipDaily.claimedDay === today) return fail("今日已领取");
    const days = Math.max(0, safeInt(econ.vipDaily.days, 0));
    if (days <= 0) return fail("今日尚未充值");
    const conf = (api.vipCfg() || {})["4"] || {};
    const maxDay = maxKey(conf);
    if (maxDay <= 0) return fail("VIP 每日礼包未配置");
    const row = conf[String(Math.min(days, maxDay))] || conf[String(maxDay)];
    if (!isObject(row)) return fail("VIP 每日礼包未配置");
    const vipChange = grantRewards(econ, api, parseGoods(row.v2i3p_exp));
    econ.vipDaily.claimedDay = today;
    save(ctx);
    pushVipRefresh(ctx, api, econ, vipChange);
    send(ctx, 21122, {
      l2i3st: buildVipGiftList(econ, api),
      d2a3y: days,
      i2s3_done: 1,
    });
    return { c2o3de: 1, m2s3g: "ok", i2s3_done: 1 };
  }, "VIP 每日礼包领取：按累计充值天数取 v4i5p_cfg[4]，每日一次并写 state");

  // 21150 终身卡领取：sign=1 一次性引导奖励，sign=2 每日礼包。
  reg(21150, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const sign = safeInt(ctx.data.sign, 0);
    const fail = (msg) => ({ code: 0, msg, sign });
    const conf = api.foreverCardCfg() || {};
    if (!isObject(econ.foreverCard)) econ.foreverCard = { buyStatus: 0, leadStatus: 0, giftStatus: 0, giftClaimDay: "", leadClaimed: 0 };
    const st = econ.foreverCard;
    const today = dayKey(ctx.now);
    if (sign === 1) {
      if (!safeInt(st.leadStatus, 0) || safeInt(st.leadClaimed, 0)) return fail("引导奖励不可领取");
      const row = (conf["2"] || {})["1"] || {};
      const rewards = parseGoods(row.a2w3ard);
      const affected = baseIdsOf(rewards);
      const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
      const vipChange = grantRewards(econ, api, rewards);
      st.leadStatus = 0;
      st.leadClaimed = 1;
      save(ctx);
      pushVipRefresh(ctx, api, econ, vipChange);
      if (affected.length) pushBagDiff(ctx, before, affected);
      return { code: 1, msg: "ok", sign };
    }
    if (sign === 2) {
      if (!safeInt(st.buyStatus, 0)) return fail("尚未购买终身卡");
      if (String(st.giftClaimDay || "") === today) return fail("今日已领取");
      const row = (conf["2"] || {})["2"] || {};
      const rewards = parseGoods(row.a2w3ard);
      const affected = baseIdsOf(rewards);
      const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
      const vipChange = grantRewards(econ, api, rewards);
      st.giftStatus = 2;
      st.giftClaimDay = today;
      save(ctx);
      pushVipRefresh(ctx, api, econ, vipChange);
      if (affected.length) pushBagDiff(ctx, before, affected);
      return { code: 1, msg: "ok", sign };
    }
    return fail("参数错误");
  }, "终身卡领取：sign=1 一次性奖励，sign=2 每日奖励（每日一次）");

  // 23121 周/月限购礼包免费领取（付费商品客户端走 11117 充值）。
  reg(23121, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const giftId = safeInt(ctx.data.g2i3ft_id, 0);
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, g2i3ft_id: giftId });
    if (giftId <= 0) return fail("礼包不存在");
    const gift = giftRow(api, giftId);
    if (!gift) return fail("礼包不存在");
    const type = safeInt(gift.g2i3ft_type, 0);
    if (type !== 3 && type !== 4) return fail("礼包类型不支持");
    const day = openDay(ctx.player, ctx.now);
    if (day < safeInt(gift.o2p3en_day_min, 0) || day > safeInt(gift.o2p3en_day_max, 99999)) {
      return fail("礼包未开放");
    }
    const lv = safeInt(ctx.player && ctx.player.level, 1);
    if (lv < safeInt(gift.l2e3vel_min, 0) || lv > safeInt(gift.l2e3vel_max, 999)) {
      return fail("等级不满足");
    }
    const chargeId = safeInt(gift.c2h3arge_id, 0);
    if (chargeId > 0 || safeInt(gift.s2e3ll_price, 0) > 0 || safeInt(gift.s2e3ll_bid, 0) > 0) {
      return fail("该礼包需充值购买");
    }
    const bucket = limitedBucket(econ, type, ctx.now);
    const count = Math.max(0, safeInt(bucket.counts[String(giftId)], 0));
    const limit = Math.max(1, safeInt(gift.l2i3mit_num, 1));
    if (count >= limit) return fail("本期已领取");
    const rewards = parseGoods(gift.a2w3ard);
    const affected = baseIdsOf(rewards);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, rewards);
    bucket.counts[String(giftId)] = count + 1;
    save(ctx);
    pushVipRefresh(ctx, api, econ, null);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { c2o3de: 1, m2s3g: "ok", g2i3ft_id: giftId };
  }, "周/月限购礼包免费领取：开放日/等级/限购校验，写本期次数并入包");

  // 21133 每日充值列表：c4h5arge_cfg[3]，以真实充值 gold 驱动达标天数。
  reg(21133, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const today = dayKey(ctx.now);
    const st = econ.dailyCharge;
    if (st.day !== today) {
      st.day = today;
      st.charged = 0;
    }
    const { rows, maxDay, minThreshold } = dailyChargeConfig(api);
    if (maxDay > 0 && st.lastCountedDay !== today && safeInt(st.charged, 0) >= minThreshold) {
      st.days = Math.min(maxDay, Math.max(0, safeInt(st.days, 0)) + 1);
      st.lastCountedDay = today;
    }
    const core = econ.__core;
    const days = Math.min(maxDay, Math.max(0, safeInt(st.days, 0)));
    const start = Math.floor((Number(ctx.player && ctx.player.openTime) ||
      Number(ctx.player && ctx.player.createdAt) / 1000) || (Number(ctx.now) / 1000));
    const byDay = new Map();
    for (const row of rows) {
      if (!byDay.has(row.day)) byDay.set(row.day, new Map());
      const m = byDay.get(row.day);
      for (const g of row.goods) {
        m.set(g.base_id, (m.get(g.base_id) || 0) + g.num);
      }
    }
    const list = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, m]) => ({
      d2a3y: day,
      g2o3ods: [...m.entries()].map(([id, num]) => ({ b2a3se_id: id, n2u3m: num })),
    }));
    save(ctx);
    return {
      a2c3c_charge: Math.max(0, safeInt(core && core.chargeGold, 0)) >>> 0,
      d2a3ily_charged: Math.max(0, safeInt(st.charged, 0)) >>> 0,
      a2c3c_day: days,
      m2a3x_day: maxDay,
      a2c3t_time: Math.max(0, start) >>> 0,
      e2n3d_time: Math.max(0, start + maxDay * 86400) >>> 0,
      l2i3st: list,
      a2w3arded_list: (st.awarded || [])
        .map((d) => safeInt(d, 0))
        .filter((d) => d > 0)
        .sort((a, b) => a - b)
        .map((d2a3y) => ({ d2a3y })),
    };
  }, "每日充值列表：按 c4h5arge_cfg[3] 返回档位奖励与真实充值达标天数");

  // 21134 领取每日充值奖励。
  reg(21134, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const day = safeInt(ctx.data.d2a3y, 0);
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, d2a3y: day });
    const { rows, maxDay, minThreshold } = dailyChargeConfig(api);
    if (day <= 0 || day > maxDay) return fail("奖励不存在");
    const st = econ.dailyCharge;
    const today = dayKey(ctx.now);
    if (st.day !== today) {
      st.day = today;
      st.charged = 0;
    }
    if (maxDay > 0 && st.lastCountedDay !== today && safeInt(st.charged, 0) >= minThreshold) {
      st.days = Math.min(maxDay, Math.max(0, safeInt(st.days, 0)) + 1);
      st.lastCountedDay = today;
    }
    const days = Math.min(maxDay, Math.max(0, safeInt(st.days, 0)));
    if (day > days) return fail("充值天数不足");
    if (!Array.isArray(st.awarded)) st.awarded = [];
    if (st.awarded.map(Number).includes(day)) return fail("奖励已领取");
    const goods = [];
    const seen = new Map();
    for (const row of rows.filter((r) => r.day === day)) {
      for (const g of row.goods) {
        const prev = seen.get(g.base_id) || 0;
        seen.set(g.base_id, prev + g.num);
      }
    }
    for (const [id, num] of seen) goods.push({ base_id: id, num });
    const affected = baseIdsOf(goods);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, goods);
    st.awarded.push(day);
    save(ctx);
    pushVipRefresh(ctx, api, econ, null);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { c2o3de: 1, m2s3g: "ok", d2a3y: day };
  }, "每日充值领奖：校验达标天数与幂等，按配置发奖并记录已领");
}

export { buildLimitedGiftResponse };
