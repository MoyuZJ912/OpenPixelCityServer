// 排行/榜单系统（11500/11502/11503，group-assignment: core）。
// 聚合 __xk_social_system__.xkSocialDb 中的真实多玩家/公会快照（只读！绝不修改社交 DB），
// 并结合 store.getPlayer(id) 与实时 ctx.player 计算 r4a5nk_cfg[2] 定义的官方榜单排名；
// 点赞计数与每日限制写入独立账号 __xk_rank_system__.xkRankDb 与个人 core.rank；
// 11502 按 r4a5nk_cfg[3] 校验达标阈值并幂等发放里程碑奖励。
import {
  ensureCore,
  toInt,
  fromInt64,
  readConfig,
  parseGain,
  grantRewards,
  applyPlayerLevelUp,
  pushPlayerLevelUp,
  getCurrency,
  heroPower,
  todayKey,
  nowSec,
} from "./state.js";
import { ARCH_STATE, tables, levelRow, productionEntries, effectiveState } from "./city-logic.js";
import { playerInfo } from "./player.js";

const PATH = "systems/core/rank.js";
const SOCIAL_SYS_UID = "__xk_social_system__";
const RANK_SYS_UID = "__xk_rank_system__";
const GUILD_RANK_TYPES = new Set([3, 43, 44]);

function defaultFor(fields, overrides = {}) {
  const o = {};
  for (const f of fields || []) {
    if (Object.prototype.hasOwnProperty.call(overrides, f.name)) { o[f.name] = overrides[f.name]; continue; }
    if (f.type === "array") o[f.name] = [];
    else if (f.type === "string") o[f.name] = "";
    else if (f.type === "int64") o[f.name] = "0~0";
    else o[f.name] = 0;
  }
  return o;
}

function rankCfg(config, idx) {
  return readConfig(config, "r4a5nk_cfg")?.[String(idx)] || {};
}

function readSocialDb(ctx) {
  try {
    const acc = ctx.store && typeof ctx.store.getAccount === "function"
      ? ctx.store.getAccount(SOCIAL_SYS_UID)
      : null;
    const db = acc && acc.xkSocialDb;
    return db && typeof db === "object" ? db : { players: {}, guilds: {} };
  } catch {
    return { players: {}, guilds: {} };
  }
}

function loadRankDb(ctx) {
  try {
    if (ctx.store && typeof ctx.store.getAccount === "function") {
      let acc = ctx.store.getAccount(RANK_SYS_UID);
      if (!acc && typeof ctx.store.getOrCreateAccount === "function") {
        acc = ctx.store.getOrCreateAccount(RANK_SYS_UID, { channel: "system" });
      }
      if (acc) {
        if (!acc.xkRankDb || typeof acc.xkRankDb !== "object") {
          acc.xkRankDb = { likeTotals: {} };
        }
        if (!acc.xkRankDb.likeTotals || typeof acc.xkRankDb.likeTotals !== "object") {
          acc.xkRankDb.likeTotals = {};
        }
        return { acc, db: acc.xkRankDb };
      }
    }
  } catch { /* ignore */ }
  return { acc: null, db: { likeTotals: {} } };
}

function saveRankDb(ctx, acc) {
  try {
    if (acc && ctx.store && typeof ctx.store.saveAccount === "function") {
      ctx.store.saveAccount(acc);
    }
  } catch { /* ignore */ }
}

function ensurePlayerRank(core, day) {
  if (!core.rank || typeof core.rank !== "object" || Array.isArray(core.rank)) {
    core.rank = { claimedAwards: [], likeDay: day, likedByType: {} };
  }
  if (!Array.isArray(core.rank.claimedAwards)) core.rank.claimedAwards = [];
  if (!core.rank.likedByType || typeof core.rank.likedByType !== "object") core.rank.likedByType = {};
  if (core.rank.likeDay !== day) {
    core.rank.likeDay = day;
    core.rank.likedByType = {};
  }
  return core.rank;
}

function savePlayer(ctx) {
  try {
    if (ctx.player && ctx.store && typeof ctx.store.savePlayer === "function") {
      ctx.store.savePlayer(ctx.player);
    }
  } catch { /* ignore */ }
}

function pushPlayerInfo(ctx) {
  if (typeof ctx.send !== "function" || !ctx.player) return;
  try {
    const view = playerInfo(ctx);
    if (view) ctx.send(11101, view);
  } catch { /* ignore */ }
}

function calcPlayerBasePower(player, config) {
  const core = player?.state?.core;
  const heroes = Array.isArray(core?.heroes?.list) ? core.heroes.list : [];
  const heroSum = heroes.reduce((s, h) => s + Math.max(fromInt64(h?.f2c, 0), heroPower(h, config)), 0);
  const stored = Math.max(fromInt64(core?.f2c, 0), fromInt64(core?.maxFc, 0));
  return Math.max(stored, heroSum);
}

function calcRealmPower(player, config, realmId) {
  const heroes = Array.isArray(player?.state?.core?.heroes?.list) ? player.state.core.heroes.list : [];
  let sum = 0;
  for (const h of heroes) {
    if (toInt(h?.r2e3alm, 0) === realmId) {
      sum += Math.max(fromInt64(h?.f2c, 0), heroPower(h, config));
    }
  }
  return sum;
}

function calcCityProsperity(player) {
  const fromCur = getCurrency(player?.state?.core || { currency: {} }, "prosperity");
  let fromBuildings = 0;
  const buildings = player?.state?.battle?.city?.buildings || player?.state?.city?.buildings;
  if (Array.isArray(buildings)) {
    for (const b of buildings) {
      if (toInt(b?.state, 0) >= ARCH_STATE.USE) {
        fromBuildings += Math.max(0, toInt(b?.prosperity, 0));
      }
    }
  }
  return Math.max(fromCur, fromBuildings);
}

function calcCityOutputPerMin(player, config, itemId, now) {
  const buildings = player?.state?.battle?.city?.buildings || player?.state?.city?.buildings;
  if (!Array.isArray(buildings) || buildings.length === 0) return 0;
  const t = tables(config);
  let total = 0;
  for (const b of buildings) {
    if (effectiveState(b, now) !== ARCH_STATE.USE) continue;
    const row = levelRow(t, toInt(b?.id, 0), Math.max(1, toInt(b?.level, 0)));
    for (const e of productionEntries(row)) {
      if (e.id === itemId) total += Math.max(0, e.num);
    }
  }
  return Math.round(total);
}

function calcRealmMaxGuard(player) {
  const types = player?.state?.battle?.realm?.types;
  if (!types || typeof types !== "object") return 0;
  let maxG = 0;
  for (const rec of Object.values(types)) {
    const g = toInt(rec?.guard, 0);
    if (g > maxG) maxG = g;
  }
  return maxG;
}

function calcDungeonGuard(player, typeKey) {
  const d = player?.state?.battle?.dungeon?.[String(typeKey)];
  if (d && toInt(d.guard, 0) > 0) return toInt(d.guard, 0);
  const r = player?.state?.battle?.realm?.types?.[String(typeKey)];
  if (r && toInt(r.guard, 0) > 0) return toInt(r.guard, 0);
  return 0;
}

function calcPlayerSortVal(type, rec, config, rankDb, now) {
  const p = rec.live;
  const snap = rec.snap || {};
  const fc = p ? calcPlayerBasePower(p, config) : Math.max(0, toInt(snap.fc, 0));
  const level = p ? Math.max(1, toInt(p.level, 1)) : Math.max(1, toInt(snap.level, 1));
  const battle = p?.state?.battle || {};

  switch (type) {
    case 1: return fc;
    case 2: return level;
    case 4: return Math.max(toInt(battle.arena?.score, 0), toInt(snap.arenaScore, 0), 1000);
    case 5: return p ? calcRealmPower(p, config, 1) : 0;
    case 6: return p ? calcRealmPower(p, config, 2) : 0;
    case 7: return p ? calcRealmPower(p, config, 3) : 0;
    case 8: return p ? calcRealmPower(p, config, 4) : 0;
    case 9:
    case 10:
    case 11:
    case 12:
      return Math.max(toInt(battle.mainline?.guard, 0), toInt(battle.stage?.guard, 0), toInt(snap.guard, 0), 101001);
    case 13:
      return Math.max(calcDungeonGuard(p, 1001), toInt(battle.guardJz?.guard, 0), toInt(battle.mainline?.guard, 0));
    case 14: return calcDungeonGuard(p, 101);
    case 15: return calcDungeonGuard(p, 102);
    case 16: return calcDungeonGuard(p, 103);
    case 17: return calcDungeonGuard(p, 104);
    case 20: {
      const cities = battle.city?.cities;
      if (cities && typeof cities === "object") {
        return Object.values(cities).filter((c) => c && toInt(c.state, 0) > 0).length;
      }
      return toInt(battle.mainline?.city, 0);
    }
    case 21:
    case 25: return calcDungeonGuard(p, 201) || calcDungeonGuard(p, 1);
    case 22:
    case 26: return calcDungeonGuard(p, 202) || calcDungeonGuard(p, 2);
    case 23:
    case 27: return calcDungeonGuard(p, 203) || calcDungeonGuard(p, 3);
    case 24:
    case 28: return calcDungeonGuard(p, 204) || calcDungeonGuard(p, 4);
    case 45: return p ? calcRealmMaxGuard(p) : 0;
    case 48: return Math.max(0, toInt(rankDb.likeTotals?.[`p:${rec.id}`], 0));
    case 101: return p ? calcCityProsperity(p) : Math.max(0, toInt(snap.prosperity, 0));
    case 102: return p ? calcCityOutputPerMin(p, config, 2, now) : 0;
    case 103: return p ? calcCityOutputPerMin(p, config, 3, now) : 0;
    case 104: return p ? calcCityOutputPerMin(p, config, 4, now) : 0;
    case 105: return p ? calcCityOutputPerMin(p, config, 34, now) : 0;
    default: return fc;
  }
}

function collectPlayerCandidates(ctx) {
  const socialDb = readSocialDb(ctx);
  const byId = new Map();
  const rawPlayers = socialDb.players && typeof socialDb.players === "object"
    ? Object.values(socialDb.players)
    : [];
  for (const snap of rawPlayers) {
    const pid = fromInt64(snap?.id, 0);
    if (pid <= 0) continue;
    let live = null;
    try {
      if (ctx.store && typeof ctx.store.getPlayer === "function") live = ctx.store.getPlayer(pid);
    } catch { /* ignore */ }
    byId.set(pid, { id: pid, snap, live });
  }
  if (ctx.player) {
    const selfId = fromInt64(ctx.player.id, 0);
    if (selfId > 0) {
      const prev = byId.get(selfId);
      byId.set(selfId, { id: selfId, snap: prev?.snap || {}, live: ctx.player });
    }
  }
  return [...byId.values()];
}

function buildPlayerEntries(ctx, type, rankDb, now) {
  const candidates = collectPlayerCandidates(ctx);
  const entries = candidates.map((rec) => {
    const p = rec.live;
    const snap = rec.snap || {};
    const core = p?.state?.core || {};
    const fc = p ? calcPlayerBasePower(p, ctx.config) : Math.max(0, toInt(snap.fc, 0));
    const level = p ? Math.max(1, toInt(p.level, 1)) : Math.max(1, toInt(snap.level, 1));
    const shows = Array.isArray(core.profile?.shows)
      ? core.profile.shows.map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") }))
      : [];
    const officer = Math.max(1, toInt(p?.state?.economy?.officer?.level ?? snap.officer, 1));
    const guildName = String(p?.state?.social?.guildName || snap.guildName || core.guildName || "");
    const sortVal = calcPlayerSortVal(type, rec, ctx.config, rankDb, now);
    const likeCount = Math.max(0, toInt(rankDb.likeTotals?.[`${type}:${rec.id}`], 0));
    const timeVal = toInt(snap.updatedAt ?? p?.updatedAt ?? now, now);
    return {
      id: rec.id,
      name: String(p?.name || snap.name || `领主${rec.id}`),
      serverId: toInt(core.serverId ?? snap.serverId, 1),
      regPf: String(p?.channel || snap.channel || ""),
      level,
      shows,
      officer,
      sortVal,
      guildName,
      fc,
      time: timeVal,
      likeCount,
    };
  });
  entries.sort((a, b) => b.sortVal - a.sortVal || b.fc - a.fc || b.level - a.level || a.id - b.id);
  return entries;
}

function buildGuildEntries(ctx, type, rankDb, now) {
  const socialDb = readSocialDb(ctx);
  const raw = socialDb.guilds && typeof socialDb.guilds === "object"
    ? Object.values(socialDb.guilds)
    : [];
  const entries = raw
    .filter((g) => g && fromInt64(g.id, 0) > 0)
    .map((g) => {
      const gid = fromInt64(g.id, 0);
      const fc = Math.max(0, toInt(g.fc, 0));
      const donations = Math.max(0, toInt(g.donations, 0));
      const exp = Math.max(0, toInt(g.exp, 0));
      const level = Math.max(1, toInt(g.level, 1));
      const sortVal = type === 44 ? (donations || exp) : (fc || exp || level);
      return {
        id: gid,
        name: String(g.name || `军团${gid}`),
        serverId: 1,
        regPf: "",
        level,
        shows: [],
        officer: Math.max(1, toInt(g.leaderOfficer ?? g.officer, 1)),
        sortVal,
        guildName: String(g.name || ""),
        fc,
        time: toInt(g.createdAt, now),
        likeCount: Math.max(0, toInt(rankDb.likeTotals?.[`${type}:${gid}`], 0)),
      };
    });
  entries.sort((a, b) => b.sortVal - a.sortVal || b.fc - a.fc || b.level - a.level || a.id - b.id);
  return entries;
}

function buildRankRows(ctx, type, rankDb, now) {
  return GUILD_RANK_TYPES.has(type)
    ? buildGuildEntries(ctx, type, rankDb, now)
    : buildPlayerEntries(ctx, type, rankDb, now);
}

function rankLikeLimit(config, type) {
  const row = rankCfg(config, 2)[String(type)];
  const perType = row ? toInt(row.l2i3ke_count, 0) : 0;
  if (perType > 0) return perType;
  const globalVal = toInt(rankCfg(config, 1)?.r2a3nk_be_like?.v2a3lue, 3);
  return globalVal > 0 ? globalVal : 3;
}

// 11500 查询排行榜
function rankList(ctx) {
  const fields = ctx.proto.s1toc2.get(11500) || [];
  const req = ctx.data || {};
  const type = toInt(req.t2y3pe, 0);
  const typeCfg = rankCfg(ctx.config, 2)[String(type)];
  const maxShow = Math.max(1, toInt(typeCfg?.m2a3x, 100));
  const reqPage = Math.max(1, toInt(req.p2a3ge, 1));
  const reqNum = Math.min(maxShow, Math.max(1, toInt(req.n2u3m, maxShow)));
  const now = nowSec();
  const { db: rankDb } = loadRankDb(ctx);

  const all = buildRankRows(ctx, type, rankDb, now).slice(0, maxShow);
  const start = (reqPage - 1) * reqNum;
  const pageSlice = all.slice(start, start + reqNum);

  const list = pageSlice.map((e, i) => ({
    r2a3nk: start + i + 1,
    l2a3st_rank: start + i + 1,
    i2d: e.id,
    n2a3me: e.name,
    s2e3rver_id: e.serverId,
    r2e3g_pf: e.regPf,
    l2e3vel: e.level,
    s2h3ow: e.shows,
    o2f3ficer: e.officer,
    s2o3rt_val_1: e.sortVal,
    s2o3rt_val_2: 0,
    s2o3rt_val_3: 0,
    g2u3ild_name: e.guildName,
    f2c: e.fc,
    t2i3me: e.time,
    l2i3ke_count: e.likeCount,
    t2i3tle: [],
  }));

  const selfId = GUILD_RANK_TYPES.has(type)
    ? fromInt64(ctx.player?.state?.social?.guildId, 0)
    : fromInt64(ctx.player?.id, 0);
  const selfIdx = selfId > 0 ? all.findIndex((e) => e.id === selfId) : -1;
  const selfEntry = selfIdx >= 0 ? all[selfIdx] : null;
  const selfOfficer = toInt(ctx.player?.state?.economy?.officer?.level, 0);

  let likedIds = [];
  let selfLikeCount = 0;
  if (ctx.player) {
    const r = ensureCore(ctx.player, ctx.config);
    if (r?.core) {
      const pr = ensurePlayerRank(r.core, todayKey());
      const ids = Array.isArray(pr.likedByType[String(type)]) ? pr.likedByType[String(type)] : [];
      likedIds = ids.map((id) => ({ i2d: fromInt64(id, 0) })).filter((x) => x.i2d > 0);
      selfLikeCount = likedIds.length;
    }
  }

  const first = all[0] || null;
  return defaultFor(fields, {
    t2y3pe: type,
    p2a3ge: reqPage,
    n2u3m: reqNum,
    t2o3tal: all.length,
    f2i3rst_id: first ? first.id : "0~0",
    f2i3rst_day: 1,
    f2i3rst_officer: first ? first.officer : 0,
    l2i3st: list,
    s2e3lf_rank: selfIdx >= 0 ? selfIdx + 1 : 0,
    l2a3st_rank: selfIdx >= 0 ? selfIdx + 1 : 0,
    s2e3lf_officer: selfOfficer,
    s2o3rt_val_1: selfEntry ? selfEntry.sortVal : 0,
    s2o3rt_val_2: 0,
    s2o3rt_val_3: 0,
    l2i3ke_count: selfLikeCount,
    l2i3ked_list: likedIds,
    t2i3tle: [],
  });
}

// 11502 领取排行里程碑奖励（r4a5nk_cfg[3]）
function rankClaimAward(ctx) {
  const fields = ctx.proto.s1toc2.get(11502) || [];
  const req = ctx.data || {};
  const type = toInt(req.t2y3pe, 0);
  if (!ctx.player) {
    return defaultFor(fields, { c2o3de: 0, m2s3g: "未进入角色", l2i3st: [], t2y3pe: type });
  }
  const r = ensureCore(ctx.player, ctx.config);
  const { core } = r;
  const pr = ensurePlayerRank(core, todayKey());
  const awardCfg = rankCfg(ctx.config, 3);
  const reqIds = Array.isArray(req.l2i3st)
    ? req.l2i3st.map((x) => toInt(x?.a2w3ard_id, 0)).filter((id) => id > 0)
    : [];
  if (reqIds.length === 0) {
    return defaultFor(fields, { c2o3de: 0, m2s3g: "缺少奖励ID", l2i3st: [], t2y3pe: type });
  }

  const { db: rankDb } = loadRankDb(ctx);
  const rows = buildRankRows(ctx, type, rankDb, nowSec());
  const bestVal = rows.length > 0 ? Math.max(...rows.map((e) => toInt(e.sortVal, 0))) : 0;

  const claimed = [];
  let lvResult = null;
  for (const aid of reqIds) {
    const row = awardCfg[String(aid)];
    if (!row) continue;
    if (type > 0 && toInt(row.r2a3nk_type, 0) !== type) continue;
    if (pr.claimedAwards.includes(aid)) continue;
    if (bestVal < toInt(row.v2a3lue, 0)) continue;
    const rewards = parseGain(String(row.a2w3ard || ""));
    if (rewards.length > 0) {
      grantRewards(core, rewards, ctx.config);
      if (rewards.some((rw) => toInt(rw.id, 0) === 4)) {
        const rLv = applyPlayerLevelUp(ctx.player, core, ctx.config);
        if (!lvResult) lvResult = rLv;
        else if (rLv.leveledUp) lvResult = { oldLevel: lvResult.oldLevel, level: rLv.level, leveledUp: true };
      }
    }
    pr.claimedAwards.push(aid);
    claimed.push({ a2w3ard_id: aid });
  }

  if (claimed.length === 0) {
    return defaultFor(fields, { c2o3de: 0, m2s3g: "暂无可领取的排行奖励", l2i3st: [], t2y3pe: type });
  }
  savePlayer(ctx);
  pushPlayerInfo(ctx);
  pushPlayerLevelUp(ctx, lvResult);
  return defaultFor(fields, { c2o3de: 1, m2s3g: "ok", l2i3st: claimed, t2y3pe: type });
}

// 11503 排行榜点赞（按 r4a5nk_cfg 限制每日次数并颁发点赞奖励）
function rankLike(ctx) {
  const fields = ctx.proto.s1toc2.get(11503) || [];
  const req = ctx.data || {};
  const type = toInt(req.t2y3pe, 0);
  const targetId = fromInt64(req.i2d, 0);
  const fail = (msg) => defaultFor(fields, {
    c2o3de: 0,
    m2s3g: msg,
    t2y3pe: type,
    i2d: targetId > 0 ? targetId : (req.i2d ?? "0~0"),
  });
  if (!ctx.player) return fail("未进入角色");
  if (targetId <= 0) return fail("点赞目标无效");

  const r = ensureCore(ctx.player, ctx.config);
  const { core } = r;
  const pr = ensurePlayerRank(core, todayKey());
  const key = String(type);
  const liked = Array.isArray(pr.likedByType[key]) ? pr.likedByType[key] : (pr.likedByType[key] = []);
  if (liked.includes(targetId)) return fail("今日已点赞该目标");
  const limit = rankLikeLimit(ctx.config, type);
  if (liked.length >= limit) return fail("今日点赞次数已用完");

  liked.push(targetId);
  const { acc: rankAcc, db: rankDb } = loadRankDb(ctx);
  const likeKey = `${type}:${targetId}`;
  rankDb.likeTotals[likeKey] = toInt(rankDb.likeTotals[likeKey], 0) + 1;
  if (!GUILD_RANK_TYPES.has(type)) {
    const pKey = `p:${targetId}`;
    rankDb.likeTotals[pKey] = toInt(rankDb.likeTotals[pKey], 0) + 1;
  }
  saveRankDb(ctx, rankAcc);

  const awardStr = String(rankCfg(ctx.config, 2)[String(type)]?.l2i3ke_award || "");
  const awards = parseGain(awardStr);
  if (awards.length > 0) {
    grantRewards(core, awards, ctx.config);
    const lvResult = awards.some((rw) => toInt(rw.id, 0) === 4)
      ? applyPlayerLevelUp(ctx.player, core, ctx.config)
      : null;
    pushPlayerInfo(ctx);
    pushPlayerLevelUp(ctx, lvResult);
  }
  savePlayer(ctx);
  return defaultFor(fields, {
    c2o3de: 1,
    m2s3g: "ok",
    t2y3pe: type,
    i2d: targetId,
  });
}

export const RANK_HANDLERS = [
  {
    id: 11500,
    status: "implemented",
    path: PATH,
    note: "11500 排行榜数据：只读聚合 __xk_social_system__.xkSocialDb 全部玩家与公会，按战力/等级/阵营/征战/塔/繁荣度/产能等官方榜单实时排序并回显 t2y3pe/p2a3ge/n2u3m",
    fn: rankList,
  },
  {
    id: 11502,
    status: "implemented",
    path: PATH,
    note: "11502 领取排行里程碑奖励：按 r4a5nk_cfg[3] 校验达标阈值并幂等发奖",
    fn: rankClaimAward,
  },
  {
    id: 11503,
    status: "implemented",
    path: PATH,
    note: "11503 排行点赞：校验每日上限与去重，累计点赞数至独立 __xk_rank_system__ 并发放 l2i3ke_award",
    fn: rankLike,
  },
];

export default { register: undefined };
