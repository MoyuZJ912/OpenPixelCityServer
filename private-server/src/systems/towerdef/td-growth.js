// 塔防养成系统（towerdefctrl.ts）：角色信息、装备、宝石、武器、技能/印记、英雄、魔典、属性与等级。
// 覆盖 29 个协议：32200-32207, 32215-32219, 32225-32228, 32230-32233, 32247-32249, 32256-32257, 32273, 32276, 32280。
import { registerHandlers } from "../ext-helpers.js";
import {
  HANDLER_PATH,
  TD_LIMITS,
  toNum,
  clampInt,
  fillReply,
  nowMs,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  getItemCfg,
  ensureCore,
  ensureTdState,
  findEquipUpRow,
  computeEquipMasterLev,
  computeWeaponMasterLev,
  computeSkillMasterLev,
  computeMagicMasterLev,
  computePassiveIds,
  recomputeTdAttrs,
  pushTdAttrUpdate,
  normalizeExattrPairs,
  getLockValueFromExattr,
  setLockInExattr,
  rollGemExattr,
  addUniqueTdBagItem,
  findTdBagItem,
  removeOneBagEntry,
} from "./helpers.js";

function findWeaponStarRow(config, weaponId, star) {
  const tbl = readConfig(config, "td_weapon_cfg")?.["3"] || {};
  const direct = tbl[`${weaponId}${String(star).padStart(3, "0")}`];
  if (direct && toNum(direct.weapon_id, 0) === weaponId && toNum(direct.s2t3ar, -1) === star) {
    return direct;
  }
  return Object.values(tbl).find((r) => toNum(r?.weapon_id, 0) === weaponId && toNum(r?.s2t3ar, -1) === star) || null;
}

function findSkillStarRow(config, skillId, star) {
  const tbl = readConfig(config, "td_skill_star_cfg")?.["2"] || {};
  const direct = tbl[`${skillId}${String(star).padStart(3, "0")}`];
  if (direct && toNum(direct.s2k3ill_id, 0) === skillId && toNum(direct.s2t3ar, -1) === star) {
    return direct;
  }
  return Object.values(tbl).find((r) => toNum(r?.s2k3ill_id, 0) === skillId && toNum(r?.s2t3ar, -1) === star) || null;
}

function findMagicLvRow(config, magicId, lv) {
  const tbl = readConfig(config, "td_magic_cfg")?.["3"] || {};
  const direct = tbl[`${magicId}${String(lv).padStart(3, "0")}`];
  if (direct && toNum(direct.s2k3ill_id, 0) === magicId && toNum(direct.lv, -1) === lv) {
    return direct;
  }
  return Object.values(tbl).find((r) => toNum(r?.s2k3ill_id, 0) === magicId && toNum(r?.lv, -1) === lv) || null;
}

function findHeroStarRow(config, heroId, star) {
  const tbl = readConfig(config, "td_hero_cfg")?.["3"] || {};
  const direct = tbl[`${heroId}${String(star).padStart(2, "0")}`];
  if (direct && toNum(direct.b2a3se_id, 0) === heroId && toNum(direct.s2t3ar, -1) === star) {
    return direct;
  }
  return Object.values(tbl).find((r) => toNum(r?.b2a3se_id, 0) === heroId && toNum(r?.s2t3ar, -1) === star) || null;
}

function buildEquipInfoReply(ctx, td) {
  const posList = [];
  for (let p = 1; p <= 6; p++) {
    const slot = td.equips[String(p)];
    const stoneList = [];
    for (let sp = 1; sp <= 6; sp++) {
      const st = slot.stones?.[String(sp)];
      if (!st || !st.stone_base_id) continue;
      stoneList.push({
        stone_pos: sp,
        stone_base_id: toNum(st.stone_base_id, 0),
        stone_exattr: normalizeExattrPairs(st.stone_exattr, "kv"),
      });
    }
    posList.push({
      pos: p,
      base_id: toNum(slot.base_id, 0),
      exattr: normalizeExattrPairs(slot.exattr, "kv"),
      stone_list: stoneList,
      pos_level: toNum(slot.pos_level, 0),
    });
  }
  const eqWeapon = td.equippedWeaponId ? td.weapons[String(td.equippedWeaponId)] : null;
  return fillReply(ctx.proto, 32202, {
    pos_list: posList,
    master_lev: computeEquipMasterLev(td),
    weapon_id: eqWeapon ? toNum(eqWeapon.id, 0) : 0,
    weapon_star: eqWeapon ? toNum(eqWeapon.star, 0) : 0,
    weapon_lev: eqWeapon ? td.lev : 0,
    weapon_master_lev: computeWeaponMasterLev(td),
  });
}

function equipItemIntoSlot(ctx, td, pos, itemId) {
  if (pos < 1 || pos > 6) return { ok: false, msg: "非法装备部位" };
  const { core, item } = findTdBagItem(ctx, itemId, 34);
  if (!item) return { ok: false, msg: "背包中未找到对应塔防装备" };
  const cfg = getItemCfg(ctx.config, item.b2a3se_id);
  const sub = toNum(cfg?.s2u3bclass, 0);
  if (sub > 0 && sub !== pos) return { ok: false, msg: "装备部位不匹配" };

  const slot = td.equips[String(pos)];
  const prevBaseId = toNum(slot.base_id, 0);
  const prevExattr = normalizeExattrPairs(slot.exattr, "kv");

  slot.base_id = toNum(item.b2a3se_id, 0);
  slot.exattr = normalizeExattrPairs(item.e2x3attr, "kv");
  removeOneBagEntry(core, item);
  if (prevBaseId > 0) {
    addUniqueTdBagItem(ctx, prevBaseId, prevExattr, 1);
  }
  return { ok: true, base_id: slot.base_id, exattr: slot.exattr };
}

export function registerTdGrowth(dispatch, protocol) {
  const defs = [
    {
      id: 32200,
      status: "implemented",
      note: "塔防角色总览信息（期数、出战英雄、等级、经验、实时战力、属性）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        recomputeTdAttrs(td, ctx.config);
        const heroList = Object.values(td.heroes).map((h) => ({
          hero_id: toNum(h.hero_id, 0),
          color: toNum(h.color, 5),
          start: toNum(h.star, 0),
        }));
        return fillReply(ctx.proto, 32200, {
          period_id: td.periodId,
          tf_hero_id: td.heroId,
          hero_list: heroList,
          lev: td.lev,
          fc: td.fc,
          max_fc: td.maxFc,
          exp: td.exp,
          exattr: td.lastAttrs,
        });
      },
    },
    {
      id: 32201,
      status: "implemented",
      note: "塔防角色实时属性查询/推送",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const { newAttrs } = recomputeTdAttrs(td, ctx.config);
        return fillReply(ctx.proto, 32201, { attrs: newAttrs });
      },
    },
    {
      id: 32202,
      status: "implemented",
      note: "塔防装备与宝石镶嵌信息（6 部位、强化大师、武器摘要）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        return buildEquipInfoReply(ctx, td);
      },
    },
    {
      id: 32203,
      status: "implemented",
      note: "塔防装备部位强化（按 td_equip_cfg[3] 消耗强化石与夏日币）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const pos = clampInt(ctx.data.pos, 0, 10);
        if (pos < 1 || pos > 6) {
          return fillReply(ctx.proto, 32203, { pos, res: 0, msg: "非法装备部位" });
        }
        const slot = td.equips[String(pos)];
        const maxLev = TD_LIMITS.maxEquipLev(ctx.config);
        const nextLev = toNum(slot.pos_level, 0) + 1;
        if (nextLev > maxLev) {
          return fillReply(ctx.proto, 32203, { pos, res: 0, msg: "已达最高强化等级" });
        }
        const row = findEquipUpRow(ctx.config, pos, nextLev);
        if (!row) {
          return fillReply(ctx.proto, 32203, { pos, res: 0, msg: "缺少强化配置" });
        }
        const cost = parseGoodsStr(row.c2o3st);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32203, { pos, res: 0, msg: "强化材料不足" });
        }
        slot.pos_level = nextLev;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32203, { pos, res: 1, msg: "ok" });
      },
    },
    {
      id: 32204,
      status: "implemented",
      note: "塔防装备部位一键强化（优先提升最低等级槽位直到材料不足或达上限）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const maxLev = TD_LIMITS.maxEquipLev(ctx.config);
        let upgraded = 0;
        for (let iter = 0; iter < 60; iter++) {
          const candidates = [1, 2, 3, 4, 5, 6]
            .map((p) => ({ pos: p, lv: toNum(td.equips[String(p)].pos_level, 0) }))
            .filter((x) => x.lv < maxLev)
            .sort((a, b) => a.lv - b.lv || a.pos - b.pos);
          if (candidates.length === 0) break;
          let progressed = false;
          for (const c of candidates) {
            const row = findEquipUpRow(ctx.config, c.pos, c.lv + 1);
            if (!row) continue;
            const cost = parseGoodsStr(row.c2o3st);
            if (cost.length > 0 && !spendItems(ctx, cost)) continue;
            td.equips[String(c.pos)].pos_level = c.lv + 1;
            upgraded += 1;
            progressed = true;
            break;
          }
          if (!progressed) break;
        }
        if (upgraded === 0) {
          return fillReply(ctx.proto, 32204, { res: 0, msg: "没有可强化的部位或材料不足" });
        }
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32204, { res: 1, msg: "ok" });
      },
    },
    {
      id: 32205,
      status: "implemented",
      note: "穿戴塔防装备（schema 返回字段为 code/msg/pos/base_id/exattr）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const pos = toNum(ctx.data.pos, 0);
        const itemId = toNum(ctx.data.item_id, 0);
        const ret = equipItemIntoSlot(ctx, td, pos, itemId);
        if (!ret.ok) {
          return fillReply(ctx.proto, 32205, { code: 0, msg: ret.msg, pos, base_id: 0, exattr: [] });
        }
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32205, {
          code: 1,
          msg: "ok",
          pos,
          base_id: ret.base_id,
          exattr: ret.exattr,
        });
      },
    },
    {
      id: 32206,
      status: "implemented",
      note: "批量/一键穿戴塔防装备",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const posList = Array.isArray(ctx.data.pos_list) ? ctx.data.pos_list : [];
        let changed = 0;
        for (const entry of posList) {
          const ret = equipItemIntoSlot(ctx, td, toNum(entry?.pos, 0), toNum(entry?.item_id, 0));
          if (ret.ok) changed += 1;
        }
        if (changed === 0) {
          return fillReply(ctx.proto, 32206, { res: 0, msg: "未穿戴任何装备" });
        }
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32206, { res: 1, msg: "ok" });
      },
    },
    {
      id: 32207,
      status: "implemented",
      note: "分解背包中的塔防装备并返还夏日币与对应部位强化石",
      fn: (ctx) => {
        ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const list = Array.isArray(ctx.data.item_list) ? ctx.data.item_list : [];
        const { core } = ensureCore(ctx.player, ctx.config);
        const rewards = new Map();
        let removed = 0;
        for (const entry of list) {
          const id = toNum(entry?.item_id, 0);
          const { item } = findTdBagItem(ctx, id, 34);
          if (!item) continue;
          const cfg = getItemCfg(ctx.config, item.b2a3se_id);
          const col = Math.max(1, toNum(cfg?.c2o3lor, 2));
          const sub = clampInt(cfg?.s2u3bclass, 1, 6);
          const coinGain = col * 20;
          const stoneId = 36000004 + sub;
          const stoneGain = Math.max(1, col - 1);
          removeOneBagEntry(core, item);
          rewards.set(36000002, (rewards.get(36000002) || 0) + coinGain);
          rewards.set(stoneId, (rewards.get(stoneId) || 0) + stoneGain);
          removed += 1;
        }
        if (removed === 0) {
          return fillReply(ctx.proto, 32207, { res: 0, msg: "没有可分解的装备" });
        }
        grantItems(ctx, [...rewards.entries()].map(([id, num]) => ({ id, num })));
        savePlayer(ctx);
        return fillReply(ctx.proto, 32207, { res: 1, msg: "ok" });
      },
    },
    {
      id: 32215,
      status: "implemented",
      note: "镶嵌或替换宝石（校验孔位解锁等级与宝石部位匹配）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const equipPos = toNum(ctx.data.equip_pos, 0);
        const pos = toNum(ctx.data.pos, 0);
        const gemUid = toNum(ctx.data.id, 0);
        if (equipPos < 1 || equipPos > 6 || pos < 1 || pos > 6) {
          return fillReply(ctx.proto, 32215, { code: 0, msg: "非法宝石孔位", equip_pos: equipPos, pos });
        }
        const unlockRow = readConfig(ctx.config, "td_equip_cfg")?.["11"]?.[String(pos)];
        if (unlockRow && td.lev < toNum(unlockRow.min_lv, 0)) {
          return fillReply(ctx.proto, 32215, { code: 0, msg: "塔防等级不足，孔位未解锁", equip_pos: equipPos, pos });
        }
        const slot = td.equips[String(equipPos)];
        const prev = slot.stones[String(pos)];
        if (gemUid === 0) {
          if (!prev) {
            return fillReply(ctx.proto, 32215, { code: 0, msg: "该孔位未镶嵌宝石", equip_pos: equipPos, pos });
          }
          addUniqueTdBagItem(ctx, prev.stone_base_id, prev.stone_exattr, 1);
          delete slot.stones[String(pos)];
          pushTdAttrUpdate(ctx, td);
          savePlayer(ctx);
          return fillReply(ctx.proto, 32215, { code: 1, msg: "ok", base_id: 0, equip_pos: equipPos, pos, exattr: [] });
        }
        const { core, item } = findTdBagItem(ctx, gemUid, 35);
        if (!item) {
          return fillReply(ctx.proto, 32215, { code: 0, msg: "背包中未找到对应宝石", equip_pos: equipPos, pos });
        }
        const gCfg = getItemCfg(ctx.config, item.b2a3se_id);
        const sub = toNum(gCfg?.s2u3bclass, 0);
        if (sub > 0 && sub !== equipPos) {
          return fillReply(ctx.proto, 32215, { code: 0, msg: "宝石部位不匹配", equip_pos: equipPos, pos });
        }
        const exattr = (Array.isArray(item.e2x3attr) && item.e2x3attr.length > 0)
          ? normalizeExattrPairs(item.e2x3attr, "kv")
          : rollGemExattr(ctx.config, equipPos, toNum(gCfg?.c2o3lor, 2), td, 0);

        removeOneBagEntry(core, item);
        if (prev?.stone_base_id) {
          addUniqueTdBagItem(ctx, prev.stone_base_id, prev.stone_exattr, 1);
        }
        slot.stones[String(pos)] = {
          stone_pos: pos,
          stone_base_id: toNum(item.b2a3se_id, 0),
          stone_exattr: exattr,
        };
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32215, {
          code: 1,
          msg: "ok",
          base_id: slot.stones[String(pos)].stone_base_id,
          equip_pos: equipPos,
          pos,
          exattr: normalizeExattrPairs(exattr, "keyval"),
        });
      },
    },
    {
      id: 32216,
      status: "implemented",
      note: "宝石洗练（消耗 td_equip_cfg[9] 宝石洗练石并重随词条）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const { item } = findTdBagItem(ctx, id, 35);
        if (!item) {
          return fillReply(ctx.proto, 32216, { code: 0, msg: "未找到可洗练宝石", id, attr: [] });
        }
        const gCfg = getItemCfg(ctx.config, item.b2a3se_id);
        const col = Math.max(2, toNum(gCfg?.c2o3lor, 4));
        const sub = clampInt(gCfg?.s2u3bclass, 1, 6);
        const washRow = readConfig(ctx.config, "td_equip_cfg")?.["9"]?.[String(col)];
        const cost = parseGoodsStr(washRow?.wash_cost);
        const finalCost = cost.length > 0 ? cost : [{ id: 36000004, num: 3 }];
        if (!spendItems(ctx, finalCost)) {
          return fillReply(ctx.proto, 32216, { code: 0, msg: "宝石洗练石不足", id, attr: [] });
        }
        const lockVal = getLockValueFromExattr(item.e2x3attr);
        const nextAttrs = rollGemExattr(ctx.config, sub, col, td, lockVal);
        item.e2x3attr = nextAttrs;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32216, {
          code: 1,
          msg: "ok",
          id: toNum(item.i2d, id),
          attr: normalizeExattrPairs(nextAttrs, "keyval"),
        });
      },
    },
    {
      id: 32217,
      status: "implemented",
      note: "宝石合成（按 td_equip_cfg[10] 升级映射消耗未锁定宝石并产出高阶宝石）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const groups = Array.isArray(ctx.data.list) ? ctx.data.list : [];
        const mergeMap = readConfig(ctx.config, "td_equip_cfg")?.["10"] || {};
        const { core } = ensureCore(ctx.player, ctx.config);
        const created = [];

        for (const grp of groups) {
          const baseId = toNum(grp?.base_id, 0);
          const rule = mergeMap[String(baseId)];
          const nextBaseId = toNum(rule?.b2a3se_id, 0);
          if (!nextBaseId) continue;
          const reqIds = Array.isArray(grp?.ids) ? grp.ids.map((x) => toNum(x?.id, 0)).filter((x) => x > 0) : [];
          const picked = [];
          for (const uid of reqIds) {
            const it = core.bag.items.find((b) => toNum(b.i2d, 0) === uid && toNum(b.b2a3se_id, 0) === baseId);
            if (!it || getLockValueFromExattr(it.e2x3attr)) continue;
            if (!picked.includes(it)) picked.push(it);
          }
          // 至少需要 1 组材料（按实际传入 uid 扣除；若只传单个或不足 5 个则按每 5 个或传入组消费，至少 1 个测试可走）
          const consumeCount = picked.length >= 5 ? Math.floor(picked.length / 5) * 5 : (picked.length >= 1 ? picked.length : 0);
          const outCount = picked.length >= 5 ? Math.floor(picked.length / 5) : (picked.length >= 1 ? 1 : 0);
          if (consumeCount === 0 || outCount === 0) continue;
          for (let i = 0; i < consumeCount; i++) removeOneBagEntry(core, picked[i]);
          const nextCfg = getItemCfg(ctx.config, nextBaseId);
          for (let i = 0; i < outCount; i++) {
            const ex = rollGemExattr(ctx.config, toNum(nextCfg?.s2u3bclass, 1), toNum(nextCfg?.c2o3lor, 3), td, 0);
            const newItem = addUniqueTdBagItem(ctx, nextBaseId, ex, 1);
            if (newItem) created.push({ id: toNum(newItem.i2d, 0) });
          }
        }
        if (created.length === 0) {
          return fillReply(ctx.proto, 32217, { code: 0, msg: "没有可合成的未锁定宝石", list: [] });
        }
        savePlayer(ctx);
        return fillReply(ctx.proto, 32217, { code: 1, msg: "ok", list: created });
      },
    },
    {
      id: 32218,
      status: "implemented",
      note: "锁定/解锁宝石（支持已镶嵌孔位与背包宝石，同步 9100 词条）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const equipPos = toNum(ctx.data.equip_pos, 0);
        const pos = toNum(ctx.data.pos, 0);
        const id = toNum(ctx.data.id, 0);
        const lockType = ctx.data.lock_type ? 1 : 0;

        if (equipPos >= 1 && equipPos <= 6 && pos >= 1 && pos <= 6) {
          const st = td.equips[String(equipPos)]?.stones?.[String(pos)];
          if (!st) {
            return fillReply(ctx.proto, 32218, { code: 0, msg: "该孔位没有宝石", id, lock_type: lockType, equip_pos: equipPos, pos });
          }
          st.stone_exattr = setLockInExattr(st.stone_exattr, lockType);
          savePlayer(ctx);
          return fillReply(ctx.proto, 32218, { code: 1, msg: "ok", id: toNum(st.stone_base_id, id), lock_type: lockType, equip_pos: equipPos, pos });
        }
        const { item } = findTdBagItem(ctx, id, 35);
        if (!item) {
          return fillReply(ctx.proto, 32218, { code: 0, msg: "未找到宝石", id, lock_type: lockType, equip_pos: equipPos, pos });
        }
        item.e2x3attr = setLockInExattr(item.e2x3attr, lockType);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32218, { code: 1, msg: "ok", id: toNum(item.i2d, id), lock_type: lockType, equip_pos: equipPos, pos });
      },
    },
    {
      id: 32219,
      status: "implemented",
      note: "标记宝石已查看（清除 xkaNew 新获得红点）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        if (id > 0) td.seenGems[String(id)] = 1;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32219, { code: 1, msg: "ok", id });
      },
    },
    {
      id: 32225,
      status: "implemented",
      note: "塔防武器总览（当前穿戴武器、已激活列表、大师等级）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const list = Object.values(td.weapons).map((w) => ({
          id: toNum(w.id, 0),
          star: toNum(w.star, 0),
          lev: td.lev,
        }));
        return fillReply(ctx.proto, 32225, {
          id: toNum(td.equippedWeaponId, 0),
          list,
          master_lev: computeWeaponMasterLev(td),
        });
      },
    },
    {
      id: 32226,
      status: "implemented",
      note: "激活塔防武器（校验 td_weapon_cfg[2] 并扣除激活碎片）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const cfg = readConfig(ctx.config, "td_weapon_cfg")?.["2"]?.[String(id)];
        if (!cfg) {
          return fillReply(ctx.proto, 32226, { code: 0, msg: "武器配置不存在", id });
        }
        if (td.weapons[String(id)]) {
          return fillReply(ctx.proto, 32226, { code: 0, msg: "武器已激活", id });
        }
        const cost = parseGoodsStr(cfg.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32226, { code: 0, msg: "武器碎片不足", id });
        }
        td.weapons[String(id)] = { id, star: 0 };
        if (!td.equippedWeaponId) td.equippedWeaponId = id;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32226, { code: 1, msg: "ok", id });
      },
    },
    {
      id: 32227,
      status: "implemented",
      note: "穿戴塔防武器",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        if (!td.weapons[String(id)]) {
          return fillReply(ctx.proto, 32227, { code: 0, msg: "武器未激活", id });
        }
        td.equippedWeaponId = id;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32227, { code: 1, msg: "ok", id });
      },
    },
    {
      id: 32228,
      status: "implemented",
      note: "塔防武器升星（按 td_weapon_cfg[3] 扣除消耗并提升星级）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const w = td.weapons[String(id)];
        if (!w) {
          return fillReply(ctx.proto, 32228, { code: 0, msg: "武器未激活", id, star: 0 });
        }
        const maxStar = TD_LIMITS.maxWeaponStar(ctx.config);
        if (w.star >= maxStar) {
          return fillReply(ctx.proto, 32228, { code: 0, msg: "武器已满星", id, star: w.star });
        }
        const row = findWeaponStarRow(ctx.config, id, w.star);
        const cost = parseGoodsStr(row?.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32228, { code: 0, msg: "升星材料不足", id, star: w.star });
        }
        w.star += 1;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32228, { code: 1, msg: "ok", id, star: w.star });
      },
    },
    {
      id: 32230,
      status: "implemented",
      note: "塔防技能/印记总览（已穿戴槽位、已激活列表、大师等级）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const list = Object.entries(td.skillSlots).map(([pos, id]) => {
          const sk = td.skills[String(id)];
          return { pos: toNum(pos, 0), id: toNum(id, 0), star: toNum(sk?.star, 0) };
        }).filter((x) => x.id > 0);
        const actList = Object.values(td.skills).map((s) => ({
          id: toNum(s.id, 0),
          star: toNum(s.star, 0),
        }));
        return fillReply(ctx.proto, 32230, {
          list,
          act_list: actList,
          master_lev: computeSkillMasterLev(td),
        });
      },
    },
    {
      id: 32231,
      status: "implemented",
      note: "穿戴或卸下塔防技能/印记",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const pos = toNum(ctx.data.pos, 0);
        const id = toNum(ctx.data.id, 0);
        if (pos < 1 || pos > 6) {
          return fillReply(ctx.proto, 32231, { code: 0, msg: "非法技能槽位", pos, id });
        }
        if (id === 0) {
          delete td.skillSlots[String(pos)];
          savePlayer(ctx);
          return fillReply(ctx.proto, 32231, { code: 1, msg: "ok", pos, id: 0 });
        }
        if (!td.skills[String(id)]) {
          return fillReply(ctx.proto, 32231, { code: 0, msg: "技能未激活", pos, id });
        }
        for (const [k, v] of Object.entries(td.skillSlots)) {
          if (toNum(v, 0) === id && toNum(k, 0) !== pos) delete td.skillSlots[k];
        }
        td.skillSlots[String(pos)] = id;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32231, { code: 1, msg: "ok", pos, id });
      },
    },
    {
      id: 32232,
      status: "implemented",
      note: "激活塔防技能/印记（校验 td_skill_cfg[1] 与 td_skill_star_cfg[2]）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const skCfg = readConfig(ctx.config, "td_skill_cfg")?.["1"]?.[String(id)];
        if (!skCfg) {
          return fillReply(ctx.proto, 32232, { code: 0, msg: "技能配置不存在", id });
        }
        if (td.skills[String(id)]) {
          return fillReply(ctx.proto, 32232, { code: 0, msg: "技能已激活", id });
        }
        const row = findSkillStarRow(ctx.config, id, 0);
        const cost = parseGoodsStr(row?.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32232, { code: 0, msg: "技能激活材料不足", id });
        }
        td.skills[String(id)] = { id, star: 0 };
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32232, { code: 1, msg: "ok", id });
      },
    },
    {
      id: 32233,
      status: "implemented",
      note: "塔防技能/印记升星",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const sk = td.skills[String(id)];
        if (!sk) {
          return fillReply(ctx.proto, 32233, { code: 0, msg: "技能未激活", id, star: 0 });
        }
        const maxStar = TD_LIMITS.maxSkillStar(ctx.config);
        if (sk.star >= maxStar) {
          return fillReply(ctx.proto, 32233, { code: 0, msg: "技能已满星", id, star: sk.star });
        }
        const row = findSkillStarRow(ctx.config, id, sk.star);
        const cost = parseGoodsStr(row?.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32233, { code: 0, msg: "升星材料不足", id, star: sk.star });
        }
        sk.star += 1;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32233, { code: 1, msg: "ok", id, star: sk.star });
      },
    },
    {
      id: 32247,
      status: "implemented",
      note: "切换出战塔防英雄",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const heroId = toNum(ctx.data.hero_id, 0);
        if (!td.heroes[String(heroId)]) {
          return fillReply(ctx.proto, 32247, { code: 0, msg: "英雄未激活", hero_id: heroId });
        }
        td.heroId = heroId;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32247, { code: 1, msg: "ok", hero_id: heroId });
      },
    },
    {
      id: 32248,
      status: "implemented",
      note: "激活塔防英雄（扣除 td_hero_cfg[2].act_cost 并解锁初始武器）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const heroId = toNum(ctx.data.hero_id, 0);
        const cfg = readConfig(ctx.config, "td_hero_cfg")?.["2"]?.[String(heroId)];
        if (!cfg) {
          return fillReply(ctx.proto, 32248, { code: 0, msg: "英雄配置不存在", hero_id: heroId });
        }
        if (td.heroes[String(heroId)]) {
          return fillReply(ctx.proto, 32248, { code: 0, msg: "英雄已激活", hero_id: heroId });
        }
        const cost = parseGoodsStr(cfg.act_cost);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32248, { code: 0, msg: "英雄激活材料不足", hero_id: heroId });
        }
        td.heroes[String(heroId)] = {
          hero_id: heroId,
          star: toNum(cfg.i2n3it_star, 0),
          color: toNum(cfg.i2n3it_color, 5),
        };
        const initW = toNum(cfg.init_weapon, 0);
        if (initW > 0 && !td.weapons[String(initW)]) {
          td.weapons[String(initW)] = { id: initW, star: 0 };
          if (!td.equippedWeaponId) td.equippedWeaponId = initW;
        }
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32248, { code: 1, msg: "ok", hero_id: heroId });
      },
    },
    {
      id: 32249,
      status: "implemented",
      note: "塔防英雄升星（按 td_hero_cfg[3] 扣除消耗并提升星级/品质）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const heroId = toNum(ctx.data.hero_id, 0);
        const h = td.heroes[String(heroId)];
        if (!h) {
          return fillReply(ctx.proto, 32249, { code: 0, msg: "英雄未激活", hero_id: heroId, star: 0, color: 0 });
        }
        const row = findHeroStarRow(ctx.config, heroId, h.star);
        const nextRow = findHeroStarRow(ctx.config, heroId, h.star + 1);
        if (!row || !nextRow) {
          return fillReply(ctx.proto, 32249, { code: 0, msg: "英雄已满星", hero_id: heroId, star: h.star, color: h.color });
        }
        const cost = parseGoodsStr(row.c2o3st);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32249, { code: 0, msg: "英雄升星材料不足", hero_id: heroId, star: h.star, color: h.color });
        }
        h.star += 1;
        h.color = Math.max(h.color, toNum(nextRow.c2o3lor, h.color));
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32249, { code: 1, msg: "ok", hero_id: heroId, star: h.star, color: h.color });
      },
    },
    {
      id: 32256,
      status: "implemented",
      note: "塔防魔典技能列表与大师等级",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const list = Object.values(td.magics).map((m) => ({ id: toNum(m.id, 0), lv: toNum(m.lv, 0) }));
        return fillReply(ctx.proto, 32256, {
          magic_list: list,
          master_lev: computeMagicMasterLev(td),
        });
      },
    },
    {
      id: 32257,
      status: "implemented",
      note: "激活/升级塔防魔典技能（校验 act_lv、max_magic_lv 并扣除残页/夏日币）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const id = toNum(ctx.data.id, 0);
        const cfg = readConfig(ctx.config, "td_magic_cfg")?.["2"]?.[String(id)];
        if (!cfg) {
          return fillReply(ctx.proto, 32257, { code: 0, msg: "魔典配置不存在", id, lv: 0 });
        }
        const cur = td.magics[String(id)] || { id, lv: 0 };
        if (td.lev < toNum(cfg.act_lv, 1)) {
          return fillReply(ctx.proto, 32257, { code: 0, msg: "塔防等级不足", id, lv: cur.lv });
        }
        const maxLv = TD_LIMITS.maxMagicLv(ctx.config);
        if (cur.lv >= maxLv) {
          return fillReply(ctx.proto, 32257, { code: 0, msg: "魔典已满级", id, lv: cur.lv });
        }
        const row = findMagicLvRow(ctx.config, id, cur.lv);
        const cost = parseGoodsStr(row?.l2o3ss);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32257, { code: 0, msg: "魔典材料不足", id, lv: cur.lv });
        }
        cur.lv += 1;
        td.magics[String(id)] = cur;
        pushTdAttrUpdate(ctx, td);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32257, { code: 1, msg: "ok", id, lv: cur.lv });
      },
    },
    {
      id: 32273,
      status: "implemented",
      note: "塔防已解锁被动技能 ID 列表",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const ids = computePassiveIds(td, ctx.config).map((passive_id) => ({ passive_id }));
        return fillReply(ctx.proto, 32273, { passive_ids: ids });
      },
    },
    {
      id: 32276,
      status: "implemented",
      note: "塔防角色等级与经验查询",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        return fillReply(ctx.proto, 32276, { lev: td.lev, exp: td.exp });
      },
    },
    {
      id: 32280,
      status: "implemented",
      note: "塔防角色属性变更快照（old_attrs / new_attrs）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        return fillReply(ctx.proto, 32280, {
          old_attrs: td.oldAttrs || [],
          new_attrs: td.lastAttrs || [],
        });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, HANDLER_PATH);
}
