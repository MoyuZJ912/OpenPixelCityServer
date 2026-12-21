// 212xx 总商店：21200 列表、21201 详情、21202 刷新、21203 购买、21205 自动购买。
//
// 配置来自 s4h5op_cfg：
//   [1] 商店，[2] 商品，[3] 随机规则，[4] 页签；
//   o4p5en_cfg 只作为客户端展示/打开条件，本组按配置完整返回，购买时校验商品条件。
// 状态放在 player.state.economy.shop.shops[shopId]，所有周期计数都带周期 key，
// 重启不会重复发放或重置购买次数。
import {
  getEconomy,
  safeInt,
  parseGoods,
  canAfford,
  payCosts,
  addItem,
  dayKey,
  weekKey,
  monthKey,
  isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/shop.js";
const HOUR_SECONDS = 3600;
const DAY_SECONDS = 86400;

function periods(nowMs) {
  return {
    day: dayKey(nowMs),
    week: weekKey(nowMs),
    month: monthKey(nowMs),
  };
}

function ensureRoot(econ) {
  if (!isObject(econ.shop)) econ.shop = { version: 1, shops: {} };
  if (!isObject(econ.shop.shops)) econ.shop.shops = {};
  return econ.shop;
}

function ensureShopState(econ, shopId) {
  const root = ensureRoot(econ);
  const key = String(shopId);
  let st = root.shops[key];
  if (!isObject(st)) {
    st = {
      refreshCount: 0,
      randomCycle: 0,
      randomInitialized: false,
      randomItems: [],
      autoSelected: [],
      autoCounts: {},
      itemCounts: {},
      totalBought: 0,
      lastRefreshAt: 0,
      nextRefreshAt: 0,
    };
    root.shops[key] = st;
  }
  if (!Array.isArray(st.randomItems)) st.randomItems = [];
  if (!Array.isArray(st.autoSelected)) st.autoSelected = [];
  if (!isObject(st.autoCounts)) st.autoCounts = {};
  if (!isObject(st.itemCounts)) st.itemCounts = {};
  if (!Number.isFinite(Number(st.refreshCount))) st.refreshCount = 0;
  if (!Number.isFinite(Number(st.randomCycle))) st.randomCycle = 0;
  if (!Number.isFinite(Number(st.totalBought))) st.totalBought = 0;
  if (!Number.isFinite(Number(st.lastRefreshAt))) st.lastRefreshAt = 0;
  if (!Number.isFinite(Number(st.nextRefreshAt))) st.nextRefreshAt = 0;
  if (st.randomInitialized === undefined) st.randomInitialized = false;
  return st;
}

function condMet(cond, ctx, api) {
  if (!isObject(cond) || Object.keys(cond).length === 0) return true;
  const core = ctx.player && ctx.player.state ? ctx.player.state.core : null;
  for (const [key, raw] of Object.entries(cond)) {
    if (raw === undefined || raw === null || raw === "") continue;
    if (key === "l2e3v") {
      if (safeInt(ctx.player && ctx.player.level, 1) < safeInt(raw, 0)) return false;
    } else if (key === "v2i3p_lev") {
      if (safeInt(core && core.vipLev, 0) < safeInt(raw, 0)) return false;
    } else if (key === "slg_top") {
      const n = safeInt(core && core.currency && core.currency.slg_top_count, 0);
      if (n < safeInt(raw, 0)) return false;
    } else if (key === "max_vip_lev") {
      if (safeInt(core && core.vipLev, 0) > safeInt(raw, 0)) return false;
    }
    // 未知条件不在这里擅自拦截，避免把本地可用的商店锁死。
  }
  return true;
}

function allShopItems(shopCfg) {
  const items = isObject(shopCfg["2"]) ? shopCfg["2"] : {};
  return Object.entries(items)
    .map(([id, cfg]) => ({ id: safeInt(id, 0), cfg }))
    .filter((x) => x.id > 0 && isObject(x.cfg))
    .sort((a, b) => safeInt(a.cfg.s2o3rt, 0) - safeInt(b.cfg.s2o3rt, 0) || a.id - b.id);
}

function shopConfig(api, shopId) {
  const cfg = api.shopCfg() || {};
  const shop = (cfg["1"] || {})[String(shopId)];
  return isObject(shop) ? shop : null;
}

function shopRules(api, shopId) {
  const rules = api.shopCfg() || {};
  const out = [];
  for (const [id, rule] of Object.entries(rules["3"] || {})) {
    if (isObject(rule) && String(rule.s2h3op_id) === String(shopId)) {
      out.push({ id: safeInt(id, 0), rule });
    }
  }
  out.sort((a, b) => safeInt(b.rule.o2r3der, 0) - safeInt(a.rule.o2r3der, 0) || a.id - b.id);
  return out;
}

function eligibleRule(ctx, api, shopId) {
  for (const { rule } of shopRules(api, shopId)) {
    if (condMet(rule.r2u3les, ctx, api)) return rule;
  }
  return null;
}

function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function takeRandom(pool, count, seedText) {
  const arr = Array.isArray(pool) ? [...pool] : [];
  let state = hashSeed(seedText);
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  const n = Math.max(0, Math.min(safeInt(count, 0), arr.length));
  return arr.slice(0, n);
}

function rulePools(ctx, api, shopId) {
  const rule = eligibleRule(ctx, api, shopId);
  if (!rule) return [];
  const cfg = api.shopCfg() || {};
  const all = allShopItems(cfg);
  const out = [];
  for (const draw of parseGoods(rule.r2a3nd_ids)) {
    const ruleId = safeInt(draw.base_id, 0);
    const count = safeInt(draw.num, 0);
    if (ruleId <= 0 || count <= 0) continue;
    const pool = all.filter((it) => String(it.cfg.r2u3le_id) === String(ruleId));
    out.push({ ruleId, count, pool });
  }
  return out;
}

function generateRandomItems(ctx, api, shopId, shop, st) {
  const refreshType = safeInt(shop.r2e3fresh_type, 0);
  if (refreshType !== 2 && refreshType !== 3) return [];
  const selected = [];
  const seen = new Set();
  let pos = 0;
  for (const { ruleId, count, pool } of rulePools(ctx, api, shopId)) {
    const seed = `${ctx.player ? ctx.player.id : "0"}:${shopId}:${st.randomCycle}:${ruleId}`;
    const picked = takeRandom(pool, count, seed);
    for (const it of picked) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      pos += 1;
      selected.push({ i2d: it.id, pos });
    }
  }
  return selected;
}

function ensureRandom(ctx, api, shopId, shop, st) {
  const refreshType = safeInt(shop.r2e3fresh_type, 0);
  if (refreshType !== 2 && refreshType !== 3) {
    st.randomInitialized = true;
    return;
  }
  if (!st.randomInitialized) {
    st.randomCycle = Math.max(1, safeInt(st.randomCycle, 0));
    st.randomItems = generateRandomItems(ctx, api, shopId, shop, st);
    st.randomInitialized = true;
  }
}

function autoCandidateIds(ctx, api, shopId, shop) {
  const cfg = api.shopCfg() || {};
  const ids = new Set();
  const rules = shopRules(api, shopId);
  if (rules.length) {
    for (const { ruleId, pool } of rulePools(ctx, api, shopId)) {
      for (const it of pool) {
        if (safeInt(it.cfg.i2s3_auto, 0)) ids.add(it.id);
      }
    }
  } else {
    for (const it of allShopItems(cfg)) {
      if (String(it.cfg.s2h3op_id) === String(shopId) && safeInt(it.cfg.i2s3_auto, 0)) {
        ids.add(it.id);
      }
    }
  }
  return ids;
}

function shopMaxTimes(shop) {
  const list = parseGoods(shop && shop.l2i3mit);
  return list.length ? safeInt(list[0].base_id, 0) : 0;
}

function itemLimitType(item) {
  return safeInt(item && item.l2i3mit_type, 0);
}

function currentItemCount(st, item, p) {
  const c = isObject(st.itemCounts[String(item.id)]) ? st.itemCounts[String(item.id)] : {};
  switch (itemLimitType(item)) {
    case 1: return c.day === p.day ? safeInt(c.dayCount, 0) : 0;
    case 2: return c.week === p.week ? safeInt(c.weekCount, 0) : 0;
    case 3: return c.month === p.month ? safeInt(c.monthCount, 0) : 0;
    case 4: return c.refreshCycle === st.randomCycle ? safeInt(c.refreshCount, 0) : 0;
    case 0: return safeInt(c.totalCount, 0);
    default: return safeInt(c.totalCount, 0);
  }
}

function addItemCount(st, item, p, qty) {
  const key = String(item.id);
  if (!isObject(st.itemCounts[key])) st.itemCounts[key] = {};
  const c = st.itemCounts[key];
  const add = Math.max(0, safeInt(qty, 0));
  switch (itemLimitType(item)) {
    case 1:
      if (c.day !== p.day) { c.day = p.day; c.dayCount = 0; }
      c.dayCount = safeInt(c.dayCount, 0) + add;
      break;
    case 2:
      if (c.week !== p.week) { c.week = p.week; c.weekCount = 0; }
      c.weekCount = safeInt(c.weekCount, 0) + add;
      break;
    case 3:
      if (c.month !== p.month) { c.month = p.month; c.monthCount = 0; }
      c.monthCount = safeInt(c.monthCount, 0) + add;
      break;
    case 4:
      if (c.refreshCycle !== st.randomCycle) {
        c.refreshCycle = st.randomCycle;
        c.refreshCount = 0;
      }
      c.refreshCount = safeInt(c.refreshCount, 0) + add;
      break;
    case 0:
    default:
      c.totalCount = safeInt(c.totalCount, 0) + add;
      break;
  }
  st.totalBought = safeInt(st.totalBought, 0) + add;
}

function currentAutoSelected(st, candidates) {
  return (Array.isArray(st.autoSelected) ? st.autoSelected : [])
    .map((x) => safeInt(x, 0))
    .filter((id) => id > 0 && candidates.has(id));
}

function coolDownTime(shop, st, nowS) {
  const type = safeInt(shop.r2e3fresh_type, 0);
  if (type !== 1 && type !== 3) return 0;
  const rt = safeInt(shop.r2e3fresh_time, 1);
  const stepSec = rt === 2 ? 7 * 86400 : (rt === 3 ? 30 * 86400 : 86400);
  if (!st.nextRefreshAt || nowS >= safeInt(st.nextRefreshAt, 0)) {
    st.nextRefreshAt = nowS + stepSec;
  }
  return safeInt(st.nextRefreshAt, 0);
}

function shopView(ctx, api, shopId, shop, cfg, st, p, nowS, detail) {
  ensureRandom(ctx, api, shopId, shop, st);
  const all = allShopItems(cfg);
  const normal = all.filter((it) => String(it.cfg.s2h3op_id) === String(shopId));
  const randomItems = [];
  for (const r of Array.isArray(st.randomItems) ? st.randomItems : []) {
    const item = all.find((it) => it.id === safeInt(r.i2d, 0));
    if (!item) continue;
    randomItems.push({
      item,
      pos: safeInt(r.pos, 0),
    });
  }
  randomItems.sort((a, b) => a.pos - b.pos || a.item.id - b.item.id);
  const i2d3s = randomItems.map(({ item, pos }) => ({
    i2d: item.id,
    p2o3s: pos,
    b2u3y_num: Math.min(127, currentItemCount(st, item, p)),
  }));
  const n2o3rmal = normal.map((it) => ({ i2d: it.id }));
  const candidates = autoCandidateIds(ctx, api, shopId, shop);
  const selected = currentAutoSelected(st, candidates);
  const b2u3yIds = Math.min(32767, safeInt(st.totalBought, 0));
  const out = {
    s2h3op_id: safeInt(shopId, 0),
    t2i3me: coolDownTime(shop, st, nowS),
    h2a3nd_time: 0,
    r2e3fresh_num: safeInt(st.refreshCount, 0),
    i2d3s,
    n2o3rmal,
    b2u3y_ids: b2u3yIds,
    i2s3_auto: selected.length > 0 ? 1 : 0,
    s2e3lect_ids: selected.map((i2d) => ({ i2d })),
    f2r3ee_times: (safeInt(shop.r2e3fresh_type, 0) === 2 || safeInt(shop.r2e3fresh_type, 0) === 3)
      ? safeInt(shop.f2r3ee_num, 0) : 0,
    m2a3x_times: (safeInt(shop.r2e3fresh_type, 0) === 2 || safeInt(shop.r2e3fresh_type, 0) === 3)
      ? shopMaxTimes(shop) : 0,
  };
  if (detail) out.r2e3fresh_type = safeInt(shop.r2e3fresh_type, 0);
  return { out, candidates, selected, normal, randomItems };
}

function collectShopList(ctx, api, econ) {
  const cfg = api.shopCfg() || {};
  const shops = isObject(cfg["1"]) ? cfg["1"] : {};
  const p = periods(ctx.now);
  const nowS = Math.floor(ctx.now / 1000);
  const out = [];
  const buyList = new Map();
  const autoList = new Map();
  for (const key of Object.keys(shops).sort((a, b) => Number(a) - Number(b))) {
    const shopId = safeInt(key, 0);
    if (shopId <= 0) continue;
    const shop = shops[key];
    if (!isObject(shop)) continue;
    const st = ensureShopState(econ, shopId);
    const view = shopView(ctx, api, shopId, shop, cfg, st, p, nowS, false);
    out.push(view.out);
    for (const it of view.normal) {
      const n = currentItemCount(st, it, p);
      if (n > 0) buyList.set(it.id, n);
    }
    for (const [id, n] of Object.entries(st.autoCounts || {})) {
      const qty = safeInt(n, 0);
      if (qty > 0) autoList.set(safeInt(id, 0), qty);
    }
  }
  return {
    s2h3ops: out,
    b2u3y_list: [...buyList.entries()].filter(([i2d, n]) => i2d > 0 && n > 0)
      .map(([i2d, n]) => ({ i2d, n2u3m: n })),
    a2u3to_list: [...autoList.entries()].filter(([i2d, n]) => i2d > 0 && n > 0)
      .map(([i2d, n]) => ({ i2d, n2u3m: n })),
  };
}

function shopDetail(ctx, api, econ, shopId) {
  const shop = shopConfig(api, shopId);
  if (!shop) {
    return {
      s2h3op_id: shopId,
      t2i3me: 0,
      h2a3nd_time: 0,
      r2e3fresh_num: 0,
      i2d3s: [],
      n2o3rmal: [],
      b2u3y_list: [],
      b2u3y_ids: 0,
      i2s3_auto: 0,
      s2e3lect_ids: [],
      r2e3fresh_type: 0,
      f2r3ee_times: 0,
      m2a3x_times: 0,
    };
  }
  const st = ensureShopState(econ, shopId);
  const nowS = Math.floor(ctx.now / 1000);
  const view = shopView(ctx, api, shopId, shop, api.shopCfg() || {}, st, periods(ctx.now), nowS, true);
  return {
    ...view.out,
    b2u3y_list: view.normal
      .map((it) => ({ i2d: it.id, n2u3m: currentItemCount(st, it, periods(ctx.now)) }))
      .filter((x) => x.n2u3m > 0),
  };
}

function save(ctx) {
  if (ctx.player) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 上层统一记录保存异常 */ }
  }
}

function payCost(costs) {
  return (costs || []).map((x) => ({ base_id: safeInt(x.base_id, 0), num: safeInt(x.num, 0) }))
    .filter((x) => x.base_id > 0 && x.num > 0);
}

export function registerShop(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(21200, async (ctx) => {
    const { econ, dirty } = getEconomy(ctx.player, ctx.now);
    const out = collectShopList(ctx, api, econ);
    // 首次访问会给随机商店生成库存，必须保存。
    save(ctx);
    return out;
  }, "总商店列表：读取 s4h5op_cfg 并生成随机商店库存/购买状态");

  reg(21202, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const shopId = safeInt(ctx.data.s2h3op_id, 0);
    const shop = shopConfig(api, shopId);
    const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, s2h3op_id: shopId });
    if (!shop) return fail("商店不存在");
    const refreshType = safeInt(shop.r2e3fresh_type, 0);
    if (refreshType !== 2 && refreshType !== 3) return fail("该商店不可刷新");
    const st = ensureShopState(econ, shopId);
    const p = periods(ctx.now);
    if (st.refreshDay !== p.day) {
      st.refreshDay = p.day;
      st.refreshCount = 0;
    }
    const maxTimes = shopMaxTimes(shop);
    const freeNum = safeInt(shop.f2r3ee_num, 0);
    if (maxTimes > 0 && safeInt(st.refreshCount, 0) >= maxTimes) return fail("刷新次数已达上限");
    const freeLeft = Math.max(0, freeNum - safeInt(st.refreshCount, 0));
    let refreshCosts = [];
    let refreshBefore = null;
    if (freeLeft <= 0) {
      const factor = Math.max(0, safeInt(st.refreshCount, 0) - freeNum);
      const base = parseGoods(shop.l2o3ss);
      const increment = Math.max(0, safeInt(shop.i2n3crement, 0));
      refreshCosts = base.map((x) => ({
        base_id: x.base_id,
        num: x.num + increment * factor,
      }));
      if (refreshCosts.length && !canAfford(econ, refreshCosts)) return fail("刷新货币不足");
      refreshBefore = captureBag(ensureCore(ctx.player, ctx.config).core, baseIdsOf(refreshCosts));
      if (refreshCosts.length) payCosts(econ, refreshCosts);
    }
    const old = (Array.isArray(st.randomItems) ? st.randomItems : []).map((x) => safeInt(x.i2d, 0));
    st.refreshCount = safeInt(st.refreshCount, 0) + 1;
    st.randomCycle = Math.max(1, safeInt(st.randomCycle, 0) + 1);
    st.randomItems = generateRandomItems(ctx, api, shopId, shop, st);
    st.randomInitialized = true;
    st.lastRefreshAt = Math.floor(ctx.now / 1000);
    st.nextRefreshAt = st.lastRefreshAt + Math.max(1, safeInt(shop.r2e3fresh_time, 1)) * HOUR_SECONDS;
    save(ctx);
    if (refreshCosts.length) {
      pushPlayerInfo(ctx);
      pushBagDiff(ctx, refreshBefore, baseIdsOf(refreshCosts));
    }
    // 客户端 21202 没有回包 handler；刷新结果通过 21201 + 移除旧随机商品的 21207 推送。
    const detail = shopDetail(ctx, api, econ, shopId);
    ctx.send(21201, detail);
    const nowIds = new Set(st.randomItems.map((x) => safeInt(x.i2d, 0)));
    const removed = old.filter((id) => id > 0 && !nowIds.has(id));
    if (removed.length) ctx.send(21207, { i2d3s: removed.map((i2d) => ({ i2d })) });
    return { c2o3de: 1, m2s3g: "ok", s2h3op_id: shopId };
  }, "总商店刷新：扣除免费次数/收费刷新货币，重随随机商品，推 21201/21207，写 state");

  reg(21201, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const shopId = safeInt(ctx.data.s2h3op_id, 0);
    const out = shopDetail(ctx, api, econ, shopId);
    save(ctx);
    return out;
  }, "总商店详情：单店商品、库存、购买次数与自动购买状态");

  reg(21203, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const shopId = safeInt(ctx.data.s2h3op_id, 0);
    const itemId = safeInt(ctx.data.i2d, 0);
    const pos = safeInt(ctx.data.p2o3s, 0);
    const qty = safeInt(ctx.data.n2u3m, 0);
    const fail = (msg) => ({
      c2o3de: 0, m2s3g: msg, s2h3op_id: shopId, i2d: itemId, p2o3s: pos, n2u3m: 0, a2u3to_num: 0,
    });
    if (qty <= 0) return fail("购买数量无效");
    const shop = shopConfig(api, shopId);
    if (!shop) return fail("商店不存在");
    const item = allShopItems(api.shopCfg() || {}).find((it) => it.id === itemId);
    if (!item) return fail("商品不存在");
    const st = ensureShopState(econ, shopId);
    ensureRandom(ctx, api, shopId, shop, st);
    const p = periods(ctx.now);
    const rule = eligibleRule(ctx, api, shopId);
    const isNormal = String(item.cfg.s2h3op_id) === String(shopId);
    let isRandom = false;
    if (!isNormal) {
      isRandom = (Array.isArray(st.randomItems) ? st.randomItems : [])
        .some((r) => safeInt(r.i2d, 0) === itemId && (!pos || safeInt(r.pos, 0) === pos));
      if (!isRandom) return fail("商品不在本店库存");
      if (!rule) return fail("商店条件未满足");
      // 只校验随机池规则；商品自身的展示/购买条件在下面校验。
    } else if (pos !== 0) {
      return fail("非随机商品位置无效");
    }
    if (!condMet(item.cfg.s2h3ow_cond, ctx, api) || !condMet(item.cfg.b2u3y_cond, ctx, api)) {
      return fail("商品条件未满足");
    }
    const current = currentItemCount(st, item, p);
    const limit = safeInt(item.cfg.l2i3mit_num, 0);
    if (limit > 0 && current + qty > limit) return fail("已达限购次数");
    const unit = parseGoods(item.cfg.l2o3ss);
    const costs = payCost(unit.map((x) => ({ base_id: x.base_id, num: x.num * qty })));
    if (costs.length && !canAfford(econ, costs)) return fail("货币不足");
    const grant = safeInt(item.cfg.n2u3m, 0) * qty;
    const affected = [...baseIdsOf(costs), ...(grant ? [safeInt(item.cfg.b2a3se_id, 0)] : [])];
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    if (costs.length && !payCosts(econ, costs)) return fail("货币扣除失败");
    if (grant) addItem(econ, item.cfg.b2a3se_id, grant);
    addItemCount(st, item, p, qty);
    save(ctx);
    pushPlayerInfo(ctx);
    pushBagDiff(ctx, before, affected);
    const after = currentItemCount(st, item, p);
    ctx.send(21204, {
      s2h3op_id: shopId,
      b2u3y_ids: Math.min(32767, safeInt(st.totalBought, 0)),
    });
    return {
      c2o3de: 1,
      m2s3g: "ok",
      s2h3op_id: shopId,
      i2d: itemId,
      p2o3s: pos,
      n2u3m: after,
      a2u3to_num: 0,
    };
  }, "总商店购买：校验限购/条件/货币，扣费入包，写 state，推 21204");

  reg(21205, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const shopId = safeInt(ctx.data.s2h3op_id, 0);
    const shop = shopConfig(api, shopId);
    const fail = (msg) => ({
      c2o3de: 0, m2s3g: msg, s2h3op_id: shopId, i2s3_auto: 0, i2d3s: [],
    });
    if (!shop) return fail("商店不存在");
    const st = ensureShopState(econ, shopId);
    ensureRandom(ctx, api, shopId, shop, st);
    const candidates = autoCandidateIds(ctx, api, shopId, shop);
    const requested = [];
    for (const x of Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s : []) {
      const id = safeInt(x && typeof x === "object" ? x.i2d : x, 0);
      if (!id) continue;
      if (!candidates.has(id)) return fail("商品不支持自动购买");
      if (!requested.includes(id)) requested.push(id);
    }
    st.autoSelected = requested;
    save(ctx);
    return {
      c2o3de: 1,
      m2s3g: "ok",
      s2h3op_id: shopId,
      i2s3_auto: requested.length > 0 ? 1 : 0,
      i2d3s: [...candidates].sort((a, b) => a - b).map((i2d) => ({
        i2d,
        i2s3_open: requested.includes(i2d) ? 1 : 0,
      })),
    };
  }, "总商店自动购买设置：校验候选商品并保存选择");
}
