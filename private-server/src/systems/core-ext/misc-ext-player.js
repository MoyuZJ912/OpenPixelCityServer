// Player/City/Misc Ext — 玩家资料/装扮/红点/背包碎片与合成/兑换码/推送开关（22 个 handler）
// 复用 core/player.js 已导出但未注册的 bubbleList/iconList/frameList/titleList/profileInfo/saveRed。
import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  findBagItem,
  removeBagItem,
  bagCount,
  removeBagByBase,
  addBagItem,
  addHeroByBase,
  itemConfig,
  grantRewards,
  consumeCurrency,
  addCurrency,
  bagItemView,
  bagTypeForBase,
} from "../core/state.js";
import {
  bubbleList,
  iconList,
  frameList,
  titleList,
  profileInfo,
  saveRed,
  playerInfo,
} from "../core/player.js";
import {
  getBucket,
  savePlayer,
  nowSec,
  toNum,
  clampInt,
  safePlayerBrief,
} from "../ext-helpers.js";

const PATH = "systems/core-ext/misc-ext-player.js";

const LOCAL_CDKS = Object.freeze({
  WELCOME2026: [{ id: 1, num: 500 }, { id: 2, num: 50000 }],
  PIXELCITY: [{ id: 1, num: 300 }, { id: 20110201, num: 10 }],
  VIPGIFT: [{ id: 1, num: 200 }, { id: 20110104, num: 5 }],
});

function playerBucket(player) {
  return getBucket(player, "miscExt", "player", () => ({
    redeemedCdks: [],
    lastChargeCheck: null,
    ack11126At: 0,
    pushToken: "",
    pushSwitches: {},
    popupQueries: [],
  }));
}

function push11101(ctx) {
  if (!ctx || typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch { /* ignore */ }
}

function pushBagSync(ctx, removed, changed) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const core = ctx.player?.state?.core;
    const remByType = new Map();
    for (const it of removed) {
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!remByType.has(t)) remByType.set(t, []);
      remByType.get(t).push({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) });
    }
    for (const [t, l2i3st] of remByType) ctx.send(11304, { t2y3pe: t, l2i3st });
    const chgByType = new Map();
    for (const it of changed) {
      if (!it || !core || !findBagItem(core, it.i2d)) continue;
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!chgByType.has(t)) chgByType.set(t, []);
      chgByType.get(t).push(bagItemView(it));
    }
    for (const [t, l2i3st] of chgByType) ctx.send(11303, { t2y3pe: t, l2i3st });
  } catch { /* ignore */ }
}

export function findTargetPlayer(ctx, targetId) {
  const tid = toNum(targetId, 0);
  if (!tid || tid === toNum(ctx.player?.id, 0)) return ctx.player;
  if (ctx.store && typeof ctx.store.getPlayer === "function") {
    const found = ctx.store.getPlayer(tid);
    if (found) return found;
  }
  return null;
}

function mapHeroView(h, owner) {
  return {
    i2d: toInt(h?.i2d, 0),
    b2a3se_id: toInt(h?.b2a3se_id, 0),
    s2t3age: toInt(h?.s2t3age, 0),
    l2e3vel: Math.max(1, toInt(h?.l2e3vel, 1)),
    c2o3lor: toInt(h?.c2o3lor, 3),
    c2a3reer: toInt(h?.c2a3reer, 1),
    r2e3alm: toInt(h?.r2e3alm, 1),
    s2t3ar: Math.max(1, toInt(h?.s2t3ar, 1)),
    f2c: toNum(h?.f2c, 0),
    a2t3tr_list: Array.isArray(h?.a2t3tr_list) ? h.a2t3tr_list : [],
    r2a3nk: toInt(h?.r2a3nk, 0),
    r2u3ne_list: Array.isArray(h?.r2u3ne_list) ? h.r2u3ne_list : [],
    p2l3ayer_name: String(owner?.name || ""),
    p2l3ayer_id: toNum(owner?.id, 0),
    j2x3_list: Array.isArray(h?.j2x3_list) ? h.j2x3_list : [],
    l2i3nk_id: toInt(h?.l2i3nk_id, 0),
    l2i3nk_weapon: toInt(h?.l2i3nk_weapon, 0),
    g2e3ar_list: Array.isArray(h?.g2e3ar_list) ? h.g2e3ar_list : [],
    e2x3tra_attr: Array.isArray(h?.e2x3tra_attr) ? h.e2x3tra_attr : [],
    y2h3_active: toInt(h?.y2h3_active, 0),
    y2h3_level: toInt(h?.y2h3_level, 0),
    y2h3_star: toInt(h?.y2h3_star, 0),
  };
}

// 11106 查看玩家资料卡/阵容
function inspectPlayer(ctx) {
  const targetId = toNum(ctx.data.p2l3ayer_id, 0);
  const backType = clampInt(ctx.data.t2y3pe, 0, 127);
  const target = findTargetPlayer(ctx, targetId) || ctx.player;
  const r = ensureCore(target, ctx.config);
  const core = r?.core || {};
  const brief = safePlayerBrief(target);
  const heroes = (core.heroes?.list || []).slice(0, 6);
  const h2e3ro_list = heroes.map((h) => mapHeroView(h, target));
  const p2o3s_list = heroes.map((h, i) => ({
    p2o3s: i + 1,
    i2d: toInt(h.i2d, 0),
    h2n3_base_id: 0,
  }));
  const shows = Array.isArray(core.profile?.shows)
    ? core.profile.shows.map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") }))
    : [];
  return {
    p2l3ayer_id: brief.id,
    n2a3me: brief.name,
    s2e3x: brief.sex,
    r2e3g_pf: String(ctx.account?.channel || ""),
    s2r3v_id: toInt(core.serverId, 1),
    location: "",
    l2e3v: brief.level,
    f2c: toNum(core.f2c, 0) || brief.fc,
    g2u3ild_name: brief.guildName || String(core.guildName || ""),
    g2u3ild_id: brief.guildId,
    g2u3ild_post: 0,
    h2e3ro_list,
    s2h3ow: shows,
    o2f3ficer: toInt(target?.state?.economy?.officer?.level, 0),
    p2o3s_list,
    b2e3ast_list: [],
    b2l3ess_stage: 0,
    l2o3vers: [],
    b2a3ck_type: backType,
  };
}

// 11115 充值档位校验通知（不发币，只校验配置并记录意图）
function chargeCheck(ctx) {
  const chargeId = toInt(ctx.data.c2h3arge_id, 0);
  const tbl = readConfig(ctx.config, "c4h5arge_cfg");
  const exists = Boolean(tbl && tbl["1"] && tbl["1"][String(chargeId)]);
  if (!exists) return { c2o3de: 0, m2s3g: "充值档位不存在" };
  const bucket = playerBucket(ctx.player);
  bucket.lastChargeCheck = { chargeId, at: nowSec(ctx) };
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11118 读取已保存红点标记
function readReds(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  const reds = Array.isArray(r?.core?.reds) ? r.core.reds : [];
  return { l2i3st: reds.map((v) => ({ v2a3l: toInt(v, 0) })) };
}

// 11120 玩家详细战力拆解
function powerBreakdown(ctx) {
  const target = findTargetPlayer(ctx, ctx.data.p2l3ayer_id) || ctx.player;
  const r = ensureCore(target, ctx.config);
  const core = r?.core || {};
  const brief = safePlayerBrief(target);
  const heroes = (core.heroes?.list || []).slice(0, 6);
  const heroFc = heroes.reduce((s, h) => s + Math.max(0, toNum(h?.f2c, 0)), 0);
  const shows = Array.isArray(core.profile?.shows)
    ? core.profile.shows.map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") }))
    : [];
  return {
    l2i3st: [{
      p2l3ayer_id: brief.id,
      n2a3me: brief.name,
      s2r3v_id: toInt(core.serverId, 1),
      l2e3v: brief.level,
      f2c: toNum(core.f2c, 0) || heroFc || brief.fc,
      s2h3ow: shows,
      p2o3s_list: heroes.map((h, i) => ({ p2o3s: i + 1, i2d: toInt(h.i2d, 0) })),
      b2l3ess_stage: 0,
      b2l3ess_level: 0,
      m2a3ster_level: 0,
      h2e3ro_fc: heroFc,
      h2e3ro_list: heroes.map((h) => mapHeroView(h, target)),
      e2q3uip_fc: 0,
      e2q3uip_list: [],
      a2w3aken_fc: 0,
      a2w3aken_list: [],
      j2x3_fc: 0,
      j2x3_melt_step: 0,
      j2x3_melt_lev: 0,
      j2x3_lev: 0,
      j2a3de_fc: 0,
      j2a3de_list: [],
      g2u3ild_kj_fc: 0,
      g2u3ild_kj_list: [],
      b2e3ast_fc: 0,
      b2e3ast_list: [],
      b2e3ast_related_list: [],
      b2e3ast_unlock: 0,
      s2t3ar_fc: 0,
      s2t3ar_map_list: [],
      e2m3aki_fc: 0,
      e2m3aki_list: [],
      m2a3trix_fc: 0,
      m2a3trix_group_list: [],
      g2e3ar_fc: 0,
      g2e3ar_list: [],
      g2e3ar_tj: [],
      l2o3ver_fc: 0,
      l2o3ver_list: [],
      l2o3ver_unlock: 0,
      l2o3ver_tj: [],
      h2e3nshin_fc: 0,
      h2e3nshin_lvl: 0,
      h2e3nshin_ju_ling_lvl: 0,
      h2e3nshin_ju_ling_acc_exp: 0,
      h2e3nshin_trammels_list: [],
      a2c3t_list: [],
      y2h3_average_lvl: 0,
    }],
  };
}

// 11121 客服/防沉迷/公众号弹窗配置（本地私服关闭弹窗）
function customerPopupCfg(ctx) {
  return {
    client_flag: clampInt(ctx.data.client_flag, -128, 127),
    is_check: 0,
    list: [],
  };
}

// 11125 账号状态查询
function accountStatus() {
  return { status: 0 };
}

// 11126 账号状态确认
function accountAck(ctx) {
  const bucket = playerBucket(ctx.player);
  bucket.ack11126At = nowSec(ctx);
  savePlayer(ctx);
  return { code: 1, msg: "ok" };
}

function pickWeightedHero(ruleRows) {
  let total = 0;
  for (const r of ruleRows) total += Math.max(0, toInt(r.w2e3ight, 0));
  if (total <= 0) return ruleRows[0] || null;
  let roll = Math.random() * total;
  for (const r of ruleRows) {
    roll -= Math.max(0, toInt(r.w2e3ight, 0));
    if (roll <= 0) return r;
  }
  return ruleRows[ruleRows.length - 1] || null;
}

// 11307 英雄碎片合成
function combineHeroShards(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { l2i3st: [], c2o3de: 0, m2s3g: "未进入角色" };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  if (reqList.length === 0) return { l2i3st: [], c2o3de: 0, m2s3g: "参数为空" };
  const comb = readConfig(ctx.config, "c4o5mb_cfg") || {};
  const t1 = comb["1"] || {};
  const t2 = comb["2"] || {};
  const rulesById = new Map();
  for (const row of Object.values(t2)) {
    if (!row) continue;
    const rid = toInt(row.r2u3le_id, 0);
    if (!rulesById.has(rid)) rulesById.set(rid, []);
    rulesById.get(rid).push(row);
  }
  const planned = [];
  for (const entry of reqList) {
    const uid = toInt(entry?.i2d, 0);
    const count = toInt(entry?.n2u3m, 0);
    if (uid <= 0 || count <= 0) return { l2i3st: [], c2o3de: 0, m2s3g: "数量非法" };
    const bagIt = findBagItem(core, uid);
    if (!bagIt) return { l2i3st: [], c2o3de: 0, m2s3g: "碎片不存在" };
    const baseId = toInt(bagIt.b2a3se_id, 0);
    const cfg = t1[String(baseId)];
    if (!cfg) return { l2i3st: [], c2o3de: 0, m2s3g: "该道具无法合成英雄" };
    const needPer = Math.max(1, toInt(cfg.n2u3m, 1));
    if (toInt(bagIt.n2u3m, 0) < needPer * count) {
      return { l2i3st: [], c2o3de: 0, m2s3g: "碎片数量不足" };
    }
    planned.push({ uid, baseId, count, needPer, cfg });
  }
  const removed = [];
  const changed = [];
  const result = [];
  for (const p of planned) {
    let created = 0;
    const fixedHero = toInt(p.cfg.h2e3ro_id, 0);
    const pool = rulesById.get(toInt(p.cfg.r2u3le, 0)) || [];
    for (let i = 0; i < p.count; i++) {
      let heroBase = fixedHero;
      let star = 0;
      if (!heroBase && pool.length > 0) {
        const pick = pickWeightedHero(pool);
        heroBase = toInt(pick?.b2a3se_id, 0);
        star = toInt(pick?.s2t3ar, 0);
      }
      if (heroBase > 0 && addHeroByBase(ctx.config, core, heroBase, star)) {
        created++;
      }
    }
    if (created <= 0) return { l2i3st: [], c2o3de: 0, m2s3g: "英雄配置缺失" };
    removeBagItem(core, p.uid, p.needPer * created);
    const left = findBagItem(core, p.uid);
    if (left) changed.push(left);
    else removed.push({ i2d: p.uid, b2a3se_id: p.baseId });
    result.push({ b2a3se_id: p.baseId, n2u3m: created });
  }
  savePlayer(ctx);
  pushBagSync(ctx, removed, changed);
  return { l2i3st: result, c2o3de: 1, m2s3g: "ok" };
}

// 11308 出售背包道具（诚实按 i4t5em_cfg.s2e3ll 校验；当前配置均为 0 则拒绝出售）
function sellBagItems(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const type = clampInt(ctx.data.t2y3pe, 0, 127);
  if (!coreR) return { t2y3pe: type, i2d: [] };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  const sold = [];
  const removed = [];
  const changed = [];
  for (const entry of reqList) {
    const uid = toInt(entry?.i2d, 0);
    const num = toInt(entry?.n2u3m, 0);
    if (uid <= 0 || num <= 0) continue;
    const it = findBagItem(core, uid);
    if (!it || toInt(it.n2u3m, 0) < num) continue;
    const cfg = itemConfig(ctx.config, it.b2a3se_id);
    if (!cfg || toInt(cfg.s2e3ll, 0) !== 1) continue;
    const pricePairs = parseGain(String(cfg.s2e3ll_price || ""));
    if (pricePairs.length === 0) continue;
    removeBagItem(core, uid, num);
    for (const p of pricePairs) grantRewards(core, [{ id: p.id, num: p.num * num }], ctx.config);
    const left = findBagItem(core, uid);
    if (left) changed.push(left);
    else removed.push({ i2d: uid, b2a3se_id: toInt(it.b2a3se_id, 0) });
    sold.push({ i2d: uid, n2u3m: num });
  }
  if (sold.length > 0) {
    savePlayer(ctx);
    pushBagSync(ctx, removed, changed);
    push11101(ctx);
  }
  return { t2y3pe: type, i2d: sold };
}

// 11310 道具合成（c4o5mb_cfg[3]）
function combineItems(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { c2o3de: 0, m2s3g: "未进入角色" };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  if (reqList.length === 0) return { c2o3de: 0, m2s3g: "参数为空" };
  const t3 = (readConfig(ctx.config, "c4o5mb_cfg") || {})["3"] || {};
  const byTarget = new Map();
  for (const row of Object.values(t3)) {
    if (!row) continue;
    const targetId = toInt(row.c2o3mb_id, 0);
    if (targetId > 0) byTarget.set(targetId, row);
  }
  const planned = [];
  for (const entry of reqList) {
    const targetId = toInt(entry?.c2o3mbine_bid, 0);
    const times = toInt(entry?.n2u3m, 0);
    if (targetId <= 0 || times <= 0) return { c2o3de: 0, m2s3g: "合成参数非法" };
    const row = byTarget.get(targetId);
    if (!row) return { c2o3de: 0, m2s3g: "合成配方不存在" };
    const matId = toInt(row.b2a3se_id, 0);
    const matNeed = Math.max(1, toInt(row.n2u3m, 1)) * times;
    const coinNeed = Math.max(0, toInt(row.c2o3in, 0)) * times;
    if (bagCount(core, matId) < matNeed) return { c2o3de: 0, m2s3g: "材料不足" };
    if (coinNeed > 0 && toInt(core.currency.c2o3in, 0) < coinNeed) return { c2o3de: 0, m2s3g: "金币不足" };
    planned.push({ targetId, times, matId, matNeed, coinNeed });
  }
  const changed = [];
  for (const p of planned) {
    removeBagByBase(core, p.matId, p.matNeed);
    if (p.coinNeed > 0) consumeCurrency(core, "c2o3in", p.coinNeed);
    const added = addBagItem(core, p.targetId, p.times, ctx.config, { allowOverflow: true });
    if (added) changed.push(added);
  }
  savePlayer(ctx);
  pushBagSync(ctx, [], changed);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11720 兑换码领取（内置本地测试码，每角色幂等一次）
function redeemCdk(ctx) {
  const code = String(ctx.data.k2e3y ?? "").trim().toUpperCase();
  if (!code) return { c2o3de: 0, m2s3g: "请输入兑换码" };
  const rewards = LOCAL_CDKS[code];
  if (!rewards) return { c2o3de: 0, m2s3g: "兑换码无效或已过期" };
  const bucket = playerBucket(ctx.player);
  if (!Array.isArray(bucket.redeemedCdks)) bucket.redeemedCdks = [];
  if (bucket.redeemedCdks.includes(code)) return { c2o3de: 0, m2s3g: "该兑换码已领取过" };
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { c2o3de: 0, m2s3g: "未进入角色" };
  grantRewards(coreR.core, rewards, ctx.config);
  bucket.redeemedCdks.push(code);
  savePlayer(ctx);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "兑换成功" };
}

// 11724 个人资料杂项确认
function profileAck() {
  return { c2o3de: 1, m2s3g: "ok" };
}

// 17101 弹窗/通知参数查询
function popupQuery(ctx) {
  const bucket = playerBucket(ctx.player);
  const req = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  bucket.popupQueries = req.map((x) => toInt(x?.a2r3g, 0)).slice(0, 20);
  savePlayer(ctx);
  return {
    l2i3st: bucket.popupQueries.map((arg) => ({
      a2r3g: String(bucket.pushSwitches?.[String(arg)] ?? 0),
    })),
  };
}

// 17103 保存推送通知开关
function setPushSwitch(ctx) {
  const bucket = playerBucket(ctx.player);
  const id = clampInt(ctx.data.p2o3pup_id, -128, 127);
  const arg = clampInt(ctx.data.a2r3g, -128, 127);
  if (!bucket.pushSwitches || typeof bucket.pushSwitches !== "object") bucket.pushSwitches = {};
  bucket.pushSwitches[String(id)] = arg;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 17104 注册推送 token（无 S2C 回包）
function savePushToken(ctx) {
  const bucket = playerBucket(ctx.player);
  const token = String(ctx.data.t2o3ken ?? "").slice(0, 512);
  if (token) {
    bucket.pushToken = token;
    savePlayer(ctx);
  }
  return null;
}

// 17199 读取推送开关列表
function listPushSwitches(ctx) {
  const bucket = playerBucket(ctx.player);
  const sw = bucket.pushSwitches || {};
  const list = Object.entries(sw).map(([k, v]) => ({ a2r3g: `${k}:${v}` }));
  return { l2i3st: list };
}

export const MISC_PLAYER_HANDLERS = [
  { id: 11106, fn: inspectPlayer, status: "implemented", path: PATH, note: "查看自身或他人资料卡与真实阵容" },
  { id: 11115, fn: chargeCheck, status: "partial", path: PATH, note: "校验充值档位存在于 c4h5arge_cfg[1] 并记录意图（不发币）" },
  { id: 11118, fn: readReds, status: "implemented", path: PATH, note: "读取已保存红点列表（core.reds）" },
  { id: 11119, fn: saveRed, status: "implemented", path: PATH, note: "复用 core/player.js saveRed 保存红点" },
  { id: 11120, fn: powerBreakdown, status: "partial", path: PATH, note: "玩家详细战力拆解；英雄真实填充，未接入子系统返回空列表" },
  { id: 11121, fn: customerPopupCfg, status: "partial", path: PATH, note: "客服/防沉迷弹窗配置；本地私服返回关闭状态" },
  { id: 11125, fn: accountStatus, status: "partial", path: PATH, note: "账号防沉迷/状态查询（本地私服返回正常）" },
  { id: 11126, fn: accountAck, status: "partial", path: PATH, note: "账号状态确认并记录时间戳" },
  { id: 11307, fn: combineHeroShards, status: "implemented", path: PATH, note: "英雄碎片合成（c4o5mb_cfg[1/2]），扣碎片并真实添加英雄" },
  { id: 11308, fn: sellBagItems, status: "partial", path: PATH, note: "出售道具；按 i4t5em_cfg.s2e3ll 严格校验（当前配置均为 0，安全拒绝）" },
  { id: 11310, fn: combineItems, status: "implemented", path: PATH, note: "道具合成（c4o5mb_cfg[3]），扣材料与金币发成品" },
  { id: 11703, fn: bubbleList, status: "implemented", path: PATH, note: "复用 core/player.js bubbleList 读取气泡列表" },
  { id: 11707, fn: iconList, status: "implemented", path: PATH, note: "复用 core/player.js iconList 读取头像列表" },
  { id: 11709, fn: frameList, status: "implemented", path: PATH, note: "复用 core/player.js frameList 读取头像框列表" },
  { id: 11711, fn: titleList, status: "implemented", path: PATH, note: "复用 core/player.js titleList 读取称号列表" },
  { id: 11714, fn: profileInfo, status: "implemented", path: PATH, note: "复用 core/player.js profileInfo 读取自己资料卡" },
  { id: 11720, fn: redeemCdk, status: "implemented", path: PATH, note: "兑换码领取（WELCOME2026/PIXELCITY/VIPGIFT，每角色幂等）" },
  { id: 11724, fn: profileAck, status: "partial", path: PATH, note: "个人资料杂项确认" },
  { id: 17101, fn: popupQuery, status: "partial", path: PATH, note: "弹窗/推送参数查询（回显持久化开关）" },
  { id: 17103, fn: setPushSwitch, status: "implemented", path: PATH, note: "设置推送开关并持久化" },
  { id: 17104, fn: savePushToken, status: "partial", path: PATH, note: "记录推送 token（xkpro 无 s1toc2 回包）" },
  { id: 17199, fn: listPushSwitches, status: "partial", path: PATH, note: "读取已保存的推送开关列表" },
];
