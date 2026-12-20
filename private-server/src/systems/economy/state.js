// economy 组共享状态与配置访问工具。
//
// 所有玩家数据都放在 player.state.economy；每次写操作后必须调用
// ctx.store.savePlayer(ctx.player)。初始货币/道具只在新存档首次创建时发放，
// 之后完全以持久化状态为准，重启不会重复发放。

import { ensureCore, addCurrency, addBagItem, bagCount, removeBagByBase, CURRENCY_KEY_BY_ID } from "../core/state.js";

// 经济组与核心组共用同一份背包/货币（player.state.core.bag / .currency）。
// makeEconomyApi 创建时注入 config；桥接后 economy 的 items 仅作为旧存档迁移来源。
let bridgeConfig = null;

const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

export const INITIAL_ITEMS = Object.freeze({
  "1": 5000000, // 星钻
  "20300001": 200000, // 秘境徽章
  "20300003": 20, // 白银钥匙
  "20300004": 20, // 黄金钥匙
  "20210100": 200, // 招募卷
  "20210200": 200, // 阵营招募卷
  "20210300": 100, // 原初符文
  "20210600": 100, // 虚空福利道具
  "20210700": 10000, // 圣物抽奖道具
  "20211100": 100, // 活动签到道具
  "20110101": 5000, // 升阶棱晶
});

export function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function dayKey(nowMs = Date.now()) {
  return new Date(Number(nowMs) + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

/** 角色开服天数（从角色创建/open_time 起算），与 battle/boss 的 openDay 口径一致。 */
export function openDay(player, nowMs = Date.now()) {
  const start = Number(player && player.openTime) ||
    Math.floor(Number(player && player.createdAt) / 1000);
  if (!Number.isFinite(start) || start <= 0) return 1;
  return Math.max(1, Math.floor((Number(nowMs) / 1000 - start) / 86400) + 1);
}

/** 以周一开始的本周（UTC+8）key，用于周限购/周礼包。 */
export function weekKey(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + TZ_OFFSET_MS);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

/** 本月（UTC+8）key，用于月限购/月礼包。 */
export function monthKey(nowMs = Date.now()) {
  return new Date(Number(nowMs) + TZ_OFFSET_MS).toISOString().slice(0, 7);
}

/** 下一个周一 00:00（UTC+8）的秒级时间戳。 */
export function nextWeekResetSec(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + TZ_OFFSET_MS);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset + 7);
  return Math.floor((d.getTime() - TZ_OFFSET_MS) / 1000);
}

/** 下月 1 日 00:00（UTC+8）的秒级时间戳。 */
export function nextMonthResetSec(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + TZ_OFFSET_MS);
  return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0) - TZ_OFFSET_MS) / 1000);
}

export function nowSec(ctx) {
  return Math.floor(Number(ctx && ctx.now ? ctx.now : Date.now()) / 1000);
}

/** 解析配置里的 "{id,num},{id,num}" 或 "id,num" 形式。 */
export function parseGoods(input) {
  if (Array.isArray(input)) {
    const out = [];
    for (const g of input) {
      if (!g || typeof g !== "object") continue;
      const id = Number(g.base_id ?? g.b2a3se_id ?? g.goods_id ?? g.i2d ?? 0);
      const num = Number(g.num ?? g.n2u3m ?? 0);
      if (Number.isFinite(id) && id > 0 && Number.isFinite(num) && num !== 0) {
        out.push({ base_id: Math.trunc(id), num: Math.trunc(num) });
      }
    }
    return out;
  }
  if (typeof input !== "string") return [];
  const text = input.trim();
  if (!text) return [];
  const out = [];
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  let matched = false;
  while ((m = re.exec(text)) !== null) {
    matched = true;
    const id = Number(m[1]);
    const num = Number(m[2]);
    if (Number.isFinite(id) && id > 0 && Number.isFinite(num) && num !== 0) {
      out.push({ base_id: Math.trunc(id), num: Math.trunc(num) });
    }
  }
  if (!matched) {
    const simple = text.split(",");
    if (simple.length >= 2 && /^-?\d+$/.test(simple[0].trim()) && /^-?\d+$/.test(simple[1].trim())) {
      const id = Number(simple[0]);
      const num = Number(simple[1]);
      if (id > 0 && num !== 0) out.push({ base_id: id, num });
    }
  }
  return out;
}

/** 输出给客户端的 goods/loss/reward 数组统一形状。 */
export function goodsOut(list, idKey = "base_id", numKey = "num") {
  return (list || []).map((g) => ({ [idKey]: g.base_id, [numKey]: g.num }));
}

export function itemCount(econ, baseId) {
  const core = econ && econ.__core;
  if (core) {
    const id = Number(baseId);
    const curName = CURRENCY_KEY_BY_ID[id];
    if (curName) return Math.max(0, Math.trunc(Number(core.currency?.[curName] ?? 0)) || 0);
    return Math.max(0, Math.trunc(bagCount(core, id)));
  }
  const n = Number(econ && econ.items ? econ.items[String(baseId)] ?? 0 : 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

export function addItem(econ, baseId, num) {
  const add = Math.trunc(Number(num) || 0);
  if (!add) return;
  const core = econ && econ.__core;
  if (core) {
    const id = Number(baseId);
    const curName = CURRENCY_KEY_BY_ID[id];
    if (curName) {
      addCurrency(core, curName, add);
    } else if (add > 0) {
      addBagItem(core, id, add, bridgeConfig, { allowOverflow: true });
    } else {
      removeBagByBase(core, id, -add);
    }
    return;
  }
  const id = String(baseId);
  const next = itemCount(econ, baseId) + add;
  if (next > 0) econ.items[id] = next;
  else delete econ.items[id];
}

export function takeItem(econ, baseId, num) {
  const n = Math.trunc(Number(num) || 0);
  if (n <= 0) return true;
  if (itemCount(econ, baseId) < n) return false;
  addItem(econ, baseId, -n);
  return true;
}

export function canAfford(econ, costs) {
  const need = new Map();
  for (const c of costs || []) {
    const id = Number(c.base_id ?? c.g2o3ods_id ?? 0);
    const n = Number(c.num ?? c.n2u3m ?? 0);
    if (id > 0 && n > 0) need.set(id, (need.get(id) || 0) + n);
  }
  for (const [id, n] of need) {
    if (itemCount(econ, id) < n) return false;
  }
  return true;
}

export function payCosts(econ, costs) {
  if (!canAfford(econ, costs)) return false;
  const need = new Map();
  for (const c of costs || []) {
    const id = Number(c.base_id ?? c.g2o3ods_id ?? 0);
    const n = Number(c.num ?? c.n2u3m ?? 0);
    if (id > 0 && n > 0) need.set(id, (need.get(id) || 0) + n);
  }
  for (const [id, n] of need) addItem(econ, id, -n);
  return true;
}

export function grantItems(econ, rewards) {
  const got = [];
  for (const r of rewards || []) {
    const id = Number(r.base_id ?? r.g2o3ods_id ?? 0);
    const n = Number(r.num ?? r.n2u3m ?? 0);
    if (id > 0 && n !== 0) {
      addItem(econ, id, n);
      got.push({ base_id: Math.trunc(id), num: Math.trunc(n) });
    }
  }
  return got;
}

export function safeInt(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function freshMj(nowSecValue) {
  return {
    periodId: 1,
    cycle: 1,
    layer: 1,
    energy: 30,
    energyEndTime: nowSecValue + 1800,
    layerState: {},
    energySpent: 0,
    chargePoints: 0,
    taskClaimed: [],
    giftCounts: {},
    logIndex: 1,
    logs: [{ index: 1, msg: "欢迎来到虚空秘境", reward: [] }],
    logsAll: [{ msg: "欢迎来到虚空秘境", reward: [] }],
    mysigns: [],
    armysigns: [],
    rankShow: [],
    guildScore: 0,
    playCount: 0,
  };
}

export function createEconomyState(nowMs = Date.now()) {
  const s = Math.floor(nowMs / 1000);
  return {
    version: 1,
    createdAt: nowMs,
    day: dayKey(nowMs),
    items: { ...INITIAL_ITEMS },
    mj: freshMj(s),
    sign: {
      lastClaimDay: null,
      totalDay: 0,
      claimed: [],
      lineClaimed: [],
      chargeUnlocked: false,
    },
    eight: { day: dayKey(nowMs), totalDay: 1, claimed: [] },
    wish: { rng: 20261220, byAct: {} },
    dailyDeal: { day: dayKey(nowMs), bought: {} },
    holy: { buyTimes: {} },
    activitySign: { byAct: {} },
    recruit: { day: dayKey(nowMs), types: {}, rng: 20261220, results: [] },
    recharge: {
      attempts: [],
      disabled: false,
      orders: [],
      pending: null,
      nextOrderId: 1,
      purchased: {},
    },
    shop: { version: 1, shops: {} },
    limitedGifts: {
      "3": { key: "", counts: {} },
      "4": { key: "", counts: {} },
    },
    vipGifts: {},
    foreverCard: { buyStatus: 0, leadStatus: 0, giftStatus: 0, giftClaimDay: "", leadClaimed: 0 },
    monthCards: {},
    // 每日 VIP 礼包：按“有付费充值的自然日”累计天数，每日可领一次。
    vipDaily: { lastRechargeDay: "", days: 0, claimedDay: "" },
    // 特权（p4r5ivilege_cfg[2]）激活状态与每日领取记录。
    privileges: { active: {}, redRead: false },
    // 皮肤商城货币购买次数。
    skins: { counts: {} },
    // 每日充值活动（c4h5arge_cfg[3]）：当日充值额、达标天数、已领奖励天。
    dailyCharge: { day: "", charged: 0, days: 0, lastCountedDay: "", awarded: [] },
    // 福利页 P2：每日首充档位领取、超值首充（特殊礼包）购买/领取。
    welfare: { claimed: [] },
    firstCharge: { bought: {}, claimed: {}, gifts: {}, springBought: {} },
    // 好友分享 238xx。
    share: {
      weekKey: "",
      monthKey: "",
      weekCount: 0,
      monthCount: 0,
      weekGain: [],
      monthGain: [],
      friendGain: [],
      team: [],
      dsf: 0,
    },
    lastDailyReset: dayKey(nowMs),
  };
}

function resetDaily(econ, nowMs) {
  const day = dayKey(nowMs);
  econ.day = day;
  econ.lastDailyReset = day;
  if (!isObject(econ.mj)) econ.mj = freshMj(Math.floor(nowMs / 1000));
  econ.mj.energySpent = 0;
  econ.mj.chargePoints = 0;
  econ.mj.taskClaimed = [];
  econ.mj.giftCounts = {};
  if (!isObject(econ.dailyDeal)) econ.dailyDeal = { day, bought: {} };
  econ.dailyDeal.day = day;
  econ.dailyDeal.bought = {};
  if (!isObject(econ.recruit)) econ.recruit = { day, types: {}, rng: 20261220, results: [] };
  econ.recruit.day = day;
  if (!isObject(econ.recruit.types)) econ.recruit.types = {};
  // Keep total draws / ten-pull pity across days; only reset the daily free counter.
  for (const [type, st] of Object.entries(econ.recruit.types)) {
    if (!isObject(st)) {
      delete econ.recruit.types[type];
      continue;
    }
    st.daily_count = 0;
  }
  if (!Array.isArray(econ.mj.logs)) econ.mj.logs = [];
  if (!Array.isArray(econ.mj.logsAll)) econ.mj.logsAll = [];
}

function ensureShape(econ, nowMs) {
  if (!isObject(econ.items)) econ.items = { ...INITIAL_ITEMS };
  if (!isObject(econ.mj)) econ.mj = freshMj(Math.floor(nowMs / 1000));
  if (!Array.isArray(econ.mj.taskClaimed)) econ.mj.taskClaimed = [];
  if (!isObject(econ.mj.giftCounts)) econ.mj.giftCounts = {};
  if (!isObject(econ.mj.layerState)) econ.mj.layerState = {};
  if (!Array.isArray(econ.mj.logs)) econ.mj.logs = [];
  if (!Array.isArray(econ.mj.logsAll)) econ.mj.logsAll = [];
  if (!Array.isArray(econ.mj.mysigns)) econ.mj.mysigns = [];
  if (!Array.isArray(econ.mj.armysigns)) econ.mj.armysigns = [];
  if (!Array.isArray(econ.mj.rankShow)) econ.mj.rankShow = [];
  if (!isObject(econ.sign)) {
    econ.sign = { lastClaimDay: null, totalDay: 0, claimed: [], lineClaimed: [], chargeUnlocked: false };
  }
  if (!Array.isArray(econ.sign.claimed)) econ.sign.claimed = [];
  if (!Array.isArray(econ.sign.lineClaimed)) econ.sign.lineClaimed = [];
  if (!isObject(econ.eight)) econ.eight = { day: dayKey(nowMs), totalDay: 1, claimed: [] };
  if (!Array.isArray(econ.eight.claimed)) econ.eight.claimed = [];
  if (!isObject(econ.wish)) econ.wish = { rng: 20261220, byAct: {} };
  if (!Number.isFinite(Number(econ.wish.rng))) econ.wish.rng = 20261220;
  if (!isObject(econ.wish.byAct)) econ.wish.byAct = {};
  if (!isObject(econ.dailyDeal)) econ.dailyDeal = { day: dayKey(nowMs), bought: {} };
  if (!isObject(econ.dailyDeal.bought)) econ.dailyDeal.bought = {};
  if (!isObject(econ.holy)) econ.holy = { buyTimes: {} };
  if (!isObject(econ.holy.buyTimes)) econ.holy.buyTimes = {};
  if (!isObject(econ.activitySign)) econ.activitySign = { byAct: {} };
  if (!isObject(econ.activitySign.byAct)) econ.activitySign.byAct = {};
  if (!isObject(econ.recruit)) econ.recruit = { day: dayKey(nowMs), types: {}, rng: 20261220, results: [] };
  if (!isObject(econ.recruit.types)) econ.recruit.types = {};
  if (!Number.isFinite(Number(econ.recruit.rng))) econ.recruit.rng = 20261220;
  if (!Array.isArray(econ.recruit.results)) econ.recruit.results = [];
  if (!isObject(econ.recharge)) econ.recharge = {};
  if (!Array.isArray(econ.recharge.attempts)) econ.recharge.attempts = [];
  // 本地假支付已启用；保留字段兼容旧存档。
  econ.recharge.disabled = false;
  if (!Array.isArray(econ.recharge.orders)) econ.recharge.orders = [];
  if (!isObject(econ.recharge.purchased)) econ.recharge.purchased = {};
  if (!Number.isFinite(Number(econ.recharge.nextOrderId))) econ.recharge.nextOrderId = 1;
  if (!Object.prototype.hasOwnProperty.call(econ.recharge, "pending")) econ.recharge.pending = null;
  if (!isObject(econ.shop)) econ.shop = { version: 1, shops: {} };
  if (!isObject(econ.shop.shops)) econ.shop.shops = {};
  if (!isObject(econ.limitedGifts)) econ.limitedGifts = {};
  for (const type of ["3", "4"]) {
    if (!isObject(econ.limitedGifts[type])) econ.limitedGifts[type] = { key: "", counts: {} };
    if (!isObject(econ.limitedGifts[type].counts)) econ.limitedGifts[type].counts = {};
    if (typeof econ.limitedGifts[type].key !== "string") econ.limitedGifts[type].key = "";
  }
  if (!isObject(econ.vipGifts)) econ.vipGifts = {};
  if (!isObject(econ.foreverCard)) econ.foreverCard = { buyStatus: 0, leadStatus: 0, giftStatus: 0, giftClaimDay: "", leadClaimed: 0 };
  if (typeof econ.foreverCard.giftClaimDay !== "string") econ.foreverCard.giftClaimDay = "";
  if (!Number.isFinite(Number(econ.foreverCard.leadClaimed))) econ.foreverCard.leadClaimed = 0;
  if (!isObject(econ.monthCards)) econ.monthCards = {};
  if (!isObject(econ.vipDaily)) econ.vipDaily = { lastRechargeDay: "", days: 0, claimedDay: "" };
  if (typeof econ.vipDaily.lastRechargeDay !== "string") econ.vipDaily.lastRechargeDay = "";
  if (typeof econ.vipDaily.claimedDay !== "string") econ.vipDaily.claimedDay = "";
  if (!Number.isFinite(Number(econ.vipDaily.days))) econ.vipDaily.days = 0;
  if (!isObject(econ.privileges)) econ.privileges = { active: {}, redRead: false };
  if (!isObject(econ.privileges.active)) econ.privileges.active = {};
  if (!isObject(econ.skins)) econ.skins = { counts: {} };
  if (!isObject(econ.skins.counts)) econ.skins.counts = {};
  if (!isObject(econ.dailyCharge)) econ.dailyCharge = { day: "", charged: 0, days: 0, lastCountedDay: "", awarded: [] };
  if (typeof econ.dailyCharge.day !== "string") econ.dailyCharge.day = "";
  if (typeof econ.dailyCharge.lastCountedDay !== "string") econ.dailyCharge.lastCountedDay = "";
  if (!Number.isFinite(Number(econ.dailyCharge.charged))) econ.dailyCharge.charged = 0;
  if (!Number.isFinite(Number(econ.dailyCharge.days))) econ.dailyCharge.days = 0;
  if (!Array.isArray(econ.dailyCharge.awarded)) econ.dailyCharge.awarded = [];
  if (!isObject(econ.welfare)) econ.welfare = { claimed: [] };
  if (!Array.isArray(econ.welfare.claimed)) econ.welfare.claimed = [];
  if (!isObject(econ.firstCharge)) econ.firstCharge = { bought: {}, claimed: {}, gifts: {}, springBought: {} };
  if (!isObject(econ.firstCharge.bought)) econ.firstCharge.bought = {};
  if (!isObject(econ.firstCharge.claimed)) econ.firstCharge.claimed = {};
  if (!isObject(econ.firstCharge.gifts)) econ.firstCharge.gifts = {};
  if (!isObject(econ.firstCharge.springBought)) econ.firstCharge.springBought = {};
  if (!isObject(econ.share)) {
    econ.share = {
      weekKey: "", monthKey: "", weekCount: 0, monthCount: 0,
      weekGain: [], monthGain: [], friendGain: [], team: [], dsf: 0,
    };
  }
  for (const key of ["weekGain", "monthGain", "friendGain", "team"]) {
    if (!Array.isArray(econ.share[key])) econ.share[key] = [];
  }
  if (!Number.isFinite(Number(econ.share.weekCount))) econ.share.weekCount = 0;
  if (!Number.isFinite(Number(econ.share.monthCount))) econ.share.monthCount = 0;
  if (!Number.isFinite(Number(econ.share.dsf))) econ.share.dsf = 0;
}

/**
 * 读取并（首次）初始化 economy 状态。
 * @returns {{econ: object, dirty: boolean, dayChanged: boolean}}
 */
export function getEconomy(player, nowMs = Date.now()) {
  if (!player || typeof player !== "object") {
    return { econ: createEconomyState(nowMs), dirty: false, dayChanged: false };
  }
  if (!isObject(player.state)) player.state = {};
  let econ = player.state.economy;
  let dirty = false;
  if (!isObject(econ)) {
    econ = createEconomyState(nowMs);
    player.state.economy = econ;
    dirty = true;
  } else {
    ensureShape(econ, nowMs);
    const day = dayKey(nowMs);
    if (econ.day !== day) {
      resetDaily(econ, nowMs);
      dirty = true;
    }
  }
  // 桥接到 core 的统一背包/货币（旧存档把 economy.items 一次性迁移过去）
  if (bridgeConfig) {
    const { core } = ensureCore(player, bridgeConfig);
    try {
      Object.defineProperty(econ, "__core", { value: core, enumerable: false, configurable: true, writable: true });
      Object.defineProperty(econ, "__config", { value: bridgeConfig, enumerable: false, configurable: true, writable: true });
    } catch (e) { /* ignore */ }
    if (!econ.coreUnified) {
      for (const [rawId, rawNum] of Object.entries(econ.items || {})) {
        const id = Number(rawId);
        const n = Math.trunc(Number(rawNum) || 0);
        if (!(id > 0) || !n) continue;
        const curName = CURRENCY_KEY_BY_ID[id];
        if (curName) addCurrency(core, curName, n);
        else addBagItem(core, id, n, bridgeConfig, { allowOverflow: true });
      }
      econ.items = {};
      econ.coreUnified = true;
      dirty = true;
    }
  }
  return { econ, dirty, dayChanged: false };
}

export function makeEconomyApi(deps) {
  const config = deps && deps.config;
  bridgeConfig = config || null;
  const cache = new Map();
  const get = (name) => {
    if (!config || typeof config.get !== "function") return undefined;
    if (!cache.has(name)) cache.set(name, config.get(name));
    return cache.get(name);
  };
  return {
    deps,
    config,
    get,
    secret: () => get("secret_area_cfg") || {},
    signCfg: () => get("s4i5gn_cfg") || {},
    activityGift: () => get("a4c5tivity_gift_cfg") || { "2": {} },
    wishCfg: () => get("yy_wish_recruit_cfg") || { "3": {} },
    itemCfg: () => get("i4t5em_cfg") || {},
    giftCfg: () => get("g4i5ft_cfg") || {},
    tokenCfg: () => get("t4o5ken_cfg") || {},
    heroCfg: () => get("h4e5ro_cfg") || {},
    nationalSingleCfg: () => get("y4y5_national_single_cfg") || { "1": {} },
    holyCfg: () => get("holy_goods_lottery_cfg") || {},
    chargeCfg: () => get("c4h5arge_cfg") || {},
    shopCfg: () => get("s4h5op_cfg") || {},
    openCfg: () => get("o4p5en_cfg") || {},
    monthCardCfg: () => get("m4o5nth_card_cfg") || {},
    foreverCardCfg: () => get("forever_card_cfg") || {},
    vipCfg: () => get("v4i5p_cfg") || {},
    privilegeCfg: () => get("p4r5ivilege_cfg") || {},
    fashionShopCfg: () => get("f4a5shion_shop_cfg") || {},
    welfareCfg: () => get("w4e5lfare_cfg") || {},
    shareCfg: () => get("s4h5are_cfg") || {},
    firstChargeCfg: () => get("yy_sf_first_charge_cfg") || {},
    itemName(baseId) {
      const goods = (this.itemCfg().g2o3odsData) || {};
      const it = goods[String(baseId)];
      return it && it.n2a3me ? String(it.n2a3me) : `物品${baseId}`;
    },
  };
}

export function isSameDay(nowMs, day) {
  return dayKey(nowMs) === day;
}

export function addMs(ms, days = 1) {
  return Number(ms) + days * DAY_MS;
}
