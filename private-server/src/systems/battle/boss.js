// 活动 Boss（yy_byp_boss_cfg，新年 Boss）：
//   23660 状态/伤害奖励(读)、23661 攻击(写，累计伤害)、23690 伤害日志/任务(读)。
// 状态在 player.state.battle.boss.acts[act_id]；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  clamp,
  configIndex,
  ensureBoss,
  persist,
} from "./common.js";
import { fromInt64 } from "../core/state.js";
import { simulateBattle, build30001Packet } from "./engine.js";

const PATH = "systems/battle/boss.js";
const BOSS_BATTLE_TYPE = 59; // bc1eBzZdTp.newyearboss

function getBossCfg(config) {
  try {
    if (!config || typeof config.get !== "function") return undefined;
    return config.get("yy_sf_nian_cfg") || config.get("yy_byp_boss_cfg");
  } catch {
    return undefined;
  }
}

function bossMaxRounds(cfg) {
  const row = cfg && cfg[1] && cfg[1].b2a3ttle_round;
  return Math.max(1, Math.min(30, num(row && row.v2a3lue, 15)));
}

function bossBuffAtkPct(cfg) {
  // yy_byp_boss_cfg[4]["1"] b2a3se_attr["27"] = 万分比攻击加成（默认 +25%）
  const row = cfg && cfg[4] && cfg[4]["1"];
  const raw = row && row.b2a3se_attr && (row.b2a3se_attr["27"] ?? row.b2a3se_attr[27]);
  return Math.max(0, Math.round(num(raw, 0) / 100));
}

function estimatePlayerFc(player) {
  const coreFc = fromInt64(player?.state?.core?.f2c, 0);
  if (coreFc > 0) return coreFc;
  const heroes = Array.isArray(player?.state?.core?.heroes?.list) ? player.state.core.heroes.list.slice(0, 6) : [];
  const sum = heroes.reduce((s, h) => s + Math.max(0, fromInt64(h?.f2c, 0)), 0);
  if (sum > 0) return sum;
  return Math.max(1000, num(player?.level, 1) * 1500);
}

function openDay(player, nowSec) {
  const start = num(player.openTime, Math.floor(num(player.createdAt) / 1000));
  if (!start) return 1;
  return Math.max(1, Math.floor((num(nowSec) - start) / 86400) + 1);
}

function damageRewardList(ctx, idx, cfg, st, actId) {
  const day = openDay(ctx.player, ctx.serverNow);
  const table = cfg && cfg[5] && typeof cfg[5] === "object" ? cfg[5] : {};
  const claimedIds = ctx.player?.state?.activities?.coreC?.nyBoss?.[String(actId)]?.claimedIds || [];
  const claimedSet = new Set(Array.isArray(claimedIds) ? claimedIds.map((x) => num(x, 0)) : []);
  const out = [];
  for (const raw of Object.values(table)) {
    if (!raw || typeof raw !== "object") continue;
    const minDay = num(raw.min_open_day, 1);
    const maxDay = num(raw.max_open_day, 9999);
    if (day < minDay || day > maxDay) continue;
    const threshold = num(raw.hurt);
    const id = num(raw.i2d);
    out.push({
      id,
      hurt: i64(threshold),
      state: claimedSet.has(id) ? 2 : (st.todayHurt >= threshold ? 1 : 0),
    });
    if (out.length >= 20) break;
  }
  return out;
}

function buildBossView(player, config, nowSec, actIdReq) {
  const idx = configIndex(config);
  const cfg = getBossCfg(config);
  const actId = num(actIdReq) || idx.boss.defaultAct;
  const st = ensureBoss(player, actId, nowSec);
  const bossId = idx.boss.acts.get(actId) || idx.boss.defaultBoss;
  const reward = damageRewardList({ player, serverNow: nowSec }, idx, cfg, st, actId);
  return {
    act_id: actId,
    boss_list: [{ boss_id: num(bossId) }],
    max_today_hurt: i64(Math.max(st.maxToday, st.todayHurt)),
    max_history_hurt: i64(st.maxHistory),
    today_acc_hurt: i64(st.todayHurt),
    reward,
    wave: i8(st.wave),
  };
}

export default {
  register(dispatch, deps) {
    if (deps && deps.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("battle-boss-daily-reset", {
        onDay: ({ nowSec }) => {
          if (!deps.hub || typeof deps.hub.forEachOnline !== "function") return;
          const idx = configIndex(deps.config);
          deps.hub.forEachOnline((s) => {
            if (!s || !s.player) return;
            const view = buildBossView(s.player, deps.config, nowSec, idx.boss.defaultAct);
            try {
              if (deps.store && typeof deps.store.savePlayer === "function") deps.store.savePlayer(s.player);
            } catch { /* ignore */ }
            try { deps.hub.sendToPlayer(s.player.id, 23660, view); } catch { /* ignore */ }
          });
        },
      });
    }

    dispatch.register(23660, (ctx) => {
      return buildBossView(ctx.player, ctx.config, ctx.serverNow, ctx.data.act_id);
    }, { status: "implemented", path: PATH, note: "Boss 状态/伤害奖励读（含每日零点重置推送）" });

    dispatch.register(23661, (ctx) => {
      const idx = configIndex(ctx.config);
      const cfg = getBossCfg(ctx.config);
      const actId = num(ctx.data.act_id) || idx.boss.defaultAct;
      const bossId = num(ctx.data.boss_id) || idx.boss.acts.get(actId) || idx.boss.defaultBoss;
      const st = ensureBoss(ctx.player, actId, ctx.serverNow);
      const aidCount = Array.isArray(ctx.data.aid_list) ? Math.min(6, ctx.data.aid_list.length) : 0;
      const baseFc = estimatePlayerFc(ctx.player);
      const enemyFc = Math.max(2000, Math.round(baseFc * (1.2 + Math.min(20, num(st.wave, 0)) * 0.1)));
      const nowSec = num(ctx.serverNow, Math.floor(Date.now() / 1000));
      const playId = (num(ctx.player?.id, 1) * 100043 + (nowSec % 1000003) + num(st.attacks, 0) + 1) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc,
        monId: bossId,
        enemyName: `活动Boss${bossId}`,
        isBoss: true,
        atkBonusPct: bossBuffAtkPct(cfg) + aidCount * 5,
        maxRounds: bossMaxRounds(cfg),
        playId,
        battleType: BOSS_BATTLE_TYPE,
        lineupType: 98,
      });
      const hurt = Math.max(1, Math.round(num(sim.totalDamageDealt, 0)));
      st.todayHurt = num(st.todayHurt) + hurt;
      st.maxToday = Math.max(num(st.maxToday), st.todayHurt);
      st.maxHistory = Math.max(num(st.maxHistory), st.todayHurt);
      st.wave = Math.min(idx.boss.maxWave, num(st.wave) + 1);
      st.attacks = num(st.attacks) + 1;
      st.lastAttackSec = nowSec;
      st.lastBossId = bossId;
      st.lastHurt = hurt;
      st.lastReplayId = sim.playId;
      if (!Array.isArray(st.logs)) st.logs = [];
      st.logs.push({ name: "今日伤害", val: clamp(hurt, 0, 32767), sec: nowSec });
      if (st.logs.length > 10) st.logs = st.logs.slice(-10);
      persist(ctx);
      if (typeof ctx.send === "function") {
        ctx.send(30001, build30001Packet(sim, { battleType: BOSS_BATTLE_TYPE }));
        ctx.send(23667, {
          r2e3sult: sim.resultCode,
          r2e3ward: [],
          r2e3play_id: i64(sim.playId),
          b2a3ttle_type: BOSS_BATTLE_TYPE,
          r2e3sult1: sim.resultCode,
          r2o3und_end: sim.roundEnd,
          r2o3und_max: sim.roundMax,
          o2b3jects: sim.o2b3jects,
          p2_3stat: sim.p2_3stat,
        });
      }
      return { code: 1, msg: "ok", hurt: i64(st.todayHurt) };
    }, { status: "implemented", path: PATH, note: "挑战活动 Boss：接入回合制战斗引擎 simulateBattle，推 30001 + 23667 并写累计伤害/波次/日志/回放" });
    // 注：23690 为新春红包抽奖查询协议，交由 activities/act-core-c.js 注册，不再劫持
  },
};
