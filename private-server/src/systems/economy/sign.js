// 签到/福利领取协议：118xx（s4i5gn_cfg 每日签到/累计签到/八日签到）
// 以及 23472/23473（活动每日签到，y4y5_national_single_cfg）。
import { getEconomy, parseGoods, grantItems, safeInt, dayKey, openDay } from "./state.js";
import { ensureCore, pushRewardTip } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/sign.js";

function signSections(api) {
  const cfg = api.signCfg() || {};
  return {
    daily: cfg["2"] || {},
    line: cfg["3"] || {},
    eight: cfg["4"] || {},
  };
}

function stageEntries(section, stage) {
  const s = section[String(stage)] || {};
  return Object.keys(s)
    .map((k) => s[k])
    .filter(Boolean)
    .sort((a, b) => safeInt(a.d2a3y, 0) - safeInt(b.d2a3y, 0));
}

function stageOfTotal(totalDay) {
  const t = Math.max(0, safeInt(totalDay, 0));
  const stage = Math.min(3, Math.floor(t / 30) + 1);
  const day = (t % 30) + 1;
  return { stage, day };
}

function findById(section, stage, id) {
  return stageEntries(section, stage).find((e) => safeInt(e.i2d, 0) === safeInt(id, 0)) || null;
}

function claimInfo(ctx, api) {
  const { econ, dirty } = getEconomy(ctx.player, ctx.now);
  const sign = econ.sign;
  const total = Math.max(0, safeInt(sign.totalDay, 0));
  const { stage, day } = stageOfTotal(total);
  const today = dayKey(ctx.now);
  return { econ, dirty, sign, total, stage, day, today };
}

export function registerSign(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  // 11800 签到主信息
  reg(11800, async (ctx) => {
    const info = claimInfo(ctx, api);
    const { econ, sign, total, stage, day, today, dirty } = info;
    const sections = signSections(api);
    const claimed = new Set((sign.claimed || []).map((x) => Number(x)));
    const lineClaimed = new Set((sign.lineClaimed || []).map((x) => Number(x)));
    const reward = stageEntries(sections.daily, stage)
      .filter((e) => claimed.has(safeInt(e.i2d, 0)))
      .map((e) => ({ i2d: safeInt(e.i2d, 0) }));
    const lxReward = stageEntries(sections.line, stage)
      .filter((e) => lineClaimed.has(safeInt(e.i2d, 0)))
      .map((e) => ({ i2d: safeInt(e.i2d, 0) }));
    const unlockedDay = sign.lastClaimDay === today ? Math.max(1, total) : Math.max(1, total + 1);
    const lxProgress = total % 30 === 0 && total > 0 && sign.lastClaimDay === today ? 30 : (total % 30);
    if (dirty && ctx.player) ctx.store.savePlayer(ctx.player);
    return {
      s2t3age: stage,
      t2o3tal_day: unlockedDay,
      l2x3_stage: stage,
      l2x3_day: lxProgress,
      r2e3ward: reward,
      l2x3_reward: lxReward,
      i2s3_get_charge: sign.chargeClaimDay === today ? 1 : 0,
    };
  }, "每日签到主信息（s4i5gn_cfg，state 持久化）");

  // 11801 领取每日/充值签到奖励
  reg(11801, async (ctx) => {
    const info = claimInfo(ctx, api);
    const { econ, sign, stage, day, today } = info;
    const id = safeInt(ctx.data.i2d, 0);
    const type = safeInt(ctx.data.t2y3pe, 0);
    const sections = signSections(api);
    const entry = findById(sections.daily, stage, id);
    if (!entry) return { c2o3de: 0, m2s3g: "签到奖励不存在", i2d: id, t2y3pe: type };
    if (type === 1) {
      if (!sign.chargeUnlocked) {
        return { c2o3de: 0, m2s3g: "需先充值解锁该签到奖励", i2d: id, t2y3pe: type };
      }
      if (sign.chargeClaimDay === today) {
        return { c2o3de: 0, m2s3g: "今日充值双倍签到已领取", i2d: id, t2y3pe: type };
      }
      const reward = parseGoods(entry.s2i3gn);
      const affected = baseIdsOf(reward);
      const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
      grantItems(econ, reward);
      sign.chargeClaimDay = today;
      ctx.store.savePlayer(ctx.player);
      pushPlayerInfo(ctx);
      if (affected.length) pushBagDiff(ctx, before, affected);
      pushRewardTip(ctx, reward, 1);
      return { c2o3de: 1, m2s3g: "ok", i2d: id, t2y3pe: type };
    }
    if (safeInt(entry.d2a3y, 0) !== day) {
      return { c2o3de: 0, m2s3g: "今日签到奖励尚未开放", i2d: id, t2y3pe: type };
    }
    if (sign.lastClaimDay === today) {
      return { c2o3de: 0, m2s3g: "今日已签到", i2d: id, t2y3pe: type };
    }
    if (day === 1 && sign.totalDay >= 90 && (sign.claimed || []).map(Number).includes(id)) {
      sign.claimed = [];
    }
    if ((sign.claimed || []).map(Number).includes(id)) {
      return { c2o3de: 0, m2s3g: "今日已签到", i2d: id, t2y3pe: type };
    }
    const reward = parseGoods(entry.s2i3gn);
    const affected = baseIdsOf(reward);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, reward);
    sign.claimed = sign.claimed || [];
    sign.claimed.push(id);
    sign.totalDay = safeInt(sign.totalDay, 0) + 1;
    sign.lastClaimDay = today;
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    pushRewardTip(ctx, reward, 1);
    return { c2o3de: 1, m2s3g: "ok", i2d: id, t2y3pe: type };
  }, "每日签到领取；写 state+发奖");

  // 11802 领取累计签到奖励
  reg(11802, async (ctx) => {
    const info = claimInfo(ctx, api);
    const { econ, sign, stage, total, today } = info;
    const id = safeInt(ctx.data.i2d, 0);
    const sections = signSections(api);
    const entry = findById(sections.line, stage, id);
    if (!entry) return { c2o3de: 0, m2s3g: "累计签到奖励不存在", i2d: id };
    if ((sign.lineClaimed || []).map(Number).includes(id)) {
      return { c2o3de: 0, m2s3g: "奖励已领取", i2d: id };
    }
    const lxProgress = total % 30 === 0 && total > 0 && sign.lastClaimDay === today ? 30 : (total % 30);
    if (lxProgress < safeInt(entry.d2a3y, 0)) {
      return { c2o3de: 0, m2s3g: "签到天数不足", i2d: id };
    }
    const reward = parseGoods(entry.c2o3ntinuity);
    const affected = baseIdsOf(reward);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, reward);
    sign.lineClaimed = sign.lineClaimed || [];
    sign.lineClaimed.push(id);
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    pushRewardTip(ctx, reward, 1);
    return { c2o3de: 1, m2s3g: "ok", i2d: id };
  }, "累计签到领取；写 state+发奖");

  // 11803 八日签到列表
  reg(11803, async (ctx) => {
    const info = claimInfo(ctx, api);
    const { econ, dirty } = info;
    const eight = econ.eight;
    const sections = signSections(api);
    const claimed = new Set((eight.claimed || []).map((x) => Number(x)));
    const dayEntries = stageEntries(sections.daily, 1);
    const list = Object.keys(sections.eight || {})
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b)
      .map((dayNo) => {
        const rewardEntry = dayEntries.find((e) => safeInt(e.d2a3y, 0) === dayNo);
        const items = parseGoods(rewardEntry && rewardEntry.s2i3gn).map((g) => ({
          i2t3em_base_id: g.base_id,
          i2t3em_num: g.num,
        }));
        return { day: dayNo, item_list: items };
      });
    const availDays = Math.min(8, Math.max(safeInt(eight.totalDay, 1), openDay(ctx.player, ctx.now)));
    if (dirty && ctx.player) ctx.store.savePlayer(ctx.player);
    return {
      t2o3tal_day: availDays,
      r2e3ward: [...claimed].sort((a, b) => a - b).map((d) => ({ d2a3y: d })),
      l2i3st: list.map((x) => ({
        d2a3y: x.day,
        i2t3em_list: x.item_list,
      })),
    };
  }, "八日签到列表（state 记录领取）");

  // 11804 领取八日签到
  reg(11804, async (ctx) => {
    const info = claimInfo(ctx, api);
    const { econ, dirty } = info;
    const eight = econ.eight;
    const dayNo = safeInt(ctx.data.d2a3y, 0);
    if (dayNo <= 0) return { c2o3de: 0, m2s3g: "参数错误", d2a3y: dayNo };
    if ((eight.claimed || []).map(Number).includes(dayNo)) {
      return { c2o3de: 0, m2s3g: "奖励已领取", d2a3y: dayNo };
    }
    const availDays = Math.min(8, Math.max(safeInt(eight.totalDay, 1), openDay(ctx.player, ctx.now)));
    if (dayNo > availDays) {
      return { c2o3de: 0, m2s3g: "签到天数不足", d2a3y: dayNo };
    }
    const sections = signSections(api);
    const entry = stageEntries(sections.daily, 1).find((e) => safeInt(e.d2a3y, 0) === dayNo);
    if (!entry) return { c2o3de: 0, m2s3g: "签到奖励不存在", d2a3y: dayNo };
    const reward = parseGoods(entry.s2i3gn);
    const affected = baseIdsOf(reward);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, reward);
    eight.claimed = eight.claimed || [];
    eight.claimed.push(dayNo);
    eight.totalDay = availDays;
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    pushRewardTip(ctx, reward, 1);
    return { c2o3de: 1, m2s3g: "ok", d2a3y: dayNo };
  }, "八日签到领取；写 state+发奖");

  // 23472 活动签到主信息
  reg(23472, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const cfg = api.nationalSingleCfg()["1"] || {};
    let activityId = safeInt(ctx.data.a2c3tivity_id, 0);
    let entries = Object.values(cfg).filter((v) => safeInt(v.a2c3tivity_id, 0) === activityId);
    if (!entries.length) {
      const first = Object.values(cfg)[0];
      if (first) {
        activityId = safeInt(first.a2c3tivity_id, 0);
        entries = Object.values(cfg).filter((v) => safeInt(v.a2c3tivity_id, 0) === activityId);
      }
    }
    entries = entries.sort((a, b) => safeInt(a.d2a3y, 0) - safeInt(b.d2a3y, 0));
    const st = econ.activitySign.byAct[String(activityId)] || { day: 1, claimed: [] };
    if (!Array.isArray(st.claimed)) st.claimed = [];
    econ.activitySign.byAct[String(activityId)] = st;
    const maxDay = entries.length ? safeInt(entries[entries.length - 1].d2a3y, 0) : 0;
    const currentDay = Math.min(maxDay, Math.max(1, openDay(ctx.player, ctx.now)));
    return {
      a2c3tivity_id: activityId,
      a2c3c_day: currentDay,
      d2a3y_reward_list: st.claimed
        .map((d) => ({ d2a3y: safeInt(d, 0) }))
        .sort((a, b) => a.d2a3y - b.d2a3y),
    };
  }, "活动签到主信息（y4y5_national_single_cfg）");

  // 23473 领取活动签到
  reg(23473, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const cfg = api.nationalSingleCfg()["1"] || {};
    const activityId = safeInt(ctx.data.a2c3tivity_id, 0);
    const dayNo = safeInt(ctx.data.d2a3y, 0);
    const entries = Object.values(cfg)
      .filter((v) => safeInt(v.a2c3tivity_id, 0) === activityId)
      .sort((a, b) => safeInt(a.d2a3y, 0) - safeInt(b.d2a3y, 0));
    const st = econ.activitySign.byAct[String(activityId)] || { day: 1, claimed: [] };
    if (!Array.isArray(st.claimed)) st.claimed = [];
    econ.activitySign.byAct[String(activityId)] = st;
    if (!entries.length) {
      return { c2o3de: 0, m2s3g: "活动不存在", a2c3tivity_id: activityId, d2a3y: dayNo };
    }
    if (st.claimed.map(Number).includes(dayNo)) {
      return { c2o3de: 0, m2s3g: "奖励已领取", a2c3tivity_id: activityId, d2a3y: dayNo };
    }
    const currentDay = Math.min(
      safeInt(entries[entries.length - 1].d2a3y, 0),
      Math.max(1, openDay(ctx.player, ctx.now)),
    );
    if (dayNo > currentDay || dayNo <= 0) {
      return { c2o3de: 0, m2s3g: "签到天数不足", a2c3tivity_id: activityId, d2a3y: dayNo };
    }
    const entry = entries.find((e) => safeInt(e.d2a3y, 0) === dayNo);
    if (!entry) {
      return { c2o3de: 0, m2s3g: "签到奖励不存在", a2c3tivity_id: activityId, d2a3y: dayNo };
    }
    const reward = parseGoods(entry.g2a3in);
    const affected = baseIdsOf(reward);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    grantItems(econ, reward);
    st.claimed.push(dayNo);
    ctx.store.savePlayer(ctx.player);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    pushRewardTip(ctx, reward, 1);
    return { c2o3de: 1, m2s3g: "ok", a2c3tivity_id: activityId, d2a3y: dayNo };
  }, "活动签到领取；写 state+发奖");
}
