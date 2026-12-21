// 圣物祈愿（穹顶神殿，主招募窗口的圣物子页）：12720 信息、12721 抽取、12722 心愿圣物。
//
// 真实客户端入口：holyctrl.ts / holymdl.ts（holy_goods_lottery_cfg）。12723 礼包购买
// 已由 wish.js 实现，本文件不重复注册，也不改动 wish.js 的既有存档结构。
//
// 配置（holy_goods_lottery_cfg）：
//   [1] 全局常量：i2n3it_stage=1、big_award_num=50、first_floors=10、
//       first_color_num={2,1}、must_big_award_times=2、open_day=36、f2i3x_reward=[]
//   [2] 每期消耗/心愿池：l2o3ss={20210700,1} 单抽、m2o3re_loss={20210700,10} 十连、
//       r2a3nd_pool 红色圣物碎片池（150110601..150110644，共 44 个）、n2u3m=1 心愿可选数
//   [4] 每期礼包（g2i3ft_id=13001..13008，r2e3set_type=1 每日 / 2 活动，购买由 12723 处理）
//   a4c5tivity_gift_cfg[2] 礼包详情（价格/奖励/限购）
//
// 真实语义（客户端 help 8501 + 12721/12720 客户端字段）：
//   - 12721.color 驱动单抽/十连结果动画；12720.times / limit_times 显示
//     “再抽取 X 次，必定获得红色圣物！” 的保底进度。
//   - 红色圣物保底 4 档 40/60/80/100，抽到红色圣物后进入下一档并循环（help 8501）。
//     该档位阈值在配置中没有逐项字段，客户端 help 也无其它来源，所以按 help 固定为
//     [40, 60, 80, 100]；times 是当前档位内的累计抽数，tier 是档位下标。
//   - 前 first_floors=10 抽至少给 1 个 color>=2 的奖励（first_color_num={2,1}）。
//   - 抽到红色圣物时 50% 概率是 12722 选择的心愿圣物（help 8501）；奖励数量为
//     big_award_num=50 个红色圣物碎片。
//   - 其余奖励按 help 8501 的概率公示：橙色碎片*50 5%、紫色碎片*50 10%、
//     圣物自选碎片 8%、魔石 30%、圣物之晶 22.5%、洗练石 22.7%（红色碎片*50 基础 1.8%）。
//     物品表没有单独的抽取掉落表，因此这些类别按物品表/帮助文案映射；非碎片类数量
//     帮助没有写具体数字，按 1 个处理。
//
// 简化点/未使用字段：
//   - 配置没有每期开放/结束时间，固定使用 [1].i2n3it_stage，end_sec=0（客户端隐藏倒计时）。
//   - open_day=36 是系统开启条件，由客户端开放系统控制；与符文/魔宠子页一样这里不做二次拦截。
//   - must_big_award_times=2 与 f2i3x_reward、免费次数在配置中无对应协议字段语义，
//     当前未使用（不重复扣费、不臆造次数）。
//   - 12723 的每日礼包购买次数由本文件 12720/12721/12722 在跨日时清理
//     r2e3set_type=1 的 buyTimes（wish.js 仍按 gift_id 读写同一份 economy.holy.buyTimes）。
import {
  getEconomy, parseGoods, canAfford, payCosts, grantItems, safeInt, isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import {
  table, today, savePlayer, pushPlayerInfo, captureBag, pushBagDiff,
  pushRewardNotice, nextRandom, DEFAULT_RNG, baseIdsOf,
} from "./recruit-common.js";

const PATH = "systems/economy/holy.js";

/** 客户端 help 8501 明示的红色圣物保底 4 档（配置没有逐项字段）。 */
const RED_PITY_TIERS = [40, 60, 80, 100];

/** 颜色档：1=紫，2=橙，3=红（12721.color 用于客户端 xkin 动画）。 */
const REWARD_CATEGORIES = [
  { key: "red", color: 3, weight: 18, red: true },
  { key: "orange", color: 2, weight: 50 },
  { key: "purple", color: 1, weight: 100 },
  { key: "select", color: 3, weight: 80, amount: 1, items: [30250103] },
  { key: "stone", color: 1, weight: 300, amount: 1, items: [30450302] },
  { key: "crystal", color: 1, weight: 225, amount: 1, items: [20110401] },
  { key: "refine", color: 1, weight: 227, amount: 1, items: [250210401] },
];

function cfgOf(ctx) {
  return table(ctx, "holy_goods_lottery_cfg") || {};
}

function constsOf(cfg) {
  return isObject(cfg["1"]) ? cfg["1"] : {};
}

function constValue(consts, key, fallback = 0) {
  const entry = consts[key];
  if (entry && typeof entry === "object") {
    return entry.v2a3lue !== undefined ? entry.v2a3lue : entry.v2a3l;
  }
  return entry !== undefined ? entry : fallback;
}

function stageRow(cfg, stage) {
  const rows = isObject(cfg["2"]) ? cfg["2"] : {};
  return rows[String(stage)] || null;
}

function currentStage(cfg) {
  const consts = constsOf(cfg);
  const init = safeInt(constValue(consts, "i2n3it_stage", 0), 0);
  if (init > 0 && stageRow(cfg, init)) return init;
  const rows = isObject(cfg["2"]) ? cfg["2"] : {};
  const keys = Object.keys(rows)
    .map((x) => safeInt(x, 0))
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  return keys.length > 0 ? keys[0] : 1;
}

function parseIdList(text) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text || "").split(/[,\s]+/)) {
    const id = safeInt(raw, 0);
    if (id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function dailyGiftIds(cfg) {
  const ids = new Set();
  const rows = isObject(cfg["4"]) ? cfg["4"] : {};
  for (const row of Object.values(rows)) {
    if (!isObject(row) || safeInt(row.r2e3set_type, 0) !== 1) continue;
    const id = safeInt(row.g2i3ft_id, 0);
    if (id > 0) ids.add(id);
  }
  return ids;
}

function ensureHoly(econ, day, cfg) {
  if (!isObject(econ.holy)) econ.holy = { buyTimes: {} };
  const h = econ.holy;
  if (!isObject(h.buyTimes)) h.buyTimes = {};
  if (!Array.isArray(h.select)) h.select = [];
  if (!Array.isArray(h.results)) h.results = [];
  h.select = h.select.map((x) => safeInt(x, 0)).filter((x) => x > 0);
  h.times = Math.max(0, safeInt(h.times, 0));
  h.tier = Math.max(0, Math.min(RED_PITY_TIERS.length - 1, safeInt(h.tier, 0)));
  h.free_times = Math.max(0, safeInt(h.free_times, 0));
  h.first_used = Math.max(0, safeInt(h.first_used, 0));
  h.first_got = Math.max(0, safeInt(h.first_got, 0));
  h.first_done = !!h.first_done;
  h.total_draws = Math.max(0, safeInt(h.total_draws, 0));
  if (!Number.isFinite(Number(h.rng))) h.rng = DEFAULT_RNG;

  const prevDay = typeof h.day === "string" ? h.day : "";
  if (prevDay && prevDay !== day) {
    // 每日礼包（r2e3set_type=1）跨日清零；活动礼包（=2）保持。
    // 12723 的购买只写 buyTimes[giftId]，因此保持同一张 map 即可让既有礼包逻辑生效。
    const daily = dailyGiftIds(cfg);
    for (const id of daily) delete h.buyTimes[String(id)];
    h.free_times = 0;
  }
  h.day = day;
  return h;
}

function tierLimit(h) {
  return RED_PITY_TIERS[Math.max(0, Math.min(RED_PITY_TIERS.length - 1, safeInt(h.tier, 0)))] || 40;
}

function giftRowsCtx(ctx, cfg, stage) {
  const gifts = isObject(cfg["4"]) ? cfg["4"] : {};
  const detailAll = table(ctx, "a4c5tivity_gift_cfg") || {};
  const detail = isObject(detailAll["2"]) ? detailAll["2"] : {};
  const out = [];
  for (const [key, row] of Object.entries(gifts)) {
    if (!isObject(row) || safeInt(row.s2t3age, 0) !== stage) continue;
    const giftId = safeInt(row.g2i3ft_id, safeInt(key, 0));
    if (giftId <= 0 || !detail[String(giftId)]) continue;
    out.push({ id: giftId, row, detail: detail[String(giftId)] });
  }
  out.sort((a, b) => safeInt(a.row.s2o3rt, 0) - safeInt(b.row.s2o3rt, 0));
  return out;
}

function itemById(ctx, id) {
  const itemCfg = table(ctx, "i4t5em_cfg") || {};
  const goods = isObject(itemCfg.g2o3odsData) ? itemCfg.g2o3odsData : {};
  return goods[String(id)] || null;
}

/** 从物品表取圣物碎片：class=15、subclass=1、color=4(紫)/5(橙)。 */
function fragmentPoolByColor(ctx, color) {
  const itemCfg = table(ctx, "i4t5em_cfg") || {};
  const goods = isObject(itemCfg.g2o3odsData) ? itemCfg.g2o3odsData : {};
  const out = [];
  for (const [key, row] of Object.entries(goods)) {
    if (!isObject(row)) continue;
    if (safeInt(row.c2l3ass, 0) !== 15) continue;
    if (safeInt(row.s2u3bclass, 0) !== 1) continue;
    if (safeInt(row.c2o3lor, 0) !== color) continue;
    const id = safeInt(row.b2a3se_id, safeInt(key, 0));
    if (id > 0) out.push(id);
  }
  return out.sort((a, b) => a - b);
}

function categoriesFor(ctx, row, bigAwardNum) {
  const redPool = parseIdList(row && row.r2a3nd_pool);
  const special = { select: 30250103, stone: 30450302, crystal: 20110401, refine: 250210401 };
  const out = [];
  for (const def of REWARD_CATEGORIES) {
    let items;
    let amount;
    if (def.key === "red") {
      items = redPool;
      amount = Math.max(1, bigAwardNum);
    } else if (def.key === "orange") {
      items = fragmentPoolByColor(ctx, 5);
      amount = Math.max(1, bigAwardNum);
    } else if (def.key === "purple") {
      items = fragmentPoolByColor(ctx, 4);
      amount = Math.max(1, bigAwardNum);
    } else {
      items = (def.items || [special[def.key]])
        .map((id) => safeInt(id, 0))
        .filter((id) => id > 0 && itemById(ctx, id));
      amount = Math.max(1, safeInt(def.amount, 1));
    }
    if (!items || items.length === 0) continue;
    out.push({ ...def, items, amount });
  }
  return out;
}

function pickCategory(cats, rand, minColor) {
  let pool = cats;
  if (minColor > 0) {
    const filtered = cats.filter((c) => c.color >= minColor);
    if (filtered.length > 0) pool = filtered;
  }
  let total = 0;
  for (const c of pool) total += Math.max(0, safeInt(c.weight, 0));
  if (total <= 0) {
    return pool.length ? pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))] : null;
  }
  let roll = rand() * total;
  for (const c of pool) {
    roll -= Math.max(0, safeInt(c.weight, 0));
    if (roll < 0) return c;
  }
  return pool[pool.length - 1];
}

function pickRandItem(items, rand) {
  if (!items || items.length === 0) return 0;
  const idx = Math.min(items.length - 1, Math.max(0, Math.floor(rand() * items.length)));
  return safeInt(items[idx], 0);
}

function failDraw(h, msg) {
  return {
    code: 0,
    msg,
    free_times: h ? h.free_times : 0,
    times: h ? h.times : 0,
    limit_times: h ? tierLimit(h) : RED_PITY_TIERS[0],
    reward: [],
    color: 0,
  };
}

export function holyList(ctx) {
  const day = today(ctx);
  const cfg = cfgOf(ctx);
  const stage = currentStage(cfg);
  const row = stageRow(cfg, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const h = ensureHoly(econ, day, cfg);
  const gifts = giftRowsCtx(ctx, cfg, stage).map((g) => ({
    gift_id: g.id,
    buy_times: Math.max(0, safeInt(h.buyTimes[String(g.id)], 0)),
  }));
  const pool = new Set(parseIdList(row && row.r2a3nd_pool));
  const selected = h.select.filter((id) => pool.size === 0 || pool.has(id));
  savePlayer(ctx);
  return {
    stage,
    end_sec: 0,
    free_times: h.free_times,
    times: h.times,
    list: gifts,
    select_list: selected.map((id) => ({ item_id: id })),
    limit_times: tierLimit(h),
  };
}

export function holySelect(ctx) {
  const day = today(ctx);
  const cfg = cfgOf(ctx);
  const stage = currentStage(cfg);
  const row = stageRow(cfg, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const h = ensureHoly(econ, day, cfg);
  const pool = parseIdList(row && row.r2a3nd_pool);
  const allow = new Set(pool);
  const maxPick = Math.max(1, safeInt(row && row.n2u3m, 1));
  const fail = (msg) => ({
    code: 0,
    msg,
    item_list: h.select
      .filter((id) => allow.has(id))
      .map((id) => ({ item_id: id })),
  });
  if (!row || pool.length === 0) return fail("本期心愿圣物配置缺失");
  const input = Array.isArray(ctx.data && ctx.data.item_list) ? ctx.data.item_list : [];
  const chosen = [];
  const seen = new Set();
  for (const item of input) {
    const id = safeInt(item && item.item_id, 0);
    if (id <= 0 || !allow.has(id)) return fail("心愿圣物不存在");
    if (seen.has(id)) continue;
    seen.add(id);
    chosen.push(id);
  }
  if (chosen.length === 0) return fail("请选择心愿圣物");
  if (chosen.length > maxPick) return fail(`最多只能选择${maxPick}个心愿圣物`);
  h.select = chosen;
  savePlayer(ctx);
  return {
    code: 1,
    msg: "ok",
    item_list: chosen.map((id) => ({ item_id: id })),
  };
}

export function holyDraw(ctx) {
  const day = today(ctx);
  const cfg = cfgOf(ctx);
  const stage = currentStage(cfg);
  const row = stageRow(cfg, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const h = ensureHoly(econ, day, cfg);
  const times = safeInt(ctx.data && ctx.data.t2i3mes, 0);
  if (!row) return failDraw(h, "本期圣物祈愿配置缺失");
  if (times !== 1 && times !== 10) return failDraw(h, "抽取次数只能为1或10");

  const consts = constsOf(cfg);
  const bigAwardNum = Math.max(1, safeInt(constValue(consts, "big_award_num", 50), 50));
  const cats = categoriesFor(ctx, row, bigAwardNum);
  if (cats.length === 0) return failDraw(h, "本期圣物祈愿奖池配置缺失");

  const singleCosts = parseGoods(row.l2o3ss);
  const tenCosts = parseGoods(row.m2o3re_loss);
  if (times === 10 && tenCosts.length === 0) return failDraw(h, "十连消耗配置缺失");
  if (times === 1 && singleCosts.length === 0 && h.free_times <= 0) return failDraw(h, "单抽消耗配置缺失");
  const costs = times === 10 ? tenCosts : singleCosts;
  const useFree = times === 1 && h.free_times > 0;
  if (!useFree && costs.length > 0 && !canAfford(econ, costs)) {
    return failDraw(h, "圣物秘钥不足");
  }

  const redPool = parseIdList(row.r2a3nd_pool);
  const selectedValid = h.select.filter((id) => redPool.includes(id));
  const firstFloors = Math.max(0, safeInt(constValue(consts, "f2i3rst_floors", 0), 0));
  const firstPair = parseGoods(constValue(consts, "f2i3rst_color_num", ""));
  const firstColor = firstPair.length > 0 ? Math.max(1, safeInt(firstPair[0].base_id, 1)) : 0;
  const firstNeed = firstPair.length > 0 ? Math.max(1, safeInt(firstPair[0].num, 1)) : 0;

  // 记录受影响的背包物品（消耗 + 可能获得的物品），用于 11303/11304 推送。
  const affected = new Set([
    ...baseIdsOf(costs),
    ...selectedValid,
    ...redPool,
    ...cats.flatMap((c) => c.items),
  ]);
  const core = ensureCore(ctx.player, ctx.config).core;
  const before = captureBag(core, [...affected]);

  if (useFree) {
    h.free_times = Math.max(0, h.free_times - 1);
  } else if (costs.length > 0 && !payCosts(econ, costs)) {
    return failDraw(h, "圣物秘钥不足");
  }

  const picked = new Map();
  const addReward = (id, amount) => {
    const key = safeInt(id, 0);
    const n = safeInt(amount, 0);
    if (key > 0 && n > 0) picked.set(key, (picked.get(key) || 0) + n);
  };
  let bestColor = 1;
  const draws = [];

  for (let i = 0; i < times; i++) {
    h.times += 1;
    h.total_draws += 1;
    if (firstFloors > 0 && !h.first_done) {
      h.first_used = Math.min(firstFloors, h.first_used + 1);
    }
    const forceRed = h.times >= tierLimit(h);
    const forceFirst = firstFloors > 0 && !h.first_done && h.first_used >= firstFloors
      && firstColor > 0 && h.first_got < firstNeed;
    let cat;
    if (forceRed) {
      cat = cats.find((c) => c.red) || null;
    }
    if (!cat) {
      cat = pickCategory(cats, () => nextRandom(h), forceFirst ? firstColor : 0);
    }
    if (!cat) {
      // 理论上 categoriesFor 已保证非空；回退退款，避免半途扣费。
      if (useFree) h.free_times += 1;
      else if (costs.length > 0) grantItems(econ, costs);
      return failDraw(h, "奖池抽取失败");
    }

    let itemId = 0;
    if (cat.red && selectedValid.length > 0) {
      // 帮助 8501：抽到红色圣物时有 50% 概率为心愿圣物。
      const wishRoll = nextRandom(h);
      if (wishRoll < 0.5) itemId = selectedValid[0];
    }
    if (itemId <= 0) itemId = pickRandItem(cat.items, () => nextRandom(h));
    const amount = Math.max(1, safeInt(cat.amount, 1));
    addReward(itemId, amount);
    bestColor = Math.max(bestColor, safeInt(cat.color, 1));
    draws.push({
      category: cat.key,
      item_id: itemId,
      item_num: amount,
      color: safeInt(cat.color, 1),
    });

    if (firstFloors > 0 && !h.first_done && firstColor > 0
      && safeInt(cat.color, 1) >= firstColor) {
      h.first_got += 1;
    }
    if (firstFloors > 0 && h.first_used >= firstFloors) h.first_done = true;

    if (cat.red) {
      // 抽到红色圣物：保底进入下一档并循环，当前档进度归零。
      h.tier = (h.tier + 1) % RED_PITY_TIERS.length;
      h.times = 0;
    }
  }

  const rewards = [...picked.entries()]
    .filter(([, n]) => n > 0)
    .map(([base_id, num]) => ({ base_id, num }));
  if (rewards.length > 0) grantItems(econ, rewards);

  h.results.push({
    at: ctx.now,
    stage,
    times,
    rewards: rewards.map((r) => ({ base_id: r.base_id, num: r.num })),
    draws,
  });
  if (h.results.length > 50) h.results.splice(0, h.results.length - 50);

  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushBagDiff(ctx, before, [...affected]);
  // 客户端 bc1p12721s 会从 12721.reward 自己弹出结算框，不再重复推送 11311(t2y3pe=1)

  return {
    code: 1,
    msg: "ok",
    free_times: h.free_times,
    times: h.times,
    limit_times: tierLimit(h),
    reward: rewards.map((r) => ({ item_id: r.base_id, item_num: r.num })),
    color: bestColor,
  };
}

export function registerHoly(dispatch) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  reg(12720, (ctx) => holyList(ctx),
    "圣物祈愿信息：当期配置、免费/保底进度、礼包购买次数、已选心愿圣物");
  reg(12721, (ctx) => holyDraw(ctx),
    "圣物祈愿抽取：扣圣物秘钥、概率奖池、红色圣物 40/60/80/100 保底、心愿圣物 50% 判定");
  reg(12722, (ctx) => holySelect(ctx),
    "圣物祈愿心愿圣物选择：校验红色碎片池与 n2u3m 上限并持久化");
}

export default { registerHoly };
