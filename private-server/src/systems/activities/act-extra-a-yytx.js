// Activities Extra A: yytxctrl.ts (18200-18207, 18209-18213, 18215-18223)
// Cross-server raid / 咸鱼掠夺 backed by raid_cfg and shared global DB leaderboard/logs.
import {
  asInt,
  dayNumber,
  fillReply,
  getBucket,
  grantItems,
  loadGlobalDb,
  nowMs,
  nowSec,
  parseGoodsStr,
  readConfig,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  spendItems,
  todayKey,
  toInt64Str,
} from "../ext-helpers.js";
import { ensureCore, fromInt64, heroPower } from "../core/state.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";

const SYS_UID = "__xk_act_extra_a_system__";
const DB_FIELD = "actExtraADb";
const DAY_SEC = 86400;
const TZ_OFFSET_SEC = 8 * 3600;
const MAX_LOGS = 30;
const DEFAULT_BASE_SCORE = 1000;
const DEFAULT_SERVER_ID = 1;
const COIN_ITEM_ID = 20300101;
const ENERGY_ITEM_ID = 20300002;
const DEFAULT_DAN_ID = 20300111;

// raid_cfg does not ship a gift table; curate persistent item-exchange gifts.
const DEFAULT_GIFTS = Object.freeze([
  {
    gift_id: 1,
    limit: 5,
    charge_id: 0,
    icon: 1,
    name: "体力秘药包",
    loss: [{ base_id: 1, num: 50 }],
    goods: [{ base_id: ENERGY_ITEM_ID, num: 5 }],
    show_price: 50,
    reset_type: 1,
  },
  {
    gift_id: 2,
    limit: 3,
    charge_id: 0,
    icon: 2,
    name: "咸鱼补给箱",
    loss: [{ base_id: COIN_ITEM_ID, num: 500 }],
    goods: [{ base_id: ENERGY_ITEM_ID, num: 2 }, { base_id: DEFAULT_DAN_ID, num: 1 }],
    show_price: 500,
    reset_type: 1,
  },
  {
    gift_id: 3,
    limit: 2,
    charge_id: 0,
    icon: 3,
    name: "高级战备箱",
    loss: [{ base_id: 1, num: 200 }],
    goods: [{ base_id: ENERGY_ITEM_ID, num: 12 }, { base_id: COIN_ITEM_ID, num: 1200 }],
    show_price: 200,
    reset_type: 1,
  },
]);

function getDb(store) {
  const res = loadGlobalDb(store, SYS_UID, DB_FIELD, () => ({
    yytx: { players: {}, guilds: {}, nextLogIdx: 1, nextReplayId: 1000 },
  }));
  if (!res.db.yytx || typeof res.db.yytx !== "object") {
    res.db.yytx = { players: {}, guilds: {}, nextLogIdx: 1, nextReplayId: 1000 };
  }
  const ydb = res.db.yytx;
  if (!ydb.players || typeof ydb.players !== "object") ydb.players = {};
  if (!ydb.guilds || typeof ydb.guilds !== "object") ydb.guilds = {};
  if (!ydb.nextLogIdx || ydb.nextLogIdx < 1) ydb.nextLogIdx = 1;
  if (!ydb.nextReplayId || ydb.nextReplayId < 1000) ydb.nextReplayId = 1000;
  return { acc: res.acc, ydb };
}

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
}

function getRaidCfgVal(cfg, key, fallback = 0) {
  return asInt(cfg?.["1"]?.[key]?.v2a3lue, fallback);
}

function getPeriodWindow(sec) {
  const shifted = sec + TZ_OFFSET_SEC;
  const mod = ((shifted % DAY_SEC) + DAY_SEC) % DAY_SEC;
  const start = shifted - mod - TZ_OFFSET_SEC;
  return { start, end: start + DAY_SEC - 1 };
}

function getOpenDay(player, ms) {
  if (typeof player?.openTime === "number" && player.openTime > 0) {
    const startSec = player.openTime > 1e12 ? Math.floor(player.openTime / 1000) : Math.floor(player.openTime);
    return Math.max(1, Math.floor((ms / 1000 - startSec) / DAY_SEC) + 1);
  }
  const createdRaw = player?.createTime ?? player?.createdAt ?? player?.state?.core?.createTime;
  const createdMs = typeof createdRaw === "number" && createdRaw > 0
    ? (createdRaw < 1e12 ? createdRaw * 1000 : createdRaw)
    : ms;
  return Math.max(1, dayNumber(ms) - dayNumber(createdMs) + 1);
}

function parseTaskTarget(row) {
  const desc = typeof row?.d2e3sc === "string" ? row.d2e3sc : "";
  const m = desc.match(/(\d+)\s*$/);
  return Math.max(1, m ? asInt(m[1], 1) : 1);
}

function calcDailyChargeScoreFromOrders(player, config, tk) {
  const orders = player?.state?.economy?.recharge?.orders;
  if (!Array.isArray(orders) || orders.length === 0) return 0;
  const chargeSheet = readConfig(config, "c4h5arge_cfg")?.["1"] || {};
  let sum = 0;
  for (const order of orders) {
    if (!order || order.status !== "delivered") continue;
    const at = typeof order.deliveredAt === "number" ? order.deliveredAt : 0;
    if (at <= 0 || todayKey(at) !== tk) continue;
    const cid = asInt(order.chargeId, 0);
    const row = cid > 0 && hasOwn(chargeSheet, String(cid)) ? chargeSheet[String(cid)] : null;
    if (row) sum += Math.max(0, asInt(row.c2h3arge_gold, 0));
  }
  return sum;
}

function ensureYytxState(player, cfg, ms, config = null) {
  const extra = getBucket(player, "activities", "extraA", () => ({}));
  const energyLimit = getRaidCfgVal(cfg, "energy_limit", 30);
  const recoverSec = Math.max(60, getRaidCfgVal(cfg, "energy_recover_time", 1800));
  const hookIntervalSec = Math.max(1, getRaidCfgVal(cfg, "score_hook_time", 6));
  const hookPerTick = Math.max(1, Math.floor(getRaidCfgVal(cfg, "score_hook_c", 10000) / 1000));
  const hookMax = Math.max(1000, getRaidCfgVal(cfg, "score_hook_max", 20000));
  const brief = safePlayerBrief(player);
  let dirty = false;

  if (!extra.yytx || typeof extra.yytx !== "object") {
    extra.yytx = {
      dayKey: todayKey(ms),
      periodId: 1,
      score: DEFAULT_BASE_SCORE,
      dailyScore: 0,
      accScore: 0,
      lastHookMs: ms,
      energy: energyLimit,
      energyRecoverMs: ms,
      energySpentDaily: 0,
      chargeScoreDaily: 0,
      failTime: 0,
      enemies: [],
      danList: {},
      tasksClaimed: {},
      giftBought: {},
      personalLogs: [],
      guildLogs: [],
      notifications: [],
      lastFc: brief.fc,
    };
    dirty = true;
  }
  const st = extra.yytx;
  if (!st.danList || typeof st.danList !== "object") { st.danList = {}; dirty = true; }
  if (!st.tasksClaimed || typeof st.tasksClaimed !== "object") { st.tasksClaimed = {}; dirty = true; }
  if (!st.giftBought || typeof st.giftBought !== "object") { st.giftBought = {}; dirty = true; }
  if (!Array.isArray(st.enemies)) { st.enemies = []; dirty = true; }
  if (!Array.isArray(st.personalLogs)) { st.personalLogs = []; dirty = true; }
  if (!Array.isArray(st.guildLogs)) { st.guildLogs = []; dirty = true; }
  if (!Array.isArray(st.notifications)) { st.notifications = []; dirty = true; }

  const tk = todayKey(ms);
  if (st.dayKey !== tk) {
    st.dayKey = tk;
    st.dailyScore = 0;
    st.energySpentDaily = 0;
    st.chargeScoreDaily = 0;
    st.tasksClaimed = {};
    for (const g of DEFAULT_GIFTS) {
      if (g.reset_type === 1) delete st.giftBought[String(g.gift_id)];
    }
    dirty = true;
  }

  if (config) {
    const orderScore = calcDailyChargeScoreFromOrders(player, config, tk);
    if (orderScore > asInt(st.chargeScoreDaily, 0)) {
      st.chargeScoreDaily = orderScore;
      dirty = true;
    }
  }

  // Passive energy recovery.
  let energy = asInt(st.energy, energyLimit);
  if (energy < energyLimit) {
    const lastRec = asInt(st.energyRecoverMs, ms);
    const elapsedSec = Math.max(0, Math.floor((ms - lastRec) / 1000));
    const gained = Math.floor(elapsedSec / recoverSec);
    if (gained > 0) {
      energy = Math.min(energyLimit, energy + gained);
      st.energy = energy;
      st.energyRecoverMs = energy >= energyLimit ? ms : lastRec + gained * recoverSec * 1000;
      dirty = true;
    }
  } else if (st.energy !== energyLimit || asInt(st.energyRecoverMs, 0) !== ms) {
    st.energy = energyLimit;
    st.energyRecoverMs = ms;
  }

  // Passive hook score accrual.
  const lastHook = asInt(st.lastHookMs, ms);
  const hookElapsedSec = Math.max(0, Math.floor((ms - lastHook) / 1000));
  const ticks = Math.floor(hookElapsedSec / hookIntervalSec);
  if (ticks > 0) {
    const add = Math.min(hookMax, ticks * hookPerTick);
    st.score = asInt(st.score, DEFAULT_BASE_SCORE) + add;
    st.dailyScore = asInt(st.dailyScore, 0) + add;
    st.accScore = asInt(st.accScore, 0) + add;
    st.lastHookMs = lastHook + ticks * hookIntervalSec * 1000;
    dirty = true;
  }

  return { st, dirty };
}

function getEnergyEndTimeSec(st, cfg, ms) {
  const energyLimit = getRaidCfgVal(cfg, "energy_limit", 30);
  if (asInt(st.energy, 0) >= energyLimit) return 0;
  const recoverSec = Math.max(60, getRaidCfgVal(cfg, "energy_recover_time", 1800));
  const nextMs = asInt(st.energyRecoverMs, ms) + recoverSec * 1000;
  return Math.max(Math.floor(ms / 1000), Math.floor(nextMs / 1000));
}

function syncGlobalRank(ctx, st) {
  const ms = nowMs(ctx);
  const tk = todayKey(ms);
  const brief = safePlayerBrief(ctx.player);
  const { acc, ydb } = getDb(ctx.store);
  const pKey = String(brief.id);

  ydb.players[pKey] = {
    player_id: brief.id,
    server_id: asInt(ctx.player?.serverId, DEFAULT_SERVER_ID),
    name: brief.name,
    sex: brief.sex,
    lev: brief.level,
    fc: brief.fc,
    score: asInt(st.score, DEFAULT_BASE_SCORE),
    daily_score: asInt(st.dailyScore, 0),
    guild_id: brief.guildId,
    guild_name: brief.guildName,
    energy_spent_daily: asInt(st.energySpentDaily, 0),
    day_key: tk,
    updated_at: Math.floor(ms / 1000),
  };

  if (brief.guildId > 0) {
    const gKey = String(brief.guildId);
    const prevG = ydb.guilds[gKey] || {};
    const members = Object.values(ydb.players).filter((p) => asInt(p.guild_id, 0) === brief.guildId);
    const guildScore = members.reduce((sum, p) => sum + asInt(p.score, 0), 0);
    const guildEnergy = members.reduce((sum, p) => sum + (p.day_key === tk ? asInt(p.energy_spent_daily, 0) : 0), 0);
    ydb.guilds[gKey] = {
      guild_id: brief.guildId,
      server_id: asInt(ctx.player?.serverId, DEFAULT_SERVER_ID),
      name: brief.guildName || prevG.name || `联盟${brief.guildId}`,
      flag: asInt(prevG.flag, 1),
      score: guildScore,
      energy_spent_daily: guildEnergy,
      day_key: tk,
      logs: Array.isArray(prevG.logs) ? prevG.logs : [],
    };
  }

  saveGlobalDb(ctx.store, acc);
  return { acc, ydb };
}

function getPlayerRankInfo(ydb, playerId) {
  const sorted = Object.values(ydb.players || {})
    .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || asInt(a.player_id, 0) - asInt(b.player_id, 0));
  const idx = sorted.findIndex((p) => asInt(p.player_id, 0) === playerId);
  return { sorted, pos: idx >= 0 ? idx + 1 : 0 };
}

function getGuildRankInfo(ydb, guildId) {
  const sorted = Object.values(ydb.guilds || {})
    .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || asInt(a.guild_id, 0) - asInt(b.guild_id, 0));
  const idx = guildId > 0 ? sorted.findIndex((g) => asInt(g.guild_id, 0) === guildId) : -1;
  return { sorted, pos: idx >= 0 ? idx + 1 : 0 };
}

function buildEnemyList(ctx, st, cfg, ydb) {
  const count = Math.max(1, getRaidCfgVal(cfg, "e2n3emy_num", 3));
  const brief = safePlayerBrief(ctx.player);
  const myScore = Math.max(100, asInt(st.score, DEFAULT_BASE_SCORE));
  const myFc = Math.max(1000, brief.fc);
  const enemies = [];

  const realOthers = Object.values(ydb.players || {})
    .filter((p) => asInt(p.player_id, 0) > 0 && asInt(p.player_id, 0) !== brief.id)
    .slice(0, count);

  for (let i = 0; i < count; i++) {
    const idx = i + 1;
    const real = realOthers[i];
    if (real) {
      enemies.push({
        index: idx,
        robot: 0,
        player_id: toInt64Str(real.player_id),
        server_id: asInt(real.server_id, DEFAULT_SERVER_ID),
        name: real.name || `玩家${real.player_id}`,
        lev: asInt(real.lev, 1),
        score: asInt(real.score, DEFAULT_BASE_SCORE),
        rank: idx,
        fc: toInt64Str(real.fc || 1000),
        show: [{ key: 1, val: "1" }],
        add_score: Math.max(100, Math.floor(asInt(real.score, DEFAULT_BASE_SCORE) * 0.2)),
      });
    } else {
      const factor = 0.75 + i * 0.15;
      const botScore = Math.max(300, Math.floor(myScore * (0.85 + i * 0.1)));
      enemies.push({
        index: idx,
        robot: 1,
        player_id: toInt64Str(9000000 + idx),
        server_id: DEFAULT_SERVER_ID,
        name: `巡逻守卫${idx}`,
        lev: Math.max(1, brief.level - 1 + i),
        score: botScore,
        rank: 100 + idx * 7,
        fc: toInt64Str(Math.max(500, Math.floor(myFc * factor))),
        show: [{ key: 1, val: "1" }],
        add_score: Math.max(120, Math.floor(botScore * 0.2)),
      });
    }
  }
  return enemies;
}

function buildPlayerInfoReply(protocol, ctx, st, cfg, ydb) {
  const brief = safePlayerBrief(ctx.player);
  const ms = nowMs(ctx);
  const pRank = getPlayerRankInfo(ydb, brief.id);
  const gRank = getGuildRankInfo(ydb, brief.guildId);
  const danList = Object.entries(st.danList)
    .map(([baseId, num]) => ({ base_id: asInt(baseId, 0), num: asInt(num, 0) }))
    .filter((d) => d.base_id > 0 && d.num > 0)
    .sort((a, b) => a.base_id - b.base_id);

  return fillReply(protocol, 18201, {
    fc: toInt64Str(brief.fc),
    rank: pRank.pos,
    guild_rank: gRank.pos,
    score: asInt(st.score, DEFAULT_BASE_SCORE),
    daiy_score: asInt(st.dailyScore, 0),
    acc_score: asInt(st.accScore, 0),
    energy: asInt(st.energy, 0),
    energy_end_time: getEnergyEndTimeSec(st, cfg, ms),
    dan_list: danList,
    enemy_num: st.enemies.length,
    fail_time: asInt(st.failTime, 0),
  });
}

function buildTaskList(cfg, st, ydb, guildId, ms) {
  const sheet6 = cfg?.["6"] || {};
  const tk = todayKey(ms);
  const guildEntry = guildId > 0 ? ydb.guilds?.[String(guildId)] : null;
  const guildEnergy = guildEntry && guildEntry.day_key === tk ? asInt(guildEntry.energy_spent_daily, 0) : 0;

  return Object.entries(sheet6)
    .map(([idStr, row]) => {
      const id = asInt(idStr, 0);
      const target = parseTaskTarget(row);
      const type = asInt(row?.t2y3pe, 1);
      let value = 0;
      if (type === 1) value = asInt(st.energySpentDaily, 0);
      else if (type === 7) value = guildEnergy;
      else if (type === 5) value = asInt(st.chargeScoreDaily, 0);
      const claimed = Boolean(st.tasksClaimed[idStr]);
      const status = claimed ? 2 : value >= target ? 1 : 0;
      return {
        id,
        value: Math.min(value, target),
        target_value: target,
        status,
      };
    })
    .sort((a, b) => a.id - b.id);
}

function pickDanDrop(cfg, seed) {
  const ids = Object.keys(cfg?.["3"] || {})
    .map((k) => asInt(k, 0))
    .filter((id) => id > 0)
    .sort((a, b) => a - b);
  if (ids.length === 0) return DEFAULT_DAN_ID;
  return ids[Math.abs(seed) % Math.min(6, ids.length)];
}

function buildScaledDefHeroes(defPlayer, targetFc, config) {
  if (!defPlayer) return null;
  const list = ensureCore(defPlayer, config)?.core?.heroes?.list;
  if (!Array.isArray(list) || list.length === 0) return null;
  const slice = list.slice(0, 6);
  const fcs = slice.map((h) => Math.max(100, fromInt64(h?.f2c, 0) || heroPower(h || {}, config)));
  const rawTotal = fcs.reduce((s, v) => s + v, 0);
  if (targetFc > rawTotal && rawTotal > 0) {
    const ratio = targetFc / rawTotal;
    return slice.map((h, i) => ({ ...h, f2c: Math.max(100, Math.round(fcs[i] * ratio)) }));
  }
  return slice;
}

function resolveBattle(ctx, protocol, st, cfg, target, isSkip, isRevenge) {
  const cost = Math.max(1, getRaidCfgVal(cfg, "battle_energy_loss", 5));
  if (asInt(st.energy, 0) < cost) {
    return { ok: false, msg: "体力不足" };
  }
  const brief = safePlayerBrief(ctx.player);
  const enemyFc = Math.max(1, asInt(target.fc, 1000));
  const targetPid = asInt(target.player_id, 0);
  const isRobot = asInt(target.robot, 1) !== 0;
  const defPlayer = !isRobot && targetPid > 0 && ctx.store && typeof ctx.store.getPlayer === "function"
    ? ctx.store.getPlayer(targetPid)
    : null;
  const defHeroes = buildScaledDefHeroes(defPlayer, enemyFc, ctx.config);

  const { acc, ydb } = syncGlobalRank(ctx, st);
  const replayId = ydb.nextReplayId++;
  const maxRounds = Math.max(1, getRaidCfgVal(cfg, "round_max", 15));
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    atkFc: Math.max(100, brief.fc),
    defPlayer: defPlayer || undefined,
    defHeroes: defHeroes || undefined,
    enemyFc,
    enemyId: targetPid > 0 ? targetPid : 9000001,
    enemyName: target.name || "守卫",
    playId: replayId,
    battleType: 0,
    maxRounds,
  });
  const win = sim.win;
  const baseWinScore = Math.max(100, Math.min(
    getRaidCfgVal(cfg, "battle_max_score", 1000),
    asInt(target.add_score, getRaidCfgVal(cfg, "battle_score_per", 800)),
  ));
  const lossScore = Math.max(50, getRaidCfgVal(cfg, "loss_score", 150));
  const changeScore = win ? baseWinScore : Math.floor(lossScore * 0.25);

  st.energy = Math.max(0, asInt(st.energy, 0) - cost);
  st.energySpentDaily = asInt(st.energySpentDaily, 0) + cost;
  st.score = asInt(st.score, DEFAULT_BASE_SCORE) + changeScore;
  st.dailyScore = asInt(st.dailyScore, 0) + changeScore;
  st.accScore = asInt(st.accScore, 0) + changeScore;
  if (!win) {
    st.failTime = nowSec(ctx) + getRaidCfgVal(cfg, "def_fail_cd", 1200);
  }

  const rewards = [{ id: COIN_ITEM_ID, num: win ? 300 : 100 }];
  if (win) {
    const danId = pickDanDrop(cfg, st.accScore + asInt(target.index, 0));
    st.danList[String(danId)] = asInt(st.danList[String(danId)], 0) + 1;
    rewards.push({ id: danId, num: 1 });
  }
  grantItems(ctx, rewards);

  syncGlobalRank(ctx, st);
  const logIdx = ydb.nextLogIdx++;
  if (ydb.nextLogIdx > 32000) ydb.nextLogIdx = 1;

  const rewardProto = rewards.map((r) => ({ base_id: r.id, num: r.num }));
  const logEntry = {
    index: logIdx,
    msg: `${brief.name}${isRevenge ? "复仇" : "挑战"}${target.name || "守卫"}${win ? "胜利" : "惜败"}，积分+${changeScore}`,
    reward: rewardProto,
    type: win ? 1 : 2,
    battle: win ? 1 : 2,
    robot: asInt(target.robot, 1),
    player_id: toInt64Str(target.player_id),
    server_id: asInt(target.server_id, DEFAULT_SERVER_ID),
    name: target.name || "守卫",
    lev: asInt(target.lev, 1),
    score: asInt(target.score, DEFAULT_BASE_SCORE),
    add_score: Math.max(120, Math.floor(asInt(target.score, DEFAULT_BASE_SCORE) * 0.2)),
    fc: toInt64Str(enemyFc),
    show: [{ key: 1, val: "1" }],
  };
  const guildLogEntry = {
    msg: logEntry.msg,
    reward: rewardProto,
    player_id: toInt64Str(brief.id),
    name: brief.name,
    lev: brief.level,
    score: asInt(st.score, DEFAULT_BASE_SCORE),
    fc: toInt64Str(brief.fc),
    show: [{ key: 1, val: "1" }],
    type: win ? 1 : 2,
  };
  st.personalLogs.unshift(logEntry);
  if (st.personalLogs.length > MAX_LOGS) st.personalLogs.length = MAX_LOGS;
  st.guildLogs.unshift(guildLogEntry);
  if (st.guildLogs.length > MAX_LOGS) st.guildLogs.length = MAX_LOGS;
  if (brief.guildId > 0) {
    const gEntry = ydb.guilds[String(brief.guildId)];
    if (gEntry) {
      if (!Array.isArray(gEntry.logs)) gEntry.logs = [];
      gEntry.logs.unshift(guildLogEntry);
      if (gEntry.logs.length > MAX_LOGS) gEntry.logs.length = MAX_LOGS;
    }
  }
  saveGlobalDb(ctx.store, acc);

  if (!isRevenge) {
    st.enemies = st.enemies.filter((e) => asInt(e.index, -1) !== asInt(target.index, -2));
  }
  savePlayer(ctx);

  if (protocol.s1toc2.has(18208)) {
    ctx.send(30001, build30001Packet(sim, { battleType: 53 }));
    ctx.send(18208, fillReply(protocol, 18208, {
      score: toInt64Str(st.score),
      change_score: toInt64Str(changeScore),
      reward: rewardProto,
      replay_id: toInt64Str(sim.playId),
      battle_type: 53,
      result: win ? 1 : 2,
      round_end: sim.roundEnd,
      round_max: sim.roundMax,
      objects: sim.o2b3jects,
      p_stat: sim.p2_3stat,
      is_skip: isSkip ? 1 : 0,
    }));
  }
  ctx.send(18201, buildPlayerInfoReply(protocol, ctx, st, cfg, ydb));
  ctx.send(18202, fillReply(protocol, 18202, { enemy_list: st.enemies }));
  ctx.send(18217, fillReply(protocol, 18217, {
    score: toInt64Str(st.score),
    change_score: toInt64Str(changeScore),
  }));
  return { ok: true, win, changeScore };
}

export function buildYytxHandlers(protocol) {
  return [
    {
      id: 18200,
      status: "implemented",
      note: "yytx activity period window and open status",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        if (dirty) savePlayer(ctx);
        const win = getPeriodWindow(sec);
        ctx.send(18200, fillReply(protocol, 18200, {
          period_id: asInt(st.periodId, 1),
          open_day: getOpenDay(ctx.player, ms),
          status: 1,
          ad_time: 0,
          start_time: win.start,
          end_time: win.end,
        }));
      },
    },
    {
      id: 18201,
      status: "implemented",
      note: "yytx player state with energy recovery, hook score, and live rank",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        const { ydb } = syncGlobalRank(ctx, st);
        savePlayer(ctx);
        ctx.send(18201, buildPlayerInfoReply(protocol, ctx, st, cfg, ydb));
      },
    },
    {
      id: 18202,
      status: "implemented",
      note: "yytx current matched enemy list",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        ctx.send(18202, fillReply(protocol, 18202, { enemy_list: st.enemies }));
      },
    },
    {
      id: 18203,
      status: "implemented",
      note: "yytx match enemies from global DB plus scaled bots",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        const { ydb } = syncGlobalRank(ctx, st);
        if (st.enemies.length === 0) {
          st.enemies = buildEnemyList(ctx, st, cfg, ydb);
          savePlayer(ctx);
        } else if (dirty) {
          savePlayer(ctx);
        }
        ctx.send(18202, fillReply(protocol, 18202, { enemy_list: st.enemies }));
        ctx.send(18203, fillReply(protocol, 18203, { code: 1, msg: "匹配成功" }));
      },
    },
    {
      id: 18204,
      status: "implemented",
      note: "yytx attack enemy via simulateBattle() with real replay objects, p_stat, global rank and logs",
      fn: (ctx) => {
        const data = ctx.data || {};
        const index = asInt(data.index, 0);
        const playerId = toInt64Str(data.player_id);
        const isSkip = asInt(data.is_skip, 0);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        const target = st.enemies.find((e) => asInt(e.index, -1) === index);
        if (!target) {
          if (dirty) savePlayer(ctx);
          ctx.send(18204, fillReply(protocol, 18204, { code: 0, msg: "目标不存在", index, player_id: playerId }));
          return;
        }
        const res = resolveBattle(ctx, protocol, st, cfg, target, isSkip, false);
        if (!res.ok) {
          if (dirty) savePlayer(ctx);
          ctx.send(18204, fillReply(protocol, 18204, { code: 0, msg: res.msg, index, player_id: playerId }));
          return;
        }
        ctx.send(18204, fillReply(protocol, 18204, { code: 1, msg: "ok", index, player_id: target.player_id }));
      },
    },
    {
      id: 18205,
      status: "implemented",
      note: "yytx guild battle logs",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const brief = safePlayerBrief(ctx.player);
        let list = st.guildLogs;
        if (brief.guildId > 0) {
          const { ydb } = getDb(ctx.store);
          const gEntry = ydb.guilds[String(brief.guildId)];
          if (gEntry && Array.isArray(gEntry.logs) && gEntry.logs.length > 0) {
            list = gEntry.logs;
          }
        }
        ctx.send(18205, fillReply(protocol, 18205, { list }));
      },
    },
    {
      id: 18206,
      status: "implemented",
      note: "yytx personal battle logs",
      fn: (ctx) => {
        const data = ctx.data || {};
        const from = asInt(data.from, 1);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        ctx.send(18206, fillReply(protocol, 18206, { list: st.personalLogs, from }));
      },
    },
    {
      id: 18207,
      status: "implemented",
      note: "yytx revenge/log attack via simulateBattle() with real replay objects, p_stat, global rank and logs",
      fn: (ctx) => {
        const data = ctx.data || {};
        const index = asInt(data.index, 0);
        const playerId = toInt64Str(data.player_id);
        const isSkip = asInt(data.is_skip, 0);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        const target = st.personalLogs.find((e) => asInt(e.index, -1) === index);
        if (!target) {
          if (dirty) savePlayer(ctx);
          ctx.send(18207, fillReply(protocol, 18207, { code: 0, msg: "记录不存在", index, player_id: playerId }));
          return;
        }
        const res = resolveBattle(ctx, protocol, st, cfg, target, isSkip, true);
        if (!res.ok) {
          if (dirty) savePlayer(ctx);
          ctx.send(18207, fillReply(protocol, 18207, { code: 0, msg: res.msg, index, player_id: playerId }));
          return;
        }
        ctx.send(18207, fillReply(protocol, 18207, { code: 1, msg: "ok", index, player_id: target.player_id }));
      },
    },
    {
      id: 18209,
      status: "implemented",
      note: "yytx personal score ranking from global DB",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        const { sorted, pos } = getPlayerRankInfo(ydb, brief.id);
        const rankList = sorted.slice(0, 50).map((p) => ({
          player_id: toInt64Str(p.player_id),
          server_id: asInt(p.server_id, DEFAULT_SERVER_ID),
          name: p.name || `玩家${p.player_id}`,
          lev: asInt(p.lev, 1),
          show: [{ key: 1, val: 1 }],
          score: asInt(p.score, 0),
        }));
        ctx.send(18209, fillReply(protocol, 18209, {
          rank_list: rankList,
          pos,
          score: asInt(st.score, DEFAULT_BASE_SCORE),
        }));
      },
    },
    {
      id: 18210,
      status: "implemented",
      note: "yytx guild score ranking from global DB",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        const { sorted, pos } = getGuildRankInfo(ydb, brief.guildId);
        const myGuild = brief.guildId > 0 ? ydb.guilds?.[String(brief.guildId)] : null;
        const rankList = sorted.slice(0, 50).map((g) => ({
          guild_id: toInt64Str(g.guild_id),
          server_id: asInt(g.server_id, DEFAULT_SERVER_ID),
          name: g.name || `联盟${g.guild_id}`,
          flag: asInt(g.flag, 1),
          score: asInt(g.score, 0),
        }));
        ctx.send(18210, fillReply(protocol, 18210, {
          rank_list: rankList,
          pos,
          score: myGuild ? asInt(myGuild.score, 0) : 0,
        }));
      },
    },
    {
      id: 18211,
      status: "implemented",
      note: "yytx daily task list from raid_cfg[6] (syncs daily charge score from economy.recharge.orders)",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        if (dirty) savePlayer(ctx);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        ctx.send(18211, fillReply(protocol, 18211, {
          task_list: buildTaskList(cfg, st, ydb, brief.guildId, ms),
        }));
      },
    },
    {
      id: 18212,
      status: "implemented",
      note: "claim completed yytx task reward from raid_cfg[6]",
      fn: (ctx) => {
        const data = ctx.data || {};
        const taskId = asInt(data.task_id, 0);
        const ms = nowMs(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const key = String(taskId);
        const row = taskId > 0 && hasOwn(cfg?.["6"], key) ? cfg["6"][key] : null;
        if (!row) {
          ctx.send(18212, fillReply(protocol, 18212, { code: 0, msg: "任务不存在", task_id: taskId }));
          return;
        }
        const { st, dirty } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        const taskList = buildTaskList(cfg, st, ydb, brief.guildId, ms);
        const tEntry = taskList.find((t) => t.id === taskId);
        if (!tEntry || tEntry.status === 0) {
          if (dirty) savePlayer(ctx);
          ctx.send(18212, fillReply(protocol, 18212, { code: 0, msg: "任务未完成", task_id: taskId }));
          return;
        }
        if (tEntry.status === 2) {
          if (dirty) savePlayer(ctx);
          ctx.send(18212, fillReply(protocol, 18212, { code: 0, msg: "奖励已领取", task_id: taskId }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        st.tasksClaimed[key] = 1;
        savePlayer(ctx);
        ctx.send(18212, fillReply(protocol, 18212, { code: 1, msg: "领取成功", task_id: taskId }));
      },
    },
    {
      id: 18213,
      status: "implemented",
      note: "refresh yytx task list",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        if (dirty) savePlayer(ctx);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        ctx.send(18213, fillReply(protocol, 18213, {}));
        ctx.send(18211, fillReply(protocol, 18211, {
          task_list: buildTaskList(cfg, st, ydb, brief.guildId, ms),
        }));
      },
    },
    {
      id: 18215,
      status: "partial",
      note: "curated yytx item-exchange gift list (raid_cfg has no gift table)",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const list = DEFAULT_GIFTS.map((g) => ({
          ...g,
          count: asInt(st.giftBought[String(g.gift_id)], 0),
          is_buy: 1,
        }));
        ctx.send(18215, fillReply(protocol, 18215, { list }));
      },
    },
    {
      id: 18216,
      status: "partial",
      note: "buy curated yytx item-exchange gift with daily limit enforcement",
      fn: (ctx) => {
        const data = ctx.data || {};
        const giftId = asInt(data.gift_id, 0);
        const gift = DEFAULT_GIFTS.find((g) => g.gift_id === giftId);
        if (!gift) {
          ctx.send(18216, fillReply(protocol, 18216, { code: 0, msg: "礼包不存在", gift_id: giftId }));
          return;
        }
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        const key = String(giftId);
        const bought = asInt(st.giftBought[key], 0);
        if (bought >= gift.limit) {
          if (dirty) savePlayer(ctx);
          ctx.send(18216, fillReply(protocol, 18216, { code: 0, msg: "已达购买上限", gift_id: giftId }));
          return;
        }
        if (!spendItems(ctx, gift.loss.map((l) => ({ id: l.base_id, num: l.num })))) {
          if (dirty) savePlayer(ctx);
          ctx.send(18216, fillReply(protocol, 18216, { code: 0, msg: "消耗道具不足", gift_id: giftId }));
          return;
        }
        grantItems(ctx, gift.goods.map((g) => ({ id: g.base_id, num: g.num })));
        st.giftBought[key] = bought + 1;
        savePlayer(ctx);
        ctx.send(18216, fillReply(protocol, 18216, { code: 1, msg: "购买成功", gift_id: giftId }));
      },
    },
    {
      id: 18217,
      status: "implemented",
      note: "yytx score snapshot push/query",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        ctx.send(18217, fillReply(protocol, 18217, {
          score: toInt64Str(st.score),
          change_score: toInt64Str(0),
        }));
      },
    },
    {
      id: 18218,
      status: "implemented",
      note: "yytx guild member contribution list from global DB",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const { ydb } = syncGlobalRank(ctx, st);
        const brief = safePlayerBrief(ctx.player);
        const members = brief.guildId > 0
          ? Object.values(ydb.players)
              .filter((p) => asInt(p.guild_id, 0) === brief.guildId)
              .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0))
              .map((p) => ({
                player_id: toInt64Str(p.player_id),
                name: p.name || `玩家${p.player_id}`,
                sex: asInt(p.sex, 1),
                lev: asInt(p.lev, 1),
                post: 1,
                enter_time: asInt(p.updated_at, 0),
                last_logout: 0,
                status: 1,
                value: asInt(p.score, 0),
                daily_value: asInt(p.daily_score, 0),
                fc: toInt64Str(p.fc || 1000),
                active_lev: 1,
                show: [{ key: 1, val: 1 }],
                officer: 1,
                score: asInt(p.score, 0),
              }))
          : [];
        ctx.send(18218, fillReply(protocol, 18218, { members }));
      },
    },
    {
      id: 18219,
      status: "implemented",
      note: "yytx combat power change snapshot",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        const brief = safePlayerBrief(ctx.player);
        const fc1 = asInt(st.lastFc, brief.fc);
        const fc2 = brief.fc;
        st.lastFc = fc2;
        savePlayer(ctx);
        ctx.send(18219, fillReply(protocol, 18219, {
          fc1: toInt64Str(fc1),
          fc2: toInt64Str(fc2),
        }));
      },
    },
    {
      id: 18220,
      status: "implemented",
      note: "sync yytx passive hook score accrual",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        syncGlobalRank(ctx, st);
        savePlayer(ctx);
        ctx.send(18220, fillReply(protocol, 18220, {
          score: asInt(st.score, DEFAULT_BASE_SCORE),
          daiy_score: asInt(st.dailyScore, 0),
          acc_score: asInt(st.accScore, 0),
        }));
      },
    },
    {
      id: 18221,
      status: "implemented",
      note: "buy yytx energy using raid_cfg[1].energy_loss",
      fn: (ctx) => {
        const data = ctx.data || {};
        const num = asInt(data.num, 0);
        const ms = nowMs(ctx);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const energyLimit = getRaidCfgVal(cfg, "energy_limit", 30);
        const { st, dirty } = ensureYytxState(ctx.player, cfg, ms, ctx.config);
        if (num <= 0 || num > energyLimit) {
          if (dirty) savePlayer(ctx);
          ctx.send(18221, fillReply(protocol, 18221, { code: 0, msg: "购买数量无效" }));
          return;
        }
        if (asInt(st.energy, 0) + num > energyLimit) {
          if (dirty) savePlayer(ctx);
          ctx.send(18221, fillReply(protocol, 18221, { code: 0, msg: "超出体力上限" }));
          return;
        }
        const unitLoss = parseGoodsStr(cfg?.["1"]?.energy_loss?.v2a3lue || `{${ENERGY_ITEM_ID},1}`);
        const totalLoss = unitLoss.map((g) => ({ id: g.id, num: g.num * num }));
        if (!spendItems(ctx, totalLoss)) {
          if (dirty) savePlayer(ctx);
          ctx.send(18221, fillReply(protocol, 18221, { code: 0, msg: "道具不足" }));
          return;
        }
        st.energy = asInt(st.energy, 0) + num;
        if (st.energy >= energyLimit) st.energyRecoverMs = ms;
        savePlayer(ctx);
        ctx.send(18221, fillReply(protocol, 18221, { code: 1, msg: "购买成功" }));
      },
    },
    {
      id: 18222,
      status: "implemented",
      note: "lookup yytx challenge target list by log/enemy index",
      fn: (ctx) => {
        const data = ctx.data || {};
        const index = asInt(data.index, 0);
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        const fromLog = st.personalLogs.find((l) => asInt(l.index, -1) === index);
        const list = fromLog
          ? [{
              index: asInt(fromLog.index, index),
              robot: asInt(fromLog.robot, 1),
              player_id: toInt64Str(fromLog.player_id),
              server_id: asInt(fromLog.server_id, DEFAULT_SERVER_ID),
              name: fromLog.name || "守卫",
              lev: asInt(fromLog.lev, 1),
              score: asInt(fromLog.score, DEFAULT_BASE_SCORE),
              rank: 0,
              fc: toInt64Str(fromLog.fc),
              show: Array.isArray(fromLog.show) ? fromLog.show : [],
              add_score: asInt(fromLog.add_score, Math.max(120, Math.floor(asInt(fromLog.score, DEFAULT_BASE_SCORE) * 0.2))),
            }]
          : st.enemies.filter((e) => index === 0 || asInt(e.index, -1) === index);
        ctx.send(18222, fillReply(protocol, 18222, {
          index,
          enemy_list: list,
          code: list.length > 0 ? 1 : 0,
          msg: list.length > 0 ? "ok" : "未找到目标",
        }));
      },
    },
    {
      id: 18223,
      status: "implemented",
      note: "yytx event notifications list",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "raid_cfg") || {};
        const { st, dirty } = ensureYytxState(ctx.player, cfg, nowMs(ctx), ctx.config);
        if (dirty) savePlayer(ctx);
        ctx.send(18223, fillReply(protocol, 18223, { list: st.notifications }));
      },
    },
  ];
}

export function registerYytxJobs(scheduler, deps = {}) {
  if (!scheduler || typeof scheduler.registerJob !== "function") return;
  scheduler.registerJob("act-extra-a:yytx-daily-reset", {
    onDay: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const config = tickCtx.config || deps.config;
      const hub = tickCtx.hub || deps.hub;
      const protocol = tickCtx.protocol || deps.protocol;
      if (!store) return;
      const ms = tickCtx.nowMs || Date.now();
      const cfg = readConfig(config, "raid_cfg") || {};
      const { acc, ydb } = getDb(store);
      if (ydb.lastDailyReset === tickCtx.dayKey) return;
      ydb.lastDailyReset = tickCtx.dayKey;
      for (const p of Object.values(ydb.players || {})) {
        if (p && p.day_key !== tickCtx.dayKey) p.energy_spent_daily = 0;
      }
      for (const g of Object.values(ydb.guilds || {})) {
        if (g && g.day_key !== tickCtx.dayKey) g.energy_spent_daily = 0;
      }
      saveGlobalDb(store, acc);
      if (hub && typeof hub.forEachOnline === "function") {
        hub.forEachOnline((session) => {
          const { st } = ensureYytxState(session.player, cfg, ms, config);
          st.dayKey = tickCtx.dayKey;
          st.dailyScore = 0;
          st.energySpentDaily = 0;
          st.chargeScoreDaily = 0;
          st.tasksClaimed = {};
          st.lastHookMs = ms;
          for (const g of DEFAULT_GIFTS) {
            if (g.reset_type === 1) delete st.giftBought[String(g.gift_id)];
          }
          store.savePlayer(session.player);
          if (protocol && typeof hub.sendToPlayer === "function") {
            const reply = buildPlayerInfoReply(protocol, { player: session.player, config, now: ms }, st, cfg, ydb);
            hub.sendToPlayer(session.player.id, 18201, reply);
          }
        });
      }
    },
  });
}
