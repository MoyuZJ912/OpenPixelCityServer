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

const PATH = "systems/battle/boss.js";

function getBossCfg(config) {
  try {
    return config && typeof config.get === "function" ? config.get("yy_byp_boss_cfg") : undefined;
  } catch {
    return undefined;
  }
}

function openDay(player, nowSec) {
  const start = num(player.openTime, Math.floor(num(player.createdAt) / 1000));
  if (!start) return 1;
  return Math.max(1, Math.floor((num(nowSec) - start) / 86400) + 1);
}

function damageRewardList(ctx, idx, cfg, st) {
  const day = openDay(ctx.player, ctx.serverNow);
  const table = cfg && cfg[5] && typeof cfg[5] === "object" ? cfg[5] : {};
  const out = [];
  for (const raw of Object.values(table)) {
    if (!raw || typeof raw !== "object") continue;
    const minDay = num(raw.min_open_day, 1);
    const maxDay = num(raw.max_open_day, 9999);
    if (day < minDay || day > maxDay) continue;
    const threshold = num(raw.hurt);
    out.push({
      id: num(raw.i2d),
      hurt: i64(threshold),
      state: st.todayHurt >= threshold ? 1 : 0,
    });
    if (out.length >= 20) break;
  }
  return out;
}

export default {
  register(dispatch) {
    dispatch.register(23660, (ctx) => {
      const idx = configIndex(ctx.config);
      const cfg = getBossCfg(ctx.config);
      const actId = num(ctx.data.act_id) || idx.boss.defaultAct;
      const st = ensureBoss(ctx.player, actId, ctx.serverNow);
      const bossId = idx.boss.acts.get(actId) || idx.boss.defaultBoss;
      const reward = damageRewardList(ctx, idx, cfg, st);
      return {
        act_id: actId,
        boss_list: [{ boss_id: num(bossId) }],
        max_today_hurt: i64(Math.max(st.maxToday, st.todayHurt)),
        max_history_hurt: i64(st.maxHistory),
        today_acc_hurt: i64(st.todayHurt),
        reward,
        wave: i8(st.wave),
      };
    }, { status: "implemented", path: PATH, note: "Boss 状态/伤害奖励读" });

    dispatch.register(23661, (ctx) => {
      const idx = configIndex(ctx.config);
      const actId = num(ctx.data.act_id) || idx.boss.defaultAct;
      const bossId = num(ctx.data.boss_id) || idx.boss.acts.get(actId) || idx.boss.defaultBoss;
      const st = ensureBoss(ctx.player, actId, ctx.serverNow);
      const aidCount = Array.isArray(ctx.data.aid_list) ? Math.min(6, ctx.data.aid_list.length) : 0;
      const hurt = 1000 + Math.max(1, num(ctx.player.level, 1)) * 100 + aidCount * 50;
      st.todayHurt = num(st.todayHurt) + hurt;
      st.maxToday = Math.max(num(st.maxToday), st.todayHurt);
      st.maxHistory = Math.max(num(st.maxHistory), st.todayHurt);
      st.wave = Math.min(idx.boss.maxWave, num(st.wave) + 1);
      st.attacks = num(st.attacks) + 1;
      st.lastAttackSec = num(ctx.serverNow);
      st.lastBossId = bossId;
      persist(ctx);
      return { code: 1, msg: "ok", hurt: i64(st.todayHurt) };
    }, { status: "implemented", path: PATH, note: "挑战活动 Boss，写累计伤害/波次" });

    dispatch.register(23690, (ctx) => {
      const idx = configIndex(ctx.config);
      const actId = num(ctx.data.act_id) || idx.boss.defaultAct;
      const st = ensureBoss(ctx.player, actId, ctx.serverNow);
      const selfLog = st.todayHurt > 0
        ? [{ name: "今日伤害", val: i16(clamp(st.todayHurt, 0, 32767)), sec: num(st.lastAttackSec) || num(ctx.serverNow) }]
        : [];
      return {
        act_id: actId,
        self_log: selfLog,
        reward_notice: [],
        task_list: [],
      };
    }, { status: "partial", path: PATH, note: "Boss 自身伤害日志真实，任务列表本机为空" });
  },
};
