// 充值页“特权”P1：21129/21130/21131/21132/21135。
//
// 配置 p4r5ivilege_cfg：
//   [2] 特权项（i2d/c2h3arge_type/c2h3arge_id/c2o3st/b2u3y_limit/m2a3x_day/a2w3ard）
//   [3] 特权效果类型；[4] 每日奖励（key 为特权 i2d）
// 充值 11117 购买 c2h3arge_id 后激活对应特权，并推 21131；21132 为星钻直购。
import { getEconomy, safeInt, parseGoods, grantItems, canAfford, payCosts, isObject } from "./state.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/privilege.js";
const DAY_SECONDS = 86400;

function rows(api) {
  return (api.privilegeCfg() || {})["2"] || {};
}

function dailyCfg(api) {
  return (api.privilegeCfg() || {})["4"] || {};
}

function ensureState(econ) {
  if (!isObject(econ.privileges)) econ.privileges = { active: {}, redRead: false };
  if (!isObject(econ.privileges.active)) econ.privileges.active = {};
  return econ.privileges;
}

function save(ctx) {
  if (ctx.player) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 上层记录 */ }
  }
}

/** 激活一个特权；maxDay>0 时 expireAt=now+maxDay 天，否则永久(expireAt=0)。 */
export function activatePrivilege(econ, api, id, nowMs) {
  const row = rows(api)[String(id)];
  if (!isObject(row)) return null;
  const st = ensureState(econ);
  const nowS = Math.floor(Number(nowMs) / 1000);
  const maxDay = Math.max(0, safeInt(row.m2a3x_day, 0));
  const existing = isObject(st.active[String(id)]) ? st.active[String(id)] : null;
  if (existing && (safeInt(existing.expireAt, 0) === 0 || safeInt(existing.expireAt, 0) > nowS)) {
    return { changed: false, entry: existing };
  }
  const entry = {
    startAt: nowS,
    expireAt: maxDay > 0 ? nowS + maxDay * DAY_SECONDS : 0,
    buyEndSec: maxDay > 0 ? nowS + maxDay * DAY_SECONDS : 0,
    days: [],
    maxDay,
  };
  st.active[String(id)] = entry;
  return { changed: true, entry };
}

function todayIndex(entry, nowS) {
  if (!entry || safeInt(entry.expireAt, 0) === 0 || safeInt(entry.maxDay, 0) <= 0) return 0;
  const startAt = safeInt(entry.startAt, 0) || (safeInt(entry.expireAt, 0) - entry.maxDay * DAY_SECONDS);
  return Math.max(1, Math.ceil((nowS - startAt) / DAY_SECONDS));
}

function isActive(entry, nowS) {
  if (!isObject(entry)) return false;
  const expire = safeInt(entry.expireAt, 0);
  return expire === 0 || expire > nowS;
}

function effectivePrice(api, row) {
  const products = (api.chargeCfg() || {})["1"] || {};
  if (safeInt(row.c2h3arge_id, 0) > 0) {
    const product = products[String(safeInt(row.c2h3arge_id, 0))];
    return product ? safeInt(product.c2n3y, 0) : 0;
  }
  return safeInt(row.c2o3st, 0);
}

export function privilegeView(econ, api, nowMs) {
  const st = ensureState(econ);
  const nowS = Math.floor(Number(nowMs) / 1000);
  const list = [];
  let red = false;
  for (const [key, row] of Object.entries(rows(api))) {
    if (!isObject(row)) continue;
    const id = safeInt(row.i2d ?? key, 0);
    if (id <= 0) continue;
    const entry = st.active[String(id)];
    const active = isActive(entry, nowS);
    if (active) {
      list.push({
        i2d: id,
        e2x3pire: safeInt(entry.expireAt, 0),
        b2u3y_end_sec: safeInt(entry.buyEndSec, 0),
        days: (Array.isArray(entry.days) ? entry.days : [])
          .map((d) => safeInt(d, 0))
          .filter((d) => d > 0)
          .sort((a, b) => a - b)
          .map((day) => ({ day })),
      });
    } else if (effectivePrice(api, row) <= 0) {
      red = true;
    }
  }
  list.sort((a, b) => a.i2d - b.i2d);
  return { l2i3st: list, r2e3d: red ? 1 : 0 };
}

export function registerPrivilege(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(21130, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    ensureState(econ);
    if (dirty) save(ctx);
    return privilegeView(econ, api, ctx.now);
  }, "特权列表：返回已激活特权的到期时间、购买截止与已领每日奖励");

  reg(21129, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.id, 0);
    const day = safeInt(ctx.data.day, 0);
    const fail = (msg) => ({ code: 0, msg, id, day });
    const row = rows(api)[String(id)];
    if (!isObject(row)) return fail("特权不存在");
    const st = ensureState(econ);
    const entry = st.active[String(id)];
    if (!isActive(entry, Math.floor(Number(ctx.now) / 1000))) return fail("特权未激活");
    const today = todayIndex(entry, Math.floor(Number(ctx.now) / 1000));
    if (today <= 0 || day !== today) return fail("今日奖励尚未开放");
    if (day > Math.max(0, safeInt(row.m2a3x_day, 0))) return fail("特权已到期");
    if (!Array.isArray(entry.days)) entry.days = [];
    if (entry.days.map(Number).includes(day)) return fail("今日已领取");
    const reward = dailyCfg(api)[String(id)];
    const goods = isObject(reward) ? parseGoods(reward.add_award) : [];
    const affected = baseIdsOf(goods);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (goods.length) grantItems(econ, goods);
    entry.days.push(day);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    return { code: 1, msg: "ok", id, day };
  }, "特权每日奖励领取：激活期内按天幂等领取 p4r5ivilege_cfg[4]");

  reg(21132, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const row = rows(api)[String(id)];
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg });
    if (!isObject(row)) return fail("特权不存在");
    if (safeInt(row.c2h3arge_type, 0) !== 0) return fail("该特权需充值购买");
    const st = ensureState(econ);
    const nowS = Math.floor(Number(ctx.now) / 1000);
    if (isActive(st.active[String(id)], nowS)) return fail("特权已激活");
    const cost = safeInt(row.c2o3st, 0);
    const costs = cost > 0 ? [{ base_id: 1, num: cost }] : [];
    if (costs.length && !canAfford(econ, costs)) return fail("货币不足");
    const rewards = parseGoods(row.a2w3ard);
    const affected = baseIdsOf([...costs, ...rewards]);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (costs.length && !payCosts(econ, costs)) return fail("货币不足");
    if (rewards.length) grantItems(econ, rewards);
    const activated = activatePrivilege(econ, api, id, ctx.now);
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    if (activated && activated.changed) {
      try {
        ctx.send(21131, {
          i2d: id,
          e2x3pire: safeInt(activated.entry.expireAt, 0),
        });
      } catch { /* ignore */ }
    }
    return { c2o3de: 1, m2s3g: "ok" };
  }, "特权直购：星钻扣除 c2o3st，激活并推 21131");

  reg(21135, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const st = ensureState(econ);
    st.redRead = true;
    save(ctx);
    return { c2o3de: 1, m2s3g: "ok", r2e3d: 0 };
  }, "特权红点已读确认；21130 的红点由可免费获得的特权驱动");
}

