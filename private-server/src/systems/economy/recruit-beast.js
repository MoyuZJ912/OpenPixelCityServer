// 魔宠召唤（主招募窗口子页）：12705 列表、12706 抽取、12707 礼包、12709 选择 UP 魔宠。
//
// 真实客户端入口：recruitctrl->beastctrl，协议 12705/12706/12707/12709。
// 配置：
//   b4e5ast_lottery_cfg[2] 每期（神兽1期..5期）消耗：l2o3ss 单抽、m2o3re_loss 十连
//   b4e5ast_lottery_cfg[3] 奖池行（按 p2o3ol_id 分组；t2y3pe=2 为可自选 UP 魔宠）
//   b4e5ast_lottery_cfg[4] 礼包（g2i3ft_id -> sort/unlock/desc）
//   b4e5ast_lottery_cfg[5] 幸运值区间 -> 奖池 id
//   a4c5tivity_gift_cfg[2] 礼包详情（价格/奖励/限购）
//
// 简化点：
//   - 配置没有每期的开放/结束时间，固定使用最小期数（1），e2n3d_sec=0。
//   - 配置[3] 没有权重字段：每次抽取在当期奖池行中等概率选取。
//     UP 魔宠（12709 选中的 p2o3s）在前 1000 幸运值满时必出（客户端文案：
//     “幸运值达到1000点后抽取必出大奖”）；每次未触发大奖的抽取幸运值 +1，
//     大奖后幸运值归零。
//   - b4e5ast_lottery_cfg[4] 没有 r2e3set_type：充值礼包按活动限购(2)、
//     免费/货币礼包按每日限购(1) 推导。
import {
  getEconomy, parseGoods, canAfford, payCosts, grantItems, safeInt, isObject,
} from "./state.js";
import { ensureCore } from "../core/state.js";
import {
  table, today, savePlayer, pushPlayerInfo, captureBag, pushBagDiff,
  pushRewardNotice, nextRandom, DEFAULT_RNG, giftUnlocked, baseIdsOf, nowMs,
} from "./recruit-common.js";

const PATH = "systems/economy/recruit-beast.js";
const LUCKY_MAX = 1000;

function cfgOf(ctx, key) {
  const cfg = table(ctx, "b4e5ast_lottery_cfg") || {};
  return isObject(cfg[String(key)]) ? cfg[String(key)] : {};
}

function stageRows(ctx) {
  return cfgOf(ctx, 2);
}

function currentStage(ctx) {
  const rows = stageRows(ctx);
  const keys = Object.keys(rows).map((x) => safeInt(x, 0)).filter((x) => x > 0).sort((a, b) => a - b);
  return keys.length > 0 ? keys[0] : 1;
}

/** 礼包 id 8000-8008 -> 1 期，8010-8018 -> 2 期 ... 8040-8048 -> 5 期。 */
function giftStage(giftId) {
  const id = safeInt(giftId, 0);
  if (id < 8000 || id >= 8100) return 0;
  return Math.floor(id / 10) - 799;
}

function ensureBeast(econ, day) {
  if (!isObject(econ.recruit)) econ.recruit = { day, types: {}, rng: DEFAULT_RNG, results: [] };
  const rec = econ.recruit;
  if (!isObject(rec.beast)) rec.beast = { day, stages: {}, rng: DEFAULT_RNG };
  const beast = rec.beast;
  if (!isObject(beast.stages)) beast.stages = {};
  if (!Number.isFinite(Number(beast.rng))) beast.rng = DEFAULT_RNG;
  if (typeof beast.day !== "string") beast.day = day;
  return beast;
}

function ensureStage(beast, stage, day) {
  let st = beast.stages[String(stage)];
  if (!isObject(st)) {
    st = {};
    beast.stages[String(stage)] = st;
  }
  const defaults = { day, free_times: 0, lucky: 0, pos: 0, gifts: {} };
  for (const [key, value] of Object.entries(defaults)) {
    if (st[key] === undefined) st[key] = isObject(value) ? {} : value;
  }
  if (!isObject(st.gifts)) st.gifts = {};
  st.free_times = Math.max(0, safeInt(st.free_times, 0));
  st.lucky = Math.max(0, Math.min(LUCKY_MAX, safeInt(st.lucky, 0)));
  st.pos = Math.max(0, safeInt(st.pos, 0));
  if (st.day !== day) {
    st.day = day;
    st.free_times = 0;
  }
  return st;
}

function giftResetType(detail) {
  return safeInt(detail && detail.c2h3arge_id, 0) > 0 ? 2 : 1;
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

function giftRows(ctx, stage) {
  const gifts = cfgOf(ctx, 4);
  const detail = table(ctx, "a4c5tivity_gift_cfg") || {};
  const giftDetail = isObject(detail["2"]) ? detail["2"] : {};
  const out = [];
  for (const [key, row] of Object.entries(gifts)) {
    const giftId = safeInt(key, 0);
    if (giftId <= 0 || giftStage(giftId) !== stage) continue;
    const detailRow = giftDetail[String(giftId)];
    if (!detailRow) continue;
    out.push({ id: giftId, row: isObject(row) ? row : {}, detail: detailRow });
  }
  out.sort((a, b) => safeInt(a.row.s2o3rt, 0) - safeInt(b.row.s2o3rt, 0));
  return out;
}

function poolIdFor(ctx, stage, lucky) {
  const table5 = cfgOf(ctx, 5);
  const rows = Object.values(table5).filter((r) => r && safeInt(r.s2t3age, 0) === stage);
  const hit = rows.find((r) => lucky >= safeInt(r.m2i3n, 0) && lucky <= safeInt(r.m2a3x, 0));
  if (hit) return safeInt(hit.p2o3ol_id, 0);
  const sorted = rows.slice().sort((a, b) => safeInt(a.m2a3x, 0) - safeInt(b.m2a3x, 0));
  return sorted.length > 0 ? safeInt(sorted[sorted.length - 1].p2o3ol_id, 0) : 0;
}

function poolGoods(ctx, poolId) {
  if (!poolId) return [];
  const rows = cfgOf(ctx, 3);
  return Object.values(rows).filter((r) => r && safeInt(r.p2o3ol_id, 0) === poolId);
}

/** 解析 "{{2026,2,19},{8,0,0}}" 为 UTC+8 秒级时间戳。 */
function parseTime(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const m = text.match(/\{\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}\s*,\s*\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}\}/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6]);
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000) - 8 * 3600;
}

function rowActive(row, now) {
  if (!row) return false;
  const sec = Math.floor(Number(now) / 1000);
  const open = row.open_time ? parseTime(row.open_time) : null;
  const end = row.e2n3d_time ? parseTime(row.e2n3d_time) : null;
  if (open !== null && sec < open) return false;
  if (end !== null && sec > end) return false;
  return true;
}

function selectablePositions(goods, now) {
  const out = new Map();
  for (const row of goods) {
    if (safeInt(row.t2y3pe, 0) !== 2) continue;
    if (!rowActive(row, now)) continue;
    out.set(safeInt(row.p2o3s, 0), row);
  }
  return out;
}

function failDraw(st, msg) {
  return {
    c2o3de: 0,
    m2s3g: msg,
    f2r3ee_times: st ? st.free_times : 0,
    g2o3ld_times: 0,
    r2e3d_times: 0,
    l2u3cky: st ? st.lucky : 0,
    p2o3s: st ? st.pos : 0,
    anim: 1,
  };
}

export function beastList(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const rows = stageRows(ctx);
  const row = rows[String(stage)];
  const { econ } = getEconomy(ctx.player, ctx.now);
  const beast = ensureBeast(econ, day);
  const st = ensureStage(beast, stage, day);
  // 幸运值变化或限时 UP 魔宠过期后，旧的 p2o3s 可能已不在当前可选池中：
  // 列表返回前清理，避免客户端显示已失效的选择且所有抽取都被服务端拒绝。
  const positions = selectablePositions(
    poolGoods(ctx, poolIdFor(ctx, stage, st.lucky)),
    nowMs(ctx),
  );
  if (st.pos > 0 && !positions.has(st.pos)) st.pos = 0;
  savePlayer(ctx);
  if (!isObject(row)) {
    return {
      s2t3age: stage,
      e2n3d_sec: 0,
      f2r3ee_times: st.free_times,
      g2o3ld_times: 0,
      r2e3d_times: 0,
      l2i3st: [],
      l2u3cky: st.lucky,
      p2o3s: st.pos,
    };
  }
  const list = [];
  for (const g of giftRows(ctx, stage)) {
    const reward = parseGoods(g.detail.a2w3ard).map((x) => ({
      i2t3em_id: x.base_id,
      i2t3em_num: x.num,
    }));
    list.push({
      g2i3ft_id: g.id,
      g2i3ft_name: String(g.detail.g2i3ft_name || ""),
      b2u3y_lev: safeInt(g.detail.b2u3y_lev, 0),
      l2i3mit: safeInt(g.detail.l2i3mit_num, 0),
      c2h3arge_id: safeInt(g.detail.c2h3arge_id, 0),
      r2e3ward: reward,
      b2u3y_times: giftTimes(st, g.id, giftResetType(g.detail), day),
      r2e3set_type: giftResetType(g.detail),
    });
  }
  return {
    s2t3age: stage,
    e2n3d_sec: 0,
    f2r3ee_times: st.free_times,
    g2o3ld_times: 0,
    r2e3d_times: 0,
    l2i3st: list,
    l2u3cky: st.lucky,
    p2o3s: st.pos,
  };
}

export function beastSelect(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const beast = ensureBeast(econ, day);
  const st = ensureStage(beast, stage, day);
  const pos = safeInt(ctx.data && ctx.data.p2o3s, 0);
  const poolId = poolIdFor(ctx, stage, st.lucky);
  const goods = poolGoods(ctx, poolId);
  const positions = selectablePositions(goods, nowMs(ctx));
  const fail = (msg) => ({ c2o3de: 0, m2s3g: msg, p2o3s: st.pos });
  if (!positions.has(pos)) return fail("请选择有效的UP魔宠");
  st.pos = pos;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", p2o3s: pos };
}

export function beastDraw(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const rows = stageRows(ctx);
  const row = rows[String(stage)];
  const { econ } = getEconomy(ctx.player, ctx.now);
  const beast = ensureBeast(econ, day);
  const st = ensureStage(beast, stage, day);
  if (!isObject(row)) return failDraw(st, "魔宠召唤配置缺失");

  const count = safeInt(ctx.data && ctx.data.t2i3mes, 0);
  if (count < 1 || count > 10) return failDraw(st, "抽取次数无效（1-10）");

  const poolId = poolIdFor(ctx, stage, st.lucky);
  let goods = poolGoods(ctx, poolId);
  if (goods.length === 0) return failDraw(st, "魔宠召唤奖池配置缺失");
  const positions = selectablePositions(goods, nowMs(ctx));
  if (st.pos <= 0 || !positions.has(st.pos)) return failDraw(st, "请先选择UP魔宠后再抽奖");

  const freeLimit = Math.max(0, safeInt(row.f2r3ee, 0));
  const isFree = count === 1 && st.free_times < freeLimit;
  let costs = [];
  if (!isFree) {
    if (count === 10) {
      costs = parseGoods(row.m2o3re_loss);
      if (costs.length === 0) costs = parseGoods(row.l2o3ss).map((c) => ({ base_id: c.base_id, num: c.num * 10 }));
    } else {
      costs = parseGoods(row.l2o3ss).map((c) => ({ base_id: c.base_id, num: c.num * count }));
    }
    if (costs.length === 0) return failDraw(st, "魔宠召唤消耗配置缺失");
    if (!canAfford(econ, costs)) return failDraw(st, "魔宠召唤石不足");
  }

  const stagePoolIds = new Set();
  for (const r of Object.values(cfgOf(ctx, 5))) {
    if (r && safeInt(r.s2t3age, 0) === stage) {
      const pid = safeInt(r.p2o3ol_id, 0);
      if (pid > 0) stagePoolIds.add(pid);
    }
  }
  stagePoolIds.add(poolId);
  const allGoodsIds = [];
  for (const pid of stagePoolIds) {
    for (const r of poolGoods(ctx, pid)) {
      const id = safeInt(r.i2t3em_id, 0);
      if (id > 0) allGoodsIds.push(id);
    }
  }
  const affected = [...baseIdsOf(costs), ...allGoodsIds];
  const core = ensureCore(ctx.player, ctx.config).core;
  const before = captureBag(core, affected);

  if (costs.length > 0 && !payCosts(econ, costs)) return failDraw(st, "魔宠召唤石不足");
  if (isFree) st.free_times += 1;

  const picked = new Map();
  const addReward = (id, num) => {
    const key = safeInt(id, 0);
    const n = safeInt(num, 0);
    if (key <= 0 || n <= 0) return;
    picked.set(key, (picked.get(key) || 0) + n);
  };

  for (let i = 0; i < count; i++) {
    const currentPool = poolIdFor(ctx, stage, st.lucky);
    const currentGoods = poolGoods(ctx, currentPool);
    const pool = currentGoods.length > 0 ? currentGoods : goods;
    if (st.lucky >= LUCKY_MAX) {
      const big = selectablePositions(pool, nowMs(ctx)).get(st.pos)
        || selectablePositions(goods, nowMs(ctx)).get(st.pos);
      if (big) {
        addReward(big.i2t3em_id, big.i2t3em_num);
      } else {
        const idx = Math.min(pool.length - 1, Math.floor(nextRandom(beast) * pool.length));
        addReward(pool[idx].i2t3em_id, pool[idx].i2t3em_num);
      }
      st.lucky = 0;
    } else {
      const idx = Math.min(pool.length - 1, Math.floor(nextRandom(beast) * pool.length));
      const hit = pool[idx];
      addReward(hit.i2t3em_id, hit.i2t3em_num);
      const upTarget = selectablePositions(pool, nowMs(ctx)).get(st.pos)
        || selectablePositions(goods, nowMs(ctx)).get(st.pos);
      if (upTarget && safeInt(hit.i2t3em_id, 0) === safeInt(upTarget.i2t3em_id, 0) && safeInt(hit.p2o3s, 0) === safeInt(st.pos, -1)) {
        st.lucky = 0;
      } else {
        st.lucky = Math.min(LUCKY_MAX, st.lucky + 1);
      }
    }
  }

  const rewards = [...picked.entries()].map(([base_id, num]) => ({ base_id, num }));
  if (rewards.length > 0) grantItems(econ, rewards);

  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushBagDiff(ctx, before, [...affected, ...baseIdsOf(rewards)]);
  // 12706 回包没有奖励字段：用 11311(type=23) 让客户端缓存本次魔宠奖励，
  // 客户端收到 12706 后会用该缓存打开奖励弹窗/结算页。
  pushRewardNotice(ctx, 23, rewards);

  return {
    c2o3de: 1,
    m2s3g: "ok",
    f2r3ee_times: st.free_times,
    g2o3ld_times: 0,
    r2e3d_times: 0,
    l2u3cky: st.lucky,
    p2o3s: st.pos,
    anim: 1,
  };
}

export function beastBuyGift(ctx) {
  const day = today(ctx);
  const stage = currentStage(ctx);
  const giftId = safeInt(ctx.data && ctx.data.g2i3ft_id, 0);
  const { econ } = getEconomy(ctx.player, ctx.now);
  const beast = ensureBeast(econ, day);
  const st = ensureStage(beast, stage, day);
  const gift = giftRows(ctx, stage).find((g) => g.id === giftId);
  if (!gift) {
    return {
      c2o3de: 0,
      m2s3g: "礼包不存在",
      g2i3ft_id: giftId,
      b2u3y_times: 0,
    };
  }
  const resetType = giftResetType(gift.detail);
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

export function registerBeastRecruit(dispatch) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });
  reg(12705, (ctx) => beastList(ctx),
    "魔宠召唤列表：期数、免费/次数、幸运值、当前UP魔宠位置、礼包购买次数与奖励");
  reg(12706, (ctx) => beastDraw(ctx),
    "魔宠召唤抽取：扣魔宠召唤石、等概率奖池、UP魔宠选择校验、幸运值1000必出大奖、11311(type23)推送奖励");
  reg(12707, (ctx) => beastBuyGift(ctx),
    "魔宠召唤礼包：每日/活动限购、星钻扣费、发奖并推送 11101/11303/11311");
  reg(12709, (ctx) => beastSelect(ctx),
    "魔宠召唤选择UP魔宠：校验当期奖池 t2y3pe=2 且未过期的 p2o3s 并持久化");
}

export default { registerBeastRecruit };
