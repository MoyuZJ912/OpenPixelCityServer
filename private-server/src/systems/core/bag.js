// systems/core · 背包/道具使用/道具数量查询
import {
  ensureCore, toInt, findBagItem, removeBagItem, bagItemView, bagTypeForBase,
  itemConfig, readGiftRewards, grantRewards, addCurrency, addBagItem, nowSec,
} from "./state.js";

function need(ctx) {
  if (!ctx.player) return null;
  const r = ensureCore(ctx.player, ctx.config);
  return r;
}

function save(ctx, changed) {
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  }
}

// 11301 查询背包（按背包页签类型）
export function bagList(ctx) {
  const r = need(ctx);
  if (!r) return null;
  if (r.changed) save(ctx, r.changed);
  const { core } = r;
  const type = toInt(ctx.data.t2y3pe, 2);
  const list = core.bag.items
    .filter((it) => bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config) === type)
    .map(bagItemView);
  return {
    t2y3pe: type,
    v2o3lume: Math.min(65535, toInt(core.bag.capacity, 1000)),
    l2i3st: list,
  };
}

function pushBagSync(ctx, removed, changed) {
  try {
    const removedByType = new Map();
    for (const it of removed) {
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!removedByType.has(t)) removedByType.set(t, []);
      removedByType.get(t).push({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) });
    }
    for (const [t, list] of removedByType) ctx.send(11304, { t2y3pe: t, l2i3st: list });

    const changedByType = new Map();
    for (const it of changed) {
      if (!it || !findBagItem(r_core(ctx), it.i2d)) continue;
      const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
      if (!changedByType.has(t)) changedByType.set(t, []);
      changedByType.get(t).push(bagItemView(it));
    }
    for (const [t, list] of changedByType) ctx.send(11303, { t2y3pe: t, l2i3st: list });
  } catch {
    // 推送失败不影响主流程与持久化
  }
}

// 仅用于推送时判断 item 是否还在背包里（避免在 helper 中重复拿状态）
function r_core(ctx) {
  return ctx.player && ctx.player.state && ctx.player.state.core;
}

// 11305 使用道具
export function useItem(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色" };
  const { core } = r;
  const uid = toInt(ctx.data.i2d ?? ctx.data.id, 0);
  let num = toInt(ctx.data.n2u3m, 1);
  if (num <= 0) num = 1;
  if (uid <= 0) return { c2o3de: 0, m2s3g: "道具不存在" };
  const item = findBagItem(core, uid);
  if (!item) return { c2o3de: 0, m2s3g: "道具不存在" };
  const base = toInt(item.b2a3se_id, 0);
  const have = toInt(item.n2u3m, 0);
  if (num > have) return { c2o3de: 0, m2s3g: "道具数量不足" };
  const cfg = itemConfig(ctx.config, base);
  if (!cfg || toInt(cfg.u2s3e, 0) !== 1) return { c2o3de: 0, m2s3g: "该道具不可使用" };
  num = Math.min(num, 1000);

  const gift = readGiftRewards(ctx.config, base);
  const removed = [];
  const changed = [];
  if (gift.length > 0) {
    // 礼包/宝箱：每次使用随机获得 g4i5ft_cfg 中该道具的一条奖励
    for (let i = 0; i < num; i++) {
      const pick = gift[Math.floor(Math.random() * gift.length)];
      if (!pick || pick.id <= 0 || pick.num <= 0) continue;
      const granted = grantRewards(core, [pick], ctx.config);
      for (const g of granted) {
        if (g.type === "item" && g.bagUid) {
          const added = findBagItem(core, g.bagUid);
          if (added) changed.push(added);
        }
      }
    }
  } else if (base === 20300002) {
    // 体力秘药：恢复体力（v2i3gour，CurrencyId=7）
    addCurrency(core, "v2i3gour", num);
  } else {
    // 其他可用道具的效果不在 core 范围，保持状态不变，诚实返回失败
    return { c2o3de: 0, m2s3g: "该道具效果暂未实现" };
  }

  const before = { ...item };
  removeBagItem(core, uid, num);
  if (findBagItem(core, uid)) changed.push(findBagItem(core, uid));
  else removed.push({ i2d: uid, b2a3se_id: base });
  save(ctx, true);
  pushBagSync(ctx, removed, changed);
  return { c2o3de: 1, m2s3g: "使用成功" };
}

// 11312 查询某个 base_id 的持有数量
export function itemCount(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2d: 0, items: [] };
  const { core } = r;
  if (r.changed) save(ctx, r.changed);
  const base = toInt(ctx.data.i2d, 0);
  if (base <= 0) return { c2o3de: 0, m2s3g: "缺少道具 id", i2d: 0, items: [] };
  let total = 0;
  const items = [];
  for (const it of core.bag.items) {
    if (toInt(it.b2a3se_id, 0) !== base) continue;
    total += toInt(it.n2u3m, 0);
    items.push({ k: toInt(it.i2d, 0), v: toInt(it.n2u3m, 0) });
  }
  return {
    c2o3de: 1,
    m2s3g: "ok",
    i2d: base,
    items: items.length > 0 ? items : [{ k: base, v: 0 }],
  };
}

export const BAG_HANDLERS = [
  { id: 11301, fn: bagList, status: "implemented", path: "systems/core/bag.js", note: "按页签读取真实背包" },
  { id: 11305, fn: useItem, status: "partial", path: "systems/core/bag.js", note: "使用道具：礼包/宝箱按 g4i5ft_cfg 随机发奖、体力秘药加体力；其他可使用道具返回失败（不消费）" },
  { id: 11312, fn: itemCount, status: "implemented", path: "systems/core/bag.js", note: "按 base_id 查询持有数量" },
];
