// 竞技场（a4r5ena_guard_cfg / o4f5ficer_cfg）：
//   21600 列表(读)、21601 挑战(写，推 21602 战况 + 21609 结算，并对在线真实防守方推 21602 + 21614)、
//   21603 刷新对手(写，推 21604 新列表)、21606 战报(读，清未读标记)、21610 跳过战斗开关(写)。
// 状态在 player.state.battle.arena；写后 savePlayer。
// 修复客户端 bc1fzsetzArenaInfof / bc1p21604r / bc1p21606r 读取 o4f5ficer_cfg["1"][officer].i2c3on 崩溃：
// o4f5ficer_cfg["1"] 最小键为 1（无 0），所有 o2f3ficer / a2t3k_officer / d2e3f_officer 必须归一化为有效配置键。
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
  dayKey,
} from "./common.js";
import { simulateBattle, build30001Packet, saveReplayToPlayer, playerLineupSnapshot } from "./engine.js";
import { grantItems } from "../ext-helpers.js";
import { recordProgressionEvent } from "../progression.js";
import { fromInt64, readConfig } from "../core/state.js";

const PATH = "systems/battle/arena.js";
const SOCIAL_SYS_UID = "__xk_social_system__";

function validOfficerId(config, raw) {
  const tbl = readConfig(config, "o4f5ficer_cfg")?.["1"];
  const candidate = num(raw, 0);
  if (tbl && typeof tbl === "object") {
    if (candidate > 0 && tbl[String(candidate)]) return candidate;
    const keys = Object.keys(tbl).map((k) => num(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
    if (keys.length > 0) return keys[0];
  }
  return candidate > 0 ? candidate : 1;
}

function sanitizeEnemy(enemy, index, config) {
  const e = enemy && typeof enemy === "object" ? enemy : {};
  const lev = Math.max(1, num(e.l2e3v, 1));
  const rawFc = fromInt64(e.f2c, 0);
  return {
    i2n3dex: i8(index),
    i2d: typeof e.i2d === "string" && e.i2d.includes("~") ? e.i2d : i64(fromInt64(e.i2d, 0)),
    s2e3rver_id: num(e.s2e3rver_id, 1) || 1,
    i2s3_robot: e.i2s3_robot ? 1 : 0,
    n2a3me: String(e.n2a3me ?? ""),
    l2e3v: i16(lev),
    p2o3int: i16(num(e.p2o3int, 0)),
    f2c: i64(rawFc > 0 ? rawFc : lev * 1000),
    s2h3ow: Array.isArray(e.s2h3ow) ? e.s2h3ow : [],
    o2f3ficer: i8(validOfficerId(config, e.o2f3ficer)),
  };
}

function playerPowerTotal(player, config) {
  const lineup = playerLineupSnapshot(player, config);
  const sum = lineup.reduce((s, h) => s + num(h.f2c, 0), 0);
  if (sum > 0) return sum;
  const raw = fromInt64(player?.state?.core?.f2c, 0);
  return raw > 0 ? raw : Math.max(0, num(player?.level, 1) * 1000);
}

function loadRealOpponents(ctx, arenaState) {
  const selfId = num(ctx.player?.id, 0);
  const store = ctx.store;
  if (!store || typeof store.getAccount !== "function") return [];
  let playersMap = null;
  try {
    const acc = store.getAccount(SOCIAL_SYS_UID);
    playersMap = acc?.xkSocialDb?.players;
  } catch {
    return [];
  }
  if (!playersMap || typeof playersMap !== "object") return [];
  const entries = Object.values(playersMap)
    .filter((snap) => snap && num(snap.id, 0) > 0 && num(snap.id, 0) !== selfId)
    .sort((a, b) => num(a.id, 0) - num(b.id, 0));
  if (entries.length === 0) return [];
  const shift = num(arenaState.refreshCount, 0) % entries.length;
  const rotated = [...entries.slice(shift), ...entries.slice(0, shift)];
  const out = [];
  for (const snap of rotated) {
    const pid = num(snap.id, 0);
    const live = typeof store.getPlayer === "function" ? store.getPlayer(pid) : null;
    const lev = Math.max(1, num(live?.level ?? snap.level, 1));
    const fc = live ? playerPowerTotal(live, ctx.config) : Math.max(1000, lev * 1000);
    const defArena = live?.state?.battle?.arena;
    const point = num(defArena?.point, Math.max(0, num(arenaState.point, 1000)));
    const officer = validOfficerId(ctx.config, live?.state?.economy?.officer?.level ?? live?.state?.core?.officer ?? snap.officer);
    out.push({
      i2n3dex: out.length,
      i2d: i64(pid),
      s2e3rver_id: num(live?.state?.core?.serverId, 1) || 1,
      i2s3_robot: 0,
      n2a3me: String(live?.name ?? snap.name ?? `玩家${pid}`),
      l2e3v: i16(lev),
      p2o3int: i16(point),
      f2c: i64(fc),
      s2h3ow: [],
      o2f3ficer: i8(officer),
    });
  }
  return out;
}

function mergeRealOpponents(ctx, idx, a) {
  const count = Math.max(1, Math.min(20, idx.arena.enemyCount || 5));
  const robots = (Array.isArray(a.enemies) ? a.enemies : []).filter((e) => e && e.i2s3_robot !== 0);
  const real = loadRealOpponents(ctx, a);
  const merged = [];
  for (let i = 0; i < Math.min(count, real.length); i++) {
    merged.push(sanitizeEnemy(real[i], i, ctx.config));
  }
  for (let i = 0; merged.length < count && i < robots.length; i++) {
    merged.push(sanitizeEnemy(robots[i], merged.length, ctx.config));
  }
  if (merged.length > 0) a.enemies = merged;
  return a.enemies;
}

function fullLog(entry, config) {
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
    a2t3k_officer: i8(validOfficerId(config, entry.atkOfficer)),
    d2e3f_is_robot: i8(entry.defIsRobot ?? 1),
    d2e3f_id: typeof entry.defId === "string" && entry.defId.includes("~") ? entry.defId : i64(entry.defId),
    d2e3f_server_id: i16(entry.defServerId ?? 1),
    d2e3f_name: String(entry.defName ?? ""),
    d2e3f_lev: i16(entry.defLev ?? 1),
    d2e3f_rank: i16(entry.defRank ?? 0),
    d2e3f_point: i16(entry.defPoint ?? 0),
    d2e3f_point_change: i16(entry.defPointChange ?? 0),
    d2e3f_show: [],
    d2e3f_officer: i8(validOfficerId(config, entry.defOfficer)),
    r2e3cord_id: i64(entry.recordId),
    s2e3c: num(entry.sec),
  };
}

function buildEnemyList(a, config) {
  return (Array.isArray(a.enemies) ? a.enemies : []).map((e, i) => sanitizeEnemy(e, i, config));
}

export default {
  register(dispatch, deps = {}) {
    const hub = deps?.hub || dispatch?.hub;
    const scheduler = deps?.scheduler || dispatch?.scheduler;

    if (scheduler && typeof scheduler.registerJob === "function") {
      scheduler.registerJob("arena-daily-reset", {
        onDay: async (tickCtx) => {
          const dk = tickCtx.dayKey || dayKey(tickCtx.nowSec);
          const activeHub = tickCtx.hub || hub;
          if (!activeHub || typeof activeHub.forEachOnline !== "function") return;
          activeHub.forEachOnline((session) => {
            const p = session?.player;
            if (!p?.state?.battle?.arena) return;
            const a = p.state.battle.arena;
            if (a.day === dk) return;
            a.day = dk;
            a.dailyTimes = 0;
            a.dailyWin = 0;
            a.buyTimes = 0;
            a.refreshCount = 0;
            a.enemies = null;
            a._socialSeeded = false;
            try { tickCtx.store?.savePlayer?.(p); } catch { /* ignore */ }
            try { activeHub.sendToPlayer?.(p.id, 21614, { f2l3ag: 1 }); } catch { /* ignore */ }
          });
        },
      });
    }

    dispatch.register(21600, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      if (!a._socialSeeded) {
        a._socialSeeded = true;
        mergeRealOpponents(ctx, idx, a);
      } else {
        a.enemies = buildEnemyList(a, ctx.config);
      }
      const free = Math.max(0, idx.arena.freeCount);
      const remaining = Math.max(0, free + Math.max(0, num(a.buyTimes)) - Math.max(0, num(a.dailyTimes)));
      const myFc = Math.min(0xffffffff, Math.max(0, playerPowerTotal(ctx.player, ctx.config)));
      return {
        p2o3int: i16(a.point),
        r2a3nk: i16(a.rank),
        e2n3emy_list: a.enemies,
        t2o3tal_count: i16(free + Math.max(0, num(a.buyTimes))),
        w2i3n: i16(a.totalWin),
        e2n3d_sec: num(nextResetSec(ctx.serverNow)),
        a2w3ards: [],
        f2r3ee_count: i8(remaining),
        l2o3g_read_st: a.unreadLog ? 1 : 0,
        i2s3_skip: a.isSkip ? 1 : 0,
        b2u3y_times: i16(a.buyTimes),
        t2o3tal_times: i16(a.totalTimes),
        m2y3_fc: myFc,
        d2a3ily_times: i16(a.dailyTimes),
        d2a3ily_win: i16(a.dailyWin),
        d2a3n: 0,
        m2a3x_dan: 0,
        d2a3n_reward: [],
        history_count: num(a.history.length),
      };
    }, { status: "implemented", path: PATH, note: "竞技场列表/积分/对手读（含真实社交玩家匹配与 o4f5ficer_cfg 归一化）" });

    dispatch.register(21601, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      a.enemies = buildEnemyList(a, ctx.config);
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
      const recordId = (num(ctx.player.id) * 100023 + num(a.totalTimes) + 1) % 4294967296;
      const enemyPid = fromInt64(enemy.i2d, 0);
      const defPlayer = (!enemy.i2s3_robot && enemyPid > 0 && enemyPid !== num(ctx.player.id, 0) && ctx.store?.getPlayer)
        ? ctx.store.getPlayer(enemyPid)
        : null;
      const enemyFc = Math.max(500, fromInt64(enemy.f2c, 0) || num(enemy.l2e3v, 1) * 900);
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        defPlayer: defPlayer || undefined,
        enemyFc: defPlayer ? undefined : enemyFc,
        enemyId: enemyPid || enemy.i2d,
        enemyName: String(defPlayer?.name ?? enemy.n2a3me ?? ""),
        playId: recordId,
        battleType: 3, // bc1eBzZdTp.ArenaFig3h2t
        lineupType: 3, // bc1eBzTp.Are3n2a
      });
      const win = sim.win ? 1 : 0;
      const loseDelta = Math.max(1, Math.floor(delta / 2));
      const pointChange = win ? delta : -loseDelta;
      const atkOfficer = validOfficerId(ctx.config, ctx.player?.state?.core?.officer);
      const defOfficer = validOfficerId(ctx.config, defPlayer?.state?.core?.officer ?? enemy.o2f3ficer);
      const defOldPoint = defPlayer?.state?.battle?.arena ? num(defPlayer.state.battle.arena.point, num(enemy.p2o3int, 0)) : num(enemy.p2o3int, 0);

      a.dailyTimes = num(a.dailyTimes) + 1;
      a.totalTimes = num(a.totalTimes) + 1;
      if (win) {
        a.dailyWin = num(a.dailyWin) + 1;
        a.totalWin = num(a.totalWin) + 1;
        a.point = Math.max(0, oldPoint + delta);
        a.rank = Math.max(1, oldRank - 1);
      } else {
        a.point = Math.max(0, oldPoint - loseDelta);
      }
      const sec = num(ctx.serverNow);
      const logEntry = {
        result: win ? 1 : 0,
        atkId: ctx.player.id,
        atkServerId: num(ctx.player?.state?.core?.serverId, 1) || 1,
        atkName: ctx.player.name,
        atkLev: ctx.player.level,
        atkRank: oldRank,
        atkPoint: oldPoint,
        atkPointChange: pointChange,
        atkOfficer,
        defIsRobot: defPlayer ? 0 : enemy.i2s3_robot,
        defId: defPlayer ? defPlayer.id : enemy.i2d,
        defServerId: defPlayer ? (num(defPlayer?.state?.core?.serverId, 1) || 1) : num(enemy.s2e3rver_id, 1),
        defName: defPlayer ? String(defPlayer.name ?? "") : enemy.n2a3me,
        defLev: defPlayer ? num(defPlayer.level, 1) : enemy.l2e3v,
        defRank: defPlayer?.state?.battle?.arena ? num(defPlayer.state.battle.arena.rank, oldRank) : oldRank,
        defPoint: defOldPoint,
        defPointChange: -pointChange,
        defOfficer,
        recordId,
        sec,
      };
      a.history.push(logEntry);
      if (a.history.length > 100) a.history = a.history.slice(-100);

      const vsPayload = {
        i2n3dex: i8(want),
        i2s3_win: win ? 1 : 0,
        a2t3k_id: i64(ctx.player.id),
        a2t3k_server_id: logEntry.atkServerId,
        a2t3k_name: String(ctx.player.name ?? ""),
        a2t3k_point: i16(oldPoint),
        a2t3k_point_change: i16(pointChange),
        a2t3k_show: [],
        d2e3f_id: defPlayer ? i64(defPlayer.id) : enemy.i2d,
        d2e3f_server_id: i16(logEntry.defServerId),
        d2e3f_name: String(logEntry.defName ?? ""),
        d2e3f_point: i16(defOldPoint),
        d2e3f_point_change: i16(-pointChange),
        d2e3f_show: [],
      };

      // 客户端跳过模式 bc1p21609r 先暂存结算到 bc1fzwarzjsf，再由 bc1p21602r 弹窗展示，因此必须先推 21609 再推 21602
      if (!a.isSkip) {
        ctx.send(30001, build30001Packet(sim, { battleType: sim.battleType }));
      }
      const arenaReward = win ? [{ b2a3se_id: 1, n2u3m: 10 }] : [{ b2a3se_id: 1, n2u3m: 3 }];
      grantItems(ctx, arenaReward.map((r) => ({ id: r.b2a3se_id, num: r.n2u3m })));
      ctx.send(21609, {
        r2e3sult: sim.resultCode,
        r2e3ward: arenaReward,
        r2e3play_id: i64(sim.playId),
        b2a3ttle_type: sim.battleType,
        r2e3sult1: sim.resultCode,
        r2o3und_end: sim.roundEnd,
        r2o3und_max: sim.roundMax,
        o2b3jects: sim.o2b3jects,
        p2_3stat: sim.p2_3stat,
      });
      ctx.send(21602, vsPayload);

      // 真实 PvP：更新防守方战报/积分/未读标记/回放，仅推送 21614 红点（避免误弹胜负框干扰防守方）
      if (defPlayer) {
        const defArena = ensureArena(defPlayer, idx, ctx.serverNow);
        defArena.point = Math.max(0, defOldPoint - pointChange);
        defArena.history.push(logEntry);
        if (defArena.history.length > 100) defArena.history = defArena.history.slice(-100);
        defArena.unreadLog = 1;
        saveReplayToPlayer(defPlayer, sim);
        try { ctx.store?.savePlayer?.(defPlayer); } catch { /* ignore */ }
        const activeHub = ctx.hub || hub;
        if (activeHub && typeof activeHub.sendToPlayer === "function") {
          activeHub.sendToPlayer(defPlayer.id, 21602, {
            i2n3dex: i8(want),
            i2s3_win: win ? 0 : 1,
            a2t3k_id: i64(ctx.player.id),
            a2t3k_server_id: logEntry.atkServerId,
            a2t3k_name: String(ctx.player.name ?? ""),
            a2t3k_point: i16(oldPoint),
            a2t3k_point_change: i16(pointChange),
            a2t3k_show: [],
            d2e3f_id: i64(defPlayer.id),
            d2e3f_server_id: i16(logEntry.defServerId),
            d2e3f_name: String(logEntry.defName ?? ""),
            d2e3f_point: i16(defOldPoint),
            d2e3f_point_change: i16(-pointChange),
            d2e3f_show: [],
          });
          activeHub.sendToPlayer(defPlayer.id, 21614, { f2l3ag: 1 });
        }
      }

      persist(ctx);
      try {
        recordProgressionEvent(ctx, 94, 1);
      } catch { /* progression side effect must not break arena challenge */ }
      return { c2o3de: 1, m2s3g: "ok" };
    }, { status: "implemented", path: PATH, note: "竞技场挑战：支持真实 PvP 对手与防守方 hub 实时推送（21602+21614），接入回合制战斗引擎真实胜负并推 21602+21609" });

    dispatch.register(21603, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      refreshArenaEnemies(ctx.player, idx, a);
      a._socialSeeded = true;
      mergeRealOpponents(ctx, idx, a);
      persist(ctx);
      ctx.send(21604, { e2n3emy_list: a.enemies });
      return { c2o3de: 1, m2s3g: "ok" };
    }, { status: "implemented", path: PATH, note: "刷新竞技场对手，融合真实社交玩家并推 21604" });

    dispatch.register(21606, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      if (a.unreadLog) {
        a.unreadLog = 0;
        persist(ctx);
      }
      const limit = Math.max(1, idx.arena.logNum || 10);
      const list = a.history.slice(-limit).reverse().map((entry) => fullLog(entry, ctx.config));
      return { l2o3g_list: list };
    }, { status: "implemented", path: PATH, note: "竞技场战报读（归一化 o4f5ficer_cfg 并清除未读标记）" });

    dispatch.register(21610, (ctx) => {
      const idx = configIndex(ctx.config);
      const a = ensureArena(ctx.player, idx, ctx.serverNow);
      a.isSkip = ctx.data.i2s3_skip ? 1 : 0;
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", i2s3_skip: a.isSkip };
    }, { status: "implemented", path: PATH, note: "竞技场跳过战斗开关写" });
  },
};
