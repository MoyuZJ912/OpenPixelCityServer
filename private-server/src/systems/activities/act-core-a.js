// 运营活动核心 A 批（actctrl.ts ID < 23500，65 个基础协议 + act-core-a-missing.js 10 个补充协议 = 75 个协议）。
//
// 状态存储：
//   - 玩家态：player.state.activities.coreA（经 getBucket / savePlayer 持久化）
//   - 全服态：store 系统账号 __xk_activities_system__.actCoreADb（排行、等级礼包全服库存等）
//   - 道具/货币/英雄：复用 ext-helpers.js 与 core/state.js 真实增减，严禁空壳。
//
// 成功码约定（已核对客户端 index.71f58.js 接收处理器）：
//   - 11131/11132: code = 1 成功, 0 失败
//   - 其余带 c2o3de 的协议: c2o3de = 1 成功, 0 失败

import {
  toNum,
  asInt,
  clampInt,
  fillReply,
  nowSec,
  nowMs,
  todayKey,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  canAffordItems,
  spendItems,
  safePlayerBrief,
  registerHandlers,
} from "../ext-helpers.js";
import { ensureCore, addHeroByBase, heroMaxStar, heroPower } from "../core/state.js";
import { registerMissing, NEW_SER_ACT_ID } from "./act-core-a-missing.js";

const DEFAULT_PATH = "systems/activities/act-core-a.js";
const GLOBAL_UID = "__xk_activities_system__";
const GLOBAL_FIELD = "actCoreADb";
const DAY_SEC = 86400;
const DEFAULT_DURATION_SEC = 30 * DAY_SEC;

const DEFAULT_ACT_IDS = {
  upStar: 10000010,
  limitBuy: 10000020,
  tax: 10000030,
  timeExchange: 10000040,
  newSerGift: 10000050,
  sevenDay: 10000060,
  actOrder: 10011100,
  levGift: 10000070,
  comTask: 10020260,
  rcgRank: 10000080,
  gaSign: 10010220,
  pubRecruit: 10010150,
  claw: 10000090,
  sevenHero: 10011390,
  giveMc: 10000100,
  dig: 10000110,
  luckWish: 10010210,
  guess: 10010230,
  nationalShop: 10010250,
  enRecruit: 10010240,
  tjjl: 10000120,
  newSerAct: NEW_SER_ACT_ID,
  actGiveMc: 10000140,
};

// 通用辅助函数
function getState(player) {
  return getBucket(player, "activities", "coreA", () => ({}));
}

function getGlobal(store) {
  return loadGlobalDb(store, GLOBAL_UID, GLOBAL_FIELD, () => ({
    ranks: {},
    rcgRanks: {},
    enRecruitRanks: {},
    levGift: {},
    storyEventRanks: {},
  }));
}

function ensureObj(parent, key, factory = () => ({})) {
  if (!parent[key] || typeof parent[key] !== "object" || Array.isArray(parent[key])) {
    parent[key] = factory();
  }
  return parent[key];
}

function ensureArr(parent, key) {
  if (!Array.isArray(parent[key])) parent[key] = [];
  return parent[key];
}

function actIdFrom(ctx, fallback) {
  const id = asInt(ctx?.data?.a2c3tivity_id ?? ctx?.data?.activity_id, 0);
  return id > 0 ? id : fallback;
}

function toBaseNumPairs(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => ({
      b2a3se_id: asInt(x.id ?? x.b2a3se_id, 0),
      n2u3m: asInt(x.num ?? x.n2u3m, 0),
    }))
    .filter((x) => x.b2a3se_id > 0 && x.n2u3m > 0);
}

function toItemNumPairs(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => ({
      i2t3em_base_id: asInt(x.id ?? x.b2a3se_id ?? x.i2t3em_base_id, 0),
      i2t3em_num: asInt(x.num ?? x.n2u3m ?? x.i2t3em_num, 0),
    }))
    .filter((x) => x.i2t3em_base_id > 0 && x.i2t3em_num > 0);
}

function toBidNumPairs(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => ({
      i2t3em_bid: asInt(x.id ?? x.b2a3se_id ?? x.i2t3em_bid, 0),
      i2t3em_num: asInt(x.num ?? x.n2u3m ?? x.i2t3em_num, 0),
    }))
    .filter((x) => x.i2t3em_bid > 0 && x.i2t3em_num > 0);
}

function scaleItems(list, mult) {
  const m = Math.max(1, asInt(mult, 1));
  return (Array.isArray(list) ? list : [])
    .map((x) => ({
      id: asInt(x.id ?? x.b2a3se_id, 0),
      num: asInt(x.num ?? x.n2u3m, 0) * m,
    }))
    .filter((x) => x.id > 0 && x.num > 0);
}

// 解析 2 元或 3 元奖励字符串：{baseId,num} 或 {baseId,num,showState}
function parseTripletGoods(input) {
  if (typeof input !== "string") return [];
  const out = [];
  const re = /\{\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*(\d+))?\s*\}/g;
  let m;
  while ((m = re.exec(input))) {
    const id = asInt(m[1], 0);
    const num = asInt(m[2], 0);
    const state = m[3] !== undefined ? asInt(m[3], 1) : 1;
    if (id > 0 && num > 0) out.push({ id, num, state });
  }
  return out;
}

function failCode(protocol, id, msg, extra = {}) {
  return fillReply(protocol, id, { c2o3de: 0, m2s3g: msg, ...extra });
}

function okCode(protocol, id, extra = {}) {
  return fillReply(protocol, id, { c2o3de: 1, m2s3g: "ok", ...extra });
}

function buildPlayerShow(player) {
  const brief = safePlayerBrief(player);
  const profile = player?.state?.core?.profile || {};
  return [
    { k2e3y: 1, v2a3l: String(profile.iconId ?? "0") },
    { k2e3y: 2, v2a3l: String(profile.frameId ?? 0) },
    { k2e3y: 3, v2a3l: String(brief.sex ?? 1) },
  ];
}

function upsertRankEntry(map, player, val, sec) {
  const brief = safePlayerBrief(player);
  const key = String(brief.id);
  const prev = map[key];
  const score = Math.max(0, asInt(val, 0));
  if (!prev || score >= asInt(prev.val, 0) || prev.name !== brief.name) {
    map[key] = {
      id: brief.id,
      name: brief.name,
      lev: brief.level,
      fc: brief.fc,
      val: score,
      officer: asInt(player?.state?.core?.officerId, 0),
      show: buildPlayerShow(player),
      time: sec,
      serverId: 1,
    };
  }
}

function sortedRankList(map, limit = 100) {
  const rows = Object.values(map || {}).filter((r) => r && r.id > 0);
  rows.sort((a, b) => (b.val - a.val) || (a.time - b.time) || (a.id - b.id));
  return rows.slice(0, limit).map((r, idx) => ({ ...r, rank: idx + 1 }));
}

function chargeGoldOf(player) {
  return Math.max(
    asInt(player?.state?.economy?.__core?.chargeGold, 0),
    asInt(player?.state?.core?.chargeGold, 0),
  );
}

function getPurchasedMap(player) {
  const real = player?.state?.economy?.recharge?.purchased;
  const legacy = player?.state?.economy?.charge?.boughtGifts;
  return {
    ...(legacy && typeof legacy === "object" ? legacy : {}),
    ...(real && typeof real === "object" ? real : {}),
  };
}

function getChargeCny(config, chargeId, fallback) {
  const row = readConfig(config, "c4h5arge_cfg")?.["1"]?.[String(chargeId)];
  return row ? asInt(row.c2n3y, fallback) : fallback;
}

function pickFiveStarHeroIds(config, limit = 12) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["2"] || {};
  const ids = [];
  for (const row of Object.values(tbl)) {
    const id = asInt(row?.b2a3se_id, 0);
    const star = asInt(row?.s2t3ar_first, 0);
    if (id > 0 && star >= 5) {
      ids.push(id);
      if (ids.length >= limit) break;
    }
  }
  return ids.length > 0 ? ids : [101010, 202020];
}

function incrementNationalTaskProgress(ctx, taskType, delta = 1) {
  const st = getState(ctx.player);
  const nt = ensureObj(st, "nationalTask");
  const bucket = ensureObj(nt, String(DEFAULT_ACT_IDS.comTask));
  const day = todayKey(nowMs(ctx));
  if (bucket.day !== day) {
    bucket.day = day;
    bucket.dailyProgress = {};
    bucket.dailyClaimed = {};
  }
  const dp = ensureObj(bucket, "dailyProgress");
  const tp = ensureObj(bucket, "totalProgress");
  const k = String(taskType);
  dp[k] = asInt(dp[k], 0) + delta;
  tp[k] = asInt(tp[k], 0) + delta;
}

// -----------------------------------------------------------------------------
// 1. 账号返利（acc_rebate_cfg）：11130 / 11131 / 11132
// -----------------------------------------------------------------------------
function getRebateConfig(config) {
  const tbl = readConfig(config, "acc_rebate_cfg") || {};
  const c1 = tbl["1"] || {};
  const c2 = tbl["2"] || {};
  const itemId = asInt(c1.i2t3em_id?.v2a3l, 9999995);
  const minVal = asInt(c1.min_val?.v2a3l, 300);
  const maxVal = asInt(c1.max_val?.v2a3l, 3000);
  const durationDays = Math.max(1, asInt(c1.duration_days?.v2a3l, 17));
  const tiers = Object.values(c2)
    .filter((r) => r && asInt(r.i2d, 0) > 0)
    .map((r) => ({
      id: asInt(r.i2d, 0),
      freeValue: asInt(r.free_value, 0),
      freePer: asInt(r.free_per, 0),
      value: asInt(r.v2a3lue, 0),
      nextPer: asInt(r.next_per, 0),
    }))
    .sort((a, b) => a.id - b.id);
  return { itemId, minVal, maxVal, durationDays, tiers };
}

function ensureRebateState(ctx) {
  const st = getState(ctx.player);
  const cfg = getRebateConfig(ctx.config);
  const sec = nowSec(ctx);
  const rb = ensureObj(st, "rebate", () => ({
    hisAccVal: cfg.minVal,
    accVal: 0,
    openStatus: 1,
    bound: 0,
    endSec: sec + cfg.durationDays * DAY_SEC,
    claimedNormal: [],
    claimedCharge: [],
  }));
  const liveCharge = chargeGoldOf(ctx.player);
  if (liveCharge > asInt(rb.accVal, 0)) rb.accVal = liveCharge;
  if (asInt(rb.hisAccVal, 0) < cfg.minVal) rb.hisAccVal = cfg.minVal;
  if (asInt(rb.endSec, 0) <= 0) rb.endSec = sec + cfg.durationDays * DAY_SEC;
  ensureArr(rb, "claimedNormal");
  ensureArr(rb, "claimedCharge");
  return { rb, cfg };
}

function tierStatus(val, need, claimedList, id) {
  if (claimedList.includes(id)) return 2;
  return val >= need ? 1 : 0;
}

// -----------------------------------------------------------------------------
// 2. 限时礼包 / 新服礼包 / 通用礼包（a4c5tivity_gift_cfg）
// -----------------------------------------------------------------------------
function getActivityGifts(config, giftType, maxItems = 20) {
  const tbl = readConfig(config, "a4c5tivity_gift_cfg")?.["2"] || {};
  const list = [];
  for (const [k, row] of Object.entries(tbl)) {
    if (!row || typeof row !== "object") continue;
    if (giftType > 0 && asInt(row.g2i3ft_type, 0) !== giftType) continue;
    const id = asInt(k, 0);
    if (id <= 0) continue;
    list.push({
      id,
      name: String(row.g2i3ft_name || ""),
      icon: asInt(row.g2i3ft_icon, 1001),
      type: asInt(row.g2i3ft_type, giftType),
      buyLev: Math.max(1, asInt(row.b2u3y_lev, 1)),
      limit: Math.max(1, asInt(row.l2i3mit_num, 1)),
      chargeId: asInt(row.c2h3arge_id, 0),
      sellPrice: asInt(row.s2e3ll_price, 0),
      originalPrice: asInt(row.o2r3iginal_price, 0),
      goods: parseGoodsStr(row.a2w3ard),
      sort: asInt(row.s2o3rt, id),
    });
  }
  list.sort((a, b) => (a.sort - b.sort) || (a.id - b.id));
  return maxItems > 0 ? list.slice(0, maxItems) : list;
}

function getGiftRowById(config, giftId) {
  const tbl = readConfig(config, "a4c5tivity_gift_cfg")?.["2"] || {};
  const row = tbl[String(giftId)];
  if (!row || typeof row !== "object") return null;
  return {
    id: asInt(giftId, 0),
    name: String(row.g2i3ft_name || ""),
    icon: asInt(row.g2i3ft_icon, 1001),
    type: asInt(row.g2i3ft_type, 0),
    buyLev: Math.max(1, asInt(row.b2u3y_lev, 1)),
    limit: Math.max(1, asInt(row.l2i3mit_num, 1)),
    chargeId: asInt(row.c2h3arge_id, 0),
    sellPrice: asInt(row.s2e3ll_price, 0),
    originalPrice: asInt(row.o2r3iginal_price, 0),
    goods: parseGoodsStr(row.a2w3ard),
  };
}

function ensureDailyGiftMap(st, bucketName, actId, ctx) {
  const root = ensureObj(st, bucketName);
  const b = ensureObj(root, String(actId));
  const day = todayKey(nowMs(ctx));
  if (b.day !== day) {
    b.day = day;
    b.counts = {};
  }
  return ensureObj(b, "counts");
}

// -----------------------------------------------------------------------------
// 3. 税收排行活动（y4y5_tax_rank_cfg）：23418 / 23419
// -----------------------------------------------------------------------------
function getTaxTasks(config, actId) {
  const sec1 = readConfig(config, "y4y5_tax_rank_cfg")?.["1"] || {};
  const group = sec1[String(actId)] || sec1[String(DEFAULT_ACT_IDS.tax)] || Object.values(sec1)[0] || {};
  return Object.values(group)
    .filter((r) => r && asInt(r.t2a3sk_id, 0) > 0)
    .map((r) => ({
      taskId: asInt(r.t2a3sk_id, 0),
      times: asInt(r.t2i3mes, 1),
      gain: parseGoodsStr(r.g2a3in),
    }))
    .sort((a, b) => a.taskId - b.taskId);
}

function getTaxRankRewards(config, actId) {
  const sec3 = readConfig(config, "y4y5_tax_rank_cfg")?.["3"] || {};
  const group = sec3[String(actId)] || sec3[String(DEFAULT_ACT_IDS.tax)] || Object.values(sec3)[0] || {};
  return Object.values(group)
    .filter((r) => r && asInt(r.m2i3n, 0) > 0)
    .map((r) => ({
      min: asInt(r.m2i3n, 1),
      max: asInt(r.m2a3x, 1),
      limit: asInt(r.l2i3mit, 0),
      gain: parseGoodsStr(r.g2a3in),
    }))
    .sort((a, b) => a.min - b.min);
}

// -----------------------------------------------------------------------------
// 4. 限时兑换（y4y5_time_exchange_cfg）：23421 / 23422
// -----------------------------------------------------------------------------
function getTimeExchangeGoods(config, actId) {
  const sec2 = readConfig(config, "y4y5_time_exchange_cfg")?.["2"] || {};
  const all = Object.values(sec2).filter((r) => r && asInt(r.g2o3ods_id, 0) > 0);
  const matched = all.filter((r) => asInt(r.a2c3tivity_id, 0) === actId);
  const rows = matched.length > 0 ? matched : all;
  return rows.map((r) => ({
    goodsId: asInt(r.g2o3ods_id, 0),
    goods: parseGoodsStr(r.g2o3ods),
    loss: parseGoodsStr(r.l2o3ss),
    limit: asInt(r.l2i3mit, 0),
    resetType: asInt(r.r2e3set_type, 2),
  })).sort((a, b) => a.goodsId - b.goodsId);
}

// -----------------------------------------------------------------------------
// 5. 升星活动（upSt3a2r）：23413 / 23414 / 23415
// -----------------------------------------------------------------------------
// 无专属 up_star_cfg 奖励表；chargeId 与 money 对齐真实 c4h5arge_cfg[1] type=1（自选升星）
const UPSTAR_TIERS = [
  { id: 1, name: "五星成就", star: 5, money: 0, chargeId: 0, normal: [{ id: 1, num: 200 }, { id: 20210100, num: 2 }], pay: [{ id: 20210200, num: 2 }] },
  { id: 2, name: "六星成就", star: 6, money: 6, chargeId: 108101, normal: [{ id: 1, num: 300 }, { id: 20210100, num: 3 }], pay: [{ id: 20210200, num: 3 }] },
  { id: 3, name: "七星成就", star: 7, money: 30, chargeId: 108102, normal: [{ id: 1, num: 500 }, { id: 20210100, num: 5 }], pay: [{ id: 20210200, num: 5 }] },
  { id: 4, name: "八星成就", star: 8, money: 68, chargeId: 108103, normal: [{ id: 1, num: 800 }, { id: 20210200, num: 3 }], pay: [{ id: 20210200, num: 8 }] },
  { id: 5, name: "十星成就", star: 10, money: 128, chargeId: 108104, normal: [{ id: 1, num: 1200 }, { id: 20210200, num: 5 }], pay: [{ id: 20210200, num: 10 }] },
];

const UPSTAR_LIMIT_STAR = 5;
const UPSTAR_BAN_IDS = [];
const LEV_GIFT_DEFS = [
  { id: 1, level: 1, max: 100, name: "启程礼包", goods: [{ id: 1, num: 100 }, { id: 2, num: 20000 }] },
  { id: 2, level: 10, max: 80, name: "新锐礼包", goods: [{ id: 1, num: 200 }, { id: 20210100, num: 2 }] },
  { id: 3, level: 20, max: 50, name: "精英礼包", goods: [{ id: 1, num: 500 }, { id: 20210200, num: 2 }] },
];

function maxHeroStarOf(player, config, baseId) {
  if (baseId <= 0) return 0;
  const { core } = ensureCore(player, config);
  let best = 0;
  for (const h of core.heroes?.list || []) {
    if (asInt(h.b2a3se_id, 0) === baseId) best = Math.max(best, asInt(h.s2t3ar, 0));
  }
  return best;
}

function ensureUpStarBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "upStar");
  const sec = nowSec(ctx);
  const b = ensureObj(root, String(actId), () => ({
    baseId: 0,
    endSec: sec + DEFAULT_DURATION_SEC,
    claimedNormal: [],
    boughtPay: [],
  }));
  ensureArr(b, "claimedNormal");
  ensureArr(b, "boughtPay");
  if (asInt(b.endSec, 0) <= 0) b.endSec = sec + DEFAULT_DURATION_SEC;
  return b;
}

// -----------------------------------------------------------------------------
// 6. 七日庆典（23427 / 23428 / 23429 / 23438）
// -----------------------------------------------------------------------------
function defaultSevenDayDefs(actId) {
  return {
    tasks: [
      { id: 1, name: "每日登录", showDay: 1, link: 0, group: 1, type: 1, condType: 1, subtype: 0, maxCnt: 1, limit: 1, chargeId: 0, cost: 0, goods: [{ id: 1, num: 100 }, { id: 20210100, num: 1 }] },
      { id: 2, name: "等级达到5级", showDay: 1, link: 0, group: 1, type: 2, condType: 2, subtype: 0, maxCnt: 5, limit: 1, chargeId: 0, cost: 0, goods: [{ id: 1, num: 150 }, { id: 2, num: 20000 }] },
      { id: 3, name: "七日超值礼包", showDay: 1, link: 0, group: 1, type: 3, condType: 0, subtype: 0, maxCnt: 1, limit: 1, chargeId: 0, cost: 200, goods: [{ id: 20210100, num: 3 }, { id: 20110101, num: 200 }] },
      { id: 4, name: "拥有2名英雄", showDay: 2, link: 0, group: 1, type: 2, condType: 3, subtype: 0, maxCnt: 2, limit: 1, chargeId: 0, cost: 0, goods: [{ id: 1, num: 200 }, { id: 20210200, num: 1 }] },
      { id: 5, name: "进阶限时折扣", showDay: 2, link: 0, group: 1, type: 3, condType: 0, subtype: 0, maxCnt: 1, limit: 1, chargeId: 0, cost: 500, goods: [{ id: 20210200, num: 3 }] },
    ],
    targets: [
      { id: 101, group: 1, needVal: 1, goods: [{ id: 1, num: 100 }] },
      { id: 102, group: 1, needVal: 3, goods: [{ id: 20210100, num: 5 }] },
    ],
    actId,
  };
}

function buildSevenDaySnapshot(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "sevenDay");
  const sec = nowSec(ctx);
  const b = ensureObj(root, String(actId), () => ({
    startSec: sec - 60,
    endSec: sec + DEFAULT_DURATION_SEC,
    claimedTasks: [],
    boughtGifts: {},
    claimedTargets: [],
  }));
  ensureArr(b, "claimedTasks");
  ensureArr(b, "claimedTargets");
  const boughtGifts = ensureObj(b, "boughtGifts");
  const defs = defaultSevenDayDefs(actId);
  const { core } = ensureCore(ctx.player, ctx.config);
  const heroCnt = (core.heroes?.list || []).length;
  const lv = Math.max(1, asInt(ctx.player?.level, 1));

  const list = defs.tasks.map((t) => {
    let nowCnt = 1;
    if (t.condType === 2) nowCnt = lv;
    else if (t.condType === 3) nowCnt = heroCnt;
    const count = t.type === 3 ? asInt(boughtGifts[String(t.id)], 0) : (b.claimedTasks.includes(t.id) ? 1 : 0);
    // 状态按客户端 bc1p23427r / bc1eZESvZDayFSts: 0 未达成, 1 可领取/可购买, 2 已完成
    let statue = 0;
    if (t.type === 3) statue = count >= t.limit ? 2 : 1;
    else if (b.claimedTasks.includes(t.id)) statue = 2;
    else if (nowCnt >= t.maxCnt) statue = 1;
    return {
      g2i3ft_id: t.id,
      n2a3me: t.name,
      s2h3ow_day: t.showDay,
      l2i3nk: t.link,
      g2r3oup: t.group,
      t2y3pe: t.type,
      c2o3nd_type: t.condType,
      s2u3btype: t.subtype,
      n2o3w_cnt: nowCnt,
      m2a3x_cnt: t.maxCnt,
      s2t3atue: statue,
      l2i3mit: t.limit,
      c2h3arge_id: t.chargeId,
      c2o3st: t.cost,
      s2h3ow_price: t.cost > 0 ? [{ p2r3ice_type: "1", p2r3ice: t.cost }] : [],
      g2o3ods: toBaseNumPairs(t.goods),
      c2o3unt: count,
    };
  });

  const doneCount = b.claimedTasks.length + Object.values(boughtGifts).reduce((s, n) => s + asInt(n, 0), 0);
  const targetList = [{
    g2r3oup: 1,
    v2a3l: doneCount,
    m2a3x_val: defs.targets[defs.targets.length - 1].needVal,
    s2h3ow_time: b.startSec,
    s2t3art_time: b.startSec,
    e2n3d_time: b.endSec,
    s2h3ow_icon: 1,
    t2a3rget_gift_list: defs.targets.map((tg) => ({
      t2a3rget_gift_id: tg.id,
      s2t3atue: b.claimedTargets.includes(tg.id) ? 2 : (doneCount >= tg.needVal ? 1 : 0),
      n2e3ed_val: tg.needVal,
      g2o3ods: toBaseNumPairs(tg.goods),
    })),
  }];

  return { b, defs, list, targetList };
}

// -----------------------------------------------------------------------------
// 7. 战令活动（yy_hero_token_cfg / yy_fantasy_hero_cfg）：23430 / 23431 / 23433
// -----------------------------------------------------------------------------
function getActOrderConfig(config, actId) {
  const tokenCfg = readConfig(config, "yy_hero_token_cfg") || {};
  const metaMap = tokenCfg["3"] || {};
  const meta = metaMap[String(actId)] || metaMap[String(DEFAULT_ACT_IDS.actOrder)] || Object.values(metaMap)[0] || {};
  const targetActId = asInt(meta.a2c3tivity_id, DEFAULT_ACT_IDS.actOrder);
  const tiersMap = tokenCfg["2"] || {};
  const tiers = Object.values(tiersMap)
    .filter((r) => r && asInt(r.a2c3tivity_id, 0) === targetActId)
    .map((r) => ({
      id: asInt(r.i2d, 0),
      lev: asInt(r.l2e3v, asInt(r.v2a3lue, 100)),
      show: asInt(r.s2h3ow, 0),
      stage: asInt(r.s2t3age, 1),
      freeGoods: parseGoodsStr(r.f2r3ee_awards),
      payGoods: parseTripletGoods(r.a2w3ards),
    }))
    .sort((a, b) => a.id - b.id);
  return {
    targetActId,
    charge: asInt(meta.c2h3arge, 106201),
    chargeExp: asInt(meta.e2x3p, 0),
    buyCost: Math.max(1, asInt(meta.c2o3st, 100)),
    buyExp: Math.max(1, asInt(meta.b2u3y_exp, 10)),
    link: asInt(meta.l2i3nk, 3301),
    tiers: tiers.length > 0 ? tiers : [
      { id: 1, lev: 100, show: 1, stage: 1, freeGoods: [{ id: 20210600, num: 1 }], payGoods: [{ id: 20210600, num: 5, state: 1 }] },
    ],
  };
}

function ensureOrderBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "actOrder");
  const b = ensureObj(root, String(actId), () => ({
    exp: 100,
    bought: 0,
    claimedNormal: [],
    claimedCharge: [],
  }));
  ensureArr(b, "claimedNormal");
  ensureArr(b, "claimedCharge");
  return b;
}

// -----------------------------------------------------------------------------
// 8. 通用任务（y4y5_national_task_cfg）：23440 / 23441 / 23442
// -----------------------------------------------------------------------------
function getCommonTasks(config, actId) {
  const tbl = readConfig(config, "y4y5_national_task_cfg")?.["1"] || {};
  const all = Object.values(tbl).filter((r) => r && asInt(r.i2d, 0) > 0);
  const matched = all.filter((r) => asInt(r.a2c3tivity_id, 0) === actId);
  const rows = matched.length > 0 ? matched : all;
  return rows.map((r) => ({
    id: asInt(r.i2d, 0),
    desc: String(r.d2e3sc || ""),
    group: asInt(r.t2y3pe, 1),
    type: asInt(r.t2a3sk_type, 1),
    reset: asInt(r.r2e3set, 1),
    count: Math.max(1, asInt(r.c2o3unt, 1)),
    award: parseGoodsStr(r.a2w3ard),
    link: asInt(r.l2i3nk, 0),
  })).sort((a, b) => a.id - b.id);
}

function buildNationalTaskList(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "nationalTask");
  const b = ensureObj(root, String(actId));
  const day = todayKey(nowMs(ctx));
  if (b.day !== day) {
    b.day = day;
    b.dailyProgress = { "1": 1 };
    b.dailyClaimed = {};
  }
  const dp = ensureObj(b, "dailyProgress");
  if (asInt(dp["1"], 0) < 1) dp["1"] = 1; // 每日登录
  const tp = ensureObj(b, "totalProgress");
  if (asInt(tp["1"], 0) < 1) tp["1"] = 1;
  const dc = ensureObj(b, "dailyClaimed");
  const tc = ensureObj(b, "totalClaimed");
  const tasks = getCommonTasks(ctx.config, actId);
  const rows = tasks.map((t) => {
    const rawProg = t.reset === 1 ? asInt(dp[String(t.type)], 0) : asInt(tp[String(t.type)], 0);
    const prog = Math.min(t.count, rawProg);
    const claimed = t.reset === 1 ? !!dc[String(t.id)] : !!tc[String(t.id)];
    return {
      def: t,
      prog,
      claimed,
      status: claimed ? 2 : (prog >= t.count ? 1 : 0),
    };
  });
  return { b, dc, tc, rows };
}

// -----------------------------------------------------------------------------
// 9. 单日签到（y4y5_national_single_cfg）：23445 / 23446
// -----------------------------------------------------------------------------
function getGaSignConfig(config, actId) {
  const tbl = readConfig(config, "y4y5_national_single_cfg")?.["1"] || {};
  const all = Object.values(tbl).filter((r) => r && asInt(r.d2a3y, 0) > 0);
  const matched = all.filter((r) => asInt(r.a2c3tivity_id, 0) === actId);
  const rows = matched.length > 0 ? matched : all.filter((r) => asInt(r.a2c3tivity_id, 0) === DEFAULT_ACT_IDS.gaSign);
  return (rows.length > 0 ? rows : all)
    .map((r) => ({ day: asInt(r.d2a3y, 1), items: parseGoodsStr(r.g2a3in) }))
    .sort((a, b) => a.day - b.day);
}

function ensureGaSignBucket(ctx, actId, totalDays) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "gaSign");
  const dayStr = todayKey(nowMs(ctx));
  const b = ensureObj(root, String(actId), () => ({
    startDay: dayStr,
    lastLoginDay: dayStr,
    curDay: 1,
    claimed: [],
  }));
  ensureArr(b, "claimed");
  if (b.lastLoginDay !== dayStr) {
    b.lastLoginDay = dayStr;
    b.curDay = clampInt(asInt(b.curDay, 1) + 1, 1, Math.max(1, totalDays));
  }
  b.curDay = clampInt(asInt(b.curDay, 1), 1, Math.max(1, totalDays));
  return b;
}

function computeDoneMask(claimed) {
  let mask = 0;
  for (const d of claimed) {
    if (d >= 1 && d <= 30) mask |= (1 << (d - 1));
  }
  return mask;
}

// -----------------------------------------------------------------------------
// 10. 神灵/心愿招募（yy_pub_cfg）：23447 / 23448 / 23449 / 23460
// -----------------------------------------------------------------------------
const PUB_RECRUIT_ITEM_ID = 20210600;

function ensurePubBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "pubRecruit");
  const pool = pickFiveStarHeroIds(ctx.config, 6);
  const b = ensureObj(root, String(actId), () => ({
    recordId: 1,
    heroId: pool[0],
    times: 0,
    totalDraws: 0,
    giftBought: {},
  }));
  ensureObj(b, "giftBought");
  if (!pool.includes(asInt(b.heroId, 0))) {
    b.heroId = pool[0];
    b.recordId = 1;
  }
  return { b, pool };
}

function getPubGifts(config, actId) {
  const list = getActivityGifts(config, 15, 6);
  if (list.length > 0) return list;
  return [{
    id: 15000,
    name: "每日虚空福利",
    buyLev: 1,
    limit: 1,
    chargeId: 0,
    sellPrice: 0,
    goods: [{ id: PUB_RECRUIT_ITEM_ID, num: 1 }],
  }];
}

// -----------------------------------------------------------------------------
// 11. 抓娃娃/幸运轮盘（23450 / 23451）
// -----------------------------------------------------------------------------
const CLAW_SLOTS = [
  { pos: 1, type: 1, gain: [{ id: 1, num: 100 }] },
  { pos: 2, type: 1, gain: [{ id: 2, num: 50000 }] },
  { pos: 3, type: 1, gain: [{ id: 20210100, num: 2 }] },
  { pos: 4, type: 1, gain: [{ id: 20110101, num: 300 }] },
  { pos: 5, type: 1, gain: [{ id: 20210200, num: 1 }] },
  { pos: 6, type: 1, gain: [{ id: 1, num: 200 }] },
  { pos: 7, type: 1, gain: [{ id: 20110201, num: 20 }] },
  { pos: 8, type: 2, gain: [{ id: 20210600, num: 2 }] },
];

const CLAW_COSTS = [0, 50, 100, 150, 200, 300, 400, 500];
const CLAW_OPTIONALS = [
  { id: 1, baseId: 20210600, num: 2 },
  { id: 2, baseId: 20210200, num: 5 },
  { id: 3, baseId: 1, num: 800 },
];

function ensureClawBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "claw");
  const b = ensureObj(root, String(actId), () => ({ posList: [], optional: 0 }));
  ensureArr(b, "posList");
  return b;
}

function nextClawCost(drawnLen) {
  const idx = Math.min(drawnLen, CLAW_COSTS.length - 1);
  return { lossId: 1, lossNum: CLAW_COSTS[idx] };
}

// -----------------------------------------------------------------------------
// 12. 幻境/七日英雄链（yy_seven_hero_cfg）：23458 / 23461
// -----------------------------------------------------------------------------
function getSevenHeroRows(config, actId) {
  const tbl = readConfig(config, "yy_seven_hero_cfg")?.["2"] || {};
  const all = Object.values(tbl).filter((r) => r && asInt(r.i2d, 0) > 0);
  const matched = all.filter((r) => asInt(r.a2c3t_id, 0) === actId);
  const rows = matched.length > 0 ? matched : all.filter((r) => asInt(r.a2c3t_id, 0) === DEFAULT_ACT_IDS.sevenHero);
  const chosen = rows.length > 0 ? rows : all;
  return chosen.map((r) => ({
    id: asInt(r.i2d, 1),
    day: asInt(r.d2a3y, 1),
    chargeId: asInt(r.c2h3arge, 0),
    reward: parseGoodsStr(r.r2e3ward),
    baseId: asInt(r.i2t3em_id, 2105010),
    icon: asInt(r.i2c3on, 0),
  })).sort((a, b) => a.id - b.id);
}

// -----------------------------------------------------------------------------
// 13. 翻格子寻宝（23463 / 23464 / 23465 / 23466 / 23488）
// -----------------------------------------------------------------------------
const DIG_MAX_GRID = 16;
const DIG_COST_ITEM = { id: 20210100, num: 1 };
const DIG_REWARD_POOL = [
  { id: 1, num: 50 },
  { id: 2, num: 20000 },
  { id: 20110101, num: 100 },
  { id: 20110201, num: 5 },
  { id: 20210100, num: 1 },
];
const DIG_TARGETS = [
  {
    id: 1,
    name: "通关第1层",
    limit: 1,
    select: [[{ id: 20210200, num: 2 }, { id: 1, num: 300 }]],
    fix: [{ id: 2, num: 50000 }],
  },
  {
    id: 2,
    name: "通关第3层",
    limit: 3,
    select: [[{ id: 20210600, num: 2 }, { id: 1, num: 600 }]],
    fix: [{ id: 2, num: 100000 }],
  },
];

function ensureDigBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "dig");
  const b = ensureObj(root, String(actId), () => ({
    cell: 1,
    times: 0,
    opened: {},
    keyPos: ((1 * 5) % DIG_MAX_GRID) + 1,
    selected: {},
    done: [],
  }));
  ensureObj(b, "opened");
  ensureObj(b, "selected");
  ensureArr(b, "done");
  if (asInt(b.cell, 0) < 1) b.cell = 1;
  if (asInt(b.keyPos, 0) < 1 || asInt(b.keyPos, 0) > DIG_MAX_GRID) {
    b.keyPos = ((b.cell * 5) % DIG_MAX_GRID) + 1;
  }
  return b;
}

function rollDigReward(b, pos) {
  if (pos === b.keyPos) return { id: 1, num: 100, isKey: true };
  const idx = (b.cell * 7 + pos * 3 + asInt(b.times, 0)) % DIG_REWARD_POOL.length;
  return { ...DIG_REWARD_POOL[idx], isKey: false };
}

function formatDigTargets(b) {
  return DIG_TARGETS.map((t) => {
    const sel = Array.isArray(b.selected[String(t.id)]) ? b.selected[String(t.id)] : [];
    return {
      i2d: t.id,
      n2a3me: t.name,
      l2i3mit: t.limit,
      s2e3lect: t.select.map((pool) => ({ p2o3ol: toItemNumPairs(pool) })),
      s2e3lect_reward: toItemNumPairs(sel),
      f2i3x_reward: toItemNumPairs(t.fix),
      i2s3_done: b.done.includes(t.id) ? 1 : 0,
    };
  });
}

// -----------------------------------------------------------------------------
// 14. 幸运祈愿（y4y5_luck_wish_cfg）：23469 / 23470 / 23471
// -----------------------------------------------------------------------------
function getLuckWishConfig(config, actId) {
  const tbl = readConfig(config, "y4y5_luck_wish_cfg") || {};
  const c2 = tbl["2"] || {};
  const c3 = tbl["3"] || {};
  const cfg = c2[String(actId)] || c2[String(DEFAULT_ACT_IDS.luckWish)] || Object.values(c2)[0] || {};
  const poolId = asInt(cfg.p2o3ol_id, 101);
  const pool = Object.values(c3)
    .filter((r) => r && asInt(r.p2o3ol_id, 0) === poolId)
    .map((r) => ({ pos: asInt(r.p2o3s, 1), award: parseGoodsStr(r.a2w3ard) }))
    .sort((a, b) => a.pos - b.pos);
  return {
    poolId,
    money: asInt(cfg.m2o3ney, 120),
    wishLimit: Math.max(1, asInt(cfg.w2i3sh_limit, 1)),
    grandAward: parseGoodsStr(cfg.a2w3ard),
    pool: pool.length > 0 ? pool : [{ pos: 1, award: [{ id: 1, num: 100 }] }],
  };
}

function ensureLuckWishBucket(ctx, actId, wishLimit) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "luckWish");
  const day = todayKey(nowMs(ctx));
  const b = ensureObj(root, String(actId), () => ({
    day,
    wishTimes: wishLimit,
    exWishTimes: 0,
    exWishTimesMax: 5,
    todayWish: 0,
    todayCharge: 0,
    getReward: 0,
    gotList: [],
  }));
  ensureArr(b, "gotList");
  if (b.day !== day) {
    b.day = day;
    b.todayWish = 0;
    b.todayCharge = 0;
    b.wishTimes = Math.max(asInt(b.wishTimes, 0), wishLimit);
  }
  const liveCharge = chargeGoldOf(ctx.player);
  if (liveCharge > asInt(b.todayCharge, 0)) b.todayCharge = liveCharge;
  return b;
}

// -----------------------------------------------------------------------------
// 15. 猜灯谜（y4y5_national_guess_cfg）：23474 / 23475 / 23476
// -----------------------------------------------------------------------------
function getGuessConfig(config, actId) {
  const tbl = readConfig(config, "y4y5_national_guess_cfg") || {};
  const s1 = Object.values(tbl["1"] || {}).filter((r) => r && asInt(r.o2r3d, 0) > 0);
  const s2 = Object.values(tbl["2"] || {}).filter((r) => r && asInt(r.n2u3m, 0) > 0);
  const riddlesRaw = s1.filter((r) => asInt(r.a2c3t_id, 0) === actId);
  const accRaw = s2.filter((r) => asInt(r.a2c3t_id, 0) === actId);
  const riddles = (riddlesRaw.length > 0 ? riddlesRaw : s1.filter((r) => asInt(r.a2c3t_id, 0) === DEFAULT_ACT_IDS.guess))
    .map((r) => ({ ord: asInt(r.o2r3d, 1), answer: String(r.a2n3swer || "").trim(), gain: parseGoodsStr(r.g2a3in) }))
    .sort((a, b) => a.ord - b.ord);
  const milestones = (accRaw.length > 0 ? accRaw : s2.filter((r) => asInt(r.a2c3t_id, 0) === DEFAULT_ACT_IDS.guess))
    .map((r) => ({ num: asInt(r.n2u3m, 1), gain: parseGoodsStr(r.g2a3in) }))
    .sort((a, b) => a.num - b.num);
  return { riddles, milestones };
}

function ensureGuessBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "guess");
  const b = ensureObj(root, String(actId), () => ({ answered: [], accClaimed: [] }));
  ensureArr(b, "answered");
  ensureArr(b, "accClaimed");
  return b;
}

// -----------------------------------------------------------------------------
// 16. 节日商店（y4y5_national_shop_cfg）：23477 / 23478
// -----------------------------------------------------------------------------
function getNationalShopRows(config, actId) {
  const s1 = readConfig(config, "y4y5_national_shop_cfg")?.["1"] || {};
  const all = Object.values(s1).filter((r) => r && asInt(r.i2d, 0) > 0);
  const matched = all.filter((r) => asInt(r.a2c3t_id, 0) === actId);
  const rows = matched.length > 0 ? matched : all.filter((r) => asInt(r.a2c3t_id, 0) === DEFAULT_ACT_IDS.nationalShop);
  return rows.map((r) => ({
    id: asInt(r.i2d, 0),
    loss: parseGoodsStr(r.l2o3ss),
    gain: parseGoodsStr(r.g2a3in),
    limit: asInt(r.l2i3mit, 0),
    resetType: asInt(r.r2e3set_type, 2),
  }));
}

function ensureNationalShopBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "nationalShop");
  const b = ensureObj(root, String(actId), () => ({ day: todayKey(nowMs(ctx)), counts: {}, dailyCounts: {} }));
  const day = todayKey(nowMs(ctx));
  if (b.day !== day) {
    b.day = day;
    b.dailyCounts = {};
  }
  ensureObj(b, "counts");
  ensureObj(b, "dailyCounts");
  return b;
}

// -----------------------------------------------------------------------------
// 17. 节日招募转盘 & 排行（23479 / 23480 / 23484 / 23485）
// -----------------------------------------------------------------------------
const EN_RECRUIT_ITEM_LOSS = { id: 20211100, num: 1 };
const EN_RECRUIT_GOLD_LOSS = { id: 1, num: 100 };
const EN_RECRUIT_MAX_GOLD_TIMES = 50;
const EN_RECRUIT_POOL = [
  { id: 1, num: 60, lev: 1, pos: 1 },
  { id: 2, num: 50000, lev: 1, pos: 2 },
  { id: 20110101, num: 200, lev: 1, pos: 3 },
  { id: 20110201, num: 10, lev: 2, pos: 4 },
  { id: 20210100, num: 1, lev: 2, pos: 5 },
  { id: 20210200, num: 1, lev: 3, pos: 6 },
  { id: 1, num: 150, lev: 2, pos: 7 },
  { id: 2, num: 100000, lev: 2, pos: 8 },
  { id: 20110104, num: 2, lev: 2, pos: 9 },
  { id: 20210600, num: 1, lev: 3, pos: 10 },
  { id: 20110101, num: 500, lev: 2, pos: 11 },
  { id: 1, num: 300, lev: 3, pos: 12 },
];
const EN_RECRUIT_MILESTONES = [
  { times: 10, gain: [{ id: 20210100, num: 3 }] },
  { times: 30, gain: [{ id: 20210200, num: 2 }] },
  { times: 50, gain: [{ id: 20210600, num: 3 }] },
  { times: 100, gain: [{ id: 1, num: 1000 }] },
];
const EN_RECRUIT_RANK_REWARDS = [
  { min: 1, max: 1, reward: [{ id: 1, num: 3000 }, { id: 20210600, num: 10 }] },
  { min: 2, max: 3, reward: [{ id: 1, num: 2000 }, { id: 20210600, num: 6 }] },
  { min: 4, max: 10, reward: [{ id: 1, num: 1000 }, { id: 20210600, num: 3 }] },
  { min: 11, max: 50, reward: [{ id: 1, num: 500 }] },
];

function ensureEnRecruitBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "enRecruit");
  const b = ensureObj(root, String(actId), () => ({ goldTimes: 0, curTimes: 0, claimedMilestones: [] }));
  ensureArr(b, "claimedMilestones");
  return b;
}

// -----------------------------------------------------------------------------
// 18. 累充豪礼 TJjl（23486 / 23487）
// -----------------------------------------------------------------------------
const TJJL_CFG = { limitMoney: 60, limit: 10, reward: [{ id: 1, num: 100 }, { id: 20210100, num: 2 }] };

function ensureTjjlBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "tjjl");
  const b = ensureObj(root, String(actId), () => ({ money: 0, times: 0 }));
  const liveCharge = Math.max(0, chargeGoldOf(ctx.player));
  if (liveCharge > Math.max(0, asInt(b.money, 0))) b.money = liveCharge;
  if (asInt(b.money, 0) < 0) b.money = 0;
  return b;
}

function getWelfareGiveRow(config, id) {
  const wf = readConfig(config, "w4e5lfare_cfg") || {};
  for (let sec = 7; sec <= 14; sec++) {
    const tbl = wf[String(sec)];
    if (!tbl || typeof tbl !== "object") continue;
    const row = tbl[String(id)];
    if (row && typeof row === "object") {
      return {
        type: sec - 6,
        id: asInt(row.i2d, id),
        day: asInt(row.d2a3y, 1),
        chargeId: asInt(row.c2h3arge_id, 0),
        reward: parseGoodsStr(row.r2e3ward),
      };
    }
  }
  return null;
}

function getWelfareGiveSheet(config, actId) {
  const wf = readConfig(config, "w4e5lfare_cfg") || {};
  // actGiveMc / giveMc 对应 w4e5lfare_cfg[7]（直升礼包_英雄，字段与 23461 完全一致）
  const offset = asInt(actId, 0) - DEFAULT_ACT_IDS.giveMc;
  const sheetKey = offset >= 0 && offset <= 7 && wf[String(7 + offset)] ? String(7 + offset) : "7";
  const tbl = wf[sheetKey] || wf["7"] || {};
  return Object.values(tbl)
    .filter((r) => r && asInt(r.i2d, 0) > 0)
    .map((r) => ({
      id: asInt(r.i2d, 0),
      day: Math.max(1, asInt(r.d2a3y, 1)),
      chargeId: asInt(r.c2h3arge_id, 0),
      reward: parseGoodsStr(r.r2e3ward),
      baseId: asInt(r.p2r3eview, 0),
      star: asInt(r.s2t3ar, 5),
      color: asInt(r.c2o3lor, 5),
      replay: asInt(r.r2e3play, 0),
      preview: asInt(r.p2r3eview, 0),
    }))
    .sort((a, b) => (a.day - b.day) || (a.id - b.id));
}

function buildLevGiftReply(protocol, actId, pClaimed, gMap, lv) {
  return fillReply(protocol, 23436, {
    a2c3tivity_id: actId,
    l2i3st: LEV_GIFT_DEFS.map((d) => ({
      g2i3ft_id: d.id,
      l2i3mit_level: d.level,
      n2o3w_num: asInt(gMap[String(d.id)], 0),
      m2a3x_num: d.max,
      n2a3me: d.name,
      s2t3atue: pClaimed.includes(d.id) ? 2 : (lv >= d.level ? 1 : 0),
      g2o3ods: toBaseNumPairs(d.goods),
    })),
  });
}

// -----------------------------------------------------------------------------
// 活动列表组装（23401）
// type 严格对齐客户端 bc1eHdTp，entrance 严格对齐 bc1cnzchdEvt（101=限时活动，9001=节日聚合）
// -----------------------------------------------------------------------------
function buildActivityCatalog(ctx) {
  const sec = nowSec(ctx);
  const start = sec - DAY_SEC;
  const end = sec + DEFAULT_DURATION_SEC;
  const st = getState(ctx.player);
  const entries = [
    { id: DEFAULT_ACT_IDS.upStar, name: "升星狂欢", entrance: 101, type: 2, sort: 10, redDot: 0 },
    { id: DEFAULT_ACT_IDS.tax, name: "征税冲榜", entrance: 101, type: 3, sort: 20, redDot: 0 },
    { id: DEFAULT_ACT_IDS.timeExchange, name: "限时兑换", entrance: 101, type: 4, sort: 30, redDot: 0 },
    { id: DEFAULT_ACT_IDS.newSerGift, name: "新服豪礼", entrance: 101, type: 5, sort: 40, redDot: 1 },
    { id: DEFAULT_ACT_IDS.limitBuy, name: "限时礼包", entrance: 101, type: 6, sort: 50, redDot: 1 },
    { id: DEFAULT_ACT_IDS.sevenDay, name: "七日庆典", entrance: 101, type: 8, sort: 60, redDot: 1 },
    { id: DEFAULT_ACT_IDS.actOrder, name: "英雄战令", entrance: 101, type: 9, sort: 70, redDot: asInt(st.actOrder?.[String(DEFAULT_ACT_IDS.actOrder)]?.exp, 100) >= 100 ? 1 : 0 },
    { id: DEFAULT_ACT_IDS.newSerAct, name: "开服狂欢", entrance: 101, type: 10, sort: 75, redDot: 1 },
    { id: DEFAULT_ACT_IDS.levGift, name: "等级礼包", entrance: 101, type: 11, sort: 80, redDot: 0 },
    { id: DEFAULT_ACT_IDS.comTask + 1, name: "活动任务", entrance: 9001, type: 12, sort: 90, redDot: 1 },
    { id: DEFAULT_ACT_IDS.rcgRank, name: "充值排行", entrance: 101, type: 13, sort: 100, redDot: 0 },
    { id: DEFAULT_ACT_IDS.gaSign, name: "节日签到", entrance: 9001, type: 14, sort: 110, redDot: 1 },
    { id: DEFAULT_ACT_IDS.pubRecruit, name: "心愿招募", entrance: 101, type: 15, sort: 120, redDot: 0 },
    { id: DEFAULT_ACT_IDS.claw, name: "幸运抓取", entrance: 101, type: 16, sort: 130, redDot: 0 },
    { id: DEFAULT_ACT_IDS.sevenHero, name: "七日英雄", entrance: 101, type: 18, sort: 140, redDot: 0 },
    { id: DEFAULT_ACT_IDS.actGiveMc, name: "送豪杰", entrance: 101, type: 19, sort: 145, redDot: 0 },
    { id: DEFAULT_ACT_IDS.dig, name: "秘境寻宝", entrance: 101, type: 20, sort: 150, redDot: 0 },
    { id: DEFAULT_ACT_IDS.luckWish, name: "幸运祈愿", entrance: 9001, type: 21, sort: 160, redDot: 1 },
    { id: DEFAULT_ACT_IDS.guess, name: "灯谜竞猜", entrance: 9001, type: 23, sort: 170, redDot: 1 },
    { id: DEFAULT_ACT_IDS.enRecruit, name: "庆典招募", entrance: 9001, type: 24, sort: 180, redDot: 0 },
    { id: DEFAULT_ACT_IDS.nationalShop, name: "节日商店", entrance: 9001, type: 25, sort: 190, redDot: 0 },
    { id: DEFAULT_ACT_IDS.comTask, name: "节日任务", entrance: 9001, type: 26, sort: 195, redDot: 1 },
    { id: DEFAULT_ACT_IDS.tjjl, name: "累计福利", entrance: 101, type: 27, sort: 200, redDot: 0 },
  ];
  return entries.map((e) => ({
    a2c3tivity_id: e.id,
    n2a3me: e.name,
    s2t3art_sec: start,
    e2n3d_sec: end,
    s2h3ow_sec: start,
    c2l3ose_sec: end + DAY_SEC,
    s2t3atus: 1,
    r2e3d_dot: e.redDot,
    e2n3trance: e.entrance,
    p2a3th: String(e.id),
    i2c3on_id: String(e.type),
    t2y3pe: e.type,
    s2o3rt: e.sort,
    a2r3g_json: "{}",
  }));
}
globalThis.__xkBuildActivityCatalog = buildActivityCatalog;

// =============================================================================
// 注册入口（65 个协议）
// =============================================================================
export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol;
    if (!protocol) throw new Error("act-core-a requires deps.protocol");

    const defs = [
      // --- 账号返利 ---
      {
        id: 11130,
        status: "implemented",
        note: "账号返利信息（acc_rebate_cfg）",
        fn: async (ctx) => {
          const { rb, cfg } = ensureRebateState(ctx);
          const list = cfg.tiers.map((t) => ({
            gift_id: t.id,
            free_statue: tierStatus(asInt(rb.hisAccVal, 0), t.freeValue, rb.claimedNormal, t.id),
            statue: tierStatus(asInt(rb.accVal, 0), t.value, rb.claimedCharge, t.id),
          }));
          savePlayer(ctx);
          return fillReply(protocol, 11130, {
            his_acc_val: rb.hisAccVal,
            acc_val: rb.accVal,
            lev: clampInt(ctx.player?.level, 1, 9999),
            list,
            open_status: rb.openStatus,
            end_sec: rb.endSec,
          });
        },
      },
      {
        id: 11131,
        status: "implemented",
        note: "领取账号返利档位奖励",
        fn: async (ctx) => {
          const { rb, cfg } = ensureRebateState(ctx);
          const tierMap = new Map(cfg.tiers.map((t) => [t.id, t]));
          const reqNormal = Array.isArray(ctx.data?.normal) ? ctx.data.normal : [];
          const reqCharge = Array.isArray(ctx.data?.charge) ? ctx.data.charge : [];
          let totalReward = 0;
          const gotNormal = [];
          const gotCharge = [];

          const calcBase = Math.min(asInt(rb.hisAccVal, 0), cfg.maxVal);
          for (const row of reqNormal) {
            const id = asInt(row?.id, 0);
            const t = tierMap.get(id);
            if (!t || rb.claimedNormal.includes(id) || gotNormal.includes(id)) continue;
            if (asInt(rb.hisAccVal, 0) < t.freeValue) continue;
            gotNormal.push(id);
            totalReward += Math.max(1, Math.ceil((calcBase * t.freePer) / 10000));
          }
          for (const row of reqCharge) {
            const id = asInt(row?.id, 0);
            const t = tierMap.get(id);
            if (!t || rb.claimedCharge.includes(id) || gotCharge.includes(id)) continue;
            if (asInt(rb.accVal, 0) < t.value) continue;
            gotCharge.push(id);
            totalReward += Math.max(1, Math.ceil((calcBase * t.nextPer) / 10000));
          }
          if (gotNormal.length === 0 && gotCharge.length === 0) {
            return fillReply(protocol, 11131, { code: 0, msg: "无可领取的返利奖励" });
          }
          rb.claimedNormal.push(...gotNormal);
          rb.claimedCharge.push(...gotCharge);
          if (totalReward > 0) grantItems(ctx, [{ id: cfg.itemId, num: totalReward }]);
          savePlayer(ctx);
          return fillReply(protocol, 11131, { code: 1, msg: "ok" });
        },
      },
      {
        id: 11132,
        status: "implemented",
        note: "激活/绑定账号返利期次",
        fn: async (ctx) => {
          const { rb, cfg } = ensureRebateState(ctx);
          if (rb.bound) {
            return fillReply(protocol, 11132, { code: 0, msg: "已绑定过返利期次" });
          }
          rb.bound = 1;
          rb.openStatus = 1;
          rb.endSec = nowSec(ctx) + cfg.durationDays * DAY_SEC;
          savePlayer(ctx);
          return fillReply(protocol, 11132, { code: 1, msg: "ok" });
        },
      },

      // --- 英雄转换 ---
      {
        id: 12085,
        status: "implemented",
        note: "英雄置换（真实替换 hero.b2a3se_id 并重算属性/战力）",
        fn: async (ctx) => {
          const actId = asInt(ctx.data?.i2d, 0);
          const heroId = asInt(ctx.data?.h2e3ro_id, 0);
          const targetBaseId = asInt(ctx.data?.t2a3rget_base_id, 0);
          if (heroId <= 0 || targetBaseId <= 0) return failCode(protocol, 12085, "无效英雄参数", { i2d: actId });
          const targetCfg = readConfig(ctx.config, "h4e5ro_cfg")?.["2"]?.[String(targetBaseId)];
          if (!targetCfg) return failCode(protocol, 12085, "目标英雄不存在", { i2d: actId });
          const { core } = ensureCore(ctx.player, ctx.config);
          const hero = (core.heroes?.list || []).find((h) => asInt(h.i2d, 0) === heroId);
          if (!hero) return failCode(protocol, 12085, "源英雄不存在", { i2d: actId });
          if (asInt(hero.l2o3ck, 0) === 1) return failCode(protocol, 12085, "英雄已锁定，无法置换", { i2d: actId });
          if (asInt(hero.b2a3se_id, 0) === targetBaseId) {
            return failCode(protocol, 12085, "目标与源英雄相同", { i2d: actId });
          }
          const st = getState(ctx.player);
          const conv = ensureObj(st, "heroConvert", () => ({ leftCount: 5, history: [] }));
          if (asInt(conv.leftCount, 0) <= 0) {
            return failCode(protocol, 12085, "置换次数不足", { i2d: actId });
          }
          const prevBase = hero.b2a3se_id;
          hero.b2a3se_id = targetBaseId;
          hero.c2o3lor = asInt(targetCfg.i2n3it_color, hero.c2o3lor);
          hero.c2a3reer = asInt(targetCfg.c2a3reer, hero.c2a3reer);
          hero.r2e3alm = asInt(targetCfg.r2e3alm, hero.r2e3alm);
          hero.s2t3ar = Math.min(asInt(hero.s2t3ar, 1), heroMaxStar(hero, ctx.config));
          if (targetCfg.a2t3tr && typeof targetCfg.a2t3tr === "object") {
            hero.a2t3tr_list = Object.entries(targetCfg.a2t3tr).map(([k, v]) => ({
              k2e3y: asInt(k, 0),
              v2a3lue: asInt(v, 0),
            }));
          }
          hero.f2c = heroPower(hero, ctx.config);
          conv.leftCount = asInt(conv.leftCount, 0) - 1;
          ensureArr(conv, "history").push({ heroId, from: prevBase, to: targetBaseId, at: nowSec(ctx) });
          savePlayer(ctx);
          return okCode(protocol, 12085, {
            i2d: actId,
            t2a3rget_base_id: targetBaseId,
            s2t3ar: hero.s2t3ar,
            l2e3v: hero.l2e3vel,
          });
        },
      },

      // --- 合服/七日福利领取 ---
      {
        id: 22210,
        status: "partial",
        note: "七日/合服福利领取（接入 w4e5lfare_cfg[7..14] 真实奖励与 t2y3pe，并同步 actGiveMc；22209/22211-22217 预取与充值解锁由 economy/welfare-p2 管理）",
        fn: async (ctx) => {
          const id = asInt(ctx.data?.i2d ?? ctx.data?.d2a3y, 0);
          const row = getWelfareGiveRow(ctx.config, id);
          if (!row) return failCode(protocol, 22210, "福利档位不存在", { i2d: id, t2y3pe: 1 });
          const st = getState(ctx.player);
          const sa = ensureObj(st, "sevenAct", () => ({ claimedDays: [] }));
          ensureArr(sa, "claimedDays");
          if (sa.claimedDays.includes(id)) return failCode(protocol, 22210, "该档奖励已领取", { i2d: id, t2y3pe: row.type });
          sa.claimedDays.push(id);
          if (row.type === 1) {
            const gm = ensureArr(ensureObj(ensureObj(st, "actGiveMc"), String(DEFAULT_ACT_IDS.actGiveMc), () => ({ claimed: [] })), "claimed");
            if (!gm.includes(id)) gm.push(id);
          }
          const rewards = row.reward.length > 0 ? row.reward : [{ id: 1, num: 100 }, { id: 2, num: 10000 }];
          grantItems(ctx, rewards);
          savePlayer(ctx);
          return okCode(protocol, 22210, { i2d: id, t2y3pe: row.type });
        },
      },

      // --- 一次性福利礼包（o4n5ce_gift_cfg） ---
      {
        id: 23149,
        status: "implemented",
        note: "领取一次性福利礼包（o4n5ce_gift_cfg）",
        fn: async (ctx) => {
          const id = asInt(ctx.data?.i2d, 0);
          const cfg = readConfig(ctx.config, "o4n5ce_gift_cfg")?.["1"]?.[String(id)];
          if (!cfg) return failCode(protocol, 23149, "奖励配置不存在", { i2d: id });
          const st = getState(ctx.player);
          const og = ensureObj(st, "onceGift", () => ({ claimed: [] }));
          ensureArr(og, "claimed");
          if (og.claimed.includes(id)) return failCode(protocol, 23149, "已领取过该奖励", { i2d: id });
          og.claimed.push(id);
          const rewards = parseGoodsStr(cfg.g2a3in);
          if (rewards.length > 0) grantItems(ctx, rewards);
          savePlayer(ctx);
          return okCode(protocol, 23149, { i2d: id });
        },
      },

      // --- 活动列表与通用排行 ---
      {
        id: 23401,
        status: "implemented",
        note: "运营活动目录列表（动态红点 + 合法 a2r3g_json）",
        fn: async (ctx) => fillReply(protocol, 23401, { a2c3tivity_list: buildActivityCatalog(ctx) }),
      },
      {
        id: 23409,
        status: "implemented",
        note: "通用活动排行榜（actCoreADb 跨玩家持久）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.tax);
          const st = getState(ctx.player);
          const { acc, db } = getGlobal(ctx.store);
          const ranks = ensureObj(db, "ranks");
          const board = ensureObj(ranks, String(actId));
          const selfVal = actId === DEFAULT_ACT_IDS.tax
            ? asInt(st.tax?.[String(actId)]?.times, 0)
            : asInt(st.rankScores?.[String(actId)], safePlayerBrief(ctx.player).fc);
          if (selfVal > 0) {
            upsertRankEntry(board, ctx.player, selfVal, nowSec(ctx));
            saveGlobalDb(ctx.store, acc);
          }
          const list = sortedRankList(board, 50);
          const selfId = safePlayerBrief(ctx.player).id;
          const selfEntry = list.find((r) => r.id === selfId);
          return fillReply(protocol, 23409, {
            a2c3tivity_id: actId,
            l2i3st: list.map((r) => ({
              i2d: r.id,
              n2a3me: r.name,
              l2e3v: r.lev,
              s2h3ow: r.show,
              o2f3ficer: r.officer,
              r2a3nk: r.rank,
              v2a3l: r.val,
            })),
            p2l3ayer_rank: selfEntry ? selfEntry.rank : 0,
            p2l3ayer_val: selfEntry ? selfEntry.val : selfVal,
          });
        },
      },

      // --- 英雄升星活动 ---
      {
        id: 23413,
        status: "partial",
        note: "升星活动查询（客户端无独立 up_star_cfg 奖励表；chargeId/价格已对齐 c4h5arge_cfg[1] type=1 自选升星，并同步 economy.recharge.purchased 到 b2u3y；l2i3mit_ids 为禁用列表）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.upStar);
          const b = ensureUpStarBucket(ctx, actId);
          const purchased = getPurchasedMap(ctx.player);
          let dirty = false;
          for (const t of UPSTAR_TIERS) {
            if (t.chargeId > 0 && asInt(purchased[String(t.chargeId)], 0) > 0 && !b.boughtPay.includes(t.id)) {
              b.boughtPay.push(t.id);
              dirty = true;
            }
          }
          const curStar = maxHeroStarOf(ctx.player, ctx.config, asInt(b.baseId, 0));
          if (dirty || !b.endSec) savePlayer(ctx);
          return fillReply(protocol, 23413, {
            a2c3tivity_id: actId,
            b2a3se_id: b.baseId,
            c2u3r_star: curStar,
            e2n3d_time: b.endSec,
            s2e3lect: b.baseId > 0 ? 1 : 0,
            l2i3st: UPSTAR_TIERS.map((t) => ({
              i2d: t.id,
              n2a3me: t.name,
              f2i3nish: b.claimedNormal.includes(t.id) ? 1 : 0,
              b2u3y: b.boughtPay.includes(t.id) ? 1 : 0,
              s2t3ar: t.star,
              m2o3ney: t.chargeId > 0 ? getChargeCny(ctx.config, t.chargeId, t.money) : t.money,
              c2h3arge_id: t.chargeId,
              n2o3rmal_award: toBaseNumPairs(t.normal),
              p2a3y_award: toBaseNumPairs(t.pay),
            })),
            l2i3mit_star: UPSTAR_LIMIT_STAR,
            l2i3mit_ids: UPSTAR_BAN_IDS.map((id) => ({ i2d: id })),
          });
        },
      },
      {
        id: 23414,
        status: "implemented",
        note: "升星活动选择目标英雄（校验禁用列表与最低星级）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.upStar);
          const baseId = asInt(ctx.data?.b2a3se_id, 0);
          const cfg = readConfig(ctx.config, "h4e5ro_cfg")?.["2"]?.[String(baseId)];
          if (!cfg) return failCode(protocol, 23414, "英雄不存在", { a2c3tivity_id: actId, b2a3se_id: baseId });
          if (UPSTAR_BAN_IDS.includes(baseId)) {
            return failCode(protocol, 23414, "该英雄不可参与升星活动", { a2c3tivity_id: actId, b2a3se_id: baseId });
          }
          const curStar = Math.max(asInt(cfg.s2t3ar_first, 0), maxHeroStarOf(ctx.player, ctx.config, baseId));
          if (curStar < UPSTAR_LIMIT_STAR) {
            return failCode(protocol, 23414, "英雄星级不满足参与条件", { a2c3tivity_id: actId, b2a3se_id: baseId });
          }
          const b = ensureUpStarBucket(ctx, actId);
          if (asInt(b.baseId, 0) > 0 && asInt(b.baseId, 0) !== baseId) {
            return failCode(protocol, 23414, "已锁定目标英雄", { a2c3tivity_id: actId, b2a3se_id: b.baseId });
          }
          b.baseId = baseId;
          savePlayer(ctx);
          return okCode(protocol, 23414, { a2c3tivity_id: actId, b2a3se_id: baseId });
        },
      },
      {
        id: 23415,
        status: "implemented",
        note: "领取升星活动免费档奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.upStar);
          const awardId = asInt(ctx.data?.a2w3ard_id, 0);
          const tier = UPSTAR_TIERS.find((t) => t.id === awardId);
          if (!tier) return failCode(protocol, 23415, "档位不存在", { a2c3tivity_id: actId, a2w3ard_id: awardId });
          const b = ensureUpStarBucket(ctx, actId);
          if (asInt(b.baseId, 0) <= 0) return failCode(protocol, 23415, "请先选择英雄", { a2c3tivity_id: actId, a2w3ard_id: awardId });
          if (b.claimedNormal.includes(awardId)) return failCode(protocol, 23415, "奖励已领取", { a2c3tivity_id: actId, a2w3ard_id: awardId });
          const curStar = maxHeroStarOf(ctx.player, ctx.config, asInt(b.baseId, 0));
          if (curStar < tier.star) return failCode(protocol, 23415, "英雄星级未达标", { a2c3tivity_id: actId, a2w3ard_id: awardId });
          b.claimedNormal.push(awardId);
          grantItems(ctx, tier.normal);
          savePlayer(ctx);
          return okCode(protocol, 23415, { a2c3tivity_id: actId, a2w3ard_id: awardId });
        },
      },

      // --- 限时直购礼包 ---
      {
        id: 23416,
        status: "implemented",
        note: "限时礼包列表（a4c5tivity_gift_cfg type=6）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.limitBuy);
          const st = getState(ctx.player);
          const counts = ensureDailyGiftMap(st, "limitBuy", actId, ctx);
          const gifts = getActivityGifts(ctx.config, 6, 12);
          savePlayer(ctx);
          return fillReply(protocol, 23416, {
            a2c3tivity_id: actId,
            l2i3st: gifts.map((g) => ({
              g2i3ft_id: g.id,
              l2i3mit: g.limit,
              c2h3arge_id: g.chargeId,
              s2h3ow_price: g.originalPrice || g.sellPrice,
              i2c3on: g.icon,
              n2a3me: g.name,
              g2o3ods: toBaseNumPairs(g.goods),
              c2o3unt: asInt(counts[String(g.id)], 0),
            })),
          });
        },
      },
      {
        id: 23417,
        status: "implemented",
        note: "领取免费限时礼包",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.limitBuy);
          const giftId = asInt(ctx.data?.g2i3ft_id, 0);
          const gift = getGiftRowById(ctx.config, giftId);
          if (!gift || gift.type !== 6) return failCode(protocol, 23417, "礼包不存在", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          if (Math.max(1, asInt(ctx.player?.level, 1)) < gift.buyLev) {
            return failCode(protocol, 23417, "等级不足", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          }
          if (gift.chargeId > 0) return failCode(protocol, 23417, "付费礼包请走充值", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          const st = getState(ctx.player);
          const counts = ensureDailyGiftMap(st, "limitBuy", actId, ctx);
          const cur = asInt(counts[String(giftId)], 0);
          if (cur >= gift.limit) return failCode(protocol, 23417, "已达购买上限", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          if (gift.sellPrice > 0 && !spendItems(ctx, [{ id: 1, num: gift.sellPrice }])) {
            return failCode(protocol, 23417, "星钻不足", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          }
          counts[String(giftId)] = cur + 1;
          grantItems(ctx, gift.goods);
          savePlayer(ctx);
          return okCode(protocol, 23417, { a2c3tivity_id: actId, g2i3ft_id: giftId });
        },
      },

      // --- 征税冲榜活动 ---
      {
        id: 23418,
        status: "implemented",
        note: "征税活动进度（y4y5_tax_rank_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.tax);
          const st = getState(ctx.player);
          const tax = ensureObj(st, "tax");
          const b = ensureObj(tax, String(actId), () => ({ times: 0, claimed: [] }));
          ensureArr(b, "claimed");
          savePlayer(ctx);
          return fillReply(protocol, 23418, {
            a2c3tivity_id: actId,
            t2i3mes: b.times,
            r2e3ward: b.claimed.map((id) => ({ t2a3sk_id: id })),
          });
        },
      },
      {
        id: 23419,
        status: "implemented",
        note: "领取征税任务奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.tax);
          const taskId = asInt(ctx.data?.t2a3sk_id, 0);
          const task = getTaxTasks(ctx.config, actId).find((t) => t.taskId === taskId);
          if (!task) return failCode(protocol, 23419, "任务不存在", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "tax"), String(actId), () => ({ times: 0, claimed: [] }));
          ensureArr(b, "claimed");
          if (b.claimed.includes(taskId)) return failCode(protocol, 23419, "奖励已领取", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          if (asInt(b.times, 0) < task.times) return failCode(protocol, 23419, "次数未达标", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          b.claimed.push(taskId);
          grantItems(ctx, task.gain);
          savePlayer(ctx);
          return okCode(protocol, 23419, { a2c3tivity_id: actId, t2a3sk_id: taskId });
        },
      },

      // --- 限时兑换商店 ---
      {
        id: 23421,
        status: "implemented",
        note: "限时兑换商品列表（y4y5_time_exchange_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.timeExchange);
          const st = getState(ctx.player);
          const root = ensureObj(st, "timeExchange");
          const b = ensureObj(root, String(actId), () => ({ day: todayKey(nowMs(ctx)), counts: {}, dailyCounts: {}, endSec: nowSec(ctx) + DEFAULT_DURATION_SEC }));
          const day = todayKey(nowMs(ctx));
          if (b.day !== day) { b.day = day; b.dailyCounts = {}; }
          ensureObj(b, "counts");
          ensureObj(b, "dailyCounts");
          const rows = getTimeExchangeGoods(ctx.config, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23421, {
            a2c3tivity_id: actId,
            l2i3st: rows.map((r) => ({
              g2o3ods_id: r.goodsId,
              t2i3mes: asInt(r.resetType === 1 ? b.dailyCounts[String(r.goodsId)] : b.counts[String(r.goodsId)], 0),
            })),
            e2n3d_time: b.endSec || (nowSec(ctx) + DEFAULT_DURATION_SEC),
          });
        },
      },
      {
        id: 23422,
        status: "implemented",
        note: "限时兑换道具",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.timeExchange);
          const goodsId = asInt(ctx.data?.g2o3ods_id, 0);
          const times = asInt(ctx.data?.t2i3mes, 1);
          if (times <= 0 || times > 9999) return failCode(protocol, 23422, "兑换数量无效", { a2c3tivity_id: actId, g2o3ods_id: goodsId, t2i3mes: 0 });
          const row = getTimeExchangeGoods(ctx.config, actId).find((r) => r.goodsId === goodsId);
          if (!row) return failCode(protocol, 23422, "兑换项不存在", { a2c3tivity_id: actId, g2o3ods_id: goodsId, t2i3mes: 0 });
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "timeExchange"), String(actId), () => ({ day: todayKey(nowMs(ctx)), counts: {}, dailyCounts: {}, endSec: nowSec(ctx) + DEFAULT_DURATION_SEC }));
          const day = todayKey(nowMs(ctx));
          if (b.day !== day) { b.day = day; b.dailyCounts = {}; }
          const map = row.resetType === 1 ? ensureObj(b, "dailyCounts") : ensureObj(b, "counts");
          const bought = asInt(map[String(goodsId)], 0);
          if (row.limit > 0 && bought + times > row.limit) {
            return failCode(protocol, 23422, "超过兑换上限", { a2c3tivity_id: actId, g2o3ods_id: goodsId, t2i3mes: bought });
          }
          const cost = scaleItems(row.loss, times);
          if (!spendItems(ctx, cost)) {
            return failCode(protocol, 23422, "兑换材料不足", { a2c3tivity_id: actId, g2o3ods_id: goodsId, t2i3mes: bought });
          }
          map[String(goodsId)] = bought + times;
          grantItems(ctx, scaleItems(row.goods, times));
          savePlayer(ctx);
          return okCode(protocol, 23422, { a2c3tivity_id: actId, g2o3ods_id: goodsId, t2i3mes: bought + times });
        },
      },

      // --- 新服礼包 ---
      {
        id: 23425,
        status: "implemented",
        note: "新服礼包列表（a4c5tivity_gift_cfg type=3）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.newSerGift);
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "newSerGift"), String(actId), () => ({ counts: {} }));
          const counts = ensureObj(b, "counts");
          const gifts = getActivityGifts(ctx.config, 3, 12);
          savePlayer(ctx);
          return fillReply(protocol, 23425, {
            a2c3tivity_id: actId,
            l2i3st: gifts.map((g) => ({
              g2i3ft_id: g.id,
              l2i3mit: g.limit,
              c2h3arge_id: g.chargeId,
              i2c3on: g.icon,
              n2a3me: g.name,
              g2o3ods: toBaseNumPairs(g.goods),
              c2o3unt: asInt(counts[String(g.id)], 0),
              s2h3ow_price: g.originalPrice || g.sellPrice,
              i2s3_buy: g.chargeId > 0 ? 1 : 0,
            })),
          });
        },
      },
      {
        id: 23426,
        status: "implemented",
        note: "领取免费新服礼包",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.newSerGift);
          const giftId = asInt(ctx.data?.g2i3ft_id, 0);
          const gift = getGiftRowById(ctx.config, giftId);
          if (!gift || gift.type !== 3) return failCode(protocol, 23426, "礼包不存在", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          if (Math.max(1, asInt(ctx.player?.level, 1)) < gift.buyLev) {
            return failCode(protocol, 23426, "等级不足", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          }
          if (gift.chargeId > 0) return failCode(protocol, 23426, "付费礼包请走充值", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "newSerGift"), String(actId), () => ({ counts: {} }));
          const counts = ensureObj(b, "counts");
          const cur = asInt(counts[String(giftId)], 0);
          if (cur >= gift.limit) return failCode(protocol, 23426, "已达领取上限", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          if (gift.sellPrice > 0 && !spendItems(ctx, [{ id: 1, num: gift.sellPrice }])) {
            return failCode(protocol, 23426, "星钻不足", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          }
          counts[String(giftId)] = cur + 1;
          grantItems(ctx, gift.goods);
          savePlayer(ctx);
          return okCode(protocol, 23426, { a2c3tivity_id: actId, g2i3ft_id: giftId });
        },
      },

      // --- 七日庆典 ---
      {
        id: 23427,
        status: "implemented",
        note: "七日庆典查询（客户端无独立配置表，服务端权威定义任务与里程碑并全量持久化）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.sevenDay);
          const { list, targetList } = buildSevenDaySnapshot(ctx, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23427, { a2c3tivity_id: actId, l2i3st: list, t2a3rget_list: targetList });
        },
      },
      {
        id: 23428,
        status: "implemented",
        note: "领取七日庆典任务(t2y3pe=1)或目标奖励(t2y3pe=2)",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.sevenDay);
          const type = asInt(ctx.data?.t2y3pe, 1);
          const id = asInt(ctx.data?.i2d, 0);
          if (type !== 1 && type !== 2) {
            return failCode(protocol, 23428, "无效领取类型", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          const { b, defs, list, targetList } = buildSevenDaySnapshot(ctx, actId);
          if (type === 2) {
            const tg = defs.targets.find((t) => t.id === id);
            if (!tg) return failCode(protocol, 23428, "目标不存在", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
            if (b.claimedTargets.includes(id)) return failCode(protocol, 23428, "已领取", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
            const curVal = asInt(targetList[0]?.v2a3l, 0);
            if (curVal < tg.needVal) return failCode(protocol, 23428, "进度未达标", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
            b.claimedTargets.push(id);
            grantItems(ctx, tg.goods);
            savePlayer(ctx);
            return okCode(protocol, 23428, { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          const def = defs.tasks.find((t) => t.id === id && t.type !== 3);
          const snap = list.find((x) => x.g2i3ft_id === id);
          if (!def || !snap) return failCode(protocol, 23428, "任务不存在", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          if (b.claimedTasks.includes(id)) return failCode(protocol, 23428, "已领取", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          if (snap.s2t3atue !== 1) return failCode(protocol, 23428, "任务未达成", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          b.claimedTasks.push(id);
          grantItems(ctx, def.goods);
          savePlayer(ctx);
          return okCode(protocol, 23428, { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
        },
      },
      {
        id: 23429,
        status: "implemented",
        note: "购买七日庆典折扣礼包",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.sevenDay);
          const giftId = asInt(ctx.data?.g2i3ft_id, 0);
          const { b, defs } = buildSevenDaySnapshot(ctx, actId);
          const def = defs.tasks.find((t) => t.id === giftId && t.type === 3);
          if (!def) return failCode(protocol, 23429, "折扣礼包不存在", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          const boughtGifts = ensureObj(b, "boughtGifts");
          const cur = asInt(boughtGifts[String(giftId)], 0);
          if (cur >= def.limit) return failCode(protocol, 23429, "已达购买上限", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          if (def.cost > 0 && !spendItems(ctx, [{ id: 1, num: def.cost }])) {
            return failCode(protocol, 23429, "星钻不足", { a2c3tivity_id: actId, g2i3ft_id: giftId });
          }
          boughtGifts[String(giftId)] = cur + 1;
          grantItems(ctx, def.goods);
          savePlayer(ctx);
          return okCode(protocol, 23429, { a2c3tivity_id: actId, g2i3ft_id: giftId });
        },
      },
      {
        id: 23438,
        status: "implemented",
        note: "七日庆典增量状态快照（与 23427/23428/23429 共享持久化状态）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.sevenDay);
          const { list, targetList } = buildSevenDaySnapshot(ctx, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23438, {
            a2c3tivity_id: actId,
            c2h3ange_list: list,
            c2h3ange_target_list: targetList.map((tg) => ({
              ...tg,
              c2h3ange_target_gift_list: tg.t2a3rget_gift_list,
            })),
          });
        },
      },

      // --- 活动战令 ---
      {
        id: 23430,
        status: "implemented",
        note: "活动战令信息（yy_hero_token_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.actOrder);
          const cfg = getActOrderConfig(ctx.config, actId);
          const b = ensureOrderBucket(ctx, actId);
          const lev = Math.floor(asInt(b.exp, 0) / 100);
          savePlayer(ctx);
          return fillReply(protocol, 23430, {
            a2c3tivity_id: actId,
            l2e3v: lev,
            e2x3p: b.exp,
            b2u3y_statue: b.bought ? 1 : 0,
            c2h3arge: cfg.charge,
            c2h3arge_exp: cfg.chargeExp,
            b2u3y_cost: cfg.buyCost,
            b2u3y_exp: cfg.buyExp,
            s2t3age: Math.max(1, lev),
            l2i3st: cfg.tiers.map((t) => ({
              g2i3ft_id: t.id,
              g2i3ft_lev: t.lev,
              s2h3ow: t.show,
              f2r3ee_goods: toBaseNumPairs(t.freeGoods),
              f2r3ee_statue: b.claimedNormal.includes(t.id) ? 2 : (b.exp >= t.lev ? 1 : 0),
              g2o3ods: t.payGoods.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num, s2h3ow_state: g.state })),
              s2t3atue: b.claimedCharge.includes(t.id) ? 2 : (b.bought && b.exp >= t.lev ? 1 : 0),
            })),
            l2e3v_data: cfg.tiers.map((t) => ({ l2e3v: t.lev, n2u3m: t.id })),
            l2i3nk: cfg.link,
          });
        },
      },
      {
        id: 23431,
        status: "implemented",
        note: "批量领取战令免费/付费档奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.actOrder);
          const cfg = getActOrderConfig(ctx.config, actId);
          const b = ensureOrderBucket(ctx, actId);
          const tierMap = new Map(cfg.tiers.map((t) => [t.id, t]));
          const reqNormal = Array.isArray(ctx.data?.n2o3rmal) ? ctx.data.n2o3rmal : [];
          const reqCharge = Array.isArray(ctx.data?.c2h3arge) ? ctx.data.c2h3arge : [];
          const gotNormal = [];
          const gotCharge = [];
          const rewards = [];

          for (const row of reqNormal) {
            const id = asInt(row?.i2d, 0);
            const t = tierMap.get(id);
            if (!t || b.claimedNormal.includes(id) || asInt(b.exp, 0) < t.lev) continue;
            b.claimedNormal.push(id);
            gotNormal.push({ i2d: id });
            rewards.push(...t.freeGoods);
          }
          for (const row of reqCharge) {
            const id = asInt(row?.i2d, 0);
            const t = tierMap.get(id);
            if (!t || !b.bought || b.claimedCharge.includes(id) || asInt(b.exp, 0) < t.lev) continue;
            b.claimedCharge.push(id);
            gotCharge.push({ i2d: id });
            rewards.push(...t.payGoods);
          }
          if (gotNormal.length === 0 && gotCharge.length === 0) {
            return failCode(protocol, 23431, "无可领取战令奖励", { a2c3tivity_id: actId });
          }
          grantItems(ctx, rewards);
          savePlayer(ctx);
          return okCode(protocol, 23431, { a2c3tivity_id: actId, n2o3rmal: gotNormal, c2h3arge: gotCharge });
        },
      },
      {
        id: 23433,
        status: "implemented",
        note: "星钻购买战令经验",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.actOrder);
          const buyNum = asInt(ctx.data?.b2u3y_num, 0);
          if (buyNum <= 0 || buyNum > 1000) return failCode(protocol, 23433, "购买数量无效", { a2c3tivity_id: actId, b2u3y_num: buyNum });
          const cfg = getActOrderConfig(ctx.config, actId);
          const totalCost = cfg.buyCost * buyNum;
          if (!spendItems(ctx, [{ id: 1, num: totalCost }])) {
            return failCode(protocol, 23433, "星钻不足", { a2c3tivity_id: actId, b2u3y_num: buyNum });
          }
          const b = ensureOrderBucket(ctx, actId);
          b.exp = asInt(b.exp, 0) + cfg.buyExp * buyNum;
          savePlayer(ctx);
          return okCode(protocol, 23433, { a2c3tivity_id: actId, b2u3y_num: buyNum });
        },
      },

      // --- 等级限量礼包 ---
      {
        id: 23436,
        status: "implemented",
        note: "全服限量等级礼包列表（actCoreADb 计数）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.levGift);
          const st = getState(ctx.player);
          const pClaimed = ensureArr(ensureObj(ensureObj(st, "levGift"), String(actId), () => ({ claimed: [] })), "claimed");
          const { db } = getGlobal(ctx.store);
          const gMap = ensureObj(ensureObj(db, "levGift"), String(actId));
          const lv = Math.max(1, asInt(ctx.player?.level, 1));
          return buildLevGiftReply(protocol, actId, pClaimed, gMap, lv);
        },
      },
      {
        id: 23437,
        status: "implemented",
        note: "领取全服限量等级礼包（实时 hub 推送全服剩余库存）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.levGift);
          const id = asInt(ctx.data?.i2d, 0);
          const def = LEV_GIFT_DEFS.find((d) => d.id === id);
          if (!def) return failCode(protocol, 23437, "礼包不存在", { a2c3tivity_id: actId, i2d: id });
          if (Math.max(1, asInt(ctx.player?.level, 1)) < def.level) {
            return failCode(protocol, 23437, "等级不足", { a2c3tivity_id: actId, i2d: id });
          }
          const st = getState(ctx.player);
          const pClaimed = ensureArr(ensureObj(ensureObj(st, "levGift"), String(actId), () => ({ claimed: [] })), "claimed");
          if (pClaimed.includes(id)) return failCode(protocol, 23437, "已领取", { a2c3tivity_id: actId, i2d: id });
          const { acc, db } = getGlobal(ctx.store);
          const gMap = ensureObj(ensureObj(db, "levGift"), String(actId));
          const used = asInt(gMap[String(id)], 0);
          if (used >= def.max) return failCode(protocol, 23437, "全服库存已领完", { a2c3tivity_id: actId, i2d: id });
          gMap[String(id)] = used + 1;
          pClaimed.push(id);
          grantItems(ctx, def.goods);
          saveGlobalDb(ctx.store, acc);
          savePlayer(ctx);
          const callerId = safePlayerBrief(ctx.player).id;
          const hub = ctx.hub;
          if (hub && typeof hub.forEachOnline === "function") {
            hub.forEachOnline((onlineSession) => {
              const op = onlineSession?.player;
              if (!op || asInt(op.id, 0) === callerId) return;
              const oClaimed = op.state?.activities?.coreA?.levGift?.[String(actId)]?.claimed || [];
              const oLv = Math.max(1, asInt(op.level, 1));
              hub.sendToPlayer(op.id, 23436, buildLevGiftReply(protocol, actId, oClaimed, gMap, oLv));
            });
          }
          return okCode(protocol, 23437, { a2c3tivity_id: actId, i2d: id });
        },
      },

      // --- 通用任务（y4y5_national_task_cfg） ---
      {
        id: 23440,
        status: "implemented",
        note: "通用活动任务查询（y4y5_national_task_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.comTask);
          const { rows } = buildNationalTaskList(ctx, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23440, {
            a2c3tivity_id: actId,
            p2r3ogress_list: rows.map((r) => ({
              i2d: r.def.id,
              d2e3sc: r.def.desc,
              g2r3oup: r.def.group,
              t2y3pe: r.def.type,
              p2r3ogress: r.prog,
              c2o3unt: r.def.count,
              s2t3atus: r.status,
              a2w3ard: toBaseNumPairs(r.def.award),
              l2i3nk: r.def.link,
            })),
            r2u3le_1: [{ n2u3m: 1 }],
            r2u3le_2: [{ n2u3m: 1 }],
          });
        },
      },
      {
        id: 23441,
        status: "implemented",
        note: "领取通用活动任务奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.comTask);
          const id = asInt(ctx.data?.i2d, 0);
          const { dc, tc, rows } = buildNationalTaskList(ctx, actId);
          const hit = rows.find((r) => r.def.id === id);
          if (!hit) return failCode(protocol, 23441, "任务不存在", { a2c3tivity_id: actId, i2d: id });
          if (hit.claimed) return failCode(protocol, 23441, "已领取", { a2c3tivity_id: actId, i2d: id });
          if (hit.prog < hit.def.count) return failCode(protocol, 23441, "任务未完成", { a2c3tivity_id: actId, i2d: id });
          if (hit.def.reset === 1) dc[String(id)] = 1;
          else tc[String(id)] = 1;
          grantItems(ctx, hit.def.award);
          savePlayer(ctx);
          return okCode(protocol, 23441, { a2c3tivity_id: actId, i2d: id });
        },
      },
      {
        id: 23442,
        status: "implemented",
        note: "通用活动任务进度快照",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.comTask);
          const { rows } = buildNationalTaskList(ctx, actId);
          return fillReply(protocol, 23442, {
            a2c3tivity_id: actId,
            p2r3ogress_list: rows.map((r) => ({
              i2d: r.def.id,
              d2e3sc: r.def.desc,
              g2r3oup: r.def.group,
              t2y3pe: r.def.type,
              p2r3ogress: r.prog,
              c2o3unt: r.def.count,
              s2t3atus: r.status,
              a2w3ard: toBaseNumPairs(r.def.award),
              l2i3nk: r.def.link,
            })),
          });
        },
      },

      // --- 充值排行榜 & 每日点赞 ---
      {
        id: 23443,
        status: "implemented",
        note: "充值排行榜（y4y5_tax_rank_cfg 奖励档 + 跨玩家排行）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.rcgRank);
          const sec = nowSec(ctx);
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "rcgRank"), String(actId), () => ({ likeDay: "" }));
          const selfVal = chargeGoldOf(ctx.player);
          const { acc, db } = getGlobal(ctx.store);
          const board = ensureObj(ensureObj(db, "rcgRanks"), String(actId));
          if (selfVal > 0) {
            upsertRankEntry(board, ctx.player, selfVal, sec);
            saveGlobalDb(ctx.store, acc);
          }
          const list = sortedRankList(board, 50);
          const selfEntry = list.find((r) => r.id === safePlayerBrief(ctx.player).id);
          const rewards = getTaxRankRewards(ctx.config, actId);
          return fillReply(protocol, 23443, {
            a2c3tivity_id: actId,
            t2y3pe: 1,
            e2n3d_time: sec + DEFAULT_DURATION_SEC,
            l2i3st: list.map((r) => ({
              i2d: r.id,
              n2a3me: r.name,
              l2e3v: r.lev,
              s2h3ow: r.show,
              o2f3ficer: r.officer,
              r2a3nk: r.rank,
              v2a3l: r.val,
              e2x3tra: [],
            })),
            p2l3ayer_rank: selfEntry ? selfEntry.rank : 0,
            p2l3ayer_val: selfEntry ? selfEntry.val : selfVal,
            f2l3ag: b.likeDay === todayKey(nowMs(ctx)) ? 1 : 0,
            r2e3ward: rewards.map((rw) => ({
              m2i3n: rw.min,
              m2a3x: rw.max,
              l2i3mit: rw.limit,
              i2t3em_list: rw.gain.map((g) => ({ i2t3em_id: g.id, i2t3em_num: g.num })),
            })),
          });
        },
      },
      {
        id: 23489,
        status: "implemented",
        note: "充值排行榜每日点赞领奖",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.rcgRank);
          const st = getState(ctx.player);
          const b = ensureObj(ensureObj(st, "rcgRank"), String(actId), () => ({ likeDay: "" }));
          const day = todayKey(nowMs(ctx));
          if (b.likeDay === day) return failCode(protocol, 23489, "今日已点赞", { a2c3tivity_id: actId, f2l3ag: 1 });
          b.likeDay = day;
          grantItems(ctx, [{ id: 1, num: 20 }]);
          savePlayer(ctx);
          return okCode(protocol, 23489, { a2c3tivity_id: actId, f2l3ag: 1 });
        },
      },

      // --- 节日单日签到（y4y5_national_single_cfg） ---
      {
        id: 23445,
        status: "implemented",
        note: "节日签到查询（y4y5_national_single_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.gaSign);
          const rows = getGaSignConfig(ctx.config, actId);
          const b = ensureGaSignBucket(ctx, actId, rows.length);
          savePlayer(ctx);
          return fillReply(protocol, 23445, {
            a2c3tivity_id: actId,
            l2i3st: rows.map((r) => ({ d2a3y: r.day, i2t3em: toBaseNumPairs(r.items) })),
            c2u3r_day: b.curDay,
            r2e3ward: b.claimed.map((d) => ({ d2a3y: d })),
            d2o3ne: computeDoneMask(b.claimed),
          });
        },
      },
      {
        id: 23446,
        status: "implemented",
        note: "领取节日签到奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.gaSign);
          const day = asInt(ctx.data?.d2a3y, 0);
          const rows = getGaSignConfig(ctx.config, actId);
          const b = ensureGaSignBucket(ctx, actId, rows.length);
          const row = rows.find((r) => r.day === day);
          if (!row) return failCode(protocol, 23446, "签到天数无效", { a2c3tivity_id: actId, d2a3y: day, d2o3ne: computeDoneMask(b.claimed) });
          if (day > b.curDay) return failCode(protocol, 23446, "未到领取天数", { a2c3tivity_id: actId, d2a3y: day, d2o3ne: computeDoneMask(b.claimed) });
          if (b.claimed.includes(day)) return failCode(protocol, 23446, "已领取该日奖励", { a2c3tivity_id: actId, d2a3y: day, d2o3ne: computeDoneMask(b.claimed) });
          b.claimed.push(day);
          grantItems(ctx, row.items);
          savePlayer(ctx);
          return okCode(protocol, 23446, { a2c3tivity_id: actId, d2a3y: day, d2o3ne: computeDoneMask(b.claimed) });
        },
      },

      // --- 心愿/神灵招募（yy_pub_cfg） ---
      {
        id: 23447,
        status: "implemented",
        note: "心愿招募信息（yy_pub_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.pubRecruit);
          const { b, pool } = ensurePubBucket(ctx, actId);
          const gifts = getPubGifts(ctx.config, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23447, {
            a2c3tivity_id: actId,
            i2d: Number(`1${b.heroId}`),
            p2o3ol: pool.map((id) => ({ b2a3se_id: id })),
            r2e3ward: [{ b2a3se_id: b.heroId, n2u3m: 1 }],
            i2t3em_id: PUB_RECRUIT_ITEM_ID,
            r2e3cord_id: b.recordId,
            h2e3ro_id: b.heroId,
            t2i3mes: b.times,
            l2i3st: gifts.map((g) => ({
              g2i3ft_id: g.id,
              g2i3ft_name: g.name,
              b2u3y_lev: g.buyLev,
              l2i3mit: g.limit,
              c2h3arge_id: g.chargeId,
              l2o3ss: g.sellPrice > 0 ? [{ b2a3se_id: 1, n2u3m: g.sellPrice }] : [],
              g2a3in: toBaseNumPairs(g.goods),
              b2u3y_times: asInt(b.giftBought[String(g.id)], 0),
              t2y3pe: g.chargeId > 0 ? 1 : 0,
            })),
            p2a3th: String(actId),
          });
        },
      },
      {
        id: 23448,
        status: "implemented",
        note: "心愿招募抽奖（单抽/十连 + 50抽保底出UP英雄）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.pubRecruit);
          const type = asInt(ctx.data?.t2y3pe, 1);
          const count = type === 2 ? 10 : 1;
          const { b } = ensurePubBucket(ctx, actId);
          if (!spendItems(ctx, [{ id: PUB_RECRUIT_ITEM_ID, num: count }])) {
            return failCode(protocol, 23448, "招募道具不足", { a2c3tivity_id: actId, t2i3mes: b.times });
          }
          const { core } = ensureCore(ctx.player, ctx.config);
          const rewards = [];
          for (let i = 0; i < count; i++) {
            b.times = asInt(b.times, 0) + 1;
            b.totalDraws = asInt(b.totalDraws, 0) + 1;
            if (b.times >= 50) {
              b.times = 0;
              addHeroByBase(ctx.config, core, b.heroId);
            } else {
              rewards.push({ id: 20110101, num: 50 });
            }
          }
          if (rewards.length > 0) grantItems(ctx, rewards);
          savePlayer(ctx);
          return okCode(protocol, 23448, { a2c3tivity_id: actId, t2i3mes: b.times });
        },
      },
      {
        id: 23449,
        status: "implemented",
        note: "心愿招募活动礼包领取/购买",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.pubRecruit);
          const giftId = asInt(ctx.data?.g2i3ft_id, 0);
          const { b } = ensurePubBucket(ctx, actId);
          const gift = getPubGifts(ctx.config, actId).find((g) => g.id === giftId) || getGiftRowById(ctx.config, giftId);
          if (!gift || (gift.type !== 0 && gift.type !== 15)) return failCode(protocol, 23449, "礼包不存在", { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: 0 });
          if (Math.max(1, asInt(ctx.player?.level, 1)) < gift.buyLev) {
            return failCode(protocol, 23449, "等级不足", { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: asInt(b.giftBought[String(giftId)], 0) });
          }
          if (gift.chargeId > 0) return failCode(protocol, 23449, "付费礼包请走充值", { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: asInt(b.giftBought[String(giftId)], 0) });
          const bought = asInt(b.giftBought[String(giftId)], 0);
          if (bought >= gift.limit) return failCode(protocol, 23449, "已达限购", { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: bought });
          if (gift.sellPrice > 0 && !spendItems(ctx, [{ id: 1, num: gift.sellPrice }])) {
            return failCode(protocol, 23449, "星钻不足", { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: bought });
          }
          b.giftBought[String(giftId)] = bought + 1;
          grantItems(ctx, gift.goods);
          savePlayer(ctx);
          return okCode(protocol, 23449, { a2c3tivity_id: actId, g2i3ft_id: giftId, b2u3y_times: bought + 1 });
        },
      },
      {
        id: 23460,
        status: "implemented",
        note: "切换心愿招募UP英雄",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.pubRecruit);
          const wanted = asInt(ctx.data?.i2d, 0);
          const { b, pool } = ensurePubBucket(ctx, actId);
          const idx = pool.findIndex((id) => id === wanted || Number(`1${id}`) === wanted);
          if (idx < 0) return failCode(protocol, 23460, "目标英雄不在卡池中", { a2c3tivity_id: actId, i2d: wanted, r2e3cord_id: b.recordId });
          b.heroId = pool[idx];
          b.recordId = idx + 1;
          savePlayer(ctx);
          return okCode(protocol, 23460, { a2c3tivity_id: actId, i2d: wanted, r2e3cord_id: b.recordId });
        },
      },

      // --- 抓娃娃/幸运轮盘 ---
      {
        id: 23450,
        status: "implemented",
        note: "抓娃娃/不放回转盘状态",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.claw);
          const b = ensureClawBucket(ctx, actId);
          const cost = nextClawCost(b.posList.length);
          return fillReply(protocol, 23450, {
            a2c3tivity_id: actId,
            c2h3arge: chargeGoldOf(ctx.player),
            i2t3em_base_id: cost.lossId,
            l2o3ss_id: cost.lossId,
            l2o3ss_num: cost.lossNum,
            l2i3st: CLAW_SLOTS.map((s) => {
              const selOpt = s.type === 2 ? CLAW_OPTIONALS.find((o) => o.id === asInt(b.optional, 0)) : null;
              const gain = selOpt ? [{ id: selOpt.baseId, num: selOpt.num }] : s.gain;
              return {
                p2o3s: s.pos,
                t2y3pe: s.type,
                g2a3in: toBaseNumPairs(gain),
              };
            }),
            o2p3tional: CLAW_OPTIONALS.map((o) => ({ i2d: o.id, b2a3se_id: o.baseId, n2u3m: o.num })),
            p2o3s_list: b.posList.map((pos) => ({ p2o3s: pos })),
          });
        },
      },
      {
        id: 23451,
        status: "implemented",
        note: "抓娃娃/不放回抽取一次",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.claw);
          const b = ensureClawBucket(ctx, actId);
          const remaining = CLAW_SLOTS.filter((s) => !b.posList.includes(s.pos));
          if (remaining.length === 0) return failCode(protocol, 23451, "本轮奖励已全部抽取", { a2c3tivity_id: actId });
          const cost = nextClawCost(b.posList.length);
          if (cost.lossNum > 0 && !spendItems(ctx, [{ id: cost.lossId, num: cost.lossNum }])) {
            return failCode(protocol, 23451, "星钻不足", { a2c3tivity_id: actId, l2o3ss_id: cost.lossId, l2o3ss_num: cost.lossNum });
          }
          const picked = remaining[b.posList.length % remaining.length];
          b.posList.push(picked.pos);
          const selOpt = picked.type === 2 ? CLAW_OPTIONALS.find((o) => o.id === asInt(b.optional, 0)) : null;
          grantItems(ctx, selOpt ? [{ id: selOpt.baseId, num: selOpt.num }] : picked.gain);
          savePlayer(ctx);
          const nextCost = nextClawCost(b.posList.length);
          return okCode(protocol, 23451, {
            a2c3tivity_id: actId,
            p2o3s: picked.pos,
            l2o3ss_id: nextCost.lossId,
            l2o3ss_num: nextCost.lossNum,
          });
        },
      },

      // --- 七日英雄链 & 活动GiveMC ---
      {
        id: 23458,
        status: "implemented",
        note: "七日英雄链预览（yy_seven_hero_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.sevenHero);
          const rows = getSevenHeroRows(ctx.config, actId);
          const heroCfg = readConfig(ctx.config, "h4e5ro_cfg")?.["2"] || {};
          const list = rows.map((r, i) => {
            const hBase = r.baseId > 0 ? r.baseId : 2105010;
            const h = heroCfg[String(hBase)] || {};
            return {
              i2d: r.id,
              n2e3xt_id: i + 1 < rows.length ? rows[i + 1].id : 0,
              r2e3ward: toBaseNumPairs(r.reward),
              c2h3arge_id: r.chargeId,
              b2a3se_id: hBase,
              s2t3ar: asInt(h.s2t3ar_first, 5),
              c2o3lor: asInt(h.i2n3it_color, 5),
              r2e3play: 0,
              p2r3eview: hBase,
              t2o3p: i === 0 ? 1 : 0,
            };
          });
          return fillReply(protocol, 23458, { a2c3tivity_id: actId, i2d: list[0]?.i2d || 1, l2i3st: list });
        },
      },
      {
        id: 23461,
        status: "implemented",
        note: "活动送豪杰/GiveMC查询（对齐 w4e5lfare_cfg[7] 真实配置与 h4e5ro_cfg，同步 economy.recharge.purchased 与 22210 领奖态）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.actGiveMc);
          const st = getState(ctx.player);
          const claimed = ensureArr(ensureObj(ensureObj(st, "actGiveMc"), String(actId), () => ({ claimed: [] })), "claimed");
          const saClaimed = Array.isArray(st.sevenAct?.claimedDays) ? st.sevenAct.claimedDays : [];
          const purchased = getPurchasedMap(ctx.player);
          const rows = getWelfareGiveSheet(ctx.config, actId);
          const heroCfg = readConfig(ctx.config, "h4e5ro_cfg")?.["2"] || {};
          const doneIds = new Set(claimed.map((x) => asInt(x, 0)).filter((x) => x > 0));
          for (const r of rows) {
            if (saClaimed.includes(r.id)) doneIds.add(r.id);
            if (r.chargeId > 0 && asInt(purchased[String(r.chargeId)], 0) > 0) doneIds.add(r.id);
          }
          return fillReply(protocol, 23461, {
            a2c3tivity_id: actId,
            l2i3st: rows.slice(0, 7).map((r) => {
              const hBase = r.baseId > 0 ? r.baseId : 105010;
              const h = heroCfg[String(hBase)] || {};
              return {
                i2d: r.id,
                d2a3y: r.day,
                c2h3arge_id: r.chargeId,
                r2e3ward: toBaseNumPairs(r.reward),
                b2a3se_id: hBase,
                s2t3ar: r.star > 0 ? r.star : asInt(h.s2t3ar_first, 5),
                c2o3lor: r.color > 0 ? r.color : asInt(h.i2n3it_color, 5),
                r2e3play: r.replay,
                p2r3eview: r.preview > 0 ? r.preview : hBase,
              };
            }),
            r2e3ward: [...doneIds].sort((a, b) => a - b).map((id) => ({ i2d: id })),
          });
        },
      },

      // --- 翻格子寻宝 ---
      {
        id: 23463,
        status: "implemented",
        note: "翻格子寻宝面板",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.dig);
          const b = ensureDigBucket(ctx, actId);
          const list = Object.entries(b.opened).map(([pos, rw]) => ({
            p2o3s: asInt(pos, 1),
            i2t3em_base_id: asInt(rw.id, 0),
            i2t3em_num: asInt(rw.num, 0),
          }));
          savePlayer(ctx);
          return fillReply(protocol, 23463, {
            a2c3tivity_id: actId,
            m2a3x_grid: DIG_MAX_GRID,
            l2o3ss: [{ i2t3em_base_id: DIG_COST_ITEM.id, i2t3em_num: DIG_COST_ITEM.num }],
            c2e3ll: b.cell,
            t2i3mes: b.times,
            l2i3st: list,
            t2a3rget_list: formatDigTargets(b),
          });
        },
      },
      {
        id: 23464,
        status: "implemented",
        note: "翻开单个格子",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.dig);
          const pos = asInt(ctx.data?.p2o3s, 0);
          if (pos < 1 || pos > DIG_MAX_GRID) return failCode(protocol, 23464, "格子位置无效", { a2c3tivity_id: actId, p2o3s: pos });
          const b = ensureDigBucket(ctx, actId);
          if (b.opened[String(pos)]) return failCode(protocol, 23464, "该格子已翻开", { a2c3tivity_id: actId, c2e3ll: b.cell, t2i3mes: b.times, p2o3s: pos });
          if (!spendItems(ctx, [DIG_COST_ITEM])) {
            return failCode(protocol, 23464, "探索道具不足", { a2c3tivity_id: actId, c2e3ll: b.cell, t2i3mes: b.times, p2o3s: pos });
          }
          const rw = rollDigReward(b, pos);
          b.times = asInt(b.times, 0) + 1;
          grantItems(ctx, [{ id: rw.id, num: rw.num }]);
          if (rw.isKey) {
            b.cell = asInt(b.cell, 1) + 1;
            b.opened = {};
            b.keyPos = ((b.cell * 5) % DIG_MAX_GRID) + 1;
          } else {
            b.opened[String(pos)] = { id: rw.id, num: rw.num };
          }
          savePlayer(ctx);
          return okCode(protocol, 23464, {
            a2c3tivity_id: actId,
            c2e3ll: b.cell,
            t2i3mes: b.times,
            p2o3s: pos,
            i2t3em_base_id: rw.id,
            i2t3em_num: rw.num,
          });
        },
      },
      {
        id: 23465,
        status: "implemented",
        note: "选择翻格子层数自选奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.dig);
          const id = asInt(ctx.data?.i2d, 0);
          const tg = DIG_TARGETS.find((t) => t.id === id);
          if (!tg) return failCode(protocol, 23465, "目标层不存在", { a2c3tivity_id: actId, i2d: id });
          const reqSel = Array.isArray(ctx.data?.s2e3lect_reward) ? ctx.data.s2e3lect_reward : [];
          if (reqSel.length !== tg.select.length) return failCode(protocol, 23465, "自选数量不匹配", { a2c3tivity_id: actId, i2d: id });
          const validSel = [];
          for (let i = 0; i < tg.select.length; i++) {
            const bid = asInt(reqSel[i]?.i2t3em_base_id, 0);
            const num = asInt(reqSel[i]?.i2t3em_num, 0);
            const hit = tg.select[i].find((p) => p.id === bid && p.num === num);
            if (!hit) return failCode(protocol, 23465, "自选奖励不合法", { a2c3tivity_id: actId, i2d: id });
            validSel.push(hit);
          }
          const b = ensureDigBucket(ctx, actId);
          b.selected[String(id)] = validSel;
          savePlayer(ctx);
          return okCode(protocol, 23465, { a2c3tivity_id: actId, i2d: id, s2e3lect_reward: toItemNumPairs(validSel) });
        },
      },
      {
        id: 23466,
        status: "implemented",
        note: "领取翻格子层数目标奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.dig);
          const id = asInt(ctx.data?.i2d, 0);
          const tg = DIG_TARGETS.find((t) => t.id === id);
          if (!tg) return failCode(protocol, 23466, "目标层不存在", { a2c3tivity_id: actId, i2d: id });
          const b = ensureDigBucket(ctx, actId);
          if (b.done.includes(id)) return failCode(protocol, 23466, "奖励已领取", { a2c3tivity_id: actId, i2d: id });
          if (asInt(b.cell, 1) <= tg.limit) return failCode(protocol, 23466, "尚未通关该层", { a2c3tivity_id: actId, i2d: id });
          const sel = Array.isArray(b.selected[String(id)]) ? b.selected[String(id)] : [];
          if (tg.select.length > 0 && sel.length !== tg.select.length) {
            return failCode(protocol, 23466, "请先选择自选奖励", { a2c3tivity_id: actId, i2d: id });
          }
          b.done.push(id);
          grantItems(ctx, [...tg.fix, ...sel]);
          savePlayer(ctx);
          return okCode(protocol, 23466, { a2c3tivity_id: actId, i2d: id });
        },
      },
      {
        id: 23488,
        status: "implemented",
        note: "一键翻格（直到道具不足或找到钥匙进入下一层）",
        fn: async (ctx) => {
          const rawActId = ctx.data?.a2c3tivity_id;
          if (rawActId !== undefined && asInt(rawActId, 0) <= 0) {
            return failCode(protocol, 23488, "活动ID无效", { a2c3tivity_id: asInt(rawActId, 0), c2e3ll: 1, t2i3mes: 0, r2e3ward: [] });
          }
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.dig);
          const b = ensureDigBucket(ctx, actId);
          const rewards = [];
          for (let pos = 1; pos <= DIG_MAX_GRID; pos++) {
            if (b.opened[String(pos)]) continue;
            if (!spendItems(ctx, [DIG_COST_ITEM])) break;
            const rw = rollDigReward(b, pos);
            b.times = asInt(b.times, 0) + 1;
            grantItems(ctx, [{ id: rw.id, num: rw.num }]);
            rewards.push({ p2o3s: pos, i2t3em_base_id: rw.id, i2t3em_num: rw.num });
            if (rw.isKey) {
              b.cell = asInt(b.cell, 1) + 1;
              b.opened = {};
              b.keyPos = ((b.cell * 5) % DIG_MAX_GRID) + 1;
              break;
            }
            b.opened[String(pos)] = { id: rw.id, num: rw.num };
          }
          if (rewards.length === 0) return failCode(protocol, 23488, "探索道具不足", { a2c3tivity_id: actId, c2e3ll: b.cell, t2i3mes: b.times, r2e3ward: [] });
          savePlayer(ctx);
          return okCode(protocol, 23488, { a2c3tivity_id: actId, c2e3ll: b.cell, t2i3mes: b.times, r2e3ward: rewards });
        },
      },

      // --- 通用活动礼包查询 ---
      {
        id: 23467,
        status: "implemented",
        note: "按类型查询活动礼包（a4c5tivity_gift_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.limitBuy);
          const giftType = asInt(ctx.data?.g2i3ft_type, 6);
          const st = getState(ctx.player);
          const counts = ensureDailyGiftMap(st, "cmGifts", `${actId}_${giftType}`, ctx);
          const gifts = getActivityGifts(ctx.config, giftType, 20);
          savePlayer(ctx);
          return fillReply(protocol, 23467, {
            a2c3tivity_id: actId,
            g2i3ft_type: giftType,
            g2i3ft_list: gifts.map((g) => ({
              g2i3ft_id: g.id,
              g2i3ft_name: g.name,
              b2u3y_lev: g.buyLev,
              l2i3mit: g.limit,
              c2h3arge_id: g.chargeId,
              l2o3ss: g.sellPrice > 0 ? [{ b2a3se_id: 1, n2u3m: g.sellPrice }] : [],
              g2a3in: toBaseNumPairs(g.goods),
              b2u3y_times: asInt(counts[String(g.id)], 0),
              r2e3set_type: 1,
            })),
            e2n3d_sec: nowSec(ctx) + DEFAULT_DURATION_SEC,
          });
        },
      },

      // --- 幸运祈愿（y4y5_luck_wish_cfg） ---
      {
        id: 23469,
        status: "implemented",
        note: "幸运祈愿面板（y4y5_luck_wish_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.luckWish);
          const cfg = getLuckWishConfig(ctx.config, actId);
          const b = ensureLuckWishBucket(ctx, actId, cfg.wishLimit);
          savePlayer(ctx);
          return fillReply(protocol, 23469, {
            a2c3tivity_id: actId,
            e2x3_wish_times: b.exWishTimes,
            e2x3_wish_times_max: b.exWishTimesMax,
            w2i3sh_times: b.wishTimes,
            g2e3t_reward: b.getReward,
            l2i3st: b.gotList,
            t2o3day_wish: b.todayWish,
            t2o3day_charge: b.todayCharge,
          });
        },
      },
      {
        id: 23470,
        status: "implemented",
        note: "幸运祈愿一次（不放回奖池）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.luckWish);
          const cfg = getLuckWishConfig(ctx.config, actId);
          const b = ensureLuckWishBucket(ctx, actId, cfg.wishLimit);
          const gotPos = new Set(b.gotList.map((x) => asInt(x.p2o3s_id, 0)));
          const left = cfg.pool.filter((p) => !gotPos.has(p.pos));
          if (left.length === 0) return failCode(protocol, 23470, "所有祈愿格已抽完", { a2c3tivity_id: actId });
          if (asInt(b.wishTimes, 0) > 0) b.wishTimes -= 1;
          else if (asInt(b.exWishTimes, 0) > 0) b.exWishTimes -= 1;
          else return failCode(protocol, 23470, "今日祈愿次数不足", { a2c3tivity_id: actId });
          const picked = left[0];
          b.gotList.push({ g2e3t_time: nowSec(ctx), p2o3s_id: picked.pos });
          b.todayWish = 1;
          grantItems(ctx, picked.award);
          savePlayer(ctx);
          return okCode(protocol, 23470, {
            a2c3tivity_id: actId,
            e2x3_wish_times: b.exWishTimes,
            e2x3_wish_times_max: b.exWishTimesMax,
            w2i3sh_times: b.wishTimes,
            p2o3s_id: picked.pos,
            r2e3ward: toItemNumPairs(picked.award),
          });
        },
      },
      {
        id: 23471,
        status: "implemented",
        note: "领取幸运祈愿全满大奖",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.luckWish);
          const cfg = getLuckWishConfig(ctx.config, actId);
          const b = ensureLuckWishBucket(ctx, actId, cfg.wishLimit);
          if (b.getReward) return failCode(protocol, 23471, "大奖已领取", { a2c3tivity_id: actId, g2e3t_reward: 1 });
          if (b.gotList.length < cfg.pool.length) return failCode(protocol, 23471, "尚未完成全部祈愿", { a2c3tivity_id: actId, g2e3t_reward: 0 });
          b.getReward = 1;
          grantItems(ctx, cfg.grandAward);
          savePlayer(ctx);
          return okCode(protocol, 23471, { a2c3tivity_id: actId, g2e3t_reward: 1 });
        },
      },

      // --- 猜灯谜（y4y5_national_guess_cfg） ---
      {
        id: 23474,
        status: "implemented",
        note: "灯谜竞猜进度查询（y4y5_national_guess_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.guess);
          const b = ensureGuessBucket(ctx, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23474, {
            a2c3tivity_id: actId,
            d2a3y_reward_list: b.answered.map((o) => ({ o2r3d: o })),
            a2c3c_reward_list: b.accClaimed.map((n) => ({ n2u3m: n })),
          });
        },
      },
      {
        id: 23475,
        status: "implemented",
        note: "灯谜答题校验与发奖（联动通用任务类型4）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.guess);
          const ord = asInt(ctx.data?.o2r3d, 0);
          const answer = String(ctx.data?.a2n3swer ?? "").trim();
          if (!answer) return failCode(protocol, 23475, "答案不能为空", { a2c3tivity_id: actId, o2r3d: ord });
          const { riddles } = getGuessConfig(ctx.config, actId);
          const row = riddles.find((r) => r.ord === ord);
          if (!row) return failCode(protocol, 23475, "谜题不存在", { a2c3tivity_id: actId, o2r3d: ord });
          const b = ensureGuessBucket(ctx, actId);
          if (b.answered.includes(ord)) return failCode(protocol, 23475, "本题已答对", { a2c3tivity_id: actId, o2r3d: ord });
          if (row.answer && answer !== row.answer) return failCode(protocol, 23475, "答案错误", { a2c3tivity_id: actId, o2r3d: ord });
          b.answered.push(ord);
          grantItems(ctx, row.gain);
          incrementNationalTaskProgress(ctx, 4, 1);
          savePlayer(ctx);
          return okCode(protocol, 23475, { a2c3tivity_id: actId, o2r3d: ord });
        },
      },
      {
        id: 23476,
        status: "implemented",
        note: "领取灯谜累计答对奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.guess);
          const num = asInt(ctx.data?.n2u3m, 0);
          const { milestones } = getGuessConfig(ctx.config, actId);
          const ms = milestones.find((m) => m.num === num);
          if (!ms) return failCode(protocol, 23476, "档位不存在", { a2c3tivity_id: actId, n2u3m: num });
          const b = ensureGuessBucket(ctx, actId);
          if (b.accClaimed.includes(num)) return failCode(protocol, 23476, "奖励已领取", { a2c3tivity_id: actId, n2u3m: num });
          if (b.answered.length < num) return failCode(protocol, 23476, "答对题数不足", { a2c3tivity_id: actId, n2u3m: num });
          b.accClaimed.push(num);
          grantItems(ctx, ms.gain);
          savePlayer(ctx);
          return okCode(protocol, 23476, { a2c3tivity_id: actId, n2u3m: num });
        },
      },

      // --- 节日商店（y4y5_national_shop_cfg） ---
      {
        id: 23477,
        status: "implemented",
        note: "节日商店已购信息（y4y5_national_shop_cfg）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.nationalShop);
          const b = ensureNationalShopBucket(ctx, actId);
          const rows = getNationalShopRows(ctx.config, actId);
          const info = [];
          for (const r of rows) {
            const cnt = asInt(r.resetType === 1 ? b.dailyCounts[String(r.id)] : b.counts[String(r.id)], 0);
            if (cnt > 0) info.push({ i2d: r.id, n2u3m: cnt });
          }
          savePlayer(ctx);
          return fillReply(protocol, 23477, {
            a2c3tivity_id: actId,
            r2e3d_time_cfg: nowSec(ctx) + DAY_SEC,
            d2a3te_cfg: nowSec(ctx) + DEFAULT_DURATION_SEC,
            s2h3op_info: info,
          });
        },
      },
      {
        id: 23478,
        status: "implemented",
        note: "节日商店兑换商品",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.nationalShop);
          const shopId = asInt(ctx.data?.s2h3op_id, 0);
          const num = asInt(ctx.data?.n2u3m, 1);
          if (num <= 0 || num > 9999) return failCode(protocol, 23478, "购买数量无效", { a2c3tivity_id: actId, s2h3op_id: shopId, n2u3m: 0 });
          const row = getNationalShopRows(ctx.config, actId).find((r) => r.id === shopId);
          if (!row) return failCode(protocol, 23478, "商品不存在", { a2c3tivity_id: actId, s2h3op_id: shopId, n2u3m: 0 });
          const b = ensureNationalShopBucket(ctx, actId);
          const map = row.resetType === 1 ? b.dailyCounts : b.counts;
          const bought = asInt(map[String(shopId)], 0);
          if (row.limit > 0 && bought + num > row.limit) {
            return failCode(protocol, 23478, "超过限购数量", { a2c3tivity_id: actId, s2h3op_id: shopId, n2u3m: bought });
          }
          if (row.loss.length > 0 && !spendItems(ctx, scaleItems(row.loss, num))) {
            return failCode(protocol, 23478, "货币或道具不足", { a2c3tivity_id: actId, s2h3op_id: shopId, n2u3m: bought });
          }
          map[String(shopId)] = bought + num;
          grantItems(ctx, scaleItems(row.gain, num));
          savePlayer(ctx);
          return okCode(protocol, 23478, { a2c3tivity_id: actId, s2h3op_id: shopId, n2u3m: bought + num });
        },
      },

      // --- 庆典招募转盘 & 排行 ---
      {
        id: 23479,
        status: "implemented",
        note: "庆典招募奖池状态",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.enRecruit);
          const b = ensureEnRecruitBucket(ctx, actId);
          return fillReply(protocol, 23479, {
            a2c3tivity_id: actId,
            i2t3em_loss: [{ i2t3em_bid: EN_RECRUIT_ITEM_LOSS.id, i2t3em_num: EN_RECRUIT_ITEM_LOSS.num }],
            g2o3ld_loss: [{ i2t3em_bid: EN_RECRUIT_GOLD_LOSS.id, i2t3em_num: EN_RECRUIT_GOLD_LOSS.num }],
            m2o3re_loss: [{ i2t3em_bid: EN_RECRUIT_ITEM_LOSS.id, i2t3em_num: EN_RECRUIT_ITEM_LOSS.num * 10 }],
            m2o3re_gold_loss: [{ i2t3em_bid: EN_RECRUIT_GOLD_LOSS.id, i2t3em_num: EN_RECRUIT_GOLD_LOSS.num * 10 }],
            m2a3x_gold_times: EN_RECRUIT_MAX_GOLD_TIMES,
            m2a3x_times: 10,
            p2o3ol: EN_RECRUIT_POOL.map((p) => ({ i2t3em_bid: p.id, i2t3em_num: p.num, l2e3v: p.lev, p2o3s: p.pos })),
            t2i3mes_reward: EN_RECRUIT_MILESTONES.map((m) => ({ t2i3mes: m.times, g2a3in: toBidNumPairs(m.gain) })),
            g2o3ld_times: b.goldTimes,
            c2u3r_times: b.curTimes,
            r2e3ward: b.claimedMilestones.map((t) => ({ t2i3mes: t })),
          });
        },
      },
      {
        id: 23480,
        status: "implemented",
        note: "庆典招募抽奖（1次/10次 + 里程碑自动发奖 + 榜单与任务联动）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.enRecruit);
          const times = asInt(ctx.data?.t2i3mes, 1);
          if (times !== 1 && times !== 10) return failCode(protocol, 23480, "抽奖次数仅支持1或10", { a2c3tivity_id: actId });
          const b = ensureEnRecruitBucket(ctx, actId);
          const itemCost = [{ id: EN_RECRUIT_ITEM_LOSS.id, num: EN_RECRUIT_ITEM_LOSS.num * times }];
          let paidWithGold = false;
          if (!spendItems(ctx, itemCost)) {
            if (b.goldTimes + times > EN_RECRUIT_MAX_GOLD_TIMES) {
              return failCode(protocol, 23480, "抽奖道具不足且星钻次数达上限", { a2c3tivity_id: actId, g2o3ld_times: b.goldTimes, c2u3r_times: b.curTimes });
            }
            const goldCost = [{ id: EN_RECRUIT_GOLD_LOSS.id, num: EN_RECRUIT_GOLD_LOSS.num * times }];
            if (!spendItems(ctx, goldCost)) {
              return failCode(protocol, 23480, "星钻不足", { a2c3tivity_id: actId, g2o3ld_times: b.goldTimes, c2u3r_times: b.curTimes });
            }
            paidWithGold = true;
          }
          if (paidWithGold) b.goldTimes += times;
          const rolled = [];
          const grants = [];
          for (let i = 0; i < times; i++) {
            const idx = (b.curTimes + i) % EN_RECRUIT_POOL.length;
            const slot = EN_RECRUIT_POOL[idx];
            rolled.push({ i2t3em_bid: slot.id, i2t3em_num: slot.num, l2e3v: slot.lev, p2o3s: slot.pos });
            grants.push({ id: slot.id, num: slot.num });
          }
          b.curTimes += times;
          for (const ms of EN_RECRUIT_MILESTONES) {
            if (b.curTimes >= ms.times && !b.claimedMilestones.includes(ms.times)) {
              b.claimedMilestones.push(ms.times);
              grants.push(...ms.gain);
            }
          }
          grantItems(ctx, grants);
          incrementNationalTaskProgress(ctx, 3, times);
          const { acc, db } = getGlobal(ctx.store);
          upsertRankEntry(ensureObj(ensureObj(db, "enRecruitRanks"), String(actId)), ctx.player, b.curTimes, nowSec(ctx));
          saveGlobalDb(ctx.store, acc);
          savePlayer(ctx);
          return okCode(protocol, 23480, {
            a2c3tivity_id: actId,
            g2o3ld_times: b.goldTimes,
            l2i3st: rolled,
            c2u3r_times: b.curTimes,
            r2e3ward: b.claimedMilestones.map((t) => ({ t2i3mes: t })),
          });
        },
      },

      // --- 节日任务（y4y5_national_task_cfg） ---
      {
        id: 23481,
        status: "implemented",
        note: "节日任务列表查询（联动猜谜/抽奖）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.comTask);
          const { rows } = buildNationalTaskList(ctx, actId);
          savePlayer(ctx);
          return fillReply(protocol, 23481, {
            a2c3tivity_id: actId,
            t2a3sk_info: rows.map((r) => ({
              i2d: r.def.id,
              p2r3ocess: r.prog,
              i2s3_reward: r.claimed ? 1 : 0,
            })),
          });
        },
      },
      {
        id: 23483,
        status: "implemented",
        note: "领取节日任务奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.comTask);
          const taskId = asInt(ctx.data?.t2a3sk_id, 0);
          const { dc, tc, rows } = buildNationalTaskList(ctx, actId);
          const hit = rows.find((r) => r.def.id === taskId);
          if (!hit) return failCode(protocol, 23483, "任务不存在", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          if (hit.claimed) return failCode(protocol, 23483, "任务奖励已领取", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          if (hit.prog < hit.def.count) return failCode(protocol, 23483, "任务未完成", { a2c3tivity_id: actId, t2a3sk_id: taskId });
          if (hit.def.reset === 1) dc[String(taskId)] = 1;
          else tc[String(taskId)] = 1;
          grantItems(ctx, hit.def.award);
          savePlayer(ctx);
          return okCode(protocol, 23483, { a2c3tivity_id: actId, t2a3sk_id: taskId });
        },
      },

      // --- 庆典招募排行榜 & 奖励预览 ---
      {
        id: 23484,
        status: "implemented",
        note: "庆典招募排行榜（actCoreADb 跨玩家持久）",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.enRecruit);
          const b = ensureEnRecruitBucket(ctx, actId);
          const { acc, db } = getGlobal(ctx.store);
          const board = ensureObj(ensureObj(db, "enRecruitRanks"), String(actId));
          if (asInt(b.curTimes, 0) > 0) {
            upsertRankEntry(board, ctx.player, b.curTimes, nowSec(ctx));
            saveGlobalDb(ctx.store, acc);
          }
          const list = sortedRankList(board, 100);
          const selfEntry = list.find((r) => r.id === safePlayerBrief(ctx.player).id);
          return fillReply(protocol, 23484, {
            a2c3tivity_id: actId,
            l2i3st: list.map((r) => ({
              r2a3nk: r.rank,
              i2d: r.id,
              n2a3me: r.name,
              s2e3rver_id: r.serverId || 1,
              l2e3vel: r.lev,
              s2h3ow: r.show,
              o2f3ficer: r.officer,
              v2a3l: r.val,
              f2c: r.fc,
              t2i3me: r.time,
            })),
            s2e3lf_rank: selfEntry ? selfEntry.rank : 0,
            s2e3lf_val: selfEntry ? selfEntry.val : b.curTimes,
          });
        },
      },
      {
        id: 23485,
        status: "implemented",
        note: "庆典招募排行奖励档位与个人预计奖励",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.enRecruit);
          const b = ensureEnRecruitBucket(ctx, actId);
          const { db } = getGlobal(ctx.store);
          const board = ensureObj(ensureObj(db, "enRecruitRanks"), String(actId));
          const list = sortedRankList(board, 100);
          const selfEntry = list.find((r) => r.id === safePlayerBrief(ctx.player).id);
          const selfRank = selfEntry ? selfEntry.rank : 0;
          const bracket = selfRank > 0
            ? EN_RECRUIT_RANK_REWARDS.find((rw) => selfRank >= rw.min && selfRank <= rw.max)
            : null;
          return fillReply(protocol, 23485, {
            a2c3tivity_id: actId,
            l2i3mit: 1,
            l2i3st: EN_RECRUIT_RANK_REWARDS.map((rw) => ({
              m2i3n_rank: rw.min,
              m2a3x_rank: rw.max,
              r2e3ward: toBidNumPairs(rw.reward),
            })),
            s2e3lf_rank: selfRank,
            s2e3lf_val: b.curTimes,
            s2e3lf_reward: bracket ? toBidNumPairs(bracket.reward) : [],
          });
        },
      },

      // --- 累充豪礼 TJjl ---
      {
        id: 23486,
        status: "implemented",
        note: "累充循环豪礼信息",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.tjjl);
          const b = ensureTjjlBucket(ctx, actId);
          const earned = Math.min(TJJL_CFG.limit, Math.floor(asInt(b.money, 0) / TJJL_CFG.limitMoney));
          const getTimes = Math.max(0, earned - asInt(b.times, 0));
          savePlayer(ctx);
          return fillReply(protocol, 23486, {
            a2c3tivity_id: actId,
            l2i3mit_money: TJJL_CFG.limitMoney,
            l2i3mit: TJJL_CFG.limit,
            r2e3ward: toBidNumPairs(TJJL_CFG.reward),
            m2o3ney: b.money,
            g2e3t_times: getTimes,
            t2i3mes: b.times,
          });
        },
      },
      {
        id: 23487,
        status: "implemented",
        note: "领取累充循环豪礼",
        fn: async (ctx) => {
          const actId = actIdFrom(ctx, DEFAULT_ACT_IDS.tjjl);
          const b = ensureTjjlBucket(ctx, actId);
          const earned = Math.min(TJJL_CFG.limit, Math.floor(asInt(b.money, 0) / TJJL_CFG.limitMoney));
          if (asInt(b.times, 0) >= TJJL_CFG.limit) {
            return failCode(protocol, 23487, "已达最大领取次数", { a2c3tivity_id: actId, t2i3mes: b.times });
          }
          if (earned <= asInt(b.times, 0)) {
            return failCode(protocol, 23487, "累计充值金额不足", { a2c3tivity_id: actId, t2i3mes: b.times });
          }
          b.times = asInt(b.times, 0) + 1;
          grantItems(ctx, TJJL_CFG.reward);
          savePlayer(ctx);
          return okCode(protocol, 23487, { a2c3tivity_id: actId, t2i3mes: b.times });
        },
      },
    ];

    const coreCount = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    const missingCount = registerMissing(dispatch, deps, {
      clawOptionals: CLAW_OPTIONALS,
      ensureClawBucket,
    });
    const scheduler = deps?.scheduler || dispatch?.scheduler;
    if (scheduler && typeof scheduler.registerJob === "function") {
      scheduler.registerJob("act-core-a:daily-reset", {
        onDay(tickCtx) {
          const hub = tickCtx?.hub || deps?.hub || dispatch?.hub;
          if (!hub || typeof hub.forEachOnline !== "function") return;
          const sec = Math.floor((tickCtx?.nowMs ?? Date.now()) / 1000);
          hub.forEachOnline((onlineSession) => {
            const op = onlineSession?.player;
            if (!op) return;
            const fakeCtx = { player: op, config: deps?.config, serverNow: sec, now: tickCtx?.nowMs ?? Date.now() };
            hub.sendToPlayer(op.id, 23401, { a2c3tivity_list: buildActivityCatalog(fakeCtx) });
            hub.sendToPlayer(op.id, 23462, { a2c3tivity_id: DEFAULT_ACT_IDS.actGiveMc, i2d: 0 });
          });
        },
      });
    }
    return coreCount + missingCount;
  },
};
