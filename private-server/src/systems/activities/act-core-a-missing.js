// 运营活动核心 A 批补充协议（原未注册的 10 个 234xx 协议）。
//
// 协议核查结论（对照 _meta/xkpro.decoded.json 与客户端 index.71f58.js）：
//   - 23434 / 23435：真实客户端 C→S + S→C（xfkzctrl / newSe3r2v / bc1eHdTp = 10，开服狂欢），status = implemented。
//   - 23403 / 23410 / 23411 / 23452 / 23495 / 23496 / 23498 / 23499：
//     均同时存在于 c1tos2 与 s1toc2，但当前客户端构建（app/ 下 78 个脚本）无直接调用点，
//     按真实 schema 与相邻系统语义实现完整状态读写、校验、发奖、持久化与编解码往返，并诚实标注 partial。
//
// 由 act-core-a.js 的 register() 调用，不单独修改 systems/index.js。

import {
  asInt,
  clampInt,
  fillReply,
  nowSec,
  nowMs,
  todayKey,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  grantItems,
  safePlayerBrief,
  registerHandlers,
} from "../ext-helpers.js";
import { ensureCore } from "../core/state.js";
import { simulateBattle } from "../battle/engine.js";

const MISSING_PATH = "systems/activities/act-core-a-missing.js";
const GLOBAL_UID = "__xk_activities_system__";
const GLOBAL_FIELD = "actCoreADb";
const DAY_SEC = 86400;

export const NEW_SER_ACT_ID = 10000130;
export const STORY_EVENT_ACT_ID = 10000150;

// 开服狂欢（23434/23435）3 个子任务（对应客户端 btn0/btn1/btn2）+ 总大奖
// cond_type 按客户端 xfkzctrl.bc1p23434r / bc1fonClkBtn：
//   2 = 主线关卡（m4a5in_guard_cfg[3] ID -> 客户端解出 l2e3vel）
//   48 = 签到天数；49 = 累计充值；50 = 月卡
const XFKZ_TASKS = [
  { id: 1, condType: 2, subtype: 0, maxCnt: 101005, goods: [{ id: 1, num: 200 }, { id: 20210100, num: 2 }] },
  { id: 2, condType: 48, subtype: 0, maxCnt: 1, goods: [{ id: 1, num: 150 }, { id: 2, num: 50000 }] },
  { id: 3, condType: 49, subtype: 0, maxCnt: 60, goods: [{ id: 1, num: 300 }, { id: 20210200, num: 2 }] },
];
const XFKZ_GRAND_REWARD = [{ id: 1, num: 500 }, { id: 20210600, num: 3 }];

// 23410/23411 活动里程碑默认奖励（无独立配置表时使用）
const ACT_23410_MILESTONES = [
  { id: 1, goods: [{ id: 1, num: 100 }, { id: 2, num: 20000 }] },
  { id: 2, goods: [{ id: 20210100, num: 2 }, { id: 20110101, num: 100 }] },
  { id: 3, goods: [{ id: 20210200, num: 1 }, { id: 1, num: 200 }] },
];

// 23495-23499 英雄试炼/剧情排行活动配置（当前客户端未引用）
const STORY_EVENT_DAYS = 7;
const STORY_EVENT_DAILY_LIMIT = 3;
const STORY_EVENT_BATTLE_REWARD = [{ id: 2, num: 20000 }, { id: 20110101, num: 50 }];
const STORY_EVENT_RANK_TIERS = [
  { min: 1, max: 1, gain: [{ id: 1, num: 1500 }, { id: 20210600, num: 5 }] },
  { min: 2, max: 3, gain: [{ id: 1, num: 1000 }, { id: 20210600, num: 3 }] },
  { min: 4, max: 10, gain: [{ id: 1, num: 600 }, { id: 20210200, num: 2 }] },
  { min: 11, max: 100, gain: [{ id: 1, num: 300 }] },
];

function getState(player) {
  return getBucket(player, "activities", "coreA", () => ({}));
}

function getGlobal(store) {
  return loadGlobalDb(store, GLOBAL_UID, GLOBAL_FIELD, () => ({
    ranks: {},
    rcgRanks: {},
    enRecruitRanks: {},
    levGift: {},
    storyEventRanks: {},
  }));
}

function ensureObj(parent, key, factory = () => ({})) {
  if (!parent[key] || typeof parent[key] !== "object" || Array.isArray(parent[key])) {
    parent[key] = factory();
  }
  return parent[key];
}

function ensureArr(parent, key) {
  if (!Array.isArray(parent[key])) parent[key] = [];
  return parent[key];
}

function actIdFrom(ctx, fallback) {
  const id = asInt(ctx?.data?.a2c3tivity_id ?? ctx?.data?.activity_id, 0);
  return id > 0 ? id : fallback;
}

function okCode(protocol, id, extra = {}) {
  return fillReply(protocol, id, { c2o3de: 1, m2s3g: "ok", ...extra });
}

function failCode(protocol, id, msg, extra = {}) {
  return fillReply(protocol, id, { c2o3de: 0, m2s3g: msg, ...extra });
}

function toBaseNumPairs(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => ({
      b2a3se_id: asInt(x.id ?? x.b2a3se_id, 0),
      n2u3m: asInt(x.num ?? x.n2u3m, 0),
    }))
    .filter((x) => x.b2a3se_id > 0 && x.n2u3m > 0);
}

function chargeGoldOf(player) {
  return Math.max(
    0,
    asInt(player?.state?.economy?.__core?.chargeGold, 0),
    asInt(player?.state?.core?.chargeGold, 0),
  );
}

function resolveMainlineGuardId(ctx) {
  const raw = asInt(ctx.player?.state?.battle?.mainline?.guard, 0);
  const mg3 = readConfig(ctx.config, "m4a5in_guard_cfg")?.["3"] || {};
  if (raw > 0 && mg3[String(raw)]) return raw;
  // 若未记录主线关卡或记录值不是配置 ID，按玩家等级映射合法关卡 ID
  const targetLv = Math.max(1, asInt(ctx.player?.level, 1));
  let fallback = 101001;
  for (const [k, row] of Object.entries(mg3)) {
    const id = asInt(k, 0);
    const lv = asInt(row?.l2e3vel, 0);
    if (id > 0 && lv <= targetLv && lv >= asInt(mg3[String(fallback)]?.l2e3vel, 0)) {
      fallback = id;
    }
  }
  return mg3[String(fallback)] ? fallback : 101001;
}

function countSignProgress(ctx) {
  const st = getState(ctx.player);
  let best = 0;
  for (const b of Object.values(st.gaSign || {})) {
    if (b && Array.isArray(b.claimed)) best = Math.max(best, b.claimed.length);
  }
  const coreSign = asInt(ctx.player?.state?.core?.sign?.days?.length, 0);
  // 玩家当日在线至少计 1 天签到进度，便于客户端直接看到任务进展
  return Math.max(1, best, coreSign);
}

function ensureXfkzBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "xfkz");
  const b = ensureObj(root, String(actId), () => ({
    claimedTasks: [],
    grandClaimed: 0,
    finishTime: 0,
  }));
  ensureArr(b, "claimedTasks");
  return b;
}

function buildXfkzSnapshot(ctx, actId) {
  const b = ensureXfkzBucket(ctx, actId);
  const guardId = resolveMainlineGuardId(ctx);
  const signDays = countSignProgress(ctx);
  const chargeVal = chargeGoldOf(ctx.player);
  const mg3 = readConfig(ctx.config, "m4a5in_guard_cfg")?.["3"] || {};

  let doneOrReached = 0;
  const list = XFKZ_TASKS.map((t) => {
    let nowCnt = 0;
    let reached = false;
    if (t.condType === 2) {
      nowCnt = guardId;
      const curLv = asInt(mg3[String(guardId)]?.l2e3vel, guardId);
      const maxLv = asInt(mg3[String(t.maxCnt)]?.l2e3vel, t.maxCnt);
      reached = curLv >= maxLv;
    } else if (t.condType === 48) {
      nowCnt = Math.min(t.maxCnt, signDays);
      reached = signDays >= t.maxCnt;
    } else if (t.condType === 49) {
      nowCnt = Math.min(t.maxCnt, chargeVal);
      reached = chargeVal >= t.maxCnt;
    }
    const claimed = b.claimedTasks.includes(t.id);
    if (claimed || reached) doneOrReached += 1;
    // 客户端 XfkzConst.bc1estatus: 0=is_show, 1=is_can, 2=is_get
    const statue = claimed ? 2 : (reached ? 1 : 0);
    return {
      g2i3ft_id: t.id,
      c2o3nd_type: t.condType,
      c2o3nd_subtype: t.subtype,
      n2o3w_cnt: nowCnt,
      m2a3x_cnt: t.maxCnt,
      s2t3atue: statue,
      g2o3ods: toBaseNumPairs(t.goods),
    };
  });

  const maxVal = XFKZ_TASKS.length;
  const val = Math.min(maxVal, doneOrReached);
  const grandStatue = b.grandClaimed ? 2 : (val >= maxVal ? 1 : 0);
  return {
    b,
    payload: {
      a2c3tivity_id: actId,
      l2i3st: list,
      f2i3nish_time: asInt(b.finishTime, 0),
      v2a3l: val,
      m2a3x_val: maxVal,
      s2t3atue: grandStatue,
    },
  };
}

function ensureMilestoneBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "act23410");
  const b = ensureObj(root, String(actId), () => ({
    unlocked: ACT_23410_MILESTONES.map((m) => m.id),
    claimed: [],
  }));
  ensureArr(b, "unlocked");
  ensureArr(b, "claimed");
  return b;
}

function ensureStoryEventBucket(ctx, actId) {
  const st = getState(ctx.player);
  const root = ensureObj(st, "storyEvent");
  const sec = nowSec(ctx);
  const day = todayKey(nowMs(ctx));
  const b = ensureObj(root, String(actId), () => ({
    startSec: sec - DAY_SEC, // 默认已开启至第 2 天
    endSec: sec + 30 * DAY_SEC,
    day,
    times: 0,
    val: 0,
    pre: 0,
    claimedDays: [],
  }));
  ensureArr(b, "claimedDays");
  if (b.day !== day) {
    b.day = day;
    b.times = 0;
  }
  if (asInt(b.startSec, 0) <= 0) b.startSec = sec - DAY_SEC;
  if (asInt(b.endSec, 0) <= 0) b.endSec = sec + 30 * DAY_SEC;
  return b;
}

function pickHeroBid(config) {
  const tbl = readConfig(config, "h4e5ro_cfg")?.["2"] || {};
  for (const row of Object.values(tbl)) {
    const id = asInt(row?.b2a3se_id, 0);
    if (id > 0 && asInt(row?.s2t3ar_first, 0) >= 5) return id;
  }
  return 103010;
}

function buildStoryBoardHeroSnapshot(player, config) {
  const { core } = ensureCore(player, config);
  const list = Array.isArray(core.heroes?.list) ? core.heroes.list.slice(0, 6) : [];
  return list.map((h, idx) => ({
    id: asInt(h.i2d, idx + 1),
    base_id: asInt(h.b2a3se_id, 0),
    hero_realm: clampInt(h.r2e3alm, 0, 127),
    stage: clampInt(h.s2t3age, 0, 32767),
    lev: clampInt(h.l2e3vel, 1, 32767),
    star: clampInt(h.s2t3ar, 1, 127),
    color: clampInt(h.c2o3lor, 0, 127),
    pos: idx + 1,
    extra_attr: (Array.isArray(h.e2x3tra_attr) ? h.e2x3tra_attr : []).map((ea) => ({
      k: clampInt(ea?.k ?? ea?.k2e3y, 0, 255),
      v: asInt(ea?.v ?? ea?.v2a3lue, 0),
    })),
    hn_base_id: 0,
  }));
}

function sortedStoryRanks(board) {
  const rows = Object.values(board || {}).filter((r) => r && asInt(r.id, 0) > 0 && asInt(r.val, 0) > 0);
  rows.sort((a, b) => (asInt(b.val, 0) - asInt(a.val, 0)) || (asInt(a.time, 0) - asInt(b.time, 0)) || (asInt(a.id, 0) - asInt(b.id, 0)));
  return rows.slice(0, 100).map((r, i) => ({ ...r, rank: i + 1 }));
}

export function registerMissing(dispatch, deps, helpers = {}) {
  const protocol = deps?.protocol;
  if (!protocol) throw new Error("act-core-a-missing requires deps.protocol");

  const clawOptionals = Array.isArray(helpers.clawOptionals) ? helpers.clawOptionals : [];
  const ensureClawBucket = helpers.ensureClawBucket;

  const defs = [
    // --- 23403：活动查看/确认回执（c1tos2+s1toc2 均存在，当前客户端未引用） ---
    {
      id: 23403,
      status: "partial",
      note: "活动查看/确认回执（c1tos2/s1toc2 均存在，当前客户端构建无调用点；持久化已读时间戳）",
      fn: async (ctx) => {
        const actId = asInt(ctx.data?.a2c3tivity_id, 0);
        if (actId <= 0) return failCode(protocol, 23403, "无效活动ID");
        const st = getState(ctx.player);
        const seen = ensureObj(st, "seenActs");
        seen[String(actId)] = nowSec(ctx);
        savePlayer(ctx);
        return okCode(protocol, 23403);
      },
    },

    // --- 23410 / 23411：通用活动里程碑/排行附属领奖（当前客户端未引用） ---
    {
      id: 23410,
      status: "partial",
      note: "活动里程碑状态查询（c1tos2/s1toc2 均存在，当前客户端构建无调用点；使用默认档位与持久化状态）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, NEW_SER_ACT_ID);
        const b = ensureMilestoneBucket(ctx, actId);
        savePlayer(ctx);
        return fillReply(protocol, 23410, {
          a2c3tivity_id: actId,
          i2d3s: b.unlocked.map((id) => ({ i2d: asInt(id, 0) })).filter((x) => x.i2d > 0),
          r2e3ward: b.claimed.map((id) => ({ i2d: asInt(id, 0) })).filter((x) => x.i2d > 0),
        });
      },
    },
    {
      id: 23411,
      status: "partial",
      note: "活动里程碑奖励领取（c1tos2/s1toc2 均存在，当前客户端构建无调用点；校验解锁/幂等/发奖/持久化）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, NEW_SER_ACT_ID);
        const id = asInt(ctx.data?.i2d, 0);
        const def = ACT_23410_MILESTONES.find((m) => m.id === id);
        if (!def) return failCode(protocol, 23411, "里程碑档位不存在", { a2c3tivity_id: actId, i2d: id });
        const b = ensureMilestoneBucket(ctx, actId);
        if (!b.unlocked.includes(id)) return failCode(protocol, 23411, "档位尚未解锁", { a2c3tivity_id: actId, i2d: id });
        if (b.claimed.includes(id)) return failCode(protocol, 23411, "奖励已领取", { a2c3tivity_id: actId, i2d: id });
        b.claimed.push(id);
        grantItems(ctx, def.goods);
        savePlayer(ctx);
        return okCode(protocol, 23411, { a2c3tivity_id: actId, i2d: id });
      },
    },

    // --- 23434 / 23435：开服狂欢 xfkzctrl（真实客户端 C→S + S→C，status = implemented） ---
    {
      id: 23434,
      status: "implemented",
      note: "开服狂欢查询（xfkzctrl / newSe3r2v，对齐客户端 bc1p23434r 与 m4a5in_guard_cfg[3]）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, NEW_SER_ACT_ID);
        const { payload } = buildXfkzSnapshot(ctx, actId);
        savePlayer(ctx);
        return fillReply(protocol, 23434, payload);
      },
    },
    {
      id: 23435,
      status: "implemented",
      note: "开服狂欢领奖（t2y3pe=0 子任务 / t2y3pe=1 总大奖，发奖并推送刷新 23434）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, NEW_SER_ACT_ID);
        const type = asInt(ctx.data?.t2y3pe, 0);
        const id = asInt(ctx.data?.i2d, 0);
        const { b, payload } = buildXfkzSnapshot(ctx, actId);

        if (type === 1) {
          if (b.grandClaimed) {
            return failCode(protocol, 23435, "总奖励已领取", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          if (payload.s2t3atue !== 1) {
            return failCode(protocol, 23435, "总任务未全部达成", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          b.grandClaimed = 1;
          b.finishTime = nowSec(ctx);
          grantItems(ctx, XFKZ_GRAND_REWARD);
        } else if (type === 0) {
          const def = XFKZ_TASKS.find((t) => t.id === id);
          const snap = payload.l2i3st.find((x) => x.g2i3ft_id === id);
          if (!def || !snap) {
            return failCode(protocol, 23435, "子任务不存在", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          if (snap.s2t3atue === 2) {
            return failCode(protocol, 23435, "任务奖励已领取", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          if (snap.s2t3atue !== 1) {
            return failCode(protocol, 23435, "任务尚未达成", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
          }
          b.claimedTasks.push(id);
          grantItems(ctx, def.goods);
        } else {
          return failCode(protocol, 23435, "无效领奖类型", { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
        }

        savePlayer(ctx);
        // 客户端 bc1p23435r 不自行改写模型，成功领取后顺带推送最新 23434 快照
        if (ctx.session && typeof ctx.session.send === "function") {
          const refreshed = buildXfkzSnapshot(ctx, actId).payload;
          ctx.session.send(23434, fillReply(protocol, 23434, refreshed));
        }
        return okCode(protocol, 23435, { t2y3pe: type, a2c3tivity_id: actId, i2d: id });
      },
    },

    // --- 23452：抓娃娃/幸运轮盘自选奖励设置（与 23450.o2p3tional / 23451 联动） ---
    {
      id: 23452,
      status: "partial",
      note: "抓娃娃/不放回转盘自选奖励（联动 23450.o2p3tional 与 23451 末格发奖；当前客户端构建无直接调用点）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, 10000090);
        const optional = asInt(ctx.data?.o2p3tional, 0);
        const opt = clawOptionals.find((o) => o.id === optional);
        if (!opt) {
          return failCode(protocol, 23452, "自选奖励ID无效", { a2c3tivity_id: actId, o2p3tional: optional });
        }
        const b = typeof ensureClawBucket === "function"
          ? ensureClawBucket(ctx, actId)
          : ensureObj(ensureObj(getState(ctx.player), "claw"), String(actId), () => ({ posList: [], optional: 0 }));
        b.optional = optional;
        savePlayer(ctx);
        return okCode(protocol, 23452, { a2c3tivity_id: actId, o2p3tional: optional });
      },
    },

    // --- 23495 / 23496 / 23498 / 23499：英雄试炼剧情活动与榜单（当前客户端未引用） ---
    {
      id: 23495,
      status: "partial",
      note: "英雄试炼剧情活动面板（c1tos2/s1toc2 均存在，当前客户端构建无引用且无专属配置表；接入 h4e5ro_cfg 与跨玩家榜）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, STORY_EVENT_ACT_ID);
        const b = ensureStoryEventBucket(ctx, actId);
        const heroBid = pickHeroBid(ctx.config);
        const elapsedDays = Math.floor(Math.max(0, nowSec(ctx) - asInt(b.startSec, nowSec(ctx))) / DAY_SEC) + 1;
        const curDay = clampInt(elapsedDays, 1, STORY_EVENT_DAYS);
        const { db } = getGlobal(ctx.store);
        const board = ensureObj(ensureObj(db, "storyEventRanks"), String(actId));
        const ranks = sortedStoryRanks(board);
        const selfId = safePlayerBrief(ctx.player).id;
        const selfEntry = ranks.find((r) => asInt(r.id, 0) === selfId);

        const storyList = [];
        for (let d = 1; d <= STORY_EVENT_DAYS; d++) {
          storyList.push({
            stage: d,
            day: d,
            hero_base_id: heroBid,
            story: `第${d}章`,
            desc: `完成第${d}日试炼剧情可领奖`,
            story_gain: [{ base_id: 1, num: 50 * d }, { base_id: 20210100, num: 1 }],
            done: b.claimedDays.includes(d) ? 1 : 0,
          });
        }
        savePlayer(ctx);
        return fillReply(protocol, 23495, {
          activity_id: actId,
          min_day: 1,
          max_day: STORY_EVENT_DAYS,
          limit: STORY_EVENT_DAILY_LIMIT,
          battle: STORY_EVENT_BATTLE_REWARD.map((x) => ({ base_id: x.id, num: x.num })),
          hero_lev: [
            { lev: 1, skill_desc: "初始试炼增益" },
            { lev: 5, skill_desc: "进阶试炼增益" },
          ],
          hero_bid: heroBid,
          cur_day: curDay,
          story_list: storyList,
          rank_list: STORY_EVENT_RANK_TIERS.map((t) => ({
            min_rank: t.min,
            max_rank: t.max,
            rank_gain: t.gain.map((g) => ({ base_id: g.id, num: g.num })),
          })),
          times: asInt(b.times, 0),
          rank: selfEntry ? selfEntry.rank : 0,
          val: asInt(b.val, 0),
          pre: asInt(b.pre, 0),
          status: 1,
          end_sec: asInt(b.endSec, nowSec(ctx) + 30 * DAY_SEC),
        });
      },
    },
    {
      id: 23496,
      status: "partial",
      note: "英雄试炼剧情活动挑战（接入 simulateBattle 模拟战斗与回放持久化、更新最佳成绩与全服榜并发放奖励；当前客户端无引用且无专属配置表）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, STORY_EVENT_ACT_ID);
        const b = ensureStoryEventBucket(ctx, actId);
        if (asInt(b.times, 0) >= STORY_EVENT_DAILY_LIMIT) {
          return fillReply(protocol, 23496, {
            code: 0,
            msg: "今日挑战次数已用完",
            activity_id: actId,
            times: asInt(b.times, 0),
          });
        }
        const brief = safePlayerBrief(ctx.player);
        const heroBid = pickHeroBid(ctx.config);
        const baseFc = Math.max(1000, brief.fc);
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkFc: baseFc,
          defHeroes: [{
            i2d: 9001,
            b2a3se_id: heroBid,
            n2a3me: "剧情试炼守卫",
            l2e3vel: Math.max(1, brief.level),
            s2t3ar: 8,
            s2t3age: 3,
            f2c: Math.max(1000, Math.round(baseFc * 0.6)),
            a2t3tr_list: [
              { k2e3y: 2, v2a3lue: Math.max(25000, baseFc * 3) },
              { k2e3y: 3, v2a3lue: Math.max(10, Math.round(baseFc * 0.01)) },
              { k2e3y: 4, v2a3lue: Math.max(5, Math.round(baseFc * 0.008)) },
              { k2e3y: 5, v2a3lue: 10 },
            ],
          }],
          monId: heroBid,
          enemyName: "剧情试炼守卫",
          isBoss: true,
          maxRounds: 15,
          seed: brief.id * 100003 + actId + asInt(b.times, 0) + 1,
          saveReplay: true,
        });
        const gainedVal = Math.max(100, sim.totalDamageDealt);
        b.pre = asInt(b.val, 0);
        b.val = Math.max(asInt(b.val, 0), gainedVal);
        b.times = asInt(b.times, 0) + 1;
        grantItems(ctx, STORY_EVENT_BATTLE_REWARD);

        const { acc, db } = getGlobal(ctx.store);
        const board = ensureObj(ensureObj(db, "storyEventRanks"), String(actId));
        const profile = ctx.player?.state?.core?.profile || {};
        board[String(brief.id)] = {
          id: brief.id,
          name: brief.name,
          lev: brief.level,
          fc: brief.fc,
          val: b.val,
          srv_id: 1,
          officer: asInt(ctx.player?.state?.core?.officerId, 0),
          show: [
            { key: 1, val: asInt(profile.iconId, 0) },
            { key: 2, val: asInt(profile.frameId, 0) },
            { key: 3, val: clampInt(brief.sex, 0, 255) },
          ],
          hero: buildStoryBoardHeroSnapshot(ctx.player, ctx.config),
          time: nowSec(ctx),
        };
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 23496, {
          code: 1,
          msg: "ok",
          activity_id: actId,
          times: asInt(b.times, 0),
        });
      },
    },
    {
      id: 23498,
      status: "partial",
      note: "英雄试炼剧情活动领取每日奖励（校验天数范围与幂等、发奖并持久化；当前客户端无引用）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, STORY_EVENT_ACT_ID);
        const day = asInt(ctx.data?.day, 0);
        const b = ensureStoryEventBucket(ctx, actId);
        const elapsedDays = Math.floor(Math.max(0, nowSec(ctx) - asInt(b.startSec, nowSec(ctx))) / DAY_SEC) + 1;
        const curDay = clampInt(elapsedDays, 1, STORY_EVENT_DAYS);
        if (day < 1 || day > STORY_EVENT_DAYS) {
          return fillReply(protocol, 23498, { code: 0, msg: "无效剧情天数", activity_id: actId, day });
        }
        if (day > curDay) {
          return fillReply(protocol, 23498, { code: 0, msg: "剧情尚未解锁", activity_id: actId, day });
        }
        if (b.claimedDays.includes(day)) {
          return fillReply(protocol, 23498, { code: 0, msg: "该日奖励已领取", activity_id: actId, day });
        }
        b.claimedDays.push(day);
        grantItems(ctx, [{ id: 1, num: 50 * day }, { id: 20210100, num: 1 }]);
        savePlayer(ctx);
        return fillReply(protocol, 23498, { code: 1, msg: "ok", activity_id: actId, day });
      },
    },
    {
      id: 23499,
      status: "partial",
      note: "英雄试炼剧情活动排行榜（actCoreADb 跨玩家持久 + 真实阵容快照；当前客户端无引用）",
      fn: async (ctx) => {
        const actId = actIdFrom(ctx, STORY_EVENT_ACT_ID);
        const { db } = getGlobal(ctx.store);
        const board = ensureObj(ensureObj(db, "storyEventRanks"), String(actId));
        const list = sortedStoryRanks(board).map((r) => ({
          player_id: asInt(r.id, 0),
          name: String(r.name || ""),
          lev: clampInt(r.lev, 1, 32767),
          fc: asInt(r.fc, 0),
          rank_val: asInt(r.val, 0),
          srv_id: clampInt(r.srv_id, 1, 32767),
          officer: clampInt(r.officer, 0, 127),
          show: (Array.isArray(r.show) ? r.show : []).map((s) => ({
            key: clampInt(s?.key, 0, 32767),
            val: clampInt(s?.val, 0, 4294967295),
          })),
          hero: Array.isArray(r.hero) ? r.hero : [],
          record_id: asInt(r.time, 0),
        }));
        return fillReply(protocol, 23499, { activity_id: actId, list });
      },
    },
  ];

  return registerHandlers(dispatch, protocol, defs, MISSING_PATH);
}
