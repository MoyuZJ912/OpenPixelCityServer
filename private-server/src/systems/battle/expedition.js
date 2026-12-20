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

const PATH = "systems/battle/expedition.js";

function buffList(ids) {
  return (Array.isArray(ids) ? ids : []).map((id) => ({ b2u3ff_id: i16(id) }));
}

function pushExpeditionSettle(ctx, st) {
  const playId = (num(ctx.player.id) * 100029 + (num(ctx.serverNow) % 1000003)) % 4294967296;
  ctx.send(16903, {
    g2u3ard: i16(st.guard),
    w2a3ve: i16(st.wave),
    r2e3refresh_buff: buffList(st.refreshBuff),
    h2e3ro_status: [],
    r2e3sult: 1,
    r2e3ward: [{ b2a3se_id: 1, n2u3m: 10 }],
    r2e3play_id: i64(playId),
    b2a3ttle_type: 0,
    r2e3sult1: 1,
    r2o3und_end: 1,
    r2o3und_max: 15,
    o2b3jects: [],
    p2_3stat: [],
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
      // 确定性简化：本波直接胜利并推进。
      if (wave < idx.expedition.maxWave) {
        st.wave = wave + 1;
      } else if (st.guard < idx.expedition.maxGuard) {
        st.guard += 1;
        st.wave = 1;
        st.selectBuff = [];
        st.refreshTick = num(st.refreshTick) + 1;
        st.refreshBuff = pickBuffs(idx, num(st.guard) * 31 + num(st.refreshTick));
      }
      pushExpeditionSettle(ctx, st);
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        g2u3ard: i16(st.guard),
        w2a3ve: i16(st.wave),
      };
    }, { status: "implemented", path: PATH, note: "挑战守卫战波次，写 guard/wave 并推 16903" });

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
