// 巅峰对决 / 山顶竞技系统（hilltopctrl.ts — 17 条协议：31800–31803, 31805–31817）
// 配置表：h4i5ll_top_cfg（1=常量, 2=天梯段位, 3=天梯奖励, 5=竞猜奖励, 6=赛程, 7=淘汰赛奖励, 8=赛季日期, 10=商店）
// 成功码约定（由 hilltopctrl.ts 验证）：c2o3de = 1 成功，0 失败。
import {
  toNum,
  clampInt,
  toInt64Str,
  nowSec,
  fillReply,
  savePlayer,
  saveGlobalDb,
  readConfig,
  spendItems,
  grantItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import {
  SERVER_ID,
  NPC_PROFILES,
  loadLandDb,
  allocReplayId,
  getLandState,
  dayKeyOf,
  parseItems,
  buildShowStr,
  buildLineupHeroes,
  buildNpcLineupHeroes,
  buildLineupBeasts,
  simulateBattleWin,
  cycleBounds,
} from "./land-common.js";
import { simulateBattle } from "../battle/engine.js";

const MAX_LOGS = 20;

function getHtCfg(config) {
  return readConfig(config, "h4i5ll_top_cfg") || {};
}

function getHtConst(config, key, fallback) {
  const row = getHtCfg(config)?.["1"]?.[String(key)];
  if (row && row.v2a3l !== undefined) return row.v2a3l;
  return fallback;
}

function getHtShopMap(config) {
  return getHtCfg(config)?.["10"] || {};
}

function ensureLadderAndKnockout(ctx, db) {
  if (!db.hilltop.ladders["1"]) {
    db.hilltop.ladders["1"] = NPC_PROFILES.map((n, idx) => ({
      id: n.id,
      name: n.name,
      level: n.level,
      fc: n.fc,
      serverId: SERVER_ID,
      rank: idx + 1,
      isRob: 1,
      officer: n.officer,
      show: [],
    }));
  }
  if (!db.hilltop.knockout) {
    const seeded = NPC_PROFILES.slice(0, 8).map((n) => ({
      id: n.id,
      name: n.name,
      level: n.level,
      fc: n.fc,
      serverId: SERVER_ID,
      officer: n.officer,
      show: [],
    }));
    const rooms = [];
    // 生成 4 强(5)、2 强(6)、冠军(8) 对阵房间
    rooms.push({
      stage: 5,
      room: 1,
      recordId: allocReplayId(db),
      winId: seeded[0].id,
      a: { ...seeded[0], isAkt: 1, win: 2 },
      b: { ...seeded[3], isAkt: 0, win: 0 },
    });
    rooms.push({
      stage: 5,
      room: 2,
      recordId: allocReplayId(db),
      winId: seeded[1].id,
      a: { ...seeded[1], isAkt: 1, win: 2 },
      b: { ...seeded[2], isAkt: 0, win: 1 },
    });
    rooms.push({
      stage: 6,
      room: 1,
      recordId: allocReplayId(db),
      winId: seeded[0].id,
      a: { ...seeded[0], isAkt: 1, win: 2 },
      b: { ...seeded[1], isAkt: 0, win: 1 },
    });
    rooms.push({
      stage: 8,
      room: 1,
      recordId: allocReplayId(db),
      winId: seeded[0].id,
      a: { ...seeded[0], isAkt: 1, win: 2 },
      b: { ...seeded[1], isAkt: 0, win: 1 },
    });
    db.hilltop.knockout = {
      top4: seeded.slice(0, 4),
      rooms,
    };
    for (const p of seeded.slice(0, 4)) {
      if (db.hilltop.guessPools[String(p.id)] === undefined) {
        db.hilltop.guessPools[String(p.id)] = 100 + Math.floor(p.fc / 1000);
      }
    }
  }
}

function ensureHilltopState(ctx, db) {
  const land = getLandState(ctx.player);
  const day = dayKeyOf(ctx);
  ensureLadderAndKnockout(ctx, db);

  if (!land.hilltop || typeof land.hilltop !== "object") {
    land.hilltop = {
      dailyKey: day,
      season: 1,
      challengeTimes: 0,
      buyChallengeTimes: 0,
      ticketNum: 0,
      ladderLvl: 1,
      rank: 0,
      likeIds: [],
      guessMap: {},
      shopBought: {},
    };
  }
  const st = land.hilltop;
  if (st.dailyKey !== day) {
    st.dailyKey = day;
    st.challengeTimes = 0;
    st.buyChallengeTimes = 0;
    st.likeIds = [];
  }
  if (!Array.isArray(st.likeIds)) st.likeIds = [];
  if (!st.guessMap || typeof st.guessMap !== "object") st.guessMap = {};
  if (!st.shopBought || typeof st.shopBought !== "object") st.shopBought = {};

  // 确保玩家存在于天梯榜
  const brief = safePlayerBrief(ctx.player);
  const lvlKey = String(clampInt(st.ladderLvl || 1, 1, 3));
  if (!Array.isArray(db.hilltop.ladders[lvlKey])) db.hilltop.ladders[lvlKey] = [];
  const ladder = db.hilltop.ladders[lvlKey];
  let selfEntry = ladder.find((e) => toNum(e.id, 0) === brief.id);
  if (!selfEntry && brief.id > 0) {
    selfEntry = {
      id: brief.id,
      name: brief.name,
      level: brief.level,
      fc: brief.fc,
      serverId: SERVER_ID,
      rank: ladder.length + 1,
      isRob: 0,
      officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
      show: buildShowStr(ctx.player),
    };
    ladder.push(selfEntry);
  } else if (selfEntry) {
    selfEntry.name = brief.name;
    selfEntry.level = brief.level;
    selfEntry.fc = brief.fc;
    selfEntry.show = buildShowStr(ctx.player);
  }
  normalizeLadderRanks(ladder);
  if (selfEntry) st.rank = selfEntry.rank;
  return st;
}

function normalizeLadderRanks(ladder) {
  ladder.sort((a, b) => toNum(a.rank, 9999) - toNum(b.rank, 9999));
  ladder.forEach((e, i) => {
    e.rank = i + 1;
  });
}

function formatLadderOpponent(e) {
  return {
    i2d: toInt64Str(e.id),
    i2s3_rob: e.isRob ? 1 : 0,
    r2o3b_uint: toInt64Str(e.isRob ? e.id : 0),
    s2e3rver_id: e.serverId || SERVER_ID,
    n2a3me: e.name || "",
    l2e3v: clampInt(e.level || 1, 1, 1000),
    r2a3nk: Math.max(1, toNum(e.rank, 1)),
    f2c: toInt64Str(e.fc || 10000),
    s2h3ow: Array.isArray(e.show) ? e.show : [],
    f2c32: toInt64Str(e.fc || 10000),
  };
}

function buildLadderPayload(ctx, db, st) {
  const lvlKey = String(clampInt(st.ladderLvl || 1, 1, 3));
  const ladder = db.hilltop.ladders[lvlKey] || [];
  const brief = safePlayerBrief(ctx.player);
  const topList = ladder.slice(0, 3).map(formatLadderOpponent);
  const enemyList = ladder
    .filter((e) => toNum(e.id, 0) !== brief.id)
    .slice(0, 5)
    .map(formatLadderOpponent);
  return {
    r2a3nk: clampInt(st.rank, 0, 65535),
    l2a3dder_lvl: clampInt(st.ladderLvl || 1, 1, 3),
    e2n3emy_list: enemyList,
    t2o3p_list: topList,
    f2c: toInt64Str(brief.fc),
  };
}

function ensureLogBucket(db, playerId) {
  const k = String(playerId);
  if (!db.hilltop.logs[k] || typeof db.hilltop.logs[k] !== "object") {
    db.hilltop.logs[k] = { atk: [], def: [] };
  }
  return db.hilltop.logs[k];
}

function formatLogEntry(l) {
  return {
    r2e3cord_id: toInt64Str(l.recordId),
    s2e3c: toNum(l.sec, 0),
    r2e3sult: clampInt(l.result, 0, 2),
    a2t3k_id: toInt64Str(l.atkId),
    a2t3k_server: l.atkServer || SERVER_ID,
    a2t3k_name: l.atkName || "",
    a2t3k_rank: clampInt(l.atkRank, 0, 32767),
    a2t3k_level: clampInt(l.atkLevel, 1, 32767),
    a2t3k_show: Array.isArray(l.atkShow) ? l.atkShow : [],
    e2n3emy_id: toInt64Str(l.enemyId),
    e2n3emy_server: l.enemyServer || SERVER_ID,
    e2n3emy_name: l.enemyName || "",
    e2n3emy_rank: clampInt(l.enemyRank, 0, 32767),
    e2n3emy_level: clampInt(l.enemyLevel, 1, 32767),
    e2n3emy_show: Array.isArray(l.enemyShow) ? l.enemyShow : [],
  };
}

export function createHilltopHandlers(protocol) {
  return [
    {
      id: 31800,
      status: "implemented",
      note: "巅峰天梯基础信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31800, {
          n2u3m: clampInt(st.ticketNum, 0, 65535),
          c2h3allenge_times: clampInt(st.challengeTimes, 0, 65535),
          b2u3y_challenge_times: clampInt(st.buyChallengeTimes, 0, 255),
          r2a3nk: clampInt(st.rank, 0, 65535),
          l2a3dder_lvl: clampInt(st.ladderLvl || 1, 1, 3),
        });
      },
    },
    {
      id: 31801,
      status: "implemented",
      note: "巅峰竞猜候选列表与玩家已竞猜记录",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const top4 = db.hilltop.knockout?.top4 || [];
        const guessList = top4.map((p) => ({
          p2l3ayer_id: toInt64Str(p.id),
          n2a3me: p.name,
          s2e3rver_id: p.serverId || SERVER_ID,
          l2e3vel: clampInt(p.level, 1, 1000),
          f2c: toInt64Str(p.fc),
          s2h3ow: [],
          o2f3ficer: clampInt(p.officer, 0, 127),
          g2u3ess_num: Math.max(0, toNum(db.hilltop.guessPools[String(p.id)], 0)),
        }));
        const selfGuess = Object.entries(st.guessMap).map(([type, pid]) => ({
          t2y3pe: clampInt(toNum(type, 1), 1, 4),
          p2l3ayer_id: toInt64Str(pid),
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31801, {
          g2u3ess_list: guessList,
          s2e3lf_guess: selfGuess,
        });
      },
    },
    {
      id: 31802,
      status: "implemented",
      note: "巅峰天梯攻防战报列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHilltopState(ctx, db);
        const bucket = ensureLogBucket(db, safePlayerBrief(ctx.player).id);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31802, {
          a2t3k_log_list: bucket.atk.map(formatLogEntry),
          d2e3f_log_list: bucket.def.map(formatLogEntry),
        });
      },
    },
    {
      id: 31803,
      status: "implemented",
      note: "发起天梯挑战（扣次数/票据、战力结算、互换排名并写战报）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const freeMax = Math.max(1, toNum(getHtConst(ctx.config, 1, 10), 10));
        const buyMax = Math.max(1, toNum(getHtConst(ctx.config, 2, 100), 100));
        if (st.challengeTimes >= freeMax + buyMax) {
          return fillReply(protocol, 31803, { c2o3de: 0, m2s3g: "今日挑战次数已达上限" });
        }
        if (st.challengeTimes >= freeMax) {
          if (st.ticketNum <= 0) {
            return fillReply(protocol, 31803, { c2o3de: 0, m2s3g: "挑战券不足" });
          }
          st.ticketNum -= 1;
        }

        const brief = safePlayerBrief(ctx.player);
        const lvlKey = String(clampInt(st.ladderLvl || 1, 1, 3));
        const ladder = db.hilltop.ladders[lvlKey];
        const targetId = toNum(ctx.data?.p2l3ayer_id, 0);
        const targetRankReq = toNum(ctx.data?.r2a3nk, 0);
        const target = targetId > 0
          ? ladder.find((e) => toNum(e.id, 0) === targetId)
          : ladder.find((e) => targetRankReq > 0 && e.rank === targetRankReq);
        if (!target || toNum(target.id, 0) === brief.id) {
          return fillReply(protocol, 31803, { c2o3de: 0, m2s3g: "无效挑战目标" });
        }

        const selfEntry = ladder.find((e) => toNum(e.id, 0) === brief.id);
        const oldSelfRank = selfEntry ? selfEntry.rank : st.rank;
        const oldEnemyRank = target.rank;
        const replayId = allocReplayId(db);
        const defPlayer = (!target.isRob && typeof ctx.store?.getPlayer === "function")
          ? ctx.store.getPlayer(target.id)
          : null;
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          defPlayer: defPlayer && defPlayer.state?.core?.heroes?.list?.length ? defPlayer : undefined,
          atkFc: Math.max(1000, brief.fc),
          enemyFc: Math.max(1000, target.fc),
          enemyName: target.name,
          enemyId: target.id,
          battleType: 31803,
          maxRounds: 20,
          playId: replayId,
          seed: (replayId * 37 + brief.id) >>> 0,
        });
        const win = sim ? sim.win : simulateBattleWin(brief.fc, target.fc, `${replayId}:${brief.id}:${target.id}`);

        st.challengeTimes += 1;
        if (win && selfEntry && target.rank < selfEntry.rank) {
          const tmp = selfEntry.rank;
          selfEntry.rank = target.rank;
          target.rank = tmp;
          normalizeLadderRanks(ladder);
          st.rank = selfEntry.rank;
        }
        const newSelfRank = selfEntry ? selfEntry.rank : st.rank;
        const newEnemyRank = target.rank;

        const reward = parseItems(getHtConst(ctx.config, 4, "[{20211401,100}]"));
        const finalReward = win
          ? reward
          : reward.map((r) => ({ id: r.id, num: Math.max(1, Math.floor(r.num / 2)) }));
        grantItems(ctx, finalReward);

        const logItem = {
          recordId: replayId,
          sec: nowSec(ctx),
          result: win ? 1 : 2,
          atkId: brief.id,
          atkServer: SERVER_ID,
          atkName: brief.name,
          atkRank: newSelfRank,
          atkLevel: brief.level,
          atkShow: buildShowStr(ctx.player),
          enemyId: target.id,
          enemyServer: target.serverId || SERVER_ID,
          enemyName: target.name,
          enemyRank: newEnemyRank,
          enemyLevel: target.level,
          enemyShow: target.show || [],
        };
        const selfLogs = ensureLogBucket(db, brief.id);
        selfLogs.atk.unshift(logItem);
        if (selfLogs.atk.length > MAX_LOGS) selfLogs.atk.length = MAX_LOGS;
        if (!target.isRob) {
          const enemyLogs = ensureLogBucket(db, target.id);
          enemyLogs.def.unshift(logItem);
          if (enemyLogs.def.length > MAX_LOGS) enemyLogs.def.length = MAX_LOGS;
        }

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        if (typeof ctx.send === "function" && protocol.s1toc2.has(31804)) {
          ctx.send(31804, fillReply(protocol, 31804, {
            r2e3sult: win ? 1 : 2,
            r2e3play_id: toInt64Str(replayId),
            s2e3lf_old_rank: oldSelfRank,
            s2e3lf_now_rank: newSelfRank,
            e2n3emy_old_rank: oldEnemyRank,
            e2n3emy_now_rank: newEnemyRank,
            e2n3emy_name: target.name,
            e2n3emy_server_id: target.serverId || SERVER_ID,
            e2n3emy_show: target.show || [],
            g2a3in: finalReward.map((r) => ({ i2t3em: r.id, n2u3m: r.num })),
            b2a3ttle_type: 0,
            r2o3und_end: clampInt(toNum(sim?.roundEnd, 3), 1, 30),
            r2o3und_max: clampInt(toNum(sim?.roundMax, 20), 1, 30),
            o2b3jects: Array.isArray(sim?.o2b3jects) && sim.o2b3jects.length >= 2
              ? sim.o2b3jects.map((o, i) => ({ ...o, s2h3ow: i === 0 ? buildShowStr(ctx.player) : (target.show || []) }))
              : [
                  {
                    i2d: toInt64Str(brief.id),
                    g2r3oup: 1,
                    s2e3rver_id: SERVER_ID,
                    n2a3me: brief.name,
                    s2e3x: brief.sex,
                    h2e3ros: [],
                    s2h3ow: buildShowStr(ctx.player),
                    r2e3lation: 0,
                  },
                  {
                    i2d: toInt64Str(target.id),
                    g2r3oup: 2,
                    s2e3rver_id: target.serverId || SERVER_ID,
                    n2a3me: target.name,
                    s2e3x: 1,
                    h2e3ros: [],
                    s2h3ow: target.show || [],
                    r2e3lation: 0,
                  },
                ],
            p2_3stat: Array.isArray(sim?.p2_3stat) ? sim.p2_3stat : [],
            n2e3w_challenge: st.challengeTimes,
            n2u3m: st.ticketNum,
          }));
        }

        return fillReply(protocol, 31803, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31805,
      status: "implemented",
      note: "天梯扫荡（消耗免费次数或挑战券，发放配置奖励）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const times = clampInt(toNum(ctx.data?.t2i3mes, 1), 0, 10);
        if (times <= 0 || times > 5) {
          return fillReply(protocol, 31805, {
            c2o3de: 0,
            m2s3g: "扫荡次数无效",
            c2h3allenge_times: st.challengeTimes,
            n2u3m: st.ticketNum,
            g2a3in: [],
          });
        }
        const freeMax = Math.max(1, toNum(getHtConst(ctx.config, 1, 10), 10));
        const buyMax = Math.max(1, toNum(getHtConst(ctx.config, 2, 100), 100));
        if (st.challengeTimes + times > freeMax + buyMax) {
          return fillReply(protocol, 31805, {
            c2o3de: 0,
            m2s3g: "今日挑战次数已达上限",
            c2h3allenge_times: st.challengeTimes,
            n2u3m: st.ticketNum,
            g2a3in: [],
          });
        }
        const freeLeft = Math.max(0, freeMax - st.challengeTimes);
        const avail = freeLeft + st.ticketNum;
        if (times > avail) {
          return fillReply(protocol, 31805, {
            c2o3de: 0,
            m2s3g: "可用挑战次数不足",
            c2h3allenge_times: st.challengeTimes,
            n2u3m: st.ticketNum,
            g2a3in: [],
          });
        }
        const needTickets = Math.max(0, times - freeLeft);
        st.ticketNum -= needTickets;
        st.challengeTimes += times;
        const unitReward = parseItems(getHtConst(ctx.config, 4, "[{20211401,100}]"));
        const total = unitReward.map((r) => ({ id: r.id, num: r.num * times }));
        grantItems(ctx, total);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31805, {
          c2o3de: 1,
          m2s3g: "ok",
          c2h3allenge_times: st.challengeTimes,
          n2u3m: st.ticketNum,
          g2a3in: total.map((r) => ({ i2t3em: r.id, n2u3m: r.num })),
        });
      },
    },
    {
      id: 31806,
      status: "implemented",
      note: "购买天梯挑战券（真实扣除 h4i5ll_top_cfg[1][3] 星钻）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const times = toNum(ctx.data?.t2i3mes, 0);
        const buyMax = Math.max(1, toNum(getHtConst(ctx.config, 2, 100), 100));
        if (times <= 0 || st.buyChallengeTimes + times > buyMax) {
          return fillReply(protocol, 31806, {
            c2o3de: 0,
            m2s3g: "购买次数超出上限",
            c2h3allenge_times: st.challengeTimes,
            b2u3y_challenge_times: st.buyChallengeTimes,
            n2u3m: st.ticketNum,
          });
        }
        const unitCost = parseItems(getHtConst(ctx.config, 3, "[{1,50}]"));
        const cost = unitCost.map((c) => ({ id: c.id, num: c.num * times }));
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 31806, {
            c2o3de: 0,
            m2s3g: "星钻不足",
            c2h3allenge_times: st.challengeTimes,
            b2u3y_challenge_times: st.buyChallengeTimes,
            n2u3m: st.ticketNum,
          });
        }
        st.buyChallengeTimes += times;
        st.ticketNum += times;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31806, {
          c2o3de: 1,
          m2s3g: "ok",
          c2h3allenge_times: st.challengeTimes,
          b2u3y_challenge_times: st.buyChallengeTimes,
          n2u3m: st.ticketNum,
        });
      },
    },
    {
      id: 31807,
      status: "implemented",
      note: "提交巅峰名次竞猜（幂等防重复竞猜同一名次槽）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const type = toNum(ctx.data?.t2y3pe, 0);
        const pid = toNum(ctx.data?.p2l3ayer_id, 0);
        if (type < 1 || type > 4 || !pid) {
          return fillReply(protocol, 31807, { c2o3de: 0, m2s3g: "参数无效", t2y3pe: type, p2l3ayer_id: toInt64Str(pid) });
        }
        const top4 = db.hilltop.knockout?.top4 || [];
        if (!top4.some((p) => toNum(p.id, 0) === pid)) {
          return fillReply(protocol, 31807, { c2o3de: 0, m2s3g: "候选玩家不存在", t2y3pe: type, p2l3ayer_id: toInt64Str(pid) });
        }
        if (st.guessMap[String(type)]) {
          return fillReply(protocol, 31807, { c2o3de: 0, m2s3g: "该名次已竞猜", t2y3pe: type, p2l3ayer_id: toInt64Str(pid) });
        }
        if (Object.values(st.guessMap).some((id) => toNum(id, 0) === pid)) {
          return fillReply(protocol, 31807, { c2o3de: 0, m2s3g: "该选手已在其他名次竞猜", t2y3pe: type, p2l3ayer_id: toInt64Str(pid) });
        }
        st.guessMap[String(type)] = pid;
        db.hilltop.guessPools[String(pid)] = toNum(db.hilltop.guessPools[String(pid)], 0) + 1;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31807, {
          c2o3de: 1,
          m2s3g: "ok",
          t2y3pe: type,
          p2l3ayer_id: toInt64Str(pid),
        });
      },
    },
    {
      id: 31808,
      status: "implemented",
      note: "刷新天梯挑战对手列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31808, {
          c2o3de: 1,
          m2s3g: "ok",
          f2l3ag: 1,
          ...buildLadderPayload(ctx, db, st),
        });
      },
    },
    {
      id: 31809,
      status: "implemented",
      note: "巅峰殿堂前四与今日点赞列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const top4 = db.hilltop.knockout?.top4 || [];
        const list = top4.map((p, idx) => ({
          i2d: toInt64Str(p.id),
          n2a3me: p.name,
          l2e3vel: clampInt(p.level, 1, 1000),
          f2c: toInt64Str(p.fc),
          o2f3ficer: clampInt(p.officer, 0, 127),
          s2h3ow: [],
          s2r3v_id: p.serverId || SERVER_ID,
          r2a3nk: idx + 1,
          t2i3mes: Math.max(0, toNum(db.hilltop.topLikes[String(p.id)], 0)),
        }));
        const like = st.likeIds.map((id) => ({ i2d: toInt64Str(id) }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31809, { l2i3st: list, l2i3ke: like });
      },
    },
    {
      id: 31810,
      status: "implemented",
      note: "巅峰淘汰赛对阵图",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHilltopState(ctx, db);
        const rooms = db.hilltop.knockout?.rooms || [];
        const list = rooms.map((r) => ({
          w2i3n_id: toInt64Str(r.winId),
          s2t3age: r.stage,
          r2o3om: r.room,
          b2a3ttle: [r.a, r.b].map((p) => ({
            i2d: toInt64Str(p.id),
            n2a3me: p.name,
            l2e3vel: clampInt(p.level, 1, 1000),
            f2c: toInt64Str(p.fc),
            o2f3ficer: clampInt(p.officer, 0, 127),
            s2h3ow: [],
            s2r3v_id: p.serverId || SERVER_ID,
            i2s3_akt: p.isAkt ? 1 : 0,
            w2i3n: p.win || 0,
          })),
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31810, { l2i3st: list });
      },
    },
    {
      id: 31811,
      status: "implemented",
      note: "巅峰赛季状态同步",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const bounds = cycleBounds(nowSec(ctx), 7);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31811, {
          s2e3ason: 1,
          s2t3age: 10, // tianti
          c2h3allenge_times: clampInt(st.challengeTimes, 0, 65535),
          b2u3y_challenge_times: clampInt(st.buyChallengeTimes, 0, 255),
          n2u3m: clampInt(st.ticketNum, 0, 65535),
          b2a3ttle_status: 1,
          e2n3d_time: bounds.over,
        });
      },
    },
    {
      id: 31812,
      status: "implemented",
      note: "进入巅峰天梯并获取前三与挑战对手",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31812, buildLadderPayload(ctx, db, st));
      },
    },
    {
      id: 31813,
      status: "implemented",
      note: "淘汰赛房间详情与阵容信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHilltopState(ctx, db);
        const roomNo = toNum(ctx.data?.r2o3om, 1);
        const rooms = db.hilltop.knockout?.rooms || [];
        const room = rooms.find((r) => r.room === roomNo) || rooms[0];
        const bounds = cycleBounds(nowSec(ctx), 7);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31813, {
          r2o3om: room?.room || roomNo,
          b2a3ttle_status: 3,
          e2n3d_time: bounds.over,
          w2i3n_id: toInt64Str(room?.winId || 0),
          r2e3cord_id: toInt64Str(room?.recordId || 0),
          b2a3ttle: [room?.a, room?.b].filter(Boolean).map((p) => ({
            i2d: toInt64Str(p.id),
            n2a3me: p.name,
            l2e3vel: clampInt(p.level, 1, 1000),
            f2c: toInt64Str(p.fc),
            s2h3ow: [],
            s2r3v_id: p.serverId || SERVER_ID,
            w2i3n: p.win || 0,
            h2e3ro: buildNpcLineupHeroes(`ht_${p.id}`, ctx.config, p.level, 4),
            b2e3ast: buildLineupBeasts(`htb_${p.id}`, ctx.config, 1),
            l2o3vers: [],
          })),
        });
      },
    },
    {
      id: 31814,
      status: "implemented",
      note: "淘汰赛房间回放记录",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHilltopState(ctx, db);
        const stage = toNum(ctx.data?.s2t3age, 5);
        const roomNo = toNum(ctx.data?.r2o3om, 1);
        const rooms = db.hilltop.knockout?.rooms || [];
        const room = rooms.find((r) => r.stage === stage && r.room === roomNo) || rooms[0];
        saveGlobalDb(ctx.store, acc);
        const aHeroes = room?.a
          ? buildNpcLineupHeroes(`htr_${room.a.id}`, ctx.config, room.a.level, 4)
          : buildLineupHeroes(ctx.player, ctx.config, 4);
        const bHeroes = room?.b
          ? buildNpcLineupHeroes(`htr_${room.b.id}`, ctx.config, room.b.level, 4)
          : buildNpcLineupHeroes("htr_def", ctx.config, 55, 4);
        return fillReply(protocol, 31814, {
          s2t3age: room?.stage || stage,
          r2o3om: room?.room || roomNo,
          b2a3ttle: [room?.a, room?.b].filter(Boolean).map((p) => ({
            i2d: toInt64Str(p.id),
            n2a3me: p.name,
            l2e3vel: clampInt(p.level, 1, 1000),
            f2c: toInt64Str(p.fc),
            o2f3ficer: clampInt(p.officer, 0, 127),
            s2h3ow: [],
            s2r3v_id: p.serverId || SERVER_ID,
            i2s3_akt: p.isAkt ? 1 : 0,
            w2i3n: p.win || 0,
          })),
          r2e3cord: room
            ? [
                {
                  t2i3mes: 1,
                  r2e3cord_id: toInt64Str(room.recordId),
                  i2s3_win: 1,
                  a2k3t_fc: toInt64Str(room.a.fc),
                  h2e3ro: aHeroes,
                  a2k3t_beast: buildLineupBeasts(`htrb_a_${room.a.id}`, ctx.config, 1),
                  a2k3t_lovers: [],
                  d2e3f_fc: toInt64Str(room.b.fc),
                  d2e3f_hero: bHeroes,
                  d2e3f_beast: buildLineupBeasts(`htrb_b_${room.b.id}`, ctx.config, 1),
                  d2e3f_lovers: [],
                },
              ]
            : [],
        });
      },
    },
    {
      id: 31815,
      status: "implemented",
      note: "点赞巅峰强者（每日限次防刷，发放 h4i5ll_top_cfg[1][31] 奖励）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const targetId = toNum(ctx.data?.i2d, 0);
        const maxLike = Math.max(1, toNum(getHtConst(ctx.config, 19, 4), 4));
        const top4 = db.hilltop.knockout?.top4 || [];
        if (!targetId || !top4.some((p) => toNum(p.id, 0) === targetId)) {
          return fillReply(protocol, 31815, { c2o3de: 0, m2s3g: "无效点赞目标", i2d: toInt64Str(targetId) });
        }
        if (st.likeIds.includes(targetId)) {
          return fillReply(protocol, 31815, { c2o3de: 0, m2s3g: "今日已点赞该玩家", i2d: toInt64Str(targetId) });
        }
        if (st.likeIds.length >= maxLike) {
          return fillReply(protocol, 31815, { c2o3de: 0, m2s3g: "今日点赞次数已用完", i2d: toInt64Str(targetId) });
        }
        st.likeIds.push(targetId);
        db.hilltop.topLikes[String(targetId)] = toNum(db.hilltop.topLikes[String(targetId)], 0) + 1;
        grantItems(ctx, parseItems(getHtConst(ctx.config, 31, "[{2,1000}]")));
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31815, { c2o3de: 1, m2s3g: "ok", i2d: toInt64Str(targetId) });
      },
    },
    {
      id: 31816,
      status: "implemented",
      note: "查询巅峰商店购买次数",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const list = Object.entries(st.shopBought).map(([id, num]) => ({
          i2d: toNum(id, 0),
          n2u3m: toNum(num, 0),
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31816, { l2i3st: list });
      },
    },
    {
      id: 31817,
      status: "implemented",
      note: "购买巅峰商店道具（真实扣费、限购校验、返回累计购买数量）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHilltopState(ctx, db);
        const id = toNum(ctx.data?.i2d, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const row = getHtShopMap(ctx.config)[String(id)];
        if (!row || num <= 0) {
          return fillReply(protocol, 31817, { c2o3de: 0, m2s3g: "商品不存在或数量无效", i2d: id, n2u3m: 0 });
        }
        const limit = toNum(row.l2i3mit, 0);
        const bought = toNum(st.shopBought[String(id)], 0);
        if (limit > 0 && bought + num > limit) {
          return fillReply(protocol, 31817, { c2o3de: 0, m2s3g: "已达限购上限", i2d: id, n2u3m: bought });
        }
        const loss = parseItems(row.l2o3ss).map((it) => ({ id: it.id, num: it.num * num }));
        if (!spendItems(ctx, loss)) {
          return fillReply(protocol, 31817, { c2o3de: 0, m2s3g: "货币不足", i2d: id, n2u3m: bought });
        }
        const gain = parseItems(row.g2a3in).map((it) => ({ id: it.id, num: it.num * num }));
        grantItems(ctx, gain);
        st.shopBought[String(id)] = bought + num;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31817, { c2o3de: 1, m2s3g: "ok", i2d: id, n2u3m: bought + num });
      },
    },
  ];
}
