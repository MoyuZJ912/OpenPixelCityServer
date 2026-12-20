// 地下城 / 每日副本（d4a5ily_dungeon_cfg）：
//   16800 列表读、16802 开始战斗(写，推送 16803 结算)、16805 领取守关奖励(写)、
//   16806 通关战报(读，单机为空)、16807 领取每日奖励(写)、16824 扫荡(写)。
// 状态在 player.state.battle.dungeon[type]；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  configIndex,
  ensureDungeon,
  persist,
  nextGuardId,
  guardIndex,
  advanceBattlePass,
} from "./common.js";

const PATH = "systems/battle/dungeon.js";

function nextGuard(idx, type, current) {
  const ids = idx.daily.byType.get(type) || [];
  if (!ids.length) return 0;
  return nextGuardId(idx.daily.guards, ids, current) || (current && ids.includes(current) ? current : 0);
}

function settle(ctx, type, guard, skip) {
  const reward = [];
  const rec = configIndex(ctx.config).daily.guards.get(guard);
  if (rec && Array.isArray(rec.reward)) reward.push(...rec.reward);
  const playId = (num(ctx.player.id) * 100003 + (num(ctx.serverNow) % 1000003)) % 4294967296;
  ctx.send(16803, {
    d2u3n_id: type,
    g2u3ard: guard,
    r2e3sult: 1,
    r2e3ward: reward,
    r2e3play_id: i64(playId),
    b2a3ttle_type: 0,
    r2e3sult1: 1,
    r2o3und_end: 1,
    r2o3und_max: 15,
    o2b3jects: [],
    p2_3stat: [],
    is_battle_skip: skip ? 1 : 0,
  });
}

export default {
  register(dispatch) {
    dispatch.register(16800, (ctx) => {
      const idx = configIndex(ctx.config);
      const typeList = [101, 102, 103, 104].filter((t) => idx.daily.types.has(t) || idx.daily.byType.has(t));
      const types = typeList.length ? typeList : [101, 102, 103, 104];
      const list = types.map((type) => {
        const st = ensureDungeon(ctx.player, type, ctx.serverNow);
        return {
          d2u3n_id: i16(type),
          g2u3ard: num(st.guard),
          f2r3ee_mop_num: i8(st.freeMop),
          g2o3ld_mop_num: i8(st.goldMop),
          r2e3ward: st.reward.map((id) => ({ g2u3ard_id: num(id) })),
          b2a3ttle_times: i16(st.battleTimes),
          i2s3_daily: st.isDaily ? 1 : 0,
          d2a3ily_rate: i16(st.dailyRate),
          l2a3st_guard: num(st.lastGuard),
        };
      });
      return { p2a3ss_list: list };
    }, { status: "implemented", path: PATH, note: "地下城列表，真实状态" });

    dispatch.register(16802, (ctx) => {
      const idx = configIndex(ctx.config);
      const type = num(ctx.data.d2u3n_id);
      const st = ensureDungeon(ctx.player, type, ctx.serverNow);
      const ids = idx.daily.byType.get(type) || [];
      if (!ids.length) {
        return { c2o3de: 0, m2s3g: "副本未开放", d2u3n_id: i16(type), g2u3ard: num(ctx.data.g2u3ard), b2a3ttle_times: i16(st.battleTimes) };
      }
      let guard = num(ctx.data.g2u3ard);
      if (!ids.includes(guard)) guard = nextGuard(idx, type, st.guard);
      if (!guard || !idx.daily.guards.has(guard)) {
        return { c2o3de: 0, m2s3g: "关卡不存在", d2u3n_id: i16(type), g2u3ard: 0, b2a3ttle_times: i16(st.battleTimes) };
      }
      const curIdx = guardIndex(ids, st.guard);
      const tgtIdx = guardIndex(ids, guard);
      if (tgtIdx < 0) {
        return { c2o3de: 0, m2s3g: "关卡不存在", d2u3n_id: i16(type), g2u3ard: guard, b2a3ttle_times: i16(st.battleTimes) };
      }
      if (tgtIdx > curIdx + 1) {
        return { c2o3de: 0, m2s3g: "关卡未解锁", d2u3n_id: i16(type), g2u3ard: st.guard, b2a3ttle_times: i16(st.battleTimes) };
      }
      const skip = ctx.data.is_battle_skip ? 1 : 0;
      st.battleTimes = Math.min(32767, num(st.battleTimes) + 1);
      st.lastGuard = guard;
      if (tgtIdx > curIdx) st.guard = guard;
      // 战斗结果确定性简化：本地下城战斗直接胜利，推送 16803 结算。
      settle(ctx, type, guard, skip);
      advanceBattlePass(ctx.player, type, st.guard, idx);
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        d2u3n_id: i16(type),
        g2u3ard: st.guard,
        b2a3ttle_times: i16(st.battleTimes),
      };
    }, { status: "implemented", path: PATH, note: "开始地下城战斗，写 guard/battle_times 并推 16803" });

    dispatch.register(16805, (ctx) => {
      const idx = configIndex(ctx.config);
      const type = num(ctx.data.d2u3n_id);
      const guard = num(ctx.data.g2u3ard);
      const st = ensureDungeon(ctx.player, type, ctx.serverNow);
      const ids = idx.daily.byType.get(type) || [];
      const curIdx = guardIndex(ids, st.guard);
      const tgtIdx = guardIndex(ids, guard);
      if (!idx.daily.guards.has(guard) || tgtIdx < 0 || tgtIdx > curIdx) {
        return { c2o3de: 0, m2s3g: "关卡未通关", d2u3n_id: i16(type), g2u3ard: guard };
      }
      if (st.reward.includes(guard)) {
        return { c2o3de: 0, m2s3g: "奖励已领取", d2u3n_id: i16(type), g2u3ard: guard };
      }
      st.reward.push(guard);
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", d2u3n_id: i16(type), g2u3ard: guard };
    }, { status: "implemented", path: PATH, note: "领取地下城守关奖励，写 r2e3ward" });

    dispatch.register(16806, (ctx) => {
      // 本机单机没有其他玩家通关战报；数据结构完整、为空数组。
      return { p2o3s_list: [] };
    }, { status: "partial", path: PATH, note: "单机占位：返回空战报列表" });

    dispatch.register(16807, (ctx) => {
      const type = num(ctx.data.d2u3n_id);
      const st = ensureDungeon(ctx.player, type, ctx.serverNow);
      st.isDaily = 1;
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", d2u3n_id: i16(type) };
    }, { status: "implemented", path: PATH, note: "领取地下城每日奖励，写 i2s3_daily" });

    dispatch.register(16824, (ctx) => {
      const idx = configIndex(ctx.config);
      const type = num(ctx.data.d2u3n_id);
      const st = ensureDungeon(ctx.player, type, ctx.serverNow);
      const ids = idx.daily.byType.get(type) || [];
      if (!ids.length) {
        return { c2o3de: 0, m2s3g: "副本未开放", d2u3n_id: i16(type), f2r3ee_mop_num: i8(st.freeMop), g2o3ld_mop_num: i8(st.goldMop) };
      }
      let guard = num(ctx.data.g2u3ard);
      if (!ids.includes(guard)) guard = nextGuard(idx, type, st.guard);
      if (!guard) {
        return { c2o3de: 0, m2s3g: "关卡不存在", d2u3n_id: i16(type), f2r3ee_mop_num: i8(st.freeMop), g2o3ld_mop_num: i8(st.goldMop) };
      }
      const curIdx = guardIndex(ids, st.guard);
      const tgtIdx = guardIndex(ids, guard);
      if (tgtIdx < 0 || tgtIdx > curIdx + 1) {
        return { c2o3de: 0, m2s3g: "关卡未解锁", d2u3n_id: i16(type), f2r3ee_mop_num: i8(st.freeMop), g2o3ld_mop_num: i8(st.goldMop) };
      }
      const info = idx.daily.types.get(type);
      const totalFree = num(info?.free, 0);
      const totalGold = num(info?.gold, 0);
      let usedFree = num(st.freeMop, 0);
      let usedGold = num(st.goldMop, 0);
      if (totalFree > 0 || totalGold > 0) {
        if (usedFree < totalFree) usedFree += 1;
        else if (usedGold < totalGold) usedGold += 1;
        else {
          return { c2o3de: 0, m2s3g: "扫荡次数不足", d2u3n_id: i16(type), f2r3ee_mop_num: i8(usedFree), g2o3ld_mop_num: i8(usedGold) };
        }
      } else {
        // 地下城/爬塔 101-104 未配置扫荡次数，本地按不限次处理，仅记录已用次数。
        usedFree = Math.min(127, usedFree + 1);
      }
      st.freeMop = usedFree;
      st.goldMop = usedGold;
      st.lastGuard = guard;
      st.battleTimes = Math.min(32767, num(st.battleTimes) + 1);
      if (tgtIdx > curIdx) st.guard = guard;
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        d2u3n_id: i16(type),
        f2r3ee_mop_num: i8(usedFree),
        g2o3ld_mop_num: i8(usedGold),
      };
    }, { status: "implemented", path: PATH, note: "扫荡地下城/试炼，写扫荡次数与 guard" });
  },
};
