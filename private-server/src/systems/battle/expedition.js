// 守卫战 / 波次远征（g4u5ard_jz_cfg）：每关 max_wave 波，逐波推进。
//   16900 状态(读)、16902 开始关卡(写)、16904 选择 buff(写)、
//   16905 挑战本波(写，推 16903 结算)、16906 刷新 buff(写)。
// 状态在 player.state.battle.expedition；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  configIndex,
  ensureExpedition,
  pickBuffs,
  persist,
} from "./common.js";
import { grantItems } from "../ext-helpers.js";
import { simulateBattle, build30001Packet } from "./engine.js";

const PATH = "systems/battle/expedition.js";

function waveRowFc(config, guard, wave) {
  try {
    const tbl = config && typeof config.get === "function" ? config.get("g4u5ard_jz_cfg") : null;
    const s2 = tbl && tbl["2"];
    if (s2) {
      for (const row of Object.values(s2)) {
        if (row && num(row.g2u3ard_id) === num(guard) && num(row.w2a3ve) === num(wave)) {
          return { fc: Math.max(100, num(row.f2c, 1000)), monId: num(row.m2o3n_id, 0) };
        }
      }
    }
  } catch { /* ignore */ }
  return { fc: Math.max(1000, guard * wave * 500), monId: 0 };
}

function buffList(ids) {
  return (Array.isArray(ids) ? ids : []).map((id) => ({ b2u3ff_id: i16(id) }));
}

function pushExpeditionSettle(ctx, st, sim) {
  ctx.send(30001, build30001Packet(sim, { battleType: sim.battleType }));
  ctx.send(16903, {
    g2u3ard: i16(st.guard),
    w2a3ve: i16(st.wave),
    r2e3fresh_buff: buffList(st.refreshBuff),
    h2e3ro_status: [],
    r2e3sult: sim.resultCode,
    r2e3ward: sim.win ? [{ b2a3se_id: 1, n2u3m: 10 }] : [],
    r2e3play_id: i64(sim.playId),
    b2a3ttle_type: sim.battleType,
    r2e3sult1: sim.resultCode,
    r2o3und_end: sim.roundEnd,
    r2o3und_max: sim.roundMax,
    o2b3jects: sim.o2b3jects,
    p2_3stat: sim.p2_3stat,
  });
}

export default {
  register(dispatch) {
    dispatch.register(16900, (ctx) => {
      const idx = configIndex(ctx.config);
      const st = ensureExpedition(ctx.player, idx);
      return {
        g2u3ard_id: i16(st.guard),
        w2a3ve: i16(st.wave),
        m2a3x_guard: i16(idx.expedition.maxGuard),
        m2a3x_wave: i16(idx.expedition.maxWave),
        e2n3d_reward: [],
        f2i3rst_reward: [],
        w2a3ve_reward: [],
        r2e3fresh_buff: buffList(st.refreshBuff),
        s2e3lect_buff: buffList(st.selectBuff),
        h2e3ro_status: [],
      };
    }, { status: "implemented", path: PATH, note: "守卫战波次状态读" });

    dispatch.register(16902, (ctx) => {
      const idx = configIndex(ctx.config);
      const st = ensureExpedition(ctx.player, idx);
      const guard = num(ctx.data.g2u3ard);
      if (guard < 1 || guard > idx.expedition.maxGuard) {
        return { c2o3de: 0, m2s3g: "关卡不存在" };
      }
      st.guard = guard;
      st.wave = 1;
      st.selectBuff = [];
      st.refreshTick = num(st.refreshTick) + 1;
      st.refreshBuff = pickBuffs(idx, num(st.guard) * 17 + num(st.refreshTick));
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }, { status: "implemented", path: PATH, note: "开始守卫战关卡，写 guard/wave/refreshBuff" });

    dispatch.register(16904, (ctx) => {
      const idx = configIndex(ctx.config);
      const st = ensureExpedition(ctx.player, idx);
      const buff = num(ctx.data.b2u3ff_id);
      const pool = idx.expedition.buffs;
      if (pool.length > 0 && !pool.includes(buff)) {
        return { c2o3de: 0, m2s3g: "buff 不存在", b2u3ff_id: i16(buff) };
      }
      if (!st.refreshBuff.includes(buff)) {
        return { c2o3de: 0, m2s3g: "buff 不在本次备选", b2u3ff_id: i16(buff) };
      }
      if (!st.selectBuff.includes(buff)) {
        if (st.selectBuff.length >= 3) {
          return { c2o3de: 0, m2s3g: "已选择足够多 buff", b2u3ff_id: i16(buff) };
        }
        st.selectBuff.push(buff);
      }
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", b2u3ff_id: i16(buff) };
    }, { status: "implemented", path: PATH, note: "选择守卫战 buff，写 selectBuff" });

    dispatch.register(16905, (ctx) => {
      const idx = configIndex(ctx.config);
      const st = ensureExpedition(ctx.player, idx);
      const guard = num(ctx.data.g2u3ard);
      const wave = num(ctx.data.w2a3ve);
      if (guard !== num(st.guard) || wave !== num(st.wave)) {
        return { c2o3de: 0, m2s3g: "波次已变化", g2u3ard: i16(st.guard), w2a3ve: i16(st.wave) };
      }
      const waveInfo = waveRowFc(ctx.config, guard, wave);
      const atkBonusPct = (Array.isArray(st.selectBuff) ? st.selectBuff.length : 0) * 10;
      const playId = (num(ctx.player.id) * 100029 + (num(ctx.serverNow) % 1000003) + wave) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc: waveInfo.fc,
        monId: waveInfo.monId,
        enemyName: `守卫波次${guard}-${wave}`,
        atkBonusPct,
        playId,
        battleType: 7, // bc1eBzZdTp.Guard3J2z
        lineupType: 8, // bc1eBzTp.Guard3J2z1
      });
      if (sim.win) {
        grantItems(ctx, [{ id: 1, num: 10 }]);
        if (wave < idx.expedition.maxWave) {
          st.wave = wave + 1;
        } else if (st.guard < idx.expedition.maxGuard) {
          st.guard += 1;
          st.wave = 1;
          st.selectBuff = [];
          st.refreshTick = num(st.refreshTick) + 1;
          st.refreshBuff = pickBuffs(idx, num(st.guard) * 31 + num(st.refreshTick));
        }
      }
      pushExpeditionSettle(ctx, st, sim);
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: sim.win ? "ok" : "战斗失败",
        g2u3ard: i16(st.guard),
        w2a3ve: i16(st.wave),
      };
    }, { status: "implemented", path: PATH, note: "挑战守卫战波次：接入回合制战斗引擎与 buff 攻击加成，推 16903" });

    dispatch.register(16906, (ctx) => {
      const idx = configIndex(ctx.config);
      const st = ensureExpedition(ctx.player, idx);
      const guard = num(ctx.data.g2u3ard);
      if (guard && guard !== num(st.guard)) {
        return { c2o3de: 0, m2s3g: "关卡不一致", g2u3ard: i16(st.guard), r2e3fresh_buff: buffList(st.refreshBuff) };
      }
      st.refreshTick = num(st.refreshTick) + 1;
      st.refreshBuff = pickBuffs(idx, num(st.guard) * 31 + num(st.wave) * 7 + num(st.refreshTick));
      st.selectBuff = [];
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        g2u3ard: i16(st.guard),
        r2e3fresh_buff: buffList(st.refreshBuff),
      };
    }, { status: "implemented", path: PATH, note: "刷新守卫战 buff，写 refreshBuff" });
  },
};
