// Player/City/Misc Ext — 玩家资料/装扮/红点/背包碎片与合成/兑换码/推送开关（22 个 handler）
// 复用 core/player.js 已导出但未注册的 bubbleList/iconList/frameList/titleList/profileInfo/saveRed。
import {
  ensureCore,
  toInt,
  heroPower,
  readConfig,
  parseGain,
  findBagItem,
  removeBagItem,
  bagCount,
  removeBagByBase,
  addBagItem,
  addHeroByBase,
  itemConfig,
  grantRewards,
  consumeCurrency,
  addCurrency,
  getCurrency,
  bagItemView,
  bagTypeForBase,
} from "../core/state.js";
import { calcJxTotalFc } from "./hero-ext-common.js";
import { ARCH_STATE } from "../core/city-logic.js";
import {
  bubbleList,
  iconList,
  frameList,
  titleList,
  profileInfo,
  saveRed,
  playerInfo,
} from "../core/player.js";
import {
  getBucket,
  savePlayer,
  nowSec,
  toNum,
  clampInt,
  safePlayerBrief,
} from "../ext-helpers.js";

const PATH = "systems/core-ext/misc-ext-player.js";

const LOCAL_CDKS = Object.freeze({
  WELCOME2026: [{ id: 1, num: 500 }, { id: 2, num: 50000 }],
  PIXELCITY: [{ id: 1, num: 300 }, { id: 20110201, num: 10 }],
  VIPGIFT: [{ id: 1, num: 200 }, { id: 20110104, num: 5 }],
});

function playerBucket(player) {
  return getBucket(player, "miscExt", "player", () => ({
    redeemedCdks: [],
    lastChargeCheck: null,
    ack11126At: 0,
    pushToken: "",
    pushSwitches: {},
    popupQueries: [],
  }));
}

function push11101(ctx) {
  if (!ctx || typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch { /* ignore */ }
}

function pushBagSync(ctx, removed, changed) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const core = ctx.player?.state?.core;
    const remByType = new Map();
    for (const it of removed) {
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!remByType.has(t)) remByType.set(t, []);
      remByType.get(t).push({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) });
    }
    for (const [t, l2i3st] of remByType) ctx.send(11304, { t2y3pe: t, l2i3st });
    const chgByType = new Map();
    for (const it of changed) {
      if (!it || !core || !findBagItem(core, it.i2d)) continue;
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!chgByType.has(t)) chgByType.set(t, []);
      chgByType.get(t).push(bagItemView(it));
    }
    for (const [t, l2i3st] of chgByType) ctx.send(11303, { t2y3pe: t, l2i3st });
  } catch { /* ignore */ }
}

export function findTargetPlayer(ctx, targetId) {
  const tid = toNum(targetId, 0);
  if (!tid || tid === toNum(ctx.player?.id, 0)) return ctx.player;
  if (ctx.store && typeof ctx.store.getPlayer === "function") {
    const found = ctx.store.getPlayer(tid);
    if (found) return found;
  }
  return null;
}

function mapHeroView(h, owner, heroExt = null, gearState = null) {
  const jxRunes = heroExt?.jx?.runes || {};
  const jxList = Array.isArray(h?.j2x3_list)
    ? h.j2x3_list.map((e) => {
      const jid = toInt(e?.j2x3_id, 0);
      const r = jxRunes[String(jid)];
      return {
        j2x3_id: jid,
        p2o3s: toInt(e?.p2o3s, 0),
        j2x3_star: Math.max(toInt(e?.j2x3_star, 0), toInt(r?.s2t3ar, 0)),
      };
    })
    : [];
  const gearList = [];
  if (Array.isArray(h?.g2e3ar_list) && h.g2e3ar_list.length > 0) {
    for (const g of h.g2e3ar_list) gearList.push(g);
  } else if (gearState?.gears) {
    const hid = toInt(h?.i2d, 0);
    for (const g of Object.values(gearState.gears)) {
      const hit = (g?.h2e3ro_list || []).find((x) => toInt(x?.h2e3ro_id, 0) === hid);
      if (hit) {
        gearList.push({
          g2e3ar_id: toInt(g.i2d, 0),
          g2e3ar_pos: toInt(hit.p2o3s, 1),
          g2e3ar_star: toInt(g.s2t3ar, 0),
          g2e3ar_lev: toInt(g.l2e3v, 1),
        });
      }
    }
  }
  return {
    i2d: toInt(h?.i2d, 0),
    b2a3se_id: toInt(h?.b2a3se_id, 0),
    s2t3age: toInt(h?.s2t3age, 0),
    l2e3vel: Math.max(1, toInt(h?.l2e3vel, 1)),
    c2o3lor: toInt(h?.c2o3lor, 3),
    c2a3reer: toInt(h?.c2a3reer, 1),
    r2e3alm: toInt(h?.r2e3alm, 1),
    s2t3ar: Math.max(1, toInt(h?.s2t3ar, 1)),
    f2c: toNum(h?.f2c, 0),
    a2t3tr_list: Array.isArray(h?.a2t3tr_list) ? h.a2t3tr_list : [],
    r2a3nk: toInt(h?.r2a3nk, 0),
    r2u3ne_list: Array.isArray(h?.r2u3ne_list) ? h.r2u3ne_list : [],
    p2l3ayer_name: String(owner?.name || ""),
    p2l3ayer_id: toNum(owner?.id, 0),
    j2x3_list: jxList,
    l2i3nk_id: toInt(h?.l2i3nk_id, 0),
    l2i3nk_weapon: toInt(h?.l2i3nk_weapon, 0),
    g2e3ar_list: gearList,
    e2x3tra_attr: Array.isArray(h?.e2x3tra_attr) ? h.e2x3tra_attr : [],
    y2h3_active: toInt(h?.y2h3_active, 0),
    y2h3_level: toInt(h?.y2h3_level, 0),
    y2h3_star: toInt(h?.y2h3_star, 0),
  };
}

function sumAttrEntries(list) {
  let sum = 0;
  for (const a of list || []) {
    sum += Math.max(0, toNum(a?.v2a3l ?? a?.v2a3lue ?? a?.v ?? a?.val, 0));
  }
  return sum;
}

function cityProsperityScore(target, core) {
  const fromCur = getCurrency(core, "prosperity");
  let fromBuildings = 0;
  const buildings = target?.state?.battle?.city?.buildings || target?.state?.city?.buildings;
  if (Array.isArray(buildings)) {
    for (const b of buildings) {
      if (toInt(b?.state, 0) >= ARCH_STATE.USE) {
        fromBuildings += Math.max(0, toInt(b?.prosperity, 0));
      }
    }
  }
  const prospLv = Math.max(0, toInt(target?.state?.miscExt?.city?.prosperityLv, 0));
  return {
    prosperity: Math.max(fromCur, fromBuildings),
    prosperityLv: prospLv,
    fc: Math.max(fromCur, fromBuildings) * 2 + prospLv * 500,
  };
}

function parseKvAttrMap(obj) {
  const out = [];
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      const key = toInt(k, 0);
      const val = toInt(v, 0);
      if (key > 0 && val > 0) out.push({ k2e3y: key, v2a3l: val });
    }
  }
  return out;
}

export function computePowerBreakdown(target, config) {
  const r = ensureCore(target, config);
  const core = r?.core || {};
  const state = target?.state || {};
  const heroExt = state.heroExt && typeof state.heroExt === "object" ? state.heroExt : {};
  const growthExt = state.growthExt && typeof state.growthExt === "object" ? state.growthExt : {};
  const army = state.guildwar?.army && typeof state.guildwar.army === "object" ? state.guildwar.army : {};
  const brief = safePlayerBrief(target);

  // 1) Heroes (and hero-attached equips / runes / awakenings / yinghun)
  const allHeroes = Array.isArray(core.heroes?.list) ? core.heroes.list : [];
  const heroes = allHeroes.slice(0, 6);
  const gearState = growthExt.gear && typeof growthExt.gear === "object" ? growthExt.gear : null;
  let heroFc = 0;
  let heroEquipFc = 0;
  let awakenFc = 0;
  const awakenList = [];
  let yhActiveCount = 0;
  let yhLevelSum = 0;

  for (const h of allHeroes) {
    const hPow = Math.max(toNum(h?.f2c, 0), heroPower(h, config));
    heroFc += hPow;
    for (const eq of Array.isArray(h?.e2q3uip_list) ? h.e2q3uip_list : []) {
      heroEquipFc += Math.max(1, toInt(eq?.p2o3s_level, 1)) * 120 + sumAttrEntries(eq?.e2x3attr);
    }
    const awkArr = Array.isArray(h?.a2w3aken) ? h.a2w3aken : [];
    if (awkArr.length > 0) {
      awakenFc += awkArr.length * 800;
      awakenList.push({
        h2e3ro_id: toInt(h?.i2d, 0),
        a2w3aken: awkArr.map((a, idx) => ({
          a2w3aken_pos: toInt(a?.a2w3aken_pos, idx + 1),
          a2w3aken_id: toInt(a?.a2w3aken_id ?? a, 0),
        })),
      });
    }
    if (toInt(h?.y2h3_active, 0) > 0) {
      yhActiveCount++;
      yhLevelSum += Math.max(0, toInt(h?.y2h3_level, 0));
    }
  }
  const y2h3_average_lvl = yhActiveCount > 0 ? Math.floor(yhLevelSum / yhActiveCount) : 0;

  // 2) Lord equips (slots 1..12) + equipComb
  const equipList = [];
  let lordEquipFc = 0;
  const lordSlots = heroExt.lordEquips?.slots && typeof heroExt.lordEquips.slots === "object"
    ? heroExt.lordEquips.slots
    : {};
  for (let p = 1; p <= 12; p++) {
    const slot = lordSlots[String(p)];
    if (!slot) continue;
    const baseId = toInt(slot.b2a3se_id, 0);
    const posLv = toInt(slot.p2o3s_level, 0);
    const fireBig = toInt(slot.f2i3re_big_level, 0);
    const fireSmall = toInt(slot.f2i3re_small_level, 0);
    if (baseId > 0 || posLv > 0 || fireBig > 0 || fireSmall > 0) {
      const attrs = Array.isArray(slot.e2x3attr) ? slot.e2x3attr : [];
      equipList.push({
        p2o3s: p,
        i2d: toInt(slot.i2d, 0),
        b2a3se_id: baseId,
        e2x3attr: attrs,
        p2o3s_level: posLv,
      });
      lordEquipFc += (baseId > 0 ? 300 : 0) + posLv * 150 + (fireBig * 5 + fireSmall) * 100 + sumAttrEntries(attrs);
    }
  }
  const equipCombLev = Math.max(0, toInt(heroExt.equipComb?.lev, 0));
  const equipFc = heroEquipFc + lordEquipFc + equipCombLev * 200;

  // 3) Hero fashions (power bonus from h4e5ro_fashion_cfg[1] attrs)
  let fashionFc = 0;
  const fashions = heroExt.fashions && typeof heroExt.fashions === "object" ? heroExt.fashions : {};
  const fashionCfg = readConfig(config, "h4e5ro_fashion_cfg")?.["1"] || {};
  const fashionByIdStar = new Map();
  for (const row of Object.values(fashionCfg)) {
    if (!row) continue;
    const fid = toInt(row.f2a3shion_id, 0);
    const st = toInt(row.s2t3ar, 0);
    if (fid > 0) fashionByIdStar.set(`${fid}:${st}`, row);
  }
  for (const owned of Object.values(fashions)) {
    if (!owned || typeof owned !== "object") continue;
    for (const [fidStr, starVal] of Object.entries(owned)) {
      const st = toInt(starVal, 0);
      if (st <= 0) continue;
      const row = fashionByIdStar.get(`${toInt(fidStr, 0)}:${st}`) || fashionByIdStar.get(`${toInt(fidStr, 0)}:0`);
      const attrSum = row ? sumAttrEntries(parseKvAttrMap(row.a2t3tr)) : 0;
      fashionFc += attrSum > 0 ? attrSum : st * 600;
    }
  }

  // 4) Jiangxing / Runes
  const jx = heroExt.jx && typeof heroExt.jx === "object"
    ? heroExt.jx
    : { step: 0, lev: 0, runes: {}, colors: {} };
  const jxFc = calcJxTotalFc(config, { jx });

  // 5) Jade & Guild Tech (from guildwar/army state when present)
  let jadeFc = 0;
  const jadeList = [];
  if (army.jade && typeof army.jade === "object") {
    for (const [jidStr, posObj] of Object.entries(army.jade)) {
      if (!posObj || typeof posObj !== "object") continue;
      const posList = [];
      for (const [posStr, baseVal] of Object.entries(posObj)) {
        const baseId = toInt(baseVal, 0);
        if (baseId <= 0) continue;
        posList.push({ p2o3s: toInt(posStr, 0), b2a3se_id: baseId });
        const def = itemConfig(config, baseId);
        jadeFc += 200 + Math.max(1, toInt(def?.c2o3lor, 3)) * 100 + Math.max(1, toInt(def?.s2t3ar, 1)) * 150;
      }
      if (posList.length > 0) jadeList.push({ j2a3de_id: toInt(jidStr, 0), p2o3s_list: posList });
    }
  }

  let guildKjFc = 0;
  const guildKjList = [];
  if (army.tech?.items && typeof army.tech.items === "object") {
    for (const [kjStr, rec] of Object.entries(army.tech.items)) {
      if (!rec || typeof rec !== "object") continue;
      const step = Math.max(0, toInt(rec.step, 0));
      const culture = Math.max(0, toInt(rec.culture, 0));
      const eqmArr = [];
      if (rec.eqm && typeof rec.eqm === "object") {
        eqmArr.push({
          i2d: toInt(rec.eqm.id ?? rec.eqm.i2d, 0),
          b2a3se_id: toInt(rec.eqm.baseId ?? rec.eqm.b2a3se_id, 0),
          a2t3tr_list: [],
        });
        guildKjFc += 300;
      }
      if (step > 0 || culture > 0 || eqmArr.length > 0) {
        guildKjList.push({ k2j3_id: toInt(kjStr, 0), s2t3ep: step, c2u3lture: culture, e2q3m: eqmArr });
        guildKjFc += step * 400 + culture * 10;
      }
    }
  }

  // 6) Beasts
  let beastFc = 0;
  const beastList = [];
  const beastRelatedList = [];
  const beastState = growthExt.beast && typeof growthExt.beast === "object" ? growthExt.beast : {};
  const beastCfg4 = readConfig(config, "b4e5ast_cfg")?.["4"] || {};
  const beastCfg3 = readConfig(config, "b4e5ast_cfg")?.["3"] || {};
  for (const b of Object.values(beastState.beasts || {})) {
    if (!b || toInt(b.b2e3ast_id, 0) <= 0) continue;
    const bid = toInt(b.b2e3ast_id, 0);
    const star = Math.max(0, toInt(b.s2t3ar, 0));
    const lev = Math.max(0, toInt(b.l2e3v, 0));
    const stage = Math.max(0, toInt(b.s2t3ar_stage, 0));
    const attrMap = new Map();
    const addMap = (raw) => {
      if (!raw || typeof raw !== "object") return;
      for (const [k, v] of Object.entries(raw)) {
        const key = toInt(k, 0);
        const val = toInt(v, 0);
        if (key > 0 && val > 0) attrMap.set(key, (attrMap.get(key) || 0) + val);
      }
    };
    addMap(beastCfg4[String(bid)]?.[String(lev)]?.l2e3v_attr);
    addMap(beastCfg3[String(bid)]?.[String(star)]?.[String(stage)]?.s2t3ar_attr);
    const attrs = [...attrMap.entries()].map(([k2e3y, v2a3l]) => ({ k2e3y, v2a3l }));
    const sealBonus = (Array.isArray(b.seal_list) ? b.seal_list.length : 0) * 350;
    const awakeBonus = toInt(b.a2w3ake, 0) ? 2000 : 0;
    beastFc += sumAttrEntries(attrs) + (lev * 150 + star * 500 + stage * 100 + 400) + sealBonus + awakeBonus;
    beastList.push({
      b2e3ast_id: bid,
      p2o3s: toInt(b.p2o3s, 0),
      s2t3ar: star,
      l2e3v: lev,
      a2t3tr: attrs,
      a2w3ake: toInt(b.a2w3ake, 0),
    });
  }
  for (const [ridStr, rStar] of Object.entries(beastState.related || {})) {
    const rid = toInt(ridStr, 0);
      if (rid > 0 && rid <= 255) {
        beastRelatedList.push({ r2e3lated_id: rid });
      }
      beastFc += 300 + Math.max(0, toInt(rStar, 0)) * 200;
  }

  // 7) Star Map & Emaki (codex)
  let starFc = 0;
  const starMapList = [];
  const maps = heroExt.starMap?.maps && typeof heroExt.starMap.maps === "object" ? heroExt.starMap.maps : {};
  for (const [midStr, posObj] of Object.entries(maps)) {
    const posList = Object.keys(posObj || {})
      .filter((k) => posObj[k])
      .map((k) => ({ s2t3ar_pos: toInt(k, 0) }));
    if (posList.length > 0) {
      starMapList.push({ s2t3ar_map_id: toInt(midStr, 0), s2t3ar_pos_list: posList });
      starFc += posList.length * 250;
    }
  }

  let emakiFc = 0;
  const emakiList = [];
  for (const c of Object.values(heroExt.codex || {})) {
    const star = toInt(c?.i2s3_award, 0);
    if (star > 0) {
      emakiList.push({ b2a3se_id: toInt(c.b2a3se_id, 0), s2t3ar: star });
      emakiFc += star * 150;
    }
  }

  // 8) Collections & Trammels (m2a3trix_*)
  let matrixFc = 0;
  const matrixGroups = [];
  const colState = growthExt.collection && typeof growthExt.collection === "object" ? growthExt.collection : {};
  const colItems = colState.items && typeof colState.items === "object" ? colState.items : {};
  const colItemArr = Object.values(colItems).filter((it) => it && toInt(it.i2d, 0) > 0);
  if (colItemArr.length > 0) {
    const soulList = colItemArr.map((it) => ({
      s2o3ul_id: Math.min(32767, toInt(it.i2d, 0) > 32767 ? (toInt(it.i2d, 0) % 32767) : toInt(it.i2d, 0)),
      s2t3ar: Math.min(32767, toInt(it.s2t3ar, 0)),
    }));
    const soulValue = soulList.reduce((s, it) => s + 1 + it.s2t3ar, 0);
    matrixFc += soulList.reduce((s, it) => s + 400 + it.s2t3ar * 350, 0);
    const skillList = Object.values(colState.trammels || {})
      .filter((tr) => tr && toInt(tr.i2d, 0) > 0)
      .map((tr) => ({ s2k3ill_id: Math.min(32767, toInt(tr.i2d, 0)), s2t3ep: Math.min(32767, toInt(tr.s2t3ar, 0)) }));
    matrixFc += skillList.reduce((s, sk) => s + 600 + sk.s2t3ep * 400, 0);
    matrixGroups.push({
      g2r3oup_id: 1,
      s2o3ul_value: soulValue,
      a2t3tr_list: [],
      s2o3ul_list: soulList,
      s2k3ill_list: skillList,
    });
  }

  // 9) Gear / Relics
  let gearFc = 0;
  const gearList = [];
  const gearTj = [];
  if (gearState) {
    const gearCfg3 = readConfig(config, "g4e5ar_cfg")?.["3"] || {};
    const gearCfg4 = readConfig(config, "g4e5ar_cfg")?.["4"] || {};
    const gearCfg2 = readConfig(config, "g4e5ar_cfg")?.["2"] || {};
    for (const g of Object.values(gearState.gears || {})) {
      if (!g || toInt(g.i2d, 0) <= 0) continue;
      const gid = toInt(g.i2d, 0);
      const star = Math.max(0, toInt(g.s2t3ar, 0));
      const lev = Math.max(1, toInt(g.l2e3v, 1));
      const color = toInt(gearCfg2[String(gid)]?.c2o3lor, 4);
      const sr = gearCfg3[String(gid * 100 + star)];
      const lr = gearCfg4[String(color * 10000 + lev)];
      const attrs = [...parseKvAttrMap(sr?.a2t3tr), ...parseKvAttrMap(lr?.a2t3tr)];
      const stoneSum = (Array.isArray(g.stone_list) ? g.stone_list : [])
        .reduce((s, st) => s + sumAttrEntries(st?.exattr) + 200, 0);
      gearFc += sumAttrEntries(attrs) + stoneSum + 300 + star * 400 + lev * 80;
      gearList.push({
        i2d: gid,
        s2t3ar: star,
        l2e3v: lev,
        e2q3m_list: Array.isArray(g.e2q3m_list) ? g.e2q3m_list : [],
        h2e3ro_list: Array.isArray(g.h2e3ro_list) ? g.h2e3ro_list : [],
        a2t3tr_list: attrs,
      });
    }
    for (const tidStr of Object.keys(gearState.activeTj || {})) {
      const tid = toInt(tidStr, 0);
      if (tid > 0) {
        if (tid <= 127) gearTj.push({ i2d: tid });
        gearFc += 300;
      }
    }
  }

  // 10) Lovers / Girls
  let loverFc = 0;
  const loverList = [];
  const loverTj = [];
  const girlState = growthExt.girl && typeof growthExt.girl === "object" ? growthExt.girl : {};
  const loverCfg2 = readConfig(config, "l4o5ver_cfg")?.["2"] || {};
  const loverCfg3 = readConfig(config, "l4o5ver_cfg")?.["3"] || {};
  const loverCfg4 = readConfig(config, "l4o5ver_cfg")?.["4"] || {};
  for (const g of Object.values(girlState.girls || {})) {
    if (!g || toInt(g.i2d, 0) <= 0) continue;
    const gid = toInt(g.i2d, 0);
    const star = Math.max(0, toInt(g.s2t3ar, 0));
    const lev = Math.max(0, toInt(g.l2e3v, 0));
    const attrs = [
      ...parseKvAttrMap(loverCfg2[String(gid)]?.a2t3tr),
      ...parseKvAttrMap(loverCfg3[String(gid)]?.[String(lev)]?.a2t3tr),
      ...parseKvAttrMap(loverCfg4[String(gid)]?.[String(star)]?.a2t3tr),
    ];
    loverFc += sumAttrEntries(attrs) + 350 + star * 400 + lev * 100;
    loverList.push({
      i2d: gid,
      s2t3ar: star,
      l2e3v: lev,
      p2o3s: toInt(g.p2o3s, 0),
      a2t3tr_list: attrs,
    });
  }
  for (const tid of Array.isArray(girlState.tujian) ? girlState.tujian : []) {
    const id = toInt(tid, 0);
    if (id > 0) {
      loverTj.push({ i2d: id });
      loverFc += 250;
    }
  }

  // 11) Henshin / Trammels
  const henshin = heroExt.henshin && typeof heroExt.henshin === "object" ? heroExt.henshin : {};
  const hTrammels = Object.entries(henshin.trammels || {}).map(([id, st]) => ({
    t2r3ammels_id: toInt(id, 0),
    s2t3ar: toInt(st, 0),
  }));
  const hActs = (Array.isArray(henshin.acts) ? henshin.acts : []).map((id) => ({ h2e3nshin_id: toInt(id, 0) }));
  const hLvl = Math.max(0, toInt(henshin.henshinLvl, 0));
  const hJulingLvl = Math.max(0, toInt(henshin.julingLvl, 0));
  const hJulingAcc = Math.max(0, toInt(henshin.julingAccExp, 0));
  const henshinFc = hLvl * 500 + hJulingLvl * 300 + hTrammels.reduce((s, t) => s + 300 + t.s2t3ar * 400, 0) + hActs.length * 200;

  // 12) Dragon Soul & City Prosperity
  const ds = growthExt.dragonSoul && typeof growthExt.dragonSoul === "object" ? growthExt.dragonSoul : {};
  const cityProsp = cityProsperityScore(target, core);
  const dragonSoulFc = (toInt(ds.is_wake, 0) ? 1000 : 0)
    + toInt(ds.wake_level, 0) * 150
    + toInt(ds.master_stage, 0) * 600
    + toInt(ds.bless_stage, 0) * 500;

  const computedTotal = heroFc + equipFc + fashionFc + awakenFc + jxFc + jadeFc + guildKjFc
    + beastFc + starFc + emakiFc + matrixFc + gearFc + loverFc + henshinFc + dragonSoulFc + cityProsp.fc;
  const totalFc = Math.max(toNum(core.f2c, 0), computedTotal, brief.fc);

  const shows = Array.isArray(core.profile?.shows)
    ? core.profile.shows.map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") }))
    : [];

  return {
    p2l3ayer_id: brief.id,
    n2a3me: brief.name,
    s2r3v_id: toInt(core.serverId, 1),
    l2e3v: brief.level,
    f2c: totalFc,
    s2h3ow: shows,
    p2o3s_list: heroes.map((h, i) => ({ p2o3s: i + 1, i2d: toInt(h.i2d, 0) })),
    b2l3ess_stage: toInt(ds.bless_stage, 0),
    b2l3ess_level: toInt(ds.bless_level, 0),
    m2a3ster_level: toInt(ds.master_level, 0),
    h2e3ro_fc: heroFc + fashionFc,
    h2e3ro_list: heroes.map((h) => mapHeroView(h, target, heroExt, gearState)),
    e2q3uip_fc: equipFc,
    e2q3uip_list: equipList,
    a2w3aken_fc: awakenFc,
    a2w3aken_list: awakenList,
    j2x3_fc: jxFc,
    j2x3_melt_step: toInt(jx.step, 0),
    j2x3_melt_lev: toInt(jx.lev, 0),
    j2x3_lev: toInt(jx.lev, 0),
    j2a3de_fc: jadeFc,
    j2a3de_list: jadeList,
    g2u3ild_kj_fc: guildKjFc,
    g2u3ild_kj_list: guildKjList,
    b2e3ast_fc: beastFc,
    b2e3ast_list: beastList,
    b2e3ast_related_list: beastRelatedList,
    b2e3ast_unlock: beastList.length,
    s2t3ar_fc: starFc,
    s2t3ar_map_list: starMapList,
    e2m3aki_fc: emakiFc,
    e2m3aki_list: emakiList,
    m2a3trix_fc: matrixFc,
    m2a3trix_group_list: matrixGroups,
    g2e3ar_fc: gearFc,
    g2e3ar_list: gearList,
    g2e3ar_tj: gearTj,
    l2o3ver_fc: loverFc,
    l2o3ver_list: loverList,
    l2o3ver_unlock: loverList.length,
    l2o3ver_tj: loverTj,
    h2e3nshin_fc: henshinFc,
    h2e3nshin_lvl: hLvl,
    h2e3nshin_ju_ling_lvl: hJulingLvl,
    h2e3nshin_ju_ling_acc_exp: hJulingAcc,
    h2e3nshin_trammels_list: hTrammels,
    a2c3t_list: hActs,
    y2h3_average_lvl,
  };
}

// 11106 查看玩家资料卡/阵容
function inspectPlayer(ctx) {
  const targetId = toNum(ctx.data.p2l3ayer_id, 0);
  const backType = clampInt(ctx.data.t2y3pe, 0, 127);
  const target = findTargetPlayer(ctx, targetId) || ctx.player;
  const r = ensureCore(target, ctx.config);
  const core = r?.core || {};
  const brief = safePlayerBrief(target);
  const breakdown = computePowerBreakdown(target, ctx.config);
  const heroes = (core.heroes?.list || []).slice(0, 6);
  const heroExt = target?.state?.heroExt || null;
  const gearState = target?.state?.growthExt?.gear || null;
  const h2e3ro_list = heroes.map((h) => mapHeroView(h, target, heroExt, gearState));
  const p2o3s_list = heroes.map((h, i) => ({
    p2o3s: i + 1,
    i2d: toInt(h.i2d, 0),
    h2n3_base_id: 0,
  }));
  const shows = Array.isArray(core.profile?.shows)
    ? core.profile.shows.map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") }))
    : [];
  const social = target?.state?.social || {};
  return {
    p2l3ayer_id: brief.id,
    n2a3me: brief.name,
    s2e3x: brief.sex,
    r2e3g_pf: String(ctx.account?.channel || ""),
    s2r3v_id: toInt(core.serverId, 1),
    location: "",
    l2e3v: brief.level,
    f2c: breakdown.f2c,
    g2u3ild_name: brief.guildName || String(social.guildName || core.guildName || ""),
    g2u3ild_id: brief.guildId || toNum(social.guildId, 0),
    g2u3ild_post: toInt(social.guildPost, 0),
    h2e3ro_list,
    s2h3ow: shows,
    o2f3ficer: Math.max(1, toInt(target?.state?.economy?.officer?.level, 1)),
    p2o3s_list,
    b2e3ast_list: (breakdown.b2e3ast_list || []).map((b, i) => ({
      p2o3s: toInt(b.p2o3s, i + 1),
      b2a3se_id: toInt(b.b2a3se_id ?? b.b2e3ast_id, 0),
      s2t3ar: toInt(b.s2t3ar, 0),
      l2e3v: toInt(b.l2e3v, 1),
      f2c: toNum(b.f2c, 0),
      a2w3ake: toInt(b.a2w3ake, 0),
      seal_list: Array.isArray(b.seal_list) ? b.seal_list : [],
    })),
    b2l3ess_stage: breakdown.b2l3ess_stage,
    l2o3vers: (breakdown.l2o3ver_list || []).map((l) => ({
      p2o3s: toInt(l.p2o3s, 0),
      b2a3se_id: toInt(l.b2a3se_id ?? l.i2d, 0),
      s2t3ar: toInt(l.s2t3ar, 0),
      l2e3v: toInt(l.l2e3v, 1),
      c2o3lor: toInt(l.c2o3lor, 0),
    })),
    b2a3ck_type: backType,
  };
}

// 11115 充值档位校验通知（不发币，只校验配置并记录意图）
function chargeCheck(ctx) {
  const chargeId = toInt(ctx.data.c2h3arge_id, 0);
  const tbl = readConfig(ctx.config, "c4h5arge_cfg");
  const exists = Boolean(tbl && tbl["1"] && tbl["1"][String(chargeId)]);
  if (!exists) return { c2o3de: 0, m2s3g: "充值档位不存在" };
  const bucket = playerBucket(ctx.player);
  bucket.lastChargeCheck = { chargeId, at: nowSec(ctx) };
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11118 读取已保存红点标记
function readReds(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  const reds = Array.isArray(r?.core?.reds) ? r.core.reds : [];
  return { l2i3st: reds.map((v) => ({ v2a3l: toInt(v, 0) })) };
}

// 11120 玩家详细战力拆解
function powerBreakdown(ctx) {
  const target = findTargetPlayer(ctx, ctx.data.p2l3ayer_id) || ctx.player;
  return { l2i3st: [computePowerBreakdown(target, ctx.config)] };
}

// 11121 客服/防沉迷/公众号弹窗配置（本地私服关闭弹窗）
function customerPopupCfg(ctx) {
  return {
    client_flag: clampInt(ctx.data.client_flag, -128, 127),
    is_check: 0,
    list: [],
  };
}

// 11125 账号状态查询
function accountStatus() {
  return { status: 0 };
}

// 11126 账号状态确认
function accountAck(ctx) {
  const bucket = playerBucket(ctx.player);
  bucket.ack11126At = nowSec(ctx);
  savePlayer(ctx);
  return { code: 1, msg: "ok" };
}

function pickWeightedHero(ruleRows) {
  let total = 0;
  for (const r of ruleRows) total += Math.max(0, toInt(r.w2e3ight, 0));
  if (total <= 0) return ruleRows[0] || null;
  let roll = Math.random() * total;
  for (const r of ruleRows) {
    roll -= Math.max(0, toInt(r.w2e3ight, 0));
    if (roll <= 0) return r;
  }
  return ruleRows[ruleRows.length - 1] || null;
}

// 11307 英雄碎片合成
function combineHeroShards(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { l2i3st: [], c2o3de: 0, m2s3g: "未进入角色" };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  if (reqList.length === 0) return { l2i3st: [], c2o3de: 0, m2s3g: "参数为空" };
  const comb = readConfig(ctx.config, "c4o5mb_cfg") || {};
  const t1 = comb["1"] || {};
  const t2 = comb["2"] || {};
  const rulesById = new Map();
  for (const row of Object.values(t2)) {
    if (!row) continue;
    const rid = toInt(row.r2u3le_id, 0);
    if (!rulesById.has(rid)) rulesById.set(rid, []);
    rulesById.get(rid).push(row);
  }
  const planned = [];
  const needByUid = new Map();
  for (const entry of reqList) {
    const uid = toInt(entry?.i2d, 0);
    const count = toInt(entry?.n2u3m, 0);
    if (uid <= 0 || count <= 0) return { l2i3st: [], c2o3de: 0, m2s3g: "数量非法" };
    const bagIt = findBagItem(core, uid);
    if (!bagIt) return { l2i3st: [], c2o3de: 0, m2s3g: "碎片不存在" };
    const baseId = toInt(bagIt.b2a3se_id, 0);
    const cfg = t1[String(baseId)];
    if (!cfg) return { l2i3st: [], c2o3de: 0, m2s3g: "该道具无法合成英雄" };
    const needPer = Math.max(1, toInt(cfg.n2u3m, 1));
    const accNeed = (needByUid.get(uid) || 0) + needPer * count;
    if (toInt(bagIt.n2u3m, 0) < accNeed) {
      return { l2i3st: [], c2o3de: 0, m2s3g: "碎片数量不足" };
    }
    needByUid.set(uid, accNeed);
    planned.push({ uid, baseId, count, needPer, cfg });
  }
  const removed = [];
  const changed = [];
  const result = [];
  const createdHeroes = [];
  for (const p of planned) {
    let created = 0;
    const fixedHero = toInt(p.cfg.h2e3ro_id, 0);
    const pool = rulesById.get(toInt(p.cfg.r2u3le, 0)) || [];
    const madeBases = new Map();
    for (let i = 0; i < p.count; i++) {
      let heroBase = fixedHero;
      let star = 0;
      if (!heroBase && pool.length > 0) {
        const pick = pickWeightedHero(pool);
        heroBase = toInt(pick?.b2a3se_id, 0);
        star = toInt(pick?.s2t3ar, 0);
      }
      if (heroBase > 0) {
        const h = addHeroByBase(ctx.config, core, heroBase, star);
        if (h) {
          created++;
          createdHeroes.push(h);
          madeBases.set(heroBase, (madeBases.get(heroBase) || 0) + 1);
        }
      }
    }
    if (created <= 0) {
      if (createdHeroes.length === 0) return { l2i3st: [], c2o3de: 0, m2s3g: "英雄配置缺失" };
      continue;
    }
    removeBagItem(core, p.uid, p.needPer * created);
    const left = findBagItem(core, p.uid);
    if (left) changed.push(left);
    else removed.push({ i2d: p.uid, b2a3se_id: p.baseId });
    for (const [hb, cnt] of madeBases) result.push({ b2a3se_id: hb, n2u3m: cnt });
  }
  if (createdHeroes.length === 0) return { l2i3st: [], c2o3de: 0, m2s3g: "英雄配置缺失" };
  savePlayer(ctx);
  pushBagSync(ctx, removed, changed);
  if (typeof ctx.send === "function") {
    try {
      ctx.send(12002, {
        f2l3ag: 2,
        l2i3st: createdHeroes.map((h) => mapHeroView(h, ctx.player, ctx.player?.state?.heroExt, ctx.player?.state?.growthExt?.gear)),
      });
    } catch { /* ignore */ }
    push11101(ctx);
  }
  return { l2i3st: result, c2o3de: 1, m2s3g: "ok" };
}

// 11308 出售背包道具（诚实按 i4t5em_cfg.s2e3ll 校验；当前配置均为 0 则拒绝出售）
function sellBagItems(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const type = clampInt(ctx.data.t2y3pe, 0, 127);
  if (!coreR) return { t2y3pe: type, i2d: [] };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  const sold = [];
  const removed = [];
  const changed = [];
  for (const entry of reqList) {
    const uid = toInt(entry?.i2d, 0);
    const num = toInt(entry?.n2u3m, 0);
    if (uid <= 0 || num <= 0) continue;
    const it = findBagItem(core, uid);
    if (!it || toInt(it.n2u3m, 0) < num) continue;
    const cfg = itemConfig(ctx.config, it.b2a3se_id);
    if (!cfg || toInt(cfg.s2e3ll, 0) !== 1) continue;
    const pricePairs = parseGain(String(cfg.s2e3ll_price || ""));
    if (pricePairs.length === 0) continue;
    removeBagItem(core, uid, num);
    for (const p of pricePairs) grantRewards(core, [{ id: p.id, num: p.num * num }], ctx.config);
    const left = findBagItem(core, uid);
    if (left) changed.push(left);
    else removed.push({ i2d: uid, b2a3se_id: toInt(it.b2a3se_id, 0) });
    sold.push({ i2d: uid, n2u3m: num });
  }
  if (sold.length > 0) {
    savePlayer(ctx);
    pushBagSync(ctx, removed, changed);
    push11101(ctx);
  }
  return { t2y3pe: type, i2d: sold };
}

// 11310 道具合成（c4o5mb_cfg[3]）
function combineItems(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { c2o3de: 0, m2s3g: "未进入角色" };
  const { core } = coreR;
  const reqList = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  if (reqList.length === 0) return { c2o3de: 0, m2s3g: "参数为空" };
  const t3 = (readConfig(ctx.config, "c4o5mb_cfg") || {})["3"] || {};
  const byTarget = new Map();
  for (const row of Object.values(t3)) {
    if (!row) continue;
    const targetId = toInt(row.c2o3mb_id, 0);
    if (targetId > 0) byTarget.set(targetId, row);
  }
  const planned = [];
  const totalMatById = new Map();
  let totalCoin = 0;
  for (const entry of reqList) {
    const targetId = toInt(entry?.c2o3mbine_bid, 0);
    const times = toInt(entry?.n2u3m, 0);
    if (targetId <= 0 || times <= 0) return { c2o3de: 0, m2s3g: "合成参数非法" };
    const row = byTarget.get(targetId);
    if (!row) return { c2o3de: 0, m2s3g: "合成配方不存在" };
    const matId = toInt(row.b2a3se_id, 0);
    const matNeed = Math.max(1, toInt(row.n2u3m, 1)) * times;
    const coinNeed = Math.max(0, toInt(row.c2o3in, 0)) * times;
    const nextMat = (totalMatById.get(matId) || 0) + matNeed;
    const nextCoin = totalCoin + coinNeed;
    if (bagCount(core, matId) < nextMat) return { c2o3de: 0, m2s3g: "材料不足" };
    if (nextCoin > 0 && toInt(core.currency.c2o3in, 0) < nextCoin) return { c2o3de: 0, m2s3g: "金币不足" };
    totalMatById.set(matId, nextMat);
    totalCoin = nextCoin;
    planned.push({ targetId, times, matId, matNeed, coinNeed });
  }
  const beforeMat = (core.bag.items || [])
    .filter((it) => totalMatById.has(toInt(it.b2a3se_id, 0)))
    .map((it) => ({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) }));
  const changed = [];
  for (const p of planned) {
    removeBagByBase(core, p.matId, p.matNeed);
    if (p.coinNeed > 0) consumeCurrency(core, "c2o3in", p.coinNeed);
    const added = addBagItem(core, p.targetId, p.times, ctx.config, { allowOverflow: true });
    if (added) changed.push(added);
  }
  const removed = [];
  for (const old of beforeMat) {
    const cur = findBagItem(core, old.i2d);
    if (!cur) removed.push(old);
    else if (!changed.includes(cur)) changed.push(cur);
  }
  savePlayer(ctx);
  pushBagSync(ctx, removed, changed);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11720 兑换码领取（内置本地测试码，每角色幂等一次）
function redeemCdk(ctx) {
  const code = String(ctx.data.k2e3y ?? "").trim().toUpperCase();
  if (!code) return { c2o3de: 0, m2s3g: "请输入兑换码" };
  const rewards = LOCAL_CDKS[code];
  if (!rewards) return { c2o3de: 0, m2s3g: "兑换码无效或已过期" };
  const bucket = playerBucket(ctx.player);
  if (!Array.isArray(bucket.redeemedCdks)) bucket.redeemedCdks = [];
  if (bucket.redeemedCdks.includes(code)) return { c2o3de: 0, m2s3g: "该兑换码已领取过" };
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { c2o3de: 0, m2s3g: "未进入角色" };
  grantRewards(coreR.core, rewards, ctx.config);
  bucket.redeemedCdks.push(code);
  savePlayer(ctx);
  push11101(ctx);
  return { c2o3de: 1, m2s3g: "兑换成功" };
}

// 11724 个人资料杂项确认
function profileAck() {
  return { c2o3de: 1, m2s3g: "ok" };
}

// 17101 弹窗/通知参数查询
function popupQuery(ctx) {
  const bucket = playerBucket(ctx.player);
  const req = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
  bucket.popupQueries = req.map((x) => toInt(x?.a2r3g, 0)).slice(0, 20);
  savePlayer(ctx);
  return {
    l2i3st: bucket.popupQueries.map((arg) => ({
      a2r3g: String(bucket.pushSwitches?.[String(arg)] ?? 0),
    })),
  };
}

// 17103 保存推送通知开关
function setPushSwitch(ctx) {
  const bucket = playerBucket(ctx.player);
  const id = clampInt(ctx.data.p2o3pup_id, -128, 127);
  const arg = clampInt(ctx.data.a2r3g, -128, 127);
  if (!bucket.pushSwitches || typeof bucket.pushSwitches !== "object") bucket.pushSwitches = {};
  bucket.pushSwitches[String(id)] = arg;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 17104 注册推送 token（无 S2C 回包）
function savePushToken(ctx) {
  const bucket = playerBucket(ctx.player);
  const token = String(ctx.data.t2o3ken ?? "").slice(0, 512);
  if (token) {
    bucket.pushToken = token;
    savePlayer(ctx);
  }
  return null;
}

// 17199 读取推送开关列表
function listPushSwitches(ctx) {
  const bucket = playerBucket(ctx.player);
  const sw = bucket.pushSwitches || {};
  const list = Object.entries(sw).map(([k, v]) => ({ a2r3g: `${k}:${v}` }));
  return { l2i3st: list };
}

export const MISC_PLAYER_HANDLERS = [
  { id: 11106, fn: inspectPlayer, status: "implemented", path: PATH, note: "查看自身或他人资料卡与真实阵容" },
  { id: 11115, fn: chargeCheck, status: "partial", path: PATH, note: "校验充值档位存在于 c4h5arge_cfg[1] 并记录意图（不发币）" },
  { id: 11118, fn: readReds, status: "implemented", path: PATH, note: "读取已保存红点列表（core.reds）" },
  { id: 11119, fn: saveRed, status: "implemented", path: PATH, note: "复用 core/player.js saveRed 保存红点" },
  { id: 11120, fn: powerBreakdown, status: "implemented", path: PATH, note: "玩家详细战力拆解：汇总英雄/装备/主角装备/时装/觉醒/将星/玉石/公会科技/魔宠/星图/绘卷/藏品/圣物/红颜/幻化/龙魂/繁荣度真实战力" },
  { id: 11121, fn: customerPopupCfg, status: "partial", path: PATH, note: "客服/防沉迷弹窗配置；本地私服返回关闭状态" },
  { id: 11125, fn: accountStatus, status: "partial", path: PATH, note: "账号防沉迷/状态查询（本地私服返回正常）" },
  { id: 11126, fn: accountAck, status: "partial", path: PATH, note: "账号状态确认并记录时间戳" },
  { id: 11307, fn: combineHeroShards, status: "implemented", path: PATH, note: "英雄碎片合成（c4o5mb_cfg[1/2]），扣碎片并真实添加英雄" },
  { id: 11308, fn: sellBagItems, status: "partial", path: PATH, note: "出售道具；按 i4t5em_cfg.s2e3ll 严格校验（当前配置均为 0，安全拒绝）" },
  { id: 11310, fn: combineItems, status: "implemented", path: PATH, note: "道具合成（c4o5mb_cfg[3]），扣材料与金币发成品" },
  { id: 11703, fn: bubbleList, status: "implemented", path: PATH, note: "复用 core/player.js bubbleList 读取气泡列表" },
  { id: 11707, fn: iconList, status: "implemented", path: PATH, note: "复用 core/player.js iconList 读取头像列表" },
  { id: 11709, fn: frameList, status: "implemented", path: PATH, note: "复用 core/player.js frameList 读取头像框列表" },
  { id: 11711, fn: titleList, status: "implemented", path: PATH, note: "复用 core/player.js titleList 读取称号列表" },
  { id: 11714, fn: profileInfo, status: "implemented", path: PATH, note: "复用 core/player.js profileInfo 读取自己资料卡" },
  { id: 11720, fn: redeemCdk, status: "implemented", path: PATH, note: "兑换码领取（WELCOME2026/PIXELCITY/VIPGIFT，每角色幂等）" },
  { id: 11724, fn: profileAck, status: "partial", path: PATH, note: "个人资料杂项确认" },
  { id: 17101, fn: popupQuery, status: "partial", path: PATH, note: "弹窗/推送参数查询（回显持久化开关）" },
  { id: 17103, fn: setPushSwitch, status: "implemented", path: PATH, note: "设置推送开关并持久化" },
  { id: 17104, fn: savePushToken, status: "partial", path: PATH, note: "记录推送 token（xkpro 无 s1toc2 回包）" },
  { id: 17199, fn: listPushSwitches, status: "partial", path: PATH, note: "读取已保存的推送开关列表" },
];
