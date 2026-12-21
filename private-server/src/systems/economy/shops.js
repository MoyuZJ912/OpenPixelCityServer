// 每日福利礼包（23131/23132，actctrl dailyde3a2l）：
// 列表来自 a4c5tivity_gift_cfg（g2i3ft_type=6），免费礼包用 23132 领取。
import { getEconomy, parseGoods, grantItems, safeInt, dayKey } from "./state.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/shops.js";
const DAILY_GIFT_TYPE = 6;

function dailyGifts(api) {
  const conf = (api.activityGift() || {})["2"] || {};
  return Object.entries(conf)
    .filter(([, g]) => g && safeInt(g.g2i3ft_type, 0) === DAILY_GIFT_TYPE)
    .map(([k, g]) => ({ id: safeInt(g.i2d ?? k, 0), cfg: g }))
    .filter((x) => x.id > 0)
    .sort((a, b) => a.id - b.id);
}

export function registerShops(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  // 23131 每日福利列表
  reg(23131, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const today = dayKey(ctx.now);
    if (econ.dailyDeal.day !== today) {
      econ.dailyDeal.day = today;
      econ.dailyDeal.bought = {};
    }
    const list = dailyGifts(api).map((g) => ({
      i2d: g.id,
      b2u3y_times: Math.max(0, safeInt(econ.dailyDeal.bought[String(g.id)], 0)),
    }));
    let isBuy = 0;
    let isCost = 0;
    for (const g of dailyGifts(api)) {
      const free = safeInt(g.cfg.c2h3arge_id, 0) === 0;
      const bought = safeInt(econ.dailyDeal.bought[String(g.id)], 0);
      const limit = safeInt(g.cfg.l2i3mit_num, 1) || 1;
      if (free && bought < limit) isBuy = 1;
      if (!free) isCost = 1;
    }
    if (dirty && ctx.player) ctx.store.savePlayer(ctx.player);
    return {
      l2i3st: list,
      i2s3_buy: isBuy,
      e2n3d_time: Math.floor(ctx.now / 1000) + 86400,
      i2s3_cost: isCost,
    };
  }, "每日福利礼包列表（a4c5tivity_gift_cfg type=6）");

  // 23132 领取每日免费礼包
  reg(23132, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const today = dayKey(ctx.now);
    if (econ.dailyDeal.day !== today) {
      econ.dailyDeal.day = today;
      econ.dailyDeal.bought = {};
    }
    const id = safeInt(ctx.data.i2d, 0);
    const gift = dailyGifts(api).find((g) => g.id === id);
    const fail = (msg) => ({
      c2o3de: 0,
      m2s3g: msg,
      i2d: id,
      b2u3y_times: Math.max(0, safeInt(econ.dailyDeal.bought[String(id)], 0)),
      i2s3_cost: safeInt(gift && gift.cfg.c2h3arge_id, 0) > 0 ? 1 : 0,
    });
    if (!gift) return fail("礼包不存在");
    if (safeInt(gift.cfg.c2h3arge_id, 0) > 0) return fail("需充值购买（本地充值已禁用）");
    const limit = safeInt(gift.cfg.l2i3mit_num, 1) || 1;
    const bought = safeInt(econ.dailyDeal.bought[String(id)], 0);
    if (bought >= limit) return fail("今日已领取");
    const reward = parseGoods(gift.cfg.a2w3ard);
    const affected = baseIdsOf(reward);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, reward);
    econ.dailyDeal.bought[String(id)] = bought + 1;
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      i2d: id,
      b2u3y_times: bought + 1,
      i2s3_cost: 0,
    };
  }, "领取每日免费福利礼包；写 state+发奖");
}
