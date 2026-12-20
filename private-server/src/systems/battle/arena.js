// 竞技场（a4r5ena_guard_cfg）：
//   21600 列表(读)、21601 挑战(写，推 21602 战况 + 21609 结算)、21603 刷新对手(写)、
//   21606 战报(读)、21610 跳过战斗开关(写)。
// 状态在 player.state.battle.arena；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  configIndex,
  ensureArena,
  refreshArenaEnemies,
  nextResetSec,
  persist,
} from "./common.js";

const PATH = "systems/battle/arena.js";

function fullLog(entry) {
  return {
    r2e3sult: i8(entry.result),
    a2t3k_id: i64(entry.atkId),
    a2t3k_server_id: i16(entry.atkServerId ?? 1),
    a2t3k_name: String(entry.atkName ?? ""),
    a2t3k_lev: i16(entry.atkLev ?? 1),
    a2t3k_rank: i16(entry.atkRank ?? 0),
    a2t3k_point: i16(entry.atkPoint ?? 0),
    a2t3k_point_change: i16(entry.atkPointChange ?? 0),
    a2t3k_show: [],
    a2t3k_officer: i8(entry.atkOfficer ?? 0),
    d2e3f_is_robot: i8(entry.defIsRobot ?? 1),
    d2e3f_id: i64(entry.defId),
    d2e3f_server_id: i16(entry.defServerId ?? 1),
    d2e3f_name: String(entry.defName ?? ""),
    d2e3f_lev: i16(entry.defLev ?? 1),
    d2e3f_rank: i16(entry.defRank ?? 0),
    d2e3f_point: i16(entry.defPoint ?? 0),
    d2e3f_point_change: i16(entry.defPointChange ?? 0),
    d2e3f_show: [],
    d2e3f_officer: i8(entry.defOfficer ?? 0),
    r2e3cord_id: i64(entry.recordId),
    s2e3c: num(entry.sec),
  };
}

export default {
  register(dispatch) {
    dispatch.register(21600, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      const free = Math.max(0, idx.arena.freeCount);
      const remaining = Math.max(0, free + Math.max(0, num(a.buyTimes)) - Math.max(0, num(a.dailyTimes)));
      return {
        p2o3int: i16(a.point),
        r2a3nk: i16(a.rank),
        e2n3emy_list: a.enemies,
        t2o3tal_count: i16(free + Math.max(0, num(a.buyTimes))),
        w2i3n: i16(a.totalWin),
        e2n3d_sec: num(nextResetSec(ctx.serverNow)),
        a2w3ards: [],
        f2r3ee_count: i8(remaining),
        l2o3g_read_st: 0,
        i2s3_skip: a.isSkip ? 1 : 0,
        b2u3y_times: i16(a.buyTimes),
        t2o3tal_times: i16(a.totalTimes),
        m2y3_fc: Math.max(0, num(ctx.player.level, 1) * 1000),
        d2a3ily_times: i16(a.dailyTimes),
        d2a3ily_win: i16(a.dailyWin),
        d2a3n: 0,
        m2a3x_dan: 0,
        d2a3n_reward: [],
        history_count: num(a.history.length),
      };
    }, { status: "implemented", path: PATH, note: "竞技场列表/积分/对手读" });

    dispatch.register(21601, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      const want = num(ctx.data.i2n3dex);
      const enemy = a.enemies.find((e) => num(e.i2n3dex) === want) || a.enemies[want];
      if (!enemy) {
        return { c2o3de: 0, m2s3g: "对手不存在" };
      }
      const limit = Math.max(0, idx.arena.freeCount) + Math.max(0, num(a.buyTimes));
      if (num(a.dailyTimes) >= limit) {
        return { c2o3de: 0, m2s3g: "挑战次数不足" };
      }
      const oldPoint = num(a.point);
      const oldRank = num(a.rank);
      const delta = Math.min(idx.arena.pointMax, Math.max(idx.arena.pointMin, 10 + num(ctx.player.level, 1)));
      const win = 1; // 本地确定性简化：直接判定胜利
      a.dailyTimes = num(a.dailyTimes) + 1;
      a.totalTimes = num(a.totalTimes) + 1;
      if (win) {
        a.dailyWin = num(a.dailyWin) + 1;
        a.totalWin = num(a.totalWin) + 1;
        a.point = Math.max(0, oldPoint + delta);
        a.rank = Math.max(1, oldRank - 1);
      }
      const recordId = (num(ctx.player.id) * 100023 + num(a.totalTimes)) % 4294967296;
      const sec = num(ctx.serverNow);
      a.history.push({
        result: win ? 1 : 0,
        atkId: ctx.player.id,
        atkName: ctx.player.name,
        atkLev: ctx.player.level,
        atkRank: oldRank,
        atkPoint: oldPoint,
        atkPointChange: win ? delta : -delta,
        defIsRobot: enemy.i2s3_robot,
        defId: enemy.i2d,
        defName: enemy.n2a3me,
        defLev: enemy.l2e3v,
        defRank: oldRank,
        defPoint: enemy.p2o3int,
        defPointChange: win ? -delta : delta,
        recordId,
        sec,
      });
      if (a.history.length > 100) a.history = a.history.slice(-100);
      // 先推战况，再推结算；客户端 21609 后会重新请求 21600。
      ctx.send(21602, {
        i2n3dex: i8(want),
        i2s3_win: win ? 1 : 0,
        a2t3k_id: i64(ctx.player.id),
        a2t3k_server_id: 1,
        a2t3k_name: String(ctx.player.name ?? ""),
        a2t3k_point: i16(oldPoint),
        a2t3k_point_change: i16(win ? delta : -delta),
        a2t3k_show: [],
        d2e3f_id: enemy.i2d,
        d2e3f_server_id: i16(enemy.s2e3rver_id ?? 1),
        d2e3f_name: String(enemy.n2a3me ?? ""),
        d2e3f_point: i16(enemy.p2o3int ?? 0),
        d2e3f_point_change: i16(win ? -delta : delta),
        d2e3f_show: [],
      });
      ctx.send(21609, {
        r2e3sult: win ? 1 : 0,
        r2e3ward: win ? [{ b2a3se_id: 1, n2u3m: 10 }] : [],
        r2e3play_id: i64(recordId),
        b2a3ttle_type: 0,
        r2e3sult1: win ? 1 : 0,
        r2o3und_end: 1,
        r2o3und_max: 15,
        o2b3jects: [],
        p2_3stat: [],
      });
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }, { status: "implemented", path: PATH, note: "竞技场挑战，写积分/名次/次数/战报并推 21602+21609" });

    dispatch.register(21603, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      refreshArenaEnemies(ctx.player, idx, a);
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok" };
    }, { status: "implemented", path: PATH, note: "刷新竞技场对手，写 refreshCount/enemies" });

    dispatch.register(21606, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      const limit = Math.max(1, idx.arena.logNum || 10);
      const list = a.history.slice(-limit).reverse().map(fullLog);
      return { l2o3g_list: list };
    }, { status: "implemented", path: PATH, note: "竞技场战报读" });

    dispatch.register(21610, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      a.isSkip = ctx.data.i2s3_skip ? 1 : 0;
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", i2s3_skip: a.isSkip };
    }, { status: "implemented", path: PATH, note: "竞技场跳过战斗开关写" });
  },
};
