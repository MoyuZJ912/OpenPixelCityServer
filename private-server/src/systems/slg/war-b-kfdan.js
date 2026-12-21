// SLG War Batch B · 跨服段位赛（kfdanctrl.ts — 14 条 C->S 协议）
// 协议范围：21700-21713
// 成功约定：c2o3de = 1 成功，c2o3de = 0 失败（并附 m2s3g）。
import {
  asInt,
  clampInt,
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
  todayKey,
  toInt64Str,
  toNum,
  weekKey,
} from "../ext-helpers.js";
import { simulateBattle } from "../battle/engine.js";

const DEFAULT_PATH = "systems/slg/war-b.js";
const GLOBAL_SYS_UID = "__xk_slg_war_b_system__";
const GLOBAL_DB_FIELD = "slgWarBDb";
const WEEK_SEC = 7 * 24 * 60 * 60;

function pushIfExists(ctx, protocol, id, payload) {
  if (!protocol?.s1toc2?.has(id) || typeof ctx?.send !== "function") return;
  const filled = fillReply(protocol, id, payload);
  if (filled) ctx.send(id, filled);
}

function getCfg(config) {
  const raw = readConfig(config, "s4t5age_race_cfg") || {};
  return {
    consts: raw[1] || {},
    races: raw[4] || {},
    rankAwards: raw[5] || {},
    tasks: raw[6] || {},
  };
}

function cfgVal(consts, key, fallback) {
  const entry = consts && consts[key];
  if (entry && entry.v2a3l !== undefined) return entry.v2a3l;
  return fallback;
}

function loadWarBDb(store) {
  return loadGlobalDb(store, GLOBAL_SYS_UID, GLOBAL_DB_FIELD, () => ({
    version: 1,
    kfdan: { seasonKey: "", players: {}, logs: [], replays: {}, nextReplayId: 1 },
    jzhy: { seasonId: 1, bossScores: {}, bossRecords: [], nextReplayId: 1 },
  }));
}

function ensureKfdanState(ctx) {
  const { acc, db } = loadWarBDb(ctx.store);
  const wKey = weekKey(nowMs(ctx));
  const dKey = todayKey(nowMs(ctx));
  const cfg = getCfg(ctx.config);
  const baseScore = toNum(cfgVal(cfg.consts, "b2a3se_score", 1000), 1000);

  let dbDirty = false;
  if (!db.kfdan || typeof db.kfdan !== "object") {
    db.kfdan = { seasonKey: wKey, players: {}, logs: [], replays: {}, nextReplayId: 1 };
    dbDirty = true;
  }
  if (!db.kfdan.players || typeof db.kfdan.players !== "object" || Array.isArray(db.kfdan.players)) {
    db.kfdan.players = {};
    dbDirty = true;
  }
  if (!Array.isArray(db.kfdan.logs)) {
    db.kfdan.logs = [];
    dbDirty = true;
  }
  if (!db.kfdan.replays || typeof db.kfdan.replays !== "object" || Array.isArray(db.kfdan.replays)) {
    db.kfdan.replays = {};
    dbDirty = true;
  }
  if (db.kfdan.seasonKey !== wKey) {
    db.kfdan.seasonKey = wKey;
    db.kfdan.players = {};
    db.kfdan.logs = [];
    db.kfdan.replays = {};
    dbDirty = true;
  }
  if (dbDirty) saveGlobalDb(ctx.store, acc);

  const bucket = getBucket(ctx.player, "slg", "warB", () => ({}));
  if (!bucket.kfdan || typeof bucket.kfdan !== "object") {
    bucket.kfdan = {};
  }
  const st = bucket.kfdan;
  if (st.seasonKey !== wKey) {
    st.seasonKey = wKey;
    st.dailyKey = dKey;
    st.race = 0;
    st.signRewardClaimed = false;
    st.score = baseScore;
    st.lastScore = baseScore;
    st.lastRank = 0;
    st.winCnt = 0;
    st.failCnt = 0;
    st.dailyMatchCnt = 0;
    st.dailyWinCnt = 0;
    st.seasonDailyChallengeDone = {};
    st.seasonDailyWinDone = {};
    st.claimedDailyTasks = [];
    st.claimedSeasonTasks = [];
    st.pendingMatch = null;
    st.lastBattle = null;
    st.records = [];
  }
  if (st.dailyKey !== dKey) {
    st.dailyKey = dKey;
    st.dailyMatchCnt = 0;
    st.dailyWinCnt = 0;
    st.claimedDailyTasks = [];
  }
  if (!Array.isArray(st.claimedDailyTasks)) st.claimedDailyTasks = [];
  if (!Array.isArray(st.claimedSeasonTasks)) st.claimedSeasonTasks = [];
  if (!Array.isArray(st.records)) st.records = [];
  if (!st.seasonDailyChallengeDone || typeof st.seasonDailyChallengeDone !== "object") st.seasonDailyChallengeDone = {};
  if (!st.seasonDailyWinDone || typeof st.seasonDailyWinDone !== "object") st.seasonDailyWinDone = {};

  const seasonEnd = Math.floor(nowSec(ctx) / WEEK_SEC) * WEEK_SEC + WEEK_SEC;
  return { acc, db, kd: db.kfdan, st, seasonEnd, cfg };
}

function getShows(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows.map((s) => ({ k2e3y: toNum(s?.k2e3y, 0), v2a3l: String(s?.v2a3l ?? "") }));
}

function syncPlayerToDb(ctx, kd, st) {
  if (!st.race) return;
  const brief = safePlayerBrief(ctx.player);
  if (brief.id <= 0) return;
  kd.players[String(brief.id)] = {
    id: brief.id,
    name: brief.name,
    level: brief.level,
    fc: brief.fc,
    guildId: brief.guildId,
    guildName: brief.guildName,
    race: st.race,
    score: toNum(st.score, 1000),
    winCnt: toNum(st.winCnt, 0),
    failCnt: toNum(st.failCnt, 0),
    serverId: 1,
    shows: getShows(ctx.player),
    officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
  };
}

function getRankedList(kd, race) {
  const list = Object.values(kd.players || {}).filter(
    (p) => p && typeof p === "object" && toNum(p.id, 0) > 0 && toNum(p.race, 0) === race,
  );
  list.sort((a, b) => {
    const sb = toNum(b.score, 0);
    const sa = toNum(a.score, 0);
    if (sb !== sa) return sb - sa;
    const fb = toNum(b.fc, 0);
    const fa = toNum(a.fc, 0);
    if (fb !== fa) return fb - fa;
    return toNum(a.id, 0) - toNum(b.id, 0);
  });
  return list.map((p, idx) => ({
    ...p,
    id: toNum(p.id, 0),
    name: typeof p.name === "string" ? p.name : `玩家${toNum(p.id, 0)}`,
    level: toNum(p.level, 1),
    fc: toNum(p.fc, 0),
    guildId: toNum(p.guildId, 0),
    guildName: typeof p.guildName === "string" ? p.guildName : "",
    score: toNum(p.score, 1000),
    serverId: toNum(p.serverId, 1),
    shows: Array.isArray(p.shows) ? p.shows : [],
    officer: toNum(p.officer, 0),
    rank: idx + 1,
  }));
}

function findRank(kd, race, playerId) {
  const ranked = getRankedList(kd, race);
  const hit = ranked.find((r) => r.id === playerId);
  return hit ? hit.rank : 0;
}

function pickOpponent(ctx, kd, st, cfg) {
  const brief = safePlayerBrief(ctx.player);
  const others = Object.values(kd.players || {}).filter(
    (p) => p && typeof p === "object" && toNum(p.race, 0) === st.race && toNum(p.id, 0) > 0 && toNum(p.id, 0) !== brief.id,
  );
  if (others.length > 0) {
    others.sort((a, b) => Math.abs(a.score - st.score) - Math.abs(b.score - st.score));
    const opp = others[0];
    const oppRank = findRank(kd, st.race, opp.id);
    return {
      isRobot: 0,
      id: opp.id,
      name: opp.name,
      level: opp.level,
      fc: opp.fc,
      score: opp.score,
      rank: oppRank || 1,
      serverId: opp.serverId || 1,
      winCnt: opp.winCnt || 0,
      failCnt: opp.failCnt || 0,
      shows: opp.shows || [],
      officer: opp.officer || 0,
    };
  }
  const robotLev = toNum(cfgVal(cfg.consts, "r2o3bot_lev", 40), 40);
  const robotScore = toNum(cfgVal(cfg.consts, "m2a3tch_robot_score", 1080), 1080);
  const oppFc = Math.max(500, Math.round(brief.fc * 0.85));
  return {
    isRobot: 1,
    id: 900000 + st.race * 100 + ((brief.id + st.dailyMatchCnt) % 90),
    name: `跨服挑战者${st.race}-${((brief.id + st.dailyMatchCnt) % 90) + 1}`,
    level: robotLev,
    fc: oppFc,
    score: Math.max(800, Math.min(st.score + 40, robotScore)),
    rank: Math.max(1, findRank(kd, st.race, brief.id) || 1),
    serverId: 2,
    winCnt: 1,
    failCnt: 1,
    shows: [],
    officer: 1,
  };
}

function buildPendingPayload(st) {
  const m = st.pendingMatch;
  if (!m) return { c2o3de: 0, m2s3g: "no match" };
  return {
    c2o3unt_down: 15,
    e2n3emy_fc: toInt64Str(m.fc),
    e2n3emy_name: m.name,
    e2n3emy_rank: m.rank,
    e2n3emy_score: m.score,
    e2n3emy_server: m.serverId,
    e2n3emy_win_cnt: m.winCnt,
    e2n3emy_fail_cnt: m.failCnt,
    e2n3emy_show: m.shows || [],
    w2i3n_cnt: st.winCnt,
    f2a3il_cnt: st.failCnt,
    c2o3de: 1,
    m2s3g: "ok",
  };
}

function resolveBattle(ctx, protocol, acc, db, kd, st, cfg, campType) {
  const brief = safePlayerBrief(ctx.player);
  if (!st.pendingMatch || toNum(st.pendingMatch.id, 0) === brief.id) {
    st.pendingMatch = pickOpponent(ctx, kd, st, cfg);
  }
  const opp = st.pendingMatch;
  const oppShows = Array.isArray(opp.shows) ? opp.shows : [];
  const oldRank = findRank(kd, st.race, brief.id) || 1;
  const oldScore = toNum(st.score, 1000);
  const oppPlayer = (!opp.isRobot && typeof ctx.store?.getPlayer === "function")
    ? ctx.store.getPlayer(opp.id)
    : null;
  const maxRounds = toNum(cfgVal(cfg.consts, "m2a3x_round", 15), 15);
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    defPlayer: oppPlayer && oppPlayer.state?.core?.heroes?.list?.length ? oppPlayer : undefined,
    atkFc: Math.max(1000, brief.fc),
    enemyFc: Math.max(1000, opp.fc),
    enemyName: opp.name,
    enemyId: opp.id,
    battleType: campType || 19,
    maxRounds,
    seed: (toNum(kd.nextReplayId, 1) * 4099 + brief.id) >>> 0,
  });
  const win = sim ? sim.win : (brief.fc >= opp.fc * 0.9);
  const minScore = toNum(cfgVal(cfg.consts, "m2i3n_score", 800), 800);
  const winDelta = toNum(cfgVal(cfg.consts, "w2i3n_score", 20), 20);
  const failDelta = toNum(cfgVal(cfg.consts, "f2a3il_score", -15), -15);
  const delta = win ? winDelta : failDelta;
  const newScore = Math.max(minScore, oldScore + delta);
  const oppNewScore = Math.max(minScore, toNum(opp.score, 1000) + (win ? failDelta : winDelta));

  st.lastScore = oldScore;
  st.lastRank = oldRank;
  st.score = newScore;
  if (win) {
    st.winCnt = toNum(st.winCnt, 0) + 1;
    st.dailyWinCnt = toNum(st.dailyWinCnt, 0) + 1;
  } else {
    st.failCnt = toNum(st.failCnt, 0) + 1;
  }
  st.dailyMatchCnt = toNum(st.dailyMatchCnt, 0) + 1;
  syncPlayerToDb(ctx, kd, st);

  if (!opp.isRobot && kd.players[String(opp.id)]) {
    kd.players[String(opp.id)].score = oppNewScore;
    if (win) kd.players[String(opp.id)].failCnt = toNum(kd.players[String(opp.id)].failCnt, 0) + 1;
    else kd.players[String(opp.id)].winCnt = toNum(kd.players[String(opp.id)].winCnt, 0) + 1;
  }

  const newRank = findRank(kd, st.race, brief.id) || 1;
  const oppNewRank = opp.isRobot ? opp.rank : (findRank(kd, st.race, opp.id) || opp.rank);
  const sec = nowSec(ctx);
  const replayId = toNum(kd.nextReplayId, 1);
  kd.nextReplayId = replayId + 1;
  const pack = {
    c2a3mpType: campType || 19,
    r2e3sult: win ? 1 : 2,
    u2n3it_list: [
      { g2r3oup: 1, f2c: toInt64Str(sim?.atkFc || brief.fc), h2e3ro_list: [], b2e3ast: [], l2o3vers: [] },
      { g2r3oup: 2, f2c: toInt64Str(sim?.defFc || opp.fc), h2e3ro_list: [], b2e3ast: [], l2o3vers: [] },
    ],
    o2b3jects: Array.isArray(sim?.o2b3jects) && sim.o2b3jects.length >= 2
      ? sim.o2b3jects.map((o, i) => ({ ...o, s2h3ow: i === 0 ? getShows(ctx.player) : oppShows }))
      : [
          { i2d: toInt64Str(brief.id), g2r3oup: 1, s2e3rver_id: 1, n2a3me: brief.name, s2e3x: brief.sex, h2e3ros: [], s2h3ow: getShows(ctx.player), r2e3lation: 0 },
          { i2d: toInt64Str(opp.id), g2r3oup: 2, s2e3rver_id: opp.serverId, n2a3me: opp.name, s2e3x: 1, h2e3ros: [], s2h3ow: oppShows, r2e3lation: 0 },
        ],
    p2_3stat: Array.isArray(sim?.p2_3stat) ? sim.p2_3stat : [],
    r2o3und_end: clampInt(toNum(sim?.roundEnd, 3), 1, 30),
    r2o3und_max: clampInt(toNum(sim?.roundMax, maxRounds), 1, 30),
  };

  const resultPayload = {
    r2e3sult: win ? 1 : 2,
    s2e3lf_old_rank: oldRank,
    s2e3lf_old_score: oldScore,
    s2e3lf_now_rank: newRank,
    s2e3lf_now_score: newScore,
    e2n3emy_old_rank: opp.rank,
    e2n3emy_old_score: opp.score,
    e2n3emy_now_rank: oppNewRank,
    e2n3emy_now_score: oppNewScore,
    e2n3emy_name: opp.name,
    e2n3emy_show: oppShows,
    p2a3ck_list: [pack],
  };

  const logEntry = {
    r2a3ce: st.race,
    r2e3sult: win ? 1 : 2,
    t2i3me: sec,
    a2t3k_id: toInt64Str(brief.id),
    a2t3k_server_id: 1,
    a2t3k_name: brief.name,
    a2t3k_lev: brief.level,
    a2t3k_rank: newRank,
    a2t3k_score: newScore,
    a2t3k_score_change: newScore - oldScore,
    a2t3k_show: getShows(ctx.player),
    a2t3k_officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
    d2e3f_is_robot: opp.isRobot,
    d2e3f_id: toInt64Str(opp.id),
    d2e3f_server_id: opp.serverId,
    d2e3f_name: opp.name,
    d2e3f_lev: opp.level,
    d2e3f_rank: oppNewRank,
    d2e3f_score: oppNewScore,
    d2e3f_score_change: oppNewScore - toNum(opp.score, 1000),
    d2e3f_show: oppShows,
    d2e3f_officer: opp.officer || 0,
  };
  kd.logs.unshift(logEntry);
  if (kd.logs.length > 200) kd.logs.length = 200;

  kd.replays[String(replayId)] = {
    t2i3me: sec,
    o2b3ject_list: [
      { g2r3oup: 1, p2l3ayer_id: toInt64Str(brief.id), n2a3me: brief.name, s2e3rver_id: 1, l2e3v: brief.level, s2h3ow: getShows(ctx.player) },
      { g2r3oup: 2, p2l3ayer_id: toInt64Str(opp.id), n2a3me: opp.name, s2e3rver_id: opp.serverId, l2e3v: opp.level, s2h3ow: oppShows },
    ],
    p2a3ck_list: [
      { r2e3play_id: toInt64Str(replayId), r2e3sult: win ? 1 : 2, u2n3it_list: pack.u2n3it_list },
    ],
  };
  const replayKeys = Object.keys(kd.replays);
  if (replayKeys.length > 200) {
    replayKeys.sort((a, b) => toNum(a, 0) - toNum(b, 0));
    const dropCount = replayKeys.length - 200;
    for (let i = 0; i < dropCount; i++) delete kd.replays[replayKeys[i]];
  }

  st.records.unshift({ c2a3mp_type: campType || 19, r2e3cord_id: toInt64Str(replayId) });
  if (st.records.length > 20) st.records.length = 20;
  st.lastBattle = resultPayload;
  st.pendingMatch = null;

  savePlayer(ctx);
  saveGlobalDb(ctx.store, acc);

  pushIfExists(ctx, protocol, 21708, resultPayload);
  if (newRank !== oldRank) {
    pushIfExists(ctx, protocol, 21702, {
      r2a3ce: st.race,
      l2a3st_rank: oldRank,
      l2a3st_score: oldScore,
      c2u3r_rank: newRank,
      c2u3r_score: newScore,
    });
  }
  // 跨服段位战实时通知在线被挑战玩家（21702 积分/排名变更 + 21709 新战报）
  if (!opp.isRobot && ctx.hub && typeof ctx.hub.sendToPlayer === "function" && opp.id !== brief.id) {
    if (protocol?.s1toc2?.has(21702)) {
      ctx.hub.sendToPlayer(opp.id, 21702, fillReply(protocol, 21702, {
        r2a3ce: st.race,
        l2a3st_rank: opp.rank,
        l2a3st_score: toNum(opp.score, 1000),
        c2u3r_rank: oppNewRank,
        c2u3r_score: oppNewScore,
      }));
    }
    if (protocol?.s1toc2?.has(21709)) {
      ctx.hub.sendToPlayer(opp.id, 21709, fillReply(protocol, 21709, { l2o3g_list: [logEntry] }));
    }
  }
  return resultPayload;
}

function taskProgressValue(st, taskDef) {
  const grp = toNum(taskDef?.g2r3oup, 0);
  if (grp === 101 || grp === 201 || grp === 301) {
    return st.race === Math.floor(grp / 100) ? toNum(st.dailyMatchCnt, 0) : 0;
  }
  if (grp === 401 || grp === 501 || grp === 601) {
    return st.race === Math.floor(grp / 100) - 3 ? toNum(st.dailyWinCnt, 0) : 0;
  }
  if (grp === 903) return toNum(st.seasonDailyChallengeDone["1"], 0);
  if (grp === 1003) return toNum(st.seasonDailyChallengeDone["2"], 0);
  if (grp === 1103) return toNum(st.seasonDailyChallengeDone["3"], 0);
  if (grp === 1203) return toNum(st.seasonDailyWinDone["1"], 0);
  if (grp === 1303) return toNum(st.seasonDailyWinDone["2"], 0);
  if (grp === 1403) return toNum(st.seasonDailyWinDone["3"], 0);
  return 0;
}

export function buildKfdanHandlers({ protocol }) {
  return [
    {
      id: 21700,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "跨服段位赛基础状态与当前赛区",
      fn: (ctx) => {
        const { st, seasonEnd } = ensureKfdanState(ctx);
        savePlayer(ctx);
        return fillReply(protocol, 21700, {
          i2s3_open: 1,
          r2a3ce: st.race,
          o2v3er_time: seasonEnd,
          s2t3ate: 0,
        });
      },
    },
    {
      id: 21701,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "报名跨服段位赛（每赛季幂等发放报名奖励并写入排行榜）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { acc, kd, st, cfg } = ensureKfdanState(ctx);
        const race = asInt(req?.r2a3ce, 0);
        if (!cfg.races[String(race)]) {
          return fillReply(protocol, 21701, { r2a3ce: race, c2o3de: 0, m2s3g: "invalid race" });
        }
        if (st.race === race) {
          const brief = safePlayerBrief(ctx.player);
          if (brief.id > 0 && !kd.players[String(brief.id)]) {
            syncPlayerToDb(ctx, kd, st);
            saveGlobalDb(ctx.store, acc);
          }
          return fillReply(protocol, 21701, { r2a3ce: race, c2o3de: 1, m2s3g: "ok" });
        }
        if (st.race > 0 && st.race !== race) {
          return fillReply(protocol, 21701, { r2a3ce: st.race, c2o3de: 0, m2s3g: "already registered" });
        }
        st.race = race;
        if (!st.signRewardClaimed) {
          const signReward = parseGoodsStr(cfgVal(cfg.consts, "s2i3gn_reward", "{1,50}"));
          grantItems(ctx, signReward);
          st.signRewardClaimed = true;
        }
        syncPlayerToDb(ctx, kd, st);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 21701, { r2a3ce: race, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 21702,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "跨服段位赛排名与积分变化快照",
      fn: (ctx) => {
        const { kd, st } = ensureKfdanState(ctx);
        const brief = safePlayerBrief(ctx.player);
        const curRank = st.race ? findRank(kd, st.race, brief.id) : 0;
        return fillReply(protocol, 21702, {
          r2a3ce: st.race,
          l2a3st_rank: st.lastRank,
          l2a3st_score: st.lastScore,
          c2u3r_rank: curRank,
          c2u3r_score: st.score,
        });
      },
    },
    {
      id: 21703,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "发起跨服段位匹配（优先真实同赛区玩家，不足时匹配镜像机器人）",
      fn: (ctx) => {
        const { kd, st, cfg } = ensureKfdanState(ctx);
        if (!st.race) return fillReply(protocol, 21703, { c2o3de: 0, m2s3g: "not registered" });
        st.pendingMatch = pickOpponent(ctx, kd, st, cfg);
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 21704, buildPendingPayload(st));
        return fillReply(protocol, 21703, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 21704,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询当前匹配对手快照",
      fn: (ctx) => {
        const { st } = ensureKfdanState(ctx);
        return fillReply(protocol, 21704, buildPendingPayload(st));
      },
    },
    {
      id: 21705,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "跳过匹配等待并触发结算战斗",
      fn: (ctx) => {
        const { acc, db, kd, st, cfg } = ensureKfdanState(ctx);
        if (!st.race) return fillReply(protocol, 21705, { c2o3de: 0, m2s3g: "not registered" });
        const campType = st.race === 1 ? 19 : st.race === 2 ? 20 : 23;
        resolveBattle(ctx, protocol, acc, db, kd, st, cfg, campType);
        return fillReply(protocol, 21705, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 21706,
      status: "partial",
      path: DEFAULT_PATH,
      note: "客户端 bc1p21706r 为空函数，返回本地持久化的录像索引列表",
      fn: (ctx) => {
        const { st } = ensureKfdanState(ctx);
        return fillReply(protocol, 21706, { r2e3cord_list: st.records });
      },
    },
    {
      id: 21707,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "跨服段位赛开战结算（更新积分、排行、战报与回放）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { acc, db, kd, st, cfg } = ensureKfdanState(ctx);
        const campType = asInt(req?.c2a3mp_type, 19);
        if (!st.race) return fillReply(protocol, 21707, { c2a3mp_type: campType, c2o3de: 0, m2s3g: "not registered" });
        resolveBattle(ctx, protocol, acc, db, kd, st, cfg, campType);
        return fillReply(protocol, 21707, { c2a3mp_type: campType, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 21708,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询最近一场段位赛战斗结算",
      fn: (ctx) => {
        const { st } = ensureKfdanState(ctx);
        return fillReply(protocol, 21708, st.lastBattle || {});
      },
    },
    {
      id: 21709,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询跨服段位赛个人战报列表",
      fn: (ctx) => {
        const { kd } = ensureKfdanState(ctx);
        const myId = toInt64Str(safePlayerBrief(ctx.player).id);
        const logs = (kd.logs || [])
          .filter((l) => l && typeof l === "object" && (l.a2t3k_id === myId || l.d2e3f_id === myId))
          .slice(0, 20);
        return fillReply(protocol, 21709, { l2o3g_list: logs });
      },
    },
    {
      id: 21710,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "按时间戳查询段位赛战斗录像详情",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { kd } = ensureKfdanState(ctx);
        const time = asInt(req?.t2i3me, 0);
        const hit = time > 0
          ? (kd.replays?.[String(time)] || Object.values(kd.replays || {}).find((r) => r && asInt(r.t2i3me, 0) === time))
          : null;
        const replay = hit && typeof hit === "object"
          ? hit
          : { t2i3me: time, o2b3ject_list: [], p2a3ck_list: [] };
        return fillReply(protocol, 21710, replay);
      },
    },
    {
      id: 21711,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询跨服段位赛每日/赛季任务进度",
      fn: (ctx) => {
        const { st, cfg } = ensureKfdanState(ctx);
        const groupMap = new Map();
        for (const t of Object.values(cfg.tasks)) {
          const grp = toNum(t?.g2r3oup, 0);
          if (!grp) continue;
          if (!groupMap.has(grp)) groupMap.set(grp, { g2r3oup: grp, p2r3ogress: 0, g2a3in_list: [] });
          const entry = groupMap.get(grp);
          entry.p2r3ogress = Math.max(entry.p2r3ogress, taskProgressValue(st, t));
          const id = toNum(t.i2d, 0);
          const claimed = toNum(t.r2e3set, 1) === 1 ? st.claimedDailyTasks.includes(id) : st.claimedSeasonTasks.includes(id);
          if (claimed) entry.g2a3in_list.push({ i2d: id });
        }
        return fillReply(protocol, 21711, { p2r3ogress_list: [...groupMap.values()] });
      },
    },
    {
      id: 21712,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "领取跨服段位赛任务奖励（每日/赛季幂等）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { st, cfg } = ensureKfdanState(ctx);
        const taskId = asInt(req?.t2a3sk_id, 0);
        const def = taskId > 0 ? cfg.tasks[String(taskId)] : null;
        if (!def) return fillReply(protocol, 21712, { c2o3de: 0, m2s3g: "task not found", t2a3sk_id: taskId });
        const isDaily = toNum(def.r2e3set, 1) === 1;
        const arr = isDaily ? st.claimedDailyTasks : st.claimedSeasonTasks;
        if (arr.includes(taskId)) {
          return fillReply(protocol, 21712, { c2o3de: 0, m2s3g: "already claimed", t2a3sk_id: taskId });
        }
        const progress = taskProgressValue(st, def);
        if (progress < toNum(def.c2o3unt, 0)) {
          return fillReply(protocol, 21712, { c2o3de: 0, m2s3g: "not finished", t2a3sk_id: taskId });
        }
        grantItems(ctx, parseGoodsStr(def.a2w3ard));
        arr.push(taskId);
        if (isDaily) {
          const grp = toNum(def.g2r3oup, 0);
          if (grp === 101 || grp === 201 || grp === 301) {
            const rk = String(Math.floor(grp / 100));
            st.seasonDailyChallengeDone[rk] = toNum(st.seasonDailyChallengeDone[rk], 0) + 1;
          } else if (grp === 401 || grp === 501 || grp === 601) {
            const rk = String(Math.floor(grp / 100) - 3);
            st.seasonDailyWinDone[rk] = toNum(st.seasonDailyWinDone[rk], 0) + 1;
          }
        }
        savePlayer(ctx);
        return fillReply(protocol, 21712, { c2o3de: 1, m2s3g: "ok", t2a3sk_id: taskId });
      },
    },
    {
      id: 21713,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询跨服段位赛排行榜（共享 DB 真实排序）",
      fn: (ctx) => {
        const { kd, st } = ensureKfdanState(ctx);
        const brief = safePlayerBrief(ctx.player);
        const race = st.race || 1;
        const ranked = getRankedList(kd, race).slice(0, 100);
        const myRank = st.race ? findRank(kd, st.race, brief.id) : 0;
        return fillReply(protocol, 21713, {
          r2a3nk: myRank,
          s2c3ore: st.score,
          m2y3_fc: toInt64Str(brief.fc),
          r2a3nk_list: ranked.map((r) => ({
            r2a3nk: clampInt(r.rank, 1, 32767),
            p2l3ayer_id: toInt64Str(r.id),
            l2e3vel: r.level,
            n2a3me: r.name,
            g2u3ild_id: toInt64Str(r.guildId),
            g2u3ild_name: r.guildName,
            s2c3ore: r.score,
            f2c: toInt64Str(r.fc),
            s2e3rver_id: r.serverId,
            s2h3ow: r.shows || [],
            o2f3ficer: r.officer || 0,
          })),
        });
      },
    },
  ];
}

export function runWarBWeekTick(tickCtx) {
  const { store, protocol, hub } = tickCtx || {};
  if (!store || !protocol) return;
  const { acc, db } = loadWarBDb(store);
  const wKey = weekKey(toNum(tickCtx.nowMs, Date.now()));
  if (db.kfdan && db.kfdan.seasonKey !== wKey) {
    db.kfdan.seasonKey = wKey;
    db.kfdan.players = {};
    db.kfdan.logs = [];
    db.kfdan.replays = {};
    saveGlobalDb(store, acc);
    if (hub && typeof hub.broadcast === "function" && protocol.s1toc2.has(21700)) {
      const seasonEnd = Math.floor(toNum(tickCtx.nowSec, Math.floor(Date.now() / 1000)) / WEEK_SEC) * WEEK_SEC + WEEK_SEC;
      hub.broadcast(21700, fillReply(protocol, 21700, { i2s3_open: 1, r2a3ce: 0, o2v3er_time: seasonEnd, s2t3ate: 0 }));
    }
  }
}
