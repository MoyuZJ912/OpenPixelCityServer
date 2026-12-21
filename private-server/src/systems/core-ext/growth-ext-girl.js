// Girl / Lover & Park extension handlers (12800..12809, 12822..12829: 17 C->S + S->C push 12821).
import {
  getGrowth,
  ensureCore,
  heroPower,
  toNum,
  todayKey,
  savePlayer,
  readConfig,
  parseGoodsStr,
  parseAttrMap,
  attrMapToList,
  grantItems,
  spendItems,
  nextRand,
  pickWeighted,
  pushMsg,
  safeReply,
  registerHandlers,
} from "./growth-ext.js";

const PATH = "systems/core-ext/growth-ext-girl.js";

function loverCfg(config, idx) {
  return readConfig(config, "l4o5ver_cfg")?.[String(idx)] || {};
}

function playCfg(config, idx) {
  return readConfig(config, "l4o5ver_play_cfg")?.[String(idx)] || {};
}

function ensureGirlState(player, day) {
  const st = getGrowth(player, "girl", () => ({
    girls: {},
    tujian: [],
    rng: 55667788,
    park: {
      day,
      count: 5,
      round: 1,
      total_round: 10,
      lovers: [],
      treasure: 0,
      lover_id: 0,
      feel: 0,
      events: [],
      daily_feel: 0,
      daily_reward: [],
    },
  }));
  if (!st.girls || typeof st.girls !== "object") st.girls = {};
  if (!Array.isArray(st.tujian)) st.tujian = [];
  if (!st.park || typeof st.park !== "object") {
    st.park = { day, count: 5, round: 1, total_round: 10, lovers: [], treasure: 0, lover_id: 0, feel: 0, events: [], daily_feel: 0, daily_reward: [] };
  }
  if (st.park.day !== day) {
    st.park.day = day;
    st.park.count = 5;
    st.park.daily_feel = 0;
    st.park.daily_reward = [];
  }
  return st;
}

function computeGirlAttrs(config, g) {
  const map = {};
  const base = loverCfg(config, 2)?.[String(g.i2d)];
  if (base?.a2t3tr) parseAttrMap(base.a2t3tr, map);
  const lvRow = loverCfg(config, 3)?.[String(g.i2d)]?.[String(g.l2e3v)];
  if (lvRow?.a2t3tr) parseAttrMap(lvRow.a2t3tr, map);
  const stRow = loverCfg(config, 4)?.[String(g.i2d)]?.[String(g.s2t3ar)];
  if (stRow?.a2t3tr) parseAttrMap(stRow.a2t3tr, map);
  return attrMapToList(map, "k2e3y", "v2a3l");
}

function girlView(config, g) {
  return {
    i2d: toNum(g.i2d, 0),
    s2t3ar: toNum(g.s2t3ar, 0),
    l2e3v: toNum(g.l2e3v, 0),
    v2a3l: toNum(g.v2a3l, 0),
    c2h3apter: (Array.isArray(g.c2h3apter) ? g.c2h3apter : []).map((cid) => ({ c2h3apter_id: toNum(cid, 0) })),
    p2o3s: toNum(g.p2o3s, 0),
    a2t3tr_list: computeGirlAttrs(config, g),
  };
}

function parkView(st) {
  const p = st.park;
  return {
    c2o3unt: toNum(p.count, 0),
    r2o3und: toNum(p.round, 1),
    t2o3tal_round: toNum(p.total_round, 10),
    t2r3avel_lover_list: Array.isArray(p.lovers) ? p.lovers : [],
    t2r3easure: toNum(p.treasure, 0),
    l2o3ver_id: toNum(p.lover_id, 0),
    f2e3el: toNum(p.feel, 0),
    t2r3avel_event_mon: Array.isArray(p.events) ? p.events : [],
    d2a3ily_feel: toNum(p.daily_feel, 0),
    d2a3ily_reward: (Array.isArray(p.daily_reward) ? p.daily_reward : []).map((n) => ({ n2u3m: toNum(n, 0) })),
  };
}

function giftFavorValue(config, itemId) {
  const str = loverCfg(config, 1)?.g2o3od_opinion_list?.v2a3l || "";
  const pairs = parseGoodsStr(str);
  const hit = pairs.find((p) => p.id === itemId);
  return hit ? hit.num : 0;
}

export function registerGirlExt(dispatch, { protocol }) {
  const defs = [
    {
      id: 12800,
      status: "implemented",
      note: "红颜列表与图鉴",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        return safeReply(protocol, 12800, {
          l2i3st: Object.values(st.girls).map((g) => girlView(ctx.config, g)),
          t2u3jian: st.tujian.map((id) => ({ i2d: toNum(id, 0) })),
        });
      },
    },
    {
      id: 12801,
      status: "implemented",
      note: "激活红颜",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const def = loverCfg(ctx.config, 2)?.[String(id)];
        if (!def) return safeReply(protocol, 12801, { c2o3de: 0, m2s3g: "红颜配置不存在", i2d: id });
        if (st.girls[String(id)]) return safeReply(protocol, 12801, { c2o3de: 0, m2s3g: "红颜已激活", i2d: id });
        const costs = parseGoodsStr(def.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12801, { c2o3de: 0, m2s3g: "碎片不足", i2d: id });
        }
        st.girls[String(id)] = { i2d: id, s2t3ar: 0, l2e3v: 0, v2a3l: 0, c2h3apter: [], p2o3s: 0 };
        savePlayer(ctx);
        return safeReply(protocol, 12801, { c2o3de: 1, m2s3g: "ok", i2d: id, s2t3ar: 0, l2e3v: 0 });
      },
    },
    {
      id: 12802,
      status: "implemented",
      note: "红颜升星",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const g = st.girls[String(id)];
        if (!g) return safeReply(protocol, 12802, { c2o3de: 0, m2s3g: "红颜未激活", i2d: id });
        const starTable = loverCfg(ctx.config, 4)?.[String(id)] || {};
        const curRow = starTable[String(g.s2t3ar)];
        const nextRow = starTable[String(g.s2t3ar + 1)];
        if (!curRow || !nextRow) return safeReply(protocol, 12802, { c2o3de: 0, m2s3g: "已达最大星级", i2d: id });
        const costs = parseGoodsStr(curRow.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12802, { c2o3de: 0, m2s3g: "升星碎片不足", i2d: id });
        }
        const oldAttr = computeGirlAttrs(ctx.config, g);
        g.s2t3ar += 1;
        const newAttr = computeGirlAttrs(ctx.config, g);
        savePlayer(ctx);
        return safeReply(protocol, 12802, { c2o3de: 1, m2s3g: "ok", i2d: id, s2t3ar: g.s2t3ar, o2l3d_attr: oldAttr, n2e3w_attr: newAttr });
      },
    },
    {
      id: 12803,
      status: "implemented",
      note: "红颜赠礼升级",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const itemId = toNum(ctx.data?.i2t3em_id, 0);
        const g = st.girls[String(id)];
        if (!g) return safeReply(protocol, 12803, { c2o3de: 0, m2s3g: "红颜未激活", i2d: id });
        const favor = giftFavorValue(ctx.config, itemId);
        if (favor <= 0) return safeReply(protocol, 12803, { c2o3de: 0, m2s3g: "礼物无效", i2d: id });
        const lvTable = loverCfg(ctx.config, 3)?.[String(id)] || {};
        const curRow = lvTable[String(g.l2e3v)];
        if (!curRow || !lvTable[String(g.l2e3v + 1)]) {
          return safeReply(protocol, 12803, { c2o3de: 0, m2s3g: "已达最高等级", i2d: id, l2e3v: g.l2e3v, v2a3l: g.v2a3l });
        }
        if (!spendItems(ctx, [{ id: itemId, num: 1 }])) {
          return safeReply(protocol, 12803, { c2o3de: 0, m2s3g: "礼物不足", i2d: id, l2e3v: g.l2e3v, v2a3l: g.v2a3l });
        }
        const oldAttr = computeGirlAttrs(ctx.config, g);
        g.v2a3l = toNum(g.v2a3l, 0) + favor;
        while (lvTable[String(g.l2e3v)] && lvTable[String(g.l2e3v + 1)]) {
          const lim = toNum(lvTable[String(g.l2e3v)].l2i3mit, 0);
          if (lim <= 0 || g.v2a3l < lim) break;
          g.v2a3l -= lim;
          g.l2e3v += 1;
        }
        const newAttr = computeGirlAttrs(ctx.config, g);
        savePlayer(ctx);
        return safeReply(protocol, 12803, {
          c2o3de: 1, m2s3g: "ok", i2d: id, l2e3v: g.l2e3v, v2a3l: g.v2a3l, o2l3d_attr: oldAttr, n2e3w_attr: newAttr,
        });
      },
    },
    {
      id: 12804,
      status: "implemented",
      note: "激活红颜图鉴",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const row = loverCfg(ctx.config, 5)?.[String(id)];
        if (!row) return safeReply(protocol, 12804, { c2o3de: 0, m2s3g: "图鉴不存在", i2d: id });
        if (!st.girls[String(toNum(row.l2o3ver_list, 0))]) {
          return safeReply(protocol, 12804, { c2o3de: 0, m2s3g: "需先激活对应红颜", i2d: id });
        }
        if (st.tujian.includes(id)) return safeReply(protocol, 12804, { c2o3de: 0, m2s3g: "图鉴已激活", i2d: id });
        st.tujian.push(id);
        savePlayer(ctx);
        return safeReply(protocol, 12804, { c2o3de: 1, m2s3g: "ok", i2d: id });
      },
    },
    {
      id: 12805,
      status: "implemented",
      note: "领取红颜传记章节奖励",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const chap = toNum(ctx.data?.c2h3apter, 0);
        const g = st.girls[String(id)];
        if (!g) return safeReply(protocol, 12805, { c2o3de: 0, m2s3g: "红颜未激活", i2d: id, c2h3apter: chap });
        const row = loverCfg(ctx.config, 6)?.[String(id)]?.[String(chap)];
        if (!row) return safeReply(protocol, 12805, { c2o3de: 0, m2s3g: "章节不存在", i2d: id, c2h3apter: chap });
        if (toNum(g.l2e3v, 0) < toNum(row.c2o3nd, 0)) {
          return safeReply(protocol, 12805, { c2o3de: 0, m2s3g: "好感等级不足", i2d: id, c2h3apter: chap });
        }
        if (!Array.isArray(g.c2h3apter)) g.c2h3apter = [];
        if (g.c2h3apter.includes(chap)) return safeReply(protocol, 12805, { c2o3de: 0, m2s3g: "奖励已领取", i2d: id, c2h3apter: chap });
        g.c2h3apter.push(chap);
        const rewards = parseGoodsStr(row.r2e3ward);
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        return safeReply(protocol, 12805, { c2o3de: 1, m2s3g: "ok", i2d: id, c2h3apter: chap });
      },
    },
    {
      id: 12806,
      status: "implemented",
      note: "分解红颜碎片获得情缘币",
      fn: (ctx) => {
        const baseId = toNum(ctx.data?.b2a3se_id, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const rec = loverCfg(ctx.config, 7)?.[String(baseId)];
        if (!rec || num <= 0) return safeReply(protocol, 12806, { c2o3de: 0, m2s3g: "不可分解" });
        if (!spendItems(ctx, [{ id: baseId, num }])) return safeReply(protocol, 12806, { c2o3de: 0, m2s3g: "碎片不足" });
        grantItems(ctx, parseGoodsStr(rec.r2e3cycle_award).map((g) => ({ id: g.id, num: g.num * num })));
        savePlayer(ctx);
        return safeReply(protocol, 12806, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12807,
      status: "implemented",
      note: "情缘商店购买红颜碎片",
      fn: (ctx) => {
        const id = toNum(ctx.data?.i2d, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const row = loverCfg(ctx.config, 8)?.[String(id)];
        if (!row || num <= 0) return safeReply(protocol, 12807, { c2o3de: 0, m2s3g: "商品不存在" });
        const costs = parseGoodsStr(row.l2o3ss).map((g) => ({ id: g.id, num: g.num * num }));
        if (!spendItems(ctx, costs)) return safeReply(protocol, 12807, { c2o3de: 0, m2s3g: "情缘币不足" });
        grantItems(ctx, [{ id: toNum(row.b2a3se_id, 0), num: Math.max(1, toNum(row.n2u3m, 1)) * num }]);
        savePlayer(ctx);
        return safeReply(protocol, 12807, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12808,
      status: "implemented",
      note: "批量设置红颜助战阵容",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const list = Array.isArray(ctx.data?.l2i3st) ? ctx.data.l2i3st : [];
        for (const g of Object.values(st.girls)) g.p2o3s = 0;
        const applied = [];
        for (const row of list) {
          const id = toNum(row?.i2d, 0);
          const pos = toNum(row?.p2o3s, 0);
          const g = st.girls[String(id)];
          if (!g || pos <= 0) continue;
          g.p2o3s = pos;
          applied.push({ i2d: id, p2o3s: pos });
        }
        savePlayer(ctx);
        return safeReply(protocol, 12808, { c2o3de: 1, m2s3g: "ok", l2i3st: applied });
      },
    },
    {
      id: 12809,
      status: "implemented",
      note: "单个红颜上阵/下阵",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const id = toNum(ctx.data?.i2d, 0);
        const pos = toNum(ctx.data?.p2o3s, 0);
        if (pos <= 0) return safeReply(protocol, 12809, { c2o3de: 0, m2s3g: "阵位无效", i2d: id, p2o3s: pos });
        for (const g of Object.values(st.girls)) {
          if (toNum(g.p2o3s, 0) === pos) g.p2o3s = 0;
        }
        if (id > 0) {
          const g = st.girls[String(id)];
          if (!g) return safeReply(protocol, 12809, { c2o3de: 0, m2s3g: "红颜未激活", i2d: id, p2o3s: pos });
          g.p2o3s = pos;
        }
        savePlayer(ctx);
        return safeReply(protocol, 12809, { c2o3de: 1, m2s3g: "ok", i2d: id, p2o3s: pos });
      },
    },

    // Park 12822..12829 (12821 is pure S->C push)
    {
      id: 12822,
      status: "implemented",
      note: "设置游园同行红颜",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const req = Array.isArray(ctx.data?.t2r3avel_lover_list) ? ctx.data.t2r3avel_lover_list : [];
        st.park.lovers = req.map((r) => ({ p2o3s: toNum(r?.p2o3s, 0), l2o3ver_id: toNum(r?.l2o3ver_id, 0) }));
        savePlayer(ctx);
        return safeReply(protocol, 12822, { c2o3de: 1, m2s3g: "ok", t2r3avel_lover_list: st.park.lovers });
      },
    },
    {
      id: 12823,
      status: "implemented",
      note: "触发游园事件",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const p = st.park;
        if (toNum(p.count, 0) <= 0) {
          return safeReply(protocol, 12823, { c2o3unt: 0, c2o3de: 0, m2s3g: "今日游园次数不足", r2o3und: p.round, t2o3tal_round: p.total_round });
        }
        const events = Object.values(playCfg(ctx.config, 3)).filter((r) => r && toNum(r.i2d, 0) > 0);
        const picked = events.length > 0 ? events[Math.floor(nextRand(st) * events.length)] : { i2d: 1, r2e3ward: "{1,30}" };
        p.count = Math.max(0, toNum(p.count, 0) - 1);
        p.round = Math.min(toNum(p.total_round, 10), toNum(p.round, 1) + 1);
        const rewards = parseGoodsStr(picked.r2e3ward);
        if (rewards.length > 0) grantItems(ctx, rewards);
        const { core } = ensureCore(ctx.player, ctx.config);
        const monHero = core.heroes.list[0];
        p.events = [{
          e2v3ent_id: toNum(picked.i2d, 1),
          f2c: monHero ? heroPower(monHero, ctx.config) : 1000,
          n2a3me: "游园守卫",
          l2e3vel: 10,
          s2h3ow: [],
          h2e3ro_list: [],
        }];
        savePlayer(ctx);
        return safeReply(protocol, 12823, {
          c2o3unt: p.count,
          c2o3de: 1,
          m2s3g: "ok",
          e2v3ent_id: toNum(picked.i2d, 1),
          t2r3avel_event_mon: p.events,
          r2o3und: p.round,
          t2o3tal_round: p.total_round,
        });
      },
    },
    {
      id: 12824,
      status: "implemented",
      note: "选择约会红颜",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const lid = toNum(ctx.data?.l2o3ver_id, 0);
        if (lid <= 0) return safeReply(protocol, 12824, { c2o3de: 0, m2s3g: "红颜无效", l2o3ver_id: lid });
        st.park.lover_id = lid;
        savePlayer(ctx);
        return safeReply(protocol, 12824, { c2o3de: 1, m2s3g: "ok", l2o3ver_id: lid });
      },
    },
    {
      id: 12825,
      status: "implemented",
      note: "游园赠礼提升好感",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const p = st.park;
        const lossId = toNum(ctx.data?.l2o3ss_id, 0);
        const goodsData = readConfig(ctx.config, "i4t5em_cfg")?.g2o3odsData || {};
        const giftCfg = goodsData[String(lossId)] || null;
        if (lossId <= 40 || !giftCfg || !spendItems(ctx, [{ id: lossId, num: 1 }])) {
          return safeReply(protocol, 12825, {
            c2o3de: 0, m2s3g: "约会道具不足", l2o3ver_id: p.lover_id, f2e3el: p.feel,
            t2r3easure: p.treasure, t2r3easure_id: 0, l2o3ss_id: lossId, d2a3ily_feel: p.daily_feel,
          });
        }
        const add = 20;
        p.feel = toNum(p.feel, 0) + add;
        p.daily_feel = toNum(p.daily_feel, 0) + add;
        p.treasure = Math.min(1, toNum(p.treasure, 0) + (nextRand(st) < 0.3 ? 1 : 0));
        savePlayer(ctx);
        return safeReply(protocol, 12825, {
          c2o3de: 1,
          m2s3g: "ok",
          l2o3ver_id: p.lover_id,
          f2e3el: p.feel,
          t2r3easure: p.treasure,
          t2r3easure_id: p.treasure ? 1 : 0,
          l2o3ss_id: lossId,
          d2a3ily_feel: p.daily_feel,
        });
      },
    },
    {
      id: 12826,
      status: "partial",
      note: "完成游园事件战斗（确定性胜利并推送 12821，未接入完整战斗模拟）",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        if (!Array.isArray(st.park.events) || st.park.events.length === 0) {
          return safeReply(protocol, 12826, { c2o3de: 0, m2s3g: "当前没有可完成的游园事件" });
        }
        st.park.events = [];
        grantItems(ctx, [{ id: 28, num: 20 }]);
        savePlayer(ctx);
        pushMsg(ctx, protocol, 12821, parkView(st));
        return safeReply(protocol, 12826, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12828,
      status: "implemented",
      note: "游园垂钓随机奖励",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const fishLimit = 5;
        if (toNum(st.park.fish_count, 0) >= fishLimit) {
          return safeReply(protocol, 12828, { c2o3de: 0, m2s3g: "今日垂钓次数已用完", r2e3ward: [] });
        }
        st.park.fish_count = toNum(st.park.fish_count, 0) + 1;
        const pool = Object.values(playCfg(ctx.config, 2)).filter((r) => r && r.r2e3ward);
        const picked = pickWeighted(pool, st, (r) => toNum(r.w2e3ight, 1));
        const rewards = picked ? parseGoodsStr(picked.r2e3ward) : [{ id: 2, num: 1000 }];
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        return safeReply(protocol, 12828, {
          c2o3de: 1,
          m2s3g: "ok",
          r2e3ward: rewards.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
        });
      },
    },
    {
      id: 12829,
      status: "implemented",
      note: "领取游园每日好感节点奖励",
      fn: (ctx) => {
        const st = ensureGirlState(ctx.player, todayKey(ctx.now));
        const p = st.park;
        const node = toNum(ctx.data?.n2u3m, 0);
        const row = Object.values(playCfg(ctx.config, 5)).find((r) => r && toNum(r.f2e3el_node, 0) === node);
        if (!row) return safeReply(protocol, 12829, { c2o3de: 0, m2s3g: "奖励节点不存在", n2u3m: node });
        if (toNum(p.daily_feel, 0) < node) return safeReply(protocol, 12829, { c2o3de: 0, m2s3g: "今日好感度不足", n2u3m: node });
        if (!Array.isArray(p.daily_reward)) p.daily_reward = [];
        if (p.daily_reward.includes(node)) return safeReply(protocol, 12829, { c2o3de: 0, m2s3g: "已领取", n2u3m: node });
        p.daily_reward.push(node);
        const rewards = parseGoodsStr(row.r2e3ward);
        if (rewards.length > 0) grantItems(ctx, rewards);
        savePlayer(ctx);
        return safeReply(protocol, 12829, { c2o3de: 1, m2s3g: "ok", n2u3m: node });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
