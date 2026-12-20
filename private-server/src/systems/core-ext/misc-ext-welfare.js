// Player/City/Misc Ext — 点金、英雄集结、单骑救主、资源找回、旧版福利/累充/抽卡（28 个 handler）
import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  grantRewards,
  consumeRewards,
} from "../core/state.js";
import { playerInfo } from "../core/player.js";
import {
  getBucket,
  savePlayer,
  nowSec,
  todayKey,
  clampInt,
  toNum,
} from "../ext-helpers.js";

const PATH = "systems/core-ext/misc-ext-welfare.js";

function nextMidnightSec(nowMsVal) {
  const offset = 8 * 3600 * 1000;
  const shifted = Number(nowMsVal) + offset;
  const start = Math.floor(shifted / 86400000) * 86400000;
  return Math.floor((start + 86400000 - offset) / 1000);
}

function welfareBucket(player) {
  return getBucket(player, "miscExt", "welfare", () => ({
    goldHand: { day: "", counts: {} },
    heroAssemble: { lastDay: "", loginDays: 1, claimed: [] },
    singleRider: { day: "", maxScore: 0, todayScore: 0, claimed: [] },
    accChargeClaimed: [],
    honorClaimed: [],
    legacyLottery: { day: "", used: 0, items: [] },
    legacyBox: { score: 0, boxId: 0 },
    legacyWish: { day: "", stage: 1, selectId: 0, todayTimes: 0, goldTimes: 0, ensureTimes: 0, gifts: {} },
    legacyClaim23151: [],
    retrieve: { guaji: [], shilian: [], cbways: [] },
    lastShopAck: null,
    ack22208At: 0,
    ack23136At: 0,
  }));
}

function push11101(ctx) {
  if (!ctx || typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch { /* ignore */ }
}

function goldHandRow(config, type, level) {
  const wf = readConfig(config, "w4e5lfare_cfg") || {};
  const t3 = wf["3"] && wf["3"][String(type)];
  if (!t3 || typeof t3 !== "object") return null;
  for (const row of Object.values(t3)) {
    if (!row) continue;
    const lo = toInt(row.l2e3vel_lower, 0);
    const hi = toInt(row.l2e3vel_upper, 999);
    if (level >= lo && level <= hi) return row;
  }
  const rows = Object.values(t3);
  return rows[0] || null;
}

function ensureGoldHand(bucket, nowMsVal) {
  const day = todayKey(nowMsVal);
  if (!bucket.goldHand || bucket.goldHand.day !== day) {
    bucket.goldHand = { day, counts: {} };
  }
  return bucket.goldHand;
}

// 22202 点金信息读取（客户端入城必发）
function goldHandRead(ctx) {
  const bucket = welfareBucket(ctx.player);
  const nowMsVal = ctx.now || Date.now();
  const gh = ensureGoldHand(bucket, nowMsVal);
  const level = Math.max(1, toInt(ctx.player?.level, 1));
  const wf = readConfig(ctx.config, "w4e5lfare_cfg") || {};
  const t3 = wf["3"] || {};
  const types = Object.keys(t3).map((k) => toInt(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
  const r2e3ward = [];
  for (const type of types) {
    const row = goldHandRow(ctx.config, type, level);
    if (!row) continue;
    r2e3ward.push({
      t2y3pe: type,
      b2u3y: Math.max(0, toInt(gh.counts[String(type)], 0)),
      t2o3tal_times: Math.max(1, toInt(row.l2i3mit, 1)),
      r2a3te: 0,
    });
  }
  savePlayer(ctx);
  return { t2i3me: nextMidnightSec(nowMsVal), r2e3ward };
}

// 22203 执行点金
function goldHandExec(ctx) {
  const type = clampInt(ctx.data.t2y3pe, 1, 10);
  const bucket = welfareBucket(ctx.player);
  const gh = ensureGoldHand(bucket, ctx.now || Date.now());
  const level = Math.max(1, toInt(ctx.player?.level, 1));
  const row = goldHandRow(ctx.config, type, level);
  const curBuy = toInt(gh.counts[String(type)], 0);
  if (!row) return { r2e3s: 0, m2s3g: "点金档位不存在", t2y3pe: type, b2u3y: curBuy };
  const limit = Math.max(1, toInt(row.l2i3mit, 1));
  if (curBuy >= limit) return { r2e3s: 0, m2s3g: "今日次数已用完", t2y3pe: type, b2u3y: curBuy };
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { r2e3s: 0, m2s3g: "未进入角色", t2y3pe: type, b2u3y: curBuy };
  const cost = parseGain(String(row.l2o3ss || ""));
  if (cost.length > 0 && !consumeRewards(coreR.core, cost, ctx.config)) {
    return { r2e3s: 0, m2s3g: "消耗不足", t2y3pe: type, b2u3y: curBuy };
  }
  const gain = parseGain(String(row.g2a3in || ""));
  if (gain.length > 0) grantRewards(coreR.core, gain, ctx.config);
  const nextBuy = curBuy + 1;
  gh.counts[String(type)] = nextBuy;
  savePlayer(ctx);
  push11101(ctx);
  return { r2e3s: 1, m2s3g: "ok", t2y3pe: type, b2u3y: nextBuy };
}

// 22208 每日特惠/首充界面通知（无 S2C 回包）
function ack22208(ctx) {
  const bucket = welfareBucket(ctx.player);
  bucket.ack22208At = nowSec(ctx);
  savePlayer(ctx);
  return null;
}

function ensureHeroAssemble(bucket, config, nowMsVal) {
  const wf = readConfig(config, "w4e5lfare_cfg") || {};
  const maxDays = Math.max(1, toInt(wf["1"]?.["26"]?.v2a3lue, 64));
  const day = todayKey(nowMsVal);
  if (!bucket.heroAssemble || typeof bucket.heroAssemble !== "object") {
    bucket.heroAssemble = { lastDay: day, loginDays: 1, claimed: [] };
  }
  const ha = bucket.heroAssemble;
  if (!Array.isArray(ha.claimed)) ha.claimed = [];
  if (!ha.lastDay) {
    ha.lastDay = day;
    ha.loginDays = Math.max(1, toInt(ha.loginDays, 1));
  } else if (ha.lastDay !== day) {
    ha.lastDay = day;
    ha.loginDays = Math.min(maxDays, Math.max(1, toInt(ha.loginDays, 1)) + 1);
  }
  return { ha, maxDays };
}

// 22235 英雄集结登录奖励读取
function heroAssembleRead(ctx) {
  const bucket = welfareBucket(ctx.player);
  const { ha } = ensureHeroAssemble(bucket, ctx.config, ctx.now || Date.now());
  savePlayer(ctx);
  return {
    day: clampInt(ha.loginDays, 1, 255),
    reward: ha.claimed.map((id) => ({ id: toInt(id, 0) })),
  };
}

// 22236 英雄集结一键领奖
function heroAssembleClaim(ctx) {
  const bucket = welfareBucket(ctx.player);
  const { ha } = ensureHeroAssemble(bucket, ctx.config, ctx.now || Date.now());
  const wf = readConfig(ctx.config, "w4e5lfare_cfg") || {};
  const table = wf["15"] || {};
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { res: 0, msg: "未进入角色", reward: [] };
  const newly = [];
  for (const row of Object.values(table)) {
    if (!row) continue;
    const d = toInt(row.d2a3y, 0);
    if (d <= 0 || d > ha.loginDays || ha.claimed.includes(d)) continue;
    const gain = parseGain(String(row.g2a3in || ""));
    if (gain.length > 0) grantRewards(coreR.core, gain, ctx.config);
    ha.claimed.push(d);
    newly.push(d);
  }
  if (newly.length === 0) {
    return { res: 0, msg: "暂无可领取奖励", reward: [] };
  }
  savePlayer(ctx);
  push11101(ctx);
  return {
    res: 1,
    msg: "ok",
    reward: newly.map((id) => ({ id })),
  };
}

function accChargeRows(config) {
  const tbl = readConfig(config, "c4h5arge_cfg") || {};
  return (tbl["3"] && typeof tbl["3"] === "object") ? tbl["3"] : {};
}

function playerChargeTotal(core) {
  return Math.max(toNum(core?.chargeGold, 0), toNum(core?.charge, 0));
}

// 21102 旧版累充奖励列表
function accChargeList(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const bucket = welfareBucket(ctx.player);
  const claimed = Array.isArray(bucket.accChargeClaimed) ? bucket.accChargeClaimed : [];
  return {
    a2c3c_charge: playerChargeTotal(coreR?.core),
    r2e3ward_list: claimed.map((id) => ({ r2e3ward_id: toInt(id, 0) })),
  };
}

// 21103 旧版累充领奖（c4h5arge_cfg[3]）
function accChargeClaim(ctx) {
  const rewardId = toInt(ctx.data.r2e3ward_id, 0);
  const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, r2e3ward_id: rewardId });
  const row = accChargeRows(ctx.config)[String(rewardId)];
  if (!row) return fail("奖励档位不存在");
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return fail("未进入角色");
  const bucket = welfareBucket(ctx.player);
  if (!Array.isArray(bucket.accChargeClaimed)) bucket.accChargeClaimed = [];
  if (bucket.accChargeClaimed.includes(rewardId)) return fail("奖励已领取");
  const need = toInt(row.a2c3c_gold, 0);
  if (playerChargeTotal(coreR.core) < need) return fail("累充额度不足");
  const gain = parseGain(String(row.a2c3c_goods || ""));
  if (gain.length > 0) grantRewards(coreR.core, gain, ctx.config);
  bucket.accChargeClaimed.push(rewardId);
  savePlayer(ctx);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "ok", r2e3ward_id: rewardId };
}

// 21106 旧版里程碑荣誉奖励列表
function honorList(ctx) {
  const bucket = welfareBucket(ctx.player);
  const claimed = Array.isArray(bucket.honorClaimed) ? bucket.honorClaimed : [];
  return {
    o2p3en_status: 1,
    r2e3ward_list: claimed.map((id) => ({ r2e3ward_id: toInt(id, 0) })),
    t2y3pe_list: [],
  };
}

// 21107 旧版里程碑荣誉领奖（无有效解锁条件时安全拒绝）
function honorClaim(ctx) {
  const rewardId = toInt(ctx.data.r2e3ward_id, 0);
  const bucket = welfareBucket(ctx.player);
  if (!Array.isArray(bucket.honorClaimed)) bucket.honorClaimed = [];
  if (bucket.honorClaimed.includes(rewardId)) {
    return { c2o3de: 0, m2s3g: "奖励已领取", r2e3ward_id: rewardId };
  }
  return { c2o3de: 0, m2s3g: "暂未达成领取条件", r2e3ward_id: rewardId };
}

// 21206 旧版商店确认（无 S2C 回包）
function shopAck21206(ctx) {
  const bucket = welfareBucket(ctx.player);
  bucket.lastShopAck = { shopId: toInt(ctx.data.s2h3op_id, 0), at: nowSec(ctx) };
  savePlayer(ctx);
  return null;
}

function ensureLegacyLottery(bucket, nowMsVal) {
  const day = todayKey(nowMsVal);
  if (!bucket.legacyLottery || bucket.legacyLottery.day !== day) {
    bucket.legacyLottery = { day, used: 0, items: [] };
  }
  return bucket.legacyLottery;
}

// 23126 旧版每日抽奖信息
function legacyLotteryInfo(ctx) {
  const bucket = welfareBucket(ctx.player);
  const st = ensureLegacyLottery(bucket, ctx.now || Date.now());
  return {
    p2o3ol_id: 1,
    d2a3ily_num: 3,
    u2s3e_num: clampInt(st.used, 0, 127),
    l2i3st: Array.isArray(st.items) ? st.items : [],
    i2s3_new: 0,
  };
}

// 23127 旧版每日抽奖
function legacyLotteryDraw(ctx) {
  const count = clampInt(ctx.data.c2o3unt || 1, 1, 10);
  const bucket = welfareBucket(ctx.player);
  const st = ensureLegacyLottery(bucket, ctx.now || Date.now());
  if (st.used + count > 3) return { c2o3de: 0, m2s3g: "今日次数不足" };
  st.used += count;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 23128 旧版宝箱积分查询
function legacyBoxInfo(ctx) {
  const bucket = welfareBucket(ctx.player);
  return {
    s2c3ore: Math.max(0, toInt(bucket.legacyBox?.score, 0)),
    b2o3x_id: clampInt(bucket.legacyBox?.boxId, 0, 127),
  };
}

// 23129 旧版宝箱开启
function legacyBoxDraw(ctx) {
  const count = clampInt(ctx.data.c2o3unt || 1, 1, 10);
  const bucket = welfareBucket(ctx.player);
  if (!bucket.legacyBox) bucket.legacyBox = { score: 0, boxId: 0 };
  bucket.legacyBox.score = Math.min(100000, toInt(bucket.legacyBox.score, 0) + count);
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", s2c3ore: bucket.legacyBox.score };
}

// 23130 旧版宝箱阶段领奖
function legacyBoxClaim(ctx) {
  const bucket = welfareBucket(ctx.player);
  if (!bucket.legacyBox) bucket.legacyBox = { score: 0, boxId: 0 };
  const nextBox = toInt(bucket.legacyBox.boxId, 0) + 1;
  const need = nextBox * 10;
  if (toInt(bucket.legacyBox.score, 0) < need) {
    return {
      c2o3de: 0,
      m2s3g: "积分不足",
      s2c3ore: toInt(bucket.legacyBox.score, 0),
      b2o3x_id: clampInt(bucket.legacyBox.boxId, 0, 127),
    };
  }
  bucket.legacyBox.boxId = nextBox;
  savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    s2c3ore: bucket.legacyBox.score,
    b2o3x_id: clampInt(bucket.legacyBox.boxId, 0, 127),
  };
}

// 23136 超值首充红点确认（无 S2C 回包）
function ack23136(ctx) {
  const bucket = welfareBucket(ctx.player);
  bucket.ack23136At = nowSec(ctx);
  savePlayer(ctx);
  return null;
}

function ensureLegacyWish(bucket, nowMsVal) {
  const day = todayKey(nowMsVal);
  if (!bucket.legacyWish || typeof bucket.legacyWish !== "object") {
    bucket.legacyWish = { day, stage: 1, selectId: 0, todayTimes: 0, goldTimes: 0, ensureTimes: 0, gifts: {} };
  }
  if (bucket.legacyWish.day !== day) {
    bucket.legacyWish.day = day;
    bucket.legacyWish.todayTimes = 0;
  }
  if (!bucket.legacyWish.gifts || typeof bucket.legacyWish.gifts !== "object") bucket.legacyWish.gifts = {};
  return bucket.legacyWish;
}

// 23141 旧版心愿招募读取
function legacyWishRead(ctx) {
  const bucket = welfareBucket(ctx.player);
  const nowMsVal = ctx.now || Date.now();
  const w = ensureLegacyWish(bucket, nowMsVal);
  return {
    s2t3age: clampInt(w.stage || 1, 1, 10),
    s2e3lect_id: toInt(w.selectId, 0),
    t2o3day_times: toInt(w.todayTimes, 0),
    i2s3_use_gold: 0,
    g2o3ld_times: toInt(w.goldTimes, 0),
    e2n3sure_times: toInt(w.ensureTimes, 0),
    n2e3xt_sec: nextMidnightSec(nowMsVal),
    l2i3st: Object.entries(w.gifts).map(([gid, cnt]) => ({ g2i3ft_id: toInt(gid, 0), b2u3y_times: toInt(cnt, 0) })),
  };
}

// 23142 旧版心愿招募抽奖
function legacyWishDraw(ctx) {
  const times = clampInt(ctx.data.t2i3mes || 1, 1, 10);
  const stage = clampInt(ctx.data.s2t3age || 1, 1, 10);
  const bucket = welfareBucket(ctx.player);
  const w = ensureLegacyWish(bucket, ctx.now || Date.now());
  w.stage = stage;
  w.todayTimes = toInt(w.todayTimes, 0) + times;
  w.ensureTimes = toInt(w.ensureTimes, 0) + times;
  savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    t2i3mes: times,
    t2o3day_times: w.todayTimes,
    g2o3ld_times: toInt(w.goldTimes, 0),
    e2n3sure_times: w.ensureTimes,
    s2t3age: stage,
  };
}

// 23143 旧版心愿招募选择目标
function legacyWishSelect(ctx) {
  const baseId = toInt(ctx.data.b2a3se_id, 0);
  const stage = clampInt(ctx.data.s2t3age || 1, 1, 10);
  const bucket = welfareBucket(ctx.player);
  const w = ensureLegacyWish(bucket, ctx.now || Date.now());
  if (baseId <= 0) return { c2o3de: 0, m2s3g: "目标无效", b2a3se_id: 0, s2t3age: stage };
  w.selectId = baseId;
  w.stage = stage;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", b2a3se_id: baseId, s2t3age: stage };
}

// 23144 旧版心愿礼包记录
function legacyWishGift(ctx) {
  const giftId = toInt(ctx.data.g2i3ft_id, 0);
  const stage = clampInt(ctx.data.s2t3age || 1, 1, 10);
  const bucket = welfareBucket(ctx.player);
  const w = ensureLegacyWish(bucket, ctx.now || Date.now());
  const key = String(giftId);
  const bought = toInt(w.gifts[key], 0);
  if (giftId <= 0 || bought >= 1) {
    return { c2o3de: 0, m2s3g: "无法购买", g2i3ft_id: giftId, b2u3y_times: bought, s2t3age: stage };
  }
  w.gifts[key] = bought + 1;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", g2i3ft_id: giftId, b2u3y_times: bought + 1, s2t3age: stage };
}

function ensureSingleRider(bucket, nowMsVal) {
  const day = todayKey(nowMsVal);
  if (!bucket.singleRider || typeof bucket.singleRider !== "object") {
    bucket.singleRider = { day, maxScore: 0, todayScore: 0, claimed: [] };
  }
  const sr = bucket.singleRider;
  if (!Array.isArray(sr.claimed)) sr.claimed = [];
  if (sr.day !== day) {
    sr.day = day;
    sr.todayScore = 0;
    sr.claimed = [];
  }
  return sr;
}

// 23145 单骑救主小游戏状态读取
function singleRiderRead(ctx) {
  const bucket = welfareBucket(ctx.player);
  const sr = ensureSingleRider(bucket, ctx.now || Date.now());
  return {
    m2a3x_score: Math.max(0, toInt(sr.maxScore, 0)),
    t2o3day_score: Math.max(0, toInt(sr.todayScore, 0)),
    r2e3warded_list: sr.claimed.map((id) => ({ r2e3ward_id: toInt(id, 0) })),
  };
}

// 23146 单骑救主提交分数
function singleRiderSubmit(ctx) {
  const score = toInt(ctx.data.s2c3ore, -1);
  const bucket = welfareBucket(ctx.player);
  const sr = ensureSingleRider(bucket, ctx.now || Date.now());
  if (score < 0 || score > 100000) {
    return { c2o3de: 0, m2s3g: "分数非法", m2a3x_score: sr.maxScore, t2o3day_score: sr.todayScore };
  }
  if (score > toInt(sr.maxScore, 0)) sr.maxScore = score;
  if (score > toInt(sr.todayScore, 0)) sr.todayScore = score;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", m2a3x_score: sr.maxScore, t2o3day_score: sr.todayScore };
}

// 23147 单骑救主领取分数宝箱（s4i5ngle_rider_cfg[3]）
function singleRiderClaim(ctx) {
  const id = toInt(ctx.data.i2d, 0);
  const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, i2d: id });
  const cfg = readConfig(ctx.config, "s4i5ngle_rider_cfg") || {};
  const row = cfg["3"] && cfg["3"][String(id)];
  if (!row) return fail("宝箱不存在");
  const bucket = welfareBucket(ctx.player);
  const sr = ensureSingleRider(bucket, ctx.now || Date.now());
  if (sr.claimed.includes(id)) return fail("宝箱已领取");
  const need = toInt(row.s2c3ore, 0);
  if (toInt(sr.todayScore, 0) < need) return fail(`今日分数不足（需要${need}）`);
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return fail("未进入角色");
  const gain = parseGain(String(row.g2a3in || ""));
  if (gain.length > 0) grantRewards(coreR.core, gain, ctx.config);
  sr.claimed.push(id);
  savePlayer(ctx);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "ok", i2d: id };
}

// 23151 旧版里程碑领取占位
function legacyClaim23151(ctx) {
  const id = toInt(ctx.data.i2d, 0);
  const bucket = welfareBucket(ctx.player);
  if (!Array.isArray(bucket.legacyClaim23151)) bucket.legacyClaim23151 = [];
  if (id <= 0 || bucket.legacyClaim23151.includes(id)) {
    return { c2o3de: 0, m2s3g: id <= 0 ? "参数错误" : "已领取", i2d: id };
  }
  bucket.legacyClaim23151.push(id);
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", i2d: id };
}

function retrieveList(ctx, kind) {
  const bucket = welfareBucket(ctx.player);
  const list = Array.isArray(bucket.retrieve?.[kind]) ? bucket.retrieve[kind] : [];
  const now = nowSec(ctx);
  return { l2i3st: list.filter((it) => !it.e2x3pire_sec || toInt(it.e2x3pire_sec, 0) > now) };
}

// 27502 资源找回领取（校验 pending 条目并扣消耗发奖）
function retrieveClaim(ctx) {
  const sec = toInt(ctx.data.s2e3c, 0);
  const id = toInt(ctx.data.i2d, 0);
  const arg = toInt(ctx.data.a2r3g, 0);
  const fail = (msg) => ({
    c2o3de: 0,
    m2s3g: msg,
    s2u3m_goods: [],
    l2o3ss: [],
    s2e3c: sec,
    i2d: id,
    a2r3g: arg,
    h2a3d_buy_count: 0,
  });
  const bucket = welfareBucket(ctx.player);
  const key = id === 2 ? "shilian" : id === 3 ? "cbways" : "guaji";
  const list = Array.isArray(bucket.retrieve?.[key]) ? bucket.retrieve[key] : [];
  const item = list.find((it) => toInt(it.s2e3c, 0) === sec && (!arg || toInt(it.d2u3n_id ?? it.a2r3g, 0) === arg));
  if (!item) return fail("无可找回记录");
  const now = nowSec(ctx);
  if (item.e2x3pire_sec && toInt(item.e2x3pire_sec, 0) <= now) return fail("找回记录已过期");
  const maxBuy = Math.max(1, toInt(item.l2e3ft_free_times, 0) + toInt(item.l2e3ft_buy_count, 1));
  const had = toInt(item.h2a3d_buy_count, 0);
  if (had >= maxBuy) return fail("已全部找回");
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return fail("未进入角色");
  const lossPairs = Array.isArray(item.l2o3ss)
    ? item.l2o3ss.map((x) => ({ id: toInt(x.g2o3ods_id, 0), num: toInt(x.n2u3m, 0) }))
    : [];
  const needLoss = had >= toInt(item.l2e3ft_free_times, 0) ? lossPairs : [];
  if (needLoss.length > 0 && !consumeRewards(coreR.core, needLoss, ctx.config)) {
    return fail("消耗不足");
  }
  const awardPairs = Array.isArray(item.a2w3ard)
    ? item.a2w3ard.map((x) => ({ id: toInt(x.g2o3ods_id, 0), num: toInt(x.n2u3m, 0) }))
    : [];
  if (awardPairs.length > 0) grantRewards(coreR.core, awardPairs, ctx.config);
  item.h2a3d_buy_count = had + 1;
  savePlayer(ctx);
  push11101(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    s2u3m_goods: awardPairs.map((x) => ({ g2o3ods_id: x.id, n2u3m: x.num })),
    l2o3ss: lossPairs.map((x) => ({ g2o3ods_id: x.id, n2u3m: x.num })),
    s2e3c: sec,
    i2d: id,
    a2r3g: arg,
    h2a3d_buy_count: item.h2a3d_buy_count,
  };
}

export const MISC_WELFARE_HANDLERS = [
  { id: 21102, fn: accChargeList, status: "implemented", path: PATH, note: "旧版累充奖励列表读取" },
  { id: 21103, fn: accChargeClaim, status: "implemented", path: PATH, note: "旧版累充奖励领取（c4h5arge_cfg[3]）" },
  { id: 21106, fn: honorList, status: "partial", path: PATH, note: "旧版里程碑荣誉奖励列表" },
  { id: 21107, fn: honorClaim, status: "partial", path: PATH, note: "旧版里程碑荣誉领取（无配置条件安全拒绝）" },
  { id: 21206, fn: shopAck21206, status: "partial", path: PATH, note: "旧版商店确认（xkpro 无 s1toc2 回包）" },
  { id: 22202, fn: goldHandRead, status: "implemented", path: PATH, note: "点金状态读取（w4e5lfare_cfg[3]，每日重置）" },
  { id: 22203, fn: goldHandExec, status: "implemented", path: PATH, note: "执行点金（免费/付费，扣耗发金币）" },
  { id: 22208, fn: ack22208, status: "partial", path: PATH, note: "每日特惠/首充通知确认（xkpro 无 s1toc2 回包）" },
  { id: 22235, fn: heroAssembleRead, status: "implemented", path: PATH, note: "英雄集结登录天数与已领列表（w4e5lfare_cfg[15]）" },
  { id: 22236, fn: heroAssembleClaim, status: "implemented", path: PATH, note: "英雄集结一键领取可领天数奖励" },
  { id: 23126, fn: legacyLotteryInfo, status: "partial", path: PATH, note: "旧版每日抽奖信息" },
  { id: 23127, fn: legacyLotteryDraw, status: "partial", path: PATH, note: "旧版每日抽奖次数扣减" },
  { id: 23128, fn: legacyBoxInfo, status: "partial", path: PATH, note: "旧版宝箱积分查询" },
  { id: 23129, fn: legacyBoxDraw, status: "partial", path: PATH, note: "旧版宝箱积分累计" },
  { id: 23130, fn: legacyBoxClaim, status: "partial", path: PATH, note: "旧版宝箱阶段领奖（按积分防重）" },
  { id: 23136, fn: ack23136, status: "partial", path: PATH, note: "超值首充通知确认（xkpro 无 s1toc2 回包）" },
  { id: 23141, fn: legacyWishRead, status: "partial", path: PATH, note: "旧版心愿招募状态读取" },
  { id: 23142, fn: legacyWishDraw, status: "partial", path: PATH, note: "旧版心愿招募计数推进" },
  { id: 23143, fn: legacyWishSelect, status: "partial", path: PATH, note: "旧版心愿招募目标选择" },
  { id: 23144, fn: legacyWishGift, status: "partial", path: PATH, note: "旧版心愿招募礼包购买记录" },
  { id: 23145, fn: singleRiderRead, status: "implemented", path: PATH, note: "单骑救主状态读取（每日重置）" },
  { id: 23146, fn: singleRiderSubmit, status: "implemented", path: PATH, note: "单骑救主提交分数并更新最高/今日分" },
  { id: 23147, fn: singleRiderClaim, status: "implemented", path: PATH, note: "单骑救主领取分数宝箱（s4i5ngle_rider_cfg[3]）" },
  { id: 23151, fn: legacyClaim23151, status: "partial", path: PATH, note: "旧版里程碑领取幂等记录" },
  { id: 27501, fn: (ctx) => retrieveList(ctx, "guaji"), status: "partial", path: PATH, note: "挂机资源找回列表（默认空列表，按过期时间过滤）" },
  { id: 27502, fn: retrieveClaim, status: "partial", path: PATH, note: "资源找回领取（校验 pending 记录与过期时间，扣耗发奖）" },
  { id: 27503, fn: (ctx) => retrieveList(ctx, "shilian"), status: "partial", path: PATH, note: "试炼副本资源找回列表" },
  { id: 27504, fn: (ctx) => retrieveList(ctx, "cbways"), status: "partial", path: PATH, note: "迷宫资源找回列表" },
];
