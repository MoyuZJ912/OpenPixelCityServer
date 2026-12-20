// Barrier (12570..12572), Dragon Soul (12601..12605), and Henshin Lottery (12711).
// Note: 12710 is intentionally NOT registered because index.71f58.js has an empty stub
// `bc1p12710s=function(){}` and no `bc1ZcNet(12710)` listener.
import {
  getGrowth,
  ensureCore,
  heroPower,
  toNum,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  nextRand,
  pushMsg,
  safeReply,
  registerHandlers,
} from "./growth-ext.js";

const PATH = "systems/core-ext/growth-ext-barrier.js";

function barrierCfg(config, idx) {
  return readConfig(config, "barrier_cfg")?.[String(idx)] || {};
}

function soulCfg(config, idx) {
  return readConfig(config, "d4r5agon_soul_cfg")?.[String(idx)] || {};
}

function henshinCfg(config, idx) {
  return readConfig(config, "h4e5nshin_lottery_cfg")?.[String(idx)] || {};
}

function ensureBarrier(player, config) {
  const st = getGrowth(player, "barrier", () => ({ list: {} }));
  if (!st.list || typeof st.list !== "object") st.list = {};
  const types = Object.keys(barrierCfg(config, 7)).map((k) => toNum(k, 0)).filter((x) => x > 0);
  const useTypes = types.length > 0 ? types : [1, 2, 3, 4, 5];
  for (const t of useTypes) {
    if (!st.list[String(t)]) st.list[String(t)] = { type: t, lv: 0, power: 0 };
  }
  return st;
}

function barrierMasterLv(st) {
  const rows = Object.values(st.list || {});
  if (rows.length === 0) return 0;
  return Math.min(...rows.map((r) => toNum(r.lv, 0)));
}

function barrierExpForItem(config, type, baseId) {
  for (const r of Object.values(barrierCfg(config, 6))) {
    if (r && toNum(r.b2a3se_id, 0) === baseId && (toNum(r.t2y3pe, 0) === type || toNum(r.t2y3pe, 0) === 0)) {
      return toNum(r.e2x3p, 0);
    }
  }
  for (const r of Object.values(barrierCfg(config, 8))) {
    if (r && toNum(r.b2a3se_id, 0) === baseId) return toNum(r.e2x3p, 0);
  }
  return 0;
}

function ensureSoul(player) {
  return getGrowth(player, "dragonSoul", () => ({
    stage: 0,
    level: 0,
    is_wake: 0,
    wake_exp: 0,
    wake_level: 0,
    master_stage: 0,
    master_level: 0,
    bless_level: 0,
    bless_stage: 0,
  }));
}

function topHeroes(core, config, limit = 5) {
  return [...(core?.heroes?.list || [])]
    .sort((a, b) => heroPower(b, config) - heroPower(a, config))
    .slice(0, limit);
}

function soulInfoView(player, config) {
  const st = ensureSoul(player);
  const { core } = ensureCore(player, config);
  const tops = topHeroes(core, config, 5);
  const top_list = tops.map((h, i) => ({ p2o3s: i + 1, h2e3ro_id: toNum(h.i2d, 0) }));
  const bless_star_list = tops.map((h) => ({ h2e3ro_id: toNum(h.i2d, 0), s2t3ar: toNum(h.s2t3ar, 1) }));
  return {
    s2t3age: toNum(st.stage, 0),
    l2e3vel: toNum(st.level, 0),
    t2o3p_list: top_list,
    i2s3_wake: toNum(st.is_wake, 0),
    w2a3ke_exp: toNum(st.wake_exp, 0),
    w2a3ke_level: toNum(st.wake_level, 0),
    m2a3ster_stage: toNum(st.master_stage, 0),
    m2a3ster_level: toNum(st.master_level, 0),
    b2l3ess_level: toNum(st.bless_level, 0),
    b2l3ess_stage: toNum(st.bless_stage, 0),
    b2l3ess_list: top_list,
    b2l3ess_star_list: bless_star_list,
  };
}

function ensureHenshin(player) {
  return getGrowth(player, "henshin", () => ({
    gold_times: 0,
    times: 0,
    pos: 1,
    rng: 11223344,
  }));
}

export function registerBarrierSoulExt(dispatch, { protocol }) {
  const defs = [
    // Barrier 12570..12572
    {
      id: 12570,
      status: "implemented",
      note: "英雄屏障总览",
      fn: (ctx) => {
        const st = ensureBarrier(ctx.player, ctx.config);
        const list = Object.values(st.list).sort((a, b) => a.type - b.type);
        return safeReply(protocol, 12570, { master_lv: barrierMasterLv(st), list });
      },
    },
    {
      id: 12571,
      status: "implemented",
      note: "屏障灌注晶核能量",
      fn: (ctx) => {
        const st = ensureBarrier(ctx.player, ctx.config);
        const type = toNum(ctx.data?.type, 0);
        const entry = st.list[String(type)];
        if (!entry) return safeReply(protocol, 12571, { code: 0, msg: "屏障类型无效", type, power: 0 });
        const items = Array.isArray(ctx.data?.item_list) ? ctx.data.item_list : [];
        if (items.length === 0) return safeReply(protocol, 12571, { code: 0, msg: "缺少材料", type, power: entry.power });
        let gainExp = 0;
        const costs = [];
        for (const it of items) {
          const baseId = toNum(it?.base_id, 0);
          const val = toNum(it?.val, 0);
          const unitExp = barrierExpForItem(ctx.config, type, baseId);
          if (unitExp <= 0 || val <= 0) return safeReply(protocol, 12571, { code: 0, msg: "材料无效", type, power: entry.power });
          gainExp += unitExp * val;
          costs.push({ id: baseId, num: val });
        }
        if (!spendItems(ctx, costs)) return safeReply(protocol, 12571, { code: 0, msg: "材料不足", type, power: entry.power });
        entry.power = toNum(entry.power, 0) + gainExp;
        savePlayer(ctx);
        return safeReply(protocol, 12571, { code: 1, msg: "ok", type, power: entry.power });
      },
    },
    {
      id: 12572,
      status: "implemented",
      note: "屏障升级（校验能量与大师等级上限）",
      fn: (ctx) => {
        const st = ensureBarrier(ctx.player, ctx.config);
        const type = toNum(ctx.data?.type, 0);
        const entry = st.list[String(type)];
        if (!entry) return safeReply(protocol, 12572, { code: 0, msg: "屏障类型无效", type, lv: 0 });
        const maxLv = toNum(barrierCfg(ctx.config, 1)?.["1"]?.v2a3l, 1000);
        if (entry.lv >= maxLv) return safeReply(protocol, 12572, { code: 0, msg: "已达最高等级", type, lv: entry.lv });
        const master = barrierMasterLv(st);
        const capRow = Object.values(barrierCfg(ctx.config, 5)).find(
          (r) => r && entry.lv >= toNum(r.s2t3art_lv, 0) && entry.lv <= toNum(r.e2n3d_lv, 1000),
        );
        if (capRow && master < toNum(capRow.l2i3mit, 0)) {
          return safeReply(protocol, 12572, { code: 0, msg: "需提升共鸣大师等级", type, lv: entry.lv });
        }
        const needPowerRow = Object.values(barrierCfg(ctx.config, 2)).find((r) => r && toNum(r.lv, -1) === entry.lv);
        const needPower = toNum(needPowerRow?.max_val, 50);
        if (toNum(entry.power, 0) < needPower) {
          return safeReply(protocol, 12572, { code: 0, msg: "屏障能量不足", type, lv: entry.lv });
        }
        const costRow = Object.values(barrierCfg(ctx.config, 3)).find((r) => r && toNum(r.lv, -1) === entry.lv);
        const costs = parseGoodsStr(costRow?.l2o3ss);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12572, { code: 0, msg: "升级消耗不足", type, lv: entry.lv });
        }
        entry.power = Math.max(0, entry.power - needPower);
        entry.lv += 1;
        savePlayer(ctx);
        return safeReply(protocol, 12572, { code: 1, msg: "ok", type, lv: entry.lv });
      },
    },

    // Dragon Soul 12601..12605
    {
      id: 12601,
      status: "implemented",
      note: "龙魂/共鸣圣殿信息",
      fn: (ctx) => safeReply(protocol, 12601, soulInfoView(ctx.player, ctx.config)),
    },
    {
      id: 12602,
      status: "implemented",
      note: "龙魂觉醒（返回 12602 并推送 12601）",
      fn: (ctx) => {
        const st = ensureSoul(ctx.player);
        if (st.is_wake) return safeReply(protocol, 12602, { c2o3de: 0, m2s3g: "已觉醒" });
        const costStr = soulCfg(ctx.config, 1)?.["4"]?.v2a3l;
        const costs = parseGoodsStr(costStr);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12602, { c2o3de: 0, m2s3g: "觉醒材料不足" });
        }
        st.is_wake = 1;
        savePlayer(ctx);
        pushMsg(ctx, protocol, 12601, soulInfoView(ctx.player, ctx.config));
        return safeReply(protocol, 12602, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12603,
      status: "implemented",
      note: "龙魂觉醒注能升级",
      fn: (ctx) => {
        const st = ensureSoul(ctx.player);
        const items = Array.isArray(ctx.data?.i2t3em) ? ctx.data.i2t3em : [];
        if (items.length === 0) {
          return safeReply(protocol, 12603, {
            c2o3de: 0, m2s3g: "缺少材料",
            o2l3d_wake_exp: st.wake_exp, o2l3d_wake_level: st.wake_level,
            n2e3w_wake_exp: st.wake_exp, n2e3w_wake_level: st.wake_level,
          });
        }
        const cfg4 = soulCfg(ctx.config, 4);
        let gainExp = 0;
        const costs = [];
        for (const it of items) {
          const id = toNum(it?.b2a3se_id, 0);
          const num = toNum(it?.n2u3m, 0);
          const row = cfg4[String(id)];
          if (!row || num <= 0) {
            return safeReply(protocol, 12603, {
              c2o3de: 0, m2s3g: "材料无效",
              o2l3d_wake_exp: st.wake_exp, o2l3d_wake_level: st.wake_level,
              n2e3w_wake_exp: st.wake_exp, n2e3w_wake_level: st.wake_level,
            });
          }
          gainExp += toNum(row.e2x3p, 1) * num;
          costs.push({ id, num });
        }
        if (!spendItems(ctx, costs)) {
          return safeReply(protocol, 12603, {
            c2o3de: 0, m2s3g: "材料不足",
            o2l3d_wake_exp: st.wake_exp, o2l3d_wake_level: st.wake_level,
            n2e3w_wake_exp: st.wake_exp, n2e3w_wake_level: st.wake_level,
          });
        }
        const oldExp = toNum(st.wake_exp, 0);
        const oldLv = toNum(st.wake_level, 0);
        st.wake_exp = oldExp + gainExp;
        const cfg3 = soulCfg(ctx.config, 3);
        while (st.wake_level < 300) {
          const row = cfg3[String(st.wake_level)];
          const need = toNum(row?.e2x3p, 0);
          if (need <= 0 || st.wake_exp < need) break;
          st.wake_exp -= need;
          st.wake_level += 1;
        }
        savePlayer(ctx);
        return safeReply(protocol, 12603, {
          c2o3de: 1,
          m2s3g: "ok",
          o2l3d_wake_exp: oldExp,
          o2l3d_wake_level: oldLv,
          n2e3w_wake_exp: st.wake_exp,
          n2e3w_wake_level: st.wake_level,
        });
      },
    },
    {
      id: 12604,
      status: "implemented",
      note: "龙魂进阶/大师升级",
      fn: (ctx) => {
        const st = ensureSoul(ctx.player);
        const cfg2 = soulCfg(ctx.config, 2);
        const nextRow = cfg2[String(toNum(st.master_stage, 0) + 1)];
        if (!nextRow) return safeReply(protocol, 12604, { c2o3de: 0, m2s3g: "已达最高阶" });
        const { core } = ensureCore(ctx.player, ctx.config);
        const tops = topHeroes(core, ctx.config, 5);
        const minHeroLv = tops.length > 0 ? Math.min(...tops.map((h) => toNum(h.l2e3vel, 1))) : 1;
        if (toNum(st.level, 0) + minHeroLv < toNum(nextRow.m2i3n_level, 0)) {
          return safeReply(protocol, 12604, { c2o3de: 0, m2s3g: `需达到${nextRow.m2i3n_level}级` });
        }
        st.master_stage = toNum(st.master_stage, 0) + 1;
        st.master_level = toNum(nextRow.m2i3n_level, st.master_level);
        st.stage = toNum(nextRow.s2t3age, st.stage);
        savePlayer(ctx);
        return safeReply(protocol, 12604, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 12605,
      status: "implemented",
      note: "龙魂祝福升阶",
      fn: (ctx) => {
        const st = ensureSoul(ctx.player);
        const nextStage = toNum(st.bless_stage, 0) + 1;
        const row = soulCfg(ctx.config, 5)?.[String(nextStage)];
        if (!row) return safeReply(protocol, 12605, { b2l3ess_stage: st.bless_stage, c2o3de: 0, m2s3g: "已达最高祝福阶" });
        const { core } = ensureCore(ctx.player, ctx.config);
        const totalStars = topHeroes(core, ctx.config, 5).reduce((s, h) => s + toNum(h.s2t3ar, 1), 0);
        if (totalStars < toNum(row.n2e3ed_star, 0)) {
          return safeReply(protocol, 12605, { b2l3ess_stage: st.bless_stage, c2o3de: 0, m2s3g: `星级不足(需${row.n2e3ed_star})` });
        }
        st.bless_stage = nextStage;
        st.bless_level = toNum(row.u2p3_level, st.bless_level);
        savePlayer(ctx);
        return safeReply(protocol, 12605, { b2l3ess_stage: st.bless_stage, c2o3de: 1, m2s3g: "ok" });
      },
    },

    // Henshin / Single Rider Lottery 12711
    {
      id: 12711,
      status: "partial",
      note: "变身唤灵抽奖（12710 初始化接口在当前客户端为空函数且无监听，UI 初始化需另行接入）",
      fn: (ctx) => {
        const st = ensureHenshin(ctx.player);
        const times = toNum(ctx.data?.t2i3mes, 1);
        if (times !== 1 && times !== 10) {
          return safeReply(protocol, 12711, {
            c2o3de: 0, m2s3g: "抽取次数无效",
            g2o3ld_times: st.gold_times, t2i3mes: st.times, p2o3s: st.pos, r2e3ward: [],
          });
        }
        const c1 = henshinCfg(ctx.config, 1);
        const lossStr = times === 10 ? c1?.m2o3re_loss?.v2a3l : c1?.l2o3ss?.v2a3l;
        const costs = parseGoodsStr(lossStr);
        if (costs.length > 0 && !spendItems(ctx, costs)) {
          return safeReply(protocol, 12711, {
            c2o3de: 0, m2s3g: "唤灵符不足",
            g2o3ld_times: st.gold_times, t2i3mes: st.times, p2o3s: st.pos, r2e3ward: [],
          });
        }
        const pool = Object.values(henshinCfg(ctx.config, 2)).filter((r) => r && toNum(r.i2t3em_id, 0) > 0);
        const rewards = [];
        let lastPos = st.pos;
        for (let i = 0; i < times; i++) {
          st.times = toNum(st.times, 0) + 1;
          let picked;
          if (st.times % 50 === 0) picked = pool.find((r) => toNum(r.l2e3v, 0) === 2) || pool[0];
          else if (st.times % 10 === 0) picked = pool.find((r) => toNum(r.l2e3v, 0) === 1) || pool[0];
          else picked = pool[Math.floor(nextRand(st) * pool.length)];
          if (!picked) continue;
          lastPos = toNum(picked.p2o3s, 1);
          rewards.push({ i2t3em_bid: toNum(picked.i2t3em_id, 0), n2u3m: Math.max(1, toNum(picked.i2t3em_num, 1)) });
        }
        st.pos = lastPos;
        if (rewards.length > 0) grantItems(ctx, rewards.map((r) => ({ id: r.i2t3em_bid, num: r.n2u3m })));
        savePlayer(ctx);
        return safeReply(protocol, 12711, {
          c2o3de: 1,
          m2s3g: "ok",
          g2o3ld_times: st.gold_times,
          t2i3mes: st.times,
          p2o3s: st.pos,
          r2e3ward: rewards,
        });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, PATH);
}
