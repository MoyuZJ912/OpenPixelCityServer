// systems/core · 背包/道具使用/道具数量查询
import {
  ensureCore, toInt, findBagItem, removeBagItem, bagItemView, bagTypeForBase,
  itemConfig, readGiftRewards, grantRewards, applyPlayerLevelUp, pushPlayerLevelUp, addCurrency,
  readConfig, parseGain, nowSec, CURRENCY_NAMES,
} from "./state.js";
import { playerInfo } from "./player.js";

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
  const type = toInt(ctx.data.t2y3pe, 1);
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
  let currencyChanged = false;
  let gotPlayerExp = false;
  if (gift.length > 0) {
    // 礼包/宝箱：若客户端通过 a2r3gs 传了明确选择项则发放对应条目，否则随机抽取 g4i5ft_cfg 中该道具的一条奖励
    const args = Array.isArray(ctx.data.a2r3gs) ? ctx.data.a2r3gs : [];
    const reqPickBase = args.length > 0 ? toInt(args[0]?.v, 0) : 0;
    const reqPickRow = reqPickBase > 0 ? gift.find((g) => g.id === reqPickBase) : null;
    for (let i = 0; i < num; i++) {
      const pick = reqPickRow || gift[Math.floor(Math.random() * gift.length)];
      if (!pick || pick.id <= 0 || pick.num <= 0) continue;
      if (pick.id === 4) gotPlayerExp = true;
      if (CURRENCY_NAMES[pick.id]) currencyChanged = true;
      const granted = grantRewards(core, [pick], ctx.config);
      for (const g of granted) {
        if (g.type === "item" && g.bagUid) {
          const added = findBagItem(core, g.bagUid);
          if (added) changed.push(added);
        }
      }
    }
  } else if (base === 20300002 || base === 36000000) {
    // 体力秘药 / 夏日秘药：恢复体力（v2i3gour，CurrencyId=7）
    addCurrency(core, "v2i3gour", num);
    currencyChanged = true;
  } else if (toInt(cfg.c2l3ass, 0) === 6 && toInt(cfg.s2u3bclass, 0) === 1) {
    // 英雄皮肤激活道具（class=6, sub=1）：查 h4e5ro_fashion_cfg[1] 匹配 i2t3em_id 激活或升星皮肤
    const fashionTbl = readConfig(ctx.config, "h4e5ro_fashion_cfg")?.["1"] || {};
    const matched = Object.values(fashionTbl).filter((row) => row && toInt(row.i2t3em_id, 0) === base);
    if (matched.length === 0) return { c2o3de: 0, m2s3g: "该皮肤配置不存在" };
    const heroBaseId = toInt(matched[0].h2e3ro_id, 0);
    const fashionId = toInt(matched[0].f2a3shion_id, 0);
    const maxStar = Math.max(1, ...matched.map((row) => toInt(row.s2t3ar, 0)));
    if (!ctx.player.state.heroExt || typeof ctx.player.state.heroExt !== "object") {
      ctx.player.state.heroExt = {};
    }
    const ext = ctx.player.state.heroExt;
    if (!ext.fashions || typeof ext.fashions !== "object") ext.fashions = {};
    const heroKey = String(heroBaseId);
    if (!ext.fashions[heroKey] || typeof ext.fashions[heroKey] !== "object") ext.fashions[heroKey] = {};
    const curStar = toInt(ext.fashions[heroKey][String(fashionId)], 0);
    if (curStar >= maxStar) return { c2o3de: 0, m2s3g: "该皮肤已激活或满星" };
    const nextStar = Math.min(maxStar, curStar + num);
    const usedNum = nextStar - curStar;
    ext.fashions[heroKey][String(fashionId)] = nextStar;
    const changedHeroes = [];
    for (const h of core.heroes?.list || []) {
      if (toInt(h.b2a3se_id, 0) === heroBaseId && toInt(h.f2a3shion_id, 0) === 0) {
        h.f2a3shion_id = fashionId;
        changedHeroes.push(h);
      }
    }
    if (changedHeroes.length && typeof ctx.send === "function") {
      ctx._pendingSkinHeroes = changedHeroes;
    }
    num = usedNum;
  } else if (toInt(cfg.c2l3ass, 0) === 10 && toInt(cfg.s2u3bclass, 0) === 1) {
    // 特殊聊天气泡激活道具（60001046/60002046 等）：单次最多消耗 1
    num = 1;
    const p = core.profile || (core.profile = {});
    const bubbles = Array.isArray(p.ownedBubbles) ? p.ownedBubbles : (p.ownedBubbles = []);
    if (!bubbles.some((x) => toInt(x.b2u3bble_id, 0) === base)) {
      bubbles.push({ b2u3bble_id: base, t2i3me: nowSec() });
    } else {
      return { c2o3de: 0, m2s3g: "该聊天气泡已激活" };
    }
  } else if (toInt(cfg.c2l3ass, 0) === 7) {
    // 装扮类道具（class=7）：按 i4t5em_cfg.s2u3bclass 分发（1=气泡、2=称号、3=头像框），已拥有拒绝且单次仅消耗 1
    num = 1;
    const p = core.profile || (core.profile = {});
    const now = nowSec();
    const unlockTimed = (key, idKey) => {
      const list = Array.isArray(p[key]) ? p[key] : (p[key] = []);
      if (list.some((x) => toInt(x[idKey], 0) === base)) return false;
      list.push({ [idKey]: base, t2i3me: now });
      return true;
    };
    const sub = toInt(cfg.s2u3bclass, 0);
    const label = `${cfg.n2a3me || ""}${cfg.d2e3sc || ""}`;
    let okUnlock = true;
    if (sub === 1) okUnlock = unlockTimed("ownedBubbles", "b2u3bble_id");
    else if (sub === 2) okUnlock = unlockTimed("ownedTitles", "t2i3tle_id");
    else if (sub === 3) okUnlock = unlockTimed("ownedFrames", "f2r3ame_id");
    else if (label.includes("气泡")) okUnlock = unlockTimed("ownedBubbles", "b2u3bble_id");
    else if (label.includes("头像框")) okUnlock = unlockTimed("ownedFrames", "f2r3ame_id");
    else if (label.includes("称号")) okUnlock = unlockTimed("ownedTitles", "t2i3tle_id");
    else {
      const icons = Array.isArray(p.ownedIcons) ? p.ownedIcons : (p.ownedIcons = []);
      if (icons.includes(String(base))) okUnlock = false;
      else icons.push(String(base));
    }
    if (!okUnlock) return { c2o3de: 0, m2s3g: "该装扮已激活" };
  } else if (toInt(cfg.c2l3ass, 0) === 24) {
    // 挂机时长资源包（class=24）：按 m4a5in_guard_cfg[3] 当前关卡挂机分钟产出计算
    // sub=1 金币(id=2)、sub=2 英雄经验(id=3)、sub=3 金币+英雄经验
    const sub = toInt(cfg.s2u3bclass, 0);
    const m = String(cfg.n2a3me || "").match(/(\d+)\s*小时/);
    const hours = m ? toInt(m[1], 0) : (base % 100);
    if (hours <= 0 || ![1, 2, 3].includes(sub)) {
      return { c2o3de: 0, m2s3g: "该道具效果暂未实现" };
    }
    const guardCfg = readConfig(ctx.config, "m4a5in_guard_cfg");
    const guardTable = guardCfg && guardCfg["3"] && typeof guardCfg["3"] === "object" ? guardCfg["3"] : {};
    const curGuard = toInt(ctx.player?.state?.battle?.mainline?.guard, 0) || 101001;
    const row = guardTable[String(curGuard)] || guardTable["101001"];
    if (!row) return { c2o3de: 0, m2s3g: "挂机配置缺失" };
    const perMin = new Map();
    for (const raw of [row.h2a3ng_up_normal, row.build_hang_up]) {
      for (const g of parseGain(typeof raw === "string" ? raw : "")) {
        if (g.id > 0 && g.num > 0) perMin.set(g.id, (perMin.get(g.id) || 0) + g.num);
      }
    }
    const totalMinutes = hours * 60 * num;
    const wantCoin = sub === 1 || sub === 3;
    const wantHeroExp = sub === 2 || sub === 3;
    let grantedAny = false;
    if (wantCoin && (perMin.get(2) || 0) > 0) {
      addCurrency(core, "c2o3in", perMin.get(2) * totalMinutes);
      grantedAny = true;
    }
    if (wantHeroExp && (perMin.get(3) || 0) > 0) {
      addCurrency(core, "h2e3ro_exp", perMin.get(3) * totalMinutes);
      grantedAny = true;
    }
    if (!grantedAny) return { c2o3de: 0, m2s3g: "该道具效果暂未实现" };
    currencyChanged = true;
  } else if (base === 9999995 || base === 9999996) {
    // 1元礼品券：折算等值充值积分/星钻（避免无法使用）
    addCurrency(core, "g2o3ld", num * 10);
    currencyChanged = true;
  } else {
    // 其他可用道具的效果不在 core 范围，保持状态不变，诚实返回失败
    return { c2o3de: 0, m2s3g: "该道具效果暂未实现" };
  }

  const lvResult = gotPlayerExp ? applyPlayerLevelUp(ctx.player, core, ctx.config) : null;
  removeBagItem(core, uid, num);
  if (findBagItem(core, uid)) changed.push(findBagItem(core, uid));
  else removed.push({ i2d: uid, b2a3se_id: base });
  save(ctx, true);
  pushBagSync(ctx, removed, changed);
  if (currencyChanged && typeof ctx.send === "function") {
    try {
      const view = playerInfo(ctx);
      if (view) ctx.send(11101, view);
    } catch { /* ignore */ }
  }
  pushPlayerLevelUp(ctx, lvResult);
  if (Array.isArray(ctx._pendingSkinHeroes) && ctx._pendingSkinHeroes.length && typeof ctx.send === "function") {
    const updated = ctx._pendingSkinHeroes;
    delete ctx._pendingSkinHeroes;
    try {
      ctx.send(12002, {
        f2l3ag: 1,
        l2i3st: updated.map((h) => ({
          i2d: toInt(h.i2d, 0),
          b2a3se_id: toInt(h.b2a3se_id, 0),
          f2a3shion_id: toInt(h.f2a3shion_id, 0),
        })),
      });
    } catch { /* ignore */ }
  }
  return { c2o3de: 1, m2s3g: "使用成功" };
}

// 11312 查询道具数量 / class=24 挂机时长资源包收益预览
export function itemCount(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2d: 0, items: [] };
  const { core } = r;
  if (r.changed) save(ctx, r.changed);
  const base = toInt(ctx.data.i2d, 0);
  if (base <= 0) return { c2o3de: 0, m2s3g: "缺少道具 id", i2d: 0, items: [] };
  const cfg = itemConfig(ctx.config, base);
  if (cfg && toInt(cfg.c2l3ass, 0) === 24) {
    const sub = toInt(cfg.s2u3bclass, 0);
    const m = String(cfg.n2a3me || "").match(/(\d+)\s*小时/);
    const hours = m ? toInt(m[1], 0) : (base % 100);
    const guardCfg = readConfig(ctx.config, "m4a5in_guard_cfg");
    const guardTable = guardCfg && guardCfg["3"] && typeof guardCfg["3"] === "object" ? guardCfg["3"] : {};
    const curGuard = toInt(ctx.player?.state?.battle?.mainline?.guard, 0) || 101001;
    const row = guardTable[String(curGuard)] || guardTable["101001"];
    const perMin = new Map();
    if (row) {
      for (const raw of [row.h2a3ng_up_normal, row.build_hang_up]) {
        for (const g of parseGain(typeof raw === "string" ? raw : "")) {
          if (g.id > 0 && g.num > 0) perMin.set(g.id, (perMin.get(g.id) || 0) + g.num);
        }
      }
    }
    const totalMinutes = Math.max(0, hours) * 60;
    const items = [];
    if (sub === 1 || sub === 3) items.push({ k: 2, v: Math.floor((perMin.get(2) || 0) * totalMinutes) });
    if (sub === 2 || sub === 3) items.push({ k: 3, v: Math.floor((perMin.get(3) || 0) * totalMinutes) });
    return { c2o3de: 1, m2s3g: "ok", i2d: base, items: items.length > 0 ? items : [{ k: 2, v: 0 }] };
  }
  const items = [];
  for (const it of core.bag.items) {
    if (toInt(it.b2a3se_id, 0) !== base) continue;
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
  { id: 11305, fn: useItem, status: "partial", path: "systems/core/bag.js", note: "使用道具：g4i5ft_cfg 宝箱(支持 a2r3gs 指定或随机)、体力/夏日秘药加体力、class=6:1 按 h4e5ro_fashion_cfg 激活/升星英雄皮肤、class=7/10:1 解锁气泡/称号/头像框、class=24 按主线挂机分钟产出折算金币/英雄经验、9999995/9999996 礼品券折算星钻；无配置表的 29 个幸运福袋与活动币诚实拒绝不消费" },
  { id: 11312, fn: itemCount, status: "implemented", path: "systems/core/bag.js", note: "按 base_id 查询持有数量" },
];
