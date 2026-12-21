// Gear / Relic / Gear Stone extension handlers (12521..12548: 20 C->S).
import {
  getGrowth,
  ensureCore,
  findBagItem,
  addBagItem,
  returnBagItemWithUid,
  removeBagItem,
  itemConfig,
  findHero,
  toNum,
  savePlayer,
  readConfig,
  parseGoodsStr,
  parseAttrMap,
  attrMapToList,
  grantItems,
  spendItems,
  nextRand,
  randInt,
  safeReply,
  registerHandlers,
} from "./growth-ext.js";

const PATH = "systems/core-ext/growth-ext-gear.js";

function gearCfg(config, idx) {
  return readConfig(config, "g4e5ar_cfg")?.[String(idx)] || {};
}

function stoneCfg(config, idx) {
  return readConfig(config, "gear_stone_cfg")?.[String(idx)] || {};
}

function ensureGearState(player) {
  const st = getGrowth(player, "gear", () => ({
    gears: {},
    activeTj: {},
    centers: {},
    pendingWash: {},
    rng: 246813579,
  }));
  if (!st.gears || typeof st.gears !== "object") st.gears = {};
  if (!st.activeTj || typeof st.activeTj !== "object") st.activeTj = {};
  if (!st.centers || typeof st.centers !== "object") st.centers = {};
  if (!st.pendingWash || typeof st.pendingWash !== "object") st.pendingWash = {};
  return st;
}

function starRow(config, gearId, star) {
  const t = gearCfg(config, 3);
  const direct = t[String(gearId * 100 + star)];
  if (direct) return direct;
  return Object.values(t).find((r) => r && toNum(r.g2e3ar_id, 0) === gearId && toNum(r.s2t3ar, -1) === star) || null;
}

function levRow(config, color, lev) {
  const t = gearCfg(config, 4);
  return t[String(color * 10000 + lev)] || null;
}

function computeGearAttrs(config, g) {
  const map = {};
  const def = gearCfg(config, 2)?.[String(g.i2d)];
  const color = toNum(def?.c2o3lor, 4);
  const sr = starRow(config, g.i2d, g.s2t3ar);
  if (sr?.a2t3tr) parseAttrMap(sr.a2t3tr, map);
  const lr = levRow(config, color, Math.max(1, toNum(g.l2e3v, 1)));
  if (lr?.a2t3tr) parseAttrMap(lr.a2t3tr, map);
  for (const s of g.stone_list || []) {
    for (const a of s.exattr || []) {
      const k = toNum(a.key, 0);
      if (k > 0) map[k] = (map[k] || 0) + toNum(a.val, 0);
    }
  }
  return attrMapToList(map, "k2e3y", "v2a3l");
}

function gearView(config, g) {
  return {
    i2d: toNum(g.i2d, 0),
    s2t3ar: toNum(g.s2t3ar, 0),
    l2e3v: toNum(g.l2e3v, 1),
    e2q3m_list: Array.isArray(g.e2q3m_list) ? g.e2q3m_list : [],
    h2e3ro_list: Array.isArray(g.h2e3ro_list) ? g.h2e3ro_list : [],
    a2t3tr_list: computeGearAttrs(config, g),
    stone_list: Array.isArray(g.stone_list) ? g.stone_list : [],
  };
}

function rollStoneAttrs(config, st, star = 1) {
  const rows = Object.values(stoneCfg(config, 10)).filter((r) => r && toNum(r.a2t3tr, 0) > 0);
  if (rows.length === 0) return [{ key: 2, val: 2000 * Math.max(1, star) }];
  const mainRows = rows.filter((r) => toNum(r.main_max, 0) > 0);
  const subRows = rows.filter((r) => toNum(r.m2a3x, 0) > 0);
  const out = [];
  if (mainRows.length > 0) {
    const m = mainRows[Math.floor(nextRand(st) * mainRows.length)];
    out.push({ key: toNum(m.a2t3tr, 2), val: randInt(st, toNum(m.main_min, 1000), toNum(m.main_max, 3000)) });
  }
  const subCount = Math.min(3, Math.max(0, star - 1));
  for (let i = 0; i < subCount && subRows.length > 0; i++) {
    const s = subRows[Math.floor(nextRand(st) * subRows.length)];
    out.push({ key: toNum(s.a2t3tr, 47), val: randInt(st, toNum(s.m2i3n, 100), toNum(s.m2a3x, 500)) });
  }
  return out;
}

function findStone(st, core, uid, gearId = 0) {
  const id = toNum(uid, 0);
  if (gearId > 0 && st.gears[String(gearId)]) {
    const hit = (st.gears[String(gearId)].stone_list || []).find((s) => toNum(s.id, 0) === id);
    if (hit) return { stone: hit, isBag: false, gear: st.gears[String(gearId)] };
  }
  for (const g of Object.values(st.gears)) {
    const hit = (g.stone_list || []).find((s) => toNum(s.id, 0) === id);
    if (hit) return { stone: hit, isBag: false, gear: g };
  }
  const bagIt = findBagItem(core, id);
  if (bagIt) return { stone: bagIt, isBag: true, gear: null };
  return null;
}

function stoneAttrsOf(found) {
  const arr = found.isBag ? found.stone.e2x3attr : found.stone.exattr;
  return Array.isArray(arr) ? arr.map((a) => ({ key: toNum(a.key ?? a.k, 0), val: toNum(a.val ?? a.v, 0) })) : [];
}

function setStoneAttrs(found, attrs) {
  const norm = attrs.map((a) => ({ key: toNum(a.key ?? a.k, 0), val: toNum(a.val ?? a.v, 0) }));
  if (found.isBag) found.stone.e2x3attr = norm.map((a) => ({ k: a.key, v: a.val }));
  else found.stone.exattr = norm;
}

function slotUnlockStar(config, pos) {
  const r = stoneCfg(config, 6)?.[String(pos)];
  return r ? toNum(r.s2t3ar, 0) : 999;
}

function mergeOneStone(ctx, st, core, entry) {
  const baseId = toNum(entry?.base_id, 0);
  const rule = gearCfg(ctx.config, 8)?.[String(baseId)] || Object.values(stoneCfg(ctx.config, 3)).find((r) => r && toNum(r.b2a3se_id, 0) === baseId);
  const ids = [...new Set((Array.isArray(entry?.ids) ? entry.ids : []).map((x) => toNum(x?.id, 0)).filter((x) => x > 0))];
  if (!rule || ids.length === 0) return null;
  const needNum = Math.max(1, toNum(rule.n2u3m, 3));
  if (ids.length < needNum) return null;
  const needBase = toNum(rule.i2t3em_id, 0);
  const items = ids.slice(0, needNum).map((id) => findBagItem(core, id));
  if (items.some((it) => !it || (needBase > 0 && toNum(it.b2a3se_id, 0) !== needBase))) return null;
  if (items.some((it) => toNum(it.b2i3nd, 0) === 2)) return null;
  for (const it of items) removeBagItem(core, it.i2d, 1);
  const def = itemConfig(ctx.config, baseId);
  const attrs = rollStoneAttrs(ctx.config, st, toNum(def?.s2t3ar, 1));
  const created = addBagItem(core, baseId, 1, ctx.config, {
    forceNew: true,
    allowOverflow: true,
    exattr: attrs.map((a) => ({ k: toNum(a.key ?? a.k, 0), v: toNum(a.val ?? a.v, 0) })),
    bind: 0,
  });
  return created ? { id: toNum(created.i2d, 0), base_id: baseId, attr_list: attrs } : null;
}

export function registerGearExt(dispatch, { protocol }) {
  const defs = [
    {
      id: 12521,
      status: "implemented",
      note: "圣物/神装系统信息",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const l2i3st = Object.values(st.gears).map((g) => gearView(ctx.config, g));
        const active_tj = Object.entries(st.activeTj).map(([id, star]) => ({ id: toNum(id, 0), star: toNum(star, 0) }));
        const center_list = Object.entries(st.centers).map(([id, lev]) => ({ id: toNum(id, 0), lev: toNum(lev, 0) }));
        return safeReply(protocol, 12521, { l2i3st, active_tj, center_list });
      },
    },
    {
      id: 12522,
      status: "implemented",
      note: "激活圣物/神装",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.i2d, 0);
        const def = gearCfg(ctx.config, 2)?.[String(id)];
        if (!def) return safeReply(protocol, 12522, { c2o3de: 0, m2s3g: "圣物配置不存在", i2d: id });
        if (st.gears[String(id)]) return safeReply(protocol, 12522, { c2o3de: 0, m2s3g: "圣物已激活", i2d: id });
        const costs = parseGoodsStr(def.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12522, { c2o3de: 0, m2s3g: "激活碎片不足", i2d: id });
        }
        const g = { i2d: id, s2t3ar: 0, l2e3v: 1, e2q3m_list: [], h2e3ro_list: [], stone_list: [] };
        st.gears[String(id)] = g;
        savePlayer(ctx);
        return safeReply(protocol, 12522, {
          c2o3de: 1,
          m2s3g: "ok",
          i2d: id,
          s2t3ar: 0,
          l2e3v: 1,
          a2t3tr_list: computeGearAttrs(ctx.config, g),
        });
      },
    },
    {
      id: 12523,
      status: "implemented",
      note: "圣物/神装升星",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.i2d, 0);
        const g = st.gears[String(id)];
        if (!g) return safeReply(protocol, 12523, { c2o3de: 0, m2s3g: "圣物未激活", i2d: id });
        const curRow = starRow(ctx.config, id, toNum(g.s2t3ar, 0));
        const nextRow = starRow(ctx.config, id, toNum(g.s2t3ar, 0) + 1);
        if (!curRow || !nextRow) return safeReply(protocol, 12523, { c2o3de: 0, m2s3g: "已达最大星级", i2d: id });
        const costs = parseGoodsStr(curRow.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12523, { c2o3de: 0, m2s3g: "升星材料不足", i2d: id });
        }
        const oldAttr = computeGearAttrs(ctx.config, g);
        g.s2t3ar = toNum(g.s2t3ar, 0) + 1;
        const newAttr = computeGearAttrs(ctx.config, g);
        savePlayer(ctx);
        return safeReply(protocol, 12523, {
          c2o3de: 1,
          m2s3g: "ok",
          i2d: id,
          s2t3ar: g.s2t3ar,
          o2l3d_attr: oldAttr,
          n2e3w_attr: newAttr,
        });
      },
    },
    {
      id: 12524,
      status: "implemented",
      note: "圣物/神装升级",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.i2d, 0);
        const g = st.gears[String(id)];
        if (!g) return safeReply(protocol, 12524, { c2o3de: 0, m2s3g: "圣物未激活", i2d: id });
        const def = gearCfg(ctx.config, 2)?.[String(id)];
        const color = toNum(def?.c2o3lor, 4);
        const curLev = Math.max(1, toNum(g.l2e3v, 1));
        const curRow = levRow(ctx.config, color, curLev);
        const nextRow = levRow(ctx.config, color, curLev + 1);
        if (!curRow || !nextRow) return safeReply(protocol, 12524, { c2o3de: 0, m2s3g: "已达最大等级", i2d: id, l2e3v: curLev });
        const costs = parseGoodsStr(curRow.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12524, { c2o3de: 0, m2s3g: "升级材料不足", i2d: id, l2e3v: curLev });
        }
        g.l2e3v = curLev + 1;
        st.centers[String(color)] = Math.max(toNum(st.centers[String(color)], 0), g.l2e3v);
        savePlayer(ctx);
        const center_list = Object.entries(st.centers).map(([cid, lev]) => ({ id: toNum(cid, 0), lev: toNum(lev, 0) }));
        return safeReply(protocol, 12524, { c2o3de: 1, m2s3g: "ok", i2d: id, l2e3v: g.l2e3v, center_list });
      },
    },
    {
      id: 12525,
      status: "implemented",
      note: "激活/升星圣物图鉴羁绊",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.id, 0);
        const reqStar = toNum(ctx.data?.star, 0);
        const sign = toNum(ctx.data?.sign, 0);
        const row = Object.values(gearCfg(ctx.config, 5)).find(
          (r) => r && toNum(r.g2e3ar_id, 0) === id && toNum(r.s2t3ar, -1) === reqStar,
        );
        if (!row) return safeReply(protocol, 12525, { c2o3de: 0, m2s3g: "图鉴配置不存在", id, star: reqStar });
        const g = st.gears[String(id)];
        if (!g || toNum(g.s2t3ar, 0) < reqStar) {
          return safeReply(protocol, 12525, { c2o3de: 0, m2s3g: "圣物未达到所需星级", id, star: reqStar });
        }
        const cur = st.activeTj[String(id)];
        if (sign === 0 && cur !== undefined) {
          return safeReply(protocol, 12525, { c2o3de: 0, m2s3g: "图鉴已激活", id, star: cur });
        }
        st.activeTj[String(id)] = reqStar;
        savePlayer(ctx);
        return safeReply(protocol, 12525, { c2o3de: 1, m2s3g: "ok", id, star: reqStar });
      },
    },
    {
      id: 12530,
      status: "implemented",
      note: "圣物穿戴/绑定英雄槽位",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.i2d, 0);
        const gPos = toNum(ctx.data?.g2e3ar_pos, 1);
        const heroId = toNum(ctx.data?.h2e3ro_id, 0);
        const hPos = toNum(ctx.data?.h2e3ro_pos, 0);
        const g = st.gears[String(id)];
        const { core } = ensureCore(ctx.player, ctx.config);
        if (!g) return safeReply(protocol, 12530, { c2o3de: 0, m2s3g: "圣物未激活", i2d: id, g2e3ar_pos: gPos, h2e3ro_id: heroId, h2e3ro_pos: hPos, l2i3st: [] });
        if (!findHero(core, heroId)) return safeReply(protocol, 12530, { c2o3de: 0, m2s3g: "英雄不存在", i2d: id, g2e3ar_pos: gPos, h2e3ro_id: heroId, h2e3ro_pos: hPos, l2i3st: [] });
        const slotCfg = Object.values(gearCfg(ctx.config, 6)).find((r) => r && toNum(r.g2e3ar_id, 0) === id && toNum(r.p2o3s, 0) === gPos);
        if (slotCfg && toNum(g.s2t3ar, 0) < toNum(slotCfg.s2t3ar, 0)) {
          return safeReply(protocol, 12530, { c2o3de: 0, m2s3g: "圣物槽位未解锁", i2d: id, g2e3ar_pos: gPos, h2e3ro_id: heroId, h2e3ro_pos: hPos, l2i3st: [] });
        }
        const touched = new Set([String(id)]);
        for (const other of Object.values(st.gears)) {
          const list = Array.isArray(other.h2e3ro_list) ? other.h2e3ro_list : [];
          const next = list.filter((e) => toNum(e.h2e3ro_id, 0) !== heroId);
          if (next.length !== list.length) {
            other.h2e3ro_list = next;
            touched.add(String(other.i2d));
          }
        }
        const list = Array.isArray(g.h2e3ro_list) ? g.h2e3ro_list : (g.h2e3ro_list = []);
        const idx = list.findIndex((e) => toNum(e.p2o3s, 0) === gPos);
        if (idx >= 0) list[idx] = { p2o3s: gPos, h2e3ro_id: heroId };
        else list.push({ p2o3s: gPos, h2e3ro_id: heroId });
        savePlayer(ctx);
        const l2i3st = [...touched].map((gid) => ({
          i2d: toNum(gid, 0),
          h2e3ro_list: st.gears[gid]?.h2e3ro_list || [],
        }));
        return safeReply(protocol, 12530, { c2o3de: 1, m2s3g: "ok", i2d: id, g2e3ar_pos: gPos, h2e3ro_id: heroId, h2e3ro_pos: hPos, l2i3st });
      },
    },
    {
      id: 12531,
      status: "implemented",
      note: "圣物解绑英雄槽位",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.i2d, 0);
        const pos = toNum(ctx.data?.p2o3s, 0);
        const g = st.gears[String(id)];
        if (!g) return safeReply(protocol, 12531, { c2o3de: 0, m2s3g: "圣物未激活", i2d: id, p2o3s: pos });
        const list = g.h2e3ro_list || [];
        const idx = list.findIndex((e) => toNum(e.p2o3s, 0) === pos);
        if (idx < 0) return safeReply(protocol, 12531, { c2o3de: 0, m2s3g: "该槽位未绑定英雄", i2d: id, p2o3s: pos });
        list.splice(idx, 1);
        savePlayer(ctx);
        return safeReply(protocol, 12531, { c2o3de: 1, m2s3g: "ok", i2d: id, p2o3s: pos });
      },
    },
    {
      id: 12534,
      status: "implemented",
      note: "分解圣物碎片获得装备水晶",
      fn: (ctx) => {
        const baseId = toNum(ctx.data?.b2a3se_id, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const rec = gearCfg(ctx.config, 10)?.[String(baseId)];
        if (!rec || num <= 0) return safeReply(protocol, 12534, { c2o3de: 0, m2s3g: "不可分解" });
        if (!spendItems(ctx, [{ id: baseId, num }])) return safeReply(protocol, 12534, { c2o3de: 0, m2s3g: "碎片不足" });
        const gains = parseGoodsStr(rec.r2e3cycle_award).map((g) => ({ id: g.id, num: g.num * num }));
        grantItems(ctx, gains);
        savePlayer(ctx);
        return safeReply(protocol, 12534, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12535,
      status: "implemented",
      note: "装备水晶商店购买圣物碎片",
      fn: (ctx) => {
        const id = toNum(ctx.data?.i2d, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const row = gearCfg(ctx.config, 11)?.[String(id)];
        if (!row || num <= 0) return safeReply(protocol, 12535, { c2o3de: 0, m2s3g: "商品不存在" });
        const costs = parseGoodsStr(row.l2o3ss).map((g) => ({ id: g.id, num: g.num * num }));
        if (!spendItems(ctx, costs)) return safeReply(protocol, 12535, { c2o3de: 0, m2s3g: "装备水晶不足" });
        grantItems(ctx, [{ id: toNum(row.b2a3se_id, 0), num: Math.max(1, toNum(row.n2u3m, 1)) * num }]);
        savePlayer(ctx);
        return safeReply(protocol, 12535, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12538,
      status: "implemented",
      note: "圣物等级重置并返还材料",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const id = toNum(ctx.data?.id, 0);
        const g = st.gears[String(id)];
        if (!g) return safeReply(protocol, 12538, { code: 0, msg: "圣物未激活", id });
        const lev = Math.max(1, toNum(g.l2e3v, 1));
        if (lev <= 1) return safeReply(protocol, 12538, { code: 0, msg: "无需重置", id });
        const color = toNum(gearCfg(ctx.config, 2)?.[String(id)]?.c2o3lor, 4);
        const retRow = gearCfg(ctx.config, 13)?.[String(color * 10000 + lev)];
        const refunds = parseGoodsStr(retRow?.r2e3turn);
        g.l2e3v = 1;
        if (refunds.length > 0) grantItems(ctx, refunds);
        savePlayer(ctx);
        return safeReply(protocol, 12538, { code: 1, msg: "ok", id });
      },
    },
    {
      id: 12539,
      status: "implemented",
      note: "镶嵌/替换圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const uid = toNum(ctx.data?.id, 0);
        const pos = toNum(ctx.data?.pos, 1);
        const otherId = toNum(ctx.data?.other_id, 0);
        const g = st.gears[String(gearId)];
        if (!g) return safeReply(protocol, 12539, { code: 0, msg: "圣物未激活", gear_id: gearId, pos });
        if (toNum(g.s2t3ar, 0) < slotUnlockStar(ctx.config, pos)) {
          return safeReply(protocol, 12539, { code: 0, msg: "魔石槽位未解锁", gear_id: gearId, pos });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        let stone = null;
        if (otherId > 0 && st.gears[String(otherId)]) {
          const ol = st.gears[String(otherId)].stone_list || [];
          const oi = ol.findIndex((s) => toNum(s.id, 0) === uid);
          if (oi >= 0) stone = ol.splice(oi, 1)[0];
        } else {
          const bagIt = findBagItem(core, uid);
          if (bagIt) {
            const def = itemConfig(ctx.config, bagIt.b2a3se_id);
            stone = {
              id: toNum(bagIt.i2d, 0),
              base_id: toNum(bagIt.b2a3se_id, 0),
              star: Math.max(1, toNum(def?.s2t3ar, 1)),
              pos,
              exattr: Array.isArray(bagIt.e2x3attr) && bagIt.e2x3attr.length > 0
                ? bagIt.e2x3attr
                : rollStoneAttrs(ctx.config, st, Math.max(1, toNum(def?.s2t3ar, 1))),
              bind: toNum(bagIt.b2i3nd, 0),
            };
            removeBagItem(core, uid, 1);
          }
        }
        if (!stone) return safeReply(protocol, 12539, { code: 0, msg: "魔石不存在", gear_id: gearId, pos });
        const list = Array.isArray(g.stone_list) ? g.stone_list : (g.stone_list = []);
        const oldIdx = list.findIndex((s) => toNum(s.pos, 0) === pos);
        if (oldIdx >= 0) {
          const old = list.splice(oldIdx, 1)[0];
          returnBagItemWithUid(core, old.id, old.base_id, ctx.config, { exattr: old.exattr, bind: old.bind });
        }
        stone.pos = pos;
        list.push(stone);
        savePlayer(ctx);
        return safeReply(protocol, 12539, {
          code: 1,
          msg: "ok",
          gear_id: gearId,
          pos,
          base_id: stone.base_id,
          star: stone.star,
          id: stone.id,
          exattr: stone.exattr,
          bind: stone.bind,
        });
      },
    },
    {
      id: 12540,
      status: "implemented",
      note: "卸下圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const pos = toNum(ctx.data?.pos, 0);
        const g = st.gears[String(gearId)];
        if (!g) return safeReply(protocol, 12540, { code: 0, msg: "圣物未激活", gear_id: gearId, pos });
        const list = g.stone_list || [];
        const idx = list.findIndex((s) => toNum(s.pos, 0) === pos);
        if (idx < 0) return safeReply(protocol, 12540, { code: 0, msg: "槽位无魔石", gear_id: gearId, pos });
        const { core } = ensureCore(ctx.player, ctx.config);
        const [removed] = list.splice(idx, 1);
        returnBagItemWithUid(core, removed.id, removed.base_id, ctx.config, { exattr: removed.exattr, bind: removed.bind });
        savePlayer(ctx);
        return safeReply(protocol, 12540, { code: 1, msg: "ok", gear_id: gearId, pos });
      },
    },
    {
      id: 12541,
      status: "implemented",
      note: "一键镶嵌圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const g = st.gears[String(gearId)];
        if (!g) return safeReply(protocol, 12541, { code: 0, msg: "圣物未激活", gear_id: gearId, stone_list: [] });
        const { core } = ensureCore(ctx.player, ctx.config);
        const list = Array.isArray(g.stone_list) ? g.stone_list : (g.stone_list = []);
        for (let pos = 1; pos <= 4; pos++) {
          if (toNum(g.s2t3ar, 0) < slotUnlockStar(ctx.config, pos)) continue;
          if (list.some((s) => toNum(s.pos, 0) === pos)) continue;
          const candidates = core.bag.items.filter((it) => {
            const def = itemConfig(ctx.config, it.b2a3se_id);
            return def && toNum(def.c2l3ass, 0) === 30 && toNum(def.s2u3bclass, 0) === pos;
          }).sort((a, b) => toNum(itemConfig(ctx.config, b.b2a3se_id)?.s2t3ar, 0) - toNum(itemConfig(ctx.config, a.b2a3se_id)?.s2t3ar, 0));
          const best = candidates[0];
          if (!best) continue;
          const def = itemConfig(ctx.config, best.b2a3se_id);
          const star = Math.max(1, toNum(def?.s2t3ar, 1));
          const exattr = Array.isArray(best.e2x3attr) && best.e2x3attr.length > 0 ? best.e2x3attr : rollStoneAttrs(ctx.config, st, star);
          const stone = { id: toNum(best.i2d, 0), base_id: toNum(best.b2a3se_id, 0), star, pos, exattr, bind: toNum(best.b2i3nd, 0) };
          removeBagItem(core, best.i2d, 1);
          list.push(stone);
        }
        savePlayer(ctx);
        return safeReply(protocol, 12541, { code: 1, msg: "ok", gear_id: gearId, stone_list: list });
      },
    },
    {
      id: 12542,
      status: "implemented",
      note: "一键卸下圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const g = st.gears[String(gearId)];
        if (!g) return safeReply(protocol, 12542, { code: 0, msg: "圣物未激活", gear_id: gearId });
        const { core } = ensureCore(ctx.player, ctx.config);
        for (const s of g.stone_list || []) {
          returnBagItemWithUid(core, s.id, s.base_id, ctx.config, { exattr: s.exattr, bind: s.bind });
        }
        g.stone_list = [];
        savePlayer(ctx);
        return safeReply(protocol, 12542, { code: 1, msg: "ok", gear_id: gearId });
      },
    },
    {
      id: 12543,
      status: "implemented",
      note: "查询魔石洗练预览",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const uid = toNum(ctx.data?.id, 0);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const sign = toNum(ctx.data?.sign, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        const found = findStone(st, core, uid, gearId);
        if (!found) return safeReply(protocol, 12543, { code: 0, msg: "魔石不存在", id: uid, before_attr: [], after_attr: [], sign });
        const before = stoneAttrsOf(found);
        const pend = st.pendingWash[String(uid)];
        return safeReply(protocol, 12543, {
          code: 1,
          msg: "ok",
          id: uid,
          before_attr: before,
          after_attr: pend ? pend.after_attr : [],
          sign,
        });
      },
    },
    {
      id: 12544,
      status: "implemented",
      note: "洗练圣物魔石（生成待保存词条）",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const uid = toNum(ctx.data?.id, 0);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const star = Math.max(1, toNum(ctx.data?.star, 1));
        const sign = toNum(ctx.data?.sign, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        const found = findStone(st, core, uid, gearId);
        if (!found) return safeReply(protocol, 12544, { code: 0, msg: "魔石不存在", id: uid, attr: [], sign });
        const stoneBase = found.isBag ? toNum(found.stone?.b2a3se_id, 0) : toNum(found.stone?.base_id, 0);
        const stoneDef = stoneBase > 0 ? itemConfig(ctx.config, stoneBase) : null;
        const realStar = Math.max(1, toNum(stoneDef?.s2t3ar ?? found.stone?.star, star));
        const wCfg = stoneCfg(ctx.config, 2)?.[String(realStar)];
        const costs = parseGoodsStr(wCfg?.wash_cost);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12544, { code: 0, msg: "洗练材料不足", id: uid, attr: [], sign });
        }
        const attr = rollStoneAttrs(ctx.config, st, realStar);
        st.pendingWash[String(uid)] = { gear_id: gearId, after_attr: attr, sign };
        savePlayer(ctx);
        return safeReply(protocol, 12544, { code: 1, msg: "ok", id: uid, attr, sign });
      },
    },
    {
      id: 12545,
      status: "implemented",
      note: "保存魔石洗练结果",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const uid = toNum(ctx.data?.id, 0);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const sign = toNum(ctx.data?.sign, 0);
        const pend = st.pendingWash[String(uid)];
        if (!pend) return safeReply(protocol, 12545, { code: 0, msg: "没有待保存的洗练结果", id: uid, attr: [], sign });
        const { core } = ensureCore(ctx.player, ctx.config);
        const found = findStone(st, core, uid, gearId);
        if (!found) return safeReply(protocol, 12545, { code: 0, msg: "魔石不存在", id: uid, attr: [], sign });
        setStoneAttrs(found, pend.after_attr);
        delete st.pendingWash[String(uid)];
        savePlayer(ctx);
        return safeReply(protocol, 12545, { code: 1, msg: "ok", id: uid, attr: pend.after_attr, sign });
      },
    },
    {
      id: 12546,
      status: "implemented",
      note: "合成单个圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const { core } = ensureCore(ctx.player, ctx.config);
        const res = mergeOneStone(ctx, st, core, ctx.data);
        if (!res) return safeReply(protocol, 12546, { code: 0, msg: "合成条件不足", id: 0, base_id: toNum(ctx.data?.base_id, 0), attr_list: [] });
        savePlayer(ctx);
        return safeReply(protocol, 12546, { code: 1, msg: "ok", id: res.id, base_id: res.base_id, attr_list: res.attr_list });
      },
    },
    {
      id: 12547,
      status: "implemented",
      note: "批量合成圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const { core } = ensureCore(ctx.player, ctx.config);
        const list = Array.isArray(ctx.data?.list) ? ctx.data.list : [];
        const created = [];
        for (const entry of list) {
          const res = mergeOneStone(ctx, st, core, entry);
          if (res) created.push({ id: res.id });
        }
        if (created.length === 0) return safeReply(protocol, 12547, { code: 0, msg: "合成条件不足", list: [] });
        savePlayer(ctx);
        return safeReply(protocol, 12547, { code: 1, msg: "ok", list: created });
      },
    },
    {
      id: 12548,
      status: "implemented",
      note: "锁定/解锁圣物魔石",
      fn: (ctx) => {
        const st = ensureGearState(ctx.player);
        const gearId = toNum(ctx.data?.gear_id, 0);
        const uid = toNum(ctx.data?.id, 0);
        const lockType = toNum(ctx.data?.lock_type, 0) ? 2 : 0;
        const { core } = ensureCore(ctx.player, ctx.config);
        const found = findStone(st, core, uid, gearId);
        if (!found) return safeReply(protocol, 12548, { code: 0, msg: "魔石不存在", id: uid, lock_type: lockType, gear_id: gearId, pos: 0 });
        let pos = 0;
        if (found.isBag) found.stone.b2i3nd = lockType;
        else { found.stone.bind = lockType; pos = toNum(found.stone.pos, 0); }
        savePlayer(ctx);
        return safeReply(protocol, 12548, { code: 1, msg: "ok", id: uid, lock_type: lockType, gear_id: gearId, pos });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
