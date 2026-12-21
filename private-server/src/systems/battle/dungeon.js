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
import { simulateBattle, build30001Packet } from "./engine.js";
import { grantItems } from "../ext-helpers.js";
import { recordProgressionEvent } from "../progression.js";

const PATH = "systems/battle/dungeon.js";
const WORLD_SYS_UID = "__xk_world_system__";
const WORLD_DB_FIELD = "xkWorldDb";
const MAX_GUARD_REPORTS = 10;

function guardFc(config, guard) {
  try {
    const tbl = config && typeof config.get === "function" ? config.get("d4a5ily_dungeon_cfg") : null;
    const row = tbl && tbl["2"] && tbl["2"][String(guard)];
    return Math.max(100, num(row && (row.n2e3w_fc ?? row.f2c), 1000));
  } catch {
    return 1000;
  }
}

function buildReportEntry(ctx, type, guard, sim) {
  const heroes = (ctx.player?.state?.core?.heroes?.list || []).slice(0, 6);
  return {
    d2u3n_id: i16(type),
    g2u3ard: num(guard),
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

function getWorldDungeonReports(store, create = false) {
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
    if (!db.dungeonReports || typeof db.dungeonReports !== "object" || Array.isArray(db.dungeonReports)) {
      if (!create) return null;
      db.dungeonReports = {};
    }
    return { acc, reports: db.dungeonReports };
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
    // 同玩家保留最低战力通关记录（战力相同时更新为最新回放）。
    if (nextFc < prevFc || (nextFc === prevFc && num(entry.p2a3ss_time, 0) >= num(prev.p2a3ss_time, 0))) {
      arr[idx] = entry;
    }
  } else {
    arr.push(entry);
  }
  arr.sort((a, b) => num(a.c2a3mp_fc, 0) - num(b.c2a3mp_fc, 0) || num(b.p2a3ss_time, 0) - num(a.p2a3ss_time, 0));
  return arr.slice(0, max);
}

function recordWorldDungeonReport(ctx, type, guard, entry) {
  const w = getWorldDungeonReports(ctx.store, true);
  if (!w) return false;
  const key = `${type}_${guard}`;
  w.reports[key] = upsertGuardReport(w.reports[key], entry);
  try {
    if (typeof ctx.store.saveAccount === "function") ctx.store.saveAccount(w.acc);
    return true;
  } catch {
    return false;
  }
}

function buildDungeonListView(player, config, nowSec) {
  const idx = configIndex(config);
  const typeList = [101, 102, 103, 104].filter((t) => idx.daily.types.has(t) || idx.daily.byType.has(t));
  const types = typeList.length ? typeList : [101, 102, 103, 104];
  const list = types.map((type) => {
    const st = ensureDungeon(player, type, nowSec);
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
}

function nextGuard(idx, type, current) {
  const ids = idx.daily.byType.get(type) || [];
  if (!ids.length) return 0;
  return nextGuardId(idx.daily.guards, ids, current) || (current && ids.includes(current) ? current : 0);
}

function settle(ctx, type, guard, skip, sim, reward) {
  if (!skip) {
    ctx.send(30001, build30001Packet(sim, { battleType: sim.battleType }));
  }
  ctx.send(16803, {
    d2u3n_id: type,
    g2u3ard: guard,
    r2e3sult: sim.resultCode,
    r2e3ward: sim.win ? reward : [],
    r2e3play_id: i64(sim.playId),
    b2a3ttle_type: sim.battleType,
    r2e3sult1: sim.resultCode,
    r2o3und_end: sim.roundEnd,
    r2o3und_max: sim.roundMax,
    o2b3jects: sim.o2b3jects,
    p2_3stat: sim.p2_3stat,
    is_battle_skip: skip ? 1 : 0,
  });
}

export default {
  register(dispatch, deps) {
    if (deps && deps.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("battle-dungeon-daily-reset", {
        onDay: ({ nowSec }) => {
          if (!deps.hub || typeof deps.hub.forEachOnline !== "function") return;
          deps.hub.forEachOnline((s) => {
            if (!s || !s.player) return;
            const view = buildDungeonListView(s.player, deps.config, nowSec);
            try {
              if (deps.store && typeof deps.store.savePlayer === "function") deps.store.savePlayer(s.player);
            } catch { /* ignore */ }
            try { deps.hub.sendToPlayer(s.player.id, 16800, view); } catch { /* ignore */ }
          });
        },
      });
    }

    dispatch.register(16800, (ctx) => {
      return buildDungeonListView(ctx.player, ctx.config, ctx.serverNow);
    }, { status: "implemented", path: PATH, note: "地下城列表，真实状态（含每日零点重置推送）" });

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
      const rec = idx.daily.guards.get(guard);
      const reward = rec && Array.isArray(rec.reward) ? rec.reward : [];
      const playId = (num(ctx.player.id) * 100003 + (num(ctx.serverNow) % 1000003) + num(st.battleTimes)) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc: guardFc(ctx.config, guard),
        enemyName: `地下城守军${guard}`,
        playId,
        battleType: 4, // bc1eBzZdTp.TowerFig3h2t
        lineupType: 5, // bc1eBzTp.Tow3e2r
      });
      if (sim.win) {
        st.lastGuard = guard;
        if (tgtIdx > curIdx) st.guard = guard;
        if (reward.length) grantItems(ctx, reward.map((r) => ({ id: num(r.b2a3se_id ?? r.id), num: num(r.n2u3m ?? r.num) })));
        recordWorldDungeonReport(ctx, type, guard, buildReportEntry(ctx, type, guard, sim));
        advanceBattlePass(ctx.player, type, st.guard, idx, ctx);
        try {
          if (type === 101) recordProgressionEvent(ctx, 88, st.guard, { mode: "max" });
          else if (type >= 200) recordProgressionEvent(ctx, 92, 1);
        } catch { /* progression side effect must not break dungeon settle */ }
      }
      settle(ctx, type, guard, skip, sim, reward);
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: sim.win ? "ok" : "战斗失败",
        d2u3n_id: i16(type),
        g2u3ard: st.guard,
        b2a3ttle_times: i16(st.battleTimes),
      };
    }, { status: "implemented", path: PATH, note: "开始地下城战斗，接入回合制战斗引擎结算并推 16803，胜利记录全服通关战报供 16806 读取" });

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
      const rec = idx.daily.guards.get(guard);
      if (rec && Array.isArray(rec.reward) && rec.reward.length) {
        grantItems(ctx, rec.reward.map((r) => ({ id: num(r.b2a3se_id ?? r.id), num: num(r.n2u3m ?? r.num) })));
      }
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", d2u3n_id: i16(type), g2u3ard: guard };
    }, { status: "implemented", path: PATH, note: "领取地下城守关奖励，写 r2e3ward" });

    dispatch.register(16806, (ctx) => {
      const type = num(ctx.data.d2u3n_id);
      const guard = num(ctx.data.g2u3ard);
      const world = getWorldDungeonReports(ctx.store, false);
      if (world && world.reports) {
        const exactKey = `${type}_${guard}`;
        const exact = world.reports[exactKey];
        if (Array.isArray(exact) && exact.length > 0) {
          return { p2o3s_list: exact.slice(0, MAX_GUARD_REPORTS) };
        }
        const prefix = `${type}_`;
        const list = [];
        for (const [k, entries] of Object.entries(world.reports)) {
          if (type && !k.startsWith(prefix)) continue;
          if (Array.isArray(entries)) list.push(...entries);
          else if (entries && typeof entries === "object") list.push(entries);
        }
        if (list.length > 0) {
          list.sort((a, b) => num(b.p2a3ss_time, 0) - num(a.p2a3ss_time, 0) || num(a.c2a3mp_fc, 0) - num(b.c2a3mp_fc, 0));
          return { p2o3s_list: list.slice(0, MAX_GUARD_REPORTS) };
        }
      }
      // 兼容旧存档中仅保存在个人 state.battle.dungeonReports 的历史战报
      const legacy = ctx.player?.state?.battle?.dungeonReports;
      if (legacy && typeof legacy === "object") {
        const exact = legacy[`${type}_${guard}`];
        if (exact) return { p2o3s_list: [exact] };
        const prefix = `${type}_`;
        const list = Object.entries(legacy)
          .filter(([k]) => !type || k.startsWith(prefix))
          .map(([, v]) => v)
          .slice(-MAX_GUARD_REPORTS)
          .reverse();
        return { p2o3s_list: list };
      }
      return { p2o3s_list: [] };
    }, { status: "implemented", path: PATH, note: "地下城通关战报：读取全服 __xk_world_system__.xkWorldDb 多玩家通关阵容（每关上限 10 条，按低战力优先）" });

    dispatch.register(16807, (ctx) => {
      const type = num(ctx.data.d2u3n_id);
      const st = ensureDungeon(ctx.player, type, ctx.serverNow);
      if (st.isDaily) return { c2o3de: 0, m2s3g: "今日已领取", d2u3n_id: i16(type) };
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
      if (curIdx < 0 || tgtIdx < 0 || tgtIdx > curIdx) {
        return { c2o3de: 0, m2s3g: "只能扫荡已通关关卡", d2u3n_id: i16(type), f2r3ee_mop_num: i8(st.freeMop), g2o3ld_mop_num: i8(st.goldMop) };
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
      try {
        if (type === 101) recordProgressionEvent(ctx, 88, st.guard, { mode: "max" });
        else if (type >= 200) recordProgressionEvent(ctx, 92, 1);
      } catch { /* progression side effect must not break sweep */ }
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
