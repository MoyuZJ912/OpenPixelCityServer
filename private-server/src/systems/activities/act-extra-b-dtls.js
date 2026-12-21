// Activities Extra Batch B — dtlsctrl.ts（飞天/单骑跨服天梯联赛，16 协议）
// 32001/32015 走 simulateBattle() 真实多回合战斗模拟 + 排位互换/票据扣减/日志/奖励/32002 回包 + 32011 实时推送防守方红点。
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  canAffordItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import { ensureCore, bagCount, fromInt64, heroPower } from "../core/state.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";

const SYS_UID = "__xk_act_extra_b_system__";
const DB_FIELD = "actExtraBDb";
const PATH = "systems/activities/act-extra-b.js";
const MAX_LOGS = 30;

function parseNumArray(str) {
  if (typeof str !== "string") return [];
  try {
    const arr = JSON.parse(str);
    return Array.isArray(arr) ? arr.map((x) => toNum(x, 0)).filter((x) => x > 0) : [];
  } catch {
    return [];
  }
}

function parseRankAwardSheet(sheet) {
  return Object.values(sheet || {})
    .filter((r) => r && toNum(r.i2d, 0) > 0)
    .map((r) => ({
      id: toNum(r.i2d, 0),
      min_rank: toNum(r.m2i3n_rank, 1),
      max_rank: toNum(r.m2a3x_rank, 5000),
      items: parseGoodsStr(r.a2w3ard),
    }))
    .sort((a, b) => a.id - b.id);
}

function readDtlsCfg(config) {
  const cfg = readConfig(config, "feitian_victory_cfg") || {};
  const s1 = cfg["1"] || {};
  const s3 = cfg["3"] || {};
  const s5 = cfg["5"] || {};
  const s6 = cfg["6"] || {};
  const s7 = cfg["7"] || {};
  const v = (k, def) => {
    const row = s1[k];
    return row !== undefined && row !== null ? row.v2a3lue : def;
  };
  const buyCosts = {};
  for (const [k, r] of Object.entries(s6)) {
    const t = toNum(r?.t2i3mes ?? k, 0);
    if (t > 0) buyCosts[t] = Math.max(0, toNum(r.l2o3ss, 50));
  }
  const rankAwards = parseRankAwardSheet(s3);
  const seasonRankAwards = parseRankAwardSheet(s5);
  const dailyRankAwards = parseRankAwardSheet(s7);
  const winRand = parseGoodsStr(String(v("win_rand_awards", "[{[{5,2}],100}]")));
  const failRand = parseGoodsStr(String(v("fail_rand_awards", "[{[{5,2}],100}]")));
  return {
    freeTimes: Math.max(1, toNum(v("f2r3ee_times", 5), 5)),
    maxBuyTimes: Math.max(1, toNum(v("max_buy_times", 10), 10)),
    itemBaseId: toNum(v("item_base_id", 20120103), 20120103),
    kfRobotNum: Math.max(50, toNum(v("kf_robot_num", 5000), 5000)),
    challengeTop10NeedRank: Math.max(1, toNum(v("challenge_top_10_need_rank", 30), 30)),
    refreshCost: parseGoodsStr(String(v("r2e3fresh_cost", "{1,50}"))),
    skipOpen: Math.max(0, toNum(v("s2k3ip_open", 10), 10)),
    maxSweepTimes: Math.max(1, toNum(v("m2a3x_times", 5), 5)),
    winAwards: parseGoodsStr(String(v("win_awards", "[{5,22}]"))).concat(winRand.slice(0, 1)),
    failAwards: parseGoodsStr(String(v("fail_awards", "[{5,6}]"))).concat(failRand.slice(0, 1)),
    buyCosts,
    defaultBuyCost: Math.max(1, toNum(v("buy_cost", 100), 50)),
    rankAwards,
    dailyRankAwards,
    seasonRankAwards,
    robotUnits: parseNumArray(String(v("robot_unit_ids", "[]"))),
    robotFigures: parseNumArray(String(v("compete_robot_figure_list", "[]"))),
  };
}

function getShowNums(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .map((s) => ({ key: clampInt(s?.k2e3y ?? s?.key, 0, 32767), val: clampInt(s?.v2a3l ?? s?.val, 0, 4294967295) }))
    .filter((s) => s.key > 0);
}

function getHeroList(player) {
  const raw = player?.state?.core?.heroes;
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.list)) return raw.list;
  return [];
}

function getPosList(player) {
  const heroes = getHeroList(player);
  return heroes.slice(0, 6).map((h, i) => ({
    pos: i + 1,
    partner_id: toNum(h?.b2a3se_id ?? h?.base_id ?? h?.i2d, 0),
  })).filter((p) => p.partner_id > 0);
}

function makeRobot(rank, cfg) {
  const r = clampInt(rank, 1, cfg.kfRobotNum);
  const ratio = 1 - (r - 1) / cfg.kfRobotNum;
  const fc = Math.max(3000, Math.round(5000 + Math.pow(ratio, 3) * 800000));
  const lev = clampInt(30 + Math.round(ratio * 120), 30, 200);
  const fig = cfg.robotFigures.length > 0 ? cfg.robotFigures[(r - 1) % cfg.robotFigures.length] : 300010;
  const posList = [];
  for (let i = 0; i < Math.min(5, cfg.robotUnits.length); i++) {
    posList.push({ pos: i + 1, partner_id: cfg.robotUnits[(r + i) % cfg.robotUnits.length] });
  }
  return {
    id: 9000000 + r,
    name: `飞天守卫${r}`,
    server_id: 1,
    pt: "robot",
    lev,
    is_robot: 1,
    fc,
    guild_name: "",
    rank: r,
    show: fig ? [{ key: 1, val: fig }] : [],
    pos_list: posList,
  };
}

function ensureDtlsDb(store) {
  const { acc, db } = loadGlobalDb(store, SYS_UID, DB_FIELD, () => ({}));
  if (!db.dtls || typeof db.dtls !== "object") {
    db.dtls = {
      rankToId: {},
      idToRank: {},
      profiles: {},
      likes: {},
      logs: {},
      defLogUnread: {},
      nextRecordId: 10001,
      nextReplayId: 20001,
      startTime: 0,
    };
  }
  const ddb = db.dtls;
  if (!ddb.rankToId || typeof ddb.rankToId !== "object") ddb.rankToId = {};
  if (!ddb.idToRank || typeof ddb.idToRank !== "object") ddb.idToRank = {};
  if (!ddb.profiles || typeof ddb.profiles !== "object") ddb.profiles = {};
  if (!ddb.likes || typeof ddb.likes !== "object") ddb.likes = {};
  if (!ddb.logs || typeof ddb.logs !== "object") ddb.logs = {};
  if (!ddb.defLogUnread || typeof ddb.defLogUnread !== "object") ddb.defLogUnread = {};
  if (!ddb.startTime) ddb.startTime = Math.floor(Date.now() / 1000);
  return { acc, ddb };
}

function syncPlayerInDb(ddb, player, cfg) {
  const brief = safePlayerBrief(player);
  if (brief.id <= 0) return cfg.kfRobotNum;
  const pid = String(brief.id);
  ddb.profiles[pid] = {
    id: brief.id,
    name: brief.name,
    server_id: Math.max(1, toNum(player?.state?.core?.serverId ?? player?.state?.core?.profile?.s2r3v_id, 1)),
    pt: "local",
    lev: brief.level,
    is_robot: 0,
    fc: brief.fc,
    guild_name: brief.guildName || "",
    show: getShowNums(player),
    pos_list: getPosList(player),
  };
  let rank = toNum(ddb.idToRank[pid], 0);
  if (rank <= 0) {
    // 找一个未被真实玩家占用的末尾排名（从 cfg.kfRobotNum 向下）
    rank = cfg.kfRobotNum;
    while (rank > 1 && ddb.rankToId[String(rank)]) rank--;
    ddb.idToRank[pid] = rank;
    ddb.rankToId[String(rank)] = brief.id;
  }
  return rank;
}

function getOccupantByRank(ddb, rank, cfg) {
  const pid = ddb.rankToId[String(rank)];
  if (pid !== undefined && pid !== null) {
    const prof = ddb.profiles[String(pid)];
    if (prof) return { ...prof, rank, is_robot: 0 };
  }
  return makeRobot(rank, cfg);
}

function getTargetByIdOrRank(ddb, id, rank, cfg) {
  if (id > 0 && ddb.profiles[String(id)]) {
    const prof = ddb.profiles[String(id)];
    const r = toNum(ddb.idToRank[String(id)], rank || cfg.kfRobotNum);
    return { ...prof, rank: r, is_robot: 0 };
  }
  if (id > 9000000 && id <= 9000000 + cfg.kfRobotNum) {
    const r = id - 9000000;
    return getOccupantByRank(ddb, r, cfg);
  }
  if (rank >= 1 && rank <= cfg.kfRobotNum) {
    return getOccupantByRank(ddb, rank, cfg);
  }
  return null;
}

function getDtlsState(ctx, cfg) {
  const ms = nowMs(ctx);
  const dk = todayKey(ms);
  const extraB = getBucket(ctx.player, "activities", "extraB", () => ({}));
  let playerDirty = false;
  if (!extraB.dtls || typeof extraB.dtls !== "object") {
    extraB.dtls = {
      day: "",
      fight_times: cfg.freeTimes,
      buy_times: 0,
      is_def_log: 0,
      is_skip: 0,
      award_list: [],
      battle_times: 0,
      old_max_rank: cfg.kfRobotNum,
      liked_list: [],
      left_like: 1,
      cached_ranks: [],
    };
    playerDirty = true;
  }
  const st = extraB.dtls;
  const { acc, ddb } = ensureDtlsDb(ctx.store);
  const rank = syncPlayerInDb(ddb, ctx.player, cfg);
  if (!Array.isArray(st.award_list)) { st.award_list = []; playerDirty = true; }
  if (!Array.isArray(st.liked_list)) { st.liked_list = []; playerDirty = true; }
  if (!Array.isArray(st.cached_ranks)) { st.cached_ranks = []; playerDirty = true; }
  if (!st.old_max_rank || rank < st.old_max_rank) { st.old_max_rank = rank; playerDirty = true; }
  const unread = ddb.defLogUnread[String(toNum(ctx.player?.id, 0))] ? 1 : 0;
  if (st.is_def_log !== unread) { st.is_def_log = unread; playerDirty = true; }

  const { core } = ensureCore(ctx.player, ctx.config);
  if (st.day !== dk) {
    st.day = dk;
    st.buy_times = 0;
    st.liked_list = [];
    st.left_like = 1;
    const curTickets = bagCount(core, cfg.itemBaseId);
    if (curTickets < cfg.freeTimes) {
      grantItems(ctx, [{ id: cfg.itemBaseId, num: cfg.freeTimes - curTickets }]);
    }
    st.fight_times = Math.max(cfg.freeTimes, bagCount(core, cfg.itemBaseId));
    playerDirty = true;
  } else {
    st.fight_times = bagCount(core, cfg.itemBaseId);
  }
  if (playerDirty) savePlayer(ctx);
  saveGlobalDb(ctx.store, acc);
  return { st, acc, ddb, rank, core };
}

function buildEnemyRanks(myRank, cfg) {
  const ranks = new Set();
  if (myRank <= 5) {
    for (let r = 1; r <= 5; r++) if (r !== myRank) ranks.add(r);
  } else {
    const step = Math.max(1, Math.floor(myRank * 0.08));
    for (let i = 1; i <= 4; i++) {
      const cand = clampInt(myRank - step * i, 1, myRank - 1);
      ranks.add(cand);
    }
    let fill = myRank - 1;
    while (ranks.size < 4 && fill >= 1) {
      ranks.add(fill--);
    }
  }
  return [...ranks].sort((a, b) => a - b).slice(0, 5);
}

function canChallengeRank(myRank, targetRank, cfg) {
  if (targetRank === myRank) return 0;
  if (targetRank <= 10 && myRank > cfg.challengeTop10NeedRank) return 0;
  return 1;
}

function formatEnemy(occ, myRank, cfg) {
  return {
    id: occ.id,
    name: occ.name,
    server_id: occ.server_id || 1,
    is_robot: occ.is_robot ? 1 : 0,
    fc: occ.fc || 1000,
    rank: occ.rank,
    show: Array.isArray(occ.show) ? occ.show : [],
    can_challenge: canChallengeRank(myRank, occ.rank, cfg),
  };
}

function appendLog(ddb, playerId, entry) {
  const key = String(playerId);
  if (!Array.isArray(ddb.logs[key])) ddb.logs[key] = [];
  ddb.logs[key].unshift(entry);
  if (ddb.logs[key].length > MAX_LOGS) ddb.logs[key].length = MAX_LOGS;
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

function resolveDtlsBattle(ctx, protocol, target, st, acc, ddb, myRank, cfg, logEntryForRevenge = null) {
  const brief = safePlayerBrief(ctx.player);
  const myProf = ddb.profiles[String(brief.id)] || {
    id: brief.id,
    name: brief.name,
    server_id: Math.max(1, toNum(ctx.player?.state?.core?.serverId, 1)),
    lev: brief.level,
    fc: brief.fc,
    show: getShowNums(ctx.player),
  };
  const myFc = Math.max(1, toNum(myProf.fc, 1000));
  const targetFc = Math.max(1, toNum(target.fc, 1000));
  const defPlayer = !target.is_robot && target.id > 0 && ctx.store && typeof ctx.store.getPlayer === "function"
    ? ctx.store.getPlayer(target.id)
    : null;
  const defHeroes = buildScaledDefHeroes(defPlayer, targetFc, ctx.config);
  const replayId = ddb.nextReplayId++;
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    atkFc: myFc,
    defPlayer: defPlayer || undefined,
    defHeroes: defHeroes || undefined,
    enemyFc: targetFc,
    enemyId: target.id,
    enemyName: target.name,
    playId: replayId,
    battleType: 1,
    maxRounds: 15,
  });
  const win = sim.win;
  const oldRank = myRank;
  let newRank = myRank;

  if (win && target.rank < myRank) {
    newRank = target.rank;
    ddb.idToRank[String(brief.id)] = newRank;
    ddb.rankToId[String(newRank)] = brief.id;
    if (!target.is_robot && target.id > 0) {
      ddb.idToRank[String(target.id)] = oldRank;
      ddb.rankToId[String(oldRank)] = target.id;
    } else {
      delete ddb.rankToId[String(oldRank)];
    }
    if (newRank < st.old_max_rank) st.old_max_rank = newRank;
  }

  const awards = win ? cfg.winAwards : cfg.failAwards;
  grantItems(ctx, awards);
  st.battle_times = toNum(st.battle_times, 0) + 1;

  const { core } = ensureCore(ctx.player, ctx.config);
  st.fight_times = bagCount(core, cfg.itemBaseId);

  const recordId = ddb.nextRecordId++;
  const sec = nowSec(ctx);

  const baseLog = {
    result: win ? 1 : 0,
    record_id: recordId,
    id: brief.id,
    server_id: myProf.server_id || 1,
    name: myProf.name,
    lev: myProf.lev || 1,
    atk_rank: newRank,
    def_rank: target.is_robot ? target.rank : (win && target.rank < oldRank ? oldRank : target.rank),
    show: myProf.show || [],
    fc: myFc,
    def_is_robot: target.is_robot ? 1 : 0,
    is_revenge: 0,
    sec,
    def_id: target.id,
    def_server_id: target.server_id || 1,
    def_name: target.name,
    def_lev: target.lev || 1,
    def_show: target.show || [],
    def_fc: targetFc,
  };
  if (logEntryForRevenge) {
    logEntryForRevenge.is_revenge = 1;
  }
  appendLog(ddb, brief.id, { ...baseLog, log_type: 1 });
  const notifyRealDefender = !target.is_robot && target.id > 0;
  if (notifyRealDefender) {
    appendLog(ddb, target.id, { ...baseLog, log_type: 2 });
    ddb.defLogUnread[String(target.id)] = 1;
    if (defPlayer?.state?.activities?.extraB?.dtls) {
      defPlayer.state.activities.extraB.dtls.is_def_log = 1;
      if (ctx.store && typeof ctx.store.savePlayer === "function") ctx.store.savePlayer(defPlayer);
    }
  }

  saveGlobalDb(ctx.store, acc);
  savePlayer(ctx);

  // 实时推送 32011 防守战报红点通知在线防守方（官方 dtlsctrl.rv32011 设置 DTLS_LOG 红点）
  if (notifyRealDefender && ctx.hub && typeof ctx.hub.sendToPlayer === "function") {
    ctx.hub.sendToPlayer(target.id, 32011, { code: 1 });
  }

  // 推送 30001 + 32002 结算包
  if (typeof ctx.send === "function") {
    ctx.send(30001, build30001Packet(sim, { battleType: 35 }));
  }
  const pushProto = protocol || ctx.proto;
  const push32002 = fillReply(pushProto, 32002, {
    battle_type: 35,
    id: target.id,
    result: win ? 1 : 0,
    atk_show: myProf.show || [],
    server_id: myProf.server_id || 1,
    fc: myFc,
    name: myProf.name,
    rank: newRank,
    old_rank: oldRank,
    def_show: target.show || [],
    server_id2: target.server_id || 1,
    fc2: targetFc,
    name2: target.name,
    reward: awards.map((a) => ({ base_id: a.id, num: a.num })),
    battle_times: st.battle_times,
    fight_times: st.fight_times,
    replay_id: sim.playId,
    objects: sim.o2b3jects,
    p_stat: sim.p2_3stat,
    result_type: win ? 1 : 2,
    round_end: sim.roundEnd,
    max_round: sim.roundMax,
  });
  if (push32002 && typeof ctx.send === "function") {
    ctx.send(32002, push32002);
  }
  return { win, newRank, oldRank, awards };
}

export function buildDtlsHandlers(protocol) {
  return [
    {
      id: 32001,
      status: "implemented",
      path: PATH,
      note: "挑战对手（simulateBattle多回合战报+排位互换/扣票/发奖/日志/32002回包/32011实时推送防守方红点）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, acc, ddb, rank } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        const targetRank = toNum(ctx.data?.rank, 0);
        const target = getTargetByIdOrRank(ddb, targetId, targetRank, cfg);
        if (!target) return fillReply(protocol, 32001, { code: 0, msg: "目标不存在" });
        if (target.id === toNum(ctx.player?.id, 0) || target.rank === rank) {
          return fillReply(protocol, 32001, { code: 0, msg: "不能挑战自己" });
        }
        if (!canChallengeRank(rank, target.rank, cfg)) {
          return fillReply(protocol, 32001, { code: 0, msg: "排名不足，无法挑战前十名" });
        }
        if (!spendItems(ctx, [{ id: cfg.itemBaseId, num: 1 }])) {
          return fillReply(protocol, 32001, { code: 0, msg: "挑战令不足" });
        }
        resolveDtlsBattle(ctx, protocol, target, st, acc, ddb, rank, cfg, null);
        return fillReply(protocol, 32001, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32003,
      status: "implemented",
      path: PATH,
      note: "刷新挑战对手列表（扣刷新星钻）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, ddb, rank } = getDtlsState(ctx, cfg);
        if (cfg.refreshCost.length > 0 && !spendItems(ctx, cfg.refreshCost)) {
          return fillReply(protocol, 32003, { code: 0, msg: "货币不足", rank, enemy_list: [] });
        }
        const ranks = buildEnemyRanks(rank, cfg);
        st.cached_ranks = ranks;
        const enemyList = ranks.map((r) => formatEnemy(getOccupantByRank(ddb, r, cfg), rank, cfg));
        savePlayer(ctx);
        return fillReply(protocol, 32003, { code: 1, msg: "ok", rank, enemy_list: enemyList });
      },
    },
    {
      id: 32004,
      status: "implemented",
      path: PATH,
      note: "查看对手阵容信息",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { ddb } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        const targetRank = toNum(ctx.data?.rank, 0);
        const occ = getTargetByIdOrRank(ddb, targetId, targetRank, cfg);
        if (!occ) return fillReply(protocol, 32004, { code: 0, msg: "玩家不存在" });
        return fillReply(protocol, 32004, {
          code: 1,
          msg: "ok",
          id: occ.id,
          name: occ.name,
          server_id: occ.server_id || 1,
          pt: occ.pt || "local",
          lev: occ.lev || 1,
          fc: occ.fc || 1000,
          guild_name: occ.guild_name || "",
          show: occ.show || [],
          pos_list: occ.pos_list || [],
        });
      },
    },
    {
      id: 32007,
      status: "implemented",
      path: PATH,
      note: "购买挑战次数/挑战令（按阶梯表扣星钻）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, core } = getDtlsState(ctx, cfg);
        const times = toNum(ctx.data?.times, 0);
        if (times <= 0) {
          return fillReply(protocol, 32007, {
            code: 0,
            msg: "购买数量无效",
            fight_times: st.fight_times,
            buy_times: st.buy_times,
            left_buy_times: Math.max(0, cfg.maxBuyTimes - st.buy_times),
          });
        }
        if (st.buy_times + times > cfg.maxBuyTimes) {
          return fillReply(protocol, 32007, {
            code: 0,
            msg: "超过今日购买上限",
            fight_times: st.fight_times,
            buy_times: st.buy_times,
            left_buy_times: Math.max(0, cfg.maxBuyTimes - st.buy_times),
          });
        }
        let diamondCost = 0;
        for (let i = 1; i <= times; i++) {
          diamondCost += cfg.buyCosts[st.buy_times + i] ?? cfg.defaultBuyCost;
        }
        if (diamondCost > 0 && !spendItems(ctx, [{ id: 1, num: diamondCost }])) {
          return fillReply(protocol, 32007, {
            code: 0,
            msg: "星钻不足",
            fight_times: st.fight_times,
            buy_times: st.buy_times,
            left_buy_times: Math.max(0, cfg.maxBuyTimes - st.buy_times),
          });
        }
        grantItems(ctx, [{ id: cfg.itemBaseId, num: times }]);
        st.buy_times += times;
        st.fight_times = bagCount(core, cfg.itemBaseId);
        savePlayer(ctx);
        return fillReply(protocol, 32007, {
          code: 1,
          msg: "ok",
          fight_times: st.fight_times,
          buy_times: st.buy_times,
          left_buy_times: Math.max(0, cfg.maxBuyTimes - st.buy_times),
        });
      },
    },
    {
      id: 32010,
      status: "implemented",
      path: PATH,
      note: "查询战报日志",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { ddb } = getDtlsState(ctx, cfg);
        const type = toNum(ctx.data?.type, 1);
        const pid = String(toNum(ctx.player?.id, 0));
        const all = Array.isArray(ddb.logs[pid]) ? ddb.logs[pid] : [];
        const filtered = type === 2
          ? all.filter((l) => l.log_type === 2)
          : all;
        return fillReply(protocol, 32010, { type, log_list: filtered });
      },
    },
    {
      id: 32012,
      status: "implemented",
      path: PATH,
      note: "清除防守战报红点",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, acc, ddb } = getDtlsState(ctx, cfg);
        st.is_def_log = 0;
        delete ddb.defLogUnread[String(toNum(ctx.player?.id, 0))];
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32012, { code: 1 });
      },
    },
    {
      id: 32013,
      status: "implemented",
      path: PATH,
      note: "复仇前置校验",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { ddb } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        if (!targetId || targetId === toNum(ctx.player?.id, 0)) {
          return fillReply(protocol, 32013, { code: 0, msg: "无效目标", id: targetId });
        }
        if (!canAffordItems(ctx, [{ id: cfg.itemBaseId, num: 1 }])) {
          return fillReply(protocol, 32013, { code: 0, msg: "挑战令不足", id: targetId });
        }
        const occ = getTargetByIdOrRank(ddb, targetId, 0, cfg);
        if (!occ) return fillReply(protocol, 32013, { code: 0, msg: "目标不存在", id: targetId });
        return fillReply(protocol, 32013, { code: 1, msg: "ok", id: targetId });
      },
    },
    {
      id: 32015,
      status: "implemented",
      path: PATH,
      note: "执行复仇（simulateBattle多回合战报+日志状态/排位/扣票/32002回包/32011实时推送防守方红点）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, acc, ddb, rank } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        const recordId = toNum(ctx.data?.record_id, 0);
        const pid = String(toNum(ctx.player?.id, 0));
        const logs = Array.isArray(ddb.logs[pid]) ? ddb.logs[pid] : [];
        const logEntry = logs.find((l) => toNum(l.record_id, 0) === recordId && l.log_type === 2);
        if (!logEntry) return fillReply(protocol, 32015, { code: 0, msg: "战报不存在" });
        if (targetId > 0 && targetId !== toNum(logEntry.id, 0)) {
          return fillReply(protocol, 32015, { code: 0, msg: "战报与目标不匹配" });
        }
        if (logEntry.is_revenge) return fillReply(protocol, 32015, { code: 0, msg: "已复仇" });
        const target = getTargetByIdOrRank(ddb, targetId || toNum(logEntry.id, 0), toNum(logEntry.atk_rank, 0), cfg);
        if (!target) return fillReply(protocol, 32015, { code: 0, msg: "目标不存在" });
        if (!spendItems(ctx, [{ id: cfg.itemBaseId, num: 1 }])) {
          return fillReply(protocol, 32015, { code: 0, msg: "挑战令不足" });
        }
        resolveDtlsBattle(ctx, protocol, target, st, acc, ddb, rank, cfg, logEntry);
        return fillReply(protocol, 32015, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32016,
      status: "implemented",
      path: PATH,
      note: "挑战前置校验（含前十限制与票据校验）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { ddb, rank } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        const targetRank = toNum(ctx.data?.rank, 0);
        const target = getTargetByIdOrRank(ddb, targetId, targetRank, cfg);
        if (!target) return fillReply(protocol, 32016, { code: 0, msg: "目标不存在", id: targetId });
        if (target.id === toNum(ctx.player?.id, 0) || target.rank === rank) {
          return fillReply(protocol, 32016, { code: 0, msg: "不能挑战自己", id: targetId });
        }
        if (!canChallengeRank(rank, target.rank, cfg)) {
          return fillReply(protocol, 32016, { code: 0, msg: "排名不足，无法挑战前十名", id: targetId });
        }
        if (!canAffordItems(ctx, [{ id: cfg.itemBaseId, num: 1 }])) {
          return fillReply(protocol, 32016, { code: 0, msg: "挑战令不足", id: targetId });
        }
        return fillReply(protocol, 32016, { code: 1, msg: "ok", id: target.id });
      },
    },
    {
      id: 32017,
      status: "implemented",
      path: PATH,
      note: "前三名榜单与点赞状态",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, ddb } = getDtlsState(ctx, cfg);
        const list = [1, 2, 3].map((r) => {
          const occ = getOccupantByRank(ddb, r, cfg);
          return {
            rank: r,
            id: occ.id,
            name: occ.name,
            server_id: occ.server_id || 1,
            show: occ.show || [],
            fc: occ.fc || 1000,
            like_count: toNum(ddb.likes[String(occ.id)], 0),
          };
        });
        return fillReply(protocol, 32017, {
          list,
          liked_list: st.liked_list.map((id) => ({ id })),
          left_like: st.left_like,
          start_time: ddb.startTime,
        });
      },
    },
    {
      id: 32018,
      status: "implemented",
      path: PATH,
      note: "设置跳过战斗开关",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st } = getDtlsState(ctx, cfg);
        const isSkip = toNum(ctx.data?.is_skip, 0) ? 1 : 0;
        if (isSkip === 1 && toNum(st.battle_times, 0) < cfg.skipOpen) {
          return fillReply(protocol, 32018, { code: 0, msg: `挑战${cfg.skipOpen}次后开启跳过`, is_skip: st.is_skip });
        }
        st.is_skip = isSkip;
        savePlayer(ctx);
        return fillReply(protocol, 32018, { code: 1, msg: "ok", is_skip: st.is_skip });
      },
    },
    {
      id: 32019,
      status: "implemented",
      path: PATH,
      note: "领取最高排名成就奖励（幂等，num=0 一键领取）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st } = getDtlsState(ctx, cfg);
        const num = toNum(ctx.data?.num, 0);
        const bestRank = toNum(st.old_max_rank, 0);
        if (bestRank <= 0) {
          return fillReply(protocol, 32019, { code: 0, msg: "暂无可领取奖励", award_list: [] });
        }
        const claimed = new Set(st.award_list.map((x) => toNum(x, 0)));
        const newly = [];
        const itemsToGrant = [];
        for (const tier of cfg.rankAwards) {
          if (num > 0 && tier.id !== num) continue;
          if (claimed.has(tier.id)) continue;
          if (bestRank <= tier.max_rank) {
            claimed.add(tier.id);
            st.award_list.push(tier.id);
            newly.push({ num: tier.id });
            itemsToGrant.push(...tier.items);
          }
        }
        if (newly.length === 0) {
          return fillReply(protocol, 32019, { code: 0, msg: "暂无可领取奖励", award_list: [] });
        }
        grantItems(ctx, itemsToGrant);
        st.award_list.sort((a, b) => a - b);
        savePlayer(ctx);
        return fillReply(protocol, 32019, { code: 1, msg: "ok", award_list: newly });
      },
    },
    {
      id: 32020,
      status: "implemented",
      path: PATH,
      note: "查询当前排名",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { rank } = getDtlsState(ctx, cfg);
        return fillReply(protocol, 32020, { rank });
      },
    },
    {
      id: 32021,
      status: "implemented",
      path: PATH,
      note: "查询历史最高排名与当前排名",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, rank } = getDtlsState(ctx, cfg);
        return fillReply(protocol, 32021, { old_rank: st.old_max_rank, rank });
      },
    },
    {
      id: 32022,
      status: "implemented",
      path: PATH,
      note: "查询历史最高排名",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st } = getDtlsState(ctx, cfg);
        return fillReply(protocol, 32022, { old_rank: st.old_max_rank });
      },
    },
    {
      id: 32023,
      status: "implemented",
      path: PATH,
      note: "扫荡对手（扣票发奖累加挑战次数）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const { st, ddb, rank } = getDtlsState(ctx, cfg);
        const targetId = toNum(ctx.data?.id, 0);
        const targetRank = toNum(ctx.data?.rank, 0);
        const times = toNum(ctx.data?.times, 0);
        if (times <= 0 || times > cfg.maxSweepTimes) {
          return fillReply(protocol, 32023, { code: 0, msg: "扫荡次数无效", times: 0 });
        }
        const occ = getTargetByIdOrRank(ddb, targetId, targetRank, cfg);
        if (!occ || occ.id === toNum(ctx.player?.id, 0) || occ.rank === rank) {
          return fillReply(protocol, 32023, { code: 0, msg: "无效目标", times: 0 });
        }
        if (!canChallengeRank(rank, occ.rank, cfg)) {
          return fillReply(protocol, 32023, { code: 0, msg: "排名不足，无法扫荡前十名", times: 0 });
        }
        if (!spendItems(ctx, [{ id: cfg.itemBaseId, num: times }])) {
          return fillReply(protocol, 32023, { code: 0, msg: "挑战令不足", times: 0 });
        }
        const awards = cfg.winAwards.map((a) => ({ id: a.id, num: a.num * times }));
        grantItems(ctx, awards);
        st.battle_times = toNum(st.battle_times, 0) + times;
        const { core } = ensureCore(ctx.player, ctx.config);
        st.fight_times = bagCount(core, cfg.itemBaseId);
        savePlayer(ctx);
        return fillReply(protocol, 32023, { code: 1, msg: "ok", times });
      },
    },
  ];
}

function findRankAwardTier(tiers, rank) {
  for (const t of tiers) {
    if (rank >= t.min_rank && rank <= t.max_rank) return t;
  }
  return null;
}

export function registerDtlsJobs(scheduler, deps = {}) {
  if (!scheduler || typeof scheduler.registerJob !== "function") return;
  scheduler.registerJob("act-extra-b:dtls-reset", {
    onDay: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const config = tickCtx.config || deps.config;
      if (!store) return;
      const cfg = readDtlsCfg(config);
      const { acc, ddb } = ensureDtlsDb(store);
      if (ddb.lastDailyReset === tickCtx.dayKey) return;
      ddb.lastDailyReset = tickCtx.dayKey;
      for (const pidStr of Object.keys(ddb.profiles || {})) {
        const player = store.getPlayer(toNum(pidStr, 0));
        if (!player) continue;
        const rank = toNum(ddb.idToRank[pidStr], cfg.kfRobotNum);
        const tier = findRankAwardTier(cfg.dailyRankAwards, rank);
        const pCtx = { player, store, config };
        if (tier && tier.items.length > 0) grantItems(pCtx, tier.items);
        const st = player.state?.activities?.extraB?.dtls;
        if (st && typeof st === "object") {
          st.day = tickCtx.dayKey;
          st.buy_times = 0;
          st.liked_list = [];
          st.left_like = 1;
          const { core } = ensureCore(player, config);
          const curTickets = bagCount(core, cfg.itemBaseId);
          if (curTickets < cfg.freeTimes) {
            grantItems(pCtx, [{ id: cfg.itemBaseId, num: cfg.freeTimes - curTickets }]);
          }
          st.fight_times = Math.max(cfg.freeTimes, bagCount(core, cfg.itemBaseId));
        }
        store.savePlayer(player);
      }
      saveGlobalDb(store, acc);
    },
    onWeek: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const config = tickCtx.config || deps.config;
      if (!store) return;
      const cfg = readDtlsCfg(config);
      const { acc, ddb } = ensureDtlsDb(store);
      if (ddb.lastSeasonWeek === tickCtx.weekKey) return;
      ddb.lastSeasonWeek = tickCtx.weekKey;
      for (const pidStr of Object.keys(ddb.profiles || {})) {
        const player = store.getPlayer(toNum(pidStr, 0));
        if (!player) continue;
        const rank = toNum(ddb.idToRank[pidStr], cfg.kfRobotNum);
        const tier = findRankAwardTier(cfg.seasonRankAwards, rank);
        if (tier && tier.items.length > 0) {
          grantItems({ player, store, config }, tier.items);
          store.savePlayer(player);
        }
      }
      ddb.likes = {};
      ddb.startTime = tickCtx.nowSec || Math.floor(Date.now() / 1000);
      saveGlobalDb(store, acc);
    },
  });
}
