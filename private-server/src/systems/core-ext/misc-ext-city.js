// Player/City/Misc Ext — 主城进入、繁荣度、加速产出、道路、主城事件商人（18 个 handler）
// 状态存放在 player.state.miscExt（并复用 player.state.city / player.state.core）。
// 注意：绝不注册或触发 13302 / 13311 / 13329 主城推送 ID。
import {
  ensureCore,
  toInt,
  readConfig,
  parseGain,
  grantRewards,
  applyPlayerLevelUp,
  pushPlayerLevelUp,
  consumeRewards,
  getCurrency,
} from "../core/state.js";
import { recordProgressionEvent } from "../progression.js";
import {
  ARCH_STATE,
  ensureCityState,
  findPlaced,
  tables,
  levelRow,
  buildingHeroes,
  heroBonus,
  stationedMap,
  effectiveState,
  productionEntries,
  globalBuildBonus,
} from "../core/city-logic.js";
import { playerInfo } from "../core/player.js";
import {
  getBucket,
  savePlayer,
  nowSec,
  todayKey,
  clampInt,
  toNum,
} from "../ext-helpers.js";

const PATH = "systems/core-ext/misc-ext-city.js";

function cityBucket(player) {
  return getBucket(player, "miscExt", "city", () => ({
    prosperityLv: 0,
    lastViewedAreaId: 0,
    fastDay: "",
    fastProduce: {},
    roadsByType: {},
    mainEvent: {
      stage: 1,
      hpPer: 10000,
      hitHp: 0,
      status: 0,
      bought: [],
    },
    sdkButtons: [],
  }));
}

function push11101(ctx) {
  if (!ctx || typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch { /* ignore push error */ }
}

function prosperityRows(config) {
  const cfg = readConfig(config, "prosperity_cfg");
  return (cfg && cfg["2"] && typeof cfg["2"] === "object") ? cfg["2"] : {};
}

function prosperityGlobalAddBp(config, lv) {
  const row = prosperityRows(config)[String(toInt(lv, 0))];
  const raw = row && row.global_attr && row.global_attr.all_produce_add;
  return Math.max(0, toInt(raw, 0));
}

function totalCityProsperity(city, core) {
  const fromCur = getCurrency(core, "prosperity");
  let fromBuildings = 0;
  if (city && Array.isArray(city.buildings)) {
    for (const b of city.buildings) {
      if (toInt(b.state, 0) >= ARCH_STATE.USE) fromBuildings += Math.max(0, toInt(b.prosperity, 0));
    }
  }
  return Math.max(fromCur, fromBuildings);
}

function fastCfgMap(config) {
  const arch2 = readConfig(config, "architecture2_cfg");
  const rows = arch2 && arch2["7"];
  return (rows && typeof rows === "object") ? rows : {};
}

function fastMaxPaid(config) {
  const keys = Object.keys(fastCfgMap(config)).map((k) => toInt(k, 0)).filter((k) => k > 0);
  return keys.length > 0 ? Math.max(...keys) : 8;
}

function ensureFastEntry(bucket, uid, nowMsVal) {
  const day = todayKey(nowMsVal);
  if (bucket.fastDay !== day) {
    bucket.fastDay = day;
    bucket.fastProduce = {};
  }
  const key = String(uid);
  if (!bucket.fastProduce[key] || typeof bucket.fastProduce[key] !== "object") {
    bucket.fastProduce[key] = { freeUsed: 0, payUsed: 0 };
  }
  return bucket.fastProduce[key];
}

function normalizeRoad(seg) {
  if (!seg || typeof seg !== "object") return null;
  const start_x = clampInt(seg.start_x, -10000, 10000);
  const start_y = clampInt(seg.start_y, -10000, 10000);
  const end_x = clampInt(seg.end_x, -10000, 10000);
  const end_y = clampInt(seg.end_y, -10000, 10000);
  return { start_x, start_y, end_x, end_y };
}

function roadKey(seg) {
  return `${seg.start_x},${seg.start_y}->${seg.end_x},${seg.end_y}`;
}

function playerOpenDay(player, nowMsVal) {
  const created = toNum(player?.createdAt ?? player?.state?.core?.createdAt ?? 0, 0);
  if (created > 0) {
    const createdMs = created > 1e12 ? created : created * 1000;
    return Math.max(1, Math.floor((nowMsVal - createdMs) / 86400000) + 1);
  }
  return 1;
}

function mainEventCfg(config) {
  return readConfig(config, "main_event_cfg") || {};
}

function currentEventRow(config, openDay) {
  const table = mainEventCfg(config)["2"] || {};
  for (const row of Object.values(table)) {
    if (!row) continue;
    const min = toInt(row.o2p3en_day_min, 1);
    const max = toInt(row.o2p3en_day_max, 99999);
    if (openDay >= min && openDay <= max) return row;
  }
  return table["1"] || Object.values(table)[0] || null;
}

function eventGiftTable(config, stage) {
  const cfg = mainEventCfg(config);
  const key = stage === 2 ? "6" : "5";
  return (cfg[key] && typeof cfg[key] === "object") ? cfg[key] : {};
}

function firstEventGiftId(config, stage) {
  const table = eventGiftTable(config, stage);
  const ids = Object.keys(table).map((k) => toInt(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
  return ids.length > 0 ? ids[0] : (stage === 2 ? 20101 : 10101);
}

function heroSkinOf(hero) {
  return Math.max(0, toInt(hero?.f2a3shion_id ?? hero?.skin_id ?? 0, 0));
}

function skillLvForLifeBuilding(config, buildId, entries) {
  const totalStar = entries.reduce((s, e) => s + Math.max(0, toInt(e?.star, 0)), 0);
  const arch2 = readConfig(config, "architecture2_cfg");
  const table = (arch2 && arch2["8"] && typeof arch2["8"] === "object") ? arch2["8"] : {};
  let best = 0;
  for (const row of Object.values(table)) {
    if (!row || toInt(row.i2d, 0) !== toInt(buildId, 0)) continue;
    const req = toInt(row.skill_lev, 0);
    if (req <= totalStar && req > best) best = req;
  }
  return best || totalStar;
}

// 10201 SDK/问卷悬浮按钮列表（客户端入城必发）
function sdkButtons(ctx) {
  const bucket = cityBucket(ctx.player);
  const list = Array.isArray(bucket.sdkButtons) ? bucket.sdkButtons : [];
  return { list };
}

// 13317 繁荣度等级提升
function prosperityUpgrade(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return { c2o3de: 0, m2s3g: "未进入角色", prosperity_lv: 0 };
  const cityR = ensureCityState(ctx.player);
  const bucket = cityBucket(ctx.player);
  const curLv = Math.max(0, toInt(bucket.prosperityLv, 0));
  const nextLv = curLv + 1;
  const rows = prosperityRows(ctx.config);
  const nextRow = rows[String(nextLv)];
  if (!nextRow) return { c2o3de: 0, m2s3g: "已达最高繁荣等级", prosperity_lv: curLv };
  const need = toInt(nextRow.prosperity, 0);
  const have = totalCityProsperity(cityR.city, coreR.core);
  if (have < need) {
    return { c2o3de: 0, m2s3g: `繁荣度不足（需要${need}）`, prosperity_lv: curLv };
  }
  const rewards = parseGain(String(nextRow.r2e3ward || ""));
  let lvResult = null;
  if (rewards.length > 0) {
    grantRewards(coreR.core, rewards, ctx.config);
    if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, coreR.core, ctx.config);
    }
  }
  bucket.prosperityLv = nextLv;
  savePlayer(ctx);
  if (rewards.length > 0) push11101(ctx);
  pushPlayerLevelUp(ctx, lvResult);
  try {
    recordProgressionEvent(ctx, 102, nextLv, { mode: "max" });
  } catch { /* ignore */ }
  return { c2o3de: 1, m2s3g: "ok", prosperity_lv: nextLv };
}

// 13318 繁荣度等级读取
function prosperityRead(ctx) {
  const bucket = cityBucket(ctx.player);
  return { prosperity_lv: Math.max(0, toInt(bucket.prosperityLv, 0)) };
}

// 13322 建筑产出与全局加成详情
function cityAddRates(ctx) {
  const cityR = ensureCityState(ctx.player);
  const city = cityR.city;
  const bucket = cityBucket(ctx.player);
  const now = nowSec(ctx);
  const t = tables(ctx.config);
  const prospAdd = prosperityGlobalAddBp(ctx.config, bucket.prosperityLv);
  const globalAdd = globalBuildBonus(t, city, now);
  const byArch = new Map();
  if (city && Array.isArray(city.buildings)) {
    for (const b of city.buildings) {
      if (effectiveState(b, now) !== ARCH_STATE.USE) continue;
      const archId = toInt(b.id, 0);
      if (archId <= 0) continue;
      if (!byArch.has(archId)) {
        byArch.set(archId, { arch_id: archId, amount: 0, items: new Map(), heroAddSum: 0 });
      }
      const grp = byArch.get(archId);
      grp.amount += 1;
      grp.heroAddSum += heroBonus(buildingHeroes(b));
      const row = levelRow(t, archId, Math.max(1, toInt(b.level, 0)));
      for (const e of productionEntries(row)) {
        grp.items.set(e.id, (grp.items.get(e.id) || 0) + e.num);
      }
    }
  }
  const add_rates = [];
  for (const grp of byArch.values()) {
    const output_list = [];
    for (const [item_id, baseNum] of grp.items.entries()) {
      const rates = [];
      if (prospAdd > 0) rates.push({ type: 1, add_rate: prospAdd });
      if (grp.heroAddSum > 0) rates.push({ type: 2, add_rate: grp.heroAddSum });
      if (globalAdd > 0) rates.push({ type: 3, add_rate: globalAdd });
      const totalBp = prospAdd + grp.heroAddSum + globalAdd;
      output_list.push({
        item_id,
        output: Math.round(baseNum * (1 + totalBp / 10000) * 1000),
        add_rates: rates,
      });
    }
    if (output_list.length > 0) {
      add_rates.push({ arch_id: grp.arch_id, amount: grp.amount, output_list });
    }
  }
  return { add_rates };
}

// 13327 主城英雄-建筑进驻快照（客户端入城必发）
function heroArchSummary(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const cityR = ensureCityState(ctx.player);
  const heroes = coreR?.core?.heroes?.list || [];
  const stationed = cityR.city ? stationedMap(cityR.city) : new Map();
  const byBase = new Map();
  for (const h of heroes) {
    const baseId = toInt(h?.b2a3se_id, 0);
    if (baseId <= 0) continue;
    const star = Math.max(0, toInt(h?.s2t3ar, 0));
    const skin = heroSkinOf(h);
    const prev = byBase.get(baseId);
    if (!prev) {
      byBase.set(baseId, {
        base_id: baseId,
        max_star: star,
        arch_uid: toInt(stationed.get(baseId)?.uid ?? stationed.get(baseId) ?? 0, 0),
        skin_id: skin,
      });
    } else {
      if (star > prev.max_star) prev.max_star = star;
      if (skin > 0 && prev.skin_id === 0) prev.skin_id = skin;
    }
  }
  return { hero_archs: [...byBase.values()] };
}

// 13331 记录查看主城区域
function viewArea(ctx) {
  const bucket = cityBucket(ctx.player);
  bucket.lastViewedAreaId = Math.max(0, toInt(ctx.data.area_id, 0));
  savePlayer(ctx);
  return {};
}

function fastQuotaView(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const bucket = cityBucket(ctx.player);
  const entry = ensureFastEntry(bucket, uid, ctx.now || Date.now());
  const freeMax = 1;
  const payMax = fastMaxPaid(ctx.config);
  return {
    uid,
    remainfree: Math.max(0, freeMax - toInt(entry.freeUsed, 0)),
    usepaycount: Math.max(0, toInt(entry.payUsed, 0)),
    paymax: payMax,
  };
}

// 13410 快速产出（先免费次数，后付费次数）
function fastProduceExec(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const id = toInt(ctx.data.id, 0);
  const times = clampInt(ctx.data.times || 1, 1, 20);
  const bucket = cityBucket(ctx.player);
  const coreR = ensureCore(ctx.player, ctx.config);
  const cityR = ensureCityState(ctx.player);
  const entry = ensureFastEntry(bucket, uid, ctx.now || Date.now());
  const freeMax = 1;
  const payMax = fastMaxPaid(ctx.config);
  const fail = (msg) => ({
    c2o3de: 0,
    m2s3g: msg,
    uid,
    free_fast_left_times: Math.max(0, freeMax - toInt(entry.freeUsed, 0)),
    pay_fast_use_times: Math.max(0, toInt(entry.payUsed, 0)),
  });
  if (!coreR || !cityR.city) return fail("未进入主城");
  const b = findPlaced(cityR.city, uid);
  if (!b) return fail("建筑不存在");
  if (effectiveState(b, nowSec(ctx)) !== ARCH_STATE.USE) return fail("建筑未完工");
  const freeLeft = Math.max(0, freeMax - toInt(entry.freeUsed, 0));
  const payLeft = Math.max(0, payMax - toInt(entry.payUsed, 0));
  if (times > freeLeft + payLeft) return fail("今日快速产出次数已用完");
  const useFree = Math.min(times, freeLeft);
  const usePay = times - useFree;
  const costMap = fastCfgMap(ctx.config);
  const totalCost = [];
  for (let i = 1; i <= usePay; i++) {
    const step = toInt(entry.payUsed, 0) + i;
    const row = costMap[String(step)] || costMap[String(payMax)];
    for (const c of parseGain(String(row?.l2o3ss || "{1,50}"))) {
      const prev = totalCost.find((x) => x.id === c.id);
      if (prev) prev.num += c.num;
      else totalCost.push({ id: c.id, num: c.num });
    }
  }
  if (totalCost.length > 0 && !consumeRewards(coreR.core, totalCost, ctx.config)) {
    return fail("快速产出消耗不足");
  }
  const t = tables(ctx.config);
  const lvRow = levelRow(t, b.id, Math.max(1, toInt(b.level, 0)));
  const prod = productionEntries(lvRow);
  const produceSec = Math.max(60, toInt(lvRow?.produce_sec, 60));
  const periodsPerHour = 3600 / produceSec;
  const rewards = prod
    .filter((p) => !id || p.id === id)
    .map((p) => ({ id: p.id, num: Math.max(1, Math.floor(p.num * periodsPerHour * times)) }));
  let lvResult = null;
  if (rewards.length > 0) {
    grantRewards(coreR.core, rewards, ctx.config);
    if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, coreR.core, ctx.config);
    }
  }
  const leveledUp = !!(lvResult && lvResult.leveledUp);
  entry.freeUsed = toInt(entry.freeUsed, 0) + useFree;
  entry.payUsed = toInt(entry.payUsed, 0) + usePay;
  savePlayer(ctx);
  push11101(ctx);
  pushPlayerLevelUp(ctx, lvResult);
  try {
    recordProgressionEvent(ctx, 78, times);
    if (leveledUp) recordProgressionEvent(ctx, 86, toInt(ctx.player.level, 1), { mode: "max" });
  } catch { /* ignore */ }
  return {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    free_fast_left_times: Math.max(0, freeMax - entry.freeUsed),
    pay_fast_use_times: entry.payUsed,
  };
}

// 13424 生活类建筑（t2y3pe=4）详情读取（客户端入城/点击建筑必发）
function lifeBuildingDetail(ctx) {
  const uid = toInt(ctx.data.uid, 0);
  const cityR = ensureCityState(ctx.player);
  if (!cityR.city) {
    return { c2o3de: 0, m2s3g: "未进入主城", uid, hero_ids: [], hero_add_rate: 0, skill_lv: 0, prosperity: 0 };
  }
  const b = findPlaced(cityR.city, uid);
  if (!b) {
    return { c2o3de: 0, m2s3g: "建筑不存在", uid, hero_ids: [], hero_add_rate: 0, skill_lv: 0, prosperity: 0 };
  }
  const entries = buildingHeroes(b);
  const coreR = ensureCore(ctx.player, ctx.config);
  const heroList = coreR?.core?.heroes?.list || [];
  const hero_ids = entries.map((e) => {
    const hero = heroList.find((h) => toInt(h.b2a3se_id, 0) === toInt(e.hero_id, 0));
    return {
      pos: toInt(e.pos, 0),
      hero_id: toInt(e.hero_id, 0),
      star: Math.max(toInt(e.star, 0), toInt(hero?.s2t3ar, 0)),
      red: 0,
      skin_id: toInt(e.skin_id, 0) || heroSkinOf(hero),
    };
  });
  return {
    c2o3de: 1,
    m2s3g: "ok",
    uid,
    hero_ids,
    hero_add_rate: heroBonus(entries),
    skill_lv: skillLvForLifeBuilding(ctx.config, b.id, hero_ids),
    prosperity: Math.max(0, toInt(b.prosperity, 0)),
  };
}

// 13426 查询道路（客户端入城发 [1, 2]）
function roadsRead(ctx) {
  const bucket = cityBucket(ctx.player);
  const reqList = Array.isArray(ctx.data.list) ? ctx.data.list : [];
  const ids = reqList.length > 0
    ? [...new Set(reqList.map((x) => toInt(x?.id, 0)).filter((x) => x > 0))]
    : Object.keys(bucket.roadsByType).map((k) => toInt(k, 0)).filter((x) => x > 0);
  const road_list = ids.map((type) => ({
    type,
    roads: Array.isArray(bucket.roadsByType[String(type)]) ? bucket.roadsByType[String(type)] : [],
  }));
  return { road_list };
}

// 13427 铺设道路
function roadsBuild(ctx) {
  const bucket = cityBucket(ctx.player);
  const type = clampInt(ctx.data.type || 1, 1, 100);
  const incoming = Array.isArray(ctx.data.roads) ? ctx.data.roads.map(normalizeRoad).filter(Boolean) : [];
  if (incoming.length === 0) {
    return { c2o3de: 0, m2s3g: "道路坐标为空", roads: [], type };
  }
  const key = String(type);
  const cur = Array.isArray(bucket.roadsByType[key]) ? bucket.roadsByType[key] : [];
  const seen = new Set(cur.map(roadKey));
  for (const seg of incoming) {
    const rk = roadKey(seg);
    if (!seen.has(rk)) {
      seen.add(rk);
      cur.push(seg);
    }
  }
  bucket.roadsByType[key] = cur;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", roads: incoming, type };
}

// 13428 拆除道路
function roadsRemove(ctx) {
  const bucket = cityBucket(ctx.player);
  const incoming = Array.isArray(ctx.data.roads) ? ctx.data.roads.map(normalizeRoad).filter(Boolean) : [];
  if (incoming.length === 0) {
    return { c2o3de: 0, m2s3g: "道路坐标为空", roads: [] };
  }
  const removeKeys = new Set(incoming.map(roadKey));
  for (const key of Object.keys(bucket.roadsByType)) {
    const list = Array.isArray(bucket.roadsByType[key]) ? bucket.roadsByType[key] : [];
    bucket.roadsByType[key] = list.filter((seg) => !removeKeys.has(roadKey(seg)));
  }
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", roads: incoming };
}

// 13432 主城事件/行商出现信息（客户端入城必发）
function mainEventSpawn(ctx) {
  const bucket = cityBucket(ctx.player);
  const ev = bucket.mainEvent;
  const openDay = playerOpenDay(ctx.player, ctx.now || Date.now());
  const row = currentEventRow(ctx.config, openDay);
  const mid = row ? toInt(row.mid, 0) : 0;
  return {
    mid,
    x_pos: 50,
    y_pos: 50,
    stage: clampInt(ev.stage || 1, 1, 3),
    hp_per: clampInt(ev.hpPer ?? 10000, 0, 10000),
    sign: ev.stage >= 3 ? 0 : 1,
  };
}

// 13433 主城行商面板信息
function mainEventInfo(ctx) {
  const bucket = cityBucket(ctx.player);
  const ev = bucket.mainEvent;
  const stage = clampInt(ev.stage || 1, 1, 3);
  const giftId = firstEventGiftId(ctx.config, stage === 2 ? 2 : 1);
  const coreR = ensureCore(ctx.player, ctx.config);
  const fc = toNum(coreR?.core?.f2c, 0);
  const discount = stage >= 3 ? 1000 : Math.max(100, 1000 - Math.floor((10000 - toInt(ev.hpPer, 10000)) / 20));
  return {
    gift_id: giftId,
    stage,
    hp_per: stage >= 3 ? 0 : clampInt(ev.hpPer ?? 10000, 0, 10000),
    hit_hp: toNum(ev.hitHp, 0),
    fc,
    discount,
    status: toInt(ev.status, 0),
  };
}

// 13434 挑战主城行商/事件怪
function mainEventChallenge(ctx) {
  const bucket = cityBucket(ctx.player);
  const ev = bucket.mainEvent;
  if (toInt(ev.stage, 1) >= 3) {
    return { code: 0, msg: "事件已结束" };
  }
  const coreR = ensureCore(ctx.player, ctx.config);
  const fc = Math.max(1000, toNum(coreR?.core?.f2c, 0));
  const dmg = Math.min(2500, Math.max(1000, Math.floor(fc / 10)));
  ev.hitHp = toNum(ev.hitHp, 0) + dmg;
  ev.hpPer = Math.max(0, toInt(ev.hpPer ?? 10000, 10000) - 2500);
  if (ev.hpPer <= 0) {
    ev.stage = Math.min(3, toInt(ev.stage, 1) + 1);
    ev.hpPer = ev.stage >= 3 ? 0 : 10000;
  }
  savePlayer(ctx);
  return { code: 1, msg: "ok" };
}

// 13436 更新主城行商状态
function mainEventSetStatus(ctx) {
  const bucket = cityBucket(ctx.player);
  const status = clampInt(ctx.data.status, 0, 10);
  bucket.mainEvent.status = status;
  savePlayer(ctx);
  return { code: 1, msg: "ok", stage: clampInt(bucket.mainEvent.stage || 1, 1, 3), status };
}

// 13437 购买主城行商礼包
function mainEventBuyGift(ctx) {
  const bucket = cityBucket(ctx.player);
  const ev = bucket.mainEvent;
  const giftId = toInt(ctx.data.gift_id, 0);
  const stage = clampInt(ctx.data.stage || ev.stage || 1, 1, 2);
  const fail = (msg) => ({ code: 0, msg, gift_id: giftId, stage });
  const row = eventGiftTable(ctx.config, stage)[String(giftId)];
  if (!row) return fail("礼包不存在");
  if (!Array.isArray(ev.bought)) ev.bought = [];
  const key = `${stage}:${giftId}`;
  if (ev.bought.includes(key)) return fail("礼包已购买");
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) return fail("未进入角色");
  const cost = parseGain(String(row.c2o3st || ""));
  if (cost.length > 0 && !consumeRewards(coreR.core, cost, ctx.config)) {
    return fail("资源不足");
  }
  const rewards = parseGain(String(row.r2e3ward || ""));
  let lvResult = null;
  if (rewards.length > 0) {
    grantRewards(coreR.core, rewards, ctx.config);
    if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, coreR.core, ctx.config);
    }
  }
  ev.bought.push(key);
  savePlayer(ctx);
  push11101(ctx);
  pushPlayerLevelUp(ctx, lvResult);
  return { code: 1, msg: "ok", gift_id: giftId, stage };
}

export const MISC_CITY_HANDLERS = [
  { id: 10201, fn: sdkButtons, status: "partial", path: PATH, note: "SDK/问卷悬浮按钮列表；默认返回空列表隐藏外部链接" },
  { id: 13317, fn: prosperityUpgrade, status: "implemented", path: PATH, note: "繁荣度升级（prosperity_cfg[2]），校验繁荣度并发放奖励" },
  { id: 13318, fn: prosperityRead, status: "implemented", path: PATH, note: "繁荣度等级读取" },
  { id: 13322, fn: cityAddRates, status: "implemented", path: PATH, note: "主城产出与全局加成详情（繁荣度/英雄/建筑）" },
  { id: 13327, fn: heroArchSummary, status: "implemented", path: PATH, note: "主城英雄-建筑进驻摘要（hero_archs）" },
  { id: 13331, fn: viewArea, status: "implemented", path: PATH, note: "记录当前浏览的主城区域 ID（S2C 空包）" },
  { id: 13402, fn: fastQuotaView, status: "implemented", path: PATH, note: "建筑快速产出次数查询（每日重置，architecture2_cfg[7]）" },
  { id: 13403, fn: fastQuotaView, status: "implemented", path: PATH, note: "建筑快速产出次数查询（兼容别名）" },
  { id: 13410, fn: fastProduceExec, status: "implemented", path: PATH, note: "执行快速产出：先耗免费后扣钻，按建筑效率发奖" },
  { id: 13424, fn: lifeBuildingDetail, status: "implemented", path: PATH, note: "生活类建筑详情（进驻英雄/加成/技能等级/繁荣度）" },
  { id: 13426, fn: roadsRead, status: "implemented", path: PATH, note: "主城道路列表查询（按 type 分组）" },
  { id: 13427, fn: roadsBuild, status: "implemented", path: PATH, note: "主城道路铺设并去重持久化" },
  { id: 13428, fn: roadsRemove, status: "implemented", path: PATH, note: "主城道路拆除并持久化" },
  { id: 13432, fn: mainEventSpawn, status: "implemented", path: PATH, note: "主城行商/事件出现信息（main_event_cfg[2]）" },
  { id: 13433, fn: mainEventInfo, status: "implemented", path: PATH, note: "主城行商面板信息（折扣/血量/礼包）" },
  { id: 13434, fn: mainEventChallenge, status: "implemented", path: PATH, note: "挑战主城行商事件推进阶段与血量" },
  { id: 13436, fn: mainEventSetStatus, status: "implemented", path: PATH, note: "更新主城行商状态" },
  { id: 13437, fn: mainEventBuyGift, status: "implemented", path: PATH, note: "购买主城行商礼包（main_event_cfg[5/6]，幂等防重）" },
];
