// Beast / Forest / Seal extension handlers (124xx: 22 C->S + S->C pushes 12409, 12432).
import {
  getGrowth,
  ensureCore,
  findBagItem,
  addBagItem,
  returnBagItemWithUid,
  removeBagItem,
  itemConfig,
  heroPower,
  toNum,
  nowSec,
  savePlayer,
  readConfig,
  parseGoodsStr,
  parseWeightedPool,
  parseAttrMap,
  attrMapToList,
  parseIntList,
  grantItems,
  canAffordItems,
  spendItems,
  nextRand,
  pickWeighted,
  pushMsg,
  safeReply,
  registerHandlers,
} from "./growth-ext.js";
import { addCurrency, getCurrency, consumeCurrency } from "../core/state.js";

const PATH = "systems/core-ext/growth-ext-beast.js";
const LOCK_KEY = 9100;

function beastCfg(config, idx) {
  return readConfig(config, "b4e5ast_cfg")?.[String(idx)] || {};
}

function forestCfg(config, idx) {
  return readConfig(config, "beast_forest_cfg")?.[String(idx)] || {};
}

function sealCfg(config, idx) {
  return readConfig(config, "beast_seal_cfg")?.[String(idx)] || {};
}

function ensureBeastState(player) {
  return getGrowth(player, "beast", () => ({
    beasts: {},
    related: {},
    rng: 135792468,
    forest: { speed: 0, slots: {} },
  }));
}

function levelCostList(config, beastId, lev) {
  const row = beastCfg(config, 4)?.[String(beastId)]?.[String(lev)];
  if (!row || !row.n2e3xt_cost) return [];
  return parseGoodsStr(row.n2e3xt_cost).map((g) => ({ s2o3ul_bid: g.id, v2a3lue: g.num }));
}

function syncSoulArrays(config, b) {
  if (!Array.isArray(b.s2o3ul_cost) || b.s2o3ul_cost.length === 0) {
    b.s2o3ul_cost = levelCostList(config, b.b2e3ast_id, b.l2e3v);
  }
  if (!Array.isArray(b.s2o3ul_cur)) b.s2o3ul_cur = [];
}

function computeBeastAttrs(config, b) {
  const map = {};
  const levRow = beastCfg(config, 4)?.[String(b.b2e3ast_id)]?.[String(b.l2e3v)];
  if (levRow?.l2e3v_attr) parseAttrMap(levRow.l2e3v_attr, map);
  const starRow = beastCfg(config, 3)?.[String(b.b2e3ast_id)]?.[String(b.s2t3ar)]?.[String(b.s2t3ar_stage)];
  if (starRow?.s2t3ar_attr) parseAttrMap(starRow.s2t3ar_attr, map);
  const soulAttrCfg = beastCfg(config, 5);
  for (const sc of b.s2o3ul_cur || []) {
    const def = soulAttrCfg?.[String(sc.s2o3ul_bid)];
    if (!def?.a2d3d_attr) continue;
    const n = toNum(sc.v2a3lue, 0);
    if (n <= 0) continue;
    for (const [k, v] of Object.entries(def.a2d3d_attr)) {
      const key = toNum(k, 0);
      if (key > 0) map[key] = (map[key] || 0) + toNum(v, 0) * n;
    }
  }
  return attrMapToList(map, "k2e3y", "v2a3l");
}

function beastView(config, b) {
  syncSoulArrays(config, b);
  return {
    b2e3ast_id: toNum(b.b2e3ast_id, 0),
    p2o3s: toNum(b.p2o3s, 0),
    s2t3ar: toNum(b.s2t3ar, 0),
    l2e3v: toNum(b.l2e3v, 0),
    s2o3ul_cost: b.s2o3ul_cost,
    s2o3ul_cur: b.s2o3ul_cur,
    s2t3ar_stage: toNum(b.s2t3ar_stage, 0),
    a2t3tr: computeBeastAttrs(config, b),
    a2w3ake: toNum(b.a2w3ake, 0),
    seal_list: Array.isArray(b.seal_list) ? b.seal_list : [],
  };
}

function getSoulCur(b, bid) {
  const hit = (b.s2o3ul_cur || []).find((x) => toNum(x.s2o3ul_bid, 0) === bid);
  return hit ? toNum(hit.v2a3lue, 0) : 0;
}

function addSoulCur(b, bid, add) {
  const hit = (b.s2o3ul_cur || []).find((x) => toNum(x.s2o3ul_bid, 0) === bid);
  if (hit) hit.v2a3lue = toNum(hit.v2a3lue, 0) + add;
  else b.s2o3ul_cur.push({ s2o3ul_bid: bid, v2a3lue: add });
}

function forestSpeed(config, core) {
  const base = toNum(forestCfg(config, 1)?.base_speed?.v2a3lue, 100);
  const top = [...(core?.heroes?.list || [])]
    .sort((a, b) => heroPower(b, config) - heroPower(a, config))
    .slice(0, 5);
  return base + top.length * 10;
}

function forestSlotsView(st, config, now) {
  const out = [];
  const slots = st.forest?.slots || {};
  const spd = Math.max(1, toNum(st.forest?.speed, toNum(forestCfg(config, 1)?.base_speed?.v2a3lue, 100)));
  for (const key of Object.keys(slots).sort((a, b) => Number(a) - Number(b))) {
    const sl = slots[key];
    if (!sl || toNum(sl.base_id, 0) <= 0) continue;
    const total = Math.max(1, toNum(sl.total_schedule, 1));
    const last = toNum(sl.last_ts, now);
    const elapsed = Math.max(0, now - last);
    const nextCur = Math.min(total, toNum(sl.cur_schedule, 0) + elapsed * spd);
    sl.cur_schedule = nextCur;
    sl.last_ts = now;
    const remain = Math.max(0, total - nextCur);
    sl.end_time = remain > 0 ? now + Math.ceil(remain / spd) : 0;
    out.push({
      id: toNum(sl.id, toNum(key, 0)),
      base_id: toNum(sl.base_id, 0),
      total_schedule: total,
      cur_schedule: Math.floor(nextCur),
      end_time: sl.end_time,
    });
  }
  return out;
}

function rollSealAttrs(config, st, baseId, lockedAttrs = []) {
  const poolObj = sealCfg(config, 6) || {};
  const all = Object.values(poolObj).filter((r) => r && toNum(r.s2k3ill_id, 0) > 0);
  const itemDef = itemConfig(config, baseId);
  const color = toNum(itemDef?.c2o3lor, 6);
  const filtered = all.filter((r) => toNum(r.c2o3lor, 0) <= Math.max(color, 7));
  const pickPool = filtered.length > 0 ? filtered : all;
  const out = lockedAttrs.filter((a) => toNum(a.key, 0) === LOCK_KEY);
  const chosen = pickPool.length > 0
    ? pickPool[Math.floor(nextRand(st) * pickPool.length)]
    : { s2k3ill_id: 1018 };
  out.push({ key: 1, val: toNum(chosen.s2k3ill_id, 1018) });
  return out;
}

function harvestSlot(ctx, st, slotId, now) {
  const sl = st.forest?.slots?.[String(slotId)];
  if (!sl || toNum(sl.base_id, 0) <= 0) return { ok: false, msg: "槽位没有蛋" };
  const view = forestSlotsView(st, ctx.config, now).find((x) => x.id === slotId);
  if (!view || view.cur_schedule < view.total_schedule) return { ok: false, msg: "孵化未完成" };
  const cfg = forestCfg(ctx.config, 3)?.[String(sl.base_id)];
  const rewards = [];
  if (cfg) {
    for (let i = 1; i <= 2; i++) {
      const ratio = toNum(cfg[`ratio_${i}`], 0);
      const pool = parseWeightedPool(cfg[`pool_${i}`]);
      if (ratio <= 0 || pool.length === 0) continue;
      if (ratio >= 10000 || nextRand(st) * 10000 < ratio) {
        const picked = pickWeighted(pool, st);
        if (picked) rewards.push({ id: picked.id, num: picked.num });
      }
    }
  }
  if (rewards.length > 0) grantItems(ctx, rewards);
  delete st.forest.slots[String(slotId)];
  return { ok: true, rewards };
}

function pushForestUpdate(ctx, protocol, st, now) {
  const list = forestSlotsView(st, ctx.config, now);
  pushMsg(ctx, protocol, 12432, { speed: st.forest.speed, list });
}

export function registerBeastExt(dispatch, { protocol }) {
  const defs = [
    {
      id: 12401,
      status: "implemented",
      note: "魔宠列表与羁绊",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beasts = Object.values(st.beasts).map((b) => beastView(ctx.config, b));
        const related_list = Object.entries(st.related).map(([id, star]) => ({
          r2e3lated_id: toNum(id, 0),
          r2e3lated_star: toNum(star, 0),
        }));
        return safeReply(protocol, 12401, { b2e3asts: beasts, r2e3lated_list: related_list });
      },
    },
    {
      id: 12402,
      status: "implemented",
      note: "魔宠注魂升级（满注自动升级并推送 12409）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.b2e3ast_id, 0);
        const soulBid = toNum(ctx.data?.s2o3ul_bid, 0);
        const type = toNum(ctx.data?.t2y3pe, 1);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12402, { c2o3de: 0, m2s3g: "魔宠未激活", b2e3ast_id: beastId });
        syncSoulArrays(ctx.config, b);
        const req = b.s2o3ul_cost.find((x) => toNum(x.s2o3ul_bid, 0) === soulBid);
        if (!req) return safeReply(protocol, 12402, { c2o3de: 0, m2s3g: "注魂材料错误", b2e3ast_id: beastId });
        const cur = getSoulCur(b, soulBid);
        const need = Math.max(0, toNum(req.v2a3lue, 0) - cur);
        if (need <= 0) return safeReply(protocol, 12402, { c2o3de: 0, m2s3g: "该材料已注满", b2e3ast_id: beastId });
        const { core } = ensureCore(ctx.player, ctx.config);
        const owned = core.bag.items.reduce((s, it) => (toNum(it.b2a3se_id, 0) === soulBid ? s + toNum(it.n2u3m, 0) : s), 0);
        const use = type === 2 ? Math.min(need, owned) : Math.min(1, need);
        if (use <= 0 || !spendItems(ctx, [{ id: soulBid, num: use }])) {
          return safeReply(protocol, 12402, { c2o3de: 0, m2s3g: "材料不足", b2e3ast_id: beastId });
        }
        const oldAttr = computeBeastAttrs(ctx.config, b);
        addSoulCur(b, soulBid, use);
        const allMet = b.s2o3ul_cost.every((c) => getSoulCur(b, toNum(c.s2o3ul_bid, 0)) >= toNum(c.v2a3lue, 0));
        if (allMet) {
          const nextCost = levelCostList(ctx.config, beastId, b.l2e3v + 1);
          if (nextCost.length > 0) {
            b.l2e3v += 1;
            b.s2o3ul_cur = [];
            b.s2o3ul_cost = nextCost;
            const newAttr = computeBeastAttrs(ctx.config, b);
            pushMsg(ctx, protocol, 12409, {
              c2o3de: 1,
              m2s3g: "ok",
              l2e3v: b.l2e3v,
              s2o3ul_cur: b.s2o3ul_cur,
              b2e3ast_id: beastId,
              o2l3d_attr: oldAttr,
              n2e3w_attr: newAttr,
            });
          }
        }
        savePlayer(ctx);
        return safeReply(protocol, 12402, {
          c2o3de: 1,
          m2s3g: "ok",
          b2e3ast_id: beastId,
          s2o3ul_cost: b.s2o3ul_cost,
          s2o3ul_cur: b.s2o3ul_cur,
          s2o3ul_bid: soulBid,
        });
      },
    },
    {
      id: 12404,
      status: "implemented",
      note: "魔宠升阶/升星",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.b2e3ast_id, 0);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12404, { c2o3de: 0, m2s3g: "魔宠未激活", b2e3ast_id: beastId });
        const starCfg = beastCfg(ctx.config, 3)?.[String(beastId)] || {};
        const curRow = starCfg[String(b.s2t3ar)]?.[String(b.s2t3ar_stage)];
        if (!curRow) return safeReply(protocol, 12404, { c2o3de: 0, m2s3g: "已达最大星级", b2e3ast_id: beastId });
        const costs = parseGoodsStr(curRow.n2e3xt_cost);
        if (costs.length > 0 && !canAffordItems(ctx, costs)) {
          return safeReply(protocol, 12404, { c2o3de: 0, m2s3g: "升星材料不足", b2e3ast_id: beastId });
        }
        const hasNextStage = Boolean(starCfg[String(b.s2t3ar)]?.[String(b.s2t3ar_stage + 1)]);
        const hasNextStar = Boolean(starCfg[String(b.s2t3ar + 1)]?.["0"]);
        if (!hasNextStage && !hasNextStar) {
          return safeReply(protocol, 12404, { c2o3de: 0, m2s3g: "已达最大星级", b2e3ast_id: beastId });
        }
        const oldAttr = computeBeastAttrs(ctx.config, b);
        if (costs.length > 0) spendItems(ctx, costs);
        if (hasNextStage) {
          b.s2t3ar_stage += 1;
        } else {
          b.s2t3ar += 1;
          b.s2t3ar_stage = 0;
        }
        const newAttr = computeBeastAttrs(ctx.config, b);
        savePlayer(ctx);
        return safeReply(protocol, 12404, {
          c2o3de: 1,
          m2s3g: "ok",
          b2e3ast_id: beastId,
          s2t3ar: b.s2t3ar,
          s2t3ar_stage: b.s2t3ar_stage,
          o2l3d_attr: oldAttr,
          n2e3w_attr: newAttr,
        });
      },
    },
    {
      id: 12406,
      status: "implemented",
      note: "激活/升级魔宠羁绊",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const relId = toNum(ctx.data?.r2e3lated_id, 0);
        const relStar = toNum(ctx.data?.r2e3lated_star, 0);
        const rows = Object.values(beastCfg(ctx.config, 6)).filter(
          (r) => r && toNum(r.r2e3lated_id, 0) === relId && toNum(r.s2t3ar, -1) === relStar,
        );
        const row = rows[0];
        if (!row) return safeReply(protocol, 12406, { c2o3de: 0, m2s3g: "羁绊配置不存在", r2e3lated_id: relId, r2e3lated_star: relStar });
        const needBeasts = parseIntList(row.r2e3lated_beast);
        for (const bid of needBeasts) {
          const b = st.beasts[String(bid)];
          if (!b || toNum(b.s2t3ar, 0) < relStar) {
            return safeReply(protocol, 12406, { c2o3de: 0, m2s3g: "魔宠星级未达标", r2e3lated_id: relId, r2e3lated_star: relStar });
          }
        }
        st.related[String(relId)] = Math.max(toNum(st.related[String(relId)], 0), relStar);
        savePlayer(ctx);
        return safeReply(protocol, 12406, { c2o3de: 1, m2s3g: "ok", r2e3lated_id: relId, r2e3lated_star: st.related[String(relId)] });
      },
    },
    {
      id: 12407,
      status: "implemented",
      note: "激活魔宠",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.b2e3ast_id, 0);
        const def = beastCfg(ctx.config, 2)?.[String(beastId)];
        if (!def) return safeReply(protocol, 12407, { c2o3de: 0, m2s3g: "魔宠配置不存在", b2e3asts: [] });
        if (st.beasts[String(beastId)]) return safeReply(protocol, 12407, { c2o3de: 0, m2s3g: "魔宠已激活", b2e3asts: [] });
        const cost = [{ id: toNum(def.i2t3em_bid, 0), num: toNum(def.n2u3m, 0) }].filter((x) => x.id > 0 && x.num > 0);
        if (!spendItems(ctx, cost)) return safeReply(protocol, 12407, { c2o3de: 0, m2s3g: "魔宠碎片不足", b2e3asts: [] });
        const b = {
          b2e3ast_id: beastId,
          p2o3s: 0,
          s2t3ar: 0,
          l2e3v: 0,
          s2o3ul_cost: levelCostList(ctx.config, beastId, 0),
          s2o3ul_cur: [],
          s2t3ar_stage: 0,
          a2w3ake: 0,
          seal_list: [],
        };
        st.beasts[String(beastId)] = b;
        savePlayer(ctx);
        return safeReply(protocol, 12407, { c2o3de: 1, m2s3g: "ok", b2e3asts: [beastView(ctx.config, b)] });
      },
    },
    {
      id: 12408,
      status: "implemented",
      note: "魔宠上阵/下阵",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.b2e3ast_id, 0);
        const pos = toNum(ctx.data?.p2o3s, 0);
        const type = toNum(ctx.data?.t2y3pe, 1);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12408, { c2o3de: 0, m2s3g: "魔宠未激活", b2e3ast_id: beastId, t2y3pe: type, p2o3s: pos });
        if (type === 1) {
          if (pos <= 0 || !beastCfg(ctx.config, 7)?.[String(pos)]) {
            return safeReply(protocol, 12408, { c2o3de: 0, m2s3g: "阵位无效", b2e3ast_id: beastId, t2y3pe: type, p2o3s: pos });
          }
          for (const other of Object.values(st.beasts)) {
            if (toNum(other.p2o3s, 0) === pos) other.p2o3s = 0;
          }
          b.p2o3s = pos;
        } else {
          b.p2o3s = 0;
        }
        savePlayer(ctx);
        return safeReply(protocol, 12408, { c2o3de: 1, m2s3g: "ok", b2e3ast_id: beastId, t2y3pe: type, p2o3s: b.p2o3s });
      },
    },
    {
      id: 12423,
      status: "implemented",
      note: "分解魔宠碎片获得兽魂",
      fn: (ctx) => {
        const uid = toNum(ctx.data?.g2o3od_id, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        const item = findBagItem(core, uid);
        if (!item || num <= 0 || toNum(item.n2u3m, 0) < num) {
          return safeReply(protocol, 12423, { c2o3de: 0, m2s3g: "碎片数量不足", g2o3od_id: uid, n2u3m: num });
        }
        const rec = beastCfg(ctx.config, 9)?.[String(item.b2a3se_id)];
        if (!rec) return safeReply(protocol, 12423, { c2o3de: 0, m2s3g: "该物品不可分解", g2o3od_id: uid, n2u3m: num });
        const gains = parseGoodsStr(rec.r2e3cycle_award).map((g) => ({ id: g.id, num: g.num * num }));
        removeBagItem(core, uid, num);
        grantItems(ctx, gains);
        savePlayer(ctx);
        return safeReply(protocol, 12423, { c2o3de: 1, m2s3g: "ok", g2o3od_id: uid, n2u3m: num });
      },
    },
    {
      id: 12424,
      status: "implemented",
      note: "查询兽魂余额",
      fn: (ctx) => {
        const { core } = ensureCore(ctx.player, ctx.config);
        return safeReply(protocol, 12424, { b2e3ast_soul: getCurrency(core, "b2e3ast_soul") });
      },
    },
    {
      id: 12425,
      status: "implemented",
      note: "兽魂商店购买魔宠碎片",
      fn: (ctx) => {
        const id = toNum(ctx.data?.i2d, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const row = beastCfg(ctx.config, 10)?.[String(id)];
        const { core } = ensureCore(ctx.player, ctx.config);
        if (!row || num <= 0) {
          return safeReply(protocol, 12425, { c2o3de: 0, m2s3g: "商品不存在", i2d: id, n2u3m: num, b2e3ast_soul: getCurrency(core, "b2e3ast_soul") });
        }
        const costs = parseGoodsStr(row.l2o3ss).map((g) => ({ id: g.id, num: g.num * num }));
        if (!spendItems(ctx, costs)) {
          return safeReply(protocol, 12425, { c2o3de: 0, m2s3g: "兽魂不足", i2d: id, n2u3m: num, b2e3ast_soul: getCurrency(core, "b2e3ast_soul") });
        }
        grantItems(ctx, [{ id: toNum(row.b2a3se_id, 0), num: Math.max(1, toNum(row.n2u3m, 1)) * num }]);
        savePlayer(ctx);
        return safeReply(protocol, 12425, { c2o3de: 1, m2s3g: "ok", i2d: id, n2u3m: num, b2e3ast_soul: getCurrency(core, "b2e3ast_soul") });
      },
    },
    {
      id: 12426,
      status: "implemented",
      note: "魔宠觉醒",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.b2a3se_id, 0);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12426, { c2o3de: 0, m2s3g: "魔宠未激活", b2a3se_id: beastId });
        if (b.a2w3ake) return safeReply(protocol, 12426, { c2o3de: 0, m2s3g: "魔宠已觉醒", b2a3se_id: beastId });
        const maxStar = toNum(beastCfg(ctx.config, 1)?.["1"]?.v2a3l, 15);
        if (toNum(b.s2t3ar, 0) < maxStar) {
          return safeReply(protocol, 12426, { c2o3de: 0, m2s3g: `需达到${maxStar}星`, b2a3se_id: beastId });
        }
        b.a2w3ake = 1;
        savePlayer(ctx);
        return safeReply(protocol, 12426, { c2o3de: 1, m2s3g: "ok", b2a3se_id: beastId });
      },
    },
    {
      id: 12431,
      status: "implemented",
      note: "灵树孵化信息",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const { core } = ensureCore(ctx.player, ctx.config);
        const now = nowSec(ctx);
        st.forest.speed = forestSpeed(ctx.config, core);
        const list = forestSlotsView(st, ctx.config, now);
        const hero_ids = [...core.heroes.list]
          .sort((a, b) => heroPower(b, ctx.config) - heroPower(a, ctx.config))
          .slice(0, 5)
          .map((h, i) => ({
            pos: i + 1,
            hero_id: toNum(h.i2d, 0),
            star: toNum(h.s2t3ar, 1),
            red: 0,
            skin_id: toNum(h.f2a3shion_id, 0),
          }));
        savePlayer(ctx);
        return safeReply(protocol, 12431, { speed: st.forest.speed, list, hero_ids });
      },
    },
    {
      id: 12433,
      status: "implemented",
      note: "放入魔宠蛋开始孵化（推送 12432）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const slotId = toNum(ctx.data?.id, 0);
        const baseId = toNum(ctx.data?.base_id, 0);
        const egg = forestCfg(ctx.config, 3)?.[String(baseId)];
        if (!slotId || !forestCfg(ctx.config, 2)?.[String(slotId)] || !egg) {
          return safeReply(protocol, 12433, { code: 0, msg: "参数无效", id: slotId, base_id: baseId });
        }
        if (st.forest.slots[String(slotId)]) {
          return safeReply(protocol, 12433, { code: 0, msg: "槽位已被占用", id: slotId, base_id: baseId });
        }
        if (!spendItems(ctx, [{ id: baseId, num: 1 }])) {
          return safeReply(protocol, 12433, { code: 0, msg: "魔宠蛋不足", id: slotId, base_id: baseId });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        const now = nowSec(ctx);
        st.forest.speed = forestSpeed(ctx.config, core);
        const total = Math.max(1, toNum(egg.s2c3hedule, 50000));
        st.forest.slots[String(slotId)] = {
          id: slotId,
          base_id: baseId,
          total_schedule: total,
          cur_schedule: 0,
          last_ts: now,
          end_time: now + Math.ceil(total / Math.max(1, st.forest.speed)),
        };
        savePlayer(ctx);
        pushForestUpdate(ctx, protocol, st, now);
        return safeReply(protocol, 12433, { code: 1, msg: "ok", id: slotId, base_id: baseId });
      },
    },
    {
      id: 12434,
      status: "implemented",
      note: "一键填满空闲孵化槽（推送 12432）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const { core } = ensureCore(ctx.player, ctx.config);
        const now = nowSec(ctx);
        st.forest.speed = forestSpeed(ctx.config, core);
        const eggIds = Object.keys(forestCfg(ctx.config, 3)).map((k) => toNum(k, 0)).filter((x) => x > 0).sort((a, b) => a - b);
        const slotIds = Object.keys(forestCfg(ctx.config, 2)).map((k) => toNum(k, 0)).filter((x) => x > 0).sort((a, b) => a - b);
        let filled = 0;
        for (const sid of slotIds) {
          if (st.forest.slots[String(sid)]) continue;
          const eid = eggIds.find((e) => canAffordItems(ctx, [{ id: e, num: 1 }]));
          if (!eid) break;
          spendItems(ctx, [{ id: eid, num: 1 }]);
          const total = Math.max(1, toNum(forestCfg(ctx.config, 3)[String(eid)]?.s2c3hedule, 50000));
          st.forest.slots[String(sid)] = {
            id: sid,
            base_id: eid,
            total_schedule: total,
            cur_schedule: 0,
            last_ts: now,
            end_time: now + Math.ceil(total / Math.max(1, st.forest.speed)),
          };
          filled++;
        }
        if (filled === 0) return safeReply(protocol, 12434, { code: 0, msg: "无可用槽位或魔宠蛋" });
        savePlayer(ctx);
        pushForestUpdate(ctx, protocol, st, now);
        return safeReply(protocol, 12434, { code: 1, msg: "ok" });
      },
    },
    {
      id: 12435,
      status: "implemented",
      note: "加速孵化魔宠蛋（推送 12432）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const slotId = toNum(ctx.data?.id, 0);
        const itemNum = Math.max(0, toNum(ctx.data?.item_num, 0));
        const goldNum = Math.max(0, toNum(ctx.data?.gold_num, 0));
        const sl = st.forest.slots[String(slotId)];
        if (!sl) return safeReply(protocol, 12435, { code: 0, msg: "槽位没有蛋", id: slotId });
        if (itemNum === 0 && goldNum === 0) return safeReply(protocol, 12435, { code: 0, msg: "加速数量为0", id: slotId });
        const fastItem = toNum(forestCfg(ctx.config, 1)?.fast_item_id?.v2a3lue, 20110104);
        const fastGold = Math.max(1, toNum(forestCfg(ctx.config, 1)?.fast_gold?.v2a3lue, 2));
        const costs = [];
        if (itemNum > 0) costs.push({ id: fastItem, num: itemNum });
        if (goldNum > 0) costs.push({ id: 1, num: goldNum });
        if (!spendItems(ctx, costs)) return safeReply(protocol, 12435, { code: 0, msg: "加速材料或钻石不足", id: slotId });
        const now = nowSec(ctx);
        forestSlotsView(st, ctx.config, now);
        const boostSec = itemNum * 3600 + Math.floor(goldNum / fastGold) * 600;
        const spd = Math.max(1, toNum(st.forest.speed, 100));
        sl.cur_schedule = Math.min(sl.total_schedule, sl.cur_schedule + boostSec * spd);
        const remain = Math.max(0, sl.total_schedule - sl.cur_schedule);
        sl.end_time = remain > 0 ? now + Math.ceil(remain / spd) : 0;
        savePlayer(ctx);
        pushForestUpdate(ctx, protocol, st, now);
        return safeReply(protocol, 12435, { code: 1, msg: "ok", id: slotId });
      },
    },
    {
      id: 12436,
      status: "implemented",
      note: "收获单个已完成魔宠蛋（推送 12432）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const slotId = toNum(ctx.data?.id, 0);
        const now = nowSec(ctx);
        const res = harvestSlot(ctx, st, slotId, now);
        if (!res.ok) return safeReply(protocol, 12436, { code: 0, msg: res.msg });
        savePlayer(ctx);
        pushForestUpdate(ctx, protocol, st, now);
        return safeReply(protocol, 12436, { code: 1, msg: "ok" });
      },
    },
    {
      id: 12437,
      status: "implemented",
      note: "一键收获全部已完成魔宠蛋（推送 12432）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const now = nowSec(ctx);
        let picked = 0;
        for (const key of Object.keys(st.forest.slots)) {
          const res = harvestSlot(ctx, st, toNum(key, 0), now);
          if (res.ok) picked++;
        }
        if (picked === 0) return safeReply(protocol, 12437, { code: 0, msg: "没有可收获的蛋" });
        savePlayer(ctx);
        pushForestUpdate(ctx, protocol, st, now);
        return safeReply(protocol, 12437, { code: 1, msg: "ok" });
      },
    },
    {
      id: 12440,
      status: "implemented",
      note: "穿戴/替换魔宠兽印",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.beast_id, 0);
        const uid = toNum(ctx.data?.id, 0);
        const pos = toNum(ctx.data?.pos, 1);
        const otherId = toNum(ctx.data?.other_id, 0);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12440, { code: 0, msg: "魔宠未激活" });
        const slotRule = sealCfg(ctx.config, 4)?.[String(pos)];
        if (!slotRule || toNum(b.s2t3ar, 0) < toNum(slotRule.s2t3ar, 0)) {
          return safeReply(protocol, 12440, { code: 0, msg: "兽印槽位未解锁" });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        let sealItem = null;
        if (otherId > 0 && st.beasts[String(otherId)]) {
          const ol = st.beasts[String(otherId)].seal_list || [];
          const oi = ol.findIndex((s) => toNum(s.id, 0) === uid);
          if (oi >= 0) sealItem = ol.splice(oi, 1)[0];
        } else {
          const bagIt = findBagItem(core, uid);
          if (bagIt) {
            const def = itemConfig(ctx.config, bagIt.b2a3se_id);
            sealItem = {
              id: toNum(bagIt.i2d, 0),
              base_id: toNum(bagIt.b2a3se_id, 0),
              star: toNum(def?.s2t3ar, 1),
              color: toNum(def?.c2o3lor, 6),
              pos,
              exattr: Array.isArray(bagIt.e2x3attr) ? bagIt.e2x3attr : [],
            };
            removeBagItem(core, uid, 1);
          }
        }
        if (!sealItem) return safeReply(protocol, 12440, { code: 0, msg: "兽印不存在" });
        const list = Array.isArray(b.seal_list) ? b.seal_list : (b.seal_list = []);
        const oldIdx = list.findIndex((s) => toNum(s.pos, 0) === pos);
        if (oldIdx >= 0) {
          const old = list.splice(oldIdx, 1)[0];
          returnBagItemWithUid(core, old.id, old.base_id, ctx.config, { exattr: old.exattr });
        }
        sealItem.pos = pos;
        if (!Array.isArray(sealItem.exattr) || sealItem.exattr.length === 0) {
          sealItem.exattr = rollSealAttrs(ctx.config, st, sealItem.base_id, []);
        }
        list.push(sealItem);
        savePlayer(ctx);
        return safeReply(protocol, 12440, {
          code: 1,
          msg: "ok",
          beast_id: beastId,
          base_id: sealItem.base_id,
          pos,
          color: sealItem.color,
          id: sealItem.id,
          exattr: sealItem.exattr,
        });
      },
    },
    {
      id: 12441,
      status: "implemented",
      note: "卸下魔宠兽印",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.beast_id, 0);
        const pos = toNum(ctx.data?.pos, 0);
        const b = st.beasts[String(beastId)];
        if (!b) return safeReply(protocol, 12441, { code: 0, msg: "魔宠未激活", beast_id: beastId, pos });
        const list = b.seal_list || [];
        const idx = list.findIndex((s) => toNum(s.pos, 0) === pos);
        if (idx < 0) return safeReply(protocol, 12441, { code: 0, msg: "该槽位没有兽印", beast_id: beastId, pos });
        const { core } = ensureCore(ctx.player, ctx.config);
        const [removed] = list.splice(idx, 1);
        returnBagItemWithUid(core, removed.id, removed.base_id, ctx.config, { exattr: removed.exattr });
        savePlayer(ctx);
        return safeReply(protocol, 12441, { code: 1, msg: "ok", beast_id: beastId, pos });
      },
    },
    {
      id: 12443,
      status: "partial",
      note: "兽印洗练（扣材料并重随 beast_seal_cfg[6] 词条；技能效果未接入战斗模拟）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const uid = toNum(ctx.data?.id, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        let target = null;
        let isBag = false;
        const bagIt = findBagItem(core, uid);
        if (bagIt) {
          target = bagIt;
          isBag = true;
        } else {
          for (const b of Object.values(st.beasts)) {
            const hit = (b.seal_list || []).find((s) => toNum(s.id, 0) === uid);
            if (hit) { target = hit; break; }
          }
        }
        if (!target) return safeReply(protocol, 12443, { code: 0, msg: "兽印不存在", id: uid, attr: [] });
        const baseId = isBag ? target.b2a3se_id : target.base_id;
        const color = isBag ? toNum(itemConfig(ctx.config, baseId)?.c2o3lor, 6) : toNum(target.color, 6);
        const washRow = sealCfg(ctx.config, 2)?.[String(Math.max(6, color))] || sealCfg(ctx.config, 2)?.["6"];
        const costs = parseGoodsStr(washRow?.wash_cost);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12443, { code: 0, msg: "洗练材料不足", id: uid, attr: [] });
        }
        const curAttrs = isBag ? (target.e2x3attr || []) : (target.exattr || []);
        const nextAttrs = rollSealAttrs(ctx.config, st, baseId, curAttrs);
        if (isBag) target.e2x3attr = nextAttrs;
        else target.exattr = nextAttrs;
        savePlayer(ctx);
        return safeReply(protocol, 12443, {
          code: 1,
          msg: "ok",
          id: uid,
          attr: nextAttrs.map((a) => ({ key: a.key, val: a.val })),
        });
      },
    },
    {
      id: 12444,
      status: "implemented",
      note: "兽印批量合成",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const { core } = ensureCore(ctx.player, ctx.config);
        const reqList = Array.isArray(ctx.data?.list) ? ctx.data.list : [];
        const mergeCfg = sealCfg(ctx.config, 3) || {};
        const created = [];
        for (const entry of reqList) {
          const baseId = toNum(entry?.base_id, 0);
          const rule = mergeCfg[String(baseId)];
          const ids = [...new Set((Array.isArray(entry?.ids) ? entry.ids : []).map((x) => toNum(x?.id, 0)).filter((x) => x > 0))];
          if (!rule || ids.length < 2) continue;
          const items = ids.map((id) => findBagItem(core, id));
          if (items.some((it) => !it || toNum(it.b2a3se_id, 0) !== baseId)) continue;
          if (items.some((it) => (it.e2x3attr || []).some((a) => toNum(a.k ?? a.key, 0) === LOCK_KEY && toNum(a.v ?? a.val, 0) === 1))) continue;
          for (const id of ids) removeBagItem(core, id, 1);
          const targetBase = toNum(rule.b2a3se_id, 0);
          const attrs = rollSealAttrs(ctx.config, st, targetBase, []);
          const newItem = addBagItem(core, targetBase, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: attrs });
          if (newItem) created.push({ id: toNum(newItem.i2d, 0) });
        }
        if (created.length === 0) return safeReply(protocol, 12444, { code: 0, msg: "合成条件不足", list: [] });
        savePlayer(ctx);
        return safeReply(protocol, 12444, { code: 1, msg: "ok", list: created });
      },
    },
    {
      id: 12445,
      status: "implemented",
      note: "锁定/解锁兽印（exattr key=9100）",
      fn: (ctx) => {
        const st = ensureBeastState(ctx.player);
        const beastId = toNum(ctx.data?.beast_id, 0);
        const uid = toNum(ctx.data?.id, 0);
        const lockType = toNum(ctx.data?.lock_type, 0) ? 1 : 0;
        const { core } = ensureCore(ctx.player, ctx.config);
        let target = null;
        let pos = 0;
        let isBag = false;
        if (beastId > 0 && st.beasts[String(beastId)]) {
          const hit = (st.beasts[String(beastId)].seal_list || []).find((s) => toNum(s.id, 0) === uid);
          if (hit) { target = hit; pos = toNum(hit.pos, 0); }
        }
        if (!target) {
          const bagIt = findBagItem(core, uid);
          if (bagIt) { target = bagIt; isBag = true; }
        }
        if (!target) return safeReply(protocol, 12445, { code: 0, msg: "兽印不存在", id: uid, lock_type: lockType, beast_id: beastId, pos });
        const attrs = isBag ? (target.e2x3attr || (target.e2x3attr = [])) : (target.exattr || (target.exattr = []));
        const row = attrs.find((a) => toNum(a.key, 0) === LOCK_KEY);
        if (row) row.val = lockType;
        else attrs.push({ key: LOCK_KEY, val: lockType });
        savePlayer(ctx);
        return safeReply(protocol, 12445, { code: 1, msg: "ok", id: uid, lock_type: lockType, beast_id: beastId, pos });
      },
    },
    {
      id: 12446,
      status: "implemented",
      note: "分解未锁定兽印获得洗练石",
      fn: (ctx) => {
        const uid = toNum(ctx.data?.id, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        const item = findBagItem(core, uid);
        if (!item) return safeReply(protocol, 12446, { code: 0, msg: "兽印不存在", id: uid });
        if ((item.e2x3attr || []).some((a) => toNum(a.key, 0) === LOCK_KEY && toNum(a.val, 0) === 1)) {
          return safeReply(protocol, 12446, { code: 0, msg: "兽印已锁定", id: uid });
        }
        removeBagItem(core, uid, 1);
        grantItems(ctx, [{ id: 250210501, num: 5 }]);
        savePlayer(ctx);
        return safeReply(protocol, 12446, { code: 1, msg: "ok", id: uid });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
