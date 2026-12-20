// 主招募窗口子页（符文祈愿 12702-12704/12708、魔宠召唤 12705-12707/12709）
// 共用的配置读取、随机数、存档保存、背包/玩家信息/奖励推送工具。
//
// 这里不改动 12700/12701 的存档结构：两个子页的数据分别放在
// player.state.economy.recruit.rune / .beast 下，12700/12701 的 types 保持原样。
import {
  getEconomy, safeInt, dayKey, openDay,
} from "./state.js";
import {
  ensureCore, bagTypeForBase, bagItemView, CURRENCY_KEY_BY_ID, toInt,
} from "../core/state.js";
import { playerInfo } from "../core/player.js";

export const DEFAULT_RNG = 20261220;

export function table(ctx, name) {
  try {
    if (ctx && ctx.config && typeof ctx.config.get === "function") {
      return ctx.config.get(name);
    }
  } catch {
    // 配置缺失由调用方返回协议允许的失败/空列表
  }
  return undefined;
}

/** 以 UTC+8 自然日为准的日期 key（与 economy/state.js 的 resetDaily 一致）。 */
export function today(ctx) {
  return dayKey(ctx && ctx.now ? ctx.now : Date.now());
}

export function nowMs(ctx) {
  return Number(ctx && ctx.now ? ctx.now : Date.now());
}

export function savePlayer(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try {
    ctx.store.savePlayer(ctx.player);
  } catch {
    // 持久化异常由 dispatcher 记录
  }
}

export function pushPlayerInfo(ctx) {
  if (!ctx || typeof ctx.send !== "function") return;
  try {
    const info = playerInfo(ctx);
    if (info) ctx.send(11101, info);
  } catch {
    // 刷新推送不能影响已完成的抽卡/购买
  }
}

/** 11311 通用奖励提示：type=1 打开奖励弹窗，type=23 交给魔宠召唤结果页。 */
export function pushRewardNotice(ctx, type, rewards) {
  if (!ctx || typeof ctx.send !== "function") return;
  const list = [];
  for (const r of rewards || []) {
    const id = safeInt(r.base_id !== undefined ? r.base_id : r.b2a3se_id, 0);
    const num = safeInt(r.num !== undefined ? r.num : r.n2u3m, 0);
    if (id > 0 && num > 0) {
      // 11311 内层数组是完整的背包物品结构；客户端只读 b2a3se_id/n2u3m，
      // 但协议编码要求补全 i2d/b2i3nd/e2x3attr。
      list.push({ i2d: 0, b2a3se_id: id, b2i3nd: 1, n2u3m: num, e2x3attr: [] });
    }
  }
  if (list.length === 0) return;
  try {
    ctx.send(11311, { t2y3pe: safeInt(type, 1), l2i3st: list });
  } catch {
    // 奖励提示失败不影响主流程
  }
}

/** 抽卡/购买前记录受影响的背包物品，用于结束后推送 11303/11304。 */
export function captureBag(core, baseIds) {
  const map = new Map();
  if (!core || !core.bag || !Array.isArray(core.bag.items)) return map;
  const wanted = new Set();
  for (const id of baseIds || []) {
    const n = toInt(id, 0);
    if (n > 0) wanted.add(n);
  }
  for (const it of core.bag.items) {
    const base = toInt(it.b2a3se_id, 0);
    if (!wanted.has(base)) continue;
    if (!map.has(base)) map.set(base, []);
    map.get(base).push({ i2d: toInt(it.i2d, 0), b2a3se_id: base, n2u3m: toInt(it.n2u3m, 0) });
  }
  return map;
}

function bagListByBase(core, baseId) {
  const out = [];
  if (!core || !core.bag || !Array.isArray(core.bag.items)) return out;
  for (const it of core.bag.items) {
    if (toInt(it.b2a3se_id, 0) === baseId) out.push(it);
  }
  return out;
}

/**
 * 依据操作前快照推送背包变化：消失的走 11304，新增/数量变化/新增堆叠的走 11303。
 * 货币（1..40）不在 core.bag 中，由 11101 推送，这里跳过。
 */
export function pushBagDiff(ctx, before, baseIds) {
  if (!ctx || typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const r = ensureCore(ctx.player, ctx.config);
    if (!r || !r.core) return;
    const core = r.core;
    const removedByType = new Map();
    const changedByType = new Map();
    const seen = new Set();
    for (const rawId of baseIds || []) {
      const baseId = toInt(rawId, 0);
      if (baseId <= 0 || seen.has(baseId)) continue;
      seen.add(baseId);
      const type = bagTypeForBase(baseId, ctx.config);
      const prev = (before && before.get(baseId)) || [];
      const now = bagListByBase(core, baseId);
      const nowIds = new Set(now.map((it) => toInt(it.i2d, 0)));
      for (const old of prev) {
        if (nowIds.has(old.i2d)) continue;
        if (!removedByType.has(type)) removedByType.set(type, []);
        removedByType.get(type).push({ i2d: old.i2d, b2a3se_id: baseId });
      }
      for (const it of now) {
        const uid = toInt(it.i2d, 0);
        const old = prev.find((p) => p.i2d === uid);
        if (old && old.n2u3m === toInt(it.n2u3m, 0)) continue;
        if (!changedByType.has(type)) changedByType.set(type, []);
        changedByType.get(type).push(bagItemView(it));
      }
    }
    for (const [t, list] of removedByType) ctx.send(11304, { t2y3pe: t, l2i3st: list });
    for (const [t, list] of changedByType) ctx.send(11303, { t2y3pe: t, l2i3st: list });
  } catch {
    // 推送失败不影响主流程与持久化
  }
}

/** 把 {base_id,num} 列表转成 11101 之外还需要同步的 base id 集合。 */
export function baseIdsOf(list) {
  const out = [];
  for (const g of list || []) {
    const id = safeInt(g && (g.base_id !== undefined ? g.base_id : g.b2a3se_id), 0);
    if (id > 0) out.push(id);
  }
  return out;
}

export function nextRandom(holder) {
  let cur = Number(holder && holder.rng);
  if (!Number.isFinite(cur)) cur = DEFAULT_RNG;
  cur = cur >>> 0;
  const next = (Math.imul(cur, 1664525) + 1013904223) >>> 0;
  if (holder) holder.rng = next;
  return next / 4294967296;
}

export function isCurrencyId(id) {
  return !!CURRENCY_KEY_BY_ID[safeInt(id, 0)];
}

export function playerLevel(player) {
  return Math.max(1, safeInt(player && player.level, 1));
}

/** a4c5tivity_gift_cfg[2] 礼包的开放日/等级条件（服务器可校验的静态条件）。 */
export function giftUnlocked(ctx, giftCfg) {
  if (!giftCfg) return false;
  const day = openDay(ctx.player, nowMs(ctx));
  const level = playerLevel(ctx.player);
  const dayMin = safeInt(giftCfg.o2p3en_day_min, 0);
  const dayMax = safeInt(giftCfg.o2p3en_day_max, 99999);
  const lvMin = safeInt(giftCfg.l2e3vel_min, 0);
  const lvMax = safeInt(giftCfg.l2e3vel_max, 99999);
  if (day < dayMin || day > dayMax) return false;
  if (level < lvMin || level > lvMax) return false;
  return true;
}

/** 读取 economy；返回 {econ, dirty}，调用方负责按需 savePlayer。 */
export function economyOf(ctx) {
  return getEconomy(ctx.player, nowMs(ctx));
}
