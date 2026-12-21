// Collection / Trammels extension handlers (12900..12903, 12906: 5 C->S).
import {
  getGrowth,
  ensureCore,
  findHero,
  toNum,
  savePlayer,
  readConfig,
  parseGoodsStr,
  parseIntList,
  grantItems,
  spendItems,
  nextRand,
  safeReply,
  registerHandlers,
} from "./growth-ext.js";

const PATH = "systems/core-ext/growth-ext-collection.js";

function colCfg(config, idx) {
  return readConfig(config, "c4o5llection_cfg")?.[String(idx)] || {};
}

function ensureColState(player, config) {
  const st = getGrowth(player, "collection", () => ({
    items: {},
    trammels: {},
    pools: {},
    rng: 77889900,
  }));
  if (!st.items || typeof st.items !== "object") st.items = {};
  if (!st.trammels || typeof st.trammels !== "object") st.trammels = {};
  if (!st.pools || typeof st.pools !== "object") st.pools = {};
  for (const pid of Object.keys(colCfg(config, 5))) {
    if (!st.pools[pid]) {
      st.pools[pid] = { p2o3ol_id: toNum(pid, 101), w2i3sh_id: 0, next_wish_final: 10 };
    }
  }
  return st;
}

function recalcTrammels(st, config, changedColId) {
  const changes = [];
  for (const row of Object.values(colCfg(config, 4))) {
    if (!row) continue;
    const tid = toNum(row.t2r3ammels_id, 0);
    const members = parseIntList(row.c2o3ntent);
    if (!members.includes(changedColId)) continue;
    if (!members.every((cid) => st.items[String(cid)])) continue;
    const minStar = Math.min(...members.map((cid) => toNum(st.items[String(cid)].s2t3ar, 0)));
    const prev = st.trammels[String(tid)];
    if (!prev || toNum(prev.s2t3ar, -1) !== minStar) {
      st.trammels[String(tid)] = {
        i2d: tid,
        s2t3ar: minStar,
        wear: prev?.wear && typeof prev.wear === "object" ? prev.wear : {},
      };
      changes.push({ i2d: tid, s2t3ar: minStar });
    }
  }
  return changes;
}

export function registerCollectionExt(dispatch, { protocol }) {
  const defs = [
    {
      id: 12900,
      status: "implemented",
      note: "藏品与羁绊系统信息",
      fn: (ctx) => {
        const st = ensureColState(ctx.player, ctx.config);
        const { core } = ensureCore(ctx.player, ctx.config);
        const c2o3llection_list = Object.values(st.items).map((it) => ({
          i2d: toNum(it.i2d, 0),
          s2t3ar: toNum(it.s2t3ar, 0),
        }));
        const t2r3ammels_list = Object.values(st.trammels).map((tr) => ({
          i2d: toNum(tr.i2d, 0),
          s2t3ar: toNum(tr.s2t3ar, 0),
          w2e3ar_hero_list: Object.entries(tr.wear || {}).map(([pos, hid]) => ({
            p2o3s: toNum(pos, 0),
            h2e3ro_id: toNum(hid, 0),
          })),
        }));
        const p2o3ol_list = Object.values(st.pools).map((p) => ({
          p2o3ol_id: toNum(p.p2o3ol_id, 101),
          w2i3sh_id: toNum(p.w2i3sh_id, 0),
          n2e3xt_wish_final: toNum(p.next_wish_final, 10),
        }));
        return safeReply(protocol, 12900, {
          a2c3c_recharge: toNum(core.charge, 0),
          c2o3llection_list,
          t2r3ammels_list,
          p2o3ol_list,
        });
      },
    },
    {
      id: 12901,
      status: "implemented",
      note: "激活/升星藏品并刷新羁绊星级",
      fn: (ctx) => {
        const st = ensureColState(ctx.player, ctx.config);
        const id = toNum(ctx.data?.i2d, 0);
        const tbl = colCfg(ctx.config, 2)?.[String(id)];
        if (!tbl) return safeReply(protocol, 12901, { c2o3de: 0, m2s3g: "藏品不存在", i2d: id, s2t3ar: 0, t2r3ammels_change_list: [] });
        const cur = st.items[String(id)];
        const targetStar = cur ? toNum(cur.s2t3ar, 0) + 1 : 0;
        const row = tbl[String(targetStar)];
        if (!row) return safeReply(protocol, 12901, { c2o3de: 0, m2s3g: "已达最高星级", i2d: id, s2t3ar: cur?.s2t3ar || 0, t2r3ammels_change_list: [] });
        const cfgCosts = parseGoodsStr(row.l2o3ss);
        const reqItems = cfgCosts.length > 0
          ? cfgCosts
          : (Array.isArray(ctx.data?.i2t3em_list)
            ? ctx.data.i2t3em_list.map((x) => ({ id: toNum(x?.i2t3em_id, 0), num: toNum(x?.n2u3m, 0) })).filter((x) => x.id > 0 && x.num > 0)
            : []);
        if (reqItems.length > 0 && !spendItems(ctx, reqItems)) {
          return safeReply(protocol, 12901, { c2o3de: 0, m2s3g: "藏品碎片不足", i2d: id, s2t3ar: cur?.s2t3ar || 0, t2r3ammels_change_list: [] });
        }
        st.items[String(id)] = { i2d: id, s2t3ar: targetStar };
        const t2r3ammels_change_list = recalcTrammels(st, ctx.config, id);
        savePlayer(ctx);
        return safeReply(protocol, 12901, { c2o3de: 1, m2s3g: "ok", i2d: id, s2t3ar: targetStar, t2r3ammels_change_list });
      },
    },
    {
      id: 12902,
      status: "implemented",
      note: "藏品祈愿抽取（含心愿保底）",
      fn: (ctx) => {
        const st = ensureColState(ctx.player, ctx.config);
        const poolId = toNum(ctx.data?.p2o3ol_id, 101);
        const num = toNum(ctx.data?.n2u3m, 1);
        const poolCfg = colCfg(ctx.config, 5)?.[String(poolId)];
        if (!poolCfg || (num !== 1 && num !== 10)) {
          return safeReply(protocol, 12902, { c2o3de: 0, m2s3g: "参数无效", p2o3ol_id: poolId, n2e3xt_wish_final: 10, i2t3em_list: [] });
        }
        const p = st.pools[String(poolId)] || (st.pools[String(poolId)] = { p2o3ol_id: poolId, w2i3sh_id: 0, next_wish_final: 10 });
        const costs = parseGoodsStr(num === 10 ? poolCfg.m2o3re_loss : poolCfg.g2o3ld_loss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12902, { c2o3de: 0, m2s3g: "抽取消耗不足", p2o3ol_id: poolId, n2e3xt_wish_final: p.next_wish_final, i2t3em_list: [] });
        }
        const poolEntries = Object.values(colCfg(ctx.config, 6)).filter((r) => r && toNum(r.p2o3ol_id, 0) === poolId);
        const gains = [];
        for (let i = 0; i < num; i++) {
          p.next_wish_final = toNum(p.next_wish_final, 10) - 1;
          let picked;
          if (p.next_wish_final <= 0 && toNum(p.w2i3sh_id, 0) > 0) {
            picked = colCfg(ctx.config, 6)?.[String(p.w2i3sh_id)] || poolEntries[0];
            p.next_wish_final = 10;
          } else {
            if (p.next_wish_final <= 0) p.next_wish_final = 10;
            picked = poolEntries[Math.floor(nextRand(st) * poolEntries.length)];
          }
          if (picked?.g2a3in) gains.push(...parseGoodsStr(picked.g2a3in));
        }
        if (gains.length > 0) grantItems(ctx, gains);
        savePlayer(ctx);
        return safeReply(protocol, 12902, {
          c2o3de: 1,
          m2s3g: "ok",
          p2o3ol_id: poolId,
          n2e3xt_wish_final: p.next_wish_final,
          i2t3em_list: gains.map((g) => ({ i2t3em_id: g.id, n2u3m: g.num })),
        });
      },
    },
    {
      id: 12903,
      status: "implemented",
      note: "藏品羁绊穿戴/卸下英雄",
      fn: (ctx) => {
        const st = ensureColState(ctx.player, ctx.config);
        const id = toNum(ctx.data?.i2d, 0);
        const pos = toNum(ctx.data?.p2o3s, 1);
        const heroId = toNum(ctx.data?.h2e3ro_id, 0);
        const doType = toNum(ctx.data?.d2o3_type, 1);
        const tr = st.trammels[String(id)];
        if (!tr) return safeReply(protocol, 12903, { c2o3de: 0, m2s3g: "羁绊未激活", i2d: id, p2o3s: pos, h2e3ro_id: heroId, d2o3_type: doType });
        if (doType === 1) {
          const { core } = ensureCore(ctx.player, ctx.config);
          if (!findHero(core, heroId)) {
            return safeReply(protocol, 12903, { c2o3de: 0, m2s3g: "英雄不存在", i2d: id, p2o3s: pos, h2e3ro_id: heroId, d2o3_type: doType });
          }
          if (!tr.wear || typeof tr.wear !== "object") tr.wear = {};
          tr.wear[String(pos)] = heroId;
        } else if (tr.wear) {
          delete tr.wear[String(pos)];
        }
        savePlayer(ctx);
        return safeReply(protocol, 12903, { c2o3de: 1, m2s3g: "ok", i2d: id, p2o3s: pos, h2e3ro_id: heroId, d2o3_type: doType });
      },
    },
    {
      id: 12906,
      status: "implemented",
      note: "设置藏品祈愿心愿ID",
      fn: (ctx) => {
        const st = ensureColState(ctx.player, ctx.config);
        const poolId = toNum(ctx.data?.p2o3ol_id, 101);
        const wishId = toNum(ctx.data?.w2i3sh_id, 0);
        const poolCfg = colCfg(ctx.config, 5)?.[String(poolId)];
        if (!poolCfg) return safeReply(protocol, 12906, { c2o3de: 0, m2s3g: "奖池不存在", p2o3ol_id: poolId, w2i3sh_id: wishId });
        const allowed = parseIntList(poolCfg.w2i3sh_pool);
        if (!allowed.includes(wishId)) {
          return safeReply(protocol, 12906, { c2o3de: 0, m2s3g: "心愿藏品不在奖池内", p2o3ol_id: poolId, w2i3sh_id: wishId });
        }
        const p = st.pools[String(poolId)] || (st.pools[String(poolId)] = { p2o3ol_id: poolId, w2i3sh_id: 0, next_wish_final: 10 });
        p.w2i3sh_id = wishId;
        savePlayer(ctx);
        return safeReply(protocol, 12906, { c2o3de: 1, m2s3g: "ok", p2o3ol_id: poolId, w2i3sh_id: wishId });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
