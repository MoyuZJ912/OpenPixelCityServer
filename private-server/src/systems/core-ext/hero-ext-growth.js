// Hero Ext (Growth): jiangxing/runes, emaki/star-map, clue codex, lineup bond,
// awakening/ability, magic-normal link, henshin/trammels, lord equip (1..12),
// trial heroes, god hall, and yinghun.
import {
  HERO_EXT_PATH,
  ensureHeroExt,
  savePlayerState,
  findHero,
  isHeroDeployed,
  heroBaseDef,
  heroView,
  recalcHeroFc,
  pushHeroUpdate,
  calcJxTotalFc,
  getHeroConst,
  getTableConst,
  parseGain,
  parseBracketGoods,
  grantRewards,
  consumeRewards,
  canAfford,
  mergeRewards,
  toItemGainView,
  readConfig,
  findBagItem,
  removeBagItem,
  addBagItem,
  itemConfig,
  itemClass,
  getCurrency,
  toInt,
  nowSec,
  replyFor,
} from "./hero-ext-common.js";
import { recordProgressionEvent } from "../progression.js";
import { playerInfo } from "../core/player.js";

function jxRuneCfg(config, id) {
  return readConfig(config, "h4e5ro_jiangxing_cfg")?.["2"]?.[String(toInt(id, 0))] || null;
}

function jxStarCfg(config, id, star) {
  const tbl = readConfig(config, "h4e5ro_jiangxing_cfg")?.["3"] || {};
  for (const row of Object.values(tbl)) {
    if (row && toInt(row.i2d, 0) === toInt(id, 0) && toInt(row.s2t3ar, -1) === toInt(star, 0)) return row;
  }
  return null;
}

function ensureJxRune(ext, id) {
  const key = String(toInt(id, 0));
  if (!ext.jx.runes[key]) {
    ext.jx.runes[key] = { i2d: toInt(id, 0), s2t3ar: 0, s2c3hedule: 0, w2e3ar_list: [] };
  }
  return ext.jx.runes[key];
}

function runeWearListView(ext, id) {
  const r = ext.jx.runes[String(toInt(id, 0))];
  if (!r || !Array.isArray(r.w2e3ar_list)) return [];
  return r.w2e3ar_list.map((hid) => ({ h2e3ro_id: toInt(hid, 0) }));
}

function emakiListView(ext) {
  return Object.values(ext.codex || {})
    .filter((c) => toInt(c.i2s3_award, 0) > 0)
    .map((c) => ({ b2a3se_id: toInt(c.b2a3se_id, 0), s2t3ar: toInt(c.i2s3_award, 0) }));
}

function starMapListView(ext) {
  const out = [];
  for (const [mid, posObj] of Object.entries(ext.starMap.maps || {})) {
    const posList = Object.keys(posObj || {})
      .filter((p) => posObj[p])
      .map((p) => ({ s2t3ar_pos: toInt(p, 0) }))
      .sort((a, b) => a.s2t3ar_pos - b.s2t3ar_pos);
    if (posList.length) {
      out.push({ s2t3ar_map_id: toInt(mid, 0), s2t3ar_pos_list: posList });
    }
  }
  return out.sort((a, b) => a.s2t3ar_map_id - b.s2t3ar_map_id);
}

function henshinStateView(ext) {
  const h = ext.henshin;
  return {
    t2r3ammels_list: Object.entries(h.trammels || {}).map(([id, st]) => ({
      t2r3ammels_id: toInt(id, 0),
      s2t3ar: toInt(st, 0),
    })),
    j2u3_ling_lvl: toInt(h.julingLvl, 0),
    j2u3_ling_exp: toInt(h.julingExp, 0),
    j2u3_ling_acc_exp: toInt(h.julingAccExp, 0),
    h2e3nshin_list: Object.entries(h.groupTimes || {}).map(([g, t]) => ({
      g2r3oup: toInt(g, 0),
      t2i3mes: toInt(t, 0),
    })),
    g2r3oup_status: Object.entries(h.groupFree || {}).map(([g, f]) => ({
      g2r3oup: toInt(g, 0),
      f2r3ee_times: toInt(f, 0),
    })),
    a2c3t_list: (Array.isArray(h.acts) ? h.acts : []).map((id) => ({ h2e3nshin_id: toInt(id, 0) })),
    h2e3nshin_lvl: toInt(h.henshinLvl, 0),
  };
}

function lordSlotView(pos, slot) {
  const s = slot || {};
  return {
    p2o3s: pos,
    i2d: toInt(s.i2d, 0),
    b2a3se_id: toInt(s.b2a3se_id, 0),
    e2x3attr: Array.isArray(s.e2x3attr) ? s.e2x3attr : [],
    p2o3s_level: toInt(s.p2o3s_level, 0),
    f2i3re_big_level: toInt(s.f2i3re_big_level, 0),
    f2i3re_small_level: toInt(s.f2i3re_small_level, 0),
  };
}

function lordEquipListView(ext) {
  const out = [];
  for (let p = 1; p <= 12; p++) {
    out.push(lordSlotView(p, ext.lordEquips.slots[String(p)]));
  }
  return out;
}

function godHallListView(ext, config) {
  const tbl2 = readConfig(config, "g4o5d_hall_cfg")?.["2"] || {};
  return Object.entries(ext.godHall || {}).map(([bid, step]) => {
    const row = Object.values(tbl2).find((r) => r && toInt(r.b2a3se_id, 0) === toInt(bid, 0));
    const supIds = row && row.s2u3p_base ? String(row.s2u3p_base).split(",").map((x) => toInt(x, 0)).filter((x) => x > 0) : [];
    const supList = supIds.map((sid) => ({
      b2a3se_id: sid,
      s2t3ar: toInt(ext.codex?.[String(sid)]?.m2a3x_star, 0),
    }));
    return { b2a3se_id: toInt(bid, 0), s2t3ep: toInt(step, 0), s2u3p_list: supList };
  });
}

function parseJxTriples(str) {
  const out = [];
  if (typeof str !== "string") return out;
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(str))) {
    out.push({ j2x3_id: toInt(m[1], 0), p2o3s: toInt(m[2], 0), star: toInt(m[3], 0) });
  }
  return out;
}

function trialHeroView(config, ext, baseId, core) {
  const cfg2 = readConfig(config, "yy_hero_trial_cfg")?.["2"] || {};
  const row = Object.values(cfg2).find((r) => r && toInt(r.h2e3ro_id, 0) === toInt(baseId, 0));
  const rec = ext.trials[String(baseId)] || { startAt: nowSec(), linkId: 0, times: {} };
  const def = heroBaseDef(config, baseId) || {};
  const linked = rec.linkId ? findHero(core, rec.linkId) : null;
  const dur = row ? toInt(row.trial_sec, 259200) : 259200;
  const remain = Math.max(0, toInt(rec.startAt, nowSec()) + dur - nowSec());
  const mockHero = {
    i2d: toInt(baseId, 0),
    b2a3se_id: toInt(baseId, 0),
    s2t3age: linked ? toInt(linked.s2t3age, 0) : 0,
    l2e3vel: linked ? toInt(linked.l2e3vel, 1) : 1,
    c2o3lor: linked ? toInt(linked.c2o3lor, toInt(def.i2n3it_color, 5)) : toInt(def.i2n3it_color, 5),
    c2a3reer: toInt(def.c2a3reer, 1),
    r2e3alm: toInt(def.r2e3alm, 1),
    s2t3ar: linked ? toInt(linked.s2t3ar, 5) : toInt(def.s2t3ar_first, 5),
    a2t3tr_list: [],
    l2i3nk_id: toInt(rec.linkId, 0),
    l2i3nk_weapon: row ? toInt(row.link_weapon, 0) : 0,
  };
  return {
    ...heroView(mockHero, config),
    trial_sec: remain,
    times_list: Object.entries(rec.times || {}).map(([t, n]) => ({ type: toInt(t, 0), times: toInt(n, 0) })),
    cfg_jx_list: row ? parseJxTriples(String(row.jx_list || "")) : [],
  };
}

function getHeroAwakenSelected(hero) {
  if (!hero._awakenSkills || typeof hero._awakenSkills !== "object") {
    hero._awakenSkills = {};
  }
  return hero._awakenSkills;
}

function findAwakeGroupChoices(config, heroBaseId) {
  const tbl2 = readConfig(config, "h4e5ro_ability_cfg")?.["2"] || {};
  const tbl1 = readConfig(config, "h4e5ro_ability_cfg")?.["1"] || {};
  const groups = new Map();
  for (const row of Object.values(tbl2)) {
    if (row && toInt(row.h2e3ro_id, 0) === toInt(heroBaseId, 0)) {
      const aid = toInt(row.a2w3ake_id, 0);
      if (aid > 0) groups.set(aid, toInt(row.s2t3ar, 16));
    }
  }
  const result = new Map();
  for (const aid of groups.keys()) {
    const skills = Object.values(tbl1)
      .filter((r) => r && toInt(r.b2a3se_id, 0) === aid)
      .map((r) => toInt(r.a2b3ility_id, 0))
      .filter((x) => x > 0);
    result.set(aid, skills);
  }
  return result;
}

function calcAuraId(config, heroesMeta) {
  const counts = new Map();
  for (const h of heroesMeta) {
    const realm = toInt(h.realm, 0);
    if (realm <= 0) continue;
    counts.set(realm, (counts.get(realm) || 0) + 1);
  }
  const sorted = [...counts.values()].sort((a, b) => b - a);
  const top = sorted[0] || 0;
  const second = sorted[1] || 0;
  const third = sorted[2] || 0;
  if (top >= 6) return 6;
  if (top >= 5) return 5;
  if (top >= 4) return 4;
  if (top >= 3 && second >= 3) return 3;
  if (top >= 2 && second >= 2 && third >= 2) return 1;
  if (top >= 3) return 2;
  return 0;
}

// ---------- Jiangxing / Runes (12062..12069, 12090..12092) ----------

function handle12062(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12062, { l2i3st: [], s2c3heme: [] });
  const { ext } = s;
  const list = Object.values(ext.jx.runes || {}).map((r) => ({
    i2d: toInt(r.i2d, 0),
    s2t3ar: toInt(r.s2t3ar, 0),
    s2c3hedule: toInt(r.s2c3hedule, 0),
    w2e3ar_list: (Array.isArray(r.w2e3ar_list) ? r.w2e3ar_list : []).map((hid) => ({ h2e3ro_id: toInt(hid, 0) })),
  }));
  const scheme = Object.entries(ext.jx.schemes || {}).map(([pos, ids]) => ({
    p2o3s: toInt(pos, 0),
    i2d3s: (Array.isArray(ids) ? ids : []).map((id) => ({ i2d: toInt(id, 0) })),
  }));
  return replyFor(ctx, 12062, {
    l2i3st: list,
    l2e3v: toInt(ext.jx.lev, 0),
    f2c: calcJxTotalFc(ctx.config, ext),
    b2u3y_num: toInt(ext.jx.buyNum, 0),
    s2c3heme: scheme,
  });
}

function handle12063(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12063, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const id = toInt(ctx.data.i2d, 0);
  const cfg = jxRuneCfg(ctx.config, id);
  if (!cfg) return replyFor(ctx, 12063, { c2o3de: 0, m2s3g: "将星符文不存在", i2d: id });
  if (ext.jx.runes[String(id)]) {
    return replyFor(ctx, 12063, { c2o3de: 0, m2s3g: "已激活", i2d: id, l2e3v: toInt(ext.jx.lev, 0), f2c: calcJxTotalFc(ctx.config, ext) });
  }
  const itemId = toInt(cfg.i2t3em_id, 0);
  const needNum = Math.max(1, toInt(cfg.n2u3m, 1));
  if (itemId > 0 && !consumeRewards(core, [{ id: itemId, num: needNum }], ctx.config)) {
    return replyFor(ctx, 12063, { c2o3de: 0, m2s3g: "符文道具不足", i2d: id });
  }
  const r = ensureJxRune(ext, id);
  r.s2t3ar = Math.max(1, r.s2t3ar);
  savePlayerState(ctx);
  return replyFor(ctx, 12063, { c2o3de: 1, m2s3g: "激活成功", i2d: id, l2e3v: toInt(ext.jx.lev, 0), f2c: calcJxTotalFc(ctx.config, ext) });
}

function handle12064(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12064, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const id = toInt(ctx.data.i2d, 0);
  const rune = ext.jx.runes[String(id)];
  if (!rune) return replyFor(ctx, 12064, { c2o3de: 0, m2s3g: "符文未激活", i2d: id });
  const nextStar = toInt(rune.s2t3ar, 0) + 1;
  const starCfg = jxStarCfg(ctx.config, id, nextStar);
  if (!starCfg) return replyFor(ctx, 12064, { c2o3de: 0, m2s3g: "符文已满星", i2d: id, s2t3ar: rune.s2t3ar });
  const reqList = (Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [])
    .map((x) => ({ id: toInt(x?.i2t3em_base_id, 0), num: toInt(x?.n2u3m, 0) }))
    .filter((x) => x.id > 0 && x.num > 0);
  const cfgCost = starCfg.l2o3ss ? parseGain(String(starCfg.l2o3ss)) : [];
  const totalCost = mergeRewards(cfgCost, reqList.length && !cfgCost.length ? reqList : []);
  if (totalCost.length && !consumeRewards(core, totalCost, ctx.config)) {
    return replyFor(ctx, 12064, { c2o3de: 0, m2s3g: "升星材料不足", i2d: id, s2t3ar: rune.s2t3ar });
  }
  rune.s2t3ar = nextStar;
  savePlayerState(ctx);
  return replyFor(ctx, 12064, {
    c2o3de: 1,
    m2s3g: "升星成功",
    i2d: id,
    s2t3ar: nextStar,
    l2e3v: toInt(ext.jx.lev, 0),
    f2c: calcJxTotalFc(ctx.config, ext),
  });
}

function handle12065(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12065, { c2o3de: 0, m2s3g: "未进入角色" });
  const losses = Array.isArray(ctx.data.l2o3ss) ? ctx.data.l2o3ss : [];
  const ids = [...new Set(losses.map((x) => toInt(x?.i2t3em_id, 0)).filter((x) => x > 0))];
  if (!ids.length) return replyFor(ctx, 12065, { c2o3de: 0, m2s3g: "未选择符文" });
  let count = 0;
  for (const uid of ids) {
    const it = findBagItem(s.core, uid);
    if (!it) return replyFor(ctx, 12065, { c2o3de: 0, m2s3g: "符文道具不存在", i2t3em_id: uid });
    count += toInt(it.n2u3m, 1);
  }
  for (const uid of ids) {
    const it = findBagItem(s.core, uid);
    if (it) removeBagItem(s.core, uid, toInt(it.n2u3m, 1));
  }
  grantRewards(s.core, [{ id: 2, num: Math.max(100, count * 100) }], ctx.config);
  savePlayerState(ctx);
  return replyFor(ctx, 12065, { c2o3de: 1, m2s3g: "分解成功", i2t3em_id: ids[0] });
}

function handle12066(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12066, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const initPos = toInt(getTableConst(ctx.config, "h4e5ro_jiangxing_cfg", "1", "init_pos_num", 5), 5);
  const maxPos = toInt(getTableConst(ctx.config, "h4e5ro_jiangxing_cfg", "1", "max_pos_num", 10), 10);
  if (initPos + toInt(ext.jx.buyNum, 0) >= maxPos) {
    return replyFor(ctx, 12066, { c2o3de: 0, m2s3g: "已达槽位上限", b2u3y_num: toInt(ext.jx.buyNum, 0) });
  }
  const lossRaw = getTableConst(ctx.config, "h4e5ro_jiangxing_cfg", "1", "add_pos_loss", "[{1,200}]");
  const cost = parseGain(String(lossRaw));
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12066, { c2o3de: 0, m2s3g: "星钻不足", b2u3y_num: toInt(ext.jx.buyNum, 0) });
  }
  const add = Math.max(1, toInt(getTableConst(ctx.config, "h4e5ro_jiangxing_cfg", "1", "add_pos_num", 1), 1));
  ext.jx.buyNum = toInt(ext.jx.buyNum, 0) + add;
  savePlayerState(ctx);
  return replyFor(ctx, 12066, { c2o3de: 1, m2s3g: "购买成功", b2u3y_num: ext.jx.buyNum });
}

function handle12067(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12067, { c2o3de: 0, m2s3g: "未进入角色", i2d3s: [] });
  const pos = toInt(ctx.data.p2o3s, 0);
  if (pos <= 0) return replyFor(ctx, 12067, { c2o3de: 0, m2s3g: "方案位置错误", p2o3s: pos, i2d3s: [] });
  const ids = (Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s : []).map((x) => toInt(x?.i2d, 0)).filter((x) => x > 0);
  s.ext.jx.schemes[String(pos)] = ids;
  savePlayerState(ctx);
  return replyFor(ctx, 12067, { c2o3de: 1, m2s3g: "保存成功", p2o3s: pos, i2d3s: ids.map((id) => ({ i2d: id })) });
}

function handle12068(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12068, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [] });
  const { core, ext } = s;
  const hero = findHero(core, ctx.data.h2e3ro_id);
  const runeId = toInt(ctx.data.i2d, 0);
  const pos = toInt(ctx.data.p2o3s, 0);
  const fromHeroId = toInt(ctx.data.b2e3_hero_id, 0);
  if (!hero) return replyFor(ctx, 12068, { c2o3de: 0, m2s3g: "英雄不存在", l2i3st: [] });
  const rune = ext.jx.runes[String(runeId)];
  if (!rune) return replyFor(ctx, 12068, { c2o3de: 0, m2s3g: "符文未激活", l2i3st: [] });
  if (!Array.isArray(hero.j2x3_list)) hero.j2x3_list = [];
  if (!Array.isArray(rune.w2e3ar_list)) rune.w2e3ar_list = [];
  const updated = new Set([runeId]);

  if (pos === 0) {
    hero.j2x3_list = hero.j2x3_list.filter((e) => toInt(e.j2x3_id, 0) !== runeId);
    rune.w2e3ar_list = rune.w2e3ar_list.filter((hid) => toInt(hid, 0) !== toInt(hero.i2d, 0));
  } else {
    if (fromHeroId > 0 && fromHeroId !== toInt(hero.i2d, 0)) {
      const other = findHero(core, fromHeroId);
      if (other && Array.isArray(other.j2x3_list)) {
        other.j2x3_list = other.j2x3_list.filter((e) => toInt(e.j2x3_id, 0) !== runeId);
        recalcHeroFc(other, ctx.config);
      }
      rune.w2e3ar_list = rune.w2e3ar_list.filter((hid) => toInt(hid, 0) !== fromHeroId);
    }
    const existing = hero.j2x3_list.find((e) => toInt(e.p2o3s, 0) === pos);
    if (existing) {
      const oldId = toInt(existing.j2x3_id, 0);
      const oldRune = ext.jx.runes[String(oldId)];
      if (oldRune && Array.isArray(oldRune.w2e3ar_list)) {
        oldRune.w2e3ar_list = oldRune.w2e3ar_list.filter((hid) => toInt(hid, 0) !== toInt(hero.i2d, 0));
      }
      updated.add(oldId);
      hero.j2x3_list = hero.j2x3_list.filter((e) => toInt(e.p2o3s, 0) !== pos);
    }
    hero.j2x3_list = hero.j2x3_list.filter((e) => toInt(e.j2x3_id, 0) !== runeId);
    hero.j2x3_list.push({ j2x3_id: runeId, p2o3s: pos });
    if (!rune.w2e3ar_list.includes(toInt(hero.i2d, 0))) rune.w2e3ar_list.push(toInt(hero.i2d, 0));
  }

  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  return replyFor(ctx, 12068, {
    c2o3de: 1,
    m2s3g: pos === 0 ? "卸下成功" : "穿戴成功",
    h2e3ro_id: toInt(hero.i2d, 0),
    i2d: runeId,
    p2o3s: pos,
    b2e3_hero_id: fromHeroId,
    l2i3st: [...updated].map((id) => ({ i2d: id, w2e3ar_list: runeWearListView(ext, id) })),
  });
}

function handle12069(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12069, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [], u2p3date: [] });
  const { core, ext } = s;
  const hero = findHero(core, ctx.data.h2e3ro_id);
  if (!hero) return replyFor(ctx, 12069, { c2o3de: 0, m2s3g: "英雄不存在", l2i3st: [], u2p3date: [] });
  const type = toInt(ctx.data.t2y3pe, 0);
  if (!Array.isArray(hero.j2x3_list)) hero.j2x3_list = [];
  const touched = new Set();

  if (type === 0 || type === 2) {
    for (const e of hero.j2x3_list) {
      const rid = toInt(e.j2x3_id, 0);
      const r = ext.jx.runes[String(rid)];
      if (r && Array.isArray(r.w2e3ar_list)) {
        r.w2e3ar_list = r.w2e3ar_list.filter((hid) => toInt(hid, 0) !== toInt(hero.i2d, 0));
      }
      touched.add(rid);
    }
    hero.j2x3_list = [];
  } else {
    const maxPos = toInt(getTableConst(ctx.config, "h4e5ro_jiangxing_cfg", "1", "max_pos", 6), 6);
    const used = new Set(hero.j2x3_list.map((e) => toInt(e.j2x3_id, 0)));
    const occupiedPos = new Set(hero.j2x3_list.map((e) => toInt(e.p2o3s, 0)));
    const candidates = Object.values(ext.jx.runes || {})
      .filter((r) => !used.has(toInt(r.i2d, 0)))
      .sort((a, b) => toInt(b.s2t3ar, 0) - toInt(a.s2t3ar, 0));
    let ci = 0;
    for (let pos = 1; pos <= maxPos && ci < candidates.length; pos++) {
      if (occupiedPos.has(pos)) continue;
      const r = candidates[ci++];
      const rid = toInt(r.i2d, 0);
      hero.j2x3_list.push({ j2x3_id: rid, p2o3s: pos });
      if (!Array.isArray(r.w2e3ar_list)) r.w2e3ar_list = [];
      if (!r.w2e3ar_list.includes(toInt(hero.i2d, 0))) r.w2e3ar_list.push(toInt(hero.i2d, 0));
      touched.add(rid);
    }
  }

  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  return replyFor(ctx, 12069, {
    c2o3de: 1,
    m2s3g: "操作成功",
    h2e3ro_id: toInt(hero.i2d, 0),
    l2i3st: hero.j2x3_list.map((e) => ({ i2d: toInt(e.j2x3_id, 0), p2o3s: toInt(e.p2o3s, 0) })),
    u2p3date: [...touched].map((id) => ({ i2d: id, w2e3ar_list: runeWearListView(ext, id) })),
  });
}

function handle12090(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12090, { l2i3st: [] });
  const { ext } = s;
  return replyFor(ctx, 12090, {
    s2t3ep: toInt(ext.jx.step, 0),
    l2e3v: toInt(ext.jx.lev, 0),
    l2i3st: Object.entries(ext.jx.colors || {}).map(([col, num]) => ({
      c2o3lor: toInt(col, 0),
      n2u3m: toInt(num, 0),
    })),
    f2c: calcJxTotalFc(ctx.config, ext),
  });
}

function handle12091(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12091, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const color = toInt(ctx.data.c2o3lor, 0);
  const reqList = (Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [])
    .map((x) => ({ id: toInt(x?.i2t3em_id, 0), num: toInt(x?.n2u3m, 0) }))
    .filter((x) => x.id > 0 && x.num > 0);
  if (color <= 0 || !reqList.length) {
    return replyFor(ctx, 12091, { c2o3de: 0, m2s3g: "参数错误", c2o3lor: color });
  }
  if (!consumeRewards(core, reqList, ctx.config)) {
    return replyFor(ctx, 12091, { c2o3de: 0, m2s3g: "材料不足", c2o3lor: color });
  }
  let added = 0;
  for (const r of reqList) added += r.num;
  const key = String(color);
  ext.jx.colors[key] = toInt(ext.jx.colors[key], 0) + added;
  savePlayerState(ctx);
  return replyFor(ctx, 12091, {
    c2o3de: 1,
    m2s3g: "注入成功",
    c2o3lor: color,
    n2u3m: ext.jx.colors[key],
    f2c: calcJxTotalFc(ctx.config, ext),
  });
}

function handle12092(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12092, { c2o3de: 0, m2s3g: "未进入角色" });
  const { ext } = s;
  const cfg9 = readConfig(ctx.config, "h4e5ro_jiangxing_cfg")?.["9"] || {};
  const step = toInt(ext.jx.step, 0);
  const lev = toInt(ext.jx.lev, 0);
  const nextRow = cfg9[String(step * 1000 + lev + 1)] || cfg9[String((step + 1) * 1000)];
  if (!nextRow) {
    return replyFor(ctx, 12092, { c2o3de: 0, m2s3g: "已达最高等级", s2t3ep: step, l2e3v: lev, f2c: calcJxTotalFc(ctx.config, ext) });
  }
  const curRow = cfg9[String(step * 1000 + lev)] || nextRow;
  for (let col = 1; col <= 4; col++) {
    const need = toInt(curRow[`c2o3lor_${col}`], 0);
    if (need > 0 && toInt(ext.jx.colors[String(col)], 0) < need) {
      return replyFor(ctx, 12092, { c2o3de: 0, m2s3g: `品质${col}进度不足`, s2t3ep: step, l2e3v: lev, f2c: calcJxTotalFc(ctx.config, ext) });
    }
  }
  ext.jx.step = toInt(nextRow.s2t3ep, step);
  const nextLev = toInt(nextRow.s2t3ar, lev + 1);
  ext.jx.lev = nextLev > lev || ext.jx.step > step ? nextLev : lev + 1;
  ext.jx.colors = {};
  savePlayerState(ctx);
  return replyFor(ctx, 12092, {
    c2o3de: 1,
    m2s3g: "突破成功",
    s2t3ep: ext.jx.step,
    l2e3v: ext.jx.lev,
    f2c: calcJxTotalFc(ctx.config, ext),
  });
}

// ---------- Emaki / Star Map & Clue Codex (12071..12079) ----------

function handle12071(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12071, { e2m3aki_list: [], s2t3ar_map_list: [] });
  return replyFor(ctx, 12071, {
    e2m3aki_list: emakiListView(s.ext),
    s2t3ar_map_list: starMapListView(s.ext),
    s2t3ar_val: getCurrency(s.core, "s2t3ar_coin"),
    r2e3set_sec: toInt(s.ext.starMap.resetSec, 0),
  });
}

function handle12072(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12072, { e2m3aki_list: [] });
  return replyFor(ctx, 12072, { e2m3aki_list: emakiListView(s.ext) });
}

function handle12073(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12073, { s2t3ar_map_list: [] });
  return replyFor(ctx, 12073, {
    s2t3ar_map_list: starMapListView(s.ext),
    s2t3ar_val: getCurrency(s.core, "s2t3ar_coin"),
    r2e3set_sec: toInt(s.ext.starMap.resetSec, 0),
  });
}

function handle12075(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12075, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [] });
  const { core, ext } = s;
  const mapId = toInt(ctx.data.s2t3ar_map_id, 0);
  const pos = toInt(ctx.data.s2t3ar_pos, 0);
  const tbl5 = readConfig(ctx.config, "h4e5ro_emaki_cfg")?.["5"] || {};
  const node = Object.values(tbl5).find(
    (r) => r && toInt(r.s2t3ar_map_id, 0) === mapId && toInt(r.s2t3ar_pos, 0) === pos,
  );
  if (!node) return replyFor(ctx, 12075, { c2o3de: 0, m2s3g: "星图节点不存在", s2t3ar_map_id: mapId, l2i3st: [] });
  const mapKey = String(mapId);
  if (!ext.starMap.maps[mapKey]) ext.starMap.maps[mapKey] = {};
  if (ext.starMap.maps[mapKey][String(pos)]) {
    return replyFor(ctx, 12075, { c2o3de: 0, m2s3g: "节点已激活", s2t3ar_map_id: mapId, l2i3st: [] });
  }
  const pre = toInt(node.p2r3e_star_pos, 0);
  if (pre > 0 && !ext.starMap.maps[mapKey][String(pre)]) {
    return replyFor(ctx, 12075, { c2o3de: 0, m2s3g: "前置节点未激活", s2t3ar_map_id: mapId, l2i3st: [] });
  }
  const cost = node.l2o3ss ? parseGain(String(node.l2o3ss)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12075, { c2o3de: 0, m2s3g: "星辉不足", s2t3ar_map_id: mapId, l2i3st: [] });
  }
  const spentStarCoin = cost.filter((c) => c.id === 14).reduce((acc, c) => acc + c.num, 0);
  ext.starMap.spentVal = toInt(ext.starMap.spentVal, 0) + spentStarCoin;
  ext.starMap.maps[mapKey][String(pos)] = 1;
  savePlayerState(ctx);
  const posList = Object.keys(ext.starMap.maps[mapKey]).map((p) => ({ s2t3ar_pos: toInt(p, 0) }));
  return replyFor(ctx, 12075, { c2o3de: 1, m2s3g: "激活成功", s2t3ar_map_id: mapId, l2i3st: posList });
}

function handle12076(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12076, { c2o3de: 0, m2s3g: "未进入角色", s2t3ar_map_list: [] });
  const { core, ext } = s;
  const now = nowSec();
  if (toInt(ext.starMap.resetSec, 0) > now) {
    return replyFor(ctx, 12076, {
      c2o3de: 0,
      m2s3g: "重置冷却中",
      s2t3ar_map_list: starMapListView(ext),
      s2t3ar_val: getCurrency(core, "s2t3ar_coin"),
      r2e3set_sec: toInt(ext.starMap.resetSec, 0),
    });
  }
  const lossRaw = getTableConst(ctx.config, "h4e5ro_emaki_cfg", "1", "reset_star_map_loss", "[{1,100}]");
  const cost = parseGain(String(lossRaw));
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12076, {
      c2o3de: 0,
      m2s3g: "星钻不足",
      s2t3ar_map_list: starMapListView(ext),
      s2t3ar_val: getCurrency(core, "s2t3ar_coin"),
      r2e3set_sec: toInt(ext.starMap.resetSec, 0),
    });
  }
  const refundVal = toInt(ext.starMap.spentVal, 0);
  if (refundVal > 0) grantRewards(core, [{ id: 14, num: refundVal }], ctx.config);
  const cd = toInt(getTableConst(ctx.config, "h4e5ro_emaki_cfg", "1", "reset_star_map_cd", 3600), 3600);
  ext.starMap.maps = {};
  ext.starMap.spentVal = 0;
  ext.starMap.resetSec = now + cd;
  savePlayerState(ctx);
  return replyFor(ctx, 12076, {
    c2o3de: 1,
    m2s3g: "重置成功",
    s2t3ar_map_list: [],
    s2t3ar_val: getCurrency(core, "s2t3ar_coin"),
    r2e3set_sec: ext.starMap.resetSec,
  });
}

function handle12077(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12077, { s2t3ar_val: 0 });
  return replyFor(ctx, 12077, { s2t3ar_val: getCurrency(s.core, "s2t3ar_coin") });
}

function handle12078(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12078, { r2e3ward: [], l2i3st: [] });
  const tbl2 = readConfig(ctx.config, "r4e5c_camp_cfg")?.["2"] || {};
  const byType = new Map();
  for (const row of Object.values(tbl2)) {
    if (!row) continue;
    const t = toInt(row.t2y3pe, 0);
    const bid = toInt(row.b2a3se_id, 0);
    if (s.ext.codex[String(bid)]) {
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push({ b2a3se_id: bid });
    }
  }
  const reward = Object.keys(s.ext.clueCodex.claimed || {}).filter((k) => s.ext.clueCodex.claimed[k]).map((k) => ({ i2d: toInt(k, 0) }));
  const list = [...byType.entries()].map(([t, hlist]) => ({ t2y3pe: t, h2e3ro_list: hlist }));
  return replyFor(ctx, 12078, { r2e3ward: reward, l2i3st: list });
}

function handle12079(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12079, { c2o3de: 0, m2s3g: "未进入角色" });
  const id = toInt(ctx.data.i2d, 0);
  const tbl3 = readConfig(ctx.config, "r4e5c_camp_cfg")?.["3"] || {};
  const rwRow = tbl3[String(id)] || Object.values(tbl3).find((r) => r && toInt(r.i2d, 0) === id);
  if (!rwRow) return replyFor(ctx, 12079, { c2o3de: 0, m2s3g: "奖励不存在", i2d: id });
  if (s.ext.clueCodex.claimed[String(id)]) {
    return replyFor(ctx, 12079, { c2o3de: 0, m2s3g: "奖励已领取", i2d: id });
  }
  const tbl2 = readConfig(ctx.config, "r4e5c_camp_cfg")?.["2"] || {};
  const ownedCount = Object.values(tbl2).filter((r) => r && toInt(r.t2y3pe, 0) === toInt(rwRow.t2y3pe, 0) && s.ext.codex[String(r.b2a3se_id)]).length;
  if (ownedCount < toInt(rwRow.n2u3m, 1)) {
    return replyFor(ctx, 12079, { c2o3de: 0, m2s3g: "图鉴收集数量不足", i2d: id });
  }
  const gain = rwRow.g2a3in ? parseGain(String(rwRow.g2a3in)) : [];
  if (gain.length) grantRewards(s.core, gain, ctx.config);
  s.ext.clueCodex.claimed[String(id)] = 1;
  savePlayerState(ctx);
  if (gain.length && typeof ctx.send === "function") {
    try {
      const info = playerInfo(ctx);
      if (info) ctx.send(11101, info);
    } catch { /* ignore */ }
  }
  try { recordProgressionEvent(ctx, 109, 1); } catch { /* ignore */ }
  return replyFor(ctx, 12079, { c2o3de: 1, m2s3g: "领取成功", i2d: id });
}

// ---------- Lineup Bond / Aura (12080) ----------

function handle12080(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12080, { i2d: 0, f2l3ag: 0 });
  const flag = toInt(ctx.data.f2l3ag, 0);
  const raw = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  const meta = raw.map((x) => {
    const def = heroBaseDef(ctx.config, x?.b2a3se_id) || {};
    return { baseId: toInt(x?.b2a3se_id, 0), star: toInt(x?.s2t3ar, 1), realm: toInt(def.r2e3alm, 0) };
  });
  const auraId = calcAuraId(ctx.config, meta);
  s.ext.formationBuff[String(flag)] = auraId;
  savePlayerState(ctx);
  return replyFor(ctx, 12080, { i2d: auraId, f2l3ag: flag });
}

// ---------- Awakening / Ability (12081..12083) ----------

function handle12081(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "未进入角色", i2t3em_gain: [], s2k3ill_ids: [] });
  const { core } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0), i2t3em_gain: [], s2k3ill_ids: [] });
  const minStar = toInt(getHeroConst(ctx.config, "wake_up_star", 16), 16);
  if (toInt(hero.s2t3ar, 1) < minStar) {
    return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "星级未达到觉醒要求", i2d: toInt(hero.i2d, 0), i2t3em_gain: [], s2k3ill_ids: [] });
  }
  const cls = toInt(ctx.data.c2l3ass, 1);
  if (!Array.isArray(hero.a2w3aken)) hero.a2w3aken = [];
  if (hero.a2w3aken.some((a) => toInt(a.a2w3aken_id, 0) === cls)) {
    return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "该觉醒节点已激活", i2d: toInt(hero.i2d, 0), c2l3ass: cls, i2t3em_gain: [], s2k3ill_ids: [] });
  }
  const tbl17 = readConfig(ctx.config, "h4e5ro_cfg")?.["17"] || {};
  const row = Object.values(tbl17).find(
    (r) => r && toInt(r.r2e3alm, 0) === toInt(hero.r2e3alm, 1) && toInt(r.c2l3ass, 0) === cls,
  );
  const reqItems = (Array.isArray(ctx.data.i2t3em_cost) ? ctx.data.i2t3em_cost : [])
    .map((x) => ({ id: toInt(x?.b2a3se_id, 0), num: toInt(x?.n2u3m, 0) }))
    .filter((x) => x.id > 0 && x.num > 0);
  const cfgCost = row && row.c2o3st ? parseGain(String(row.c2o3st)) : [];
  const totalCost = mergeRewards(cfgCost, reqItems.length && !cfgCost.length ? reqItems : []);
  if (totalCost.length && !canAfford(core, totalCost)) {
    return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "觉醒材料不足", i2d: toInt(hero.i2d, 0), c2l3ass: cls, i2t3em_gain: [], s2k3ill_ids: [] });
  }
  if (totalCost.length && !consumeRewards(core, totalCost, ctx.config)) {
    return replyFor(ctx, 12081, { c2o3de: 0, m2s3g: "扣除觉醒材料失败", i2d: toInt(hero.i2d, 0), c2l3ass: cls, i2t3em_gain: [], s2k3ill_ids: [] });
  }
  hero.a2w3aken.push({ a2w3aken_id: cls });
  const groupChoices = findAwakeGroupChoices(ctx.config, hero.b2a3se_id);
  const unlocked = groupChoices.get(cls) || [];
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12081, {
    c2o3de: 1,
    m2s3g: "觉醒成功",
    i2d: toInt(hero.i2d, 0),
    c2l3ass: cls,
    i2t3em_gain: [],
    s2k3ill_ids: unlocked.map((sid) => ({ s2k3ill_id: sid })),
  });
}

function handle12082(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12082, { c2o3de: 0, m2s3g: "未进入角色" });
  const hero = findHero(s.core, ctx.data.i2d);
  const awakeId = toInt(ctx.data.a2w3ake_id, 0);
  const skillId = toInt(ctx.data.s2k3ill_id, 0);
  if (!hero) return replyFor(ctx, 12082, { c2o3de: 0, m2s3g: "英雄不存在" });
  if (awakeId <= 0 || skillId <= 0) return replyFor(ctx, 12082, { c2o3de: 0, m2s3g: "参数错误" });
  const sel = getHeroAwakenSelected(hero);
  sel[String(awakeId)] = skillId;
  savePlayerState(ctx);
  return replyFor(ctx, 12082, { c2o3de: 1, m2s3g: "切换成功", i2d: toInt(hero.i2d, 0), a2w3ake_id: awakeId, s2k3ill_id: skillId });
}

function handle12083(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12083, { i2d: 0, a2w3ake_skills: [] });
  const hero = findHero(s.core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12083, { i2d: toInt(ctx.data.i2d, 0), a2w3ake_skills: [] });
  const sel = getHeroAwakenSelected(hero);
  const list = Object.entries(sel).map(([aid, sid]) => ({ a2w3ake_id: toInt(aid, 0), s2k3ill_id: toInt(sid, 0) }));
  return replyFor(ctx, 12083, { i2d: toInt(hero.i2d, 0), a2w3ake_skills: list });
}

// ---------- Magic-Normal Hero Link (12086..12089) ----------

function handle12086(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12086, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const magic = findHero(core, ctx.data.m2a3gic_id);
  const normal = findHero(core, ctx.data.n2o3rmal_id);
  if (!magic || !normal) return replyFor(ctx, 12086, { c2o3de: 0, m2s3g: "英雄不存在" });
  if (toInt(magic.i2d, 0) === toInt(normal.i2d, 0)) return replyFor(ctx, 12086, { c2o3de: 0, m2s3g: "不能链接自身" });
  if (toInt(magic.l2i3nk_id, 0) > 0 || toInt(normal.l2i3nk_id, 0) > 0) {
    return replyFor(ctx, 12086, { c2o3de: 0, m2s3g: "英雄已存在链接" });
  }
  ext.links[String(magic.i2d)] = {
    normalId: toInt(normal.i2d, 0),
    orig: { l2e3vel: toInt(magic.l2e3vel, 1), s2t3ar: toInt(magic.s2t3ar, 1), s2t3age: toInt(magic.s2t3age, 0), c2o3lor: toInt(magic.c2o3lor, 3) },
  };
  magic.l2i3nk_id = toInt(normal.i2d, 0);
  normal.l2i3nk_id = toInt(magic.i2d, 0);
  magic.l2e3vel = Math.max(toInt(magic.l2e3vel, 1), toInt(normal.l2e3vel, 1));
  magic.s2t3ar = Math.max(toInt(magic.s2t3ar, 1), toInt(normal.s2t3ar, 1));
  magic.s2t3age = Math.max(toInt(magic.s2t3age, 0), toInt(normal.s2t3age, 0));
  magic.c2o3lor = Math.max(toInt(magic.c2o3lor, 3), toInt(normal.c2o3lor, 3));
  recalcHeroFc(magic, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, magic, 2);
  pushHeroUpdate(ctx, normal, 2);
  return replyFor(ctx, 12086, { c2o3de: 1, m2s3g: "链接成功", m2a3gic_id: toInt(magic.i2d, 0), n2o3rmal_id: toInt(normal.i2d, 0) });
}

function handle12087(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12087, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const magic = findHero(core, ctx.data.m2a3gic_id);
  if (!magic) return replyFor(ctx, 12087, { c2o3de: 0, m2s3g: "英雄不存在" });
  const rec = ext.links[String(magic.i2d)];
  if (!rec) return replyFor(ctx, 12087, { c2o3de: 0, m2s3g: "未建立链接" });
  const costRaw = getTableConst(ctx.config, "h4e5ro_link_cfg", "1", "delete_link_cost", "[{1,100}]");
  const cost = parseGain(String(costRaw));
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12087, { c2o3de: 0, m2s3g: "星钻不足" });
  }
  const normal = findHero(core, rec.normalId);
  if (normal) normal.l2i3nk_id = 0;
  magic.l2i3nk_id = 0;
  if (rec.orig) {
    magic.l2e3vel = toInt(rec.orig.l2e3vel, 1);
    magic.s2t3ar = toInt(rec.orig.s2t3ar, 1);
    magic.s2t3age = toInt(rec.orig.s2t3age, 0);
    magic.c2o3lor = toInt(rec.orig.c2o3lor, 3);
  }
  delete ext.links[String(magic.i2d)];
  recalcHeroFc(magic, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, magic, 2);
  if (normal) pushHeroUpdate(ctx, normal, 2);
  return replyFor(ctx, 12087, { c2o3de: 1, m2s3g: "解除链接成功", m2a3gic_id: toInt(magic.i2d, 0), n2o3rmal_id: toInt(rec.normalId, 0) });
}

function handle12088(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12088, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core } = s;
  const magic = findHero(core, ctx.data.m2a3gic_id);
  if (!magic) return replyFor(ctx, 12088, { c2o3de: 0, m2s3g: "英雄不存在" });
  const nextStep = toInt(magic.l2i3nk_weapon, 0) + 1;
  const tbl2 = readConfig(ctx.config, "h4e5ro_link_cfg")?.["2"] || {};
  const row = Object.values(tbl2).find(
    (r) => r && toInt(r.b2a3se_id, 0) === toInt(magic.b2a3se_id, 0) && toInt(r.s2t3ep, 0) === nextStep,
  );
  if (!row) return replyFor(ctx, 12088, { c2o3de: 0, m2s3g: "武魂已达上限", m2a3gic_id: toInt(magic.i2d, 0) });
  const cost = row.c2o3st ? parseGain(String(row.c2o3st)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12088, { c2o3de: 0, m2s3g: "强化材料不足", m2a3gic_id: toInt(magic.i2d, 0) });
  }
  magic.l2i3nk_weapon = nextStep;
  recalcHeroFc(magic, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, magic, 2);
  return replyFor(ctx, 12088, { c2o3de: 1, m2s3g: "强化成功", m2a3gic_id: toInt(magic.i2d, 0) });
}

function handle12089(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12089, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [] });
  const magic = findHero(s.core, ctx.data.m2a3gic_id);
  const normal = findHero(s.core, ctx.data.n2o3rmal_id);
  if (!magic || !normal) return replyFor(ctx, 12089, { c2o3de: 0, m2s3g: "英雄不存在", l2i3st: [] });
  const preview = {
    ...magic,
    l2e3vel: Math.max(toInt(magic.l2e3vel, 1), toInt(normal.l2e3vel, 1)),
    s2t3ar: Math.max(toInt(magic.s2t3ar, 1), toInt(normal.s2t3ar, 1)),
    s2t3age: Math.max(toInt(magic.s2t3age, 0), toInt(normal.s2t3age, 0)),
    c2o3lor: Math.max(toInt(magic.c2o3lor, 3), toInt(normal.c2o3lor, 3)),
  };
  return replyFor(ctx, 12089, { c2o3de: 1, m2s3g: "ok", l2i3st: [heroView(preview, ctx.config)] });
}

// ---------- Henshin / Trammels (12094..12097) ----------

function handle12094(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12094, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const items = (Array.isArray(ctx.data.u2s3e_item_list) ? ctx.data.u2s3e_item_list : [])
    .map((x) => ({ id: toInt(x?.i2t3em_id, 0), num: toInt(x?.n2u3m, 0) }))
    .filter((x) => x.id > 0 && x.num > 0);
  if (!items.length) return replyFor(ctx, 12094, { c2o3de: 0, m2s3g: "未选择道具" });
  const tbl3 = readConfig(ctx.config, "h4e5nshin_cfg")?.["3"] || {};
  let gainExp = 0;
  for (const it of items) {
    const row = tbl3[String(it.id)];
    gainExp += (row ? toInt(row.a2d3d_exp, 1) : 1) * it.num;
  }
  if (!consumeRewards(core, items, ctx.config)) {
    return replyFor(ctx, 12094, { c2o3de: 0, m2s3g: "道具不足" });
  }
  const h = ext.henshin;
  h.julingExp = toInt(h.julingExp, 0) + gainExp;
  h.julingAccExp = toInt(h.julingAccExp, 0) + gainExp;
  const tbl2 = readConfig(ctx.config, "h4e5nshin_cfg")?.["2"] || {};
  while (true) {
    const curLvl = toInt(h.julingLvl, 0);
    const nextCfg = tbl2[String(curLvl + 1)];
    const need = nextCfg ? toInt(nextCfg.e2x3p, 0) : 0;
    if (need <= 0 || h.julingExp < need) break;
    h.julingExp -= need;
    h.julingLvl = curLvl + 1;
  }
  savePlayerState(ctx);
  return replyFor(ctx, 12094, {
    c2o3de: 1,
    m2s3g: "聚灵成功",
    j2u3_ling_lvl: h.julingLvl,
    j2u3_ling_exp: h.julingExp,
    j2u3_ling_acc_exp: h.julingAccExp,
  });
}

function handle12095(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12095, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const tid = toInt(ctx.data.t2r3ammels_id, 0);
  const h = ext.henshin;
  const curStar = toInt(h.trammels[String(tid)], 0);
  const tbl4 = readConfig(ctx.config, "h4e5nshin_cfg")?.["4"] || {};
  const row = Object.values(tbl4).find((r) => r && toInt(r.i2d, 0) === tid && toInt(r.s2t3ar, -1) === curStar);
  if (!row) return replyFor(ctx, 12095, { c2o3de: 0, m2s3g: "羁绊配置不存在", t2r3ammels_id: tid, h2e3nshin_lvl: toInt(h.henshinLvl, 0) });
  const cost = row.l2o3ss ? parseGain(String(row.l2o3ss)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12095, { c2o3de: 0, m2s3g: "羁绊材料不足", t2r3ammels_id: tid, h2e3nshin_lvl: toInt(h.henshinLvl, 0) });
  }
  h.trammels[String(tid)] = curStar + 1;
  const addLvl = Math.max(1, toInt(row.a2d3d_henshin_lvl, 1));
  h.henshinLvl = toInt(h.henshinLvl, 0) + addLvl;
  savePlayerState(ctx);
  return replyFor(ctx, 12095, { c2o3de: 1, m2s3g: "升星成功", t2r3ammels_id: tid, h2e3nshin_lvl: h.henshinLvl });
}

function handle12096(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12096, { c2o3de: 0, m2s3g: "未进入角色" });
  const { ext } = s;
  const group = toInt(ctx.data.g2r3oup, 0);
  const hid = toInt(ctx.data.h2e3nshin_id, 0);
  if (group <= 0 || hid <= 0) return replyFor(ctx, 12096, { c2o3de: 0, m2s3g: "参数错误" });
  const h = ext.henshin;
  if (h.acts.includes(hid)) return replyFor(ctx, 12096, { c2o3de: 0, m2s3g: "已激活", g2r3oup: group, h2e3nshin_id: hid });
  h.acts.push(hid);
  const gKey = String(group);
  h.groupTimes[gKey] = toInt(h.groupTimes[gKey], 0) + 1;
  savePlayerState(ctx);
  return replyFor(ctx, 12096, { c2o3de: 1, m2s3g: "激活成功", g2r3oup: group, h2e3nshin_id: hid });
}

function handle12097(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12097, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const group = toInt(ctx.data.g2r3oup, 0);
  const tbl6 = readConfig(ctx.config, "h4e5nshin_cfg")?.["6"] || {};
  const row = tbl6[String(group)];
  const h = ext.henshin;
  const gKey = String(group);
  if (toInt(h.groupFree[gKey], 0) > 0) {
    h.groupFree[gKey] = toInt(h.groupFree[gKey], 0) - 1;
  } else {
    const cost = row && row.r2e3set_cost ? parseGain(String(row.r2e3set_cost)) : [];
    if (cost.length && !consumeRewards(core, cost, ctx.config)) {
      return replyFor(ctx, 12097, { c2o3de: 0, m2s3g: "星钻不足", g2r3oup: group });
    }
  }
  const tbl5 = readConfig(ctx.config, "h4e5nshin_cfg")?.["5"] || {};
  h.acts = h.acts.filter((id) => {
    const r = tbl5[String(id)];
    return !r || toInt(r.g2r3oup, 0) !== group;
  });
  h.groupTimes[gKey] = 0;
  savePlayerState(ctx);
  ctx.send(12093, henshinStateView(ext));
  return replyFor(ctx, 12097, { c2o3de: 1, m2s3g: "重置成功", g2r3oup: group });
}

// ---------- Lord / Player Equipment Slots 1..12 (12100..12108) ----------

function handle12100(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12100, { p2o3s_list: [] });
  return replyFor(ctx, 12100, { p2o3s_list: lordEquipListView(s.ext) });
}

function handle12101(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12101, { r2e3s: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const pos = toInt(ctx.data.p2o3s, 0);
  if (pos < 1 || pos > 12) return replyFor(ctx, 12101, { p2o3s: pos, r2e3s: 0, m2s3g: "装备槽位错误" });
  const slot = ext.lordEquips.slots[String(pos)] || (ext.lordEquips.slots[String(pos)] = { p2o3s: pos, i2d: 0, b2a3se_id: 0, e2x3attr: [], p2o3s_level: 0, f2i3re_big_level: 0, f2i3re_small_level: 0 });
  const maxLev = toInt(getTableConst(ctx.config, "h4e5ro_equip_cfg", "1", "max_lev", 1000), 1000);
  const nextLev = toInt(slot.p2o3s_level, 0) + 1;
  if (nextLev > maxLev) return replyFor(ctx, 12101, { p2o3s: pos, r2e3s: 0, m2s3g: "已达最高强化等级" });
  const ruleId = toInt(readConfig(ctx.config, "h4e5ro_equip_cfg")?.["2"]?.[String(pos)]?.r2u3le_id, 1);
  const tbl3 = readConfig(ctx.config, "h4e5ro_equip_cfg")?.["3"] || {};
  const row = Object.values(tbl3).find((r) => r && toInt(r.r2u3le_id, 0) === ruleId && toInt(r.l2e3vel, -1) === nextLev);
  const cost = row && row.c2o3st ? parseGain(String(row.c2o3st)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12101, { p2o3s: pos, r2e3s: 0, m2s3g: "强化材料不足" });
  }
  slot.p2o3s_level = nextLev;
  savePlayerState(ctx);
  return replyFor(ctx, 12101, { p2o3s: pos, r2e3s: 1, m2s3g: "强化成功" });
}

function handle12102(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12102, { r2e3s: 0, m2s3g: "未进入角色" });
  const now = nowSec();
  s.ext.lordEquips.lastBuildTime = now;
  savePlayerState(ctx);
  return replyFor(ctx, 12102, { r2e3s: 1, m2s3g: "ok" });
}

function wearLordEquipSlot(core, ext, config, pos, uid) {
  if (pos < 1 || pos > 12) return { ok: false, msg: "装备槽位错误" };
  const item = findBagItem(core, uid);
  if (!item) return { ok: false, msg: "装备不存在" };
  const baseId = toInt(item.b2a3se_id, 0);
  if (![5, 33, 34].includes(itemClass(config, baseId))) return { ok: false, msg: "非装备道具" };
  const key = String(pos);
  const slot = ext.lordEquips.slots[key] || (ext.lordEquips.slots[key] = { p2o3s: pos, i2d: 0, b2a3se_id: 0, e2x3attr: [], p2o3s_level: 0, f2i3re_big_level: 0, f2i3re_small_level: 0 });
  if (toInt(slot.b2a3se_id, 0) > 0) {
    addBagItem(core, toInt(slot.b2a3se_id, 0), 1, config, { forceNew: true, allowOverflow: true });
  }
  removeBagItem(core, uid, 1);
  slot.i2d = uid;
  slot.b2a3se_id = baseId;
  slot.e2x3attr = Array.isArray(item.e2x3attr) ? item.e2x3attr : [];
  return { ok: true, msg: "穿戴成功" };
}

function handle12103(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12103, { r2e3s: 0, m2s3g: "未进入角色" });
  const pos = toInt(ctx.data.p2o3s, 0);
  const uid = toInt(ctx.data.i2t3em_id, 0);
  const res = wearLordEquipSlot(s.core, s.ext, ctx.config, pos, uid);
  if (res.ok) savePlayerState(ctx);
  return replyFor(ctx, 12103, { p2o3s: pos, i2t3em_id: uid, r2e3s: res.ok ? 1 : 0, m2s3g: res.msg });
}

function handle12104(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12104, { r2e3s: 0, m2s3g: "未进入角色" });
  const pos = toInt(ctx.data.p2o3s, 0);
  const targets = pos === 0 ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : (pos >= 1 && pos <= 12 ? [pos] : []);
  if (!targets.length) return replyFor(ctx, 12104, { p2o3s: pos, r2e3s: 0, m2s3g: "装备槽位错误" });
  for (const p of targets) {
    const slot = s.ext.lordEquips.slots[String(p)];
    if (slot && toInt(slot.b2a3se_id, 0) > 0) {
      addBagItem(s.core, toInt(slot.b2a3se_id, 0), 1, ctx.config, { forceNew: true, allowOverflow: true });
      slot.i2d = 0;
      slot.b2a3se_id = 0;
      slot.e2x3attr = [];
    }
  }
  savePlayerState(ctx);
  return replyFor(ctx, 12104, { p2o3s: pos, r2e3s: 1, m2s3g: "卸下成功" });
}

function handle12105(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12105, { r2e3s: 0, m2s3g: "未进入角色" });
  const list = Array.isArray(ctx.data.p2o3s_list) ? ctx.data.p2o3s_list : [];
  if (!list.length) return replyFor(ctx, 12105, { r2e3s: 0, m2s3g: "未指定装备" });
  let worn = 0;
  for (const row of list) {
    const r = wearLordEquipSlot(s.core, s.ext, ctx.config, toInt(row?.p2o3s, 0), toInt(row?.i2t3em_id, 0));
    if (r.ok) worn++;
  }
  if (!worn) return replyFor(ctx, 12105, { r2e3s: 0, m2s3g: "无可穿戴装备" });
  savePlayerState(ctx);
  return replyFor(ctx, 12105, { r2e3s: 1, m2s3g: "穿戴成功" });
}

function handle12106(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12106, { r2e3s: 0, m2s3g: "未进入角色" });
  const uid = toInt(ctx.data.i2t3em_id, 0);
  const lock = toInt(ctx.data.i2s3_lock, 0) ? 1 : 0;
  if (!findBagItem(s.core, uid)) {
    return replyFor(ctx, 12106, { i2t3em_id: uid, i2s3_lock: 0, r2e3s: 0, m2s3g: "装备不存在" });
  }
  s.ext.lordEquips.locked[String(uid)] = lock;
  savePlayerState(ctx);
  return replyFor(ctx, 12106, { i2t3em_id: uid, i2s3_lock: lock, r2e3s: 1, m2s3g: lock ? "锁定成功" : "解锁成功" });
}

function handle12107(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12107, { r2e3s: 0, m2s3g: "未进入角色" });
  const list = Array.isArray(ctx.data.i2t3em_list) ? ctx.data.i2t3em_list : [];
  const ids = [...new Set(list.map((x) => toInt(x?.i2t3em_id, 0)).filter((x) => x > 0))];
  if (!ids.length) return replyFor(ctx, 12107, { r2e3s: 0, m2s3g: "未选择装备" });
  const cfg8 = readConfig(ctx.config, "h4e5ro_equip_cfg")?.["8"] || {};
  let gain = [];
  for (const uid of ids) {
    const it = findBagItem(s.core, uid);
    if (!it) return replyFor(ctx, 12107, { r2e3s: 0, m2s3g: "装备不存在" });
    if (toInt(s.ext.lordEquips.locked[String(uid)], 0) === 1 || toInt(s.ext.equipComb.locked[String(uid)], 0) === 1) {
      return replyFor(ctx, 12107, { r2e3s: 0, m2s3g: "包含已锁定装备" });
    }
    const baseId = toInt(it.b2a3se_id, 0);
    const def = itemConfig(ctx.config, baseId);
    const row = Object.values(cfg8).find((r) => r && toInt(r.p2o3s, 0) === toInt(def?.s2u3bclass, 0) && toInt(r.c2o3lor, 0) === toInt(def?.c2o3lor, 0) && toInt(r.s2t3ar, 0) === toInt(def?.s2t3ar, 0));
    gain = mergeRewards(gain, row && row.g2a3in ? parseGain(String(row.g2a3in)) : [{ id: 20110201, num: 1 }]);
  }
  for (const uid of ids) {
    removeBagItem(s.core, uid, 1);
    delete s.ext.lordEquips.locked[String(uid)];
    delete s.ext.equipComb.locked[String(uid)];
  }
  if (gain.length) grantRewards(s.core, gain, ctx.config);
  savePlayerState(ctx);
  return replyFor(ctx, 12107, { r2e3s: 1, m2s3g: "熔炼成功" });
}

function handle12108(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12108, { r2e3s: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const pos = toInt(ctx.data.p2o3s, 0);
  if (pos < 1 || pos > 12) return replyFor(ctx, 12108, { p2o3s: pos, r2e3s: 0, m2s3g: "装备槽位错误" });
  const slot = ext.lordEquips.slots[String(pos)] || (ext.lordEquips.slots[String(pos)] = { p2o3s: pos, i2d: 0, b2a3se_id: 0, e2x3attr: [], p2o3s_level: 0, f2i3re_big_level: 0, f2i3re_small_level: 0 });
  const maxBig = toInt(getTableConst(ctx.config, "h4e5ro_equip_cfg", "1", "max_fire_big_level", 20), 20);
  const maxSmall = toInt(getTableConst(ctx.config, "h4e5ro_equip_cfg", "1", "max_fire_small_level", 4), 4);
  let nextBig = toInt(slot.f2i3re_big_level, 0);
  let nextSmall = toInt(slot.f2i3re_small_level, 0) + 1;
  if (nextSmall > maxSmall) {
    nextSmall = 0;
    nextBig += 1;
  }
  if (nextBig > maxBig) return replyFor(ctx, 12108, { p2o3s: pos, r2e3s: 0, m2s3g: "淬火已满级" });
  const fireRule = toInt(readConfig(ctx.config, "h4e5ro_equip_cfg")?.["2"]?.[String(pos)]?.f2i3re_rule_id, 1);
  const tbl11 = readConfig(ctx.config, "h4e5ro_equip_cfg")?.["11"] || {};
  const row = Object.values(tbl11).find(
    (r) => r && toInt(r.f2i3re_rule_id, 0) === fireRule && toInt(r.f2i3re_big_level, -1) === nextBig && toInt(r.f2i3re_small_level, -1) === nextSmall,
  );
  const cost = row && row.c2o3st ? parseGain(String(row.c2o3st)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12108, { p2o3s: pos, r2e3s: 0, m2s3g: "淬火材料不足" });
  }
  slot.f2i3re_big_level = nextBig;
  slot.f2i3re_small_level = nextSmall;
  savePlayerState(ctx);
  return replyFor(ctx, 12108, { p2o3s: pos, r2e3s: 1, m2s3g: "淬火成功" });
}

// ---------- Trial Heroes (12110, 12112..12114) ----------

function handle12110(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12110, { type: 0, trial_list: [] });
  const baseId = toInt(ctx.data.base_id, 0);
  if (baseId <= 0) {
    const list = Object.keys(s.ext.trials || {}).map((bid) => trialHeroView(ctx.config, s.ext, toInt(bid, 0), s.core));
    return replyFor(ctx, 12110, { type: 0, trial_list: list });
  }
  const cfg2 = readConfig(ctx.config, "yy_hero_trial_cfg")?.["2"] || {};
  const row = Object.values(cfg2).find((r) => r && toInt(r.h2e3ro_id, 0) === baseId);
  let type = 0;
  if (row && !s.ext.trials[String(baseId)]) {
    s.ext.trials[String(baseId)] = { startAt: nowSec(), linkId: 0, times: {} };
    type = 1;
    savePlayerState(ctx);
  }
  const list = s.ext.trials[String(baseId)] ? [trialHeroView(ctx.config, s.ext, baseId, s.core)] : [];
  return replyFor(ctx, 12110, { type, trial_list: list });
}

function handle12112(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12112, { code: 0, msg: "未进入角色" });
  const baseId = toInt(ctx.data.base_id, 0);
  const normalId = toInt(ctx.data.normal_id, 0);
  if (!s.ext.trials[String(baseId)]) return replyFor(ctx, 12112, { code: 0, msg: "试用英雄不存在", base_id: baseId, normal_id: normalId });
  if (!findHero(s.core, normalId)) return replyFor(ctx, 12112, { code: 0, msg: "链接英雄不存在", base_id: baseId, normal_id: normalId });
  s.ext.trials[String(baseId)].linkId = normalId;
  savePlayerState(ctx);
  return replyFor(ctx, 12112, { code: 1, msg: "链接成功", base_id: baseId, normal_id: normalId });
}

function handle12113(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12113, { code: 0, msg: "未进入角色" });
  const baseId = toInt(ctx.data.base_id, 0);
  const rec = s.ext.trials[String(baseId)];
  if (!rec) return replyFor(ctx, 12113, { code: 0, msg: "试用英雄不存在", base_id: baseId, normal_id: 0 });
  const prevNormal = toInt(rec.linkId, 0);
  rec.linkId = 0;
  savePlayerState(ctx);
  return replyFor(ctx, 12113, { code: 1, msg: "解除成功", base_id: baseId, normal_id: prevNormal });
}

function handle12114(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12114, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [] });
  const baseId = toInt(ctx.data.base_id, 0);
  const normalId = toInt(ctx.data.normal_id, 0);
  const view = trialHeroView(ctx.config, s.ext, baseId, s.core);
  const normal = findHero(s.core, normalId);
  if (normal) {
    view.l2e3vel = Math.max(view.l2e3vel, toInt(normal.l2e3vel, 1));
    view.s2t3ar = Math.max(view.s2t3ar, toInt(normal.s2t3ar, 1));
    view.s2t3age = Math.max(view.s2t3age, toInt(normal.s2t3age, 0));
  }
  return replyFor(ctx, 12114, { c2o3de: 1, m2s3g: "ok", l2i3st: [view] });
}

// ---------- God Hall (12201) ----------

function handle12201(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12201, { r2e3s: 0, m2s3g: "未进入角色" });
  const { core, ext } = s;
  const baseId = toInt(ctx.data.b2a3se_id, 0);
  const tbl4 = readConfig(ctx.config, "g4o5d_hall_cfg")?.["4"] || {};
  const curStep = toInt(ext.godHall[String(baseId)], 0);
  const nextRow = Object.values(tbl4).find((r) => r && toInt(r.b2a3se_id, 0) === baseId && toInt(r.s2t3ep, -1) === curStep + 1);
  if (!nextRow) return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "已达最高神格阶数" });
  const selectIds = [...new Set(
    (Array.isArray(ctx.data.s2e3lect_list) ? ctx.data.s2e3lect_list : [])
      .map((x) => toInt(x?.c2o3st_id, 0))
      .filter((id) => id > 0),
  )];
  const needCount = toInt(nextRow.c2o3st, 0);
  if (selectIds.length < needCount) {
    return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "消耗英雄数量不足" });
  }
  const useIds = selectIds.slice(0, Math.max(needCount, selectIds.length));
  if (core.heroes.list.length - useIds.length < 1) {
    return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "至少保留一名英雄" });
  }
  const fodder = [];
  for (const hid of useIds) {
    const h = findHero(core, hid);
    if (!h) return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "消耗英雄不存在" });
    if (toInt(h.l2o3ck, 0) === 1) return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "消耗英雄已锁定" });
    if (isHeroDeployed(ext, hid)) return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 0, m2s3g: "消耗英雄已上阵" });
    fodder.push(h);
  }
  const deletedList = [];
  for (const h of fodder) {
    for (const eq of h.e2q3uip_list || []) {
      const bid = toInt(eq?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(eq.e2x3attr) ? eq.e2x3attr : [] });
    }
    for (const rn of h.r2u3ne_list || []) {
      const bid = toInt(rn?.b2a3se_id, 0);
      if (bid > 0) addBagItem(core, bid, 1, ctx.config, { forceNew: true, allowOverflow: true, exattr: Array.isArray(rn.e2x3attr) ? rn.e2x3attr : [] });
    }
    deletedList.push(heroView(h, ctx.config));
    const idx = core.heroes.list.indexOf(h);
    if (idx >= 0) core.heroes.list.splice(idx, 1);
  }
  ext.godHall[String(baseId)] = curStep + 1;
  savePlayerState(ctx);
  if (deletedList.length && typeof ctx.send === "function") {
    try { ctx.send(12002, { f2l3ag: 0, l2i3st: deletedList }); } catch { /* ignore */ }
  }
  ctx.send(12200, { g2o3d_list: godHallListView(ext, ctx.config) });
  return replyFor(ctx, 12201, { b2a3se_id: baseId, r2e3s: 1, m2s3g: "晋升成功" });
}

// ---------- Yinghun (12210..12212) ----------

function handle12210(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12210, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12210, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  if (toInt(hero.y2h3_active, 0) === 1) return replyFor(ctx, 12210, { c2o3de: 0, m2s3g: "英魂已激活", i2d: toInt(hero.i2d, 0) });
  const minStar = toInt(getTableConst(ctx.config, "h4e5ro_yinghun_cfg", "1", "star", 16), 16);
  if (toInt(hero.s2t3ar, 1) < minStar) {
    return replyFor(ctx, 12210, { c2o3de: 0, m2s3g: "英雄星级不足", i2d: toInt(hero.i2d, 0) });
  }
  const lossRaw = getTableConst(ctx.config, "h4e5ro_yinghun_cfg", "1", "wake_loss", "[{20140104,1}]");
  const cost = parseGain(String(lossRaw));
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12210, { c2o3de: 0, m2s3g: "英魂激活材料不足", i2d: toInt(hero.i2d, 0) });
  }
  hero.y2h3_active = 1;
  hero.y2h3_level = 1;
  hero.y2h3_star = 0;
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12210, { c2o3de: 1, m2s3g: "激活成功", i2d: toInt(hero.i2d, 0) });
}

function handle12211(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12211, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12211, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  if (toInt(hero.y2h3_active, 0) !== 1) return replyFor(ctx, 12211, { c2o3de: 0, m2s3g: "英魂未激活", i2d: toInt(hero.i2d, 0) });
  const maxLevGlobal = toInt(getTableConst(ctx.config, "h4e5ro_yinghun_cfg", "1", "max_lev", 300), 300);
  const starRow = readConfig(ctx.config, "h4e5ro_yinghun_cfg")?.["3"]?.[String(toInt(hero.y2h3_star, 0))];
  const starMaxLev = starRow ? toInt(starRow.l2e3vel_max, maxLevGlobal) : maxLevGlobal;
  const nextLev = toInt(hero.y2h3_level, 1) + 1;
  if (nextLev > Math.min(maxLevGlobal, starMaxLev)) {
    return replyFor(ctx, 12211, { c2o3de: 0, m2s3g: "需先提升英魂星级", i2d: toInt(hero.i2d, 0) });
  }
  const lvRow = readConfig(ctx.config, "h4e5ro_yinghun_cfg")?.["2"]?.[String(nextLev)];
  const cost = lvRow && lvRow.l2o3ss ? parseGain(String(lvRow.l2o3ss)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12211, { c2o3de: 0, m2s3g: "英魂升级材料不足", i2d: toInt(hero.i2d, 0) });
  }
  hero.y2h3_level = nextLev;
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12211, { c2o3de: 1, m2s3g: "升级成功", i2d: toInt(hero.i2d, 0) });
}

function handle12212(ctx) {
  const s = ensureHeroExt(ctx.player, ctx.config);
  if (!s) return replyFor(ctx, 12212, { c2o3de: 0, m2s3g: "未进入角色" });
  const { core } = s;
  const hero = findHero(core, ctx.data.i2d);
  if (!hero) return replyFor(ctx, 12212, { c2o3de: 0, m2s3g: "英雄不存在", i2d: toInt(ctx.data.i2d, 0) });
  if (toInt(hero.y2h3_active, 0) !== 1) return replyFor(ctx, 12212, { c2o3de: 0, m2s3g: "英魂未激活", i2d: toInt(hero.i2d, 0) });
  const curStar = toInt(hero.y2h3_star, 0);
  const starRow = readConfig(ctx.config, "h4e5ro_yinghun_cfg")?.["3"]?.[String(curStar)];
  if (!starRow || !toInt(starRow.n2e3xt_star, 0)) {
    return replyFor(ctx, 12212, { c2o3de: 0, m2s3g: "英魂已满星", i2d: toInt(hero.i2d, 0) });
  }
  const cost = starRow.l2o3ss ? parseGain(String(starRow.l2o3ss)) : [];
  if (cost.length && !consumeRewards(core, cost, ctx.config)) {
    return replyFor(ctx, 12212, { c2o3de: 0, m2s3g: "英魂升星材料不足", i2d: toInt(hero.i2d, 0) });
  }
  hero.y2h3_star = toInt(starRow.n2e3xt_star, curStar + 1);
  recalcHeroFc(hero, ctx.config);
  savePlayerState(ctx);
  pushHeroUpdate(ctx, hero, 2);
  return replyFor(ctx, 12212, { c2o3de: 1, m2s3g: "升星成功", i2d: toInt(hero.i2d, 0) });
}

export const GROWTH_HERO_EXT_HANDLERS = [
  { id: 12062, fn: handle12062, status: "implemented", path: HERO_EXT_PATH, note: "获取将星/符文总览状态" },
  { id: 12063, fn: handle12063, status: "implemented", path: HERO_EXT_PATH, note: "激活将星符文（按 h4e5ro_jiangxing_cfg[2] 扣道具）" },
  { id: 12064, fn: handle12064, status: "implemented", path: HERO_EXT_PATH, note: "将星符文升星（按 h4e5ro_jiangxing_cfg[3] 扣材料）" },
  { id: 12065, fn: handle12065, status: "partial", path: HERO_EXT_PATH, note: "符文道具分解（移除背包道具并按固定比例返还金币）" },
  { id: 12066, fn: handle12066, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：购买将星槽位（按 h4e5ro_jiangxing_cfg[1] 扣星钻）" },
  { id: 12067, fn: handle12067, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：保存将星符文方案" },
  { id: 12068, fn: handle12068, status: "implemented", path: HERO_EXT_PATH, note: "英雄穿戴/卸下/替换将星符文" },
  { id: 12069, fn: handle12069, status: "implemented", path: HERO_EXT_PATH, note: "英雄一键穿戴/卸下将星符文" },
  { id: 12071, fn: handle12071, status: "implemented", path: HERO_EXT_PATH, note: "获取绘卷与星图完整状态" },
  { id: 12072, fn: handle12072, status: "implemented", path: HERO_EXT_PATH, note: "获取绘卷列表" },
  { id: 12073, fn: handle12073, status: "implemented", path: HERO_EXT_PATH, note: "获取星图节点与星辉余额" },
  { id: 12075, fn: handle12075, status: "implemented", path: HERO_EXT_PATH, note: "激活星图节点（校验前置节点并扣 h4e5ro_emaki_cfg[5] 消耗）" },
  { id: 12076, fn: handle12076, status: "implemented", path: HERO_EXT_PATH, note: "重置星图（校验冷却与费用，返还已投入星辉）" },
  { id: 12077, fn: handle12077, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：查询星辉余额" },
  { id: 12078, fn: handle12078, status: "implemented", path: HERO_EXT_PATH, note: "获取线索/推荐阵容图鉴状态（r4e5c_camp_cfg）" },
  { id: 12079, fn: handle12079, status: "implemented", path: HERO_EXT_PATH, note: "领取线索/推荐阵容图鉴奖励（r4e5c_camp_cfg[3]）" },
  { id: 12080, fn: handle12080, status: "partial", path: HERO_EXT_PATH, note: "阵容光环/阵营共鸣匹配（基于 h4e5ro_cfg[7] 同系数量规则估算）" },
  { id: 12081, fn: handle12081, status: "implemented", path: HERO_EXT_PATH, note: "英雄觉醒节点激活（校验 wake_up_star，扣 h4e5ro_cfg[17] 材料并解锁技能）" },
  { id: 12082, fn: handle12082, status: "implemented", path: HERO_EXT_PATH, note: "切换英雄觉醒技能" },
  { id: 12083, fn: handle12083, status: "implemented", path: HERO_EXT_PATH, note: "查询英雄觉醒技能选择" },
  { id: 12086, fn: handle12086, status: "implemented", path: HERO_EXT_PATH, note: "神魔/普通英雄链接（同步星级等级并备份原属性）" },
  { id: 12087, fn: handle12087, status: "implemented", path: HERO_EXT_PATH, note: "解除英雄链接（按 h4e5ro_link_cfg[1] 扣费并恢复原属性）" },
  { id: 12088, fn: handle12088, status: "implemented", path: HERO_EXT_PATH, note: "强化链接武魂阶数（按 h4e5ro_link_cfg[2] 扣材料）" },
  { id: 12089, fn: handle12089, status: "implemented", path: HERO_EXT_PATH, note: "预览英雄链接后属性" },
  { id: 12090, fn: handle12090, status: "implemented", path: HERO_EXT_PATH, note: "获取将星共鸣阶数与注入进度" },
  { id: 12091, fn: handle12091, status: "implemented", path: HERO_EXT_PATH, note: "注入将星共鸣材料" },
  { id: 12092, fn: handle12092, status: "implemented", path: HERO_EXT_PATH, note: "将星共鸣突破（按 h4e5ro_jiangxing_cfg[9] 校验进度并升阶）" },
  { id: 12094, fn: handle12094, status: "implemented", path: HERO_EXT_PATH, note: "幻化聚灵升级（按 h4e5nshin_cfg[2]/[3]）" },
  { id: 12095, fn: handle12095, status: "implemented", path: HERO_EXT_PATH, note: "幻化羁绊升星（按 h4e5nshin_cfg[4]）" },
  { id: 12096, fn: handle12096, status: "partial", path: HERO_EXT_PATH, note: "激活幻化节点（持久化记录，未强校验节点消耗）" },
  { id: 12097, fn: handle12097, status: "implemented", path: HERO_EXT_PATH, note: "重置幻化分组（按 h4e5nshin_cfg[6] 扣费并推送12093）" },
  { id: 12100, fn: handle12100, status: "implemented", path: HERO_EXT_PATH, note: "获取主角装备12槽位状态" },
  { id: 12101, fn: handle12101, status: "implemented", path: HERO_EXT_PATH, note: "主角装备槽位强化（按 h4e5ro_equip_cfg[2]/[3] 扣材料）" },
  { id: 12102, fn: handle12102, status: "partial", path: HERO_EXT_PATH, note: "主角装备打造冷却时间戳记录（未接入打造掉落池）" },
  { id: 12103, fn: handle12103, status: "implemented", path: HERO_EXT_PATH, note: "穿戴主角装备（旧装备退回背包）" },
  { id: 12104, fn: handle12104, status: "implemented", path: HERO_EXT_PATH, note: "卸下主角装备（pos=0 全卸）" },
  { id: 12105, fn: handle12105, status: "implemented", path: HERO_EXT_PATH, note: "一键批量穿戴主角装备" },
  { id: 12106, fn: handle12106, status: "implemented", path: HERO_EXT_PATH, note: "历史协议：锁定/解锁主角装备" },
  { id: 12107, fn: handle12107, status: "implemented", path: HERO_EXT_PATH, note: "批量熔炼主角装备（按 h4e5ro_equip_cfg[8] 返还，跳过锁定检查拒绝）" },
  { id: 12108, fn: handle12108, status: "implemented", path: HERO_EXT_PATH, note: "主角装备槽位淬火（按 h4e5ro_equip_cfg[11] 扣材料）" },
  { id: 12110, fn: handle12110, status: "implemented", path: HERO_EXT_PATH, note: "查询/激活试用英雄（yy_hero_trial_cfg[2]）" },
  { id: 12112, fn: handle12112, status: "implemented", path: HERO_EXT_PATH, note: "链接试用英雄与普通英雄" },
  { id: 12113, fn: handle12113, status: "implemented", path: HERO_EXT_PATH, note: "解除试用英雄链接" },
  { id: 12114, fn: handle12114, status: "implemented", path: HERO_EXT_PATH, note: "预览试用英雄链接后属性" },
  { id: 12201, fn: handle12201, status: "implemented", path: HERO_EXT_PATH, note: "神格殿堂晋升（按 g4o5d_hall_cfg[4] 扣英雄并推送12200）" },
  { id: 12210, fn: handle12210, status: "implemented", path: HERO_EXT_PATH, note: "激活英雄英魂（按 h4e5ro_yinghun_cfg[1] 校验星级与材料）" },
  { id: 12211, fn: handle12211, status: "implemented", path: HERO_EXT_PATH, note: "英魂升级（按 h4e5ro_yinghun_cfg[2]/[3] 校验星级上限并扣材料）" },
  { id: 12212, fn: handle12212, status: "implemented", path: HERO_EXT_PATH, note: "英魂升星（按 h4e5ro_yinghun_cfg[3] 扣材料）" },
];
