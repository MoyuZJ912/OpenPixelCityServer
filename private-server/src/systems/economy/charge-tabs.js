// 右上角充值页 P0 读接口：21101 / 21120 / 21122 / 23120 / 21149。
//
// 本批次只做客户端首屏可见数据；月卡购买(21121)、VIP 礼包领取(21123-21125)、
// 限购礼包免费领取(23121)、终身卡领取(21150) 仍留到 P1。
// 支付链 11117/11122/21100 会通过本文件导出的 helper 生成刷新推送数据。
import {
  getEconomy,
  safeInt,
  dayKey,
  weekKey,
  monthKey,
  openDay,
  nextWeekResetSec,
  nextMonthResetSec,
  isObject,
} from "./state.js";

const PATH = "systems/economy/charge-tabs.js";
const DAY_SECONDS = 86400;

// 登录时充能控制器的首包顺序是 21101 → 21100。若登录发生在一个仍持有
// 取消弹窗旧 pending 的 WebSocket 会话里，仅靠会话 token 无法区分；
// 这里给“有 pending 时读过 21101”的会话做一个短标记，供 21100 判断登录批。
const loginReadMarks = new WeakMap();

export function noteLoginRead(session, hasPending) {
  if (!session || !hasPending) return;
  loginReadMarks.set(session, Date.now());
}

export function clearLoginRead(session) {
  if (session && typeof session === "object") loginReadMarks.delete(session);
}

export function isRecentLoginRead(session, windowMs = 10_000) {
  if (!session || typeof session !== "object") return false;
  const at = loginReadMarks.get(session);
  return !!at && Date.now() - at <= Math.max(0, Number(windowMs) || 0);
}

function giftOpen(gift, openDayValue) {
  const min = safeInt(gift && gift.o2p3en_day_min, 0);
  const max = safeInt(gift && gift.o2p3en_day_max, 99999);
  return openDayValue >= min && openDayValue <= max;
}

function ensureDailyDeal(econ, nowMs) {
  const today = dayKey(nowMs);
  if (!isObject(econ.dailyDeal)) econ.dailyDeal = { day: today, bought: {} };
  if (econ.dailyDeal.day !== today) {
    econ.dailyDeal.day = today;
    econ.dailyDeal.bought = {};
  }
  if (!isObject(econ.dailyDeal.bought)) econ.dailyDeal.bought = {};
  return econ.dailyDeal;
}

/** 每日福利 config type=6 的完整 23131 回包（也用于支付后的刷新推送）。 */
export function buildDailyDealResponse(econ, api, nowMs, openDayValue = 1) {
  const gift = ensureDailyDeal(econ, nowMs);
  const conf = (api.activityGift() || {})["2"] || {};
  const gifts = Object.entries(conf)
    .map(([key, g]) => ({ id: safeInt((g && (g.g2i3ft_id ?? g.i2d)) ?? key, 0), cfg: g }))
    .filter((x) => x.id > 0 && safeInt(x.cfg.g2i3ft_type, 0) === 6 && giftOpen(x.cfg, openDayValue))
    .sort((a, b) => safeInt(a.cfg.s2o3rt, 0) - safeInt(b.cfg.s2o3rt, 0) || a.id - b.id);
  const list = gifts.map((g) => ({
    i2d: g.id,
    b2u3y_times: Math.max(0, safeInt(gift.bought[String(g.id)], 0)),
  }));
  let isBuy = 0;
  let isCost = 0;
  for (const g of gifts) {
    const bought = Math.max(0, safeInt(gift.bought[String(g.id)], 0));
    const limit = safeInt(g.cfg.l2i3mit_num, 1) || 1;
    if (safeInt(g.cfg.c2h3arge_id, 0) === 0 && bought < limit) isBuy = 1;
    if (safeInt(g.cfg.c2h3arge_id, 0) > 0) isCost = 1;
  }
  return {
    l2i3st: list,
    i2s3_buy: isBuy,
    e2n3d_time: Math.floor(Number(nowMs) / 1000) + DAY_SECONDS,
    i2s3_cost: isCost,
  };
}

export function bumpDailyDealGift(econ, giftId, nowMs) {
  const d = ensureDailyDeal(econ, nowMs);
  d.bought[String(giftId)] = Math.max(0, safeInt(d.bought[String(giftId)], 0)) + 1;
}

export function limitedBucket(econ, type, nowMs) {
  if (!isObject(econ.limitedGifts)) econ.limitedGifts = {};
  const t = String(type);
  const key = type === 4 ? monthKey(nowMs) : weekKey(nowMs);
  let bucket = econ.limitedGifts[t];
  if (!isObject(bucket)) bucket = { key: "", counts: {} };
  if (bucket.key !== key) {
    bucket.key = key;
    bucket.counts = {};
    econ.limitedGifts[t] = bucket;
  }
  if (!isObject(bucket.counts)) bucket.counts = {};
  return bucket;
}

/** 周/月限购礼包 23120 的完整回包（也用于支付后的刷新推送）。 */
export function buildLimitedGiftResponse(econ, api, type, nowMs, openDayValue = 1) {
  const bucket = limitedBucket(econ, type, nowMs);
  const conf = (api.activityGift() || {})["2"] || {};
  const gifts = Object.entries(conf)
    .map(([key, g]) => ({ id: safeInt((g && (g.g2i3ft_id ?? g.i2d)) ?? key, 0), cfg: g }))
    .filter((x) => x.id > 0 && safeInt(x.cfg.g2i3ft_type, 0) === safeInt(type, 0) && giftOpen(x.cfg, openDayValue))
    .sort((a, b) => safeInt(a.cfg.s2o3rt, 0) - safeInt(b.cfg.s2o3rt, 0) || a.id - b.id);
  return {
    t2y3pe: safeInt(type, 0),
    r2e3fresh_time: type === 3 ? 7 * DAY_SECONDS : 30 * DAY_SECONDS,
    n2e3xt_refresh_time: type === 3 ? nextWeekResetSec(nowMs) : nextMonthResetSec(nowMs),
    b2u3y_list: gifts
      .map((g) => ({ g2i3ft_id: g.id, b2u3y_count: Math.max(0, safeInt(bucket.counts[String(g.id)], 0)) }))
      .filter((x) => x.b2u3y_count > 0),
    s2h3ow_list: gifts.map((g) => ({ g2i3ft_id: g.id })),
  };
}

export function bumpLimitedGift(econ, type, giftId, nowMs) {
  const bucket = limitedBucket(econ, type, nowMs);
  bucket.counts[String(giftId)] = Math.max(0, safeInt(bucket.counts[String(giftId)], 0)) + 1;
}

/** 21101 的 g2i3ft_list：已购买过的充值商品 id，用于客户端首充/复充标示。 */
export function buildStarShopGiftIds(econ) {
  const purchased = isObject(econ.recharge && econ.recharge.purchased) ? econ.recharge.purchased : {};
  return Object.keys(purchased)
    .map((x) => safeInt(x, 0))
    .filter((x) => x > 0)
    .sort((a, b) => a - b)
    .map((i2d) => ({ i2d }));
}

/** 21120 月卡读回包；g2o3ld 用累计充值 gold 作为当前进度（与客户端 c2n3y/10 对照）。 */
export function buildMonthlyCardList(econ, api) {
  const conf = (api.monthCardCfg() || {})["1"] || {};
  const core = econ.__core;
  const progress = toNonNegative(core && core.chargeGold);
  const stored = isObject(econ.monthCards) ? econ.monthCards : {};
  return Object.entries(conf)
    .filter(([id, cfg]) => cfg && Number.isFinite(Number(id)))
    .map(([id, cfg]) => {
      const st = isObject(stored[String(id)]) ? stored[String(id)] : {};
      return {
        i2d: safeInt(id, 0),
        g2o3ld: Object.prototype.hasOwnProperty.call(st, "g2o3ld") ? toNonNegative(st.g2o3ld) : progress,
        e2x3pire: safeInt(st.expireAt, 0),
        t2i3mes: safeInt(st.times, 0),
      };
    })
    .filter((x) => x.i2d > 0)
    .sort((a, b) => a.i2d - b.i2d);
}

function toNonNegative(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** 21122 VIP 礼包状态；只返回配置中存在的礼包 id 与当前累计次数。 */
export function buildVipGiftList(econ, api) {
  const conf = (api.vipCfg() || {})["2"] || {};
  const counts = isObject(econ.vipGifts) ? econ.vipGifts : {};
  const ids = new Set();
  for (const row of Object.values(conf)) {
    const id = safeInt(row && row.g2i3ft, 0);
    if (id > 0) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b).map((id) => ({
    g2i3ft_id: id,
    t2i3mes: safeInt(counts[String(id)], 0),
  }));
}

/** 21149 终身卡三状态。 */
export function foreverCardView(econ, nowMs = Date.now()) {
  const st = isObject(econ.foreverCard) ? econ.foreverCard : {};
  const purchased = isObject(econ.recharge && econ.recharge.purchased) ? econ.recharge.purchased : {};
  const bought = safeInt(st.buyStatus, 0) || (safeInt(purchased["261501"], 0) > 0 ? 1 : 0);
  // gift_status：0 未拥有/不可领，1 今日可领，2 今日已领。
  const claimedToday = String(st.giftClaimDay || "") === dayKey(nowMs);
  const giftStatus = !bought ? 0 : claimedToday ? 2 : 1;
  return {
    lead_status: safeInt(st.leadStatus, 0) ? 1 : 0,
    buy_status: bought ? 1 : 0,
    gift_status: giftStatus,
  };
}

export function registerChargeTabs(dispatch, api) {
  const reg = (id, fn, status, note) => dispatch.register(id, fn, { status, path: PATH, note });
  const saveIf = (ctx, dirty, force = false) => {
    if (!ctx.player || (!dirty && !force)) return;
    try { ctx.store.savePlayer(ctx.player); } catch { /* 上层统一记录保存异常 */ }
  };

  // 21101 星钻商店：客户端用返回列表设置首充/复充标签。
  reg(21101, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    saveIf(ctx, dirty);
    noteLoginRead(ctx.session, !!(econ.recharge && econ.recharge.pending));
    return { g2i3ft_list: buildStarShopGiftIds(econ) };
  }, "implemented", "P0 读：返回已购买过的充值商品 id；对应商品后续购买走 11117/21100");

  // 21120 月卡：读配置卡片 + 状态。
  reg(21120, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    saveIf(ctx, dirty);
    return { l2i3st: buildMonthlyCardList(econ, api) };
  }, "implemented", "P0 读：月卡列表与进度；月卡激活 21121 属 P1");

  // 21122 VIP 礼包：读所有 VIP 礼包计数。
  reg(21122, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    saveIf(ctx, dirty);
    const vipDaily = isObject(econ.vipDaily) ? econ.vipDaily : {};
    const done = String(vipDaily.claimedDay || "") === dayKey(ctx.now) ? 1 : 0;
    return {
      l2i3st: buildVipGiftList(econ, api),
      d2a3y: Math.max(0, safeInt(vipDaily.days, 0)),
      i2s3_done: done,
    };
  }, "implemented", "P0 读：VIP 礼包计数；21123/21124/21125 领取购买属 P1");

  // 23120 周/月限购礼包：读配置列表 + 本期购买次数。
  reg(23120, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const type = safeInt(ctx.data.t2y3pe, 0);
    const out = (type === 3 || type === 4)
      ? buildLimitedGiftResponse(econ, api, type, ctx.now, openDay(ctx.player, ctx.now))
      : { t2y3pe: type, r2e3fresh_time: 0, n2e3xt_refresh_time: 0, b2u3y_list: [], s2h3ow_list: [] };
    // limitedBucket 可能刚初始化为本期 key，需持久化。
    saveIf(ctx, dirty, true);
    return out;
  }, "implemented", "P0 读：周/月限购礼包列表与本期已购次数；免费领取 23121 属 P1，付费商品由 11117/21100 发货");

  // 21149 终身卡：读购买/首赠/每日状态。
  reg(21149, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    saveIf(ctx, dirty);
    return foreverCardView(econ, ctx.now);
  }, "implemented", "P0 读：终身卡三状态；21150 领取属 P1，261501 购买由 11117/21100 激活");
}
