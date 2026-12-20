// Activities Extra A: zbookctrl.ts (23700-23709)
// Soul chronicle book backed by z4h5uan_book_cfg (sheets 1-4) and i4t5em_cfg.g2o3odsData.
import {
  asInt,
  canAffordItems,
  fillReply,
  getBucket,
  grantItems,
  nowSec,
  parseGoodsStr,
  readConfig,
  savePlayer,
  spendItems,
} from "../ext-helpers.js";
import { bagCount, currencyName, ensureCore, getCurrency } from "../core/state.js";

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
}

function getPlayerLevel(player) {
  const pLv = asInt(player?.level, 0);
  if (pLv > 0) return pLv;
  return Math.max(1, asInt(player?.state?.core?.l2e3v, 1));
}

function getZbookState(player) {
  const extra = getBucket(player, "activities", "extraA", () => ({}));
  if (!extra.zbook || typeof extra.zbook !== "object") {
    extra.zbook = { groups: {} };
  }
  if (!extra.zbook.groups || typeof extra.zbook.groups !== "object") {
    extra.zbook.groups = {};
  }
  return extra.zbook;
}

function getGroupState(st, groupId) {
  const k = String(groupId);
  if (!st.groups[k] || typeof st.groups[k] !== "object") {
    st.groups[k] = { souls: {}, skills: {}, collects: [], nextReset: 0 };
  }
  const g = st.groups[k];
  if (!g.souls || typeof g.souls !== "object") g.souls = {};
  if (!g.skills || typeof g.skills !== "object") g.skills = {};
  if (!Array.isArray(g.collects)) g.collects = [];
  if (typeof g.nextReset !== "number") g.nextReset = asInt(g.nextReset, 0);
  return g;
}

function getBaseVal(cfg, key, fallback = 0) {
  return asInt(cfg?.["1"]?.[key]?.v2a3l, fallback);
}

function addAttrMap(target, attrObj) {
  if (!attrObj || typeof attrObj !== "object") return;
  for (const [k, v] of Object.entries(attrObj)) {
    const key = asInt(k, 0);
    const val = asInt(v, 0);
    if (key > 0 && val !== 0) {
      target[key] = (target[key] || 0) + val;
    }
  }
}

function mergeItems(list) {
  const map = new Map();
  for (const item of list) {
    const id = asInt(item?.id, 0);
    const num = asInt(item?.num, 0);
    if (id <= 0 || num <= 0) continue;
    map.set(id, (map.get(id) || 0) + num);
  }
  return [...map.entries()].map(([id, num]) => ({ id, num }));
}

function buildGroupView(cfg, st, groupId) {
  const gState = getGroupState(st, groupId);
  const soulCfg = cfg?.["3"] || {};
  const skillCfg = cfg?.["4"] || {};
  const attrMap = {};
  let soulValue = 0;
  const soulList = [];
  for (const [sidStr, starRaw] of Object.entries(gState.souls)) {
    const sid = asInt(sidStr, 0);
    const star = asInt(starRaw, -1);
    if (sid <= 0 || star < 0) continue;
    soulList.push({ s2o3ul_id: sid, s2t3ar: star });
    const row = soulCfg[String(sid * 100 + star)];
    if (row) {
      soulValue += asInt(row.s2o3ul_value, 0);
      addAttrMap(attrMap, row.a2t3tr);
    }
  }
  const skillList = [];
  for (const [skStr, stepRaw] of Object.entries(gState.skills)) {
    const skId = asInt(skStr, 0);
    const step = asInt(stepRaw, 0);
    if (skId <= 0 || step <= 0) continue;
    skillList.push({ s2k3ill_id: skId, s2t3ep: step });
    const row = skillCfg[String(skId * 100 + step)];
    if (row) addAttrMap(attrMap, row.a2t3tr);
  }
  const attrList = Object.entries(attrMap)
    .map(([k, v]) => ({ k2e3y: asInt(k, 0), v2a3lue: asInt(v, 0) }))
    .sort((a, b) => a.k2e3y - b.k2e3y);
  const collectList = gState.collects
    .map((id) => asInt(id, 0))
    .filter((id) => id > 0)
    .map((s2o3ul_id) => ({ s2o3ul_id }));

  return {
    g2r3oup_id: asInt(groupId, 0),
    s2o3ul_value: soulValue,
    a2t3tr_list: attrList,
    s2o3ul_list: soulList,
    s2k3ill_list: skillList,
    c2o3llect_list: collectList,
    n2e3xt_reset: asInt(gState.nextReset, 0),
  };
}

function getAllGroupIds(cfg) {
  const sheet2 = cfg?.["2"] || {};
  return Object.values(sheet2)
    .map((r) => asInt(r?.g2r3oup_id, 0))
    .filter((id) => id > 0)
    .sort((a, b) => a - b);
}

function totalSoulValueBefore(cfg, st, targetGroupId) {
  let total = 0;
  for (const gid of getAllGroupIds(cfg)) {
    if (gid >= targetGroupId) break;
    total += buildGroupView(cfg, st, gid).s2o3ul_value;
  }
  return total;
}

function spendWithWildcard(ctx, zbCfg, lossList) {
  if (!lossList || lossList.length === 0) return true;
  if (canAffordItems(ctx, lossList)) {
    return spendItems(ctx, lossList);
  }
  const wildcardId = getBaseVal(zbCfg, "c2o3st_id", 26);
  const goodsData = readConfig(ctx.config, "i4t5em_cfg")?.g2o3odsData || {};
  const { core } = ensureCore(ctx.player, ctx.config);
  const plan = [];
  let wildcardNeed = 0;
  for (const item of mergeItems(lossList)) {
    const cname = currencyName(item.id);
    const owned = cname ? getCurrency(core, cname) : bagCount(core, item.id);
    const useOwned = Math.min(owned, item.num);
    if (useOwned > 0) plan.push({ id: item.id, num: useOwned });
    const missing = item.num - useOwned;
    if (missing > 0) {
      const color = asInt(goodsData[String(item.id)]?.c2o3lor, 0);
      const unitCost = getBaseVal(zbCfg, `c2o3st_color${color}`, 0);
      if (unitCost <= 0) return false;
      wildcardNeed += unitCost * missing;
    }
  }
  if (wildcardNeed > 0) {
    plan.push({ id: wildcardId, num: wildcardNeed });
  }
  const mergedPlan = mergeItems(plan);
  if (!canAffordItems(ctx, mergedPlan)) return false;
  return spendItems(ctx, mergedPlan);
}

function pushGroupUpdate(ctx, protocol, zbCfg, st, groupId) {
  const view = buildGroupView(zbCfg, st, groupId);
  ctx.send(23701, fillReply(protocol, 23701, view));
  const summary = getAllGroupIds(zbCfg).map((gid) => {
    const gv = buildGroupView(zbCfg, st, gid);
    return { g2r3oup_id: gv.g2r3oup_id, a2t3tr_list: gv.a2t3tr_list };
  });
  ctx.send(23709, fillReply(protocol, 23709, { g2r3oup_list: summary }));
}

function skillInGroup(zbCfg, groupId, skillId) {
  const gk = String(groupId);
  const row = groupId > 0 && hasOwn(zbCfg?.["2"], gk) ? zbCfg["2"][gk] : null;
  if (!row || typeof row.s2k3ill_list !== "string") return false;
  return row.s2k3ill_list
    .split(",")
    .map((s) => asInt(s, 0))
    .includes(skillId);
}

function totalSoulValueAll(cfg, st) {
  let total = 0;
  for (const gid of getAllGroupIds(cfg)) {
    total += buildGroupView(cfg, st, gid).s2o3ul_value;
  }
  return total;
}

function checkOtherSkillNeed(zbCfg, gState, skillId, row) {
  const needStep = asInt(row?.o2t3her_need_step, 0);
  if (needStep <= 0) return true;
  for (const [skStr, step] of Object.entries(gState.skills)) {
    if (asInt(skStr, 0) !== skillId && asInt(step, 0) >= needStep) return true;
  }
  return false;
}

export function buildZbookHandlers(protocol) {
  return [
    {
      id: 23700,
      status: "implemented",
      note: "list all zbook chronicle groups and attributes",
      fn: (ctx) => {
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const st = getZbookState(ctx.player);
        const list = getAllGroupIds(zbCfg).map((gid) => buildGroupView(zbCfg, st, gid));
        ctx.send(23700, fillReply(protocol, 23700, { g2r3oup_list: list }));
      },
    },
    {
      id: 23701,
      status: "implemented",
      note: "single zbook group snapshot (also pushed after mutations)",
      fn: (ctx) => {
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const st = getZbookState(ctx.player);
        const gid = getAllGroupIds(zbCfg)[0] || 1;
        ctx.send(23701, fillReply(protocol, 23701, buildGroupView(zbCfg, st, gid)));
      },
    },
    {
      id: 23702,
      status: "implemented",
      note: "activate zbook soul with wildcard fallback",
      fn: (ctx) => {
        const data = ctx.data || {};
        const soulId = asInt(data.s2o3ul_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const rowKey = String(soulId * 100);
        const row = soulId > 0 && hasOwn(zbCfg?.["3"], rowKey) ? zbCfg["3"][rowKey] : null;
        if (!row) {
          ctx.send(23702, fillReply(protocol, 23702, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "传记不存在" }));
          return;
        }
        const groupId = asInt(row.g2r3oup_id, 0);
        const groupKey = String(groupId);
        const groupRow = hasOwn(zbCfg?.["2"], groupKey) ? zbCfg["2"][groupKey] : null;
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        if (gState.souls[String(soulId)] !== undefined) {
          ctx.send(23702, fillReply(protocol, 23702, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "该传记已激活" }));
          return;
        }
        const openSoul = asInt(groupRow?.o2p3en_soul, 0);
        if (openSoul > 0 && totalSoulValueBefore(zbCfg, st, groupId) < openSoul) {
          ctx.send(23702, fillReply(protocol, 23702, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "未解锁该传记册" }));
          return;
        }
        const loss = parseGoodsStr(row.l2o3ss);
        if (!spendWithWildcard(ctx, zbCfg, loss)) {
          ctx.send(23702, fillReply(protocol, 23702, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "激活材料不足" }));
          return;
        }
        gState.souls[String(soulId)] = 0;
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23702, fillReply(protocol, 23702, { s2o3ul_id: soulId, r2e3s: 1, m2s3g: "激活成功" }));
      },
    },
    {
      id: 23703,
      status: "implemented",
      note: "star up zbook soul with level gate and wildcard fallback",
      fn: (ctx) => {
        const data = ctx.data || {};
        const soulId = asInt(data.s2o3ul_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const baseKey = String(soulId * 100);
        const baseRow = soulId > 0 && hasOwn(zbCfg?.["3"], baseKey) ? zbCfg["3"][baseKey] : null;
        if (!baseRow) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "传记不存在" }));
          return;
        }
        const openStarLv = getBaseVal(zbCfg, "o2p3en_star_level", 1);
        if (getPlayerLevel(ctx.player) < openStarLv) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "等级不足" }));
          return;
        }
        const groupId = asInt(baseRow.g2r3oup_id, 0);
        const st = getZbookState(ctx.player);
        const openStarSoul = getBaseVal(zbCfg, "o2p3en_star_soul", 0);
        if (openStarSoul > 0 && totalSoulValueAll(zbCfg, st) < openStarSoul) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "传记值不足" }));
          return;
        }
        const gState = getGroupState(st, groupId);
        if (gState.souls[String(soulId)] === undefined) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "请先激活传记" }));
          return;
        }
        const curStar = asInt(gState.souls[String(soulId)], 0);
        const nextKey = String(soulId * 100 + curStar + 1);
        const nextRow = hasOwn(zbCfg?.["3"], nextKey) ? zbCfg["3"][nextKey] : null;
        if (!nextRow || curStar >= asInt(baseRow.s2t3ar_max, 0)) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "已达最高星级" }));
          return;
        }
        const loss = parseGoodsStr(nextRow.l2o3ss);
        if (!spendWithWildcard(ctx, zbCfg, loss)) {
          ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 0, m2s3g: "升星材料不足" }));
          return;
        }
        gState.souls[String(soulId)] = curStar + 1;
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23703, fillReply(protocol, 23703, { s2o3ul_id: soulId, r2e3s: 1, m2s3g: "升星成功" }));
      },
    },
    {
      id: 23704,
      status: "implemented",
      note: "activate zbook group skill",
      fn: (ctx) => {
        const data = ctx.data || {};
        const groupId = asInt(data.g2r3oup_id, 0);
        const skillId = asInt(data.s2k3ill_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        if (!skillInGroup(zbCfg, groupId, skillId)) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "技能不存在" }));
          return;
        }
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        if (asInt(gState.skills[String(skillId)], 0) > 0) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "技能已激活" }));
          return;
        }
        const rowKey = String(skillId * 100 + 1);
        const row = hasOwn(zbCfg?.["4"], rowKey) ? zbCfg["4"][rowKey] : null;
        if (!row) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "技能配置不存在" }));
          return;
        }
        const gv = buildGroupView(zbCfg, st, groupId);
        if (gv.s2o3ul_value < asInt(row.s2o3ul_value, 0)) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "传记值不足" }));
          return;
        }
        if (!checkOtherSkillNeed(zbCfg, gState, skillId, row)) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "前置技能等级不足" }));
          return;
        }
        const loss = parseGoodsStr(row.l2o3ss);
        if (!spendItems(ctx, loss)) {
          ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 0, m2s3g: "升级材料不足" }));
          return;
        }
        gState.skills[String(skillId)] = 1;
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23704, fillReply(protocol, 23704, { r2e3s: 1, m2s3g: "激活成功" }));
      },
    },
    {
      id: 23705,
      status: "implemented",
      note: "upgrade zbook group skill",
      fn: (ctx) => {
        const data = ctx.data || {};
        const groupId = asInt(data.g2r3oup_id, 0);
        const skillId = asInt(data.s2k3ill_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        if (!skillInGroup(zbCfg, groupId, skillId)) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "技能不存在" }));
          return;
        }
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        const curStep = asInt(gState.skills[String(skillId)], 0);
        if (curStep <= 0) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "请先激活技能" }));
          return;
        }
        const nextKey = String(skillId * 100 + curStep + 1);
        const nextRow = hasOwn(zbCfg?.["4"], nextKey) ? zbCfg["4"][nextKey] : null;
        if (!nextRow) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "技能已达最高级" }));
          return;
        }
        const gv = buildGroupView(zbCfg, st, groupId);
        if (gv.s2o3ul_value < asInt(nextRow.s2o3ul_value, 0)) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "传记值不足" }));
          return;
        }
        if (!checkOtherSkillNeed(zbCfg, gState, skillId, nextRow)) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "前置技能等级不足" }));
          return;
        }
        const loss = parseGoodsStr(nextRow.l2o3ss);
        if (!spendItems(ctx, loss)) {
          ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 0, m2s3g: "升级材料不足" }));
          return;
        }
        gState.skills[String(skillId)] = curStep + 1;
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23705, fillReply(protocol, 23705, { r2e3s: 1, m2s3g: "升级成功" }));
      },
    },
    {
      id: 23706,
      status: "implemented",
      note: "reset zbook group with cooldown and full material refund",
      fn: (ctx) => {
        const data = ctx.data || {};
        const groupId = asInt(data.g2r3oup_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        if (groupId <= 0 || !hasOwn(zbCfg?.["2"], String(groupId))) {
          ctx.send(23706, fillReply(protocol, 23706, { r2e3s: 0, m2s3g: "传记册不存在" }));
          return;
        }
        const sec = nowSec(ctx);
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        if (sec < asInt(gState.nextReset, 0)) {
          ctx.send(23706, fillReply(protocol, 23706, { r2e3s: 0, m2s3g: "重置冷却中" }));
          return;
        }
        const soulIds = Object.keys(gState.souls);
        const skillIds = Object.keys(gState.skills);
        if (soulIds.length === 0 && skillIds.length === 0) {
          ctx.send(23706, fillReply(protocol, 23706, { r2e3s: 0, m2s3g: "当前无可重置内容" }));
          return;
        }
        const refund = [];
        for (const sidStr of soulIds) {
          const sid = asInt(sidStr, 0);
          const star = asInt(gState.souls[sidStr], 0);
          const rk = String(sid * 100 + star);
          const row = hasOwn(zbCfg?.["3"], rk) ? zbCfg["3"][rk] : null;
          if (row) refund.push(...parseGoodsStr(row.r2e3turn));
        }
        for (const skStr of skillIds) {
          const skId = asInt(skStr, 0);
          const step = asInt(gState.skills[skStr], 0);
          const rk = String(skId * 100 + step);
          const row = hasOwn(zbCfg?.["4"], rk) ? zbCfg["4"][rk] : null;
          if (row) refund.push(...parseGoodsStr(row.r2e3turn));
        }
        grantItems(ctx, mergeItems(refund));
        gState.souls = {};
        gState.skills = {};
        gState.nextReset = sec + getBaseVal(zbCfg, "r2e3set_soul_cd", 3);
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23706, fillReply(protocol, 23706, { r2e3s: 1, m2s3g: "重置成功" }));
      },
    },
    {
      id: 23707,
      status: "implemented",
      note: "toggle zbook soul bookmark",
      fn: (ctx) => {
        const data = ctx.data || {};
        const soulId = asInt(data.s2o3ul_id, 0);
        const type = asInt(data.t2y3pe, -1);
        if (type !== 0 && type !== 1) {
          ctx.send(23707, fillReply(protocol, 23707, { r2e3s: 0, m2s3g: "无效操作" }));
          return;
        }
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const rowKey = String(soulId * 100);
        const row = soulId > 0 && hasOwn(zbCfg?.["3"], rowKey) ? zbCfg["3"][rowKey] : null;
        if (!row) {
          ctx.send(23707, fillReply(protocol, 23707, { r2e3s: 0, m2s3g: "传记不存在" }));
          return;
        }
        const groupId = asInt(row.g2r3oup_id, 0);
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        const set = new Set(gState.collects.map((x) => asInt(x, 0)).filter((x) => x > 0));
        if (type === 1) set.add(soulId);
        else set.delete(soulId);
        gState.collects = [...set].sort((a, b) => a - b);
        savePlayer(ctx);
        ctx.send(23701, fillReply(protocol, 23701, buildGroupView(zbCfg, st, groupId)));
        ctx.send(23707, fillReply(protocol, 23707, { r2e3s: 1, m2s3g: type === 1 ? "收藏成功" : "已取消收藏" }));
      },
    },
    {
      id: 23708,
      status: "implemented",
      note: "reset single zbook skill with material refund",
      fn: (ctx) => {
        const data = ctx.data || {};
        const groupId = asInt(data.g2r3oup_id, 0);
        const skillId = asInt(data.s2k3ill_id, 0);
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        if (!skillInGroup(zbCfg, groupId, skillId)) {
          ctx.send(23708, fillReply(protocol, 23708, { r2e3s: 0, m2s3g: "技能不存在" }));
          return;
        }
        const st = getZbookState(ctx.player);
        const gState = getGroupState(st, groupId);
        const step = asInt(gState.skills[String(skillId)], 0);
        if (step <= 0) {
          ctx.send(23708, fillReply(protocol, 23708, { r2e3s: 0, m2s3g: "技能尚未升级" }));
          return;
        }
        const rk = String(skillId * 100 + step);
        const row = hasOwn(zbCfg?.["4"], rk) ? zbCfg["4"][rk] : null;
        if (row) grantItems(ctx, parseGoodsStr(row.r2e3turn));
        delete gState.skills[String(skillId)];
        savePlayer(ctx);
        pushGroupUpdate(ctx, protocol, zbCfg, st, groupId);
        ctx.send(23708, fillReply(protocol, 23708, { r2e3s: 1, m2s3g: "重置成功" }));
      },
    },
    {
      id: 23709,
      status: "implemented",
      note: "zbook group attribute summary",
      fn: (ctx) => {
        const zbCfg = readConfig(ctx.config, "z4h5uan_book_cfg") || {};
        const st = getZbookState(ctx.player);
        const list = getAllGroupIds(zbCfg).map((gid) => {
          const gv = buildGroupView(zbCfg, st, gid);
          return { g2r3oup_id: gv.g2r3oup_id, a2t3tr_list: gv.a2t3tr_list };
        });
        ctx.send(23709, fillReply(protocol, 23709, { g2r3oup_list: list }));
      },
    },
  ];
}
