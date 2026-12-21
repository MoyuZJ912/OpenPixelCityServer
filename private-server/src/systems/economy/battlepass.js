// 战令/基金领奖 23101 与列表 23104。
// 共享状态走 battle/common.js 的 ensureBattlePassRoot：player.state.battlePass =
//   { version: 2, byType: { [t2y3pe]: { t2y3pe, s2c3hedule, i2s3_charge,
//       n2o3rmal, c2h3arge, e2n3d_time, s2u3b_type } } }
// 旧存档的单对象由 ensureBattlePassRoot 迁移。23100 由 battle/pass.js 读同一根对象。
import { getEconomy, safeInt, parseGoods, grantItems, isObject } from "./state.js";
import { ensureBattlePassRoot, configIndex, computeBattlePassSchedule } from "../battle/common.js";
import { ensureCore } from "../core/state.js";
import { captureBag, pushBagDiff, pushPlayerInfo, baseIdsOf } from "./recruit-common.js";

const PATH = "systems/economy/battlepass.js";
const DAY_SECONDS = 86400;

function tokenTypes(api) {
  return (api.tokenCfg() || {})["1"] || {};
}

function rewardRows(api, type) {
  const group = (api.tokenCfg() || {})["2"] || {};
  const rows = [];
  const flat = [];
  for (const [key, raw] of Object.entries(group)) {
    if (!isObject(raw)) continue;
    if (raw.i2d !== undefined) flat.push([key, raw]);
    else {
      for (const [k, v] of Object.entries(raw)) {
        if (isObject(v)) flat.push([k, v]);
      }
    }
  }
  for (const [key, raw] of flat) {
    if (safeInt(raw.t2y3pe, 0) !== safeInt(type, 0)) continue;
    const id = safeInt(raw.i2d ?? key, 0);
    if (id <= 0) continue;
    rows.push({
      id,
      schedule: safeInt(raw.s2c3hedule, 0),
      normal: parseGoods(raw.n2o3rmal_award),
      charge: parseGoods(raw.c2h3arge_award),
    });
  }
  rows.sort((a, b) => a.id - b.id);
  return rows;
}

function bucketFor(player, api, type) {
  const root = ensureBattlePassRoot(player);
  const key = String(safeInt(type, 0));
  const conf = tokenTypes(api)[key];
  let bucket = root.byType[key];
  if (!isObject(bucket)) {
    bucket = {
      t2y3pe: safeInt(type, 0),
      s2c3hedule: 0,
      i2s3_charge: 0,
      n2o3rmal: [],
      c2h3arge: [],
      e2n3d_time: 0,
      s2u3b_type: safeInt(conf && conf.s2u3b_type, 1) || 1,
      purchaseAt: 0,
    };
    root.byType[key] = bucket;
  }
  if (!Array.isArray(bucket.n2o3rmal)) bucket.n2o3rmal = [];
  if (!Array.isArray(bucket.c2h3arge)) bucket.c2h3arge = [];
  if (!Number.isFinite(Number(bucket.purchaseAt))) bucket.purchaseAt = 0;
  if (isObject(conf)) bucket.s2u3b_type = safeInt(conf.s2u3b_type, bucket.s2u3b_type || 1) || 1;
  return { bucket, conf };
}

function idList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const id = safeInt(item && typeof item === "object" ? item.i2d : item, 0);
    if (id > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * 计算/刷新进度 s2c3hedule：
 * - mapping 1 (301..305 成长基金): 角色等级 player.level
 * - mapping 2 (401/501 特惠/豪华基金): 购买后天数（1..配置天数）
 * - mapping 3 (601..605 名门/望族/世爵/君权/王统战令): 官职/领地等级 officer.level
 * - mapping 101/102 (101..108/201 地下城战令): 由 16802 的 advanceBattlePass 推进
 */
function refreshProgress(player, api, type, bucket, conf, nowMs, ctx) {
  if (!isObject(conf)) return safeInt(bucket.s2c3hedule, 0);
  const idx = configIndex(ctx && ctx.config);
  let progress = computeBattlePassSchedule(player, type, idx, nowMs, bucket.s2c3hedule);
  // 若测试环境未加载 t4o5ken_cfg 到 ctx.config，回退使用传入 conf
  if (!idx.token.types.has(safeInt(type, 0))) {
    const mapping = safeInt(conf.m2a3pping, 0);
    if (mapping === 1) progress = Math.max(1, safeInt(player.level, 1));
    else if (mapping === 2) {
      const purchaseAt = safeInt(bucket.purchaseAt, 0);
      if (purchaseAt > 0) {
        const elapsed = Math.floor(Number(nowMs) / 1000 - purchaseAt) + 1;
        const maxDay = Math.max(1, safeInt(conf.d2a3y, 30) || 30);
        progress = Math.max(0, Math.min(maxDay, elapsed));
      } else progress = 0;
    } else if (mapping === 3) {
      progress = Math.max(1, safeInt(player?.state?.economy?.officer?.level, 1));
    }
  }
  if (progress !== safeInt(bucket.s2c3hedule, 0)) {
    bucket.s2c3hedule = progress;
    if (ctx && typeof ctx.send === "function") {
      try {
        ctx.send(23103, {
          t2y3pe: safeInt(type, 0),
          s2u3b_type: safeInt(bucket.s2u3b_type, 1) || 1,
          s2c3hedule: progress,
        });
      } catch { /* ignore */ }
    }
  }
  return progress;
}

export function registerBattlePass(dispatch, api) {
  const reg = (id, fn, note) => dispatch.register(id, fn, { status: "implemented", path: PATH, note });

  // 23101 战令/基金领奖
  reg(23101, async (ctx) => {
    const { econ } = getEconomy(ctx.player, ctx.now);
    const type = safeInt(ctx.data.t2y3pe, 0);
    const fail = (msg) => ({
      c2o3de: 0, m2s3g: msg, t2y3pe: type, s2u3b_type: 0, n2o3rmal: [], c2h3arge: [],
    });
    const conf = tokenTypes(api)[String(type)];
    if (!isObject(conf)) return fail("战令不存在");
    const { bucket } = bucketFor(ctx.player, api, type);
    const progress = refreshProgress(ctx.player, api, type, bucket, conf, ctx.now, ctx);
    const rows = rewardRows(api, type);
    if (!rows.length) return fail("战令奖励不存在");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const normalIn = idList(ctx.data.n2o3rmal);
    const chargeIn = idList(ctx.data.c2h3arge);
    const claimedNormal = new Set(bucket.n2o3rmal.map((x) => safeInt(x && typeof x === "object" ? x.i2d : x, 0)));
    const claimedCharge = new Set(bucket.c2h3arge.map((x) => safeInt(x && typeof x === "object" ? x.i2d : x, 0)));
    const normalOut = [];
    const chargeOut = [];
    const affected = [];
    for (const row of rows) {
      if (normalIn.includes(row.id) || chargeIn.includes(row.id)) {
        affected.push(...baseIdsOf(row.normal), ...baseIdsOf(row.charge));
      }
    }
    const before = captureBag(ensureCore(ctx.player, ctx.config).core, affected);
    for (const id of normalIn) {
      if (claimedNormal.has(id)) continue;
      const row = byId.get(id);
      if (!row || progress < row.schedule) continue;
      grantItems(econ, row.normal);
      bucket.n2o3rmal.push(id);
      claimedNormal.add(id);
      normalOut.push(id);
    }
    const paid = safeInt(bucket.i2s3_charge, 0) > 0;
    if (paid) {
      for (const id of chargeIn) {
        if (claimedCharge.has(id)) continue;
        const row = byId.get(id);
        if (!row || progress < row.schedule) continue;
        grantItems(econ, row.charge);
        bucket.c2h3arge.push(id);
        claimedCharge.add(id);
        chargeOut.push(id);
      }
    }
    ctx.store.savePlayer(ctx.player);
    if (normalOut.length || chargeOut.length) {
      pushPlayerInfo(ctx);
      if (affected.length) pushBagDiff(ctx, before, affected);
    }
    return {
      c2o3de: 1,
      m2s3g: "ok",
      t2y3pe: type,
      s2u3b_type: safeInt(bucket.s2u3b_type, 1) || 1,
      n2o3rmal: normalOut.map((id) => ({ i2d: id })),
      c2h3arge: chargeOut.map((id) => ({ i2d: id })),
    };
  }, "战令/基金领奖：按 t2y3pe 分桶，校验等级/天数进度与付费锁定，幂等入包");

  // 23104 战令/基金列表
  reg(23104, async (ctx) => {
    const requested = Array.isArray(ctx.data.l2i3st) && ctx.data.l2i3st.length
      ? ctx.data.l2i3st
      : [];
    const types = [];
    for (const entry of requested) {
      const t = safeInt(entry && entry.t2y3pe, 0);
      if (t > 0 && !types.includes(t)) types.push(t);
    }
    const list = [];
    for (const type of types) {
      const conf = tokenTypes(api)[String(type)];
      if (!isObject(conf)) {
        list.push({
          t2y3pe: type, s2c3hedule: 0, i2s3_charge: 0,
          n2o3rmal: [], c2h3arge: [], e2n3d_time: 0, s2u3b_type: 0,
        });
        continue;
      }
      const { bucket } = bucketFor(ctx.player, api, type);
      const progress = refreshProgress(ctx.player, api, type, bucket, conf, ctx.now, ctx);
      list.push({
        t2y3pe: type,
        s2c3hedule: safeInt(progress, 0),
        i2s3_charge: safeInt(bucket.i2s3_charge, 0) ? 1 : 0,
        n2o3rmal: bucket.n2o3rmal.map((x) => ({ i2d: safeInt(x && typeof x === "object" ? x.i2d : x, 0) })),
        c2h3arge: bucket.c2h3arge.map((x) => ({ i2d: safeInt(x && typeof x === "object" ? x.i2d : x, 0) })),
        e2n3d_time: safeInt(bucket.e2n3d_time, 0),
        s2u3b_type: safeInt(bucket.s2u3b_type, 1) || 1,
      });
    }
    if (types.length) ctx.store.savePlayer(ctx.player);
    return { c2o3de: 1, m2s3g: "ok", l2i3st: list };
  }, "战令/基金列表：按 t2y3pe 分桶、subtype 由配置推断、基金进度取等级/购买天数");
}
