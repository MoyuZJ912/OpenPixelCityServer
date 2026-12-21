// 充值/支付协议（11117/11122/21100）——本地假支付链。
//
// 流程：
//   11117 生成短时 pending 假订单（只记录，不发货）；
//   客户端调用 SQSDK.pay，本地弹窗同意后约 1 秒发送 21100；
//   21100 只结算“同一 WebSocket 会话、未过期”的 pending，幂等发货并推 11101 等刷新帧；
//   11122 是渠道/代金券确认路径，客户端成功后不会发 21100，因此这里直接发货。
// 登录时客户端也会发 21100；用会话 token 绑定 pending，并在超时/换会话时清理，
// 避免把取消弹窗遗留的旧订单误结算。
import { randomUUID } from "node:crypto";
import {
  getEconomy,
  safeInt,
  parseGoods,
  addItem,
  grantItems,
  isObject,
  openDay,
  dayKey,
} from "./state.js";
import { activatePrivilege } from "./privilege.js";
import { ensureCore, pushRewardTip, bagTypeForBase, bagItemView } from "../core/state.js";
import { captureBag, pushBagDiff, baseIdsOf } from "./recruit-common.js";
import { playerInfo } from "../core/player.js";
import {
  buildStarShopGiftIds,
  buildMonthlyCardList,
  buildVipGiftList,
  buildDailyDealResponse,
  buildLimitedGiftResponse,
  bumpDailyDealGift,
  bumpLimitedGift,
  foreverCardView,
  clearLoginRead,
  isRecentLoginRead,
} from "./charge-tabs.js";

const PATH = "systems/economy/charge.js";
/** 假订单有效期；超时后登录 21100 只会清理，不会发货。 */
export const PENDING_TTL_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const MAX_ORDERS = 100;

// 同一页面刷新的会话对象稳定；新连接/重启会得到新的 token，因此登录 21100 不会
// 领走旧会话取消的 pending。模块级 WeakMap 不持久化，也不增加玩家存档字段。
const sessionTokens = new WeakMap();

function sessionToken(session) {
  if (!session || (typeof session !== "object" && typeof session !== "function")) return null;
  let token = sessionTokens.get(session);
  if (!token) {
    token = randomUUID();
    sessionTokens.set(session, token);
  }
  return token;
}

function sessionSid(session) {
  if (!session) return null;
  return session.sid ?? session.id ?? null;
}

function save(ctx) {
  if (!ctx.player) return;
  try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层日志记录 */ }
}

function pushAttempt(econ, attempt) {
  if (!Array.isArray(econ.recharge.attempts)) econ.recharge.attempts = [];
  econ.recharge.attempts.push(attempt);
  if (econ.recharge.attempts.length > MAX_ATTEMPTS) {
    econ.recharge.attempts.splice(0, econ.recharge.attempts.length - MAX_ATTEMPTS);
  }
}

function pushOrder(econ, order) {
  if (!Array.isArray(econ.recharge.orders)) econ.recharge.orders = [];
  econ.recharge.orders.push(order);
  if (econ.recharge.orders.length > MAX_ORDERS) {
    econ.recharge.orders.splice(0, econ.recharge.orders.length - MAX_ORDERS);
  }
}

function markOrder(econ, orderId, status, extra) {
  if (!orderId) return;
  const list = Array.isArray(econ.recharge.orders) ? econ.recharge.orders : [];
  for (const order of list) {
    if (order && order.orderId === orderId) {
      order.status = status;
      if (extra) Object.assign(order, extra);
      break;
    }
  }
}

function findProduct(api, chargeId) {
  const cfg = api.chargeCfg() || {};
  const row = (cfg["1"] || {})[String(chargeId)];
  return isObject(row) ? row : null;
}

function vipLevelFor(api, exp) {
  const rows = (api.vipCfg() || {})["2"] || {};
  let level = 0;
  for (const [key, row] of Object.entries(rows)) {
    if (!isObject(row)) continue;
    const need = safeInt(row.e2x3p, 0);
    if (exp >= need) level = Math.max(level, safeInt(row.p2o3ol_id ?? key, 0));
  }
  return level;
}

function sameSession(order, session) {
  const token = sessionToken(session);
  const sid = sessionSid(session);
  const tokenMatch = !!(order.sessionToken && token && order.sessionToken === token);
  const sidMatch = order.sessionSid != null && sid != null && String(order.sessionSid) === String(sid);
  if (order.sessionToken && token) return tokenMatch || sidMatch;
  if (order.sessionSid != null && sid != null) return sidMatch;
  return true;
}

function giftOpen(gift, openDayValue) {
  return openDayValue >= safeInt(gift.o2p3en_day_min, 0) &&
    openDayValue <= safeInt(gift.o2p3en_day_max, 99999);
}

/** 按 t2y3pe 分桶的共享战令/基金状态（与 battle/common.js、battlepass.js 同形）。 */
function battlePassRoot(player) {
  if (!player.state || typeof player.state !== "object") player.state = {};
  let root = player.state.battlePass;
  if (!isObject(root)) root = { version: 2, byType: {} };
  // 旧存档：单个对象直接挂在 battlePass 上。
  if (!isObject(root.byType)) {
    const legacy = root;
    root = { version: 2, byType: {} };
    if (Number.isFinite(Number(legacy.t2y3pe)) && Number(legacy.t2y3pe) > 0) {
      root.byType[String(safeInt(legacy.t2y3pe, 0))] = {
        t2y3pe: safeInt(legacy.t2y3pe, 0),
        s2c3hedule: safeInt(legacy.s2c3hedule, 0),
        i2s3_charge: safeInt(legacy.i2s3_charge, 0),
        n2o3rmal: Array.isArray(legacy.n2o3rmal) ? legacy.n2o3rmal : [],
        c2h3arge: Array.isArray(legacy.c2h3arge) ? legacy.c2h3arge : [],
        e2n3d_time: safeInt(legacy.e2n3d_time, 0),
        s2u3b_type: safeInt(legacy.s2u3b_type, 1) || 1,
      };
    }
  }
  if (!isObject(root.byType)) root.byType = {};
  root.version = 2;
  player.state.battlePass = root;
  return root;
}

function ensurePassBucket(player, type, subType) {
  const root = battlePassRoot(player);
  const key = String(safeInt(type, 0));
  let bucket = root.byType[key];
  if (!isObject(bucket)) {
    bucket = {
      t2y3pe: safeInt(type, 0),
      s2c3hedule: 0,
      i2s3_charge: 0,
      n2o3rmal: [],
      c2h3arge: [],
      e2n3d_time: 0,
      s2u3b_type: safeInt(subType, 1) || 1,
      purchaseAt: 0,
    };
    root.byType[key] = bucket;
  }
  if (!Array.isArray(bucket.n2o3rmal)) bucket.n2o3rmal = [];
  if (!Array.isArray(bucket.c2h3arge)) bucket.c2h3arge = [];
  if (!Number.isFinite(Number(bucket.purchaseAt))) bucket.purchaseAt = 0;
  return bucket;
}

/**
 * 根据 c4h5arge_cfg 的商品类型执行发货。
 * 返回 { flags, product }；调用方负责保存和推送。
 */
function applyChargeDelivery(ctx, api, econ, chargeId) {
  const product = findProduct(api, chargeId);
  if (!product) return null;
  let core = econ.__core;
  if (!core) {
    const r = ensureCore(ctx.player, ctx.config);
    core = r && r.core;
    if (core) {
      try {
        Object.defineProperty(econ, "__core", { value: core, enumerable: false, configurable: true, writable: true });
      } catch { /* ignore */ }
    }
  }
  if (!core) return { flags: {}, product, noCore: true };

  const purchased = isObject(econ.recharge.purchased) ? econ.recharge.purchased : (econ.recharge.purchased = {});
  const boughtBefore = safeInt(purchased[String(chargeId)], 0);
  const day = openDay(ctx.player, ctx.now);
  const flags = {
    daily: false,
    limitedTypes: [],
    forever: false,
    vip: false,
    vipLevelChanged: false,
    skin: false,
    vipOldLev: safeInt(core.vipLev, 0),
    vipNewLev: safeInt(core.vipLev, 0),
    passTypes: [],
    privilegeIds: [],
  };

  // 普通充值：星钻（含首充/复充额外赠送），再叠加活动礼包表里的实际奖励。
  const baseGold = safeInt(product.g2o3ld, 0);
  const bonus = boughtBefore > 0 ? safeInt(product.a2g3ain_gift, 0) : safeInt(product.f2i3rst_gift, 0);
  if (baseGold + bonus > 0) addItem(econ, 1, baseGold + bonus);

  const vipExp = safeInt(product.v2i3p_exp, 0);
  const oldVipLevel = safeInt(core.vipLev, 0);
  core.vipExp = safeInt(core.vipExp, 0) + vipExp;
  core.vipLev = vipLevelFor(api, safeInt(core.vipExp, 0));
  flags.vipLevelChanged = safeInt(core.vipLev, 0) !== oldVipLevel;
  flags.vipNewLev = safeInt(core.vipLev, 0);

  // 累计充值/累计充值 gold；礼包类 c2h3arge_gold=0 时不增加累计（与配置一致）。
  const chargeGold = safeInt(product.c2h3arge_gold, 0);
  if (chargeGold > 0) {
    core.charge = safeInt(core.charge, 0) + chargeGold;
    core.chargeGold = safeInt(core.chargeGold, 0) + chargeGold;
    econ.sign.chargeUnlocked = true;
    // 每日充值当日额度 + VIP 每日礼包累计充值天数（同一自然日只计一次）。
    const today = dayKey(ctx.now);
    if (!isObject(econ.dailyCharge)) econ.dailyCharge = { day: "", charged: 0, days: 0, lastCountedDay: "", awarded: [] };
    if (econ.dailyCharge.day !== today) {
      econ.dailyCharge.day = today;
      econ.dailyCharge.charged = 0;
    }
    econ.dailyCharge.charged = safeInt(econ.dailyCharge.charged, 0) + chargeGold;
    if (!isObject(econ.vipDaily)) econ.vipDaily = { lastRechargeDay: "", days: 0, claimedDay: "" };
    if (econ.vipDaily.lastRechargeDay !== today) {
      econ.vipDaily.lastRechargeDay = today;
      econ.vipDaily.days = Math.max(0, safeInt(econ.vipDaily.days, 0)) + 1;
    }
  } else {
    core.charge = safeInt(core.charge, 0);
    core.chargeGold = safeInt(core.chargeGold, 0);
  }

  purchased[String(chargeId)] = boughtBefore + 1;

  // 超值首充特殊礼包（a4c5tivity_gift_cfg[1][10] 列表）：记录购买日，供 23134/23137 使用。
  const specialList = String((((api.activityGift() || {})["1"] || {})["10"] || {}).v2a3l || "")
    .split(",")
    .map((x) => safeInt(x, 0))
    .filter((x) => x > 0);
  if (specialList.length && !isObject(econ.firstCharge)) econ.firstCharge = { bought: {}, claimed: {}, gifts: {}, springBought: {} };
  if (specialList.length && !isObject(econ.firstCharge.gifts)) econ.firstCharge.gifts = {};
  for (const giftId of specialList) {
    const gift = ((api.activityGift() || {})["2"] || {})[String(giftId)];
    if (!isObject(gift) || safeInt(gift.c2h3arge_id, 0) !== chargeId) continue;
    const openDayNow = openDay(ctx.player, ctx.now);
    const prev = isObject(econ.firstCharge.gifts[String(giftId)]) ? econ.firstCharge.gifts[String(giftId)] : {};
    econ.firstCharge.gifts[String(giftId)] = {
      buyTime: safeInt(prev.buyTime, 0) > 0 ? safeInt(prev.buyTime, 0) : openDayNow,
      days: Array.isArray(prev.days) ? prev.days : [],
    };
  }

  // 新春首充（yy_sf_first_charge_cfg[2]/[3]）：记录已购档位。
  if (!isObject(econ.firstCharge)) econ.firstCharge = { bought: {}, claimed: {}, gifts: {}, springBought: {} };
  if (!isObject(econ.firstCharge.springBought)) econ.firstCharge.springBought = {};
  const firstCfg = api.firstChargeCfg() || {};
  for (const section of ["2", "3"]) {
    for (const [key, row] of Object.entries(firstCfg[section] || {})) {
      if (!isObject(row)) continue;
      if (safeInt(row.c2h3arge_id, 0) !== chargeId) continue;
      const rid = safeInt(row.i2d ?? key, 0);
      econ.firstCharge.springBought[`${section}:${rid}`] = 1;
      econ.firstCharge.springBought[String(rid)] = 1;
    }
  }

  // 战令/基金（c4h5arge_cfg type=2）：按 t4o5ken_cfg[1].c2h3arge_id 激活对应 t2y3pe 桶。
  if (safeInt(product.t2y3pe, 0) === 2) {
    const tokens = (api.tokenCfg() || {})["1"] || {};
    for (const [typeKey, tok] of Object.entries(tokens)) {
      if (!isObject(tok)) continue;
      if (safeInt(tok.c2h3arge_id, 0) !== chargeId) continue;
      const type = safeInt(tok.t2y3pe ?? typeKey, 0);
      const bucket = ensurePassBucket(ctx.player, type, tok.s2u3b_type);
      if (!safeInt(bucket.i2s3_charge, 0)) {
        grantItems(econ, parseGoods(tok.g2a3in));
        bucket.i2s3_charge = 1;
        const days = Math.max(0, safeInt(tok.d2a3y, 0));
        bucket.e2n3d_time = days > 0 ? Math.floor(Number(ctx.now) / 1000) + days * 86400 : 0;
        bucket.purchaseAt = Math.floor(Number(ctx.now) / 1000);
      }
      flags.passTypes.push({ t2y3pe: type, s2u3b_type: safeInt(tok.s2u3b_type, 1) || 1 });
    }
  }

  // 特权（c4h5arge_cfg type=7）：100201/100202 等商品激活 p4r5ivilege_cfg 特权。
  const privRows = (api.privilegeCfg() || {})["2"] || {};
  for (const [key, row] of Object.entries(privRows)) {
    if (!isObject(row)) continue;
    if (safeInt(row.c2h3arge_id, 0) !== chargeId) continue;
    const id = safeInt(row.i2d ?? key, 0);
    if (id <= 0) continue;
    const activated = activatePrivilege(econ, api, id, ctx.now);
    if (activated && activated.changed) {
      flags.privilegeIds.push(id);
      const privReward = parseGoods(row.a2w3ard);
      if (privReward.length) grantItems(econ, privReward);
    }
  }

  // a4c5tivity_gift_cfg 里所有 c2h3arge_id 指向该商品的活动礼包：
  // 日常福利(6)、周/月限购(3/4)、VIP(7)、终身卡(51)、礼品券(21) 等统一先发奖。
  const giftConf = (api.activityGift() || {})["2"] || {};
  for (const [key, gift] of Object.entries(giftConf)) {
    if (!isObject(gift)) continue;
    if (safeInt(gift.c2h3arge_id, 0) !== chargeId) continue;
    if (!giftOpen(gift, day)) continue;
    const giftId = safeInt(gift.g2i3ft_id ?? gift.i2d ?? key, 0);
    const rewards = parseGoods(gift.a2w3ard);
    if (rewards.length) grantItems(econ, rewards);
    const type = safeInt(gift.g2i3ft_type, 0);
    if (type === 6) {
      if (giftId > 0) bumpDailyDealGift(econ, giftId, ctx.now);
      flags.daily = true;
    } else if (type === 3 || type === 4) {
      if (giftId > 0) bumpLimitedGift(econ, type, giftId, ctx.now);
      if (!flags.limitedTypes.includes(type)) flags.limitedTypes.push(type);
    } else if (type === 7) {
      if (giftId > 0) {
        if (!isObject(econ.vipGifts)) econ.vipGifts = {};
        econ.vipGifts[String(giftId)] = safeInt(econ.vipGifts[String(giftId)], 0) + 1;
      }
      flags.vip = true;
    } else if (type === 51) {
      if (!isObject(econ.foreverCard)) econ.foreverCard = { buyStatus: 0, leadStatus: 0, giftStatus: 0, giftClaimDay: "", leadClaimed: 0 };
      if (!econ.foreverCard.buyStatus) {
        econ.foreverCard.buyStatus = 1;
        econ.foreverCard.leadStatus = 1;
        econ.foreverCard.giftStatus = 1;
        econ.foreverCard.giftClaimDay = "";
      }
      flags.forever = true;
    } else if (type === 8 && giftId > 0) {
      if (!isObject(econ.recruit)) econ.recruit = {};
      if (!isObject(econ.recruit.beast)) econ.recruit.beast = { buyTimes: {} };
      if (!isObject(econ.recruit.beast.buyTimes)) econ.recruit.beast.buyTimes = {};
      econ.recruit.beast.buyTimes[String(giftId)] = safeInt(econ.recruit.beast.buyTimes[String(giftId)], 0) + 1;
    } else if (type === 9 && giftId > 0) {
      if (!isObject(econ.recruit)) econ.recruit = {};
      if (!isObject(econ.recruit.rune)) econ.recruit.rune = { buyTimes: {} };
      if (!isObject(econ.recruit.rune.buyTimes)) econ.recruit.rune.buyTimes = {};
      econ.recruit.rune.buyTimes[String(giftId)] = safeInt(econ.recruit.rune.buyTimes[String(giftId)], 0) + 1;
    } else if (type === 29 && giftId > 0) {
      if (!isObject(econ.holy)) econ.holy = { buyTimes: {} };
      if (!isObject(econ.holy.buyTimes)) econ.holy.buyTimes = {};
      econ.holy.buyTimes[String(giftId)] = safeInt(econ.holy.buyTimes[String(giftId)], 0) + 1;
    }
  }

  // 永久卡购买：即使活动礼包表没有 51 类型，也由 forever_card_cfg[1][1] 激活。
  const foreverCfg = api.foreverCardCfg() || {};
  const foreverChargeId = safeInt(((foreverCfg["1"] || {})["1"] || {}).v2a3l, 0);
  if (foreverChargeId && foreverChargeId === chargeId) {
    if (!isObject(econ.foreverCard)) econ.foreverCard = { buyStatus: 0, leadStatus: 0, giftStatus: 0, giftClaimDay: "", leadClaimed: 0 };
    if (!econ.foreverCard.buyStatus) {
      econ.foreverCard.buyStatus = 1;
      econ.foreverCard.leadStatus = 1;
      econ.foreverCard.giftStatus = 1;
      econ.foreverCard.giftClaimDay = "";
    }
    flags.forever = true;
  }

  // 皮肤商城商品：c4h5arge_cfg type=5 / f4a5shion_shop_cfg 的 g2a3in_goods。
  const fashion = (api.fashionShopCfg() || {})["2"] || {};
  for (const [fkey, entry] of Object.entries(fashion)) {
    if (!isObject(entry)) continue;
    if (safeInt(entry.c2h3arge_id, 0) !== chargeId && safeInt(entry.d2i3scount_charge_id, 0) !== chargeId) continue;
    const rewards = parseGoods(entry.g2a3in_goods);
    if (rewards.length) grantItems(econ, rewards);
    const sid = safeInt(entry.i2d ?? fkey, 0);
    if (sid > 0) {
      if (!isObject(econ.skins)) econ.skins = { counts: {} };
      if (!isObject(econ.skins.counts)) econ.skins.counts = {};
      econ.skins.counts[String(sid)] = safeInt(econ.skins.counts[String(sid)], 0) + 1;
    }
    flags.skin = true;
  }

  return { flags, product };
}

function safeSend(ctx, id, data) {
  try { ctx.send(id, data); } catch { /* 推送失败不应把支付处理变成失败 */ }
}

/** 发货后的必要刷新推送：至少 11101；其余按实际触发的功能推送。 */
function sendChargeRefreshes(ctx, api, econ, flags) {
  const info = (() => {
    try { return playerInfo(ctx); } catch { return null; }
  })();
  if (info) safeSend(ctx, 11101, info);
  const core = econ.__core;
  if (core) {
    safeSend(ctx, 11116, { c2h3arge: safeInt(core.charge, 0) });
    // 推送背包全量最新变更（确保充值发放的道具/礼包/皮肤立即可见）
    const byType = new Map();
    for (const it of core.bag?.items || []) {
      const bid = safeInt(it?.b2a3se_id, 0);
      if (bid <= 0) continue;
      const t = bagTypeForBase(bid, ctx.config);
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(bagItemView(it));
    }
    for (const [t, list] of byType) safeSend(ctx, 11303, { t2y3pe: t, l2i3st: list });
  }
  safeSend(ctx, 21101, { g2i3ft_list: buildStarShopGiftIds(econ) });
  safeSend(ctx, 21120, { l2i3st: buildMonthlyCardList(econ, api) });
  const day = openDay(ctx.player, ctx.now);

  if (flags.daily) {
    // 23131 负责把已购次数/免费可领状态刷到客户端；23133 是官方充值后的状态推送。
    const deal = buildDailyDealResponse(econ, api, ctx.now, day);
    safeSend(ctx, 23131, deal);
    safeSend(ctx, 23133, { i2s3_buy: deal.i2s3_buy, e2n3d_time: deal.e2n3d_time });
  }
  for (const type of flags.limitedTypes || []) {
    safeSend(ctx, 23120, buildLimitedGiftResponse(econ, api, type, ctx.now, day));
  }
  if (flags.forever) safeSend(ctx, 21149, foreverCardView(econ, ctx.now));
  if (flags.vip || flags.vipLevelChanged) {
    const vipDaily = isObject(econ.vipDaily) ? econ.vipDaily : {};
    safeSend(ctx, 21122, {
      l2i3st: buildVipGiftList(econ, api),
      d2a3y: Math.max(0, safeInt(vipDaily.days, 0)),
      i2s3_done: String(vipDaily.claimedDay || "") === dayKey(ctx.now) ? 1 : 0,
    });
  }
  if (flags.vipLevelChanged) {
    safeSend(ctx, 21126, {
      o2l3d_lev: flags.vipOldLev,
      n2e3w_lev: flags.vipNewLev,
      g2i3rd_count: 0,
    });
  }
  for (const p of flags.passTypes || []) {
    safeSend(ctx, 23102, { t2y3pe: p.t2y3pe, s2u3b_type: p.s2u3b_type });
  }
  for (const id of flags.privilegeIds || []) {
    const entry = (econ.privileges && econ.privileges.active && econ.privileges.active[String(id)]) || null;
    safeSend(ctx, 21131, {
      i2d: id,
      e2x3pire: entry ? safeInt(entry.expireAt, 0) : 0,
    });
  }
  if (flags.skin) {
    // 21112 是皮肤列表刷新推送，客户端收到后重新发 21110。
    safeSend(ctx, 21112, { i2d: 0, t2i3mes: 0 });
  }
}

function createOrder(ctx, econ, chargeId, via) {
  const seq = safeInt(econ.recharge.nextOrderId, 1) || 1;
  econ.recharge.nextOrderId = seq + 1;
  const now = Number(ctx.now) || Date.now();
  return {
    orderId: `local-${ctx.player.id}-${now.toString(36)}-${seq}-${randomUUID().slice(0, 8)}`,
    chargeId,
    via,
    createdAt: now,
    sessionToken: sessionToken(ctx.session),
    sessionSid: sessionSid(ctx.session),
    status: "pending",
  };
}

export function registerCharge(dispatch, api) {
  const reg = (id, fn, note, status = "implemented") => dispatch.register(id, fn, { status, path: PATH, note });

  // 11117：生成假订单，等待客户端本地支付结果回来后由 21100 结算。
  reg(11117, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const chargeId = safeInt(ctx.data.c2h3arge_id, 0);
    pushAttempt(econ, { at: ctx.now, chargeId, via: "11117" });
    const product = findProduct(api, chargeId);
    if (!product) {
      save(ctx);
      return {
        c2o3de: 0,
        m2s3g: "商品不存在",
        c2h3arge_id: chargeId,
        o2r3der_id: "",
        e2x3t_info: "",
      };
    }
    clearLoginRead(ctx.session);
    const previous = econ.recharge.pending;
    if (previous && previous.orderId) markOrder(econ, previous.orderId, "replaced");
    const order = createOrder(ctx, econ, chargeId, "11117");
    pushOrder(econ, order);
    econ.recharge.pending = order;
    save(ctx);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      c2h3arge_id: chargeId,
      o2r3der_id: order.orderId,
      e2x3t_info: JSON.stringify({ local: true, chargeId, orderId: order.orderId }),
    };
  }, "本地假支付下单：生成短时 pending 假订单并返回成功字段；不接真实支付");

  // 11122：客户端渠道/代金券确认成功后不会再发 21100，这里直接发货。
  reg(11122, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const chargeId = safeInt(ctx.data.c2h3arge_id, 0);
    pushAttempt(econ, {
      at: ctx.now,
      chargeId,
      couponId: safeInt(ctx.data.c2o3upon_id, 0),
      moneyType: String(ctx.data.m2o3ney_type || ""),
      via: "11122",
    });
    const product = findProduct(api, chargeId);
    if (!product) {
      save(ctx);
      return { c2o3de: 0, m2s3g: "商品不存在" };
    }
    clearLoginRead(ctx.session);
    // 券/渠道确认是新的一次支付动作，旧现金订单不再等待 21100，避免旧 pending 被登录误结算。
    if (econ.recharge.pending && econ.recharge.pending.orderId) {
      markOrder(econ, econ.recharge.pending.orderId, "replaced");
      econ.recharge.pending = null;
    }
    const order = createOrder(ctx, econ, chargeId, "11122");
    order.status = "delivered";
    order.deliveredAt = ctx.now;
    const delivered = applyChargeDelivery(ctx, api, econ, chargeId);
    if (!delivered) {
      order.status = "failed";
      pushOrder(econ, order);
      save(ctx);
      return { c2o3de: 0, m2s3g: "发货失败" };
    }
    pushOrder(econ, order);
    save(ctx);
    sendChargeRefreshes(ctx, api, econ, delivered.flags);
    return { c2o3de: 1, m2s3g: "ok" };
  }, "本地渠道/代金券支付：无真实渠道，确认即成功并发货");

  // 21100：只结算同会话、未过期的 pending；重复调用/登录不会重复发货。
  reg(21100, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const pending = isObject(econ.recharge.pending) ? econ.recharge.pending : null;
    if (!pending || !pending.orderId) return { c2o3de: 1, m2s3g: "ok" };

    const now = Number(ctx.now) || Date.now();
    if (isRecentLoginRead(ctx.session)) {
      markOrder(econ, pending.orderId, "cancelled", { closedAt: now, reason: "login-batch" });
      econ.recharge.pending = null;
      save(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }
    const expired = !Number.isFinite(Number(pending.createdAt)) ||
      now - Number(pending.createdAt) > PENDING_TTL_MS;
    if (expired || !sameSession(pending, ctx.session)) {
      markOrder(econ, pending.orderId, expired ? "expired" : "cancelled", { closedAt: now });
      econ.recharge.pending = null;
      save(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }

    const delivered = applyChargeDelivery(ctx, api, econ, safeInt(pending.chargeId, 0));
    if (!delivered) {
      markOrder(econ, pending.orderId, "failed", { closedAt: now });
      econ.recharge.pending = null;
      save(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }
    markOrder(econ, pending.orderId, "delivered", { deliveredAt: now });
    econ.recharge.pending = null;
    save(ctx);
    sendChargeRefreshes(ctx, api, econ, delivered.flags);
    return { c2o3de: 1, m2s3g: "ok" };
  }, "本地假支付结算：仅结算同会话短时 pending；重复 21100 幂等，不重复发货");
}
