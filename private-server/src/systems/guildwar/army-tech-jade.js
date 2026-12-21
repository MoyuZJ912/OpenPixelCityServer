// Guild Tech (15373-15376, 15390-15393), Medals (15400, 15401, 15404), and Jade (22800-22807, 22809).
// Total: 20 protocol IDs.
import {
  addBagItem,
  bagCount,
  ensureCore,
  findBagItem,
  removeBagByBase,
  removeBagItem,
} from "../core/state.js";
import {
  fillReply,
  grantItems,
  parseGoodsStr,
  spendItems,
} from "../ext-helpers.js";
import {
  asInt,
  clampInt,
  ensureGuildArmy,
  ensurePlayerArmy,
  loadArmyDb,
  nowSec,
  persistBoth,
  playerShow,
  readConfig,
  readGuildMembers,
  readGuildOfPlayer,
  safePlayerBrief,
  savePlayer,
  toNum,
} from "./army-common.js";

function kjCfg(config) {
  return readConfig(config, "g4u5ild_kj_cfg") || {};
}

function kjMisc(config, kjId) {
  return kjCfg(config)?.[1]?.[String(kjId)] || { i2d: kjId, i2t3em_id: 20140101, c2o3nvert: 1000 };
}

function kjStepRow(config, kjId, step) {
  const rows = kjCfg(config)?.[2] || {};
  for (const r of Object.values(rows)) {
    if (asInt(r?.k2j3_id, 0) === kjId && asInt(r?.s2t3ep, -1) === step) return r;
  }
  return null;
}

function kjFloorThresholds(config) {
  const tbl = kjCfg(config)?.[5] || {};
  const out = {};
  for (const [k, v] of Object.entries(tbl)) {
    const color = asInt(v?.c2o3lor ?? k, 0);
    const floor = asInt(v?.f2l3oors, 0);
    if (color > 0 && floor > 0) out[color] = floor;
  }
  return out;
}

function floorsToArray(floorsObj) {
  const out = [];
  for (const [k, v] of Object.entries(floorsObj || {})) {
    const [starStr, colorStr] = k.split("_");
    out.push({
      s2t3ar: clampInt(starStr, 0, 127),
      c2o3lor: clampInt(colorStr, 0, 127),
      t2i3mes: clampInt(v, 0, 127),
    });
  }
  return out;
}

function formatTechEquip(eq) {
  if (!eq) return null;
  return {
    i2d: asInt(eq.i2d, 0),
    b2a3se_id: clampInt(eq.b2a3se_id, 0, 32767),
    a2t3tr_list: Array.isArray(eq.a2t3tr_list) ? eq.a2t3tr_list : [],
  };
}

function pickTechEquipCfg(config, kjId, star, color) {
  const map = kjCfg(config)?.[3] || {};
  const all = Object.values(map).filter((r) => asInt(r?.r2e3alm, 0) === kjId && asInt(r?.s2t3ar, 0) === star);
  const exact = all.find((r) => asInt(r?.c2o3lor, 0) === color);
  if (exact) return exact;
  if (all.length > 0) return all[0];
  return Object.values(map)[0] || { b2a3se_id: 1012, r2e3alm: kjId, s2t3ar: star, c2o3lor: 2, p2o3s_num: 4, l2o3ss: "", r2e3solve: "{2,100}" };
}

function makeEquipAttrs(cfgRow, seed) {
  const count = Math.max(1, Math.min(4, asInt(cfgRow?.p2o3s_num, 4)));
  const color = clampInt(cfgRow?.c2o3lor, 2, 6);
  const star = clampInt(cfgRow?.s2t3ar, 1, 10);
  const attrMap = cfgRow?.a2t3tr && typeof cfgRow.a2t3tr === "object" ? Object.entries(cfgRow.a2t3tr) : [["2", "42"], ["3", "6"]];
  const out = [];
  for (let i = 0; i < count; i++) {
    const [k, v] = attrMap[(seed + i) % attrMap.length];
    const range = (i % 2) + 1;
    out.push({
      p2o3s: i + 1,
      r2a3nge: range,
      t2a3rget: range === 2 ? ((seed + i) % 4) + 1 : 0,
      a2t3tr: [{ k2e3y: clampInt(k, 1, 127), v2a3l: Math.max(1, asInt(v, 10) + ((seed + i) % 5) * color) }],
      s2t3ar: star,
      c2o3lor: color,
    });
  }
  return out;
}

function medalMetricOfPlayer(medalId, member, pa) {
  const p = member?.player;
  const brief = p ? safePlayerBrief(p) : { level: member?.level || 1, fc: member?.fc || 1000 };
  const heroes = Array.isArray(p?.state?.core?.heroes?.list) ? p.state.core.heroes.list : [];
  switch (medalId) {
    case 1: // adventure / level proxy
      return Math.max(brief.level * 1000, asInt(p?.state?.battle?.mainline?.chapter, 1) * 10000);
    case 2: // VIP level
      return asInt(p?.state?.core?.vip, 0);
    case 3: // weekly guild activity
      return asInt(member?.weekVal, 0);
    case 4: // high-star heroes
      return heroes.filter((h) => asInt(h?.s2t3ar, 0) >= 5).length || heroes.length;
    case 5: // trial/dungeon progress
      return Math.max(asInt(pa?.dungeon?.totalHurt, 0) > 0 ? 1 : 0, asInt(p?.state?.battle?.tower?.floor, 0));
    default:
      return brief.level;
  }
}

function computeMedalInfo(config, guild, socialDb, store, pa, selfPlayer) {
  const mCfg = readConfig(config, "g4u5ild_medal_cfg") || {};
  const medals = Object.values(mCfg?.[2] || {});
  const levels = Object.values(mCfg?.[3] || {});
  const claims = Array.isArray(pa?.medalClaims) ? pa.medalClaims : [];
  const members = guild
    ? readGuildMembers(store, guild, socialDb)
    : selfPlayer
      ? [{ playerId: safePlayerBrief(selfPlayer).id, level: safePlayerBrief(selfPlayer).level, fc: safePlayerBrief(selfPlayer).fc, weekVal: 0, player: selfPlayer }]
      : [];
  const out = [];
  for (const m of medals) {
    const mid = asInt(m?.i2d, 0);
    if (mid <= 0) continue;
    const lvRows = levels.filter((r) => asInt(r?.m2e3dal_id, 0) === mid).sort((a, b) => asInt(a.l2e3v, 0) - asInt(b.l2e3v, 0));
    let highestLv = 0;
    const levList = [];
    const claimed = [];
    for (const r of lvRows) {
      const lv = asInt(r.l2e3v, 1);
      const rid = asInt(r.i2d, 0);
      const limit = asInt(r.l2i3mit, 0);
      const needNum = Math.max(1, asInt(r.n2u3m, 1));
      let count = 0;
      let maxVal = 0;
      for (const mem of members) {
        const v = medalMetricOfPlayer(mid, mem, pa);
        if (v > maxVal) maxVal = v;
        if (v >= limit) count++;
      }
      if (count >= needNum && lv > highestLv) highestLv = lv;
      levList.push({
        l2e3v: clampInt(lv, 0, 127),
        n2u3m: clampInt(count, 0, 127),
        v2a3l: Math.max(0, maxVal),
      });
      if (claims.includes(rid)) claimed.push({ i2d: clampInt(rid, 0, 32767) });
    }
    out.push({
      m2e3dal_id: clampInt(mid, 0, 32767),
      m2e3dal_lev: clampInt(highestLv, 0, 127),
      l2e3v_list: levList,
      r2e3ward: claimed,
    });
  }
  return out;
}

function jadeCfg(config) {
  return readConfig(config, "j4a5de_cfg") || {};
}

function jadePositions(config, jadeId) {
  const rows = jadeCfg(config)?.[2] || {};
  return Object.values(rows)
    .filter((r) => asInt(r?.i2d, 0) === jadeId)
    .sort((a, b) => asInt(a.p2o3s, 0) - asInt(b.p2o3s, 0));
}

function jadeDef(config, baseId) {
  return jadeCfg(config)?.[3]?.[String(baseId)] || null;
}

function buildJadePosList(config, jadeSlot) {
  const out = [];
  for (const [posStr, baseId] of Object.entries(jadeSlot || {})) {
    const pos = asInt(posStr, 0);
    const bid = asInt(baseId, 0);
    if (pos > 0 && bid > 0) out.push({ p2o3s: clampInt(pos, 0, 127), b2a3se_id: bid });
  }
  out.sort((a, b) => a.p2o3s - b.p2o3s);
  return out;
}

function findNextJadeUpgrade(config, fromBaseId) {
  const items = jadeCfg(config)?.[3] || {};
  for (const row of Object.values(items)) {
    if (asInt(row?.l2o3ss, 0) === fromBaseId && asInt(row?.n2u3m, 0) > 0) return row;
  }
  return null;
}

function computeJadeComposePlan(config, core, jadeSlot) {
  const lossMap = new Map();
  const gainMap = new Map();
  const tempCounts = new Map();
  for (const it of core.bag.items || []) {
    const bid = asInt(it?.b2a3se_id, 0);
    if (jadeDef(config, bid)) tempCounts.set(bid, (tempCounts.get(bid) || 0) + asInt(it.n2u3m, 0));
  }
  const updates = [];
  for (const [posStr, baseIdRaw] of Object.entries(jadeSlot || {})) {
    const pos = asInt(posStr, 0);
    let cur = asInt(baseIdRaw, 0);
    if (pos <= 0 || cur <= 0) continue;
    while (true) {
      const next = findNextJadeUpgrade(config, cur);
      if (!next) break;
      const needMore = Math.max(0, asInt(next.n2u3m, 2) - 1);
      const have = tempCounts.get(cur) || 0;
      if (have < needMore) break;
      if (needMore > 0) {
        tempCounts.set(cur, have - needMore);
        lossMap.set(cur, (lossMap.get(cur) || 0) + needMore);
      }
      cur = asInt(next.b2a3se_id, cur);
    }
    if (cur !== asInt(baseIdRaw, 0)) {
      updates.push({ pos, from: asInt(baseIdRaw, 0), to: cur });
      gainMap.set(cur, (gainMap.get(cur) || 0) + 1);
    }
  }
  return {
    updates,
    lossList: [...lossMap.entries()].map(([b2a3se_id, n2u3m]) => ({ b2a3se_id, n2u3m: clampInt(n2u3m, 0, 32767) })),
    gainList: [...gainMap.entries()].map(([b2a3se_id, n2u3m]) => ({ b2a3se_id, n2u3m: clampInt(n2u3m, 0, 32767) })),
  };
}

export function buildArmyTechJadeHandlers(protocol) {
  return [
    // 15373: Guild tech info
    {
      id: 15373,
      status: "implemented",
      note: "读取军团科技4个领域的阶数、培养值（*10000）、装备与背包、保底计数",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15373, { l2i3st: [], t2i3mes: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const list = [];
        for (let k = 1; k <= 4; k++) {
          const t = pa.tech.items[k];
          list.push({
            k2j3_id: k,
            s2t3ep: clampInt(t.step, 0, 32767),
            c2u3lture: Math.max(0, asInt(t.culture, 0)),
            e2q3m: t.eqm ? [formatTechEquip(t.eqm)] : [],
            b2a3g: t.bag.map(formatTechEquip).filter(Boolean),
            f2l3oors: floorsToArray(t.floors),
          });
        }
        savePlayer(ctx);
        return fillReply(protocol, 15373, { l2i3st: list, t2i3mes: clampInt(pa.tech.buildTimes, 0, 32767) });
      },
    },

    // 15374: Single tech realm query/sync
    {
      id: 15374,
      status: "implemented",
      note: "查询单个科技领域当前阶数与培养进度",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15374, { k2j3_id: 1, s2t3ep: 0, c2u3lture: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const t = pa.tech.items[kjId];
        return fillReply(protocol, 15374, {
          k2j3_id: kjId,
          s2t3ep: clampInt(t.step, 0, 32767),
          c2u3lture: Math.max(0, asInt(t.culture, 0)),
        });
      },
    },

    // 15375: Cultivate guild tech (spends item from g4u5ild_kj_cfg[1].i2t3em_id)
    {
      id: 15375,
      status: "implemented",
      note: "军团科技培养（真实扣道具，培养值按 c2o3nvert 累加并回推 15374）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15375, { r2e3s: 0, m2s3g: "no player" });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const type = asInt(ctx.data?.t2y3pe, 1);
        const rawReqNum = asInt(ctx.data?.n2u3m, 0);
        if (rawReqNum < 0) return fillReply(protocol, 15375, { r2e3s: 0, m2s3g: "参数错误" });
        const reqNum = rawReqNum;
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const t = pa.tech.items[kjId];
        const stepRow = kjStepRow(ctx.config, kjId, t.step);
        if (!stepRow) return fillReply(protocol, 15375, { r2e3s: 0, m2s3g: "已达最高阶" });
        const misc = kjMisc(ctx.config, kjId);
        const costId = asInt(misc.i2t3em_id, 20140101);
        const onceLoss = Math.max(1, asInt(stepRow.l2o3ss_num, 10));
        const convert = Math.max(1, asInt(misc.c2o3nvert, 1000));
        const maxCultureRaw = Math.max(convert, asInt(stepRow.c2u3lture, 10) * 10000);
        if (t.culture >= maxCultureRaw) {
          return fillReply(protocol, 15375, { r2e3s: 0, m2s3g: "当前培养已满，请升阶" });
        }
        const needItems = reqNum > 0 ? reqNum : type === 2 ? onceLoss * 10 : onceLoss;
        const maxNeedItems = Math.max(1, Math.ceil((maxCultureRaw - t.culture) / convert));
        const actualItems = Math.min(needItems, maxNeedItems);
        if (!spendItems(ctx, [{ id: costId, num: actualItems }])) {
          return fillReply(protocol, 15375, { r2e3s: 0, m2s3g: "培养材料不足" });
        }
        t.culture = Math.min(maxCultureRaw, asInt(t.culture, 0) + actualItems * convert);
        savePlayer(ctx);
        ctx.send(15374, fillReply(protocol, 15374, { k2j3_id: kjId, s2t3ep: t.step, c2u3lture: t.culture }));
        return fillReply(protocol, 15375, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15376: Step up guild tech realm
    {
      id: 15376,
      status: "implemented",
      note: "军团科技升阶（校验培养满值与 s2t3ep_loss 消耗，推送 15374）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15376, { r2e3s: 0, m2s3g: "no player", k2j3_id: 0 });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const t = pa.tech.items[kjId];
        const curRow = kjStepRow(ctx.config, kjId, t.step);
        const nextRow = kjStepRow(ctx.config, kjId, t.step + 1);
        if (!curRow || !nextRow) {
          return fillReply(protocol, 15376, { r2e3s: 0, m2s3g: "已达最高阶", k2j3_id: kjId });
        }
        const maxCultureRaw = Math.max(10000, asInt(curRow.c2u3lture, 10) * 10000);
        if (t.culture < maxCultureRaw) {
          return fillReply(protocol, 15376, { r2e3s: 0, m2s3g: "培养值不足", k2j3_id: kjId });
        }
        const loss = parseGoodsStr(curRow.s2t3ep_loss);
        if (loss.length && !spendItems(ctx, loss)) {
          return fillReply(protocol, 15376, { r2e3s: 0, m2s3g: "升阶材料不足", k2j3_id: kjId });
        }
        t.step += 1;
        t.culture = 0;
        savePlayer(ctx);
        ctx.send(15374, fillReply(protocol, 15374, { k2j3_id: kjId, s2t3ep: t.step, c2u3lture: 0 }));
        return fillReply(protocol, 15376, { r2e3s: 1, m2s3g: "ok", k2j3_id: kjId });
      },
    },

    // 15390: Build / forge tech equipment
    {
      id: 15390,
      status: "implemented",
      note: "打造军团科技装备（每日上限、保底计数、词条生成并入科技背包）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15390, { r2e3s: 0, m2s3g: "no player" });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const star = Math.max(1, clampInt(ctx.data?.s2t3ar, 1, 10));
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const maxTimes = Math.max(1, asInt(kjCfg(ctx.config)?.[6]?.m2a3ke_max_times?.v2a3lue, 100));
        if (pa.tech.buildTimes >= maxTimes) {
          return fillReply(protocol, 15390, { r2e3s: 0, m2s3g: "今日打造次数已满" });
        }
        const t = pa.tech.items[kjId];
        if (t.bag.length >= 200) {
          return fillReply(protocol, 15390, { r2e3s: 0, m2s3g: "科技背包已满" });
        }
        const floorCfg = kjFloorThresholds(ctx.config);
        const pityColor = 6;
        const pityKey = `${star}_${pityColor}`;
        const pityLimit = floorCfg[pityColor] || 20;
        const curPity = asInt(t.floors[pityKey], 0) + 1;
        const seed = pa.tech.nextEquipId * 37 + kjId * 11 + star * 7;
        const color = curPity >= pityLimit ? 6 : 2 + (seed % 4);
        const cfgRow = pickTechEquipCfg(ctx.config, kjId, star, color);
        const loss = parseGoodsStr(cfgRow.l2o3ss);
        if (loss.length && !spendItems(ctx, loss)) {
          return fillReply(protocol, 15390, { r2e3s: 0, m2s3g: "打造材料不足" });
        }
        t.floors[pityKey] = color >= 6 ? 0 : curPity;
        const equip = {
          i2d: pa.tech.nextEquipId++,
          b2a3se_id: asInt(cfgRow.b2a3se_id, 1012),
          a2t3tr_list: makeEquipAttrs(cfgRow, seed),
        };
        t.bag.push(equip);
        pa.tech.buildTimes += 1;
        savePlayer(ctx);
        return fillReply(protocol, 15390, {
          r2e3s: 1,
          m2s3g: "ok",
          t2i3mes: pa.tech.buildTimes,
          k2j3_id: kjId,
          i2d: equip.i2d,
          b2a3se_id: equip.b2a3se_id,
          a2t3tr_list: equip.a2t3tr_list,
          f2l3oors: floorsToArray(t.floors),
        });
      },
    },

    // 15391: Wear / swap tech equipment
    {
      id: 15391,
      status: "implemented",
      note: "穿戴/替换科技装备（背包与穿戴槽位交换）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15391, { r2e3s: 0, m2s3g: "no player" });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const id = asInt(ctx.data?.i2d, 0);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const t = pa.tech.items[kjId];
        const idx = t.bag.findIndex((e) => asInt(e.i2d, 0) === id);
        if (idx < 0) return fillReply(protocol, 15391, { r2e3s: 0, m2s3g: "装备不存在", k2j3_id: kjId });
        const [wear] = t.bag.splice(idx, 1);
        let addId = 0;
        if (t.eqm) {
          addId = asInt(t.eqm.i2d, 0);
          t.bag.push(t.eqm);
        }
        t.eqm = wear;
        savePlayer(ctx);
        return fillReply(protocol, 15391, {
          r2e3s: 1,
          m2s3g: "ok",
          k2j3_id: kjId,
          w2e3ar_id: asInt(wear.i2d, 0),
          a2d3d_id: addId,
        });
      },
    },

    // 15392: Decompose tech equipment
    {
      id: 15392,
      status: "implemented",
      note: "分解科技背包中的装备并发放 r2e3solve 奖励",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15392, { r2e3s: 0, m2s3g: "no player", i2d3s: [] });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const rawIds = Array.isArray(ctx.data?.i2d3s) ? ctx.data.i2d3s : [];
        const wanted = new Set(rawIds.map((x) => asInt(x?.i2d ?? x, 0)).filter((n) => n > 0));
        if (wanted.size === 0) return fillReply(protocol, 15392, { r2e3s: 0, m2s3g: "未选择装备", k2j3_id: kjId, i2d3s: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const t = pa.tech.items[kjId];
        const cfgMap = kjCfg(ctx.config)?.[3] || {};
        const removed = [];
        const rewards = [];
        t.bag = t.bag.filter((eq) => {
          const eid = asInt(eq.i2d, 0);
          if (!wanted.has(eid)) return true;
          removed.push({ i2d: eid });
          const r = parseGoodsStr(cfgMap[String(eq.b2a3se_id)]?.r2e3solve || "{2,100}");
          rewards.push(...r);
          return false;
        });
        if (removed.length === 0) {
          return fillReply(protocol, 15392, { r2e3s: 0, m2s3g: "未找到可分解装备", k2j3_id: kjId, i2d3s: [] });
        }
        if (rewards.length) grantItems(ctx, rewards);
        savePlayer(ctx);
        return fillReply(protocol, 15392, { r2e3s: 1, m2s3g: "ok", k2j3_id: kjId, i2d3s: removed });
      },
    },

    // 15393: Wash / transfer entry from bag equip to worn equip
    {
      id: 15393,
      status: "implemented",
      note: "科技装备词条洗炼转移（从背包装备转移到已穿戴装备槽位）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15393, { r2e3s: 0, m2s3g: "no player" });
        const kjId = clampInt(ctx.data?.k2j3_id, 1, 4);
        const id = asInt(ctx.data?.i2d, 0);
        const pos = clampInt(ctx.data?.p2o3s, 1, 10);
        const targetPos = clampInt(ctx.data?.t2a3rget_pos, 1, 10);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const t = pa.tech.items[kjId];
        if (!t.eqm) return fillReply(protocol, 15393, { r2e3s: 0, m2s3g: "未穿戴科技装备", k2j3_id: kjId, i2d: id });
        const bagEq = t.bag.find((e) => asInt(e.i2d, 0) === id);
        if (!bagEq) return fillReply(protocol, 15393, { r2e3s: 0, m2s3g: "材料装备不存在", k2j3_id: kjId, i2d: id });
        const srcIdx = bagEq.a2t3tr_list.findIndex((a) => asInt(a.p2o3s, 0) === targetPos);
        if (srcIdx < 0) return fillReply(protocol, 15393, { r2e3s: 0, m2s3g: "词条不存在", k2j3_id: kjId, i2d: id });
        const [entry] = bagEq.a2t3tr_list.splice(srcIdx, 1);
        const moved = { ...entry, p2o3s: pos };
        const dstIdx = t.eqm.a2t3tr_list.findIndex((a) => asInt(a.p2o3s, 0) === pos);
        if (dstIdx >= 0) t.eqm.a2t3tr_list[dstIdx] = moved;
        else t.eqm.a2t3tr_list.push(moved);
        savePlayer(ctx);
        return fillReply(protocol, 15393, {
          r2e3s: 1,
          m2s3g: "ok",
          k2j3_id: kjId,
          i2d: id,
          a2t3tr_list: bagEq.a2t3tr_list,
          w2e3ar_attr: t.eqm.a2t3tr_list,
        });
      },
    },

    // 15400: Guild medals overview
    {
      id: 15400,
      status: "implemented",
      note: "读取军团勋章进度与已领取奖励（基于公会成员数据计算）",
      fn: (ctx) => {
        if (!ctx.player) {
          // Client bc1fzinzitMedalRedf dereferences bc1vrZeZFward.indexOf even when empty/missing.
          return fillReply(protocol, 15400, { l2i3st: computeMedalInfo(ctx.config, null, null, ctx.store, null, null) });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const list = computeMedalInfo(ctx.config, guild, socialDb, ctx.store, pa, ctx.player);
        savePlayer(ctx);
        return fillReply(protocol, 15400, { l2i3st: list });
      },
    },

    // 15401: Guild medal member ranking
    {
      id: 15401,
      status: "implemented",
      note: "读取指定勋章的公会成员排行",
      fn: (ctx) => {
        const medalId = clampInt(ctx.data?.m2e3dal_id, 1, 32767);
        if (!ctx.player) return fillReply(protocol, 15401, { m2e3dal_id: medalId, l2i3st: [] });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const members = guild
          ? readGuildMembers(ctx.store, guild, socialDb)
          : [{ playerId: safePlayerBrief(ctx.player).id, name: safePlayerBrief(ctx.player).name, level: safePlayerBrief(ctx.player).level, fc: safePlayerBrief(ctx.player).fc, post: 100, weekVal: 0, player: ctx.player }];
        const rows = members
          .map((m) => ({
            m,
            val: medalMetricOfPlayer(medalId, m, pa),
          }))
          .sort((a, b) => b.val - a.val || a.m.playerId - b.m.playerId)
          .slice(0, 50)
          .map((entry, idx) => ({
            p2l3ayer_id: entry.m.playerId,
            p2l3ayer_name: entry.m.name,
            f2c: clampInt(entry.m.fc, 0, 2147483647),
            l2e3v: clampInt(entry.m.level, 1, 32767),
            o2f3ficer_id: entry.m.post >= 100 ? 1 : 0,
            s2h3ow: playerShow(entry.m.player || { id: entry.m.playerId, level: entry.m.level }, "int8", "string"),
            r2a3nk: clampInt(idx + 1, 1, 127),
            v2a3l: Math.max(0, entry.val),
            s2e3c: nowSec(ctx),
          }));
        return fillReply(protocol, 15401, { m2e3dal_id: medalId, l2i3st: rows });
      },
    },

    // 15404: Claim guild medal reward
    {
      id: 15404,
      status: "implemented",
      note: "领取军团勋章档位奖励（幂等、真实发奖）",
      fn: (ctx) => {
        const rid = asInt(ctx.data?.i2d, 0);
        if (!ctx.player) return fillReply(protocol, 15404, { r2e3s: 0, m2s3g: "no player", i2d: rid });
        const lvCfg = readConfig(ctx.config, "g4u5ild_medal_cfg")?.[3]?.[String(rid)];
        if (!lvCfg) return fillReply(protocol, 15404, { r2e3s: 0, m2s3g: "勋章奖励不存在", i2d: rid });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (pa.medalClaims.includes(rid)) {
          return fillReply(protocol, 15404, { r2e3s: 0, m2s3g: "已领取", i2d: rid });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const info = computeMedalInfo(ctx.config, guild, socialDb, ctx.store, pa, ctx.player);
        const medal = info.find((x) => x.m2e3dal_id === asInt(lvCfg.m2e3dal_id, 0));
        const reached = medal && medal.m2e3dal_lev >= asInt(lvCfg.l2e3v, 1);
        if (!reached) {
          return fillReply(protocol, 15404, { r2e3s: 0, m2s3g: "勋章等级尚未达成", i2d: rid });
        }
        const reward = parseGoodsStr(lvCfg.r2e3ward);
        if (reward.length) grantItems(ctx, reward);
        pa.medalClaims.push(rid);
        const { acc, db } = loadArmyDb(ctx.store);
        if (guild) {
          const ga = ensureGuildArmy(db, guild.id, ctx);
          const pk = String(safePlayerBrief(ctx.player).id);
          if (!Array.isArray(ga.medalClaims[pk])) ga.medalClaims[pk] = [];
          if (!ga.medalClaims[pk].includes(rid)) ga.medalClaims[pk].push(rid);
        }
        persistBoth(ctx, acc);
        return fillReply(protocol, 15404, { r2e3s: 1, m2s3g: "ok", i2d: rid });
      },
    },

    // 22800: All jade slots
    {
      id: 22800,
      status: "implemented",
      note: "读取全部4个宝玉盘的镶嵌状态",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22800, { j2a3de_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const list = [];
        for (let j = 1; j <= 4; j++) {
          list.push({ j2a3de_id: j, p2o3s_list: buildJadePosList(ctx.config, pa.jade[j]) });
        }
        return fillReply(protocol, 22800, { j2a3de_list: list });
      },
    },

    // 22801: Single jade slot
    {
      id: 22801,
      status: "implemented",
      note: "读取单个宝玉盘的镶嵌状态",
      fn: (ctx) => {
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        if (!ctx.player) return fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) });
      },
    },

    // 22802: Wear jade
    {
      id: 22802,
      status: "implemented",
      note: "镶嵌宝玉（真实扣背包道具，旧宝玉退回背包）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22802, { r2e3s: 0, m2s3g: "no player" });
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        const pos = clampInt(ctx.data?.p2o3s, 1, 20);
        const itemUid = asInt(ctx.data?.i2t3em_id, 0);
        const { core } = ensureCore(ctx.player, ctx.config);
        const item = findBagItem(core, itemUid);
        if (!item) return fillReply(protocol, 22802, { r2e3s: 0, m2s3g: "宝玉不存在" });
        const baseId = asInt(item.b2a3se_id, 0);
        if (!jadeDef(ctx.config, baseId)) return fillReply(protocol, 22802, { r2e3s: 0, m2s3g: "非宝玉道具" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const oldBase = asInt(pa.jade[jadeId][pos], 0);
        if (!removeBagItem(core, itemUid, 1)) {
          return fillReply(protocol, 22802, { r2e3s: 0, m2s3g: "扣除宝玉失败" });
        }
        if (oldBase > 0) addBagItem(core, oldBase, 1, ctx.config, { allowOverflow: true });
        pa.jade[jadeId][pos] = baseId;
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22802, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 22803: Take off jade
    {
      id: 22803,
      status: "implemented",
      note: "卸下宝玉并退回背包",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22803, { r2e3s: 0, m2s3g: "no player" });
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        const pos = clampInt(ctx.data?.p2o3s, 1, 20);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const curBase = asInt(pa.jade[jadeId][pos], 0);
        if (curBase <= 0) return fillReply(protocol, 22803, { r2e3s: 0, m2s3g: "该槽位无宝玉" });
        const { core } = ensureCore(ctx.player, ctx.config);
        addBagItem(core, curBase, 1, ctx.config, { allowOverflow: true });
        delete pa.jade[jadeId][pos];
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22803, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 22804: Batch wear jade
    {
      id: 22804,
      status: "implemented",
      note: "一键镶嵌宝玉（逐槽位校验并交换背包道具）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22804, { r2e3s: 0, m2s3g: "no player" });
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        const list = Array.isArray(ctx.data?.p2o3s_list) ? ctx.data.p2o3s_list : [];
        if (list.length === 0) return fillReply(protocol, 22804, { r2e3s: 0, m2s3g: "参数为空" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { core } = ensureCore(ctx.player, ctx.config);
        let changed = 0;
        for (const row of list) {
          const pos = clampInt(row?.p2o3s, 1, 20);
          const itemUid = asInt(row?.i2t3em_id, 0);
          const item = findBagItem(core, itemUid);
          if (!item || !jadeDef(ctx.config, item.b2a3se_id)) continue;
          const baseId = asInt(item.b2a3se_id, 0);
          const oldBase = asInt(pa.jade[jadeId][pos], 0);
          if (!removeBagItem(core, itemUid, 1)) continue;
          if (oldBase > 0) addBagItem(core, oldBase, 1, ctx.config, { allowOverflow: true });
          pa.jade[jadeId][pos] = baseId;
          changed++;
        }
        if (changed === 0) return fillReply(protocol, 22804, { r2e3s: 0, m2s3g: "没有可镶嵌的宝玉" });
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22804, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 22805: Batch take off jade
    {
      id: 22805,
      status: "implemented",
      note: "一键卸下宝玉盘全部宝玉并退回背包",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22805, { r2e3s: 0, m2s3g: "no player" });
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { core } = ensureCore(ctx.player, ctx.config);
        const entries = Object.entries(pa.jade[jadeId]);
        if (entries.length === 0) return fillReply(protocol, 22805, { r2e3s: 0, m2s3g: "没有可卸下的宝玉" });
        for (const [posStr, baseId] of entries) {
          if (asInt(baseId, 0) > 0) addBagItem(core, asInt(baseId, 0), 1, ctx.config, { allowOverflow: true });
          delete pa.jade[jadeId][posStr];
        }
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22805, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 22806: Single jade compose / upgrade
    {
      id: 22806,
      status: "implemented",
      note: "合成升级指定宝玉（按 j4a5de_cfg[3] 校验材料与数量）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 22806, { r2e3s: 0, m2s3g: "no player" });
        const targetBaseOrUid = asInt(ctx.data?.i2t3em_id, 0);
        const jadeId = clampInt(ctx.data?.j2a3de_id, 0, 4);
        const pos = clampInt(ctx.data?.p2o3s, 0, 20);
        const { core } = ensureCore(ctx.player, ctx.config);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        let curBase = 0;
        let usingSlot = false;
        if (jadeId > 0 && pos > 0 && asInt(pa.jade[jadeId][pos], 0) > 0) {
          curBase = asInt(pa.jade[jadeId][pos], 0);
          usingSlot = true;
        } else {
          const it = findBagItem(core, targetBaseOrUid);
          if (it) curBase = asInt(it.b2a3se_id, 0);
          else if (jadeDef(ctx.config, targetBaseOrUid)) curBase = targetBaseOrUid;
        }
        if (curBase <= 0) return fillReply(protocol, 22806, { r2e3s: 0, m2s3g: "宝玉不存在" });
        const nextRow = findNextJadeUpgrade(ctx.config, curBase);
        if (!nextRow) return fillReply(protocol, 22806, { r2e3s: 0, m2s3g: "已达最高阶" });
        const totalNeed = Math.max(2, asInt(nextRow.n2u3m, 2));
        const bagNeed = usingSlot ? totalNeed - 1 : totalNeed;
        if (bagCount(core, curBase) < bagNeed) {
          return fillReply(protocol, 22806, { r2e3s: 0, m2s3g: "合成材料不足" });
        }
        if (bagNeed > 0 && !removeBagByBase(core, curBase, bagNeed)) {
          return fillReply(protocol, 22806, { r2e3s: 0, m2s3g: "合成材料不足" });
        }
        const nextBaseId = asInt(nextRow.b2a3se_id, curBase);
        if (usingSlot) pa.jade[jadeId][pos] = nextBaseId;
        else addBagItem(core, nextBaseId, 1, ctx.config, { allowOverflow: true });
        savePlayer(ctx);
        if (usingSlot && typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22806, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 22807: Preview batch jade compose
    {
      id: 22807,
      status: "implemented",
      note: "预览一键宝玉合成的消耗与产出",
      fn: (ctx) => {
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        if (!ctx.player) return fillReply(protocol, 22807, { j2a3de_id: jadeId, l2o3ss_list: [], g2a3in_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { core } = ensureCore(ctx.player, ctx.config);
        const plan = computeJadeComposePlan(ctx.config, core, pa.jade[jadeId]);
        return fillReply(protocol, 22807, {
          j2a3de_id: jadeId,
          l2o3ss_list: plan.lossList,
          g2a3in_list: plan.gainList,
        });
      },
    },

    // 22809: Execute batch jade compose
    {
      id: 22809,
      status: "implemented",
      note: "执行一键宝玉合成（真实扣背包材料并升级已镶嵌宝玉）",
      fn: (ctx) => {
        const jadeId = clampInt(ctx.data?.j2a3de_id, 1, 4);
        if (!ctx.player) return fillReply(protocol, 22809, { j2a3de_id: jadeId, r2e3s: 0, m2s3g: "no player" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { core } = ensureCore(ctx.player, ctx.config);
        const plan = computeJadeComposePlan(ctx.config, core, pa.jade[jadeId]);
        if (plan.updates.length === 0) {
          return fillReply(protocol, 22809, { j2a3de_id: jadeId, r2e3s: 0, m2s3g: "没有可合成的宝玉" });
        }
        for (const loss of plan.lossList) {
          if (bagCount(core, loss.b2a3se_id) < loss.n2u3m) {
            return fillReply(protocol, 22809, { j2a3de_id: jadeId, r2e3s: 0, m2s3g: "合成材料不足" });
          }
        }
        for (const loss of plan.lossList) {
          if (!removeBagByBase(core, loss.b2a3se_id, loss.n2u3m)) {
            return fillReply(protocol, 22809, { j2a3de_id: jadeId, r2e3s: 0, m2s3g: "扣除合成材料失败" });
          }
        }
        for (const upd of plan.updates) pa.jade[jadeId][upd.pos] = upd.to;
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          ctx.send(22801, fillReply(protocol, 22801, { j2a3de_id: jadeId, p2o3s_list: buildJadePosList(ctx.config, pa.jade[jadeId]) }));
        }
        return fillReply(protocol, 22809, { j2a3de_id: jadeId, r2e3s: 1, m2s3g: "ok" });
      },
    },
  ];
}
