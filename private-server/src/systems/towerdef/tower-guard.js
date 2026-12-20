// 试炼塔（towerctrl.ts: 16801, 16857）与守卫战（guardctrl.ts: 30101-30107）协议处理器。
import { registerHandlers } from "../ext-helpers.js";
import {
  HANDLER_PATH,
  TD_LIMITS,
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  endOfTodaySec,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  safePlayerBrief,
  ensureCore,
  ensureGuardState,
  getGuardConst,
  getGuardLevelBracket,
  recordGuardRank,
  getSortedGuardRanks,
} from "./helpers.js";

function readDungeonSnapshot(player, dunId, ms) {
  const key = String(toNum(dunId, 0));
  const stored = player?.state?.battle?.dungeon?.[key] || player?.state?.towerdef?.dungeons?.[key] || null;
  const day = todayKey(ms);
  if (!stored || typeof stored !== "object") {
    return {
      d2u3n_id: toNum(dunId, 0),
      g2u3ard: 0,
      f2r3ee_mop_num: 0,
      g2o3ld_mop_num: 0,
      r2e3ward: [],
      b2a3ttle_times: 0,
      i2s3_daily: 0,
      d2a3ily_rate: 0,
      l2a3st_guard: 0,
    };
  }
  const sameDay = !stored.day || stored.day === day;
  return {
    d2u3n_id: toNum(dunId, 0),
    g2u3ard: toNum(stored.guard, 0),
    f2r3ee_mop_num: sameDay ? toNum(stored.freeMop, 0) : 0,
    g2o3ld_mop_num: sameDay ? toNum(stored.goldMop, 0) : 0,
    r2e3ward: Array.isArray(stored.reward) ? stored.reward.map((id) => ({ g2u3ard_id: toNum(id, 0) })) : [],
    b2a3ttle_times: sameDay ? toNum(stored.battleTimes, 0) : 0,
    i2s3_daily: sameDay && stored.isDaily ? 1 : 0,
    d2a3ily_rate: sameDay ? toNum(stored.dailyRate, 0) : 0,
    l2a3st_guard: toNum(stored.lastGuard, 0),
  };
}

function buildGuardHeroLog(player, config) {
  const { core } = ensureCore(player, config);
  const heroes = (core.heroes?.list || []).slice(0, 6);
  const list = heroes.map((h) => ({
    i2d: toNum(h.i2d, 0),
    b2a3se_id: toNum(h.b2a3se_id, 0),
    s2t3age: toNum(h.s2t3age, 0),
    l2e3vel: toNum(h.l2e3vel, 1),
    s2t3ar: clampInt(h.s2t3ar, 0, 255),
    l2i3nk_id: toNum(h.l2i3nk_id, 0),
    l2i3nk_weapon: clampInt(h.l2i3nk_weapon, -128, 127),
    c2o3lor: clampInt(h.c2o3lor, 0, 255),
    e2x3tra_attr: [],
  }));
  const posList = list.map((h, idx) => ({ p2o3s: idx + 1, i2d: h.i2d }));
  return { list, posList };
}

function getGradeAwardItems(config, grade) {
  const row = readConfig(config, "g4u5ard_cfg")?.["3"]?.[String(grade)];
  const parsed = parseGoodsStr(row?.a2w3ard);
  return parsed.length > 0 ? parsed : [{ id: 30140302, num: 1 }];
}

function buildGuardInfoReply(ctx) {
  const ms = nowMs(ctx);
  const g = ensureGuardState(ctx.player, ctx.config, ms);
  const ranks = getSortedGuardRanks(ctx.store);
  const brief = safePlayerBrief(ctx.player);
  const hasSelf = ranks.some((r) => r.p2l3ayer_id === brief.id);
  const rankList = hasSelf
    ? ranks
    : [
      ...ranks,
      {
        r2a3nk: ranks.length + 1,
        p2l3ayer_id: brief.id,
        n2a3me: brief.name,
        h2u3rt: g.selfHurt,
        s2t3ate: g.state,
        l2e3vel: brief.level,
        s2h3ow: [],
        s2e3rver_id: toNum(ctx.player?.serverId ?? ctx.player?.server_id, 1),
      },
    ];
  return fillReply(ctx.proto, 30101, {
    l2e3vel: getGuardLevelBracket(ctx.config, brief.level),
    g2r3ade: g.grade,
    s2t3age: g.stage,
    s2t3ate: g.state,
    s2t3ate_over_time: endOfTodaySec(ms),
    m2o3n_base: g.monBase,
    d2a3ily_count: g.dailyCount,
    r2a3nk_list: rankList,
    s2e3lf_hurt: g.selfHurt,
    i2s3_notice: g.isNotice ? 1 : 0,
    i2s3_gain: g.isGain ? 1 : 0,
    o2l3d_state: g.oldState,
  });
}

export function registerTowerGuard(dispatch, protocol) {
  const defs = [
    {
      id: 16801,
      status: "implemented",
      note: "试炼塔/地下城单个副本状态查询（复用 player.state.battle.dungeon）",
      fn: (ctx) => {
        const dunId = toNum(ctx.data.d2u3n_id, 101);
        const snap = readDungeonSnapshot(ctx.player, dunId, nowMs(ctx));
        return fillReply(ctx.proto, 16801, snap);
      },
    },
    {
      id: 16857,
      status: "partial",
      note: "深境试炼战报回放 ID 列表（优先读取 battle.realm.replays，回退 towerdef.realmReplays；battle/realm.js 暂未写入回放）",
      fn: (ctx) => {
        const fromRealm = ctx.player?.state?.battle?.realm?.replays;
        const fromTd = ctx.player?.state?.towerdef?.realmReplays;
        const src = Array.isArray(fromRealm) ? fromRealm : (Array.isArray(fromTd) ? fromTd : []);
        const list = src
          .map((entry) => toNum(typeof entry === "object" && entry ? (entry.r2e3play_id ?? entry.id) : entry, 0))
          .filter((id) => id > 0)
          .map((r2e3play_id) => ({ r2e3play_id }));
        return fillReply(ctx.proto, 16857, { l2i3st: list });
      },
    },
    {
      id: 30101,
      status: "implemented",
      note: "守卫战主信息（等级档位、段位、次数、全服伤害榜、奖励领取态）",
      fn: (ctx) => buildGuardInfoReply(ctx),
    },
    {
      id: 30102,
      status: "implemented",
      note: "发起守卫战挑战（校验每日次数、计算伤害、记录战报与全服榜、推送 30103）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const g = ensureGuardState(ctx.player, ctx.config, ms);
        const limit = TD_LIMITS.guardChallengeTimes(ctx.config);
        if (g.state !== 1) {
          return fillReply(ctx.proto, 30102, { c2o3de: 0, m2s3g: "当前未开启守卫战" });
        }
        if (g.dailyCount >= limit) {
          return fillReply(ctx.proto, 30102, { c2o3de: 0, m2s3g: "今日挑战次数已用完" });
        }
        const brief = safePlayerBrief(ctx.player);
        const maxRound = Math.max(1, toNum(getGuardConst(ctx.config, "max_round", 5), 5));
        const thisHurt = Math.max(1000, Math.trunc(brief.fc * (1.2 + (g.dailyCount % 3) * 0.15) + brief.level * 500));
        const isNew = thisHurt > g.selfHurt ? 1 : 0;
        if (isNew) g.selfHurt = thisHurt;
        g.dailyCount += 1;

        const awardItems = getGradeAwardItems(ctx.config, g.grade);
        grantItems(ctx, awardItems);

        const recId = g.nextRecordId++;
        const { list, posList } = buildGuardHeroLog(ctx.player, ctx.config);
        g.logs.unshift({
          l2i3st: list,
          p2o3s_list: posList,
          h2u3rt: thisHurt,
          r2e3cord_id: recId,
          s2e3c: sec,
        });
        if (g.logs.length > 15) g.logs.length = 15;

        const ranks = recordGuardRank(ctx.store, ctx.player, g);
        const selfEntry = ranks.find((r) => r.p2l3ayer_id === brief.id);
        const curRank = selfEntry ? selfEntry.r2a3nk : 1;

        const resultPayload = {
          r2e3play_id: sec * 1000 + (recId % 1000),
          b2a3ttle_type: 1,
          r2e3sult: 1,
          r2o3und_end: maxRound,
          r2o3und_max: maxRound,
          o2b3jects: [],
          p2_3stat: [],
          s2t3ate: g.state,
          a2w3ard: awardItems.map((it) => ({ b2a3se_id: it.id, n2u3m: it.num })),
          m2a3x_hurt: g.selfHurt,
          t2h3is_hurt: thisHurt,
          i2s3_new: isNew,
          c2u3r_rank: clampInt(curRank, 0, 255),
        };
        g.lastResult = resultPayload;
        savePlayer(ctx);

        ctx.send(30103, fillReply(ctx.proto, 30103, resultPayload));
        return fillReply(ctx.proto, 30102, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 30103,
      status: "partial",
      note: "守卫战结算包快照（客户端仅 bc1ZcNet 监听由 30102 推送；主动请求返回最近一次结算结果）",
      fn: (ctx) => {
        const g = ensureGuardState(ctx.player, ctx.config, nowMs(ctx));
        return fillReply(ctx.proto, 30103, g.lastResult || {
          r2e3play_id: 0,
          b2a3ttle_type: 1,
          r2e3sult: 0,
          r2o3und_end: 0,
          r2o3und_max: Math.max(1, toNum(getGuardConst(ctx.config, "max_round", 5), 5)),
          o2b3jects: [],
          p2_3stat: [],
          s2t3ate: g.state,
          a2w3ard: [],
          m2a3x_hurt: g.selfHurt,
          t2h3is_hurt: 0,
          i2s3_new: 0,
          c2u3r_rank: 0,
        });
      },
    },
    {
      id: 30104,
      status: "implemented",
      note: "守卫战段位结算提示确认（清除 is_notice）",
      fn: (ctx) => {
        const g = ensureGuardState(ctx.player, ctx.config, nowMs(ctx));
        const reply = fillReply(ctx.proto, 30104, {
          g2r3ade: g.grade,
          o2l3d_grade: g.oldGrade,
        });
        g.isNotice = 0;
        g.oldGrade = g.grade;
        savePlayer(ctx);
        return reply;
      },
    },
    {
      id: 30105,
      status: "implemented",
      note: "守卫战历史挑战记录列表",
      fn: (ctx) => {
        const g = ensureGuardState(ctx.player, ctx.config, nowMs(ctx));
        return fillReply(ctx.proto, 30105, { l2o3g_list: g.logs });
      },
    },
    {
      id: 30106,
      status: "implemented",
      note: "领取守卫战每日/段位奖励（幂等校验 is_gain）",
      fn: (ctx) => {
        const g = ensureGuardState(ctx.player, ctx.config, nowMs(ctx));
        if (g.isGain) {
          return fillReply(ctx.proto, 30106, { c2o3de: 0, m2s3g: "奖励已领取" });
        }
        const awards = getGradeAwardItems(ctx.config, g.grade);
        grantItems(ctx, awards);
        g.isGain = 1;
        savePlayer(ctx);
        return fillReply(ctx.proto, 30106, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 30107,
      status: "implemented",
      note: "确认守卫战状态变化提示（同步 old_state = state）",
      fn: (ctx) => {
        const g = ensureGuardState(ctx.player, ctx.config, nowMs(ctx));
        g.oldState = g.state;
        savePlayer(ctx);
        return fillReply(ctx.proto, 30107, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, HANDLER_PATH);
}
