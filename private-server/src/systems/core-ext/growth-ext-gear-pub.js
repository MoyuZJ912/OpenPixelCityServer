// Gear Pub (Lucky Wheel) & Gear Dice extension handlers (12501..12509: 9 C->S).
import {
  getGrowth,
  toNum,
  todayKey,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  nextRand,
  pickWeighted,
  safeReply,
  registerHandlers,
  ensureCore,
} from "./growth-ext.js";
import { captureBag, pushBagDiff, pushPlayerInfo } from "../economy/recruit-common.js";

function itemIdsOf(list) {
  return (list || []).map((g) => toNum(g && (g.id ?? g.base_id ?? g.b2a3se_id), 0)).filter((id) => id > 0);
}

const PATH = "systems/core-ext/growth-ext-gear-pub.js";

function pubCfg(config, idx) {
  return readConfig(config, "g4e5ar_pub_cfg")?.[String(idx)] || {};
}

function diceCfg(config, idx) {
  return readConfig(config, "g4e5ar_dice_cfg")?.[String(idx)] || {};
}

function giftCfg(config) {
  return readConfig(config, "a4c5tivity_gift_cfg")?.["2"] || {};
}

function ensureGearPub(player, day) {
  const st = getGrowth(player, "gearPub", () => ({
    pool_id: 1,
    drawn: [],
    optional: 0,
    lucky_num: 0,
    gifts: {},
    refresh_time: 0,
    rng: 987654321,
    dice: {
      day,
      pos: 1,
      dice_count: 0,
      daily_dice_count: 0,
      turn: 0,
      max_turn: 20,
      pass_count: 0,
      first_pass: 0,
      gifts: {},
    },
  }));
  if (!Array.isArray(st.drawn)) st.drawn = [];
  if (!st.gifts || typeof st.gifts !== "object") st.gifts = {};
  if (!st.dice || typeof st.dice !== "object") {
    st.dice = { day, pos: 1, dice_count: 0, daily_dice_count: 0, turn: 0, max_turn: 20, pass_count: 0, first_pass: 0, gifts: {} };
  }
  if (st.dice.day !== day) {
    st.dice.day = day;
    st.dice.daily_dice_count = 0;
  }
  return st;
}

function pubGiftIds(config) {
  const all = giftCfg(config);
  return Object.entries(all)
    .filter(([, r]) => r && toNum(r.g2i3ft_type, 0) === 29)
    .map(([id]) => toNum(id, 0))
    .filter((id) => id > 0)
    .sort((a, b) => a - b)
    .slice(0, 8);
}

// 12506 客户端 bc1p12506r 会直接读取 c.g2i3ft_list[0].g2i3ft_id 并查 a4c5tivity_gift_cfg["2"]
// （七星遗迹礼包 g2i3ft_type=14，id=14001）；缺失时回落到 g2i3ft_type=29，避免空数组导致崩溃。
function diceGiftIds(config) {
  const all = giftCfg(config);
  const type14 = Object.entries(all)
    .filter(([, r]) => r && toNum(r.g2i3ft_type, 0) === 14)
    .map(([id]) => toNum(id, 0))
    .filter((id) => id > 0)
    .sort((a, b) => a - b);
  if (type14.length > 0) return type14;
  return pubGiftIds(config).slice(0, 1);
}

function buildGiftList(config, giftMap, day, ids) {
  return ids.map((gid) => {
    const rec = giftMap[String(gid)];
    const times = rec && rec.day === day ? toNum(rec.n, 0) : 0;
    return { g2i3ft_id: gid, b2u3y_times: times };
  });
}

function parseDiceWeights(str) {
  if (typeof str !== "string") return [];
  const out = [];
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(str))) out.push({ step: toNum(m[1], 1), weight: toNum(m[2], 1) });
  return out;
}

function tileRewards(config, tileType) {
  if (tileType <= 0) return [];
  const rows = Object.values(diceCfg(config, 5)).filter((r) => r && toNum(r.p2o3ol_id, 0) === tileType);
  if (rows.length === 0) return [];
  const out = [];
  for (const r of rows) out.push(...parseGoodsStr(r.i2t3em));
  return out;
}

export function registerGearPubExt(dispatch, { protocol }) {
  const defs = [
    {
      id: 12501,
      status: "implemented",
      note: "圣物酒馆转盘信息",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const ids = pubGiftIds(ctx.config);
        return safeReply(protocol, 12501, {
          p2o3ol_id: toNum(st.pool_id, 1),
          l2i3st: st.drawn.map((i2d) => ({ i2d: toNum(i2d, 0) })),
          o2p3tional: toNum(st.optional, 0),
          l2u3cky_num: toNum(st.lucky_num, 0),
          g2i3ft_list: buildGiftList(ctx.config, st.gifts, day, ids),
          r2e3fresh_time: toNum(st.refresh_time, 0),
          u2s3e_num: st.drawn.length,
        });
      },
    },
    {
      id: 12502,
      status: "implemented",
      note: "圣物转盘抽取",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        if (toNum(st.optional, 0) <= 0) {
          return safeReply(protocol, 12502, { l2o3caltion: 0, c2o3de: 0, m2s3g: "请先选择幸运大奖" });
        }
        const poolRows = Object.values(pubCfg(ctx.config, 3)).filter(
          (r) => r && toNum(r.p2o3ol_id, 0) === toNum(st.pool_id, 1),
        );
        const remaining = poolRows.filter((r) => !st.drawn.includes(toNum(r.i2d, 0)));
        if (remaining.length === 0) {
          return safeReply(protocol, 12502, { l2o3caltion: 0, c2o3de: 0, m2s3g: "奖池已抽空，请重置" });
        }
        const step = st.drawn.length + 1;
        const lossRow = pubCfg(ctx.config, 4)?.[String(step)];
        const costs = parseGoodsStr(lossRow?.l2o3ss);
        const picked = remaining[Math.floor(nextRand(st) * remaining.length)];
        const slotId = toNum(picked.i2d, 1);
        const location = toNum(picked.l2o3cation, slotId);
        let rewards = parseGoodsStr(picked.a2w3ard);
        if (slotId === 1) {
          const optRow = Object.values(pubCfg(ctx.config, 5)).find(
            (r) => r && toNum(r.p2o3ol_id, 0) === toNum(st.pool_id, 1) && toNum(r.o2p3tional, 0) === toNum(st.optional, 0),
          );
          if (optRow?.a2w3ard) rewards = parseGoodsStr(optRow.a2w3ard);
        }
        const affected = [...itemIdsOf(costs), ...itemIdsOf(rewards)];
        const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12502, { l2o3caltion: 0, c2o3de: 0, m2s3g: "圣物招募券不足" });
        }
        st.drawn.push(slotId);
        if (slotId === 1) {
          st.lucky_num = 0;
        } else {
          st.lucky_num = Math.min(127, toNum(st.lucky_num, 0) + 1);
        }
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        pushPlayerInfo(ctx);
        if (affected.length > 0) pushBagDiff(ctx, before, affected);
        return safeReply(protocol, 12502, { l2o3caltion: location, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12503,
      status: "implemented",
      note: "圣物转盘选择大奖",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const opt = toNum(ctx.data?.o2p3tional, 0);
        const ok = Object.values(pubCfg(ctx.config, 5)).some(
          (r) => r && toNum(r.p2o3ol_id, 0) === toNum(st.pool_id, 1) && toNum(r.o2p3tional, 0) === opt,
        );
        if (!ok) return safeReply(protocol, 12503, { o2p3tional: opt, c2o3de: 0, m2s3g: "自选奖励无效" });
        st.optional = opt;
        savePlayer(ctx);
        return safeReply(protocol, 12503, { o2p3tional: opt, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12504,
      status: "implemented",
      note: "重置圣物转盘奖池",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        st.drawn = [];
        st.optional = 0;
        st.pool_id = st.pool_id === 1 ? 2 : 1;
        st.refresh_time = Math.floor((ctx.now ?? Date.now()) / 1000);
        savePlayer(ctx);
        return safeReply(protocol, 12504, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12505,
      status: "implemented",
      note: "领取圣物转盘免费礼包",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const gid = toNum(ctx.data?.g2i3ft_id, 0);
        const row = giftCfg(ctx.config)?.[String(gid)];
        if (!row) return safeReply(protocol, 12505, { g2i3ft_id: gid, c2o3de: 0, m2s3g: "礼包不存在" });
        if (toNum(row.c2h3arge_id, 0) > 0) {
          return safeReply(protocol, 12505, { g2i3ft_id: gid, c2o3de: 0, m2s3g: "请通过充值购买" });
        }
        const limit = Math.max(1, toNum(row.l2i3mit_num, 1));
        const cur = st.gifts[String(gid)] && st.gifts[String(gid)].day === day ? toNum(st.gifts[String(gid)].n, 0) : 0;
        if (cur >= limit) return safeReply(protocol, 12505, { g2i3ft_id: gid, c2o3de: 0, m2s3g: "已达限购次数" });
        const rewards = parseGoodsStr(row.a2w3ard);
        const affected = itemIdsOf(rewards);
        const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
        st.gifts[String(gid)] = { n: cur + 1, day };
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        pushPlayerInfo(ctx);
        if (affected.length > 0) pushBagDiff(ctx, before, affected);
        return safeReply(protocol, 12505, { g2i3ft_id: gid, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12506,
      status: "implemented",
      note: "圣物掷骰棋盘信息",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const d = st.dice;
        return safeReply(protocol, 12506, {
          p2o3s: toNum(d.pos, 1),
          d2i3ce_count: toNum(d.dice_count, 0),
          g2i3ft_list: buildGiftList(ctx.config, d.gifts || {}, day, diceGiftIds(ctx.config)),
          t2u3rn: toNum(d.turn, 0),
          m2a3x_turn: toNum(d.max_turn, 20),
          d2a3ily_dice_count: toNum(d.daily_dice_count, 0),
          p2a3ss_count: toNum(d.pass_count, 0),
        });
      },
    },
    {
      id: 12507,
      status: "implemented",
      note: "掷骰移动并发放格子奖励",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const d = st.dice;
        const c1 = diceCfg(ctx.config, 1);
        const freeMax = toNum(c1?.d2a3ily_cost_free?.v2a3l, 2);
        const nextDaily = toNum(d.daily_dice_count, 0) + 1;
        let diceCosts = [];
        if (nextDaily > freeMax) {
          const lossRow = Object.values(diceCfg(ctx.config, 6)).find(
            (r) => r && nextDaily >= toNum(r.m2i3n_count, 0) && nextDaily <= toNum(r.m2a3x_count, 9999),
          );
          diceCosts = parseGoodsStr(lossRow?.l2o3ss || `{${toNum(c1?.d2i3ce_loss_item?.v2a3l, 20210800)},1}`);
        }
        const weights = parseDiceWeights(c1?.d2i3ce_count_weight?.v2a3l);
        const pickedStep = pickWeighted(weights, st, (r) => r.weight);
        const step = pickedStep ? pickedStep.step : 1 + Math.floor(nextRand(st) * 6);
        const board = diceCfg(ctx.config, 2);
        const boardSize = Math.max(1, Object.keys(board).length || 25);
        let pos = toNum(d.pos, 1) + step;
        const wrapped = pos > boardSize;
        if (wrapped) pos = ((pos - 1) % boardSize) + 1;
        const tile = board[String(pos)];
        const items = tileRewards(ctx.config, toNum(tile?.t2y3pe, 0));
        const fp = (wrapped && !d.first_pass) ? parseGoodsStr(c1?.f2i3rst_pass_award?.v2a3l) : [];
        const affected = [...itemIdsOf(diceCosts), ...itemIdsOf(items), ...itemIdsOf(fp)];
        const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
        if (diceCosts.length > 0 && !spendItems(ctx, diceCosts)) {
          return safeReply(protocol, 12507, {
            s2t3ep: 0,
            d2i3ce_count: d.dice_count,
            p2o3s_list: [],
            d2a3ily_dice_count: d.daily_dice_count,
            c2o3de: 0,
            m2s3g: "骰子不足",
          });
        }
        if (wrapped) {
          d.turn = toNum(d.turn, 0) + 1;
          d.pass_count = toNum(d.pass_count, 0) + 1;
          if (!d.first_pass) {
            d.first_pass = 1;
            if (fp.length > 0) grantItems(ctx, fp);
          }
        }
        d.pos = pos;
        d.dice_count = toNum(d.dice_count, 0) + 1;
        d.daily_dice_count = nextDaily;
        if (items.length > 0) grantItems(ctx, items);
        savePlayer(ctx);
        pushPlayerInfo(ctx);
        if (affected.length > 0) pushBagDiff(ctx, before, affected);
        return safeReply(protocol, 12507, {
          s2t3ep: step,
          d2i3ce_count: d.dice_count,
          p2o3s_list: [{
            p2o3s: pos,
            i2t3em_list: items.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
          }],
          d2a3ily_dice_count: d.daily_dice_count,
          c2o3de: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 12508,
      status: "implemented",
      note: "领取掷骰圈数奖励",
      fn: (ctx) => {
        const day = todayKey(ctx.now);
        const st = ensureGearPub(ctx.player, day);
        const d = st.dice;
        if (toNum(d.pass_count, 0) <= 0) {
          return safeReply(protocol, 12508, { i2t3em_list: [] });
        }
        const rewards = parseGoodsStr(diceCfg(ctx.config, 1)?.f2i3rst_pass_award?.v2a3l);
        const affected = itemIdsOf(rewards);
        const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
        d.pass_count -= 1;
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        pushPlayerInfo(ctx);
        if (affected.length > 0) pushBagDiff(ctx, before, affected);
        return safeReply(protocol, 12508, {
          i2t3em_list: rewards.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
        });
      },
    },
    {
      id: 12509,
      status: "implemented",
      note: "购买骰子",
      fn: (ctx) => {
        const count = toNum(ctx.data?.c2o3unt, 0);
        if (count <= 0) return safeReply(protocol, 12509, { c2o3de: 0, m2s3g: "购买数量无效" });
        const c1 = diceCfg(ctx.config, 1);
        const unitCosts = parseGoodsStr(c1?.d2i3ce_cost?.v2a3l);
        const diceItemId = toNum(c1?.d2i3ce_loss_item?.v2a3l, 20210800);
        const costs = unitCosts.map((g) => ({ id: g.id, num: g.num * count }));
        const affected = [...itemIdsOf(costs), diceItemId];
        const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12509, { c2o3de: 0, m2s3g: "钻石不足" });
        }
        grantItems(ctx, [{ id: diceItemId, num: count }]);
        savePlayer(ctx);
        pushPlayerInfo(ctx);
        pushBagDiff(ctx, before, affected);
        return safeReply(protocol, 12509, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
