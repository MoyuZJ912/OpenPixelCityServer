// SLG War Batch B · 迷宫探索（mazectrl.ts — 21 条 C->S 协议）
// 协议范围：20201-20206, 20210, 20212-20214, 20216-20220, 20222-20224, 20226-20228
// 成功约定：c2o3de = 1 成功，c2o3de = 0 失败（并附 m2s3g）。
import { ensureCore } from "../core/state.js";
import {
  asInt,
  clampInt,
  fillReply,
  getBucket,
  grantItems,
  nowMs,
  nowSec,
  parseGoodsStr,
  readConfig,
  safePlayerBrief,
  savePlayer,
  spendItems,
  todayKey,
  toInt64Str,
  toNum,
} from "../ext-helpers.js";

const DEFAULT_PATH = "systems/slg/war-b.js";
const RESET_CYCLE_SEC = 2 * 24 * 60 * 60;
const EVENT_NORMAL = 1;
const EVENT_ADVANCE = 2;
const EVENT_RECRUIT = 3;
const EVENT_FEAST = 5;
const EVENT_DOCTOR = 6;
const EVENT_SHOP = 7;
const EVENT_BOSS = 8;
const EVENT_TREASURE = 10;

const ST_UNSELECTED = 0; // bc1e1
const ST_SELECTED = 1; // bc1e2
const ST_WAIT_RELIC = 2; // bc1e3
const ST_DONE = 3; // bc1e4
const ST_VANISHED = 4; // bc1e5

const BATTLE_TYPES = new Set([EVENT_NORMAL, EVENT_ADVANCE, EVENT_BOSS, EVENT_TREASURE]);
const FALLBACK_HEROES = [101010, 102020, 105020, 202020, 305010, 405010, 505010, 505030];

function pushIfExists(ctx, protocol, id, payload) {
  if (!protocol?.s1toc2?.has(id) || typeof ctx?.send !== "function") return;
  const filled = fillReply(protocol, id, payload);
  if (filled) ctx.send(id, filled);
}

function getMazeCfg(config) {
  const raw = readConfig(config, "m4a5ze_cfg") || {};
  return {
    consts: raw[1] || {},
    events: raw[3] || {},
    eventTypes: raw[4] || {},
    relics: raw[7] || {},
    shops: raw[8] || {},
    achievements: raw[12] || {},
  };
}

function cfgVal(consts, key, fallback) {
  const entry = consts && consts[key];
  if (entry && entry.v2a3l !== undefined) return entry.v2a3l;
  return fallback;
}

function seededPick(list, count, seed) {
  if (!Array.isArray(list) || list.length === 0 || count <= 0) return [];
  const pool = [...list];
  const out = [];
  let s = (Math.abs(toNum(seed, 1)) + 1315423911) >>> 0;
  while (out.length < count && pool.length > 0) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const idx = s % pool.length;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function parseJsonPairs(str) {
  if (Array.isArray(str)) return str;
  if (typeof str !== "string") return [];
  const out = [];
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(str))) out.push({ id: toNum(m[1]), num: toNum(m[2]) });
  return out;
}

function buildHeroPool(config) {
  const hCfg = readConfig(config, "h4e5ro_cfg") || {};
  const sheet2 = hCfg[2] || {};
  const ids = Object.values(sheet2)
    .map((h) => toNum(h?.b2a3se_id, 0))
    .filter((id) => id > 0);
  return ids.length > 0 ? ids : FALLBACK_HEROES;
}

function makeRentHero(config, baseId, heroId, level, star = 5) {
  const hCfg = readConfig(config, "h4e5ro_cfg") || {};
  const def = hCfg[2]?.[String(baseId)] || {};
  const lv = clampInt(level, 1, 500);
  const st = clampInt(star, 1, 20);
  const fc = lv * 120 + st * 450;
  return {
    i2d: heroId,
    b2a3se_id: baseId,
    s2t3age: clampInt(Math.floor(lv / 20), 0, 15),
    l2e3vel: lv,
    c2o3lor: clampInt(def.i2n3it_color ?? 5, 1, 8),
    c2a3reer: clampInt(def.c2a3reer ?? 1, 1, 6),
    r2e3alm: clampInt(def.r2e3alm ?? 1, 1, 6),
    s2t3ar: st,
    f2c: toInt64Str(fc),
    l2o3ck: 0,
    f2i3eld_list: [],
    a2t3tr_list: [
      { k2e3y: 2, v2a3lue: fc * 6 },
      { k2e3y: 3, v2a3lue: fc },
    ],
    r2a3nk: 0,
    f2a3shion_id: 0,
    r2u3ne_list: [],
    d2r3agon_soul_status: 0,
    e2q3uip_list: [],
    d2r3agon_equip_list: [],
    j2x3_list: [],
    a2w3aken: [],
    l2i3nk_id: 0,
    l2i3nk_weapon: 0,
    g2e3ar_list: [],
    e2x3tra_attr: [],
    y2h3_active: 0,
    y2h3_level: 0,
    y2h3_level_status: 0,
    y2h3_star: 0,
    y2h3_star_status: 0,
  };
}

function makeEnemyHero(config, baseId, heroId, level, star = 5) {
  const hCfg = readConfig(config, "h4e5ro_cfg") || {};
  const def = hCfg[2]?.[String(baseId)] || {};
  const lv = clampInt(level, 1, 500);
  const st = clampInt(star, 1, 20);
  const fc = lv * 100 + st * 350;
  return {
    i2d: heroId,
    b2a3se_id: baseId,
    r2e3alm: clampInt(def.r2e3alm ?? 1, 1, 6),
    c2a3reer: clampInt(def.c2a3reer ?? 1, 1, 6),
    n2a3me: typeof def.n2a3me === "string" ? def.n2a3me : `守卫${baseId}`,
    l2e3vel: lv,
    s2t3age: clampInt(Math.floor(lv / 20), 0, 15),
    s2t3ar: st,
    c2o3lor: clampInt(def.i2n3it_color ?? 4, 1, 8),
    f2c: fc,
    h2p: 10000,
  };
}

function generateLayerEvents(config, layer, isDiff, playerLevel, seedBase) {
  const cfg = getMazeCfg(config);
  const allEvents = Object.values(cfg.events).filter((e) => toNum(e?.l2a3yer, 0) === layer);
  const byType = (t) => allEvents.filter((e) => toNum(e?.t2y3pe, 0) === t);
  const normals = byType(EVENT_NORMAL);
  const advances = byType(EVENT_ADVANCE);
  const recruits = byType(EVENT_RECRUIT);
  const feasts = byType(EVENT_FEAST);
  const doctors = byType(EVENT_DOCTOR);
  const shops = byType(EVENT_SHOP);
  const bosses = byType(EVENT_BOSS);
  const treasures = byType(EVENT_TREASURE);

  const fallbackId = (arr, defId) => (arr[0] ? toNum(arr[0].i2d, defId) : defId);
  const pickFrom = (arr, seed, defId) => {
    if (!arr.length) return defId;
    return toNum(arr[Math.abs(seed) % arr.length].i2d, defId);
  };

  const relicIds = Object.keys(cfg.relics).map((k) => toNum(k, 0)).filter((k) => k > 0);
  const shopIds = Object.keys(cfg.shops).map((k) => toNum(k, 0)).filter((k) => k > 0);
  const heroPool = buildHeroPool(config);
  const diffFix = isDiff ? toNum(cfgVal(cfg.consts, "d2i3ff_lev_fix", 20), 20) : 0;
  const pubGenNum = clampInt(
    toNum(cfgVal(cfg.consts, isDiff ? "p2u3b_diff_gen_num" : "p2u3b_gen_num", 4), 4),
    1,
    6,
  );
  const baseLv = clampInt(playerLevel + diffFix + (layer - 1) * 5, 5, 400);

  // 10 行 × 5 列，Boss 固定在 index 48（与 one_key_mop_route 尾项 48 一致）
  const layout = [
    { idx: 2, t: EVENT_NORMAL },
    { idx: 3, t: EVENT_NORMAL },
    { idx: 4, t: EVENT_NORMAL },
    { idx: 7, t: EVENT_RECRUIT },
    { idx: 8, t: EVENT_NORMAL },
    { idx: 9, t: EVENT_ADVANCE },
    { idx: 12, t: EVENT_NORMAL },
    { idx: 13, t: shops.length ? EVENT_SHOP : EVENT_NORMAL },
    { idx: 14, t: EVENT_ADVANCE },
    { idx: 17, t: EVENT_FEAST },
    { idx: 18, t: EVENT_ADVANCE },
    { idx: 19, t: EVENT_DOCTOR },
    { idx: 22, t: EVENT_NORMAL },
    { idx: 23, t: treasures.length ? EVENT_TREASURE : EVENT_ADVANCE },
    { idx: 24, t: EVENT_NORMAL },
    { idx: 27, t: shops.length ? EVENT_SHOP : EVENT_RECRUIT },
    { idx: 28, t: EVENT_ADVANCE },
    { idx: 29, t: EVENT_FEAST },
    { idx: 32, t: EVENT_NORMAL },
    { idx: 33, t: EVENT_RECRUIT },
    { idx: 34, t: EVENT_ADVANCE },
    { idx: 37, t: EVENT_DOCTOR },
    { idx: 38, t: EVENT_ADVANCE },
    { idx: 39, t: shops.length ? EVENT_SHOP : EVENT_FEAST },
    { idx: 42, t: EVENT_FEAST },
    { idx: 43, t: EVENT_NORMAL },
    { idx: 44, t: EVENT_DOCTOR },
    { idx: 48, t: EVENT_BOSS },
  ];

  const events = [];
  let nextRentId = layer * 10000 + 1;
  let nextEnemyId = layer * 20000 + 1;
  for (const slot of layout) {
    let eventId = 1;
    const s = seedBase + slot.idx * 31 + layer * 997;
    if (slot.t === EVENT_NORMAL) eventId = pickFrom(normals, s, fallbackId(allEvents, 1));
    else if (slot.t === EVENT_ADVANCE) eventId = pickFrom(advances, s, pickFrom(normals, s, 10));
    else if (slot.t === EVENT_RECRUIT) eventId = pickFrom(recruits, s, 19);
    else if (slot.t === EVENT_FEAST) eventId = pickFrom(feasts, s, 20);
    else if (slot.t === EVENT_DOCTOR) eventId = pickFrom(doctors, s, 21);
    else if (slot.t === EVENT_SHOP) eventId = pickFrom(shops, s, 44);
    else if (slot.t === EVENT_TREASURE) eventId = pickFrom(treasures, s, pickFrom(advances, s, 10));
    else if (slot.t === EVENT_BOSS) eventId = pickFrom(bosses, s, 22);

    const eDef = cfg.events[String(eventId)] || {};
    const type = toNum(eDef.t2y3pe, slot.t);
    const ev = {
      eventId,
      index: slot.idx,
      status: ST_UNSELECTED,
      type,
      monId: toNum(
        cfgVal(
          cfg.consts,
          type === EVENT_BOSS
            ? "s2p3ecial_boss_model"
            : type === EVENT_ADVANCE
              ? "h2i3gh_mon_model"
              : "n2o3rmal_mon_model",
          102020,
        ),
        102020,
      ),
      fc: Math.max(
        1000,
        Math.round(
          baseLv *
            (type === EVENT_BOSS ? 260 : type === EVENT_ADVANCE ? 180 : 120) *
            (isDiff ? 1.25 : 1),
        ),
      ),
      relics: BATTLE_TYPES.has(type)
        ? seededPick(relicIds, 3, s).map((id, i) => ({ index: i + 1, id, num: 1, selected: 0 }))
        : [],
      shopIds: type === EVENT_SHOP ? seededPick(shopIds, Math.min(4, shopIds.length), s) : [],
      rentHeroes:
        type === EVENT_RECRUIT
          ? seededPick(heroPool, pubGenNum, s).map((bId) => makeRentHero(config, bId, nextRentId++, baseLv, isDiff ? 7 : 5))
          : [],
      enemyHeroes: BATTLE_TYPES.has(type)
        ? seededPick(heroPool, type === EVENT_BOSS ? 5 : 3, s + 7).map((bId) =>
            makeEnemyHero(config, bId, nextEnemyId++, baseLv + (type === EVENT_BOSS ? 8 : 0), type === EVENT_BOSS ? 7 : 5),
          )
        : [],
      rewarded: false,
    };
    events.push(ev);
  }

  const bossEv = events.find((e) => e.type === EVENT_BOSS);
  const bossDef = bossEv ? cfg.events[String(bossEv.eventId)] : null;
  const bossReward = parseGoodsStr(bossDef?.a2w3ard || "{21,60},{1,50},{2,30000}");
  return { events, bossReward };
}

function getOrResetMaze(ctx) {
  const sec = nowSec(ctx);
  const day = todayKey(nowMs(ctx));
  const brief = safePlayerBrief(ctx.player);
  const bucket = getBucket(ctx.player, "slg", "warB", () => ({}));
  if (!bucket.maze || typeof bucket.maze !== "object") {
    bucket.maze = {};
  }
  const m = bucket.maze;
  const needInit = !Array.isArray(m.events) || m.events.length === 0 || !m.resetTime || sec >= toNum(m.resetTime, 0);
  if (needInit) {
    const keepPassTimes = toNum(m.passTimes, 0);
    const keepAchievements = Array.isArray(m.claimedAchievements) ? m.claimedAchievements : [];
    const keepTickList = Array.isArray(m.tickList) ? m.tickList : [];
    const keepDiff = toNum(m.isDiff, 0) ? 1 : 0;
    const cycleSeed = Math.floor(sec / RESET_CYCLE_SEC) + toNum(brief.id, 1);
    const { events, bossReward } = generateLayerEvents(ctx.config, 1, keepDiff, brief.level, cycleSeed);
    m.layer = 1;
    m.index = 0;
    m.resetTime = sec + RESET_CYCLE_SEC;
    m.resetDay = day;
    m.events = events;
    m.relics = [];
    m.rentList = [];
    m.hpMap = {};
    m.formation = [];
    m.bossReward = bossReward;
    m.loopReward = [];
    m.status = 0;
    m.isDiff = keepDiff;
    m.passTimes = keepPassTimes;
    m.tickList = keepTickList;
    m.claimedAchievements = keepAchievements;
    m.shopBuyMap = {};
    m.encounteredShopIds = [];
    m.sweptToday = false;
    m.pendingBattle = null;
    m.battleSeq = toNum(m.battleSeq, 0);
  }
  if (!Array.isArray(m.relics)) m.relics = [];
  if (!Array.isArray(m.rentList)) m.rentList = [];
  if (!m.hpMap || typeof m.hpMap !== "object") m.hpMap = {};
  if (!Array.isArray(m.formation)) m.formation = [];
  if (!Array.isArray(m.tickList)) m.tickList = [];
  if (!Array.isArray(m.claimedAchievements)) m.claimedAchievements = [];
  if (!m.shopBuyMap || typeof m.shopBuyMap !== "object") m.shopBuyMap = {};
  if (!Array.isArray(m.encounteredShopIds)) m.encounteredShopIds = [];
  if (!Array.isArray(m.bossReward)) m.bossReward = [];
  if (!Array.isArray(m.loopReward)) m.loopReward = [];
  return m;
}

function toWireEvent(ev) {
  return {
    e2v3ent_id: ev.eventId,
    i2n3dex: ev.index,
    s2t3atus: ev.status,
    r2e3lic_list: (ev.relics || []).map((r) => ({
      i2n3dex: r.index,
      i2d: r.id,
      n2u3m: r.num,
      s2e3lected: r.selected,
    })),
    m2o3n_id: ev.monId,
    f2c: ev.fc,
  };
}

function toWireShopItem(config, shopId, buyMap, includeBuyTimes = false) {
  const cfg = getMazeCfg(config);
  const def = cfg.shops[String(shopId)];
  if (!def) return null;
  const award = parseGoodsStr(def.a2w3ard)[0] || { id: 0, num: 0 };
  const loss = parseGoodsStr(def.l2o3ss)[0] || { id: 21, num: 0 };
  const out = {
    i2d: toNum(def.i2d, shopId),
    s2h3op_id: toNum(def.i2d, shopId),
    i2t3em_base_id: award.id,
    i2t3em_num: award.num,
    c2o3nsume_id: loss.id,
    c2o3nsume_num: loss.num,
    d2i3scount: 100,
    l2i3mit: toNum(def.l2i3mit, 0),
  };
  if (includeBuyTimes) out.b2u3y_times = toNum(buyMap[String(out.i2d)], 0);
  return out;
}

function getAllHeroesWithHp(ctx, maze) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const brief = safePlayerBrief(ctx.player);
  const own = Array.isArray(core?.heroes?.list) ? core.heroes.list : [];
  const out = [];
  for (const h of own) {
    if (!h || typeof h !== "object") continue;
    const hid = toNum(h.i2d, 0);
    if (hid <= 0) continue;
    const key = `${brief.id}:${hid}`;
    const hp = maze.hpMap[key] !== undefined ? clampInt(maze.hpMap[key], 0, 10000) : 10000;
    out.push({ playerId: brief.id, id: hid, hp, isRent: false, hero: h });
  }
  for (const rh of maze.rentList) {
    if (!rh || typeof rh !== "object") continue;
    const rhid = toNum(rh.i2d, 0);
    if (rhid <= 0) continue;
    const key = `0:${rhid}`;
    const hp = maze.hpMap[key] !== undefined ? clampInt(maze.hpMap[key], 0, 10000) : 10000;
    out.push({ playerId: 0, id: rhid, hp, isRent: true, hero: rh });
  }
  return out;
}

function healAllHeroes(ctx, maze) {
  const all = getAllHeroesWithHp(ctx, maze);
  for (const item of all) {
    maze.hpMap[`${item.playerId}:${item.id}`] = 10000;
  }
  return all.map((it) => ({
    p2l3ayer_id: toInt64Str(it.playerId),
    i2d: it.id,
    h2p: 10000,
  }));
}

function healLowestHero(ctx, maze) {
  const all = getAllHeroesWithHp(ctx, maze);
  if (all.length === 0) return [];
  all.sort((a, b) => a.hp - b.hp);
  const target = all[0];
  maze.hpMap[`${target.playerId}:${target.id}`] = 10000;
  return [{ p2l3ayer_id: toInt64Str(target.playerId), i2d: target.id, h2p: 10000 }];
}

function buildMazeInfoPayload(maze) {
  return {
    l2a3yer: maze.layer,
    i2n3dex: maze.index,
    r2e3set_time: maze.resetTime,
    e2v3ent_list: maze.events.map(toWireEvent),
    r2e3lic_list: maze.relics.map((r) => ({ i2d: r.id, n2u3m: r.num })),
    r2e3nt_list: maze.rentList,
    i2s3_diff: maze.isDiff ? 1 : 0,
    s2t3atus: maze.status,
    b2o3ss_reward: maze.bossReward.map((g) => ({ i2d: g.id, n2u3m: g.num })),
    p2a3ss_times: maze.passTimes,
    t2i3ck_list: maze.tickList.map((t) => ({ e2v3ent_type: t.eventType, i2s3_tick: t.isTick })),
    r2e3ward: maze.claimedAchievements.map((id) => ({ i2d: id })),
    l2o3op_reward: maze.loopReward.map((g) => ({ i2d: g.id, n2u3m: g.num })),
  };
}

function buildSweepRewards(config, isDiff) {
  const cfg = getMazeCfg(config);
  const key = isDiff ? "o2n3e_key_mop_reward" : "o2n3e_key_mop_easy_reward";
  const raw = cfgVal(cfg.consts, key, "[{1,700},{21,6000},{2,280000}]");
  return parseGoodsStr(raw);
}

function trackShopIds(maze, ev) {
  if (!ev || ev.type !== EVENT_SHOP) return;
  for (const sid of ev.shopIds || []) {
    if (!maze.encounteredShopIds.includes(sid)) maze.encounteredShopIds.push(sid);
  }
}

export function buildMazeHandlers({ protocol }) {
  return [
    {
      id: 20201,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "迷宫主信息（含周期重置与配置生成）",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        savePlayer(ctx);
        return fillReply(protocol, 20201, buildMazeInfoPayload(maze));
      },
    },
    {
      id: 20202,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "选择迷宫事件（战斗/酒馆/盛宴/医者/商店）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const opType = asInt(req?.o2p3_type, 0);
        const args = Array.isArray(req?.a2r3g_list) ? req.a2r3g_list : [];
        const ev = maze.events.find((e) => e.index === idx);
        if (!ev) return fillReply(protocol, 20202, { c2o3de: 0, m2s3g: "event not found", i2n3dex: idx });
        if (ev.status === ST_VANISHED) {
          return fillReply(protocol, 20202, { c2o3de: 0, m2s3g: "event vanished", i2n3dex: idx });
        }
        if (ev.status !== ST_UNSELECTED) {
          return fillReply(protocol, 20202, { c2o3de: 1, m2s3g: "ok", i2n3dex: idx });
        }

        const row = Math.ceil(idx / 5);
        const rowChosen = maze.events.some(
          (other) => other.index !== idx && Math.ceil(other.index / 5) === row && other.status >= ST_SELECTED && other.status <= ST_DONE,
        );
        if (rowChosen) {
          return fillReply(protocol, 20202, { c2o3de: 0, m2s3g: "row already chosen", i2n3dex: idx });
        }
        const changed = [];
        for (const other of maze.events) {
          if (other.index !== idx && Math.ceil(other.index / 5) === row && other.status === ST_UNSELECTED) {
            other.status = ST_VANISHED;
            changed.push(toWireEvent(other));
          }
        }
        ev.status = ST_SELECTED;
        if (opType === 3 || ev.type === EVENT_RECRUIT) {
          const heroId = args[0] ? asInt(args[0].a2r3g, 0) : 0;
          const pick = (ev.rentHeroes || []).find((h) => h.i2d === heroId || h.b2a3se_id === heroId) || ev.rentHeroes?.[0];
          if (pick && !maze.rentList.some((r) => r.i2d === pick.i2d)) {
            maze.rentList.push(pick);
            pushIfExists(ctx, protocol, 20211, { r2e3nt_list: maze.rentList });
          }
        }
        if (ev.type === EVENT_SHOP) {
          trackShopIds(maze, ev);
        }
        changed.push(toWireEvent(ev));
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 20208, { e2v3ent_list: changed });
        return fillReply(protocol, 20202, { c2o3de: 1, m2s3g: "ok", i2n3dex: idx });
      },
    },
    {
      id: 20203,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "迷宫行进到指定事件格",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const ev = maze.events.find((e) => e.index === idx);
        if (!ev) return fillReply(protocol, 20203, { c2o3de: 0, m2s3g: "event not found", i2n3dex: idx });
        if (ev.status === ST_VANISHED) {
          return fillReply(protocol, 20203, { c2o3de: 0, m2s3g: "event vanished", i2n3dex: idx });
        }
        if (idx > maze.index) maze.index = idx;
        savePlayer(ctx);
        return fillReply(protocol, 20203, { c2o3de: 1, m2s3g: "ok", i2n3dex: idx });
      },
    },
    {
      id: 20204,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "切换迷宫难度（校验开启条件并重建本层）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const wantDiff = asInt(req?.i2s3_diff, 0) ? 1 : 0;
        if (wantDiff === (maze.isDiff ? 1 : 0)) {
          return fillReply(protocol, 20204, { c2o3de: 1, m2s3g: "ok" });
        }
        const cfg = getMazeCfg(ctx.config);
        const brief = safePlayerBrief(ctx.player);
        if (wantDiff === 1) {
          const needLev = toNum(cfgVal(cfg.consts, "d2i3ff_open_lev", 50), 50);
          const needPass = toNum(cfgVal(cfg.consts, "d2i3ff_open_time", 4), 4);
          if (brief.level < needLev && maze.passTimes < needPass) {
            return fillReply(protocol, 20204, { c2o3de: 0, m2s3g: "difficulty locked" });
          }
        }
        if (maze.layer > 1 || maze.status === 1 || maze.sweptToday || maze.events.some((e) => e.status >= ST_SELECTED)) {
          return fillReply(protocol, 20204, { c2o3de: 0, m2s3g: "layer already started" });
        }
        maze.isDiff = wantDiff;
        const { events, bossReward } = generateLayerEvents(
          ctx.config,
          maze.layer,
          maze.isDiff,
          brief.level,
          nowSec(ctx) + brief.id,
        );
        maze.events = events;
        maze.bossReward = bossReward;
        maze.index = 0;
        maze.status = 0;
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 20201, buildMazeInfoPayload(maze));
        return fillReply(protocol, 20204, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 20205,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "触发/结算迷宫事件（战斗奖励、遗物选项、医者/盛宴回血）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const ev = maze.events.find((e) => e.index === idx);
        if (!ev) return fillReply(protocol, 20205, { c2o3de: 0, m2s3g: "event not found" });
        if (ev.status === ST_VANISHED) return fillReply(protocol, 20205, { c2o3de: 0, m2s3g: "event vanished" });
        if (ev.status !== ST_SELECTED) return fillReply(protocol, 20205, { c2o3de: 0, m2s3g: "event not selected" });

        if (BATTLE_TYPES.has(ev.type)) {
          const brief = safePlayerBrief(ctx.player);
          const cfg = getMazeCfg(ctx.config);
          const eDef = cfg.events[String(ev.eventId)] || {};
          const rewards = ev.rewarded ? [] : parseGoodsStr(eDef.a2w3ard || "{21,50},{2,1000}");
          if (!ev.rewarded && rewards.length > 0) {
            grantItems(ctx, rewards);
            ev.rewarded = true;
          }
          const hasRelics = Array.isArray(ev.relics) && ev.relics.length > 0;
          if (ev.status < (hasRelics ? ST_WAIT_RELIC : ST_DONE)) {
            ev.status = hasRelics ? ST_WAIT_RELIC : ST_DONE;
          }
          maze.battleSeq = toNum(maze.battleSeq, 0) + 1;
          const allHeroes = getAllHeroesWithHp(ctx, maze);
          maze.pendingBattle = { index: idx, hpSnapshot: allHeroes.map((h) => ({ key: `${h.playerId}:${h.id}`, hp: h.hp })) };
          pushIfExists(ctx, protocol, 20221, {
            i2d: ev.eventId,
            r2e3sult: 1,
            r2e3sult1: 1,
            b2a3ttle_type: 10,
            r2o3und_end: 3,
            r2o3und_max: 15,
            i2n3dex: idx,
            r2e3play_id: toInt64Str(maze.battleSeq),
            r2e3ward: rewards.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
            o2b3jects: [
              {
                i2d: toInt64Str(brief.id),
                g2r3oup: 1,
                s2e3rver_id: 1,
                n2a3me: brief.name,
                s2e3x: brief.sex,
                h2e3ros: allHeroes.slice(0, 5).map((it, pos) => ({
                  i2d: it.id,
                  b2a3seid: toNum(it.hero.b2a3se_id, 101010),
                  n2a3me: `英雄${it.id}`,
                  s2t3age: toNum(it.hero.s2t3age, 0),
                  l2e3v: toNum(it.hero.l2e3vel, brief.level),
                  s2t3ar: clampInt(it.hero.s2t3ar ?? 5, 1, 20),
                  s2t3and: pos + 1,
                  a2n3ger: 0,
                  h2p: toInt64Str(it.hp),
                  m2a3php: toInt64Str(10000),
                  j2o3b: 1,
                  s2k3inid: 0,
                  b2u3ff_list: [],
                  b2o3ss: 0,
                  m2t3ype: 1,
                  s2h3ow_type: 1,
                  e2x3tra_attr: [],
                  l2o3ver_units: [],
                })),
                s2h3ow: [],
                r2e3lation: 0,
              },
              {
                i2d: toInt64Str(0),
                g2r3oup: 2,
                s2e3rver_id: 1,
                n2a3me: ev.type === EVENT_BOSS ? "迷宫首领" : "迷宫守卫",
                s2e3x: 1,
                h2e3ros: (ev.enemyHeroes || []).slice(0, 5).map((eh, pos) => ({
                  i2d: toNum(eh.i2d, pos + 1),
                  b2a3seid: toNum(eh.b2a3se_id, 101010),
                  n2a3me: typeof eh.n2a3me === "string" ? eh.n2a3me : `守卫${eh.i2d}`,
                  s2t3age: toNum(eh.s2t3age, 0),
                  l2e3v: toNum(eh.l2e3vel, brief.level),
                  s2t3ar: clampInt(eh.s2t3ar ?? 5, 1, 20),
                  s2t3and: pos + 1,
                  a2n3ger: 0,
                  h2p: toInt64Str(0),
                  m2a3php: toInt64Str(10000),
                  j2o3b: clampInt(eh.c2a3reer ?? 1, 1, 6),
                  s2k3inid: 0,
                  b2u3ff_list: [],
                  b2o3ss: ev.type === EVENT_BOSS ? 1 : 0,
                  m2t3ype: 1,
                  s2h3ow_type: 1,
                  e2x3tra_attr: [],
                  l2o3ver_units: [],
                })),
                s2h3ow: [],
                r2e3lation: 0,
              },
            ],
            p2_3stat: [],
          });
        } else if (ev.type === EVENT_FEAST) {
          if (ev.status < ST_DONE) {
            const hpList = healAllHeroes(ctx, maze);
            ev.status = ST_DONE;
            pushIfExists(ctx, protocol, 20215, { i2n3dex: idx, h2p3_list: hpList });
          }
        } else if (ev.type === EVENT_DOCTOR) {
          if (ev.status < ST_DONE) {
            const hpList = healLowestHero(ctx, maze);
            ev.status = ST_DONE;
            pushIfExists(ctx, protocol, 20215, { i2n3dex: idx, h2p3_list: hpList });
          }
        } else {
          if (ev.type === EVENT_SHOP) trackShopIds(maze, ev);
          ev.status = ST_DONE;
        }
        maze.index = Math.max(maze.index, idx);
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 20208, { e2v3ent_list: [toWireEvent(ev)] });
        return fillReply(protocol, 20205, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 20206,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询迷宫事件敌方阵容",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const ev = maze.events.find((e) => e.index === idx);
        const brief = safePlayerBrief(ctx.player);
        return fillReply(protocol, 20206, {
          i2n3dex: idx,
          p2l3ayer_id: toInt64Str(0),
          p2l3ayer_name: ev?.type === EVENT_BOSS ? "迷宫首领" : "迷宫守卫",
          p2l3ayer_fc: ev?.fc || 1000,
          p2l3ayer_lev: clampInt(brief.level + (maze.isDiff ? 20 : 0), 1, 500),
          s2h3ow: [],
          e2n3emy_hero_list: ev?.enemyHeroes || [],
        });
      },
    },
    {
      id: 20210,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询酒馆可雇佣英雄列表",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const ev = maze.events.find((e) => e.index === idx);
        return fillReply(protocol, 20210, {
          i2n3dex: idx,
          h2e3ro_list: ev?.rentHeroes || [],
        });
      },
    },
    {
      id: 20212,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "选择迷宫遗物并叠加属性清单",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const relicIdx = asInt(req?.r2e3lic_index, 0);
        const ev = maze.events.find((e) => e.index === idx);
        if (!ev) return fillReply(protocol, 20212, { c2o3de: 0, m2s3g: "event not found", i2n3dex: idx, r2e3lic_index: relicIdx });
        if (ev.status === ST_VANISHED) {
          return fillReply(protocol, 20212, { c2o3de: 0, m2s3g: "event vanished", i2n3dex: idx, r2e3lic_index: relicIdx });
        }
        const picked = (ev.relics || []).find((r) => r.index === relicIdx);
        if (!picked) return fillReply(protocol, 20212, { c2o3de: 0, m2s3g: "relic not found", i2n3dex: idx, r2e3lic_index: relicIdx });

        const alreadyPicked = (ev.relics || []).find((r) => r.selected === 1);
        if (alreadyPicked && alreadyPicked.index !== relicIdx) {
          return fillReply(protocol, 20212, { c2o3de: 0, m2s3g: "relic already picked", i2n3dex: idx, r2e3lic_index: relicIdx });
        }
        if (!alreadyPicked) {
          picked.selected = 1;
          const owned = maze.relics.find((r) => r.id === picked.id);
          if (owned) owned.num += picked.num || 1;
          else maze.relics.push({ id: picked.id, num: picked.num || 1 });
          ev.status = ST_DONE;
          savePlayer(ctx);
          pushIfExists(ctx, protocol, 20209, { r2e3lic_list: [{ i2d: picked.id, n2u3m: owned ? owned.num : picked.num || 1 }] });
          pushIfExists(ctx, protocol, 20208, { e2v3ent_list: [toWireEvent(ev)] });
        }
        return fillReply(protocol, 20212, { c2o3de: 1, m2s3g: "ok", i2n3dex: idx, r2e3lic_index: relicIdx });
      },
    },
    {
      id: 20213,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询迷宫事件商店商品",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const idx = asInt(req?.i2n3dex, 0);
        const ev = maze.events.find((e) => e.index === idx);
        trackShopIds(maze, ev);
        const list = (ev?.shopIds || [])
          .map((sid) => toWireShopItem(ctx.config, sid, maze.shopBuyMap, false))
          .filter(Boolean);
        savePlayer(ctx);
        return fillReply(protocol, 20213, { i2n3dex: idx, l2i3st: list });
      },
    },
    {
      id: 20214,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "购买迷宫商店商品（扣真实货币并发放物品）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const id = asInt(req?.i2d, 0);
        const num = asInt(req?.n2u3m, 1);
        if (id <= 0 || num <= 0 || num > 32767) {
          return fillReply(protocol, 20214, { c2o3de: 0, m2s3g: "invalid param", i2d: id, n2u3m: 0 });
        }
        const cfg = getMazeCfg(ctx.config);
        const def = cfg.shops[String(id)];
        if (!def) return fillReply(protocol, 20214, { c2o3de: 0, m2s3g: "shop item not found", i2d: id, n2u3m: 0 });
        if (!maze.encounteredShopIds.includes(id)) {
          return fillReply(protocol, 20214, { c2o3de: 0, m2s3g: "shop item locked", i2d: id, n2u3m: 0 });
        }

        const bought = toNum(maze.shopBuyMap[String(id)], 0);
        const limit = toNum(def.l2i3mit, 0);
        if (limit > 0 && bought + num > limit) {
          return fillReply(protocol, 20214, { c2o3de: 0, m2s3g: "limit exceeded", i2d: id, n2u3m: bought });
        }
        const unitCost = parseGoodsStr(def.l2o3ss);
        const totalCost = unitCost.map((c) => ({ id: c.id, num: c.num * num }));
        if (!spendItems(ctx, totalCost)) {
          return fillReply(protocol, 20214, { c2o3de: 0, m2s3g: "not enough currency", i2d: id, n2u3m: bought });
        }
        const unitAward = parseGoodsStr(def.a2w3ard);
        grantItems(ctx, unitAward.map((a) => ({ id: a.id, num: a.num * num })));
        maze.shopBuyMap[String(id)] = bought + num;
        if (!maze.encounteredShopIds.includes(id)) maze.encounteredShopIds.push(id);
        savePlayer(ctx);
        // mazemdl.ts 约定：返回 n2u3m 为累计购买次数 b2u3y_times
        return fillReply(protocol, 20214, { c2o3de: 1, m2s3g: "ok", i2d: id, n2u3m: maze.shopBuyMap[String(id)] });
      },
    },
    {
      id: 20216,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "保存迷宫出战阵型",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const list = Array.isArray(req?.l2i3st) ? req.l2i3st : [];
        maze.formation = list
          .filter((it) => it && typeof it === "object" && asInt(it.i2d, 0) > 0)
          .slice(0, 6)
          .map((it) => ({
            pos: clampInt(it.p2o3s, 1, 9),
            id: asInt(it.i2d, 0),
          }));
        savePlayer(ctx);
        return fillReply(protocol, 20216, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 20217,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询迷宫英雄血量列表（万分比）",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        const list = getAllHeroesWithHp(ctx, maze).map((it) => ({
          p2l3ayer_id: toInt64Str(it.playerId),
          i2d: it.id,
          h2p: it.hp,
        }));
        return fillReply(protocol, 20217, { h2p3_list: list });
      },
    },
    {
      id: 20218,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "使用圣愈灵药(22)全体恢复满血",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        if (!spendItems(ctx, [{ id: 22, num: 1 }])) {
          return fillReply(protocol, 20218, { c2o3de: 0, m2s3g: "no panacea" });
        }
        healAllHeroes(ctx, maze);
        savePlayer(ctx);
        return fillReply(protocol, 20218, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 20219,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "领取首领宝箱并进入下一层/结算通关次数",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        const bossEv = maze.events.find((e) => e.type === EVENT_BOSS);
        if (maze.status === 1) {
          return fillReply(protocol, 20219, { c2o3de: 0, m2s3g: "already claimed", l2i3st: [] });
        }
        if (!bossEv || bossEv.status < ST_WAIT_RELIC) {
          return fillReply(protocol, 20219, { c2o3de: 0, m2s3g: "boss not defeated", l2i3st: [] });
        }
        const rewards = [...(maze.bossReward || [])];
        if (maze.layer >= 3) {
          const extra = [{ id: 21, num: 150 }, { id: 1, num: 100 }];
          rewards.push(...extra);
          maze.loopReward = extra;
          maze.status = 1;
          maze.passTimes = toNum(maze.passTimes, 0) + 1;
          grantItems(ctx, rewards);
          savePlayer(ctx);
          pushIfExists(ctx, protocol, 20225, { p2a3ss_times: maze.passTimes });
        } else {
          grantItems(ctx, rewards);
          const brief = safePlayerBrief(ctx.player);
          const nextLayer = maze.layer + 1;
          const next = generateLayerEvents(ctx.config, nextLayer, maze.isDiff, brief.level, nowSec(ctx) + nextLayer * 97);
          maze.layer = nextLayer;
          maze.index = 0;
          maze.events = next.events;
          maze.bossReward = next.bossReward;
          maze.status = 0;
          savePlayer(ctx);
        }
        pushIfExists(ctx, protocol, 20201, buildMazeInfoPayload(maze));
        return fillReply(protocol, 20219, {
          c2o3de: 1,
          m2s3g: "ok",
          l2i3st: rewards.map((g) => ({ i2t3em_base_id: g.id, i2t3em_num: g.num })),
        });
      },
    },
    {
      id: 20220,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询本轮已解锁的全部迷宫商店商品",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        const list = maze.encounteredShopIds
          .map((sid) => toWireShopItem(ctx.config, sid, maze.shopBuyMap, true))
          .filter(Boolean);
        return fillReply(protocol, 20220, { l2i3st: list });
      },
    },
    {
      id: 20222,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "保存或放弃迷宫战斗血量快照",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const isSave = asInt(req?.i2s3_save, 0) ? 1 : 0;
        if (isSave && maze.pendingBattle && Array.isArray(maze.pendingBattle.hpSnapshot)) {
          for (const entry of maze.pendingBattle.hpSnapshot) {
            maze.hpMap[entry.key] = clampInt(entry.hp, 0, 10000);
          }
        }
        maze.pendingBattle = null;
        savePlayer(ctx);
        return fillReply(protocol, 20222, { c2o3de: 1, m2s3g: "ok", i2s3_save: isSave });
      },
    },
    {
      id: 20223,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "切换迷宫事件跳过战斗勾选",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const eventType = clampInt(req?.e2v3ent_type, 0, 255);
        if (eventType <= 0) {
          return fillReply(protocol, 20223, { c2o3de: 0, m2s3g: "invalid event type", e2v3ent_type: eventType, i2s3_tick: 0 });
        }
        const idx = maze.tickList.findIndex((t) => t.eventType === eventType);
        let isTick = 1;
        if (idx >= 0) {
          isTick = maze.tickList[idx].isTick ? 0 : 1;
          maze.tickList[idx].isTick = isTick;
        } else {
          maze.tickList.push({ eventType, isTick: 1 });
        }
        savePlayer(ctx);
        return fillReply(protocol, 20223, { c2o3de: 1, m2s3g: "ok", e2v3ent_type: eventType, i2s3_tick: isTick });
      },
    },
    {
      id: 20224,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "领取迷宫通关次数成就奖励（幂等）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const maze = getOrResetMaze(ctx);
        const id = asInt(req?.i2d, 0);
        const cfg = getMazeCfg(ctx.config);
        const def = cfg.achievements[String(id)];
        if (!def) return fillReply(protocol, 20224, { c2o3de: 0, m2s3g: "achievement not found", i2d: id });
        if (maze.claimedAchievements.includes(id)) {
          return fillReply(protocol, 20224, { c2o3de: 0, m2s3g: "already claimed", i2d: id });
        }
        const need = toNum(def.t2i3mes, 0);
        if (maze.passTimes < need) {
          return fillReply(protocol, 20224, { c2o3de: 0, m2s3g: "pass times not enough", i2d: id });
        }
        grantItems(ctx, parseGoodsStr(def.r2e3ward));
        maze.claimedAchievements.push(id);
        savePlayer(ctx);
        return fillReply(protocol, 20224, { c2o3de: 1, m2s3g: "ok", i2d: id });
      },
    },
    {
      id: 20226,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "获取医者事件治疗目标英雄",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        const all = getAllHeroesWithHp(ctx, maze).sort((a, b) => a.hp - b.hp);
        const target = all[0] || { playerId: 0, id: 0 };
        return fillReply(protocol, 20226, {
          p2l3ayer_id: toInt64Str(target.playerId),
          i2d: target.id,
        });
      },
    },
    {
      id: 20227,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "预览迷宫一键扫荡奖励",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        const rewards = maze.sweptToday ? [] : buildSweepRewards(ctx.config, !!maze.isDiff);
        return fillReply(protocol, 20227, {
          r2e3ward: rewards.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
        });
      },
    },
    {
      id: 20228,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "执行迷宫一键扫荡（每周期限一次）",
      fn: (ctx) => {
        const maze = getOrResetMaze(ctx);
        if (maze.sweptToday) {
          return fillReply(protocol, 20228, { c2o3de: 0, m2s3g: "already swept" });
        }
        const rewards = buildSweepRewards(ctx.config, !!maze.isDiff);
        grantItems(ctx, rewards);
        maze.sweptToday = true;
        maze.status = 1;
        maze.passTimes = toNum(maze.passTimes, 0) + 1;
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 20225, { p2a3ss_times: maze.passTimes });
        pushIfExists(ctx, protocol, 20201, buildMazeInfoPayload(maze));
        return fillReply(protocol, 20228, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
}
