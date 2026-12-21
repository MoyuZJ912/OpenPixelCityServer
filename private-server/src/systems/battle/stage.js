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
import { simulateBattle, build30001Packet } from "./engine.js";
import { grantItems } from "../ext-helpers.js";

const PATH = "systems/battle/stage.js";
const WORLD_SYS_UID = "__xk_world_system__";
const WORLD_DB_FIELD = "xkWorldDb";
const MAX_GUARD_REPORTS = 10;

function stageGuardFc(config, guard) {
  try {
    const tbl = config && typeof config.get === "function" ? config.get("t4e5am_tower_cfg") : null;
    const row = tbl && tbl["2"] && tbl["2"][String(guard)];
    return Math.max(100, num(row && row.f2c, 1000));
  } catch {
    return 1000;
  }
}

function getWorldStageReports(store, create = false) {
  if (!store) return null;
  try {
    const acc = create
      ? (typeof store.getOrCreateAccount === "function" ? store.getOrCreateAccount(WORLD_SYS_UID, { channel: "system" }) : null)
      : (typeof store.getAccount === "function" ? store.getAccount(WORLD_SYS_UID) : null);
    if (!acc) return null;
    if (!acc[WORLD_DB_FIELD] || typeof acc[WORLD_DB_FIELD] !== "object" || Array.isArray(acc[WORLD_DB_FIELD])) {
      if (!create) return null;
      acc[WORLD_DB_FIELD] = {};
    }
    const db = acc[WORLD_DB_FIELD];
    if (!db.stageReports || typeof db.stageReports !== "object" || Array.isArray(db.stageReports)) {
      if (!create) return null;
      db.stageReports = {};
    }
    return { acc, reports: db.stageReports };
  } catch {
    return null;
  }
}

function upsertGuardReport(list, entry, max = MAX_GUARD_REPORTS) {
  const arr = Array.isArray(list) ? list.filter((x) => x && typeof x === "object") : [];
  const pid = String(entry.p2l3ayer_id ?? "");
  const idx = arr.findIndex((x) => String(x.p2l3ayer_id ?? "") === pid);
  if (idx >= 0) {
    const prev = arr[idx];
    const nextFc = num(entry.c2a3mp_fc, 0);
    const prevFc = num(prev.c2a3mp_fc, 0);
    // 同玩家保留最低战力通关阵容（战力相同时更新为最新回放）。
    if (nextFc < prevFc || (nextFc === prevFc && num(entry.p2a3ss_time, 0) >= num(prev.p2a3ss_time, 0))) {
      arr[idx] = entry;
    }
  } else {
    arr.push(entry);
  }
  arr.sort((a, b) => num(a.c2a3mp_fc, 0) - num(b.c2a3mp_fc, 0) || num(b.p2a3ss_time, 0) - num(a.p2a3ss_time, 0));
  return arr.slice(0, max);
}

function recordWorldStageReport(ctx, guard, entry) {
  const w = getWorldStageReports(ctx.store, true);
  if (!w) return false;
  const key = String(guard);
  w.reports[key] = upsertGuardReport(w.reports[key], entry);
  try {
    if (typeof ctx.store.saveAccount === "function") ctx.store.saveAccount(w.acc);
    return true;
  } catch {
    return false;
  }
}

function buildStageReport(ctx, sim) {
  const heroes = (ctx.player?.state?.core?.heroes?.list || []).slice(0, 6);
  return {
    p2l3ayer_id: i64(ctx.player?.id ?? 0),
    p2l3ayer_name: String(ctx.player?.name || ""),
    l2e3vel: i16(ctx.player?.level ?? 1),
    s2h3ow: [],
    c2a3mp_fc: Math.max(0, Math.min(2147483647, Math.round(sim.atkFc || 0))),
    h2e3ro_list: heroes.map((h, i) => ({
      i2d: num(h?.i2d ?? i + 1),
      b2a3se_id: num(h?.b2a3se_id, 0),
      s2t3age: i16(h?.s2t3age ?? 0),
      l2e3vel: i16(h?.l2e3vel ?? 1),
      s2t3ar: Math.max(1, Math.min(255, num(h?.s2t3ar, 1))),
      l2i3nk_id: num(h?.l2i3nk_id, 0),
      l2i3nk_weapon: i8(h?.l2i3nk_weapon ?? 0),
      e2x3tra_attr: [],
    })),
    p2o3s_list: heroes.map((h, i) => ({ p2o3s: i8(i + 1), i2d: num(h?.i2d ?? i + 1) })),
    p2a3ss_time: num(ctx.serverNow, Math.floor(Date.now() / 1000)),
    r2e3play_id: i64(sim.playId),
  };
}

function pushStageSettle(ctx, guard, reward, sim) {
  ctx.send(30001, build30001Packet(sim, { battleType: sim.battleType }));
  ctx.send(15902, {
    g2u3ard: num(guard),
    r2e3sult: sim.resultCode,
    r2e3ward: sim.win ? reward : [],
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
      const playId = (num(ctx.player.id) * 100021 + (num(ctx.serverNow) % 1000003) + guard) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc: stageGuardFc(ctx.config, guard),
        enemyName: `征战守军${guard}`,
        playId,
        battleType: 14, // bc1eBzZdTp.Gc3l2d
        lineupType: 26, // bc1eBzTp.Gc3l2d
      });
      const firstClear = sim.win && num(s.guardStars[guard]) === 0;
      let added = 0;
      let reward = [];
      if (sim.win) {
        recordWorldStageReport(ctx, guard, buildStageReport(ctx, sim));
        if (firstClear) {
          added = 3;
          s.guardStars[String(guard)] = 3;
          s.lastStar = num(s.lastStar) + added;
          if (entry.chapter > 0) {
            s.chapterStars[String(entry.chapter)] = num(s.chapterStars[String(entry.chapter)]) + added;
          }
          s.clearedIds[String(guard)] = [1];
          reward = Array.isArray(entry.reward) ? entry.reward : [];
          if (tgtIdx >= curIdx) {
            let nextId = num(entry.next);
            if (!nextId || !idx.main.guards.has(nextId)) {
              const i = idx.main.order.indexOf(guard);
              nextId = i >= 0 && i + 1 < idx.main.order.length ? idx.main.order[i + 1] : guard;
            }
            s.guard = nextId;
          }
        }
      }
      pushStageSettle(ctx, guard, reward, sim);
      if (reward.length > 0) {
        grantItems(ctx, reward.map((r) => ({ id: num(r.b2a3se_id), num: num(r.n2u3m) })).filter((r) => r.id > 0 && r.num > 0));
      }
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: sim.win ? "ok" : "战斗失败",
        g2u3ard: guard,
        a2d3d_star: i8(added),
        i2d3s: firstClear ? [{ i2d: 1 }] : [],
      };
    }, { status: "implemented", path: PATH, note: "开始征战关卡，接入回合制战斗引擎结算并推 15902，记录通关阵容供 15904 读取" });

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
      const world = getWorldStageReports(ctx.store, false);
      const worldList = world && world.reports ? world.reports[String(guard)] : null;
      if (Array.isArray(worldList) && worldList.length > 0) {
        return { g2u3ard: guard, p2o3s_list: worldList.slice(0, MAX_GUARD_REPORTS), m2o3n: [] };
      }
      // 兼容旧存档中仅保存在个人 state.battle.stageReports 的历史记录
      const legacy = ctx.player?.state?.battle?.stageReports?.[String(guard)];
      return { g2u3ard: guard, p2o3s_list: legacy ? [legacy] : [], m2o3n: [] };
    }, { status: "implemented", path: PATH, note: "征战关卡历史通关阵容：读取全服 __xk_world_system__.xkWorldDb 多玩家通关阵容（每关上限 10 条，按低战力优先）" });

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
