// Activities Extra Batch B — xkbstpctrl.ts（宝石消除/连连看小游戏，9 协议：18001..18009）
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  todayKey,
  weekKey,
  dayNumber,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
} from "../ext-helpers.js";

const SYS_UID = "__xk_act_extra_b_system__";
const DB_FIELD = "actExtraBDb";
const PATH = "systems/activities/act-extra-b.js";
const MAX_HURT_CAP = 50_000_000;
const RANK_LIMIT = 50;

function readCrushCfg(config) {
  const cfg = readConfig(config, "crush_game_cfg") || {};
  const s1 = cfg["1"] || {};
  const s2 = cfg["2"] || {};
  const s4 = cfg["4"] || {};
  const rewards = Object.values(s2)
    .filter((r) => r && toNum(r.i2d, 0) > 0 && typeof r.a2w3ard === "string" && r.a2w3ard.trim().length > 0)
    .map((r) => ({
      id: toNum(r.i2d, 0),
      hurt_s: toNum(r.hurt_s, 0),
      items: parseGoodsStr(r.a2w3ard),
    }))
    .sort((a, b) => a.id - b.id);
  const maxStageHurt = rewards.length > 0
    ? Math.max(...rewards.map((r) => r.hurt_s))
    : toNum(s1["10"]?.v2a3lue, 1500000);
  const props = {};
  for (const [k, r] of Object.entries(s4)) {
    const id = toNum(r?.i2d ?? k, 0);
    if (id <= 0) continue;
    props[id] = {
      id,
      cost: parseGoodsStr(r.l2o3ss),
      buy_limit: Math.max(0, toNum(r.b2u3y_limit, 50)),
      use_limit: Math.max(0, toNum(r.l2i3mit, 5)),
    };
  }
  return { rewards, maxStageHurt, props };
}

function getShowNums(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .map((s) => ({ key: clampInt(s?.k2e3y ?? s?.key, 0, 65535), val: clampInt(s?.v2a3l ?? s?.val, 0, 4294967295) }))
    .filter((s) => s.key > 0);
}

function getBstpState(player, ms) {
  const extraB = getBucket(player, "activities", "extraB", () => ({}));
  if (!extraB.bstp || typeof extraB.bstp !== "object") {
    extraB.bstp = {
      day: "",
      week: "",
      gid: 1,
      state: 0,
      hurt: 0,
      daily_hurt: 0,
      his_hurt: 0,
      use_info: {},
      buy_info: {},
      daily_reward: [],
      week_sign: 0,
    };
  }
  const st = extraB.bstp;
  const dk = todayKey(ms);
  const wk = weekKey(ms);
  if (st.week !== wk) {
    st.week = wk;
    st.week_sign = 0;
  }
  if (st.day !== dk) {
    st.day = dk;
    st.gid = Math.max(1, toNum(st.gid, 0) + 1);
    st.state = 0;
    st.hurt = 0;
    st.daily_hurt = 0;
    st.use_info = {};
    st.buy_info = {};
    st.daily_reward = [];
  }
  if (!st.use_info || typeof st.use_info !== "object") st.use_info = {};
  if (!st.buy_info || typeof st.buy_info !== "object") st.buy_info = {};
  if (!Array.isArray(st.daily_reward)) st.daily_reward = [];
  return st;
}

function ensureBstpDb(store) {
  const { acc, db } = loadGlobalDb(store, SYS_UID, DB_FIELD, () => ({}));
  if (!db.bstp || typeof db.bstp !== "object") db.bstp = { scores: {} };
  if (!db.bstp.scores || typeof db.bstp.scores !== "object") db.bstp.scores = {};
  return { acc, db, bdb: db.bstp };
}

function upsertScore(store, player, st, ms) {
  const brief = safePlayerBrief(player);
  if (brief.id <= 0) return ensureBstpDb(store).bdb;
  const { acc, bdb } = ensureBstpDb(store);
  const pid = String(brief.id);
  const dk = todayKey(ms);
  const prev = bdb.scores[pid];
  const prevDaily = prev && prev.day === dk ? toNum(prev.daily_hurt, 0) : 0;
  const entry = {
    id: brief.id,
    server_id: Math.max(1, toNum(player?.state?.core?.serverId ?? player?.state?.core?.profile?.s2r3v_id, 1)),
    name: brief.name,
    lev: brief.level,
    show: getShowNums(player),
    max_hurt: Math.max(toNum(prev?.max_hurt, 0), toNum(st.his_hurt, 0)),
    daily_hurt: Math.max(prevDaily, toNum(st.daily_hurt, 0)),
    day: dk,
    updatedAt: ms,
  };
  bdb.scores[pid] = entry;
  saveGlobalDb(store, acc);
  return bdb;
}

function mapToPairList(obj) {
  return Object.entries(obj || {})
    .map(([k, v]) => ({ base_id: toNum(k, 0), num: toNum(v, 0) }))
    .filter((x) => x.base_id > 0 && x.num > 0)
    .sort((a, b) => a.base_id - b.base_id);
}

function buildDailyTopList(bdb, myId, dk) {
  const rows = Object.values(bdb.scores || {})
    .filter((r) => r && r.day === dk && toNum(r.daily_hurt, 0) > 0)
    .sort((a, b) => toNum(b.daily_hurt, 0) - toNum(a.daily_hurt, 0) || toNum(a.updatedAt, 0) - toNum(b.updatedAt, 0));
  const topList = rows.slice(0, 10).map((r, i) => ({
    rank: i + 1,
    id: r.id,
    name: r.name,
    hurt: r.daily_hurt,
  }));
  const myIdx = rows.findIndex((r) => toNum(r.id, 0) === toNum(myId, 0));
  return { topList, myRank: myIdx >= 0 ? myIdx + 1 : 0 };
}

function buildGlobalRankList(bdb, myId) {
  const rows = Object.values(bdb.scores || {})
    .filter((r) => r && toNum(r.max_hurt, 0) > 0)
    .sort((a, b) => toNum(b.max_hurt, 0) - toNum(a.max_hurt, 0) || toNum(a.updatedAt, 0) - toNum(b.updatedAt, 0));
  const rankList = rows.slice(0, RANK_LIMIT).map((r) => ({
    id: r.id,
    server_id: r.server_id || 1,
    name: r.name,
    lev: r.lev || 1,
    show: Array.isArray(r.show) ? r.show : [],
    max_hurt: r.max_hurt,
  }));
  const myIdx = rows.findIndex((r) => toNum(r.id, 0) === toNum(myId, 0));
  return { rankList, pos: myIdx >= 0 ? myIdx + 1 : 0 };
}

function parseJsonArg(str) {
  if (typeof str !== "string" || !str.trim()) return null;
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function buildBstpHandlers(protocol) {
  return [
    {
      id: 18001,
      status: "implemented",
      path: PATH,
      note: "消除小游戏面板信息与今日榜",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const { bdb } = ensureBstpDb(ctx.store);
        const { topList, myRank } = buildDailyTopList(bdb, ctx.player?.id, st.day);
        savePlayer(ctx);
        return fillReply(protocol, 18001, {
          gid: st.gid,
          sign: dayNumber(ms),
          state: st.state,
          hurt: st.hurt,
          daily_hurt: st.daily_hurt,
          his_hurt: st.his_hurt,
          top_list: topList,
          my_rank: myRank,
          use_info: mapToPairList(st.use_info),
          daily_reward: st.daily_reward.map((stage) => ({ stage })),
          buy_info: mapToPairList(st.buy_info),
          week_sign: st.week_sign ? 1 : 0,
        });
      },
    },
    {
      id: 18002,
      status: "implemented",
      path: PATH,
      note: "开始一局消除挑战",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        st.gid = Math.max(1, toNum(st.gid, 0) + 1);
        st.state = 1;
        st.hurt = 0;
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          const { bdb } = ensureBstpDb(ctx.store);
          const { topList, myRank } = buildDailyTopList(bdb, ctx.player?.id, st.day);
          ctx.send(18001, fillReply(protocol, 18001, {
            gid: st.gid,
            sign: dayNumber(ms),
            state: st.state,
            hurt: st.hurt,
            daily_hurt: st.daily_hurt,
            his_hurt: st.his_hurt,
            top_list: topList,
            my_rank: myRank,
            use_info: mapToPairList(st.use_info),
            daily_reward: st.daily_reward.map((stage) => ({ stage })),
            buy_info: mapToPairList(st.buy_info),
            week_sign: st.week_sign ? 1 : 0,
          }));
        }
        return fillReply(protocol, 18002, { code: 1, msg: "ok" });
      },
    },
    {
      id: 18003,
      status: "implemented",
      path: PATH,
      note: "结算消除挑战并更新榜与周扫荡标记",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const payload = parseJsonArg(ctx.data?.data);
        if (!payload) return fillReply(protocol, 18003, { code: 0, msg: "参数错误" });
        const reqGid = toNum(payload.gid, 0);
        if (payload.gid !== undefined && reqGid !== st.gid) {
          return fillReply(protocol, 18003, { code: 0, msg: "局次已过期" });
        }
        const hurt = clampInt(payload.hurt, 0, MAX_HURT_CAP);
        st.hurt = st.state === 1 ? hurt : Math.max(st.hurt, hurt);
        if (hurt > st.daily_hurt) st.daily_hurt = hurt;
        if (hurt > st.his_hurt) st.his_hurt = hurt;
        st.state = 0;
        if (hurt > 0) {
          st.week_sign = 1;
          upsertScore(ctx.store, ctx.player, st, ms);
        }
        savePlayer(ctx);
        return fillReply(protocol, 18003, { code: 1, msg: "ok" });
      },
    },
    {
      id: 18004,
      status: "implemented",
      path: PATH,
      note: "局中分数检查点上报",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const payload = parseJsonArg(ctx.data?.data);
        if (!payload) return fillReply(protocol, 18004, { code: 0, msg: "参数错误" });
        const reqGid = toNum(payload.gid, 0);
        if (payload.gid !== undefined && reqGid !== st.gid) {
          return fillReply(protocol, 18004, { code: 0, msg: "局次已过期" });
        }
        const hurt = clampInt(payload.hurt, 0, MAX_HURT_CAP);
        if (hurt > st.hurt) st.hurt = hurt;
        if (hurt > st.daily_hurt) st.daily_hurt = hurt;
        if (hurt > st.his_hurt) st.his_hurt = hurt;
        if (hurt > 0) {
          upsertScore(ctx.store, ctx.player, st, ms);
        }
        savePlayer(ctx);
        return fillReply(protocol, 18004, { code: 1, msg: "ok" });
      },
    },
    {
      id: 18005,
      status: "implemented",
      path: PATH,
      note: "使用消除道具（扣背包道具与限次）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const cfg = readCrushCfg(ctx.config);
        const baseId = toNum(ctx.data?.base_id, 0);
        const prop = cfg.props[baseId];
        if (!prop) return fillReply(protocol, 18005, { code: 0, msg: "无效道具", use_info: mapToPairList(st.use_info) });
        const used = toNum(st.use_info[baseId], 0);
        if (used >= prop.use_limit) {
          return fillReply(protocol, 18005, { code: 0, msg: "今日使用次数已达上限", use_info: mapToPairList(st.use_info) });
        }
        if (!spendItems(ctx, [{ id: baseId, num: 1 }])) {
          return fillReply(protocol, 18005, { code: 0, msg: "道具不足", use_info: mapToPairList(st.use_info) });
        }
        st.use_info[baseId] = used + 1;
        savePlayer(ctx);
        return fillReply(protocol, 18005, { code: 1, msg: "ok", use_info: mapToPairList(st.use_info) });
      },
    },
    {
      id: 18006,
      status: "implemented",
      path: PATH,
      note: "消除小游戏历史最高排行榜",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const prevDay = ctx.player?.state?.activities?.extraB?.bstp?.day;
        const prevWeek = ctx.player?.state?.activities?.extraB?.bstp?.week;
        const st = getBstpState(ctx.player, ms);
        if (st.day !== prevDay || st.week !== prevWeek) savePlayer(ctx);
        const { bdb } = ensureBstpDb(ctx.store);
        const { rankList, pos } = buildGlobalRankList(bdb, ctx.player?.id);
        return fillReply(protocol, 18006, {
          rank_list: rankList,
          pos,
          hurt: st.his_hurt,
        });
      },
    },
    {
      id: 18007,
      status: "implemented",
      path: PATH,
      note: "领取消除每日阶段奖励（幂等）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const cfg = readCrushCfg(ctx.config);
        const stageId = toNum(ctx.data?.id, 0);
        const stage = cfg.rewards.find((r) => r.id === stageId);
        const curList = st.daily_reward.map((s) => ({ stage: s }));
        if (!stage) return fillReply(protocol, 18007, { code: 0, msg: "奖励档位不存在", id: stageId, daily_reward: curList });
        if (st.daily_reward.includes(stageId)) {
          return fillReply(protocol, 18007, { code: 0, msg: "奖励已领取", id: stageId, daily_reward: curList });
        }
        if (st.daily_hurt < stage.hurt_s) {
          return fillReply(protocol, 18007, { code: 0, msg: "积分未达标", id: stageId, daily_reward: curList });
        }
        grantItems(ctx, stage.items);
        st.daily_reward.push(stageId);
        st.daily_reward.sort((a, b) => a - b);
        savePlayer(ctx);
        return fillReply(protocol, 18007, {
          code: 1,
          msg: "ok",
          id: stageId,
          daily_reward: st.daily_reward.map((s) => ({ stage: s })),
        });
      },
    },
    {
      id: 18008,
      status: "implemented",
      path: PATH,
      note: "购买消除道具（扣星钻限购发背包）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const cfg = readCrushCfg(ctx.config);
        const baseId = toNum(ctx.data?.base_id, 0);
        const num = toNum(ctx.data?.num, 0);
        const prop = cfg.props[baseId];
        if (!prop || !Number.isSafeInteger(num) || num <= 0) {
          return fillReply(protocol, 18008, { code: 0, msg: "参数错误", buy_info: mapToPairList(st.buy_info) });
        }
        const bought = toNum(st.buy_info[baseId], 0);
        if (num > prop.buy_limit - bought) {
          return fillReply(protocol, 18008, { code: 0, msg: "购买数量超过今日上限", buy_info: mapToPairList(st.buy_info) });
        }
        const totalCost = prop.cost.map((c) => ({ id: c.id, num: c.num * num }));
        if (!spendItems(ctx, totalCost)) {
          return fillReply(protocol, 18008, { code: 0, msg: "货币不足", buy_info: mapToPairList(st.buy_info) });
        }
        grantItems(ctx, [{ id: baseId, num }]);
        st.buy_info[baseId] = bought + num;
        savePlayer(ctx);
        return fillReply(protocol, 18008, { code: 1, msg: "ok", buy_info: mapToPairList(st.buy_info) });
      },
    },
    {
      id: 18009,
      status: "implemented",
      path: PATH,
      note: "消除周扫荡直达今日最高奖励分",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const st = getBstpState(ctx.player, ms);
        const cfg = readCrushCfg(ctx.config);
        if (!st.week_sign) {
          return fillReply(protocol, 18009, { code: 0, msg: "本周尚未完成一次挑战" });
        }
        if (st.daily_hurt >= cfg.maxStageHurt) {
          return fillReply(protocol, 18009, { code: 0, msg: "今日已达成最高奖励" });
        }
        st.daily_hurt = cfg.maxStageHurt;
        if (st.daily_hurt > st.his_hurt) st.his_hurt = st.daily_hurt;
        st.hurt = st.daily_hurt;
        upsertScore(ctx.store, ctx.player, st, ms);
        savePlayer(ctx);
        if (typeof ctx.send === "function") {
          const { bdb } = ensureBstpDb(ctx.store);
          const { topList, myRank } = buildDailyTopList(bdb, ctx.player?.id, st.day);
          ctx.send(18001, fillReply(protocol, 18001, {
            gid: st.gid,
            sign: dayNumber(ms),
            state: st.state,
            hurt: st.hurt,
            daily_hurt: st.daily_hurt,
            his_hurt: st.his_hurt,
            top_list: topList,
            my_rank: myRank,
            use_info: mapToPairList(st.use_info),
            daily_reward: st.daily_reward.map((stage) => ({ stage })),
            buy_info: mapToPairList(st.buy_info),
            week_sign: st.week_sign ? 1 : 0,
          }));
        }
        return fillReply(protocol, 18009, { code: 1, msg: "ok" });
      },
    },
  ];
}

export function registerBstpJobs(scheduler, deps = {}) {
  if (!scheduler || typeof scheduler.registerJob !== "function") return;
  scheduler.registerJob("act-extra-b:bstp-reset", {
    onDay: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const hub = tickCtx.hub || deps.hub;
      if (!store || !hub || typeof hub.forEachOnline !== "function") return;
      hub.forEachOnline((session) => {
        const st = session.player?.state?.activities?.extraB?.bstp;
        if (!st || st.day === tickCtx.dayKey) return;
        st.day = tickCtx.dayKey;
        st.gid = Math.max(1, toNum(st.gid, 0) + 1);
        st.state = 0;
        st.hurt = 0;
        st.daily_hurt = 0;
        st.use_info = {};
        st.buy_info = {};
        st.daily_reward = [];
        store.savePlayer(session.player);
      });
    },
    onWeek: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const hub = tickCtx.hub || deps.hub;
      if (!store || !hub || typeof hub.forEachOnline !== "function") return;
      hub.forEachOnline((session) => {
        const st = session.player?.state?.activities?.extraB?.bstp;
        if (!st || st.week === tickCtx.weekKey) return;
        st.week = tickCtx.weekKey;
        st.week_sign = 0;
        store.savePlayer(session.player);
      });
    },
  });
}
