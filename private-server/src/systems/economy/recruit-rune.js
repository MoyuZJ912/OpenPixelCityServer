// 符文祈愿（主招募窗口子页）：12702 列表、12703 抽取、12704 礼包、12708 自选符文。
//
// 真实客户端入口：recruitctrl->heroctrl，协议 12702/12703/12704/12708。
// 配置：
//   h4e5ro_star_lottery_cfg[1] 全局常量（初始期数/前10抽保底/红色品质）
//   h4e5ro_star_lottery_cfg[2] 每期配置（期名、免费次数、单抽/十连消耗、总次数）
//   h4e5ro_star_lottery_cfg[3] 每期奖池（按 stage 过滤，w2e3ight 权重）
//   h4e5ro_star_lottery_cfg[4] 每期礼包（g2i3ft_id + 每日/活动限购）
//   a4c5tivity_gift_cfg[2]     礼包详情（价格/奖励/每日限购）
//
// 简化点：
//   - 配置没有各期的开放/结束时间，当前期数固定为 [1].i2n3it_stage（1），
//     e2n3d_sec 返回 0（客户端隐藏倒计时）。
//   - 客户端每日刷新按 8 点显示（cz8dian），服务端沿用 economy 的 UTC+8 自然日。
//   - 幸运大奖/自选符文：累计抽取达到 [2][stage].t2i3mes 时，从 12708 选中的
//     [2][stage].r2a3nd_pool 符文中随机给 1 个，进度归零后继续累计。
import {
  getEconomy, parseGoods, canAfford, payCosts, grantItems,
  safeInt, isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import {
  table, today, savePlayer, pushPlayerInfo, captureBag, pushBagDiff,
  pushRewardNotice, nextRandom, DEFAULT_RNG, giftUnlocked, baseIdsOf,
} from "./recruit-common.js";

const PATH = "systems/economy/recruit-rune.js";

function tableOf(ctx, name) {
  return table(ctx, name) || {};
}

function stageRow(ctx, stage) {
  const cfg = tableOf(ctx, "h4e5ro_star_lottery_cfg");
  const rows = isObject(cfg["2"]) ? cfg["2"] : {};
  return rows[String(stage)] || null;
}

function currentStage(ctx) {
  const cfg = tableOf(ctx, "h4e5ro_star_lottery_cfg");
  const consts = isObject(cfg["1"]) ? cfg["1"] : {};
  const init = consts.i2n3it_stage && consts.i2n3it_stage.v2a3lue;
  if (safeInt(init, 0) > 0) return safeInt(init, 1);
  const rows = isObject(cfg["2"]) ? cfg["2"] : {};
  const keys = Object.keys(rows).map((x) => safeInt(x, 0)).filter((x) => x > 0).sort((a, b) => a - b);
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

function ensureRune(econ, day) {
  if (!isObject(econ.recruit)) econ.recruit = { day, types: {}, rng: DEFAULT_RNG, results: [] };
  const rec = econ.recruit;
  if (!isObject(rec.rune)) rec.rune = { day, stages: {}, rng: DEFAULT_RNG };
  const rune = rec.rune;
  if (!isObject(rune.stages)) rune.stages = {};
  if (!Number.isFinite(Number(rune.rng))) rune.rng = DEFAULT_RNG;
  if (typeof rune.day !== "string") rune.day = day;
  return rune;
}

function ensureStage(rune, stage, day) {
  let st = rune.stages[String(stage)];
  if (!isObject(st)) {
    st = {};
    rune.stages[String(stage)] = st;
  }
  const defaults = {
    day,
    free_times: 0,
    gold_times: 0,
    red_times: 0,
    progress: 0,
    selected: [],
    gifts: {},
    first_used: 0,
    first_got: 0,
    first_done: false,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (st[key] === undefined) st[key] = Array.isArray(value) ? [] : (isObject(value) ? {} : value);
  }
  if (!Array.isArray(st.selected)) st.selected = [];
  if (!isObject(st.gifts)) st.gifts = {};
  st.free_times = Math.max(0, safeInt(st.free_times, 0));
  st.gold_times = Math.max(0, safeInt(st.gold_times, 0));
  st.red_times = Math.max(0, safeInt(st.red_times, 0));
  st.progress = Math.max(0, safeInt(st.progress, 0));
  st.first_used = Math.max(0, safeInt(st.first_used, 0));
  st.first_got = Math.max(0, safeInt(st.first_got, 0));
  st.first_done = !!st.first_done;
  // 每日字段：免费次数、今日星钻次数。跨日只清这两项。
  if (st.day !== day) {
    st.day = day;
    st.free_times = 0;
    st.gold_times = 0;
  }
  return st;
}

function giftResetType(entry) {
  return safeInt(entry && entry.r2e3set_type, 0);
}

function giftTimes(st, giftId, resetType, day) {
  const e = st.gifts[String(giftId)];
  if (!e) return 0;
  if (resetType === 1 && e.day !== day) return 0;
  return Math.max(0, safeInt(e.n, 0));
}

function setGiftTimes(st, giftId, n, day) {
  st.gifts[String(giftId)] = { n: Math.max(0, safeInt(n, 0)), day };
}

function giftRowsForStage(ctx, stage) {
  const cfg = tableOf(ctx, "h4e5ro_star_lottery_cfg");
  const gifts = isObject(cfg["4"]) ? cfg["4"] : {};
  const detail = tableOf(ctx, "a4c5tivity_gift_cfg");
  const giftDetail = isObject(detail["2"]) ? detail["2"] : {};
  const out = [];
  for (const [key, row] of Object.entries(gifts)) {
    if (!isObject(row) || safeInt(row.s2t3age, 0) !== stage) continue;
    const giftId = safeInt(row.g2i3ft_id, safeInt(key, 0));
    if (giftId <= 0) continue;
    const detailRow = giftDetail[String(giftId)];
    if (!detailRow) continue;
    out.push({ id: giftId, row, detail: detailRow });
  }
  out.sort((a, b) => safeInt(a.row.s2o3rt, 0) - safeInt(b.row.s2o3rt, 0));
  return out;
}

function validSelected(row, st) {
  const pool = parseIdList(row && row.r2a3nd_pool);
  const allow = new Set(pool);
  const out = [];
  const seen = new Set();
  for (const raw of st.selected || []) {
    const id = safeInt(raw, 0);
    if (id <= 0 || !allow.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function pickWeighted(rows, rand, forceColor, threshold) {
  let candidates = rows;
  if (forceColor) {
    const filtered = rows.filter((r) => safeInt(r.c2o3lor, 0) >= threshold);
    if (filtered.length > 0) candidates = filtered;
  }
  let total = 0;
  for (const row of candidates) {
    const w = Math.max(0, safeInt(row.w2e3ight, 0));
    total += w;
  }
  if (total <= 0) {
    const idx = Math.min(candidates.length - 1, Math.floor(rand() * candidates.length));
    return candidates[idx] || null;
  }
  let roll = rand() * total;
  for (const row of candidates) {
    roll -= Math.max(0, safeInt(row.w2e3ight, 0));
    if (roll < 0) return row;
  }
  return candidates[candidates.length - 1];
}

function scaled(costs, count) {
  return (costs || []).map((c) => ({ base_id: c.base_id, num: c.num * count }));
}

function chooseCost(econ, row, st, count) {
  const maxTimes = Math.max(1, safeInt(row.m2a3x_times, 10));
  const freeLimit = Math.max(0, safeInt(row.f2r3ee, 0));
  if (count === 1 && freeLimit > st.free_times) return { kind: "free", costs: [], gold: 0 };

  const goldMax = Math.max(0, safeInt(row.m2a3x_gold_times, 0));
  const goldLeft = Math.max(0, goldMax - st.gold_times);
  const unit = parseGoods(row.l2o3ss);
  const unitGold = parseGoods(row.g2o3ld_loss);
  const multi = parseGoods(row.m2o3re_loss);
  const multiGold = parseGoods(row.m2o3re_gold_loss);

  if (count === maxTimes && maxTimes > 1) {
    if (multi.length > 0 && canAfford(econ, multi)) return { kind: "multi", costs: multi, gold: 0 };
    if (multiGold.length > 0 && goldLeft >= count && canAfford(econ, multiGold)) {
      return { kind: "multi_gold", costs: multiGold, gold: count };
    }
    if (multi.length === 0 && unit.length > 0) {
      const c = scaled(unit, count);
      if (canAfford(econ, c)) return { kind: "unit_x" + count, costs: c, gold: 0 };
    }
    return null;
  }

  if (unit.length > 0) {
    const c = scaled(unit, count);
    if (canAfford(econ, c)) return { kind: "unit_x" + count, costs: c, gold: 0 };
  }
  if (unitGold.length > 0 && goldLeft >= count) {
    const c = scaled(unitGold, count);
    if (canAfford(econ, c)) return { kind: "gold_x" + count, costs: c, gold: count };
  }
  return null;
}

function failRune(st, limit, msg) {
  return {
    c2o3de: 0,
    m2s3g: msg,
    f2r3ee_times: st ? st.free_times : 0,
    g2o3ld_times: st ? st.gold_times : 0,
    r2e3d_times: st ? st.red_times : 0,
    t2i3mes: st ? st.progress : 0,
    limit_times: limit,
    reward: [],
  };
}

export function runeList(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const row = stageRow(ctx, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const rune = ensureRune(econ, day);
  const st = ensureStage(rune, stage, day);
  const limit = row ? Math.max(0, safeInt(row.t2i3mes, 0)) : 0;
  const selected = row ? validSelected(row, st) : [];

  const giftList = [];
  if (row) {
    for (const g of giftRowsForStage(ctx, stage)) {
      giftList.push({
        g2i3ft_id: g.id,
        b2u3y_times: giftTimes(st, g.id, giftResetType(g.row), day),
      });
    }
  }
  const pool = row ? parseIdList(row.r2a3nd_pool) : [];

  savePlayer(ctx);
  return {
    s2t3age: stage,
    e2n3d_sec: 0,
    f2r3ee_times: st.free_times,
    g2o3ld_times: st.gold_times,
    r2e3d_times: st.red_times,
    l2i3st: giftList,
    p2o3ol: pool.map((id) => ({ i2t3em_base_id: id })),
    i2t3em_list: selected.map((id) => ({ i2t3em_id: id })),
    s2e3lect_list: selected.map((id) => ({ i2t3em_id: id })),
    t2i3mes: st.progress,
    red_status: 0,
    limit_times: limit,
  };
}

export function runeDraw(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const row = stageRow(ctx, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const rune = ensureRune(econ, day);
  const st = ensureStage(rune, stage, day);
  const limit = row ? Math.max(0, safeInt(row.t2i3mes, 0)) : 0;
  if (!row) return failRune(st, limit, "本期符文祈愿配置缺失");

  const maxTimes = Math.max(1, safeInt(row.m2a3x_times, 10));
  const count = safeInt(ctx.data && ctx.data.t2i3mes, 0);
  if (count < 1 || count > maxTimes) return failRune(st, limit, `抽取次数无效（1-${maxTimes}）`);

  const cfg = tableOf(ctx, "h4e5ro_star_lottery_cfg");
  const poolTable = isObject(cfg["3"]) ? cfg["3"] : {};
  const rows = Object.values(poolTable).filter((r) => r && safeInt(r.s2t3age, 0) === stage);
  if (rows.length === 0) return failRune(st, limit, "本期符文祈愿奖池配置缺失");

  const selected = validSelected(row, st);
  if (limit > 0 && st.progress + count >= limit && selected.length === 0) {
    return failRune(st, limit, "请先选择自选传说符文");
  }

  const choice = chooseCost(econ, row, st, count);
  if (!choice) return failRune(st, limit, "原初符文不足");

  const affected = [
    ...baseIdsOf(choice.costs),
    ...rows.map((r) => safeInt(r.i2t3em_id, 0)),
    ...selected,
  ];
  const core = ensureCore(ctx.player, ctx.config).core;
  const before = captureBag(core, affected);

  if (choice.costs.length > 0 && !payCosts(econ, choice.costs)) {
    return failRune(st, limit, "原初符文不足");
  }
  if (choice.kind === "free") st.free_times += 1;
  if (choice.gold > 0) st.gold_times += choice.gold;

  const consts = isObject(cfg["1"]) ? cfg["1"] : {};
  const firstFloors = Math.max(0, safeInt(consts.f2i3rst_floors && consts.f2i3rst_floors.v2a3lue, 0));
  const redColor = Math.max(1, safeInt(consts.r2e3d_color && consts.r2e3d_color.v2a3lue, 3));
  const firstPair = parseGoods(consts.f2i3rst_color_num && consts.f2i3rst_color_num.v2a3lue)[0];
  const firstThreshold = firstPair ? Math.max(redColor, safeInt(firstPair.base_id, redColor)) : redColor;
  const firstNeed = firstPair ? Math.max(1, safeInt(firstPair.num, 1)) : 1;

  const picked = new Map();
  const addReward = (id, num) => {
    const key = safeInt(id, 0);
    const n = safeInt(num, 0);
    if (key <= 0 || n <= 0) return;
    picked.set(key, (picked.get(key) || 0) + n);
  };

  for (let i = 0; i < count; i++) {
    st.progress += 1;
    if (firstFloors > 0 && !st.first_done) {
      st.first_used = Math.min(firstFloors, st.first_used + 1);
    }
    const forceColor = firstFloors > 0
      && !st.first_done
      && st.first_used >= firstFloors
      && st.first_got < firstNeed;
    const rewardRow = pickWeighted(rows, () => nextRandom(rune), forceColor, firstThreshold);
    if (!rewardRow) {
      // 配置存在有效奖池时不应走到这里；回退退款并返回失败。
      if (choice.costs.length > 0) grantItems(econ, choice.costs);
      if (choice.kind === "free") st.free_times = Math.max(0, st.free_times - 1);
      if (choice.gold > 0) st.gold_times = Math.max(0, st.gold_times - choice.gold);
      st.progress = Math.max(0, st.progress - 1);
      return failRune(st, limit, "奖池抽取失败");
    }
    addReward(rewardRow.i2t3em_id, rewardRow.i2t3em_num);
    const color = safeInt(rewardRow.c2o3lor, 0);
    if (color >= redColor) st.red_times += 1;
    if (firstFloors > 0 && st.first_used <= firstFloors && color >= firstThreshold) st.first_got += 1;
    if (firstFloors > 0 && st.first_used >= firstFloors) st.first_done = true;

    if (limit > 0 && st.progress >= limit) {
      // 累计抽取达到本期上限：从自选传说符文中必得 1 个。
      if (selected.length > 0) {
        const idx = Math.min(selected.length - 1, Math.floor(nextRandom(rune) * selected.length));
        addReward(selected[idx], 1);
        st.red_times += 1;
      }
      st.progress -= limit;
    }
  }

  const rewards = [...picked.entries()].map(([base_id, num]) => ({ base_id, num }));
  if (rewards.length > 0) grantItems(econ, rewards);

  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushBagDiff(ctx, before, affected);

  return {
    c2o3de: 1,
    m2s3g: "ok",
    f2r3ee_times: st.free_times,
    g2o3ld_times: st.gold_times,
    r2e3d_times: st.red_times,
    t2i3mes: st.progress,
    limit_times: limit,
    reward: rewards.map((r) => ({ item_id: r.base_id, item_num: r.num })),
  };
}

export function runeBuyGift(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const row = stageRow(ctx, stage);
  const giftId = safeInt(ctx.data && ctx.data.g2i3ft_id, 0);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const rune = ensureRune(econ, day);
  const st = ensureStage(rune, stage, day);

  const gift = giftRowsForStage(ctx, stage).find((g) => g.id === giftId);
  if (!row || !gift) {
    return {
      c2o3de: 0,
      m2s3g: "礼包不存在",
      g2i3ft_id: giftId,
      b2u3y_times: 0,
    };
  }
  const resetType = giftResetType(gift.row);
  const bought = giftTimes(st, giftId, resetType, day);
  const fail = (msg) => ({
    c2o3de: 0,
    m2s3g: msg,
    g2i3ft_id: giftId,
    b2u3y_times: bought,
  });

  if (!giftUnlocked(ctx, gift.detail)) return fail("礼包尚未解锁");
  if (safeInt(gift.detail.c2h3arge_id, 0) > 0) return fail("该礼包需通过充值购买");
  const limit = Math.max(0, safeInt(gift.detail.l2i3mit_num, 0));
  if (limit > 0 && bought >= limit) return fail("礼包已售罄");

  const price = safeInt(gift.detail.s2e3ll_price, 0);
  const bid = safeInt(gift.detail.s2e3ll_bid, 0);
  const costs = [];
  if (price > 0) {
    if (bid <= 0) return fail("礼包价格配置异常");
    costs.push({ base_id: bid, num: price });
    if (!canAfford(econ, costs)) return fail("购买所需货币不足");
  }

  const rewards = parseGoods(gift.detail.a2w3ard);
  const core = ensureCore(ctx.player, ctx.config).core;
  const before = captureBag(core, baseIdsOf([...costs, ...rewards]));

  if (costs.length > 0 && !payCosts(econ, costs)) return fail("购买所需货币不足");
  if (rewards.length > 0) grantItems(econ, rewards);
  setGiftTimes(st, giftId, bought + 1, day);

  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushBagDiff(ctx, before, baseIdsOf([...costs, ...rewards]));
  pushRewardNotice(ctx, 1, rewards);

  return {
    c2o3de: 1,
    m2s3g: "ok",
    g2i3ft_id: giftId,
    b2u3y_times: bought + 1,
  };
}

export function runeSelect(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const row = stageRow(ctx, stage);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const rune = ensureRune(econ, day);
  const st = ensureStage(rune, stage, day);
  if (!row) {
    return { c2o3de: 0, m2s3g: "本期符文祈愿配置缺失", i2t3em_list: [] };
  }
  const pool = parseIdList(row.r2a3nd_pool);
  const allow = new Set(pool);
  const maxPick = Math.max(1, safeInt(row.n2u3m, 1));
  const input = Array.isArray(ctx.data && ctx.data.i2t3em_list) ? ctx.data.i2t3em_list : [];
  const chosen = [];
  const seen = new Set();
  for (const item of input) {
    const id = safeInt(item && item.i2t3em_id, 0);
    if (id <= 0 || !allow.has(id) || seen.has(id)) continue;
    seen.add(id);
    chosen.push(id);
  }
  const fail = (msg) => ({
    c2o3de: 0,
    m2s3g: msg,
    i2t3em_list: st.selected.map((id) => ({ i2t3em_id: id })),
  });
  if (chosen.length === 0) return fail("至少选择1个符文");
  if (chosen.length > maxPick) return fail(`最多只能选择${maxPick}个符文`);

  st.selected = chosen;
  savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    i2t3em_list: chosen.map((id) => ({ i2t3em_id: id })),
  };
}

export function registerRuneRecruit(dispatch) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });
  reg(12702, (ctx) => runeList(ctx),
    "符文祈愿列表：当前期数、免费/星钻次数、礼包购买次数、自选传说符文池、累计抽取进度");
  reg(12703, (ctx) => runeDraw(ctx),
    "符文祈愿抽取：服务端扣原初符文/免费次数、加权奖池、前10抽红色保底、累计满120次必得自选传说符文");
  reg(12704, (ctx) => runeBuyGift(ctx),
    "符文祈愿礼包：每日/活动限购、星钻扣费、发奖并推送 11101/11303/11311");
  reg(12708, (ctx) => runeSelect(ctx),
    "符文祈愿自选传说符文：校验 r2a3nd_pool 与 n2u3m 上限并持久化");
}

export default { registerRuneRecruit };
