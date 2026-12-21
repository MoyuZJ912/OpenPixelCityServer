// 皮肤商城 P1：21110 列表 / 21111 货币购买 / 21112 刷新推送。
// 配置 f4a5shion_shop_cfg[2]：t2y3pe 1=货币购买（p2r3ice），2=充值购买（11117）。
import {
  getEconomy,
  safeInt,
  parseGoods,
  grantItems,
  canAfford,
  payCosts,
  itemCount,
  openDay,
  isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/skin.js";

function cfg(api) {
  return (api.fashionShopCfg() || {})["2"] || {};
}

function ensureSkins(econ) {
  if (!isObject(econ.skins)) econ.skins = { counts: {} };
  if (!isObject(econ.skins.counts)) econ.skins.counts = {};
  return econ.skins.counts;
}

function save(ctx) {
  if (ctx.player) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
  }
}

/** 皮肤当前星级：同时检查已激活的 player.state.heroExt.fashions 与背包未激活道具。 */
function skinStar(api, entry, econ, player) {
  const hero = (api.get("h4e5ro_fashion_cfg") || {})["1"] || {};
  const fid = safeInt(entry.f2a3shion_id, 0);
  let maxStar = 0;
  let owned = false;
  const fashions = player?.state?.heroExt?.fashions;
  if (isObject(fashions)) {
    for (const heroMap of Object.values(fashions)) {
      if (!isObject(heroMap)) continue;
      const s = safeInt(heroMap[String(fid)], 0);
      if (s > 0) { owned = true; maxStar = Math.max(maxStar, s); }
    }
  }
  for (const row of Object.values(hero)) {
    if (!isObject(row) || safeInt(row.f2a3shion_id, 0) !== fid) continue;
    if (itemCount(econ, safeInt(row.i2t3em_id, 0)) > 0) {
      owned = true;
      maxStar = Math.max(maxStar, safeInt(row.s2t3ar, 0));
    }
  }
  if (!owned) return 0;
  return maxStar;
}

function priceCosts(entry) {
  const parsed = parseGoods(entry.p2r3ice);
  if (parsed.length) return parsed.map((g) => ({ base_id: g.base_id, num: Math.abs(g.num) }));
  const price = safeInt(entry.p2r3ice, 0);
  return price > 0 ? [{ base_id: 1, num: price }] : [];
}

export function registerSkin(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(21110, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const counts = ensureSkins(econ);
    const list = Object.entries(cfg(api))
      .map(([id, entry]) => ({ id: safeInt(entry && entry.i2d, safeInt(id, 0)), entry }))
      .filter((x) => x.id > 0 && isObject(x.entry) && (isObject(x.entry.s2e3ll_start) || safeInt(x.entry.s2e3ll_start, 0) !== 0))
      .map(({ id, entry }) => ({
        i2d: id,
        s2t3ar: skinStar(api, entry, econ, ctx.player),
        t2i3mes: Math.max(0, safeInt(counts[String(id)], 0)),
      }))
      .sort((a, b) => a.i2d - b.i2d);
    if (dirty) save(ctx);
    return { l2i3st: list };
  }, "皮肤商城列表：按 f4a5shion_shop_cfg 返回已购次数与皮肤星级");

  reg(21111, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const id = safeInt(ctx.data.i2d, 0);
    const entry = cfg(api)[String(id)];
    const fail = (msg) => ({ i2d: id, c2o3de: 0, m2s3g: msg });
    if (!isObject(entry)) return fail("皮肤商品不存在");
    if (safeInt(entry.t2y3pe, 0) !== 1) return fail("该商品需充值购买");
    const cond = entry.s2e3ll_condition;
    if (isObject(cond) && cond.o2p3en_day !== undefined) {
      const day = openDay(ctx.player, ctx.now);
      if (day < safeInt(cond.o2p3en_day, 0)) return fail("商品尚未开放");
    }
    const counts = ensureSkins(econ);
    const count = Math.max(0, safeInt(counts[String(id)], 0));
    const limit = Math.max(0, safeInt(entry.l2i3mit, 0));
    if (limit > 0 && count >= limit) return fail("已达购买上限");
    const costs = priceCosts(entry);
    if (costs.length && !canAfford(econ, costs)) return fail("货币不足");
    const rewards = parseGoods(entry.g2a3in_goods);
    const affected = baseIdsOf([...costs, ...rewards]);
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (costs.length && !payCosts(econ, costs)) return fail("货币不足");
    if (rewards.length) grantItems(econ, rewards);
    counts[String(id)] = count + 1;
    save(ctx);
    pushPlayerInfo(ctx);
    if (affected.length) pushBagDiff(ctx, before, affected);
    try {
      ctx.send(21112, { i2d: id, t2i3mes: count + 1 });
    } catch { /* ignore */ }
    return { i2d: id, c2o3de: 1, m2s3g: "ok" };
  }, "皮肤商城货币购买：校验类型/开放日/限购/货币，扣费入包并推 21112");
}

