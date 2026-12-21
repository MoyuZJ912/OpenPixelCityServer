// 英雄招募主卡池（12700/12701，recruitctrl）。
//
// 12700 返回各招募类型的每日免费次数/累计次数/保底阈值；12701 执行单抽或
// 多抽，服务端自行扣费、维护每日免费与 10 抽 5 星保底，并把抽到的英雄写入
// player.state.core.heroes。该模块与活动许愿招募（wish.js 23454-23457）无关。
import {
  getEconomy,
  parseGoods,
  canAfford,
  payCosts,
  grantItems,
  safeInt,
  isObject,
} from "./state.js";
import { ensureCore, addHeroByBase } from "../core/state.js";
import { heroList } from "../core/hero.js";
import { playerInfo } from "../core/player.js";
import { pushRewardTip } from "../core/state.js";
import { captureBag, pushBagDiff, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/recruit.js";
const DEFAULT_RNG = 20261220;
const MAX_HISTORY = 100;
const FIVE_STAR_PITY = 10; // 连续 9 次未出 5 星后，第 10 次必出
const FIRST_SINGLE_TUTORIAL_POOL = 101; // p4u5b_cfg[3][101]: 203010 雪伊 (5星), 对应新手引导 100030/100040/100060
const FIRST_TEN_TUTORIAL_POOL = 104; // p4u5b_cfg[3][104]: 204030 伊米尔 (5星), 对应引导 100340/100360

function table(ctx, name) {
  try {
    if (ctx && ctx.config && typeof ctx.config.get === "function") {
      return ctx.config.get(name);
    }
  } catch {
    // fall through
  }
  return undefined;
}

function typeRows(ctx) {
  const cfg = table(ctx, "p4u5b_cfg") || {};
  const rows = cfg["2"] && typeof cfg["2"] === "object" ? cfg["2"] : {};
  return Object.values(rows)
    .filter((row) => row && row.t2y3pe !== undefined)
    .map((row) => ({ ...row, type: safeInt(row.t2y3pe, 0) }))
    .filter((row) => row.type > 0)
    .sort((a, b) => a.type - b.type);
}

function rowForType(ctx, type) {
  return typeRows(ctx).find((row) => row.type === type) || null;
}

function rangeOf(row) {
  const raw = String(row && row.c2o3unt !== undefined ? row.c2o3unt : "1");
  const parts = raw.split(",").map((x) => Math.trunc(Number(x)));
  const min = Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : 1;
  const max = Number.isFinite(parts[1]) ? parts[1] : (Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : 1);
  return { min, max: Math.max(min, max) };
}

function ensureRecruit(econ, nowMs) {
  let changed = false;
  if (!isObject(econ.recruit)) {
    econ.recruit = { day: "", types: {}, rng: DEFAULT_RNG, results: [] };
    changed = true;
  }
  const rec = econ.recruit;
  if (!isObject(rec.types)) {
    rec.types = {};
    changed = true;
  }
  if (!Number.isFinite(Number(rec.rng))) {
    rec.rng = DEFAULT_RNG;
    changed = true;
  }
  if (!Array.isArray(rec.results)) {
    rec.results = [];
    changed = true;
  }
  if (typeof rec.day !== "string" || !rec.day) {
    rec.day = nowMs ? new Date(Number(nowMs)).toISOString().slice(0, 10) : "";
    changed = true;
  }
  return { rec, changed };
}

function ensureTypeState(econ, type, nowMs) {
  const { rec, changed: recChanged } = ensureRecruit(econ, nowMs);
  let st = rec.types[String(type)];
  let changed = recChanged;
  if (!isObject(st)) {
    st = {};
    rec.types[String(type)] = st;
    changed = true;
  }
  const defaults = {
    daily_count: 0,
    sum_count: 0,
    pity: 0,
    ten_ensure: type === 1 ? FIVE_STAR_PITY : 0,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (st[key] === undefined) {
      st[key] = value;
      changed = true;
    }
  }
  st.daily_count = Math.max(0, safeInt(st.daily_count, 0));
  st.sum_count = Math.max(0, safeInt(st.sum_count, 0));
  st.pity = Math.max(0, safeInt(st.pity, 0));
  st.ten_ensure = type === 1 ? FIVE_STAR_PITY : 0;
  if (type === 1) st.first_ten_done = !!st.first_ten_done;
  if (type !== 1 && st.pity !== 0) st.pity = 0;
  return { st, changed };
}

function nextRandom(rec) {
  let cur = Number(rec.rng);
  if (!Number.isFinite(cur)) cur = DEFAULT_RNG;
  cur = cur >>> 0;
  const next = (Math.imul(cur, 1664525) + 1013904223) >>> 0;
  rec.rng = next;
  return next / 4294967296;
}

function parseTriples(input) {
  const out = [];
  const text = String(input || "");
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push({
      rawId: safeInt(m[1], 0),
      star: safeInt(m[2], 0),
      weight: safeInt(m[3], 0),
    });
  }
  return out;
}

function resolveHeroBaseId(heroCfg, rawId) {
  const id = safeInt(rawId, 0);
  if (id <= 0) return 0;
  const direct = heroCfg && heroCfg[String(id)];
  if (direct && direct.b2a3se_id !== undefined) return id;
  // 阵营招募池里部分新英雄 id 是 10 位组合 id（如 1105010502），
  // 当前本地配置的 h4e5ro_cfg 只有其中的 6 位基础英雄 id。
  // 兼容映射：在组合 id 中寻找存在的 6 位 hero base id。
  const text = String(id);
  for (let i = 0; i + 6 <= text.length; i++) {
    const sub = safeInt(text.slice(i, i + 6), 0);
    if (sub > 0 && heroCfg && heroCfg[String(sub)] && heroCfg[String(sub)].b2a3se_id !== undefined) {
      return sub;
    }
  }
  return 0;
}

function parsePoolHeroes(pool, heroCfg) {
  const heroes = [];
  for (const rowHero of parseTriples(pool && pool.h2e3ro)) {
    const baseId = resolveHeroBaseId(heroCfg, rowHero.rawId);
    if (baseId > 0 && rowHero.star > 0) {
      heroes.push({ baseId, star: rowHero.star, weight: Math.max(1, rowHero.weight) });
    }
  }
  return heroes;
}

function heroPools(ctx, row) {
  const p4 = table(ctx, "p4u5b_cfg") || {};
  const poolTable = p4["3"] && typeof p4["3"] === "object" ? p4["3"] : {};
  const heroTable = table(ctx, "h4e5ro_cfg") || {};
  const heroCfg = heroTable["2"] && typeof heroTable["2"] === "object" ? heroTable["2"] : {};
  const out = [];
  for (const pair of parseGoods(row.p2o3ols)) {
    const poolId = safeInt(pair.base_id, 0);
    const pool = poolTable[String(poolId)];
    if (!pool) continue;
    const heroes = parsePoolHeroes(pool, heroCfg);
    if (heroes.length > 0) {
      out.push({ id: poolId, weight: Math.max(1, pair.num), heroes });
    }
  }
  return out;
}

function drawFromPoolId(ctx, poolId, rec) {
  const p4 = table(ctx, "p4u5b_cfg") || {};
  const poolTable = p4["3"] && typeof p4["3"] === "object" ? p4["3"] : {};
  const pool = poolTable[String(poolId)];
  if (!pool) return null;
  const heroTable = table(ctx, "h4e5ro_cfg") || {};
  const heroCfg = heroTable["2"] && typeof heroTable["2"] === "object" ? heroTable["2"] : {};
  const heroes = parsePoolHeroes(pool, heroCfg);
  if (heroes.length === 0) return null;
  const hero = weightedPick(heroes, (h) => h.weight, () => nextRandom(rec));
  return hero ? { poolId: safeInt(poolId, 0), baseId: hero.baseId, star: hero.star } : null;
}

function weightedPick(items, weightOf, rand) {
  if (!Array.isArray(items) || items.length === 0) return null;
  let total = 0;
  const weights = [];
  for (const item of items) {
    let w = Number(weightOf(item));
    if (!Number.isFinite(w) || w < 0) w = 0;
    weights.push(w);
    total += w;
  }
  if (total <= 0) {
    const idx = Math.min(items.length - 1, Math.floor(rand() * items.length));
    return items[idx] || items[0];
  }
  let roll = rand() * total;
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll < 0) return items[i];
  }
  return items[items.length - 1];
}

function drawHero(pools, rec, forceFive) {
  let candidates = pools;
  if (forceFive) {
    candidates = pools
      .map((pool) => ({ ...pool, heroes: pool.heroes.filter((h) => h.star >= 5) }))
      .filter((pool) => pool.heroes.length > 0);
    if (candidates.length === 0) candidates = pools;
  }
  const pool = weightedPick(candidates, (p) => p.weight, () => nextRandom(rec));
  if (!pool) return null;
  const choices = forceFive ? pool.heroes.filter((h) => h.star >= 5) : pool.heroes;
  const finalChoices = choices.length ? choices : pool.heroes;
  const hero = weightedPick(finalChoices, (h) => h.weight, () => nextRandom(rec));
  return hero ? { poolId: pool.id, baseId: hero.baseId, star: hero.star } : null;
}

function scaleCosts(list, count) {
  return (list || []).map((c) => ({ base_id: c.base_id, num: c.num * count }));
}

function selectCost(econ, row, count, free) {
  if (free) return { costs: [], kind: "free" };
  const range = rangeOf(row);
  const singleOptions = [
    { kind: "replace", costs: parseGoods(row.r2e3place_cost) },
    { kind: "base", costs: parseGoods(row.c2o3st) },
  ].filter((x) => x.costs.length > 0);

  if (count === 1) {
    for (const option of singleOptions) {
      if (canAfford(econ, option.costs)) return option;
    }
    return null;
  }

  if (count === range.max) {
    const manyOptions = [
      { kind: "many_replace", costs: parseGoods(row.m2a3ny_replace_cost) },
      { kind: "many_base", costs: parseGoods(row.m2a3ny_cost) },
    ].filter((x) => x.costs.length > 0);
    for (const option of manyOptions) {
      if (canAfford(econ, option.costs)) return option;
    }
  }

  for (const option of singleOptions) {
    const costs = scaleCosts(option.costs, count);
    if (canAfford(econ, costs)) return { kind: option.kind + "_x" + count, costs };
  }
  return null;
}

function failResponse(type, count, msg, daily = 0) {
  return {
    c2o3de: 0,
    m2s3g: msg,
    t2y3pe: safeInt(type, 0),
    c2o3unt: Math.max(-128, Math.min(127, safeInt(count, 0))),
    h2e3ro_list: [],
    d2a3ily_count: Math.max(0, safeInt(daily, 0)),
  };
}

function savePlayer(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try {
    ctx.store.savePlayer(ctx.player);
  } catch {
    // persistence failure is handled by the dispatcher's logging
  }
}

function pushPlayerInfo(ctx) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const info = playerInfo(ctx);
    if (info) ctx.send(11101, info);
  } catch {
    // A refresh push must never fail the draw itself.
  }
}

function pushHeroList(ctx) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const view = heroList(ctx);
    if (view) ctx.send(12000, view);
  } catch {
    // A hero list sync push must never fail the draw itself.
  }
}

function recruitListView(ctx, typeRows) {
  const { econ, dirty } = getEconomy(ctx.player, ctx.now);
  let changed = !!dirty;
  const list = [];
  for (const row of typeRows) {
    const { st, changed: stChanged } = ensureTypeState(econ, row.type, ctx.now);
    changed = changed || stChanged;
    list.push({
      t2y3pe: row.type,
      d2a3ily_count: st.daily_count,
      s2u3m_count: st.sum_count,
      t2e3n_ensure: st.ten_ensure,
    });
  }
  // 官服 12700 的列表按 type 7→1 返回，保持一致的展示顺序。
  list.sort((a, b) => b.t2y3pe - a.t2y3pe);
  if (changed) savePlayer(ctx);
  return { p2u3b_list: list };
}

function recruitDraw(ctx, rows) {
  const type = safeInt(ctx.data && ctx.data.t2y3pe, 0);
  const count = safeInt(ctx.data && ctx.data.c2o3unt, 0);
  if (!ctx.player) return failResponse(type, count, "角色未登录");
  if (type <= 0) return failResponse(type, count, "招募类型无效");
  const row = rows.find((x) => x.type === type);
  if (!row) return failResponse(type, count, "招募类型不存在");
  const range = rangeOf(row);
  if (count < range.min || count > range.max || count < 1) {
    return failResponse(type, count, `招募数量无效（${range.min}-${range.max}）`);
  }

  const { econ } = getEconomy(ctx.player, ctx.now);
  const { st } = ensureTypeState(econ, type, ctx.now);
  const coreR = ensureCore(ctx.player, ctx.config);
  const core = coreR && coreR.core ? coreR.core : (econ.__core || null);
  if (!core || !core.heroes || !Array.isArray(core.heroes.list)) {
    return failResponse(type, count, "角色数据未初始化", st.daily_count);
  }
  const pools = heroPools(ctx, row);
  if (pools.length === 0) {
    return failResponse(type, count, "当前版本招募英雄配置缺失", st.daily_count);
  }

  const freeCount = Math.max(0, safeInt(row.f2r3ee_count, 0));
  const free = count === 1 && freeCount > 0 && st.daily_count < freeCount;
  const costChoice = selectCost(econ, row, count, free);
  if (!costChoice) {
    return failResponse(type, count, "招募货币不足", st.daily_count);
  }
  const costBagIds = baseIdsOf(costChoice.costs);
  const beforeBag = captureBag(core, costBagIds);
  if (costChoice.costs.length > 0 && !payCosts(econ, costChoice.costs)) {
    return failResponse(type, count, "招募货币不足", st.daily_count);
  }

  const recR = ensureRecruit(econ, ctx.now);
  const rec = recR.rec;
  const ownedBase = new Set();
  for (const hero of core.heroes.list) {
    const id = safeInt(hero && hero.b2a3se_id, 0);
    if (id > 0) ownedBase.add(id);
  }

  const needFirstSingle = type === 1 && st.sum_count === 0;
  const needFirstTen = type === 1 && count >= 10 && !st.first_ten_done;
  const firstTenIndex = needFirstSingle ? 1 : 0;
  let gaveFirstTen = false;

  const results = [];
  const added = [];
  for (let i = 0; i < count; i++) {
    let picked = null;
    if (needFirstSingle && i === 0) {
      picked = drawFromPoolId(ctx, FIRST_SINGLE_TUTORIAL_POOL, rec);
    } else if (needFirstTen && i === firstTenIndex) {
      picked = drawFromPoolId(ctx, FIRST_TEN_TUTORIAL_POOL, rec);
      if (picked) gaveFirstTen = true;
    }
    if (!picked) {
      const forceFive = type === 1 && st.pity >= FIVE_STAR_PITY - 1;
      picked = drawHero(pools, rec, forceFive);
    }
    if (!picked) {
      // Pools were validated above; this should not happen. Refund as a guard.
      if (costChoice.costs.length > 0) grantItems(econ, costChoice.costs);
      return failResponse(type, count, "招募英雄配置异常", st.daily_count);
    }
    const hero = addHeroByBase(ctx.config, core, picked.baseId, picked.star);
    if (!hero) {
      if (costChoice.costs.length > 0) grantItems(econ, costChoice.costs);
      return failResponse(type, count, "招募英雄写入失败", st.daily_count);
    }
    const isNew = !ownedBase.has(picked.baseId);
    ownedBase.add(picked.baseId);
    results.push({
      b2a3se_id: picked.baseId,
      s2t3ar: safeInt(hero.s2t3ar, picked.star),
      i2s3_show_new: isNew ? 1 : 0,
    });
    added.push(picked);
    if (type === 1) {
      if (picked.star >= 5) st.pity = 0;
      else st.pity += 1;
    }
  }

  if (free) st.daily_count += 1;
  if (gaveFirstTen) st.first_ten_done = true;
  st.sum_count += count;

  const bonus = parseGoods(row.a2w3ard).map((item) => ({
    base_id: item.base_id,
    num: item.num * count,
  }));
  if (bonus.length) grantItems(econ, bonus);

  rec.results.push({
    at: safeInt(ctx.now, Date.now()),
    type,
    count,
    free,
    cost: costChoice.kind,
    heroes: results.map((r) => ({ b2a3se_id: r.b2a3se_id, s2t3ar: r.s2t3ar })),
  });
  if (rec.results.length > MAX_HISTORY) rec.results.splice(0, rec.results.length - MAX_HISTORY);
  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushBagDiff(ctx, beforeBag, costBagIds);
  pushHeroList(ctx);
  // 推送 12700 更新客户端每日免费次数，防止免费单抽按钮残留并二次静默扣券/扣钻
  try {
    const view12700 = Object.entries(recruitTypes(api)).map(([k, cfg]) => {
      const t = safeInt(cfg?.t2y3pe ?? k, 0);
      const rSt = typeState(rec, t);
      return {
        t2y3pe: t,
        d2a3ily_count: rSt.daily_count,
        t2o3tal_count: rSt.sum_count,
        b2a3o_di: rSt.pity,
      };
    }).filter((x) => x.t2y3pe > 0);
    if (typeof ctx.send === "function") {
      ctx.send(12700, {
        l2i3st: view12700,
        f2r3ee_count: safeInt(rec.types?.["1"]?.daily_count, 0),
        p2i3ty: safeInt(rec.types?.["1"]?.pity, 0),
      });
    }
  } catch { /* ignore */ }
  // 阵营招募(3-6)客户端跳过英雄结果弹窗，需推送 11311(t2y3pe=8) 展示奖励
  if (type >= 3 && type <= 6) {
    const tipRewards = [
      ...bonus.map((b) => ({ id: b.base_id, num: b.num })),
      ...results.map((r) => ({ id: r.b2a3se_id, num: 1 })),
    ];
    pushRewardTip(ctx, tipRewards, 8);
  }
  // 推送 12005 同步图鉴
  if (results.some((r) => r.i2s3_show_new === 1) && typeof ctx.send === "function") {
    try {
      const coreHeroes = ensureCore(ctx.player, ctx.config).core?.heroes?.list || [];
      const seen = new Set();
      const ids = [];
      for (const h of coreHeroes) {
        const bid = safeInt(h?.b2a3se_id, 0);
        if (bid > 0 && !seen.has(bid)) {
          seen.add(bid);
          ids.push({ b2a3se_id: bid, i2s3_award: 0, m2a3x_star: Math.max(1, safeInt(h?.s2t3ar, 1)) });
        }
      }
      ctx.send(12005, { i2d3s: ids });
    } catch { /* ignore */ }
  }

  try {
    recordProgressionEvent(ctx, PROGRESSION_EVENT_TYPES.recruitHero, count);
    if (results.some((r) => r.i2s3_show_new === 1)) {
      recordProgressionEvent(ctx, 109, 1);
    }
  } catch {
    // Task/guide progress is a side effect; do not fail a completed draw.
  }

  return {
    c2o3de: 1,
    m2s3g: "ok",
    t2y3pe: type,
    c2o3unt: count,
    h2e3ro_list: results,
    d2a3ily_count: st.daily_count,
  };
}

export function registerRecruit(dispatch) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(12700, (ctx) => recruitListView(ctx, typeRows(ctx)),
    "英雄招募类型列表（每日免费/累计次数/5星保底阈值）；主卡池 12700");

  reg(12701, (ctx) => recruitDraw(ctx, typeRows(ctx)),
    "英雄招募单抽/多抽：服务端扣费、新手保底(池101/104)、10抽5星保底、写 core.heroes、推 11101/12000/任务引导");
}

export default { registerRecruit };
