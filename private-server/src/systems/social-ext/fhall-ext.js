// Building hall (production hall) protocols (xkfhallctrl.ts): 9 protocols
// (13419, 13420, 13421, 13422, 13423, 13425, 13429, 13430, 13431).
// Integrates directly with player.state.core.city and core/city-prod.js helpers (read-only import).
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  grantItems,
  spendItems,
  parseGoodsStr,
  readConfig,
  registerHandlers,
} from "../ext-helpers.js";
import { ensureCore, currencyName, getCurrency, bagCount, toInt, applyPlayerLevelUp, pushPlayerLevelUp } from "../core/state.js";
import { playerInfo } from "../core/player.js";
import { recordProgressionEvent } from "../progression.js";
import {
  ARCH_STATE,
  effectiveState,
  tables,
  buildingDef,
  buildingHeroes,
  heroesSummary,
  ensureCityState,
  stationedMap,
  warehouseLimitMap,
  pushCityUpdate,
} from "../core/city-logic.js";
import { productionSnapshot, accumulatedProduction, heroLifeSkillInfo, capByWarehouse, slotAllowed } from "../core/city-prod.js";
import { pushIfSchema } from "./shared.js";

const PATH = "systems/social-ext/fhall-ext.js";

function getHallCfg(config) {
  const arch = readConfig(config, "architecture_cfg") || {};
  const a1 = arch["1"] || {};
  const a2 = readConfig(config, "architecture2_cfg") || {};
  const val = (k, def) => (a1[k] && a1[k].v2a3lue !== undefined ? a1[k].v2a3lue : def);
  return {
    freeFastCount: Math.max(0, toNum(val("free_fast_count", 2), 2)),
    payFastCount: Math.max(0, toNum(val("pay_fast_count", 3), 3)),
    fastDurationHours: Math.max(1, toNum(val("fast_duration", 6), 6)),
    payCosts: a2["7"] && typeof a2["7"] === "object" ? a2["7"] : {},
  };
}

function getHallBucket(player) {
  return getBucket(player, "socialExt", "fhall", () => ({
    day: "",
    usedFree: 0,
    usedPay: 0,
  }));
}

function syncHallDaily(hb, ms) {
  const day = todayKey(ms);
  if (hb.day !== day) {
    hb.day = day;
    hb.usedFree = 0;
    hb.usedPay = 0;
  }
}

function currentItemAmount(core, itemId) {
  const cname = currencyName(itemId);
  return cname ? getCurrency(core, cname) : bagCount(core, itemId);
}

function buildHallOverview(ctx) {
  const cfg = getHallCfg(ctx.config);
  const ms = nowMs(ctx);
  const sec = nowSec(ctx);
  const hb = getHallBucket(ctx.player);
  syncHallDaily(hb, ms);
  const coreR = ensureCore(ctx.player, ctx.config);
  const core = coreR.core;
  const r = ensureCityState(ctx.player);
  const city = r.city;
  const t = tables(ctx.config);
  const limits = city ? warehouseLimitMap(t, city) : new Map();
  const data = [];
  if (city && Array.isArray(city.buildings)) {
    for (const b of city.buildings) {
      if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
      const snap = productionSnapshot(t, city, b, sec);
      if (snap.entries.length === 0) continue;
      const output = snap.entries.map((e) => ({
        item_id: e.id,
        output: Math.round(e.num * snap.factor * 1000),
      }));
      const acc = accumulatedProduction(t, city, b, sec);
      const curAmount = snap.entries.map((e) => ({
        item_id: e.id,
        cur_amount: Math.max(0, toNum(acc.items.find((x) => x.id === e.id)?.count, 0)),
      }));
      const maxStore = snap.entries.map((e) => ({
        item_id: e.id,
        max_store: Math.max(0, toNum(limits.get(e.id), 0)),
      }));
      data.push({
        arch_id: toNum(b.id, 0),
        output,
        cur_amount: curAmount,
        max_store: maxStore,
      });
    }
  }
  return {
    free_count: Math.max(0, cfg.freeFastCount - hb.usedFree),
    pay_count: Math.max(0, cfg.payFastCount - hb.usedPay),
    use_pay_count: hb.usedPay,
    data,
    build_hall_rate: 10000,
    fast_equip_count: 0,
    fast_rune_count: 0,
  };
}

function fastProduceGoods(ctx, hours) {
  const sec = nowSec(ctx);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  if (!city || !Array.isArray(city.buildings)) return [];
  const t = tables(ctx.config);
  const totals = new Map();
  const durSec = hours * 3600;
  for (const b of city.buildings) {
    if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
    const snap = productionSnapshot(t, city, b, sec);
    if (snap.produceSec <= 0 || snap.entries.length === 0) continue;
    const cycles = Math.max(1, Math.floor(durSec / snap.produceSec));
    for (const e of snap.entries) {
      const qty = Math.floor(e.num * snap.factor * cycles);
      if (qty > 0) totals.set(e.id, (totals.get(e.id) || 0) + qty);
    }
  }
  const goods = [];
  for (const [id, num] of totals.entries()) goods.push({ id, num });
  return goods;
}

function mergeItemTotals(items) {
  const totals = new Map();
  for (const it of items) {
    if (it.num > 0) totals.set(it.id, (totals.get(it.id) || 0) + it.num);
  }
  return [...totals.entries()].map(([id, num]) => ({ id, num }));
}

function buildOverflowList(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const r = ensureCityState(ctx.player);
  const city = r.city;
  const data = [];
  if (city) {
    const limits = warehouseLimitMap(tables(ctx.config), city);
    for (const [itemId, limit] of limits.entries()) {
      if (limit > 0 && currentItemAmount(coreR.core, itemId) >= limit) {
        data.push({ item_id: itemId });
      }
    }
  }
  return data;
}

function settleHallRewards(ctx, protocol, goods, eventType) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const core = coreR.core;
  const oldLevel = Math.max(1, toInt(ctx.player.level, 1));
  const oldExp = Math.max(0, toInt(core.currency && core.currency.e2x3p, 0));
  let lvResult = null;
  if (goods.length > 0) {
    grantItems(ctx, goods);
    if (goods.some((g) => toInt(g && g.id, 0) === 4)) {
      lvResult = applyPlayerLevelUp(ctx.player, core, ctx.config);
    }
  }
  savePlayer(ctx);
  if (typeof ctx.send === "function") {
    try {
      const info = playerInfo(ctx);
      if (info) ctx.send(11101, info);
    } catch { /* ignore */ }
  }
  if (lvResult) pushPlayerLevelUp(ctx, lvResult);
  const overflow = buildOverflowList(ctx);
  if (overflow.length > 0) pushIfSchema(ctx, protocol, 13423, fillReply(protocol, 13423, { data: overflow }));
  try {
    if (eventType) recordProgressionEvent(ctx, eventType, 1);
    if (lvResult && lvResult.leveledUp) {
      recordProgressionEvent(ctx, 86, toInt(ctx.player.level, 1), { mode: "max" });
    }
  } catch { /* ignore */ }
  return { oldLevel, oldExp, lvResult };
}

export function registerFhallExt(dispatch, deps) {
  const { protocol } = deps;
  const defs = [
    {
      id: 13419,
      status: "implemented",
      path: PATH,
      note: "建造大厅总览（免费/付费快速产出次数与各建筑产出率）",
      fn: (ctx) => {
        const overview = buildHallOverview(ctx);
        savePlayer(ctx);
        return fillReply(protocol, 13419, overview);
      },
    },
    {
      id: 13420,
      status: "implemented",
      path: PATH,
      note: "快速生产（先扣免费次数，后按 architecture2_cfg[7] 扣钻石并按 fast_duration 小时结算）",
      fn: (ctx) => {
        const cfg = getHallCfg(ctx.config);
        const ms = nowMs(ctx);
        const hb = getHallBucket(ctx.player);
        syncHallDaily(hb, ms);
        if (hb.usedFree < cfg.freeFastCount) {
          hb.usedFree += 1;
        } else if (hb.usedPay < cfg.payFastCount) {
          const row = cfg.payCosts[String(hb.usedPay + 1)] || { l2o3ss: "{1,50}" };
          const cost = parseGoodsStr(String(row.l2o3ss || "{1,50}"));
          if (!spendItems(ctx, cost)) {
            return fillReply(protocol, 13420, { c2o3de: 0, m2s3g: "钻石不足" });
          }
          hb.usedPay += 1;
        } else {
          return fillReply(protocol, 13420, {
            c2o3de: 0,
            m2s3g: "今日快速生产次数已用完",
            free_count: 0,
            pay_count: 0,
            use_pay_count: hb.usedPay,
          });
        }
        const goods = fastProduceGoods(ctx, cfg.fastDurationHours);
        const { oldLevel, oldExp } = settleHallRewards(ctx, protocol, goods, 78);
        return fillReply(protocol, 13420, {
          c2o3de: 1,
          m2s3g: "ok",
          free_count: Math.max(0, cfg.freeFastCount - hb.usedFree),
          pay_count: Math.max(0, cfg.payFastCount - hb.usedPay),
          use_pay_count: hb.usedPay,
          goods: goods.map((g) => ({ item_id: g.id, num: g.num })),
          // 与 16401/16402 及客户端 xkf13420b 一致：回传加经验前的 level/exp，
          // 由客户端叠加 goods 中的经验展示升级动画，真实新等级已通过 11101/11112 同步。
          level: clampInt(oldLevel, 1, 32767),
          exp: oldExp,
        });
      },
    },
    {
      id: 13421,
      status: "implemented",
      path: PATH,
      note: "一键收获全部已建成建筑的累计产出并重置 output_tick",
      fn: (ctx) => {
        const sec = nowSec(ctx);
        const r = ensureCityState(ctx.player);
        const city = r.city;
        if (!city || !Array.isArray(city.buildings)) {
          return fillReply(protocol, 13421, { c2o3de: 0, m2s3g: "未进入主城" });
        }
        const t = tables(ctx.config);
        const raw = [];
        for (const b of city.buildings) {
          if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
          const acc = accumulatedProduction(t, city, b, sec);
          const capped = capByWarehouse(ctx, t, city, acc.items);
          for (const it of capped) raw.push({ id: it.id, num: it.count });
          if (acc.snap.produceSec > 0) {
            b.output_tick = sec;
            b.output_stop_tick = 0;
          }
        }
        const goods = mergeItemTotals(raw);
        const { oldLevel, oldExp } = settleHallRewards(ctx, protocol, goods, goods.length > 0 ? 77 : 0);
        pushCityUpdate(ctx, city, sec);
        return fillReply(protocol, 13421, {
          c2o3de: 1,
          m2s3g: "ok",
          goods: goods.map((g) => ({ item_id: g.id, num: g.num })),
          level: clampInt(oldLevel, 1, 32767),
          exp: oldExp,
        });
      },
    },
    {
      id: 13422,
      status: "implemented",
      path: PATH,
      note: "查询指定资源 item_id 的各建筑产出明细",
      fn: (ctx) => {
        const itemId = toNum(ctx.data?.item_id, 0);
        const sec = nowSec(ctx);
        const r = ensureCityState(ctx.player);
        const city = r.city;
        const data = [];
        if (city && Array.isArray(city.buildings)) {
          const t = tables(ctx.config);
          for (const b of city.buildings) {
            if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
            const snap = productionSnapshot(t, city, b, sec);
            const hit = snap.entries.find((e) => e.id === itemId);
            if (!hit) continue;
            data.push({
              arch_uid: toNum(b.uid, 0),
              arch_id: toNum(b.id, 0),
              per_output: [{ item_id: itemId, output: Math.round(hit.num * snap.factor * 1000) }],
              add_rate: snap.heroAdd + snap.globalAdd,
            });
          }
        }
        return fillReply(protocol, 13422, { item_id: itemId, data });
      },
    },
    {
      id: 13423,
      status: "implemented",
      path: PATH,
      note: "仓库爆仓提醒列表（对比当前余额与 warehouseLimitMap，收获/快产后主动推送）",
      fn: (ctx) => fillReply(protocol, 13423, { data: buildOverflowList(ctx) }),
    },
    {
      id: 13425,
      status: "implemented",
      path: PATH,
      note: "查询建筑可进驻英雄列表",
      fn: (ctx) => {
        const uid = toNum(ctx.data?.uid, 0);
        const r = ensureCityState(ctx.player);
        const city = r.city;
        if (!city) return fillReply(protocol, 13425, { c2o3de: 0, m2s3g: "未进入主城", uid, heros: [] });
        const coreR = ensureCore(ctx.player, ctx.config);
        const t = tables(ctx.config);
        const b = city.buildings && city.buildings.find((x) => toNum(x.uid, 0) === uid);
        const def = b ? buildingDef(t, b.id) : null;
        const map = stationedMap(city);
        const heros = (coreR.core.heroes.list || []).map((h) => {
          const baseId = toNum(h.b2a3se_id, 0);
          const st = map.get(baseId);
          let state = 1;
          let archUid = 0;
          if (st) {
            if (st.uid === uid) state = 2;
            else {
              state = 3;
              archUid = st.uid;
            }
          }
          const sl = heroLifeSkillInfo(ctx.config, h, def);
          return {
            hero_id: baseId,
            star: Math.max(1, toNum(h.s2t3ar, 1)),
            skill_ids: sl.skillIds.map((id) => ({ skill_id: id })),
            skill_lv: sl.skillLv,
            state,
            arch_uid: archUid,
            skin_id: toNum(h.f2a3shion_id, 0),
          };
        });
        return fillReply(protocol, 13425, { c2o3de: 1, m2s3g: "ok", uid, heros });
      },
    },
    {
      id: 13429,
      status: "implemented",
      path: PATH,
      note: "查询所有可进驻建筑的英雄进驻与产出加成详情",
      fn: (ctx) => {
        const sec = nowSec(ctx);
        const r = ensureCityState(ctx.player);
        const city = r.city;
        const list = [];
        if (city && Array.isArray(city.buildings)) {
          const t = tables(ctx.config);
          for (const b of city.buildings) {
            if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
            const def = buildingDef(t, b.id);
            if (toNum(def?.max_stationed, 0) <= 0) continue;
            const snap = productionSnapshot(t, city, b, sec);
            const hList = buildingHeroes(b);
            const totalSkillLv = hList.reduce((acc, ent) => {
              const sl = heroLifeSkillInfo(ctx.config, { b2a3se_id: ent.hero_id, s2t3ar: ent.star }, def);
              return acc + sl.skillLv;
            }, 0);
            list.push({
              arch_uid: toNum(b.uid, 0),
              arch_id: toNum(b.id, 0),
              hero_ids: heroesSummary(b),
              per_output: snap.entries.map((e) => ({
                item_id: e.id,
                output: Math.round(e.num * snap.factor * 1000),
              })),
              hero_add_rate: snap.heroAdd,
              skill_lv: totalSkillLv,
            });
          }
        }
        return fillReply(protocol, 13429, { list });
      },
    },
    {
      id: 13430,
      status: "implemented",
      path: PATH,
      note: "一键进驻英雄（按星级优先自动分配至空闲槽位，保证互斥）",
      fn: (ctx) => {
        const sec = nowSec(ctx);
        const r = ensureCityState(ctx.player);
        const city = r.city;
        if (!city || !Array.isArray(city.buildings)) {
          return fillReply(protocol, 13430, { code: 0, msg: "未进入主城" });
        }
        const coreR = ensureCore(ctx.player, ctx.config);
        const t = tables(ctx.config);
        const reqUids = new Set(
          (Array.isArray(ctx.data?.list) ? ctx.data.list : [])
            .map((x) => toNum(x?.arch_uid, 0))
            .filter((x) => x > 0),
        );
        const used = new Set(stationedMap(city).keys());
        const pool = [...(coreR.core.heroes.list || [])]
          .filter((h) => h && typeof h === "object" && toNum(h.b2a3se_id, 0) > 0 && !used.has(toNum(h.b2a3se_id, 0)))
          .sort((a, b) => toNum(b.s2t3ar, 1) - toNum(a.s2t3ar, 1));
        for (const b of city.buildings) {
          if (effectiveState(b, sec) !== ARCH_STATE.USE) continue;
          if (reqUids.size > 0 && !reqUids.has(toNum(b.uid, 0))) continue;
          const def = buildingDef(t, b.id);
          const maxSt = Math.max(0, toNum(def?.max_stationed, 0));
          if (maxSt <= 0) continue;
          const cur = buildingHeroes(b);
          const occupiedPos = new Set(cur.map((x) => toNum(x.pos, 0)));
          const next = [...cur];
          for (let pos = 1; pos <= maxSt && pool.length > 0; pos++) {
            if (occupiedPos.has(pos)) continue;
            if (!slotAllowed(t, b.id, pos, b, ctx.player)) continue;
            const h = pool.shift();
            const hid = toNum(h.b2a3se_id, 0);
            used.add(hid);
            next.push({
              pos,
              hero_id: hid,
              star: Math.max(1, toNum(h.s2t3ar, 1)),
              red: 0,
              skin_id: 0,
            });
          }
          b.heroes = next;
        }
        savePlayer(ctx);
        return fillReply(protocol, 13430, { code: 1, msg: "ok" });
      },
    },
    {
      id: 13431,
      status: "implemented",
      path: PATH,
      note: "一键卸下全部已进驻英雄",
      fn: (ctx) => {
        const r = ensureCityState(ctx.player);
        const city = r.city;
        if (!city || !Array.isArray(city.buildings)) {
          return fillReply(protocol, 13431, { code: 0, msg: "未进入主城" });
        }
        for (const b of city.buildings) {
          if (Array.isArray(b.heroes) && b.heroes.length > 0) b.heroes = [];
        }
        savePlayer(ctx);
        return fillReply(protocol, 13431, { code: 1, msg: "ok" });
      },
    },
  ];

  return registerHandlers(dispatch, protocol, defs, PATH);
}
