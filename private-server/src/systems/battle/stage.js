// 征战关卡（t4e5am_tower_cfg）：
//   15900 关卡列表(读)、15901 开始战斗(写，推 15902 结算)、15903 领取章节奖励(写)、
//   15904 通关阵容(读，单机为空)、15905 领取每日星级奖励(写)。
// 状态在 player.state.battle.stage；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  configIndex,
  ensureStage,
  persist,
} from "./common.js";

const PATH = "systems/battle/stage.js";

function pushStageSettle(ctx, guard, reward) {
  const player = ctx.player;
  const playId = (num(player.id) * 100021 + (num(ctx.serverNow) % 1000003)) % 4294967296;
  ctx.send(15902, {
    g2u3ard: num(guard),
    r2e3sult: 1,
    r2e3ward: reward,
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
    dispatch.register(15900, (ctx) => {
      const idx = configIndex(ctx.config);
      const s = ensureStage(ctx.player, idx);
      const l2i3st = Object.entries(s.guardStars)
        .filter(([, star]) => num(star) > 0)
        .map(([guardId, star]) => ({
          g2u3ard_id: num(guardId),
          s2t3ar: i8(star),
          i2d3s: (Array.isArray(s.clearedIds[guardId]) ? s.clearedIds[guardId] : []).map((id) => ({ i2d: i8(id) })),
        }));
      const chapters = Object.entries(s.chapterStars)
        .filter(([, star]) => num(star) > 0)
        .map(([chapter, star]) => ({
          c2h3apter: Math.min(255, Math.max(0, num(chapter))),
          s2t3ar: i16(star),
        }));
      return {
        g2u3ard: num(s.guard),
        l2i3st,
        c2h3apters: chapters,
        r2e3ward: s.reward.map((id) => ({ i2d: i16(id) })),
        d2a3ily_star: i16(s.dailyStar),
        l2a3st_star: i16(s.lastStar),
      };
    }, { status: "implemented", path: PATH, note: "征战关卡列表/星级/奖励状态读" });

    dispatch.register(15901, (ctx) => {
      const idx = configIndex(ctx.config);
      const s = ensureStage(ctx.player, idx);
      const guard = num(ctx.data.g2u3ard);
      const entry = idx.main.guards.get(guard);
      if (!entry) {
        return { c2o3de: 0, m2s3g: "关卡不存在", g2u3ard: guard, a2d3d_star: 0, i2d3s: [] };
      }
      const curIdx = idx.main.order.indexOf(num(s.guard));
      const tgtIdx = idx.main.order.indexOf(guard);
      if (tgtIdx < 0 || tgtIdx > curIdx + 1) {
        return { c2o3de: 0, m2s3g: "关卡未解锁", g2u3ard: num(s.guard), a2d3d_star: 0, i2d3s: [] };
      }
      const firstClear = num(s.guardStars[guard]) === 0;
      let added = 0;
      let reward = [];
      if (firstClear) {
        added = 3;
        s.guardStars[String(guard)] = 3;
        s.lastStar = num(s.lastStar) + added;
        if (entry.chapter > 0) {
          s.chapterStars[String(entry.chapter)] = num(s.chapterStars[String(entry.chapter)]) + added;
        }
        s.clearedIds[String(guard)] = [1];
        reward = Array.isArray(entry.reward) ? entry.reward : [];
        // 新通关推进到下一关（若已是最后一关则停在当前关）。
        if (tgtIdx >= curIdx) {
          let nextId = num(entry.next);
          if (!nextId || !idx.main.guards.has(nextId)) {
            const i = idx.main.order.indexOf(guard);
            nextId = i >= 0 && i + 1 < idx.main.order.length ? idx.main.order[i + 1] : guard;
          }
          s.guard = nextId;
        }
      }
      // 确定性简化：战斗直接胜利并推送 15902 结算。
      pushStageSettle(ctx, guard, reward);
      if (firstClear) persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        g2u3ard: guard,
        a2d3d_star: i8(added),
        i2d3s: firstClear ? [{ i2d: 1 }] : [],
      };
    }, { status: "implemented", path: PATH, note: "开始征战关卡，写星级/章节进度并推 15902" });

    dispatch.register(15903, (ctx) => {
      const idx = configIndex(ctx.config);
      const s = ensureStage(ctx.player, idx);
      const id = num(ctx.data.i2d);
      const rec = idx.main.rewards.get(id);
      if (!rec) {
        return { c2o3de: 0, m2s3g: "奖励不存在", i2d: i16(id) };
      }
      if (s.reward.includes(id)) {
        return { c2o3de: 0, m2s3g: "奖励已领取", i2d: i16(id) };
      }
      const chapterStar = num(s.chapterStars[String(rec.chapter)]);
      if (chapterStar < rec.star) {
        return { c2o3de: 0, m2s3g: "章节星数不足", i2d: i16(id) };
      }
      s.reward.push(id);
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", i2d: i16(id) };
    }, { status: "implemented", path: PATH, note: "领取征战关卡章节星级奖励" });

    dispatch.register(15904, (ctx) => {
      const idx = configIndex(ctx.config);
      const s = ensureStage(ctx.player, idx);
      const guard = num(ctx.data.g2u3ard) || num(s.guard);
      return { g2u3ard: guard, p2o3s_list: [], m2o3n: [] };
    }, { status: "partial", path: PATH, note: "单机占位：通关阵容列表为空" });

    dispatch.register(15905, (ctx) => {
      const idx = configIndex(ctx.config);
      const s = ensureStage(ctx.player, idx);
      if (num(s.lastStar) <= num(s.dailyStar)) {
        return { c2o3de: 0, m2s3g: "暂无可领取的每日星级奖励", d2a3ily_star: i16(s.dailyStar) };
      }
      s.dailyStar = num(s.lastStar);
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", d2a3ily_star: i16(s.dailyStar) };
    }, { status: "implemented", path: PATH, note: "领取每日星级奖励，写 d2a3ily_star" });
  },
};
