// 圣域争霸系统（xkcholylandctrl.ts — 21 条协议：32100–32109, 32111–32121）
// 配置表：holy_land_cfg（1=常量, 2=赛区类型, 3=排行奖励, 4=展示奖励）
//        holy_land_shop_cfg（2=商店）
//        holy_land_token_cfg（1=常量, 3=战令付费/经验购买, 4=周经验）
// 成功码约定（由 xkcholylandctrl.ts 验证）：code = 1 成功，0 失败。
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
  buildShowKeyValStr,
  buildLineupHeroes,
  buildNpcLineupHeroes,
  toUnobfuscatedHeroes,
  buildLineupBeasts,
  cycleBounds,
} from "./land-common.js";

const DAILY_LIKE_LIMIT = 3;
const TOKEN_EXP_PER_LEV = 100;
const TOKEN_MAX_LEV = 10;

// holy_land_token_cfg 不含表 2 档位奖励，这里按真实道具 ID（圣地币 38 等）构建 10 档奖励轨
const SYNTH_TOKEN_REWARDS = Array.from({ length: TOKEN_MAX_LEV }, (_, i) => {
  const lev = i + 1;
  return {
    giftId: lev,
    giftLev: lev,
    grades: {
      0: [{ id: 38, num: 200 + lev * 50 }],
      1: [{ id: 38, num: 600 + lev * 100 }, { id: 20110102, num: 2 }],
      2: [{ id: 38, num: 1200 + lev * 200 }, { id: 250210401, num: 1 }],
    },
  };
});

function getHlCfg(config) {
  return readConfig(config, "holy_land_cfg") || {};
}

function getHlConst(config, key, fallback) {
  const tbl = getHlCfg(config)?.["1"] || {};
  for (const row of Object.values(tbl)) {
    if (row && (row.k2e3y === key || row.key === key)) return row.v2a3l;
  }
  return tbl[key]?.v2a3l ?? fallback;
}

function getHlShopMap(config) {
  return readConfig(config, "holy_land_shop_cfg")?.["2"] || {};
}

function getHlTokenCfg(config) {
  return readConfig(config, "holy_land_token_cfg") || {};
}

function ensureHolylandState(ctx, db) {
  const baseGuessCoin = Math.max(100, toNum(getHlConst(ctx.config, "base_guess_coin", 100), 100));
  const land = getLandState(ctx.player);
  const day = dayKeyOf(ctx);
  if (!land.holyland || typeof land.holyland !== "object") {
    land.holyland = {
      period: 1,
      dailyKey: day,
      tokenExp: 0,
      tokenWeekExp: 0,
      tokenLev: 0,
      tokenBuyState: { 1: 0, 2: 0 },
      tokenClaimed: {},
      shopBuy: {},
      guessCoin: baseGuessCoin,
      guessBets: {},
      guessHistory: [],
      likedIds: [],
      winCount: 2,
      failCount: 1,
      score: 600,
    };
  }
  const st = land.holyland;
  if (st.dailyKey !== day) {
    st.dailyKey = day;
    st.likedIds = [];
  }
  if (!st.tokenBuyState || typeof st.tokenBuyState !== "object") st.tokenBuyState = { 1: 0, 2: 0 };
  if (!st.tokenClaimed || typeof st.tokenClaimed !== "object") st.tokenClaimed = {};
  if (!st.shopBuy || typeof st.shopBuy !== "object") st.shopBuy = {};
  if (!st.guessBets || typeof st.guessBets !== "object") st.guessBets = {};
  if (!Array.isArray(st.guessHistory)) st.guessHistory = [];
  if (!Array.isArray(st.likedIds)) st.likedIds = [];
  ensureBracket(ctx, db);
  return st;
}

function makePlayerEntry(p, pos, config, isSelf = false) {
  const rawHeroes = isSelf ? p.heroes : buildNpcLineupHeroes(`hl_${p.id}`, config, p.level || 55, 4);
  return {
    player_id: toInt64Str(p.id),
    name: p.name,
    server_id: p.serverId || SERVER_ID,
    lev: clampInt(p.level || 50, 1, 1000),
    fc: toInt64Str(p.fc || 10000),
    show: isSelf ? p.showKV || [] : [],
    // 圣域 32107/32112/32114/32119 的 hero 子数组使用未混淆字段名（id/base_id/stage/lev/star/pos）
    hero: toUnobfuscatedHeroes(rawHeroes),
    beast: buildLineupBeasts(`hlb_${p.id}`, config, 1),
    pos,
  };
}

function ensureBracket(ctx, db) {
  if (db.holyland.matches && db.holyland.prelimRanks) return;
  const brief = safePlayerBrief(ctx.player);
  const fighters = [
    ...NPC_PROFILES.slice(0, 7).map((n) => ({ id: n.id, name: n.name, level: n.level, fc: n.fc, serverId: SERVER_ID })),
    { id: brief.id || 1, name: brief.name, level: brief.level, fc: brief.fc, serverId: SERVER_ID },
  ];
  const prelimRanks = [];
  for (let zone = 1; zone <= 4; zone++) {
    const rankList = fighters.slice(0, 4).map((f, idx) => ({
      pos: idx + 1,
      player_id: toInt64Str(f.id),
      name: f.name,
      server_id: f.serverId,
      score: 1200 - idx * 150,
    }));
    prelimRanks.push({ zone, rank_list: rankList });
  }
  const matches = [];
  for (let stage = 2; stage <= 8; stage++) {
    const f1 = fighters[0];
    const f2 = fighters[1];
    matches.push({
      stage,
      zone: 1,
      zone_s: 1,
      room: 1,
      record_id: toInt64Str(allocReplayId(db)),
      player_list: [
        { pos: 1, player_id: toInt64Str(f1.id), name: f1.name, lev: f1.level, server_id: SERVER_ID, fc: toInt64Str(f1.fc), show: [], result: 1 },
        { pos: 2, player_id: toInt64Str(f2.id), name: f2.name, lev: f2.level, server_id: SERVER_ID, fc: toInt64Str(f2.fc), show: [], result: 0 },
      ],
    });
  }
  db.holyland.prelimRanks = prelimRanks;
  db.holyland.matches = matches;
  if (!db.holyland.guessTotals || typeof db.holyland.guessTotals !== "object") db.holyland.guessTotals = {};
  for (const f of fighters.slice(0, 2)) {
    const k = String(f.id);
    if (!db.holyland.guessTotals[k]) {
      db.holyland.guessTotals[k] = { playerId: f.id, totalCoin: 500, num: 5, pos: f.id === fighters[0].id ? 1 : 2 };
    }
  }
}

function getPlayerRankPos(ctx, db) {
  const brief = safePlayerBrief(ctx.player);
  const top = buildTopList(ctx, db);
  const found = top.find((r) => toNum(r.player_id, 0) === brief.id);
  return found ? found.rank : 16;
}

function buildTopList(ctx, db) {
  const st = getLandState(ctx.player).holyland || { likedIds: [] };
  const brief = safePlayerBrief(ctx.player);
  const pool = NPC_PROFILES.slice(0, 3).map((n) => ({
    id: n.id,
    name: n.name,
    level: n.level,
    fc: n.fc,
    serverId: SERVER_ID,
    show: [],
  }));
  // 将当前玩家加入排行候选（若战力足够或列表不足）
  pool.push({
    id: brief.id,
    name: brief.name,
    level: brief.level,
    fc: brief.fc,
    serverId: SERVER_ID,
    show: buildShowKeyValStr(ctx.player),
  });
  pool.sort((a, b) => b.fc - a.fc);
  return pool.slice(0, 3).map((p, idx) => ({
    rank: idx + 1,
    player_id: toInt64Str(p.id),
    name: p.name,
    server_id: p.serverId,
    level: clampInt(p.level, 1, 1000),
    fc: toInt64Str(p.fc),
    show: p.show,
    like_count: Math.max(0, toNum(db.holyland.topLikes[String(p.id)], 0)),
    like_status: st.likedIds.includes(p.id) ? 1 : 0,
  }));
}

function getGuessContenders(ctx, db) {
  const m = (db.holyland.matches || [])[0];
  const brief = safePlayerBrief(ctx.player);
  const heroes = buildLineupHeroes(ctx.player, ctx.config, 6);
  const selfObj = { id: brief.id, name: brief.name, level: brief.level, fc: brief.fc, serverId: SERVER_ID, showKV: buildShowKeyValStr(ctx.player), heroes };
  const a = m?.player_list?.[0];
  const b = m?.player_list?.[1];
  const f1 = a ? { id: toNum(a.player_id), name: a.name, level: a.lev, fc: toNum(a.fc), serverId: a.server_id } : NPC_PROFILES[0];
  const f2 = b ? { id: toNum(b.player_id), name: b.name, level: b.lev, fc: toNum(b.fc), serverId: b.server_id } : NPC_PROFILES[1];
  return [
    makePlayerEntry(f1.id === brief.id ? selfObj : f1, 1, ctx.config, f1.id === brief.id),
    makePlayerEntry(f2.id === brief.id ? selfObj : f2, 2, ctx.config, f2.id === brief.id),
  ];
}

export function createHolylandHandlers(protocol) {
  return [
    {
      id: 32100,
      status: "partial",
      note: "圣域战令信息（holy_land_token_cfg 缺表2奖励明细，采用真实道具合成10档奖励轨）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const tokenCfg = getHlTokenCfg(ctx.config);
        const c1 = tokenCfg?.["3"]?.["1"] || { c2h3arge: 260001 };
        const c2 = tokenCfg?.["3"]?.["2"] || { c2h3arge: 260002 };
        const list = SYNTH_TOKEN_REWARDS.map((t) => ({
          gift_id: t.giftId,
          grade_info: [0, 1, 2].map((g) => {
            const key = `${t.giftId}:${g}`;
            const claimed = !!st.tokenClaimed[key];
            const unlocked = st.tokenLev >= t.giftLev && (g === 0 || st.tokenBuyState[g] === 1);
            return {
              grade: g,
              gift_lev: t.giftLev,
              award: (t.grades[g] || []).map((it) => ({ base_id: it.id, num: it.num })),
              statue: claimed ? 2 : unlocked ? 1 : 0,
            };
          }),
        }));
        const levData = SYNTH_TOKEN_REWARDS.map((t) => ({
          lev: t.giftLev,
          num: t.giftLev * TOKEN_EXP_PER_LEV,
        }));
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32100, {
          lev: st.tokenLev,
          exp: st.tokenExp,
          stage: 1,
          grade_list: [
            { grade: 1, charge_id: toNum(c1.c2h3arge, 260001), buy_state: clampInt(st.tokenBuyState[1], 0, 1) },
            { grade: 2, charge_id: toNum(c2.c2h3arge, 260002), buy_state: clampInt(st.tokenBuyState[2], 0, 1) },
          ],
          list,
          lev_data: levData,
          week_exp: st.tokenWeekExp,
        });
      },
    },
    {
      id: 32101,
      status: "partial",
      note: "领取圣域战令奖励（幂等校验、对应合成奖励轨发放真实道具）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const reqList = Array.isArray(ctx.data?.grade_rewards) ? ctx.data.grade_rewards : [];
        if (reqList.length === 0) {
          return fillReply(protocol, 32101, { code: 0, msg: "无可领取奖励", grade_rewards: [] });
        }
        const claimed = [];
        const grants = [];
        for (const req of reqList) {
          const giftId = toNum(req.gift_id, 0);
          const grade = toNum(req.grade, -1);
          const row = SYNTH_TOKEN_REWARDS.find((t) => t.giftId === giftId);
          if (!row || (grade !== 0 && grade !== 1 && grade !== 2)) continue;
          const key = `${giftId}:${grade}`;
          if (st.tokenClaimed[key]) continue;
          if (st.tokenLev < row.giftLev) continue;
          if (grade > 0 && st.tokenBuyState[grade] !== 1) continue;
          st.tokenClaimed[key] = 1;
          claimed.push({ grade, gift_id: giftId });
          grants.push(...(row.grades[grade] || []));
        }
        if (claimed.length === 0) {
          return fillReply(protocol, 32101, { code: 0, msg: "没有符合领取条件的奖励", grade_rewards: [] });
        }
        grantItems(ctx, grants);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32101, { code: 1, msg: "ok", grade_rewards: claimed });
      },
    },
    {
      id: 32102,
      status: "implemented",
      note: "购买圣域战令经验（消耗星钻，配置源自 holy_land_token_cfg[3][1]）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const buyNum = toNum(ctx.data?.buy_num, 0);
        if (buyNum <= 0 || buyNum > 100) {
          return fillReply(protocol, 32102, { code: 0, msg: "购买数量无效", buy_num: 0 });
        }
        if (st.tokenLev >= TOKEN_MAX_LEV || st.tokenExp >= TOKEN_MAX_LEV * TOKEN_EXP_PER_LEV) {
          return fillReply(protocol, 32102, { code: 0, msg: "战令已满级", buy_num: 0 });
        }
        const cfg = getHlTokenCfg(ctx.config)?.["3"]?.["1"] || { c2o3st: 100, b2u3y_exp: 10 };
        const unitCost = Math.max(1, toNum(cfg.c2o3st, 100));
        const unitExp = Math.max(1, toNum(cfg.b2u3y_exp, 10));
        if (!spendItems(ctx, [{ id: 1, num: unitCost * buyNum }])) {
          return fillReply(protocol, 32102, { code: 0, msg: "星钻不足", buy_num: 0 });
        }
        st.tokenExp += unitExp * buyNum;
        st.tokenWeekExp += unitExp * buyNum;
        st.tokenLev = Math.min(TOKEN_MAX_LEV, Math.floor(st.tokenExp / TOKEN_EXP_PER_LEV));
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32102, { code: 1, msg: "ok", buy_num: buyNum });
      },
    },
    {
      id: 32103,
      status: "implemented",
      note: "圣域争霸赛季状态信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const now = nowSec(ctx);
        const bounds = cycleBounds(now, 28);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32103, {
          status: 5,
          stage: 5,
          battle_status: 1,
          battle_status_end_time: bounds.over,
          open_time: bounds.start,
          over_time: bounds.over - 1800,
          open_status: 1,
          period: db.holyland.period || 1,
          final_sign: 1,
        });
      },
    },
    {
      id: 32104,
      status: "implemented",
      note: "圣域排行前三与个人排名/点赞统计",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const top = buildTopList(ctx, db);
        const rankPos = getPlayerRankPos(ctx, db);
        const selfId = String(safePlayerBrief(ctx.player).id);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32104, {
          cur_rank: rankPos,
          last_rank: rankPos,
          max_rank: rankPos,
          like_count: Math.max(0, toNum(db.holyland.topLikes[selfId], 0)),
          top_list: top,
        });
      },
    },
    {
      id: 32105,
      status: "implemented",
      note: "圣域商店购买次数与排名资格查询",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const period = db.holyland.period || 1;
        const shopMap = getHlShopMap(ctx.config);
        const goodsList = Object.values(shopMap)
          .filter((r) => toNum(r.period, 1) === period)
          .map((r) => ({
            id: toNum(r.i2d, 0),
            buy_num: toNum(st.shopBuy[String(r.i2d)], 0),
          }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32105, {
          goods_list: goodsList,
          rank_pos: getPlayerRankPos(ctx, db),
          period,
        });
      },
    },
    {
      id: 32106,
      status: "implemented",
      note: "购买圣域商店道具（校验限购/排名条件，真实扣除圣地币38并发放道具）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const id = toNum(ctx.data?.id, 0);
        const num = toNum(ctx.data?.num, 0);
        const period = toNum(ctx.data?.period, 1) || db.holyland.period || 1;
        const row = getHlShopMap(ctx.config)[String(id)];
        if (!row || num <= 0) {
          return fillReply(protocol, 32106, { code: 0, msg: "商品不存在或数量无效", id, num: 0 });
        }
        if (toNum(row.period, 1) !== period) {
          return fillReply(protocol, 32106, { code: 0, msg: "期数不匹配", id, num: 0 });
        }
        const rankPos = getPlayerRankPos(ctx, db);
        const reqRank = toNum(row.buy_conds?.holy_land_rank, 0);
        if (reqRank > 0 && (rankPos <= 0 || rankPos > reqRank)) {
          return fillReply(protocol, 32106, { code: 0, msg: "圣域排名未达标", id, num: 0 });
        }
        const limit = toNum(row.limit_times, 0);
        const bought = toNum(st.shopBuy[String(id)], 0);
        if (limit > 0 && bought + num > limit) {
          return fillReply(protocol, 32106, { code: 0, msg: "已达限购上限", id, num: 0 });
        }
        const gainItemId = toNum(row.b2a3se_id, 0);
        if (gainItemId <= 0) {
          return fillReply(protocol, 32106, { code: 0, msg: "商品配置无效", id, num: 0 });
        }
        const cost = parseItems(row.p2r3ice).map((it) => ({ id: it.id, num: it.num * num }));
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 32106, { code: 0, msg: "圣地币不足", id, num: 0 });
        }
        const gainNum = Math.max(1, toNum(row.n2u3m, 1)) * num;
        grantItems(ctx, [{ id: gainItemId, num: gainNum }]);
        st.shopBuy[String(id)] = bought + num;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32106, { code: 1, msg: "ok", id, num: bought + num });
      },
    },
    {
      id: 32107,
      status: "implemented",
      note: "圣域预选赛当前对阵信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const contenders = getGuessContenders(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32107, {
          stage: 1,
          record_id: toInt64Str(allocReplayId(db)),
          result: 1,
          join_sign: 1,
          pk_list: contenders,
        });
      },
    },
    {
      id: 32108,
      status: "implemented",
      note: "圣域预选赛分区排行",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32108, {
          stage_list: db.holyland.prelimRanks || [],
          result_list: [{ win: clampInt(st.winCount, 0, 127), fail: clampInt(st.failCount, 0, 127) }],
          self_zone: 1,
        });
      },
    },
    {
      id: 32109,
      status: "implemented",
      note: "圣域预选赛晋级结果",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32109, {
          status: 1,
          zone: 1,
          pos: getPlayerRankPos(ctx, db),
          period: db.holyland.period || 1,
          sign: 1,
        });
      },
    },
    {
      id: 32111,
      status: "implemented",
      note: "圣域淘汰赛 32强->4强->决赛 对阵列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32111, {
          stage_list: db.holyland.matches || [],
        });
      },
    },
    {
      id: 32112,
      status: "implemented",
      note: "我的当前对阵详情",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const m = (db.holyland.matches || [])[0];
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32112, {
          record_id: m?.record_id || "0~0",
          list: getGuessContenders(ctx, db),
        });
      },
    },
    {
      id: 32113,
      status: "implemented",
      note: "我的历史对阵列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const list = (db.holyland.matches || []).slice(0, 3).map((m, idx) => ({
          stage: m.stage,
          zone: m.zone,
          zone_s: m.zone_s,
          room: m.room,
          round: idx + 1,
          record_id: m.record_id,
          player_list: (m.player_list || []).map((p) => ({
            ...p,
            pos: clampInt(p.pos, 0, 127),
          })),
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32113, { list });
      },
    },
    {
      id: 32114,
      status: "implemented",
      note: "圣域竞猜对阵与当前押注信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const contenders = getGuessContenders(ctx, db);
        const m = (db.holyland.matches || [])[0];
        const session = 1;
        const bet = st.guessBets[String(session)] || null;
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32114, {
          list: contenders,
          record_id: m?.record_id || "0~0",
          guess_coin: Math.max(0, toNum(st.guessCoin, 0)),
          guess_tar_id: toInt64Str(bet?.tarId || 0),
          guess_tar_coin: Math.max(0, toNum(bet?.coin, 0)),
          player_id: toInt64Str(contenders[0]?.player_id || 0),
          session,
        });
      },
    },
    {
      id: 32115,
      status: "implemented",
      note: "圣域竞猜押注（真实扣除竞猜币并写入全服押注池）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const tarId = toNum(ctx.data?.tar_id, 0);
        const coin = toNum(ctx.data?.coin, 0);
        const maxCoin = Math.max(100, toNum(getHlConst(ctx.config, "max_guess_coin", 800), 800));
        const contenders = getGuessContenders(ctx, db);
        const validTar = contenders.some((c) => toNum(c.player_id, 0) === tarId);
        if (!validTar) {
          return fillReply(protocol, 32115, { code: 0, msg: "无效竞猜目标" });
        }
        if (coin <= 0 || coin > maxCoin) {
          return fillReply(protocol, 32115, { code: 0, msg: "竞猜币数量超出范围" });
        }
        const session = 1;
        const prev = st.guessBets[String(session)];
        if (prev && toNum(prev.tarId, 0) > 0 && toNum(prev.tarId, 0) !== tarId) {
          return fillReply(protocol, 32115, { code: 0, msg: "本场已押注其他选手" });
        }
        const prevCoin = prev && toNum(prev.tarId, 0) === tarId ? toNum(prev.coin, 0) : 0;
        if (prevCoin + coin > maxCoin) {
          return fillReply(protocol, 32115, { code: 0, msg: "单场押注超出上限" });
        }
        if (st.guessCoin < coin) {
          return fillReply(protocol, 32115, { code: 0, msg: "竞猜币不足" });
        }
        const m = (db.holyland.matches || [])[0];
        st.guessCoin -= coin;
        st.guessBets[String(session)] = {
          tarId,
          coin: prevCoin + coin,
        };
        const poolKey = String(tarId);
        if (!db.holyland.guessTotals[poolKey]) {
          db.holyland.guessTotals[poolKey] = {
            playerId: tarId,
            totalCoin: 0,
            num: 0,
            pos: toNum(contenders[0]?.player_id, 0) === tarId ? 1 : 2,
          };
        }
        db.holyland.guessTotals[poolKey].totalCoin += coin;
        db.holyland.guessTotals[poolKey].num += 1;

        st.guessHistory.unshift({
          stage: m?.stage || 5,
          record_id: m?.record_id || "0~0",
          guess_result: 0,
          gain_coin: 0,
          session,
          object_list: (m?.player_list || []).map((p) => ({
            ...p,
            pos: clampInt(p.pos, 0, 127),
          })),
        });
        if (st.guessHistory.length > 20) st.guessHistory.length = 20;

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32115, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32116,
      status: "implemented",
      note: "我的圣域竞猜记录",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32116, { list: st.guessHistory });
      },
    },
    {
      id: 32117,
      status: "implemented",
      note: "圣域冠亚季军榜单",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const top = buildTopList(ctx, db).map((t) => ({
          rank: t.rank,
          player_id: t.player_id,
          name: t.name,
          server_id: t.server_id,
          level: t.level,
          fc: t.fc,
          show: t.show,
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32117, { top_list: top });
      },
    },
    {
      id: 32118,
      status: "implemented",
      note: "圣域竞猜押注实时汇总",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const objectList = Object.values(db.holyland.guessTotals || {}).map((g) => ({
          player_id: toInt64Str(g.playerId),
          total_coin: Math.max(0, toNum(g.totalCoin, 0)),
          num: clampInt(g.num, 0, 32767),
          pos: clampInt(g.pos, 0, 127),
        }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32118, { object_list: objectList });
      },
    },
    {
      id: 32119,
      status: "implemented",
      note: "圣域实时观战阵容预览",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32119, { list: getGuessContenders(ctx, db) });
      },
    },
    {
      id: 32120,
      status: "implemented",
      note: "点赞圣域强者（每日限次防刷，发放金币奖励）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureHolylandState(ctx, db);
        const targetId = toNum(ctx.data?.player_id, 0);
        const top = buildTopList(ctx, db);
        if (!targetId || !top.some((t) => toNum(t.player_id, 0) === targetId)) {
          return fillReply(protocol, 32120, { code: 0, msg: "无效目标" });
        }
        if (st.likedIds.includes(targetId)) {
          return fillReply(protocol, 32120, { code: 0, msg: "今日已点赞该玩家" });
        }
        if (st.likedIds.length >= DAILY_LIKE_LIMIT) {
          return fillReply(protocol, 32120, { code: 0, msg: "今日点赞次数已用完" });
        }
        st.likedIds.push(targetId);
        const key = String(targetId);
        db.holyland.topLikes[key] = toNum(db.holyland.topLikes[key], 0) + 1;
        grantItems(ctx, [{ id: 2, num: 1000 }]);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 32120, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32121,
      status: "implemented",
      note: "圣域跨玩法资格日志（联动 jxjz 与 hilltop 玩家进度）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureHolylandState(ctx, db);
        const land = getLandState(ctx.player);
        const now = nowSec(ctx);
        const jxStep = toNum(land.jxjz?.stageStep, 11);
        const jxScore = toNum(land.jxjz?.stageHonour, 0);
        const htRank = toNum(land.hilltop?.rank, 0) || 50;
        const typeCfg = getHlCfg(ctx.config)?.["2"] || {};
        const list = Object.keys(typeCfg).map((k) => {
          const pType = toNum(k, 0);
          return {
            p_type: clampInt(pType, 1, 127),
            rank: pType === 1 ? htRank : pType === 2 ? Math.max(1, 100 - Math.floor(jxScore / 200)) : 20,
            stage: pType === 2 ? 1 : pType === 3 ? 1 : 0,
            score: pType === 2 ? clampInt(jxScore, 0, 32767) : pType === 1 ? clampInt(jxStep, 0, 32767) : 100,
            sec: now,
          };
        });
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 32121, { list });
      },
    },
  ];
}
