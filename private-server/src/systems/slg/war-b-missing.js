// SLG War Batch B · 缺失协议核查与补齐
//
// 核查清单（共 4 条）：
//   - 31411（kingwarctrl.ts）：未注册。全部 5 个客户端脚本包均 0 命中，无 bc1ToSer 也无 bc1ZcNet，属于废弃/未启用协议。
//   - 31420（kingwarctrl.ts）：未注册。全部 5 个客户端脚本包均 0 命中，C->S 为空、S->C 仅 { r2e3d_flag: int8 }，属于未启用纯红点推送协议。
//   - 31907（granaryctrl.ts）：未注册。全部 5 个客户端脚本包均 0 命中，无 bc1ToSer 也无 bc1ZcNet，属于废弃/未启用协议。
//   - 32000（dtlsctrl.ts）：已实现。客户端 sd32000() 显式调用 bc1ToSer(32000)，rv32000() 依赖完整主信息与非空 enemy_list。
//     状态与排行 DB 复用 act-extra-b-dtls.js 相同的 __xk_act_extra_b_system__ / actExtraBDb.dtls 与 player.state.activities.extraB.dtls。
import { ensureCore, bagCount } from "../core/state.js";
import {
  clampInt,
  fillReply,
  getBucket,
  grantItems,
  loadGlobalDb,
  nowMs,
  nowSec,
  readConfig,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  todayKey,
  toInt64Str,
  toNum,
} from "../ext-helpers.js";

const DEFAULT_PATH = "systems/slg/war-b.js";
const DTLS_SYS_UID = "__xk_act_extra_b_system__";
const DTLS_DB_FIELD = "actExtraBDb";
const TZ_OFFSET_SEC = 8 * 60 * 60;
const DAY_SEC = 24 * 60 * 60;
const WEEK_SEC = 7 * DAY_SEC;

function parseNumArray(str) {
  if (typeof str !== "string") return [];
  try {
    const arr = JSON.parse(str);
    return Array.isArray(arr) ? arr.map((x) => toNum(x, 0)).filter((x) => x > 0) : [];
  } catch {
    return [];
  }
}

function readDtlsCfg(config) {
  const cfg = readConfig(config, "feitian_victory_cfg") || {};
  const s1 = cfg["1"] || {};
  const v = (k, def) => {
    const row = s1[k];
    return row !== undefined && row !== null ? row.v2a3lue : def;
  };
  return {
    freeTimes: Math.max(1, toNum(v("f2r3ee_times", 5), 5)),
    maxBuyTimes: Math.max(1, toNum(v("max_buy_times", 10), 10)),
    itemBaseId: toNum(v("item_base_id", 20120103), 20120103),
    kfRobotNum: Math.max(50, toNum(v("kf_robot_num", 5000), 5000)),
    challengeTop10NeedRank: Math.max(1, toNum(v("challenge_top_10_need_rank", 30), 30)),
    openDay: Math.max(1, toNum(v("kf_compete_open_day", 30), 30)),
    robotUnits: parseNumArray(String(v("robot_unit_ids", "[]"))),
    robotFigures: parseNumArray(String(v("compete_robot_figure_list", "[]"))),
  };
}

function getShowNums(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .map((s) => ({
      key: clampInt(s?.k2e3y ?? s?.key, 0, 32767),
      val: clampInt(s?.v2a3l ?? s?.val, 0, 4294967295),
    }))
    .filter((s) => s.key > 0);
}

function getPosList(player) {
  const heroesObj = player?.state?.core?.heroes;
  const list = Array.isArray(heroesObj?.list)
    ? heroesObj.list
    : Array.isArray(heroesObj)
      ? heroesObj
      : [];
  return list
    .filter((h) => h && typeof h === "object")
    .slice(0, 6)
    .map((h, i) => ({
      pos: i + 1,
      partner_id: toNum(h.b2a3se_id ?? h.base_id ?? h.i2d, 0),
    }))
    .filter((p) => p.partner_id > 0);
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

function ensureDtlsDb(store, sec) {
  const { acc, db } = loadGlobalDb(store, DTLS_SYS_UID, DTLS_DB_FIELD, () => ({}));
  let dirty = false;
  if (!db.dtls || typeof db.dtls !== "object" || Array.isArray(db.dtls)) {
    db.dtls = {
      rankToId: {},
      idToRank: {},
      profiles: {},
      likes: {},
      logs: {},
      nextRecordId: 10001,
      nextReplayId: 20001,
      startTime: sec,
    };
    dirty = true;
  }
  const ddb = db.dtls;
  if (!ddb.rankToId || typeof ddb.rankToId !== "object" || Array.isArray(ddb.rankToId)) {
    ddb.rankToId = {};
    dirty = true;
  }
  if (!ddb.idToRank || typeof ddb.idToRank !== "object" || Array.isArray(ddb.idToRank)) {
    ddb.idToRank = {};
    dirty = true;
  }
  if (!ddb.profiles || typeof ddb.profiles !== "object" || Array.isArray(ddb.profiles)) {
    ddb.profiles = {};
    dirty = true;
  }
  if (!ddb.likes || typeof ddb.likes !== "object" || Array.isArray(ddb.likes)) {
    ddb.likes = {};
    dirty = true;
  }
  if (!ddb.logs || typeof ddb.logs !== "object" || Array.isArray(ddb.logs)) {
    ddb.logs = {};
    dirty = true;
  }
  if (!toNum(ddb.startTime, 0)) {
    ddb.startTime = sec;
    dirty = true;
  }
  return { acc, ddb, dirty };
}

function syncPlayerInDb(ddb, player, cfg) {
  const brief = safePlayerBrief(player);
  if (brief.id <= 0) return cfg.kfRobotNum;
  const pid = String(brief.id);
  ddb.profiles[pid] = {
    id: brief.id,
    name: brief.name,
    server_id: Math.max(1, toNum(player?.state?.core?.profile?.s2r3v_id, 1)),
    pt: "local",
    lev: brief.level,
    is_robot: 0,
    fc: brief.fc,
    guild_name: brief.guildName || "",
    show: getShowNums(player),
    pos_list: getPosList(player),
  };
  let rank = toNum(ddb.idToRank[pid], 0);
  if (rank <= 0 || rank > cfg.kfRobotNum) {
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
    if (prof && typeof prof === "object" && toNum(prof.id, 0) > 0) {
      return { ...prof, rank, is_robot: 0 };
    }
  }
  return makeRobot(rank, cfg);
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
  const out = [...ranks].sort((a, b) => a - b).slice(0, 5);
  if (out.length === 0) out.push(Math.min(cfg.kfRobotNum, myRank === 1 ? 2 : 1));
  return out;
}

function canChallengeRank(myRank, targetRank, cfg) {
  if (targetRank === myRank) return 0;
  if (targetRank <= 10 && myRank > cfg.challengeTop10NeedRank) return 0;
  return 1;
}

function formatEnemy(occ, myRank, cfg) {
  return {
    id: toInt64Str(occ.id),
    name: typeof occ.name === "string" ? occ.name : `飞天守卫${occ.rank}`,
    server_id: toNum(occ.server_id, 1),
    is_robot: occ.is_robot ? 1 : 0,
    fc: toInt64Str(occ.fc || 1000),
    rank: clampInt(occ.rank, 1, 32767),
    show: Array.isArray(occ.show) ? occ.show : [],
    can_challenge: canChallengeRank(myRank, occ.rank, cfg),
  };
}

function weekWindowSec(sec) {
  // UTC+8 周一 00:00 作为赛季起点（1970-01-01 为周四，偏移 3 天对齐周一）
  const local = sec + TZ_OFFSET_SEC;
  const shifted = local + 3 * DAY_SEC;
  const startLocal = Math.floor(shifted / WEEK_SEC) * WEEK_SEC - 3 * DAY_SEC;
  const beginSec = startLocal - TZ_OFFSET_SEC;
  return { beginSec, endSec: beginSec + WEEK_SEC };
}

export function buildMissingHandlers({ protocol }) {
  return [
    {
      id: 32000,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "飞天/单骑跨服天梯主信息（复用 act-extra-b dtls 状态与排行榜 DB）",
      fn: (ctx) => {
        const cfg = readDtlsCfg(ctx.config);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const dk = todayKey(ms);
        const extraB = getBucket(ctx.player, "activities", "extraB", () => ({}));
        if (!extraB.dtls || typeof extraB.dtls !== "object" || Array.isArray(extraB.dtls)) {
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
        }
        const st = extraB.dtls;
        const { acc, ddb } = ensureDtlsDb(ctx.store, sec);
        const rank = syncPlayerInDb(ddb, ctx.player, cfg);
        if (!Array.isArray(st.award_list)) st.award_list = [];
        if (!Array.isArray(st.liked_list)) st.liked_list = [];
        if (!Array.isArray(st.cached_ranks)) st.cached_ranks = [];
        if (!st.old_max_rank || rank < st.old_max_rank) st.old_max_rank = rank;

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
        } else {
          st.fight_times = bagCount(core, cfg.itemBaseId);
        }

        const cachedValid = st.cached_ranks
          .map((r) => toNum(r, 0))
          .filter((r) => r >= 1 && r <= cfg.kfRobotNum && r !== rank);
        const enemyRanks = cachedValid.length > 0 ? [...new Set(cachedValid)].slice(0, 5) : buildEnemyRanks(rank, cfg);
        st.cached_ranks = enemyRanks;

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        const brief = safePlayerBrief(ctx.player);
        const { beginSec, endSec } = weekWindowSec(sec);
        const enemyList = enemyRanks.map((r) => formatEnemy(getOccupantByRank(ddb, r, cfg), rank, cfg));
        const topThreeList = [1, 2, 3].map((r) => formatEnemy(getOccupantByRank(ddb, r, cfg), rank, cfg));
        const buyTimes = clampInt(st.buy_times, 0, 32767);
        const leftBuyTimes = clampInt(Math.max(0, cfg.maxBuyTimes - buyTimes), 0, 32767);
        const openDay = clampInt(Math.max(cfg.openDay, Math.floor(Math.max(0, sec - toNum(ddb.startTime, sec)) / DAY_SEC) + cfg.openDay), 1, 32767);

        return fillReply(protocol, 32000, {
          rank: clampInt(rank, 1, 32767),
          fight_times: clampInt(st.fight_times, 0, 32767),
          buy_times: buyTimes,
          left_buy_times: leftBuyTimes,
          enemy_list: enemyList,
          is_def_log: st.is_def_log ? 1 : 0,
          begin_sec: beginSec,
          end_sec: endSec,
          status: 1,
          is_skip: st.is_skip ? 1 : 0,
          award_list: st.award_list
            .map((n) => toNum(n, 0))
            .filter((n) => n > 0)
            .map((n) => ({ num: clampInt(n, 1, 32767) })),
          battle_times: clampInt(st.battle_times, 0, 32767),
          fc: toInt64Str(brief.fc),
          open_day: openDay,
          cur_begin_sec: beginSec,
          cur_end_sec: endSec,
          old_max_rank: clampInt(st.old_max_rank, 1, cfg.kfRobotNum),
          top_three_list: topThreeList,
        });
      },
    },
  ];
}
