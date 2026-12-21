// 许愿招募（yy_wish_recruit_cfg / actctrl 23454-23457）及圣物商店 12723。
//
// 抽卡消耗 20210600（混沌招募卷）或星钻，结果使用 state 内 LCG 生成并
// 逐抽写入 state.economy.wish.byAct[activityId].results，重启可复现/可审计。
import {
  getEconomy,
  parseGoods,
  goodsOut,
  payCosts,
  canAfford,
  grantItems,
  safeInt,
  dayKey,
  isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import {
  captureBag,
  pushBagDiff,
  pushPlayerInfo,
  pushRewardNotice,
  baseIdsOf,
  table,
  giftUnlocked,
} from "./recruit-common.js";

const PATH = "systems/economy/wish.js";

const ONE_LOSS = [{ base_id: 20210600, num: 1 }];
const TEN_LOSS = [{ base_id: 20210600, num: 10 }];
const ONE_GLOSS = [{ base_id: 1, num: 100 }];
const TEN_GLOSS = [{ base_id: 1, num: 1000 }];
const MAX_TODAY = 9999;

function wishEntries(api, activityId) {
  const map = (api.wishCfg() || {})["3"] || {};
  return Object.values(map).filter((v) => safeInt(v.a2c3t_id, 0) === safeInt(activityId, 0));
}

function defaultActivityId(api) {
  const map = (api.wishCfg() || {})["3"] || {};
  const first = Object.values(map)[0];
  return first ? safeInt(first.a2c3t_id, 0) : 0;
}

function resolveActivity(api, ctx) {
  let activityId = safeInt(ctx.data && ctx.data.a2c3tivity_id, 0);
  let entries = wishEntries(api, activityId);
  if (!entries.length) {
    activityId = defaultActivityId(api);
    entries = wishEntries(api, activityId);
  }
  return { activityId, entries };
}

function heroList(api) {
  const heroes = (api.heroCfg() || {})["2"] || {};
  return Object.keys(heroes)
    .map((k) => safeInt(heroes[k].b2a3se_id ?? k, 0))
    .filter((n) => n > 0);
}

function heroItemId(api, heroId) {
  const items = (api.itemCfg() || {})["2"] || {};
  for (const v of Object.values(items)) {
    if (safeInt(v.b2a3se_id, 0) === safeInt(heroId, 0)) {
      const id = safeInt(v.i2t3em_id, 0);
      if (id > 0) return id;
    }
  }
  return safeInt(heroId, 0);
}

function getActState(econ, api, activityId, nowMs) {
  let st = econ.wish.byAct[String(activityId)];
  const today = dayKey(nowMs);
  if (!st || typeof st !== "object") {
    st = {
      selectId: 0,
      recordId: 0,
      todayTimes: 0,
      goldTimes: 0,
      ensureTimes: 0,
      giftTimes: {},
      day: today,
      results: [],
    };
    econ.wish.byAct[String(activityId)] = st;
  }
  if (!Array.isArray(st.results)) st.results = [];
  if (!st.giftTimes || typeof st.giftTimes !== "object") st.giftTimes = {};
  if (st.day !== today) {
    st.day = today;
    st.todayTimes = 0;
    st.goldTimes = 0;
    st.giftTimes = {};
  }
  if (!safeInt(st.selectId, 0)) {
    const list = heroList(api);
    st.selectId = list.length ? list[0] : 101010;
  }
  return st;
}

function nextRandom(econ) {
  const cur = Number(econ.wish.rng) >>> 0;
  const next = (Math.imul(cur, 1664525) + 1013904223) >>> 0;
  econ.wish.rng = next;
  return next / 4294967296;
}

function giftListOut(api, entries, st) {
  const giftConf = (api.activityGift() || {})["2"] || {};
  const out = [];
  for (const e of entries) {
    const giftId = safeInt(e.g2i3ft_id, 0);
    const g = giftConf[String(giftId)];
    if (!g) continue;
    const chargeId = safeInt(g.c2h3arge_id, 0);
    const price = safeInt(g.s2e3ll_price, 0);
    const bid = safeInt(g.s2e3ll_bid, 0);
    const loss = chargeId > 0 ? [] : price > 0 && bid > 0 ? [{ base_id: bid, num: price }] : [];
    out.push({
      g2i3ft_id: giftId,
      g2i3ft_name: String(g.g2i3ft_name || ""),
      b2u3y_lev: safeInt(g.b2u3y_lev, 0),
      l2i3mit: safeInt(g.l2i3mit_num, 0),
      c2h3arge_id: chargeId,
      l2o3ss: goodsOut(loss, "b2a3se_id", "n2u3m"),
      g2a3in: goodsOut(parseGoods(g.a2w3ard), "b2a3se_id", "n2u3m"),
      b2u3y_times: Math.max(0, safeInt(st.giftTimes[String(giftId)], 0)),
    });
  }
  return out.sort((a, b) => a.g2i3ft_id - b.g2i3ft_id);
}

export function registerWish(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  // 23454 许愿招募主信息
  reg(23454, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const { activityId, entries } = resolveActivity(api, ctx);
    const st = getActState(econ, api, activityId, ctx.now);
    const list = giftListOut(api, entries, st);
    if (dirty && ctx.player) ctx.store.savePlayer(ctx.player);
    return {
      a2c3tivity_id: activityId,
      s2e3lect_id: safeInt(st.selectId, 0),
      r2e3ocrd_id: safeInt(st.recordId, 0),
      t2o3day_times: safeInt(st.todayTimes, 0),
      i2s3_use_gold: 1,
      g2o3ld_times: safeInt(st.goldTimes, 0),
      e2n3sure_times: safeInt(st.ensureTimes, 0),
      m2a3x_times: MAX_TODAY,
      m2a3x_g_times: MAX_TODAY,
      o2n3e_loss: goodsOut(ONE_LOSS, "b2a3se_id", "n2u3m"),
      t2e3n_loss: goodsOut(TEN_LOSS, "b2a3se_id", "n2u3m"),
      o2n3e_gloss: goodsOut(ONE_GLOSS, "b2a3se_id", "n2u3m"),
      t2e3n_gloss: goodsOut(TEN_GLOSS, "b2a3se_id", "n2u3m"),
      r2e3ward_list: [],
      h2e3ro_list: heroList(api).map((id) => ({ b2a3se_id: id })),
      l2i3st: list,
    };
  }, "许愿招募主信息；卡池/消耗/次数/礼包来自 state");

  // 23455 招募（单抽/十连）
  reg(23455, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const { activityId } = resolveActivity(api, ctx);
    const st = getActState(econ, api, activityId, ctx.now);
    const times = safeInt(ctx.data.t2i3mes, 0);
    const fail = (msg) => ({
      c2o3de: 0,
      m2s3g: msg,
      t2i3mes: times,
      t2o3day_times: safeInt(st.todayTimes, 0),
      g2o3ld_times: safeInt(st.goldTimes, 0),
      e2n3sure_times: safeInt(st.ensureTimes, 0),
      a2c3tivity_id: activityId,
    });
    if (times !== 1 && times !== 10) return fail("抽取次数只能为1或10");
    if (!wishEntries(api, activityId).length) return fail("卡池不存在");
    if (safeInt(st.todayTimes, 0) + times > MAX_TODAY) return fail("今日抽取次数已用完");
    const loss = times === 10 ? TEN_LOSS : ONE_LOSS;
    const gloss = times === 10 ? TEN_GLOSS : ONE_GLOSS;
    let useGold = false;
    let paid = loss;
    if (canAfford(econ, loss)) {
      paid = loss;
    } else if (canAfford(econ, gloss)) {
      paid = gloss;
      useGold = true;
    } else {
      return fail("招募卷或星钻不足");
    }
    const core = ensureCore(ctx.player, ctx.config).core;
    const heroes = heroList(api);
    const selected = safeInt(st.selectId, 0) || (heroes.length ? heroes[0] : 101010);
    const possibleIds = [...baseIdsOf(paid), ...heroes.map((id) => heroItemId(api, id))];
    const before = captureBag(core, possibleIds);
    payCosts(econ, paid);
    const results = [];
    const rewards = [];
    for (let i = 0; i < times; i++) {
      const roll = nextRandom(econ);
      let heroId = selected;
      if (roll < 0.7 || !heroes.length) {
        heroId = selected;
      } else {
        const idx = Math.floor((roll - 0.7) / 0.3 * heroes.length) % heroes.length;
        heroId = heroes[idx] || selected;
      }
      const itemId = heroItemId(api, heroId);
      const item = { base_id: itemId, num: 1 };
      rewards.push(item);
      results.push({ hero_id: heroId, item_id: itemId, num: 1, roll: Number(roll.toFixed(6)) });
    }
    grantItems(econ, rewards);
    st.todayTimes = safeInt(st.todayTimes, 0) + times;
    if (useGold) st.goldTimes = safeInt(st.goldTimes, 0) + times;
    st.ensureTimes = safeInt(st.ensureTimes, 0) + times;
    st.recordId = safeInt(st.recordId, 0) + 1;
    st.results.push({
      record_id: st.recordId,
      at: ctx.now,
      times,
      use_gold: useGold ? 1 : 0,
      activity_id: activityId,
      rewards,
      rolls: results,
    });
    if (st.results.length > 100) st.results.splice(0, st.results.length - 100);
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    pushBagDiff(ctx, before, [...baseIdsOf(paid), ...baseIdsOf(rewards)]);
    pushRewardNotice(ctx, 1, rewards);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      t2i3mes: times,
      t2o3day_times: safeInt(st.todayTimes, 0),
      g2o3ld_times: safeInt(st.goldTimes, 0),
      e2n3sure_times: safeInt(st.ensureTimes, 0),
      a2c3tivity_id: activityId,
    };
  }, "许愿招募单抽/十连；扣道具或星钻、结果持久化");

  // 23456 自选英雄
  reg(23456, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const { activityId } = resolveActivity(api, ctx);
    const st = getActState(econ, api, activityId, ctx.now);
    const heroId = safeInt(ctx.data.b2a3se_id, 0);
    if (!heroList(api).includes(heroId)) {
      return {
        c2o3de: 0,
        m2s3g: "英雄不存在",
        b2a3se_id: heroId,
        r2e3ocrd_id: safeInt(st.recordId, 0),
        a2c3tivity_id: activityId,
      };
    }
    st.selectId = heroId;
    st.recordId = safeInt(st.recordId, 0) + 1;
    ctx.store.savePlayer(ctx.player);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      b2a3se_id: heroId,
      r2e3ocrd_id: safeInt(st.recordId, 0),
      a2c3tivity_id: activityId,
    };
  }, "许愿招募自选英雄；写 state");

  // 23457 礼包购买（扣货币 + 加物品；余额不足 c2o3de=0+m2s3g）
  reg(23457, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const { activityId, entries } = resolveActivity(api, ctx);
    const st = getActState(econ, api, activityId, ctx.now);
    const giftId = safeInt(ctx.data.g2i3ft_id, 0);
    const giftConf = (api.activityGift() || {})["2"] || {};
    const g = giftConf[String(giftId)];
    const owned = entries.some((e) => safeInt(e.g2i3ft_id, 0) === giftId);
    const fail = (msg) => ({
      c2o3de: 0,
      m2s3g: msg,
      g2i3ft_id: giftId,
      b2u3y_times: Math.max(0, safeInt(st.giftTimes[String(giftId)], 0)),
      a2c3tivity_id: activityId,
    });
    if (!g || !owned) return fail("礼包不存在");
    const limit = safeInt(g.l2i3mit_num, 0);
    const bought = Math.max(0, safeInt(st.giftTimes[String(giftId)], 0));
    if (bought >= limit) return fail("礼包已达限购");
    const chargeId = safeInt(g.c2h3arge_id, 0);
    const price = safeInt(g.s2e3ll_price, 0);
    const bid = safeInt(g.s2e3ll_bid, 0);
    if (chargeId > 0) return fail("需充值购买（本地充值已禁用）");
    const cost = price > 0 && bid > 0 ? [{ base_id: bid, num: price }] : [];
    if (cost.length && !canAfford(econ, cost)) return fail("货币不足");
    const reward = parseGoods(g.a2w3ard);
    const affected = baseIdsOf([...cost, ...reward]);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (cost.length) payCosts(econ, cost);
    grantItems(econ, reward);
    st.giftTimes[String(giftId)] = bought + 1;
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    pushBagDiff(ctx, before, affected);
    pushRewardNotice(ctx, 1, reward);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      g2i3ft_id: giftId,
      b2u3y_times: bought + 1,
      a2c3tivity_id: activityId,
    };
  }, "许愿招募礼包购买；扣货币+加物品");

  // 12723 圣物礼包购买（a4c5tivity_gift_cfg 13001..13008）
  reg(12723, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const today = dayKey(ctx.now);
    if (!isObject(econ.holy)) econ.holy = { buyTimes: {} };
    if (!isObject(econ.holy.buyTimes)) econ.holy.buyTimes = {};
    if (typeof econ.holy.day === "string" && econ.holy.day && econ.holy.day !== today) {
      const holyCfg = table(ctx, "holy_goods_lottery_cfg") || {};
      const rows = isObject(holyCfg["4"]) ? holyCfg["4"] : {};
      for (const row of Object.values(rows)) {
        if (isObject(row) && safeInt(row.r2e3set_type, 0) === 1) {
          const rid = safeInt(row.g2i3ft_id, 0);
          if (rid > 0) delete econ.holy.buyTimes[String(rid)];
        }
      }
      econ.holy.free_times = 0;
      econ.holy.day = today;
    } else if (!econ.holy.day) {
      econ.holy.day = today;
    }
    const giftId = safeInt(ctx.data.gift_id, 0);
    const holyCfg4 = table(ctx, "holy_goods_lottery_cfg")?.["4"] || {};
    const inHoly = Object.values(holyCfg4).some((row) => isObject(row) && safeInt(row.g2i3ft_id, 0) === giftId);
    const giftConf = (api.activityGift() || {})["2"] || {};
    const g = giftConf[String(giftId)];
    const fail = (msg) => ({
      code: 0,
      msg,
      gift_id: giftId,
      buy_times: Math.max(0, safeInt(econ.holy.buyTimes[String(giftId)], 0)),
    });
    if (!g || (!inHoly && safeInt(g.g2i3ft_type, 0) !== 29)) return fail("礼包不存在");
    if (!giftUnlocked(ctx, g)) return fail("礼包尚未解锁");
    const limit = safeInt(g.l2i3mit_num, 0);
    const bought = Math.max(0, safeInt(econ.holy.buyTimes[String(giftId)], 0));
    if (bought >= limit) return fail("礼包已达限购");
    const chargeId = safeInt(g.c2h3arge_id, 0);
    const price = safeInt(g.s2e3ll_price, 0);
    const bid = safeInt(g.s2e3ll_bid, 0);
    if (chargeId > 0) return fail("需充值购买（本地充值已禁用）");
    const cost = price > 0 && bid > 0 ? [{ base_id: bid, num: price }] : [];
    if (cost.length && !canAfford(econ, cost)) return fail("货币不足");
    const rewards = parseGoods(g.a2w3ard);
    const affected = baseIdsOf([...cost, ...rewards]);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (cost.length) payCosts(econ, cost);
    grantItems(econ, rewards);
    econ.holy.buyTimes[String(giftId)] = bought + 1;
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    pushBagDiff(ctx, before, affected);
    pushRewardNotice(ctx, 1, rewards);
    return { code: 1, msg: "ok", gift_id: giftId, buy_times: bought + 1 };
  }, "圣物礼包购买；扣货币+加物品并同步 11101/11303/11311");
}
