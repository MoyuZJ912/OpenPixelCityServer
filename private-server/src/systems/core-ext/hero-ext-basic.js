// Hero Ext (Basic): codex, star-up, rebirth/resolve/return, lock, expand grid,
// fashion, SL skills, equip comb/synthesis, formation plans, stage-up & legacy hero ops.
import {
  HERO_EXT_PATH,
  ensureHeroExt,
  syncCodex,
  savePlayerState,
  findHero,
  isHeroDeployed,
  heroDeployedFields,
  heroBaseDef,
  heroMaxStar,
  getHeroConst,
  parseGain,
  parseBracketGoods,
  grantRewards,
  consumeRewards,
  canAfford,
  mergeRewards,
  toItemGainView,
  recalcHeroFc,
  pushHeroUpdate,
  heroLevelReturnRewards,
  heroStageReturnRewards,
  heroFreeResetRemaining,
  heroView,
  readConfig,
  bagCount,
  findBagItem,
  removeBagItem,
  addBagItem,
  itemConfig,
  itemClass,
  toInt,
  toStr,
  nowSec,
  replyFor,
} from "./hero-ext-common.js";
import { recordProgressionEvent } from "../progression.js";
import { playerInfo } from "../core/player.js";

function findStarCfgRow(config, realm, nextStar) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["4"];
  if (!tbl) return null;
  for (const row of Object.values(tbl)) {
    if (row && toInt(row.r2e3alm, 0) === toInt(realm, 0) && toInt(row.s2t3ar, 0) === toInt(nextStar, 0)) {
      return row;
    }
  }
  return null;
}

function findReturnRow(config, initStar, curStar, realm) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["10"];
  if (!tbl) return null;
  let fallback = null;
  for (const row of Object.values(tbl)) {
    if (!row) continue;
    if (toInt(row.i2n3it_star, 0) === initStar && toInt(row.c2u3r_star, 0) === curStar) {
      if (toInt(row.r2e3alm, 0) === realm) return row;
      if (!fallback) fallback = row;
    }
  }
  return fallback;
}

function findFashionRow(config, fashionId, star) {
  const tbl = readConfig(config, "h4e5ro_fashion_cfg")?.["1"];
  if (!tbl) return null;
  for (const row of Object.values(tbl)) {
    if (row && toInt(row.f2a3shion_id, 0) === fashionId && toInt(row.s2t3ar, -1) === star) {
      return row;
    }
  }
  return null;
}

function findFashionBaseRows(config, fashionId) {
  const tbl = readConfig(config, "h4e5ro_fashion_cfg")?.["1"];
  if (!tbl) return [];
  return Object.values(tbl).filter((r) => r && toInt(r.f2a3shion_id, 0) === fashionId);
}

function findCombRowById(config, combId) {
  const tbl = readConfig(config, "c4o5mb_cfg")?.["3"];
  if (!tbl) return null;
  const direct = tbl[String(combId)];
  if (direct) return direct;
  for (const row of Object.values(tbl)) {
    if (row && (toInt(row.i2d, 0) === combId || toInt(row.c2o3mb_id, 0) === combId)) return row;
  }
  return null;
}

function planListView(ext) {
  return Object.values(ext.plans || {})
    .sort((a, b) => toInt(a.n2u3m, 0) - toInt(b.n2u3m, 0))
    .map((p) => ({
      n2u3m: toInt(p.n2u3m, 0),
      n2a3me: toStr(p.n2a3me, `方案${p.n2u3m}`),
      t2y3pe: toInt(p.t2y3pe, 0),
      p2o3s_list: Array.isArray(p.p2o3s_list) ? p.p2o3s_list : [],
      i2s3_change: toInt(p.i2s3_change, 0),
      b2e3ast_list: Array.isArray(p.b2e3ast_list) ? p.b2e3ast_list : [],
    }));
}

function getEmakiRuleRow(config, baseId, nextStar) {
  const emaki2 = readConfig(config, "h4e5ro_emaki_cfg")?.["2"] || {};
  const emaki3 = readConfig(config, "h4e5ro_emaki_cfg")?.["3"] || {};
  const cfg = emaki2[String(baseId)] || Object.values(emaki2).find((r) => r && toInt(r.h2e3ro_base_id, 0) === baseId);
  if (!cfg) return null;
  const rule = toInt(cfg.r2u3le, 0);
  const row = Object.values(emaki3).find((r) => r && toInt(r.r2u3le, 0) === rule && toInt(r.s2t3ar, 0) === nextStar);
  return { cfg, row };
}

function equipStarValue(config, ext) {
  return toInt(ext.equipComb?.starValue, 0);
}

function buildCombPlan(core, config, pos) {
  const tbl = readConfig(config, "c4o5mb_cfg")?.["3"] || {};
  const rows = Object.values(tbl)
    .filter((r) => r && toInt(r.b2a3se_id, 0) > 0 && toInt(r.n2u3m, 0) > 0)
    .sort((a, b) => toInt(a.b2a3se_id, 0) - toInt(b.b2a3se_id, 0));
  const sim = new Map();
  for (const it of core.bag.items || []) {
    const id = toInt(it.b2a3se_id, 0);
    if (id > 0) sim.set(id, (sim.get(id) || 0) + toInt(it.n2u3m, 0));
  }
  const planned = [];
  let costCoin = 0;
  for (const r of rows) {
    const baseId = toInt(r.b2a3se_id, 0);
    const outId = toInt(r.c2o3mb_id, 0);
    if (pos > 0) {
      const def = itemConfig(config, outId);
      const sub = def ? toInt(def.s2u3bclass, 0) : 0;
      if (sub > 0 && sub !== pos) continue;
    }
    const need = toInt(r.n2u3m, 1);
    const have = sim.get(baseId) || 0;
    const times = Math.floor(have / need);
    if (times <= 0) continue;
    const coinUnit = toInt(r.c2o3in, 0);
    const coinHave = toInt(core.currency.c2o3in, 0) - costCoin;
    const affordable = coinUnit > 0 ? Math.min(times, Math.floor(Math.max(0, coinHave) / coinUnit)) : times;
    if (affordable <= 0) continue;
    sim.set(baseId, have - affordable * need);
    sim.set(outId, (sim.get(outId) || 0) + affordable);
    costCoin += affordable * coinUnit;
    planned.push({ id: toInt(r.i2d, 0), baseId, outId, times: affordable, need, coinUnit });
  }
  return { planned, costCoin };
}

function handle12004(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "英雄不存在" });

  const curStar = toInt(hero.s2t3ar, 1);
  const maxStar = heroMaxStar(hero, ctx.config);
  if (curStar >= maxStar) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "已达最高星级", s2t3ar: curStar });

  const costHeroIds = (Array.isArray(ctx.data.c2o3st_ids) ? ctx.data.c2o3st_ids : [])
    .map((x) => toInt(x?.c2o3st_id, 0))
    .filter((id) => id > 0);
  const uniqueIds = new Set(costHeroIds);
  if (uniqueIds.size !== costHeroIds.length) {
    return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "重复的材料英雄" });
  }
  const fodder = [];
  for (const cid of costHeroIds) {
    if (cid === toInt(hero.i2d, 0)) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "不能消耗自身" });
    const fh = findHero(core, cid);
    if (!fh) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "材料英雄不存在" });
    if (toInt(fh.l2o3ck, 0) === 1) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "材料英雄已锁定" });
    if (isHeroDeployed(ext, cid)) return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "材料英雄已上阵" });
    fodder.push(fh);
  }

  const reqItemCosts = (Array.isArray(ctx.data.i2t3em_cost) ? ctx.data.i2t3em_cost : [])
    .map((x) => ({ id: toInt(x?.b2a3se_id, 0), num: toInt(x?.n2u3m, 0) }))
    .filter((x) => x.id > 0 && x.num > 0);
  const starRow = findStarCfgRow(ctx.config, hero.r2e3alm, curStar + 1);
  const cfgCosts = starRow && starRow.c2o3st ? parseGain(String(starRow.c2o3st)) : [];
  const totalCosts = mergeRewards(reqItemCosts, cfgCosts);
  if (totalCosts.length && !canAfford(core, totalCosts)) {
    return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "升星材料不足", s2t3ar: curStar });
  }
  if (totalCosts.length && !consumeRewards(core, totalCosts, ctx.config)) {
    return replyFor(ctx, 12004, { c2o3de: 0, m2s3g: "扣除材料失败", s2t3ar: curStar });
  }

  let refund = [];
  const deletedList = [];
  for (const fh of fodder) {
    for (const eq of fh.e2q3uip_list || []) {
      const bid = toInt(eq?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(eq.e2x3attr) ? eq.e2x3attr : [] });
    }
    for (const rn of fh.r2u3ne_list || []) {
      const bid = toInt(rn?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(rn.e2x3attr) ? rn.e2x3attr : [] });
    }
    refund = mergeRewards(
      refund,
      heroLevelReturnRewards(ctx.config, fh.l2e3vel),
      heroStageReturnRewards(ctx.config, fh.c2a3reer, fh.s2t3age),
    );
    deletedList.push(heroView(fh, ctx.config));
    const idx = core.heroes.list.indexOf(fh);
    if (idx >= 0) core.heroes.list.splice(idx, 1);
  }
  if (refund.length) grantRewards(core, refund, ctx.config);

  hero.s2t3ar = curStar + 1;
  recalcHeroFc(hero, ctx.config);
  syncCodex(core, ext);
  savePlayerState(ctx);
  if (deletedList.length && typeof ctx.send === "function") {
    try { ctx.send(12002, { f2l3ag: 0, l2i3st: deletedList }); } catch { /* ignore */ }
  }
  pushHeroUpdate(ctx, hero, 2);

  return replyFor(ctx, 12004, {
    c2o3de: 1,
    m2s3g: "升星成功",
    s2t3ar: hero.s2t3ar,
    t2y3pe: toInt(ctx.data.t2y3pe, 1),
    i2t3em_gain: toItemGainView(refund),
    h2e3ro_ids: [{ h2e3ro_id: toInt(hero.i2d, 0) }],
  });
}

function handle12005(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12005, { i2d3s: [] });
  syncCodex(s.core, s.ext);
  savePlayerState(ctx);
  const list = Object.values(s.ext.codex).map((c) => ({
    b2a3se_id: toInt(c.b2a3se_id, 0),
    i2s3_award: toInt(c.i2s3_award, 0),
    m2a3x_star: toInt(c.m2a3x_star, 1),
  }));
  return replyFor(ctx, 12005, { i2d3s: list });
}

function handle12008(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12008, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12008, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  if (toInt(hero.l2e3vel, 1) <= 1 && toInt(hero.s2t3age, 0) <= 0) {
    return replyFor(ctx, 12008, {
      c2o3de: 0,
      m2s3g: "英雄无需重生",
      i2d: toInt(hero.i2d, 0),
      f2r3ee_time: heroFreeResetRemaining(ctx.config, ext),
    });
  }
  const freeLeft = heroFreeResetRemaining(ctx.config, ext);
  if (freeLeft <= 0) {
    const costGold = toInt(getHeroConst(ctx.config, "reset_cost_gold", 30), 30);
    if (costGold > 0 && !consumeRewards(core, [{ id: 1, num: costGold }], ctx.config)) {
      return replyFor(ctx, 12008, {
        c2o3de: 0,
        m2s3g: "钻石不足",
        i2d: toInt(hero.i2d, 0),
        f2r3ee_time: 0,
      });
    }
  } else {
    ext.reset.used = toInt(ext.reset.used, 0) + 1;
  }

  const refund = mergeRewards(
    heroLevelReturnRewards(ctx.config, hero.l2e3vel),
    heroStageReturnRewards(ctx.config, hero.c2a3reer, hero.s2t3age),
  );
  if (refund.length) grantRewards(core, refund, ctx.config);

  hero.l2e3vel = 1;
  hero.s2t3age = 0;
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);

  return replyFor(ctx, 12008, {
    c2o3de: 1,
    m2s3g: "重生成功",
    i2d: toInt(hero.i2d, 0),
    f2r3ee_time: heroFreeResetRemaining(ctx.config, ext),
  });
}

function handle12009(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12009, { c2o3de: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12009, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  const lock = toInt(ctx.data.l2o3ck, 0) ? 1 : 0;
  hero.l2o3ck = lock;
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12009, {
    c2o3de: 1,
    m2s3g: lock ? "锁定成功" : "解锁成功",
    i2d: toInt(hero.i2d, 0),
    l2o3ck: lock,
  });
}

function handle12010(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12010, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const tbl = readConfig(ctx.config, "h4e5ro_cfg")?.["6"] || {};
  const nextIdx = toInt(ext.gridExpands, 0) + 1;
  const row = tbl[String(nextIdx)];
  if (!row) {
    return replyFor(ctx, 12010, {
      c2o3de: 0,
      m2s3g: "英雄背包已达上限",
      a2d3d_count: 0,
      g2i3rd_count: toInt(ext.heroGridCount, 300),
    });
  }
  const cost = parseGain(String(row.c2o3st_gold || ""));
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12010, {
      c2o3de: 0,
      m2s3g: "星钻不足",
      a2d3d_count: 0,
      g2i3rd_count: toInt(ext.heroGridCount, 300),
    });
  }
  const addNum = Math.max(1, toInt(row.a2d3d_grid_num, 10));
  ext.gridExpands = nextIdx;
  ext.heroGridCount = toInt(ext.heroGridCount, 300) + addNum;
  savePlayerState(ctx);
  return replyFor(ctx, 12010, {
    c2o3de: 1,
    m2s3g: "扩容成功",
    a2d3d_count: addNum,
    g2i3rd_count: ext.heroGridCount,
  });
}

function handle12013(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const raw = Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s : [];
  const ids = [...new Set(raw.map((r) => toInt(r?.i2d, 0)).filter((x) => x > 0))];
  if (!ids.length) return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "未选择英雄" });
  if (core.heroes.list.length - ids.length < 1) {
    return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "至少保留一名英雄" });
  }
  const targets = [];
  for (const id of ids) {
    const h = findHero(core, id);
    if (!h) return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "英雄不存在" });
    if (toInt(h.l2o3ck, 0) === 1) return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "已锁定英雄不可遣散" });
    if (isHeroDeployed(ext, id)) return replyFor(ctx, 12013, { c2o3de: 0, m2s3g: "上阵英雄不可遣散" });
    targets.push(h);
  }
  let gain = [];
  const deletedList = [];
  for (const h of targets) {
    for (const eq of h.e2q3uip_list || []) {
      const bid = toInt(eq?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(eq.e2x3attr) ? eq.e2x3attr : [] });
    }
    for (const rn of h.r2u3ne_list || []) {
      const bid = toInt(rn?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(rn.e2x3attr) ? rn.e2x3attr : [] });
    }
    const def = heroBaseDef(ctx.config, h.b2a3se_id) || {};
    const initStar = toInt(def.s2t3ar_first, toInt(h.s2t3ar, 1));
    const retRow = findReturnRow(ctx.config, initStar, toInt(h.s2t3ar, 1), toInt(h.r2e3alm, 1));
    const resolveRw = retRow && retRow.r2e3solve ? parseGain(String(retRow.r2e3solve)) : [{ id: 3, num: 500 }, { id: 6, num: 10 }];
    gain = mergeRewards(
      gain,
      resolveRw,
      heroLevelReturnRewards(ctx.config, h.l2e3vel),
      heroStageReturnRewards(ctx.config, h.c2a3reer, h.s2t3age),
    );
    deletedList.push(heroView(h, ctx.config));
    const idx = core.heroes.list.indexOf(h);
    if (idx >= 0) core.heroes.list.splice(idx, 1);
  }
  if (gain.length) grantRewards(core, gain, ctx.config);
  savePlayerState(ctx);
  if (deletedList.length && typeof ctx.send === "function") {
    try { ctx.send(12002, { f2l3ag: 0, l2i3st: deletedList }); } catch { /* ignore */ }
  }
  return replyFor(ctx, 12013, { c2o3de: 1, m2s3g: "遣散成功" });
}

function handle12014(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  if (toInt(hero.l2o3ck, 0) === 1) return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "已锁定英雄不可回退", i2d: toInt(hero.i2d, 0) });
  if (isHeroDeployed(ext, hero.i2d)) return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "上阵英雄不可回退", i2d: toInt(hero.i2d, 0) });

  const minStar = toInt(getHeroConst(ctx.config, "back_need_star", 5), 5);
  const def = heroBaseDef(ctx.config, hero.b2a3se_id) || {};
  const initStar = toInt(def.s2t3ar_first, 1);
  const curStar = toInt(hero.s2t3ar, 1);
  if (curStar < minStar || curStar <= initStar) {
    return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "星级不满足回退条件", i2d: toInt(hero.i2d, 0), b2a3ck_count: toInt(ext.backCount, 0) });
  }
  const retRow = findReturnRow(ctx.config, initStar, curStar, toInt(hero.r2e3alm, 1));
  if (toInt(ext.backFreeTime, 0) > 0) {
    ext.backFreeTime = toInt(ext.backFreeTime, 0) - 1;
  } else {
    const cost = retRow && retRow.c2o3st ? parseGain(String(retRow.c2o3st)) : [];
    if (cost.length && !consumeRewards(core, cost, ctx.config)) {
      return replyFor(ctx, 12014, { c2o3de: 0, m2s3g: "回退道具不足", i2d: toInt(hero.i2d, 0), b2a3ck_count: toInt(ext.backCount, 0) });
    }
  }
  const refund = mergeRewards(
    retRow && retRow.r2e3turn ? parseGain(String(retRow.r2e3turn)) : [],
    heroLevelReturnRewards(ctx.config, hero.l2e3vel),
    heroStageReturnRewards(ctx.config, hero.c2a3reer, hero.s2t3age),
  );
  if (refund.length) grantRewards(core, refund, ctx.config);

  hero.s2t3ar = initStar;
  hero.l2e3vel = 1;
  hero.s2t3age = 0;
  recalcHeroFc(hero, ctx.config);
  ext.backCount = toInt(ext.backCount, 0) + 1;
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);

  return replyFor(ctx, 12014, {
    c2o3de: 1,
    m2s3g: "回退成功",
    i2t3em_gain: toItemGainView(refund),
    i2d: toInt(hero.i2d, 0),
    b2a3ck_count: ext.backCount,
  });
}

function handle12017(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12017, { a2u3to_resolve: 0, f2r3ee_time: 0 });
  return replyFor(ctx, 12017, {
    a2u3to_resolve: toInt(s.ext.autoResolve, 0) ? 1 : 0,
    f2r3ee_time: heroFreeResetRemaining(ctx.config, s.ext),
  });
}

function handle12018(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12018, { a2u3to_resolve: 0, c2o3de: 0, m2s3g: "未进入角色" });
  const flag = toInt(ctx.data.a2u3to_resolve, 0) ? 1 : 0;
  s.ext.autoResolve = flag;
  savePlayerState(ctx);
  return replyFor(ctx, 12018, { a2u3to_resolve: flag, c2o3de: 1, m2s3g: "设置成功" });
}

function handle12019(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12019, { h2e3ro_base_id: 0, f2a3shion_list: [] });
  const baseId = toInt(ctx.data.h2e3ro_base_id, 0);
  const owned = s.ext.fashions[String(baseId)] || {};
  const list = Object.entries(owned).map(([fid, st]) => ({
    f2a3shion_id: toInt(fid, 0),
    s2t3ar: toInt(st, 0),
  }));
  return replyFor(ctx, 12019, { h2e3ro_base_id: baseId, f2a3shion_list: list });
}

function handle12020(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12020, { r2e3s: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.h2e3ro_id);
  if (!hero) return replyFor(ctx, 12020, { r2e3s: 0, m2s3g: "英雄不存在", h2e3ro_id: toInt(ctx.data.h2e3ro_id, 0) });
  const fashionId = toInt(ctx.data.f2a3shion_id, 0);
  if (fashionId > 0) {
    const owned = s.ext.fashions[String(hero.b2a3se_id)] || {};
    if (toInt(owned[String(fashionId)], 0) < 1) {
      return replyFor(ctx, 12020, { r2e3s: 0, m2s3g: "尚未激活该时装", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
    }
  }
  for (const h of s.core.heroes.list) {
    if (toInt(h.b2a3se_id, 0) === toInt(hero.b2a3se_id, 0)) h.f2a3shion_id = fashionId;
  }
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12020, { r2e3s: 1, m2s3g: fashionId ? "穿戴成功" : "卸下成功", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
}

function handle12021(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.h2e3ro_id);
  const fashionId = toInt(ctx.data.f2a3shion_id, 0);
  if (!hero) return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "英雄不存在", f2a3shion_id: fashionId });
  const rows = findFashionBaseRows(ctx.config, fashionId);
  if (!rows.length) return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "时装配置不存在", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
  if (toInt(rows[0].h2e3ro_id, 0) !== toInt(hero.b2a3se_id, 0)) {
    return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "时装与英雄不匹配", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
  }
  const baseKey = String(hero.b2a3se_id);
  if (!s.ext.fashions[baseKey]) s.ext.fashions[baseKey] = {};
  const curStar = toInt(s.ext.fashions[baseKey][String(fashionId)], 0);
  const nextRow = curStar === 0
    ? (findFashionRow(ctx.config, fashionId, 0) || findFashionRow(ctx.config, fashionId, 1))
    : findFashionRow(ctx.config, fashionId, curStar + 1);
  if (!nextRow) {
    return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "时装已满星", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
  }
  const costItemId = toInt(nextRow.i2t3em_id, 0);
  if (costItemId > 0 && !consumeRewards(s.core, [{ id: costItemId, num: 1 }], ctx.config)) {
    return replyFor(ctx, 12021, { r2e3s: 0, m2s3g: "时装道具不足", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
  }
  s.ext.fashions[baseKey][String(fashionId)] = curStar + 1;
  if (curStar === 0) hero.f2a3shion_id = fashionId;
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  return replyFor(ctx, 12021, { r2e3s: 1, m2s3g: curStar === 0 ? "激活成功" : "升星成功", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
}

function handle12022(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12022, { r2e3s: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.h2e3ro_id);
  const fashionId = toInt(ctx.data.f2a3shion_id, 0);
  if (!hero) return replyFor(ctx, 12022, { r2e3s: 0, m2s3g: "英雄不存在", f2a3shion_id: fashionId });
  if (fashionId > 0 && !findFashionBaseRows(ctx.config, fashionId).length) {
    return replyFor(ctx, 12022, { r2e3s: 0, m2s3g: "时装不存在", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
  }
  return replyFor(ctx, 12022, { r2e3s: 1, m2s3g: "ok", h2e3ro_id: toInt(hero.i2d, 0), f2a3shion_id: fashionId });
}

function handle12023(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12023, { base_id: 0, list: [], star: 0 });
  const baseId = toInt(ctx.data.base_id, 0);
  const star = toInt(s.ext.codex[String(baseId)]?.m2a3x_star, 0);
  const sl2 = readConfig(ctx.config, "hero_sl_skill_cfg")?.["2"] || {};
  const list = Object.values(sl2).map((r) => ({ id: toInt(r.i2d, 0), lev: star > 0 ? 1 : 0 }));
  return replyFor(ctx, 12023, { base_id: baseId, list, star });
}

function handle12027(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12027, { r2e3s: 0, m2s3g: "未进入角色" });
  return replyFor(ctx, 12027, {
    r2e3s: 1,
    m2s3g: "ok",
    l2e3v: toInt(s.ext.equipComb.lev, 0),
    s2t3ar_value: equipStarValue(ctx.config, s.ext),
  });
}

function handle12028(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12028, { r2e3s: 0, m2s3g: "未进入角色", l2i3st: [] });
  const list = Object.values(s.ext.codex).map((c) => ({
    b2a3se_id: toInt(c.b2a3se_id, 0),
    s2t3ar: toInt(c.m2a3x_star, 1),
    v2a3lue: toInt(c.m2a3x_star, 1),
  }));
  return replyFor(ctx, 12028, { r2e3s: 1, m2s3g: "ok", l2i3st: list });
}

function handle12029(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12029, { r2e3s: 0, m2s3g: "未进入角色" });
  s.ext.equipComb.lev = toInt(s.ext.equipComb.lev, 0) + 1;
  s.ext.equipComb.starValue = toInt(s.ext.equipComb.starValue, 0) + 1;
  savePlayerState(ctx);
  return replyFor(ctx, 12029, {
    r2e3s: 1,
    m2s3g: "ok",
    l2e3v: s.ext.equipComb.lev,
    s2t3ar_value: s.ext.equipComb.starValue,
  });
}

function handle12030(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12030, { l2i3st: [] });
  const list = Object.values(s.ext.codex).map((c) => ({
    b2a3se_id: toInt(c.b2a3se_id, 0),
    s2t3ar: toInt(c.m2a3x_star, 1),
  }));
  return replyFor(ctx, 12030, { l2i3st: list });
}

function handle12034(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12034, { r2e3s: 0, m2s3g: "未进入角色" });
  const uid = toInt(ctx.data.i2t3em_id, 0);
  const lock = toInt(ctx.data.i2s3_lock, 0) ? 1 : 0;
  if (!findBagItem(s.core, uid)) {
    return replyFor(ctx, 12034, { i2t3em_id: uid, i2s3_lock: 0, r2e3s: 0, m2s3g: "装备不存在" });
  }
  s.ext.equipComb.locked[String(uid)] = lock;
  savePlayerState(ctx);
  return replyFor(ctx, 12034, { i2t3em_id: uid, i2s3_lock: lock, r2e3s: 1, m2s3g: lock ? "锁定成功" : "解锁成功" });
}

function handle12035(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12035, { r2e3s: 0, m2s3g: "未进入角色" });
  const uid = toInt(ctx.data.i2t3em_id, 0);
  const item = findBagItem(s.core, uid);
  if (!item) return replyFor(ctx, 12035, { i2t3em_id: uid, r2e3s: 0, m2s3g: "装备不存在" });
  if (toInt(s.ext.equipComb.locked[String(uid)], 0) === 1 || toInt(s.ext.lordEquips.locked[String(uid)], 0) === 1) {
    return replyFor(ctx, 12035, { i2t3em_id: uid, r2e3s: 0, m2s3g: "装备已锁定" });
  }
  const baseId = toInt(item.b2a3se_id, 0);
  const def = itemConfig(ctx.config, baseId);
  const cls = itemClass(ctx.config, baseId);
  if (![5, 33, 34].includes(cls)) return replyFor(ctx, 12035, { i2t3em_id: uid, r2e3s: 0, m2s3g: "非装备道具" });
  const cfg8 = readConfig(ctx.config, "h4e5ro_equip_cfg")?.["8"] || {};
  const row = Object.values(cfg8).find((r) => r && toInt(r.p2o3s, 0) === toInt(def?.s2u3bclass, 0) && toInt(r.c2o3lor, 0) === toInt(def?.c2o3lor, 0) && toInt(r.s2t3ar, 0) === toInt(def?.s2t3ar, 0));
  const gain = row && row.g2a3in ? parseGain(String(row.g2a3in)) : [{ id: 20110201, num: 1 }];
  removeBagItem(s.core, uid, 1);
  grantRewards(s.core, gain, ctx.config);
  delete s.ext.equipComb.locked[String(uid)];
  delete s.ext.lordEquips.locked[String(uid)];
  savePlayerState(ctx);
  return replyFor(ctx, 12035, { i2t3em_id: uid, r2e3s: 1, m2s3g: "分解成功" });
}

function handle12036(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12036, { r2e3s: 0, m2s3g: "未进入角色" });
  const pos = toInt(ctx.data.p2o3s, 0);
  const { planned, costCoin } = buildCombPlan(s.core, ctx.config, pos);
  if (!planned.length) {
    return replyFor(ctx, 12036, { p2o3s: pos, r2e3s: 0, m2s3g: "无可合成装备" });
  }
  if (costCoin > 0 && !consumeRewards(s.core, [{ id: 2, num: costCoin }], ctx.config)) {
    return replyFor(ctx, 12036, { p2o3s: pos, r2e3s: 0, m2s3g: "金币不足" });
  }
  for (const step of planned) {
    consumeRewards(s.core, [{ id: step.baseId, num: step.need * step.times }], ctx.config);
    addBagItem(s.core, step.outId, step.times, ctx.config, { allowOverflow: true });
  }
  savePlayerState(ctx);
  return replyFor(ctx, 12036, { p2o3s: pos, r2e3s: 1, m2s3g: "合成成功" });
}

function handle12037(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12037, { l2i3st: [], c2o3st_coin: 0 });
  const pos = toInt(ctx.data.p2o3s, 0);
  const { planned, costCoin } = buildCombPlan(s.core, ctx.config, pos);
  const outMap = new Map();
  for (const step of planned) {
    outMap.set(step.outId, (outMap.get(step.outId) || 0) + step.times);
  }
  const list = [...outMap.entries()].map(([baseId, count]) => ({ b2a3se_id: baseId, s2t3ar: count }));
  return replyFor(ctx, 12037, { l2i3st: list, c2o3st_coin: costCoin });
}

function handle12038(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12038, { r2e3s: 0, m2s3g: "未进入角色" });
  const combId = toInt(ctx.data.c2o3mb_id, 0);
  const num = toInt(ctx.data.c2o3mb_num, 1);
  if (combId <= 0 || num <= 0) return replyFor(ctx, 12038, { c2o3mb_id: combId, c2o3mb_num: num, r2e3s: 0, m2s3g: "参数错误" });
  const row = findCombRowById(ctx.config, combId);
  if (!row) return replyFor(ctx, 12038, { c2o3mb_id: combId, c2o3mb_num: num, r2e3s: 0, m2s3g: "合成配方不存在" });
  const need = [{ id: toInt(row.b2a3se_id, 0), num: toInt(row.n2u3m, 1) * num }];
  const coinNeed = toInt(row.c2o3in, 0) * num;
  if (coinNeed > 0) need.push({ id: 2, num: coinNeed });
  if (!consumeRewards(s.core, need, ctx.config)) {
    return replyFor(ctx, 12038, { c2o3mb_id: combId, c2o3mb_num: num, r2e3s: 0, m2s3g: "材料或金币不足" });
  }
  addBagItem(s.core, toInt(row.c2o3mb_id, 0), num, ctx.config, { allowOverflow: true });
  savePlayerState(ctx);
  return replyFor(ctx, 12038, { c2o3mb_id: combId, c2o3mb_num: num, r2e3s: 1, m2s3g: "合成成功" });
}

function handle12045(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12045, { p2l3an_list: [] });
  return replyFor(ctx, 12045, { p2l3an_list: planListView(s.ext) });
}

function handle12046(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12046, { c2o3de: 0, m2s3g: "未进入角色" });
  const num = toInt(ctx.data.n2u3m, 0);
  if (num <= 0) return replyFor(ctx, 12046, { c2o3de: 0, m2s3g: "方案编号错误" });
  const key = String(num);
  if (!s.ext.plans[key]) {
    s.ext.plans[key] = { n2u3m: num, n2a3me: `方案${num}`, t2y3pe: toInt(ctx.data.g2r3oup, 0), p2o3s_list: [], i2s3_change: 0, b2e3ast_list: [] };
    savePlayerState(ctx);
  }
  return replyFor(ctx, 12046, { c2o3de: 0, m2s3g: "回放录像阵容导入暂未支持" });
}

function handle12047(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12047, { c2o3de: 0, m2s3g: "未进入角色" });
  const num = toInt(ctx.data.n2u3m, 0);
  if (num <= 0) return replyFor(ctx, 12047, { n2u3m: num, c2o3de: 0, m2s3g: "方案编号错误" });
  delete s.ext.plans[String(num)];
  savePlayerState(ctx);
  return replyFor(ctx, 12047, { n2u3m: num, c2o3de: 1, m2s3g: "删除成功" });
}

function handle12048(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12048, { c2o3de: 0, m2s3g: "未进入角色" });
  const num = toInt(ctx.data.n2u3m, 0);
  const sign = toInt(ctx.data.s2i3gn, 0);
  if (num <= 0) return replyFor(ctx, 12048, { s2i3gn: sign, c2o3de: 0, m2s3g: "方案编号错误" });
  const rawPos = Array.isArray(ctx.data.p2o3s_list) ? ctx.data.p2o3s_list : [];
  const seenHero = new Set();
  const posList = [];
  for (const row of rawPos) {
    const pos = toInt(row?.p2o3s, 0);
    const hid = toInt(row?.i2d, 0);
    if (pos <= 0 || hid <= 0) continue;
    if (!findHero(s.core, hid)) return replyFor(ctx, 12048, { s2i3gn: sign, c2o3de: 0, m2s3g: "阵容包含不存在的英雄" });
    if (seenHero.has(hid)) return replyFor(ctx, 12048, { s2i3gn: sign, c2o3de: 0, m2s3g: "英雄重复上阵" });
    seenHero.add(hid);
    posList.push({ p2o3s: pos, i2d: hid });
  }
  const beastList = (Array.isArray(ctx.data.b2e3ast_list) ? ctx.data.b2e3ast_list : [])
    .map((b) => ({ p2o3s: toInt(b?.p2o3s, 0), b2a3se_id: toInt(b?.b2a3se_id, 0) }))
    .filter((b) => b.p2o3s > 0 && b.b2a3se_id > 0);
  const key = String(num);
  const prev = s.ext.plans[key] || { n2u3m: num, n2a3me: `方案${num}`, t2y3pe: 0 };
  s.ext.plans[key] = { ...prev, n2u3m: num, p2o3s_list: posList, b2e3ast_list: beastList, i2s3_change: 1 };
  savePlayerState(ctx);
  return replyFor(ctx, 12048, { s2i3gn: sign, c2o3de: 1, m2s3g: "保存成功" });
}

function handle12049(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12049, { p2l3an_list: [] });
  return replyFor(ctx, 12049, { p2l3an_list: planListView(s.ext) });
}

function handle12050(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12050, { c2o3de: 0, m2s3g: "未进入角色" });
  const num = toInt(ctx.data.n2u3m, 0);
  const plan = s.ext.plans[String(num)];
  if (!plan) return replyFor(ctx, 12050, { c2o3de: 0, m2s3g: "方案不存在" });
  plan.i2s3_change = 0;
  s.ext.activePlanNum = num;
  savePlayerState(ctx);
  return replyFor(ctx, 12050, { c2o3de: 1, m2s3g: "应用成功" });
}

function handle12051(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12051, { c2o3de: 0, m2s3g: "未进入角色" });
  const num = toInt(ctx.data.n2u3m, 0);
  const name = toStr(ctx.data.n2a3me, "").trim().slice(0, 24);
  if (num <= 0 || !name) return replyFor(ctx, 12051, { c2o3de: 0, m2s3g: "方案名不能为空" });
  const key = String(num);
  if (!s.ext.plans[key]) s.ext.plans[key] = { n2u3m: num, n2a3me: name, t2y3pe: 0, p2o3s_list: [], i2s3_change: 0, b2e3ast_list: [] };
  else s.ext.plans[key].n2a3me = name;
  savePlayerState(ctx);
  return replyFor(ctx, 12051, { c2o3de: 1, m2s3g: "改名成功" });
}

function handle12052(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12052, { s2t3rength_num: 0 });
  const cnt = (s.core.heroes.list || []).filter((h) => toInt(h.s2t3ar, 1) >= 5).length;
  return replyFor(ctx, 12052, { s2t3rength_num: cnt });
}

function handle12055(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12055, { c2o3de: 0, m2s3g: "未进入角色", f2i3eld_list: [] });
  const hero = findHero(s.core, ctx.data.h2e3ro_id);
  if (!hero) return replyFor(ctx, 12055, { h2e3ro_id: toInt(ctx.data.h2e3ro_id, 0), c2o3de: 0, m2s3g: "英雄不存在", f2i3eld_list: [] });
  const fields = heroDeployedFields(s.ext, hero.i2d);
  if (!fields.length) {
    for (const plan of Object.values(s.ext.plans || {})) {
      if (Array.isArray(plan?.p2o3s_list)) {
        plan.p2o3s_list = plan.p2o3s_list.filter((p) => toInt(p.i2d, 0) !== toInt(hero.i2d, 0));
      }
    }
    hero.f2i3eld_list = [];
  } else {
    hero.f2i3eld_list = fields;
  }
  savePlayerState(ctx);
  return replyFor(ctx, 12055, { h2e3ro_id: toInt(hero.i2d, 0), c2o3de: 1, m2s3g: "ok", f2i3eld_list: fields });
}

function handle12056(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12056, { c2o3de: 0, m2s3g: "未进入角色" });
  const list = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  for (const row of list) {
    const t = toInt(row?.t2y3pe, 0);
    if (t <= 0) continue;
    s.ext.campConfigs[String(t)] = {
      t2y3pe: t,
      p2a3ram: toStr(row?.p2a3ram, ""),
      b2e3ast_list: Array.isArray(row?.b2e3ast_list) ? row.b2e3ast_list : [],
    };
  }
  savePlayerState(ctx);
  return replyFor(ctx, 12056, { c2o3de: 1, m2s3g: "保存成功" });
}

function handle12057(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12057, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core } = s;
  const hero = findHero(core, ctx.data.h2e3ro_id);
  if (!hero) return replyFor(ctx, 12057, { h2e3ro_id: toInt(ctx.data.h2e3ro_id, 0), c2o3de: 0, m2s3g: "英雄不存在" });
  const curStage = toInt(hero.s2t3age, 0);
  const stageMaxGlobal = toInt(getHeroConst(ctx.config, "stage_max", 5), 5);
  const cfg9 = readConfig(ctx.config, "h4e5ro_cfg")?.["9"]?.[String(hero.s2t3ar)];
  const stageMax = Math.min(stageMaxGlobal, cfg9 ? toInt(cfg9.s2t3age_max, stageMaxGlobal) : stageMaxGlobal);
  if (curStage >= stageMax) {
    return replyFor(ctx, 12057, { h2e3ro_id: toInt(hero.i2d, 0), c2o3de: 0, m2s3g: "已达当前星级最高阶" });
  }
  const tbl16 = readConfig(ctx.config, "h4e5ro_cfg")?.["16"] || {};
  const row = Object.values(tbl16).find((r) => r && toInt(r.c2a3reer, 0) === toInt(hero.c2a3reer, 1) && toInt(r.s2t3age, -1) === curStage);
  const cost = row && row.l2o3ss ? parseGain(String(row.l2o3ss)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12057, { h2e3ro_id: toInt(hero.i2d, 0), c2o3de: 0, m2s3g: "进阶材料不足" });
  }
  hero.s2t3age = curStage + 1;
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12057, { h2e3ro_id: toInt(hero.i2d, 0), c2o3de: 1, m2s3g: "进阶成功" });
}

function handle12058(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12058, { h2e3ro_id: 0, b2a3se_id: 0 });
  return replyFor(ctx, 12058, {
    h2e3ro_id: toInt(s.ext.preset.heroId, 0),
    b2a3se_id: toInt(s.ext.preset.baseId, 0),
  });
}

function handle12059(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12059, { c2o3de: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.h2e3ro_id);
  if (!hero) return replyFor(ctx, 12059, { h2e3ro_id: toInt(ctx.data.h2e3ro_id, 0), b2a3se_id: 0, c2o3de: 0, m2s3g: "英雄不存在" });
  s.ext.preset.heroId = toInt(hero.i2d, 0);
  s.ext.preset.baseId = toInt(hero.b2a3se_id, 0);
  savePlayerState(ctx);
  return replyFor(ctx, 12059, { h2e3ro_id: toInt(hero.i2d, 0), b2a3se_id: toInt(hero.b2a3se_id, 0), c2o3de: 1, m2s3g: "设置成功" });
}

function handle12060(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12060, { c2o3de: 0, m2s3g: "未进入角色" });
  s.ext.preset.flagged = true;
  savePlayerState(ctx);
  return replyFor(ctx, 12060, { c2o3de: 1, m2s3g: "ok" });
}

function handle12061(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12061, { c2o3de: 0, m2s3g: "未进入角色" });
  s.ext.preset.flagged = false;
  savePlayerState(ctx);
  return replyFor(ctx, 12061, { c2o3de: 1, m2s3g: "ok" });
}

function handle12074(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12074, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const baseId = toInt(ctx.data.b2a3se_id, 0);
  const entry = ext.codex[String(baseId)];
  if (!entry) return replyFor(ctx, 12074, { c2o3de: 0, m2s3g: "尚未拥有该英雄", b2a3se_id: baseId, s2t3ar: 0 });
  const curAwardStar = toInt(entry.i2s3_award, 0);
  const maxStar = toInt(entry.m2a3x_star, 1);
  if (curAwardStar >= maxStar) {
    return replyFor(ctx, 12074, { c2o3de: 0, m2s3g: "图鉴星级已领满", b2a3se_id: baseId, s2t3ar: curAwardStar });
  }
  const nextStar = curAwardStar === 0 ? maxStar : curAwardStar + 1;
  const info = getEmakiRuleRow(ctx.config, baseId, nextStar);
  const gain = info?.row?.g2a3in ? parseBracketGoods(String(info.row.g2a3in)) : [{ id: 14, num: 1 }];
  grantRewards(core, gain, ctx.config);
  entry.i2s3_award = nextStar;
  savePlayerState(ctx);
  if (typeof ctx.send === "function") {
    try {
      const info = playerInfo(ctx);
      if (info) ctx.send(11101, info);
    } catch { /* ignore */ }
  }
  ctx.send(12007, { c2o3de: 1, m2s3g: "领取成功", b2a3se_id: baseId });
  try { recordProgressionEvent(ctx, 109, 1); } catch { /* ignore */ }
  return replyFor(ctx, 12074, { c2o3de: 1, m2s3g: "领取成功", b2a3se_id: baseId, s2t3ar: nextStar });
}

function handle12098(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12098, { free_time: 0 });
  return replyFor(ctx, 12098, { free_time: toInt(s.ext.backFreeTime, 0) });
}

export const BASIC_HERO_EXT_HANDLERS = [
  { id: 12004, fn: handle12004, status: "partial", path: HERO_EXT_PATH, note: "英雄升星；扣材料英雄/道具与 h4e5ro_cfg[4] c2o3st，返还狗粮养成资源并同步图鉴/推送12002；未强校验 c2o3nds 狗粮条件组合" },
  { id: 12005, fn: handle12005, status: "implemented", path: HERO_EXT_PATH, note: "英雄图鉴列表（由真实英雄同步）" },
  { id: 12008, fn: handle12008, status: "implemented", path: HERO_EXT_PATH, note: "英雄重生（免费次数reset_free_count/钻石reset_cost_gold，返还升级与进阶资源）" },
  { id: 12009, fn: handle12009, status: "implemented", path: HERO_EXT_PATH, note: "英雄锁定/解锁（持久化并推送12002）" },
  { id: 12010, fn: handle12010, status: "implemented", path: HERO_EXT_PATH, note: "英雄背包扩容（按 h4e5ro_cfg[6] 扣费并增加格子数）" },
  { id: 12013, fn: handle12013, status: "implemented", path: HERO_EXT_PATH, note: "英雄遣散（校验锁定/上阵/末位保留，按 h4e5ro_cfg[10] r2e3solve 返还）" },
  { id: 12014, fn: handle12014, status: "implemented", path: HERO_EXT_PATH, note: "英雄回退（校验 back_need_star/锁定/上阵，按 h4e5ro_cfg[10] 扣费返还并重置星级等级）" },
  { id: 12017, fn: handle12017, status: "implemented", path: HERO_EXT_PATH, note: "查询自动遣散开关与今日免费重生次数" },
  { id: 12018, fn: handle12018, status: "implemented", path: HERO_EXT_PATH, note: "设置自动遣散开关" },
  { id: 12019, fn: handle12019, status: "implemented", path: HERO_EXT_PATH, note: "查询指定英雄已拥有时装列表" },
  { id: 12020, fn: handle12020, status: "implemented", path: HERO_EXT_PATH, note: "穿戴/卸下英雄时装" },
  { id: 12021, fn: handle12021, status: "implemented", path: HERO_EXT_PATH, note: "激活/升星英雄时装（消耗 h4e5ro_fashion_cfg[1] 对应道具）" },
  { id: 12022, fn: handle12022, status: "partial", path: HERO_EXT_PATH, note: "时装预览/试穿校验（无独立试穿战斗结果）" },
  { id: 12023, fn: handle12023, status: "partial", path: HERO_EXT_PATH, note: "英雄 SL 技能等级查询（读取 hero_sl_skill_cfg[2] 与图鉴星级）" },
  { id: 12027, fn: handle12027, status: "partial", path: HERO_EXT_PATH, note: "历史协议：查询装备/图鉴共鸣等级与星值" },
  { id: 12028, fn: handle12028, status: "partial", path: HERO_EXT_PATH, note: "历史协议：查询星值贡献英雄列表" },
  { id: 12029, fn: handle12029, status: "partial", path: HERO_EXT_PATH, note: "历史协议：共鸣等级+1并持久化" },
  { id: 12030, fn: handle12030, status: "implemented", path: HERO_EXT_PATH, note: "查询图鉴星级汇总列表" },
  { id: 12034, fn: handle12034, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：锁定/解锁背包装备" },
  { id: 12035, fn: handle12035, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：分解背包装备（校验锁定，按 h4e5ro_equip_cfg[8] 返还）" },
  { id: 12036, fn: handle12036, status: "implemented", path: HERO_EXT_PATH, note: "一键合成装备（按 c4o5mb_cfg[3] 扣除材料与金币并产出）" },
  { id: 12037, fn: handle12037, status: "implemented", path: HERO_EXT_PATH, note: "预览一键合成装备列表与金币消耗" },
  { id: 12038, fn: handle12038, status: "implemented", path: HERO_EXT_PATH, note: "指定配方合成装备（c4o5mb_cfg[3]）" },
  { id: 12045, fn: handle12045, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：获取阵容方案列表" },
  { id: 12046, fn: handle12046, status: "partial", path: HERO_EXT_PATH, note: "历史协议：录像导入阵容（仅初始化空方案并如实提示不支持录像解析）" },
  { id: 12047, fn: handle12047, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：删除阵容方案" },
  { id: 12048, fn: handle12048, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：保存阵容方案（校验英雄存在与不重复）" },
  { id: 12049, fn: handle12049, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：刷新阵容方案列表" },
  { id: 12050, fn: handle12050, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：应用阵容方案" },
  { id: 12051, fn: handle12051, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：重命名阵容方案" },
  { id: 12052, fn: handle12052, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：统计5星及以上英雄数量" },
  { id: 12055, fn: handle12055, status: "implemented", path: HERO_EXT_PATH, note: "检查/清理英雄上阵字段" },
  { id: 12056, fn: handle12056, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：保存多玩法布阵参数" },
  { id: 12057, fn: handle12057, status: "implemented", path: HERO_EXT_PATH, note: "英雄进阶（校验 h4e5ro_cfg[9] 阶上限并扣除 h4e5ro_cfg[16] 材料）" },
  { id: 12058, fn: handle12058, status: "partial", path: HERO_EXT_PATH, note: "历史协议：查询预设/展示英雄" },
  { id: 12059, fn: handle12059, status: "partial", path: HERO_EXT_PATH, note: "历史协议：设置预设/展示英雄" },
  { id: 12060, fn: handle12060, status: "partial", path: HERO_EXT_PATH, note: "历史协议：标记预设开关开启" },
  { id: 12061, fn: handle12061, status: "partial", path: HERO_EXT_PATH, note: "历史协议：标记预设开关关闭" },
  { id: 12074, fn: handle12074, status: "implemented", path: HERO_EXT_PATH, note: "领取图鉴/绘卷星级奖励并推送12007" },
  { id: 12098, fn: handle12098, status: "implemented", path: HERO_EXT_PATH, note: "查询英雄回退免费次数" },
];
