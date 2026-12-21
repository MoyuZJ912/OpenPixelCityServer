// Previously unregistered 153xx Guild / Army protocol handlers (32 IDs):
//   Legacy guild sync/snapshot schemas (absent from index.71f58.js):
//     15314, 15315, 15316, 15320, 15343, 15344, 15345, 15347, 15348, 15349, 15350, 15351, 15379
//   Guild dungeon stage rank, treasure pool & MVP overview (g4u5ild_dungeon_cfg):
//     15368, 15370, 15371, 15372
//   Guild boss / snatch season (g4u5ild_boss_cfg):
//     15380, 15381, 15382, 15383, 15384, 15385, 15386, 15387, 15388, 15389
//   Guild boss tasks & hurt targets (g4u5ild_boss_cfg[6], g4u5ild_boss_new_cfg[2]):
//     15394, 15395, 15396, 15397, 15398
//
// None of these 32 IDs appear in client bundle index.71f58.js (neither bc1ToSer nor bc1ZcNet),
// and all 32 have complete C→S and S→C schemas in xkpro.decoded.json.
// Reads __xk_social_system__ strictly read-only; writes only to player.state.guildwar.army and armyExtDb.
import {
  fillReply,
  grantItems,
  parseGoodsStr,
  spendItems,
} from "../ext-helpers.js";
import { simulateBattle } from "../battle/engine.js";
import {
  asInt,
  buildScaledEngineHeroes,
  bumpSalaryTask,
  clampInt,
  ensureGuildArmy,
  ensurePlayerArmy,
  loadArmyDb,
  notifyAll,
  notifyGuild,
  notifyPlayer,
  nowMs,
  nowSec,
  persistBoth,
  playerShow,
  readConfig,
  readGuildMembers,
  readGuildOfPlayer,
  readSocialDb,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  snapshotBrief,
  syncGuildMembershipSnapshot,
  toEpochSec,
  toNum,
  todayKey,
  weekKey,
} from "./army-common.js";
import { buildDungeonRankList, pickBargainShopId } from "./army-core.js";

function bossCfg(config) {
  return readConfig(config, "g4u5ild_boss_cfg") || {};
}

function bossNewCfg(config) {
  return readConfig(config, "g4u5ild_boss_new_cfg") || {};
}

function bossConst(config, key, fallback = 0) {
  const tbl = bossCfg(config)?.[1] || {};
  for (const row of Object.values(tbl)) {
    if (row && row.k2e3y === key) {
      return row.v2a3l !== undefined ? row.v2a3l : fallback;
    }
  }
  return fallback;
}

function toAwardArray(goods) {
  return (goods || []).map((g) => ({
    b2a3se_id: asInt(g.id, 0),
    n2u3m: Math.max(0, asInt(g.num, 0)),
  }));
}

function ensureDungeonPool(ga, config, ctx) {
  const day = todayKey(nowMs(ctx));
  const pool = ga.dungeon.pool;
  const targetStage = Math.max(1, asInt(ga.dungeon.curId, 1));
  if (pool.day !== day || !Array.isArray(pool.slots) || pool.slots.length === 0) {
    const rankRows = Object.values(readConfig(config, "g4u5ild_dungeon_cfg")?.[3] || {});
    const fallbackAwards = ["{20140101,50},{10,3000}", "{20140101,45},{10,4500}", "{20140101,40},{10,4000}", "{20140101,35},{10,3500}", "{20140101,30},{10,3000}", "{20140101,25},{10,2500}"];
    const slots = [];
    for (let i = 0; i < 6; i++) {
      const row = rankRows[i % Math.max(1, rankRows.length)];
      const goodsStr = row?.g2a3in || fallbackAwards[i % fallbackAwards.length];
      slots.push({
        pos: i + 1,
        playerId: 0,
        playerName: "",
        award: parseGoodsStr(goodsStr),
      });
    }
    pool.day = day;
    pool.stageId = targetStage;
    pool.overTime = nowSec(ctx) + 86400;
    pool.slots = slots;
    pool.claimedBy = {};
  }
  return pool;
}

function ensureBossSeason(db, ctx) {
  const day = todayKey(nowMs(ctx));
  const wk = weekKey(nowMs(ctx));
  const bs = db.bossSeason;
  if (bs.week !== wk) {
    bs.week = wk;
    bs.seasonId = Math.max(1, asInt(bs.seasonId, 0) + (bs.day ? 1 : 0));
    bs.guilds = {};
    bs.players = {};
  }
  bs.day = day;
  return bs;
}

function ensureBossPlayer(bs, player, guild, pa) {
  const brief = safePlayerBrief(player);
  const key = String(brief.id);
  if (!bs.players[key]) {
    bs.players[key] = {
      id: brief.id,
      name: brief.name,
      sex: brief.sex,
      level: brief.level,
      fc: brief.fc,
      guildId: guild ? toNum(guild.id) : 0,
      guildName: guild ? guild.name || "" : "",
      score: Math.max(0, asInt(pa?.bossSeason?.score, 0)),
      serverId: 1,
    };
  }
  const bp = bs.players[key];
  bp.name = brief.name;
  bp.sex = brief.sex;
  bp.level = brief.level;
  bp.fc = brief.fc;
  if (guild) {
    bp.guildId = toNum(guild.id);
    bp.guildName = guild.name || bp.guildName;
  }
  bp.score = Math.max(0, asInt(bp.score, 0), asInt(pa?.bossSeason?.score, 0));
  return bp;
}

function ensureBossGuild(bs, guild, scoreDelta = 0) {
  if (!guild) return null;
  const gid = toNum(guild.id);
  const key = String(gid);
  if (!bs.guilds[key]) {
    bs.guilds[key] = {
      id: gid,
      name: guild.name || `军团${gid}`,
      leaderName: guild.leaderName || "",
      flagId: Math.max(0, asInt(guild.flagId, 0)),
      score: 0,
    };
  }
  const bg = bs.guilds[key];
  bg.name = guild.name || bg.name;
  bg.leaderName = guild.leaderName || bg.leaderName;
  bg.flagId = Math.max(0, asInt(guild.flagId ?? bg.flagId, 0));
  bg.score = Math.max(0, asInt(bg.score, 0) + asInt(scoreDelta, 0));
  return bg;
}

function activeBossList(config, ctx, bs = null) {
  const wkDay = new Date(nowMs(ctx) + 8 * 3600 * 1000).getUTCDay() || 7;
  const stage = clampInt(((asInt(bs?.seasonId, 1) - 1) % 46) + 1, 1, 46);
  const schedule = Object.values(bossCfg(config)?.[3] || {});
  const bosses = bossCfg(config)?.[8] || {};
  const row = schedule.find((r) => asInt(r?.s2t3age, 1) === stage && asInt(r?.w2e3ek, 0) === wkDay)
    || schedule.find((r) => asInt(r?.s2t3age, 1) === 1 && asInt(r?.w2e3ek, 0) === wkDay)
    || schedule[0]
    || null;
  const ids = row && row.s2h3ow_mon
    ? String(row.s2h3ow_mon).split(",").map((s) => asInt(s.trim(), 0)).filter((n) => n > 0)
    : [1, 2];
  return ids.map((id) => {
    const b = bosses[String(id)] || null;
    return {
      b2o3ss_id: clampInt(id, 1, 32767),
      b2o3ss_base: Math.max(0, asInt(b?.m2o3n_id, 300010 + id)),
    };
  });
}

function playerHeroSnapshots(player) {
  const list = Array.isArray(player?.state?.core?.heroes?.list) ? player.state.core.heroes.list : [];
  return list.slice(0, 6).map((h, idx) => ({
    i2d: Math.max(0, asInt(h?.i2d, idx + 1)),
    b2a3se_id: Math.max(0, asInt(h?.b2a3se_id, 0)),
    s2t3age: clampInt(h?.s2t3age, 0, 32767),
    l2e3v: clampInt(h?.l2e3vel, 1, 32767),
    s2t3ar: clampInt(h?.s2t3ar, 0, 127),
    p2o3s: clampInt(idx + 1, 1, 127),
  }));
}

function bossTaskProgressForGroup(pa, group) {
  const bs = pa.bossSeason;
  switch (group) {
    case 101: return Math.max(0, asInt(bs.dailyChallenge, 0));
    case 102: return Math.max(0, asInt(bs.stageChallenge, 0));
    case 201: return Math.max(0, asInt(bs.dailyHurt, 0));
    case 202: return Math.max(0, asInt(bs.stageHurt, 0));
    case 301: return Math.max(0, asInt(bs.dailySnatch, 0));
    case 302: return Math.max(0, asInt(bs.stageSnatch, 0));
    default: return 0;
  }
}

function buildBossTaskProgressList(config, pa, resetType) {
  const rows = Object.values(bossCfg(config)?.[6] || {}).filter(
    (r) => asInt(r?.s2t3age, 1) === 1 && asInt(r?.r2e3set, 1) === resetType,
  );
  const claimedSet = new Set(resetType === 1 ? pa.bossSeason.claimedDailyTasks : pa.bossSeason.claimedStageTasks);
  const groups = [...new Set(rows.map((r) => asInt(r.g2r3oup, 0)).filter((g) => g > 0))].sort((a, b) => a - b);
  return groups.map((group) => ({
    g2r3oup: clampInt(group, 0, 32767),
    p2r3ogress: clampInt(bossTaskProgressForGroup(pa, group), 0, 2147483647),
    g2a3in_list: rows
      .filter((r) => asInt(r.g2r3oup, 0) === group && claimedSet.has(asInt(r.i2d, 0)))
      .map((r) => ({ i2d: clampInt(r.i2d, 0, 32767) })),
  }));
}

function dayStartSec(ctx) {
  const ms = nowMs(ctx);
  const d = new Date(ms + 8 * 3600 * 1000);
  d.setUTCHours(0, 0, 0, 0);
  return Math.floor((d.getTime() - 8 * 3600 * 1000) / 1000);
}

function guildBossScoreList(bs, socialDb) {
  return Object.values(bs.guilds || {})
    .filter((g) => g && toNum(g.id) > 0)
    .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || toNum(a.id) - toNum(b.id))
    .map((g, idx) => {
      const live = socialDb?.guilds?.[String(toNum(g.id))];
      return {
        r2a3nk: clampInt(idx + 1, 1, 32767),
        g2u3ild_id: toNum(g.id),
        n2a3me: live?.name || g.name || `军团${toNum(g.id)}`,
        l2e3ader_name: live?.leaderName || g.leaderName || "",
        f2l3ag_id: Math.max(0, asInt(live?.flagId ?? g.flagId, 0)),
        s2c3ore: Math.max(0, asInt(g.score, 0)),
      };
    });
}

function playerBossScoreList(bs, store, socialDb) {
  return Object.values(bs.players || {})
    .filter((p) => p && toNum(p.id) > 0)
    .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || toNum(a.id) - toNum(b.id))
    .map((p, idx) => {
      const brief = snapshotBrief(store, socialDb, toNum(p.id), {
        name: p.name,
        sex: p.sex,
        level: p.level,
        fc: p.fc,
        guildId: p.guildId,
      });
      const gid = brief.guildId || toNum(p.guildId);
      const liveGuild = gid > 0 ? socialDb?.guilds?.[String(gid)] : null;
      const member = liveGuild && Array.isArray(liveGuild.members)
        ? liveGuild.members.find((m) => m && toNum(m.playerId) === brief.id)
        : null;
      return {
        r2a3nk: clampInt(idx + 1, 1, 32767),
        p2l3ayer_id: brief.id,
        l2e3vel: clampInt(brief.level, 1, 32767),
        n2a3me: brief.name,
        g2u3ild_id: gid,
        g2u3ild_name: liveGuild?.name || p.guildName || "",
        s2c3ore: Math.max(0, asInt(p.score, 0)),
        s2h3ow: playerShow(brief.player || { id: brief.id, sex: brief.sex, level: brief.level }),
        o2f3ficer: member && asInt(member.post, 0) >= 100 ? 1 : 0,
        s2e3rver_id: clampInt(p.serverId || 1, 1, 32767),
        h2e3ro: brief.player ? playerHeroSnapshots(brief.player) : [],
      };
    });
}

export function buildArmyMissingHandlers(protocol) {
  return [
    // ==================== Legacy Guild Sync / Snapshot Schemas (13 IDs) ====================
    // 15314: Latest guild notice/event snapshot (absent from index.71f58.js)
    {
      id: 15314,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），按只读公会公告/日志快照实现",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15314, { t2y3pe: 0, t2i3me: 0, c2o3ntent: "" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15314, { t2y3pe: 0, t2i3me: 0, c2o3ntent: "" });
        const lastLog = Array.isArray(guild.logs) && guild.logs.length > 0 ? guild.logs[0] : null;
        const content = String(guild.notice || guild.board || "");
        return fillReply(protocol, 15314, {
          t2y3pe: content ? 1 : 0,
          t2i3me: toEpochSec(lastLog?.time ?? guild.createdAt, 0),
          c2o3ntent: content,
        });
      },
    },

    // 15315: Guild sync ack (absent from index.71f58.js)
    {
      id: 15315,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），校验公会成员状态并回包",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15315, { r2e3s: 0, m2s3g: "no player" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        syncGuildMembershipSnapshot(pa, guild, ctx);
        savePlayer(ctx);
        if (!guild) return fillReply(protocol, 15315, { r2e3s: 0, m2s3g: "未加入公会" });
        return fillReply(protocol, 15315, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15316: Guild sync ack (absent from index.71f58.js)
    {
      id: 15316,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），校验公会成员状态并回包",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15316, { r2e3s: 0, m2s3g: "no player" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        syncGuildMembershipSnapshot(pa, guild, ctx);
        savePlayer(ctx);
        if (!guild) return fillReply(protocol, 15316, { r2e3s: 0, m2s3g: "未加入公会" });
        return fillReply(protocol, 15316, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15320: Guild mail/application unread count sync (absent from index.71f58.js)
    {
      id: 15320,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版同步结构），记录已读计数并返回当前邮件总数",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15320, { c2o3unt: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15320, { c2o3unt: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const reqCount = clampInt(ctx.data?.c2o3unt, 0, 255);
        if (reqCount > 0) {
          pa.mailAckCount = reqCount;
          savePlayer(ctx);
        }
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const socialCount = Array.isArray(guild.mails) ? guild.mails.length : 0;
        const total = clampInt(socialCount + ga.mails.length, 0, 255);
        return fillReply(protocol, 15320, { c2o3unt: total });
      },
    },

    // 15343: Guild name snapshot
    {
      id: 15343,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回公会名称",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15343, { n2a3me: "" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        return fillReply(protocol, 15343, { n2a3me: guild ? String(guild.name || "") : "" });
      },
    },

    // 15344: Guild board snapshot
    {
      id: 15344,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回公会公告",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15344, { b2o3ard: "" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        return fillReply(protocol, 15344, { b2o3ard: guild ? String(guild.board || "") : "" });
      },
    },

    // 15345: Guild leader snapshot
    {
      id: 15345,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回会长信息（兼容已移除玩家 ID）",
      fn: (ctx) => {
        if (!ctx.player) {
          return fillReply(protocol, 15345, { l2e3ader_name: "", l2e3ader_id: 0, l2e3ader_lev: 0, l2e3ader_officer: 0 });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) {
          return fillReply(protocol, 15345, { l2e3ader_name: "", l2e3ader_id: 0, l2e3ader_lev: 0, l2e3ader_officer: 0 });
        }
        const leaderId = toNum(guild.leaderId);
        const leader = leaderId > 0
          ? snapshotBrief(ctx.store, socialDb, leaderId, { name: guild.leaderName, level: guild.leaderLev })
          : { id: 0, name: guild.leaderName || "", level: asInt(guild.leaderLev, 1) };
        return fillReply(protocol, 15345, {
          l2e3ader_name: leader.name || guild.leaderName || "",
          l2e3ader_id: leader.id,
          l2e3ader_lev: clampInt(leader.level, 1, 65535),
          l2e3ader_officer: leader.id > 0 ? 1 : 0,
        });
      },
    },

    // 15347: Guild join condition snapshot
    {
      id: 15347,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回入帮条件",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15347, { j2o3in_type: 0, j2o3in_lev: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15347, { j2o3in_type: 0, j2o3in_lev: 0 });
        return fillReply(protocol, 15347, {
          j2o3in_type: clampInt(guild.joinType, 0, 255),
          j2o3in_lev: clampInt(guild.joinLev, 0, 32767),
        });
      },
    },

    // 15348: Guild FC snapshot
    {
      id: 15348,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回公会战力",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15348, { f2c: 0 });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15348, { f2c: 0 });
        const computedFc = readGuildMembers(ctx.store, guild, socialDb).reduce((sum, m) => sum + toNum(m.fc, 0), 0);
        return fillReply(protocol, 15348, { f2c: Math.max(toNum(guild.fc, 0), computedFc) });
      },
    },

    // 15349: Guild flag snapshot
    {
      id: 15349,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回公会旗帜 ID",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15349, { f2l3ag_id: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        return fillReply(protocol, 15349, { f2l3ag_id: guild ? Math.max(0, asInt(guild.flagId, 0)) : 0 });
      },
    },

    // 15350: Guild activity snapshot
    {
      id: 15350,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回公会活跃度",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15350, { a2c3tive: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15350, { a2c3tive: 0 });
        const active = Math.max(0, asInt(guild.donateCount, 0), asInt(guild.donations, 0));
        return fillReply(protocol, 15350, { a2c3tive: clampInt(active, 0, 65535) });
      },
    },

    // 15351: Player guild ID snapshot
    {
      id: 15351,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（旧版推送/同步结构），只读返回玩家当前公会 ID",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15351, { g2u3ild_id: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        return fillReply(protocol, 15351, { g2u3ild_id: guild ? toNum(guild.id) : 0 });
      },
    },

    // 15379: Empty guild heartbeat / ack (CS [] / SC [])
    {
      id: 15379,
      status: "implemented",
      note: "客户端 bundle 未引用该协议（空 CS/SC 心跳确认），记录玩家活跃时间",
      fn: (ctx) => {
        if (ctx.player) {
          const pa = ensurePlayerArmy(ctx.player, ctx);
          pa.lastTouchSec = nowSec(ctx);
          savePlayer(ctx);
        }
        return fillReply(protocol, 15379, {});
      },
    },

    // ==================== Guild Dungeon Rank, Pool & Overview (4 IDs) ====================
    // 15368: Guild dungeon stage rank list
    {
      id: 15368,
      status: "implemented",
      note: "查询指定公会副本关卡的伤害排行（基于 stageRanks，兼容已移除玩家 ID）",
      fn: (ctx) => {
        const stageId = Math.max(1, clampInt(ctx.data?.i2d, 1, 32767));
        if (!ctx.player) return fillReply(protocol, 15368, { i2d: stageId, r2a3nk_list: [] });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15368, { i2d: stageId, r2a3nk_list: [] });
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const stageMap = ga.dungeon.stageRanks?.[String(stageId)] || ga.dungeon.ranks || {};
        const ranks = buildDungeonRankList(stageMap, ctx.store, socialDb);
        return fillReply(protocol, 15368, { i2d: stageId, r2a3nk_list: ranks });
      },
    },

    // 15370: Guild dungeon treasure pool info
    {
      id: 15370,
      status: "implemented",
      note: "查询公会副本每日宝库奖池（按 g4u5ild_dungeon_cfg[3] 生成，兼容已移除玩家 ID）",
      fn: (ctx) => {
        if (!ctx.player) {
          return fillReply(protocol, 15370, {
            p2l3ayer_id: 0, n2a3me: "", s2h3ow: [], r2a3nk: 0, o2v3er_time: 0,
            p2o3ols: [], m2a3x_num: 0, g2a3in_state: 0, s2h3ow_award: [],
          });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) {
          return fillReply(protocol, 15370, {
            p2l3ayer_id: 0, n2a3me: "", s2h3ow: [], r2a3nk: 0, o2v3er_time: 0,
            p2o3ols: [], m2a3x_num: 0, g2a3in_state: 0, s2h3ow_award: [],
          });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const pool = ensureDungeonPool(ga, ctx.config, ctx);
        const brief = safePlayerBrief(ctx.player);
        const ranked = buildDungeonRankList(ga.dungeon.ranks, ctx.store, socialDb);
        const top = ranked[0] || { p2l3ayer_id: brief.id, p2l3ayer_name: brief.name, s2h3ow: playerShow(ctx.player) };
        const myRankIdx = ranked.findIndex((r) => toNum(r.p2l3ayer_id) === brief.id);
        const pools = pool.slots.map((s) => {
          const ownerId = toNum(s.playerId);
          const ownerName = ownerId > 0
            ? snapshotBrief(ctx.store, socialDb, ownerId, { name: s.playerName }).name
            : "";
          return {
            p2o3s: asInt(s.pos, 0),
            p2l3ayer_id: ownerId,
            n2a3me: ownerName,
            a2w3ard: toAwardArray(s.award),
          };
        });
        persistBoth(ctx, acc);
        return fillReply(protocol, 15370, {
          p2l3ayer_id: toNum(top.p2l3ayer_id),
          n2a3me: top.p2l3ayer_name || "",
          s2h3ow: Array.isArray(top.s2h3ow) ? top.s2h3ow : [],
          r2a3nk: myRankIdx >= 0 ? myRankIdx + 1 : 0,
          o2v3er_time: Math.max(0, asInt(pool.overTime, nowSec(ctx) + 3600)),
          p2o3ols: pools,
          m2a3x_num: pools.length,
          g2a3in_state: pool.claimedBy[String(brief.id)] ? 1 : 0,
          s2h3ow_award: pools[0] ? pools[0].a2w3ard : [],
        });
      },
    },

    // 15371: Pick a slot from guild dungeon treasure pool
    {
      id: 15371,
      status: "implemented",
      note: "抽取/领取公会副本宝库奖池槽位奖励（幂等、真实发奖并持久化）",
      fn: (ctx) => {
        const pos = Math.max(0, asInt(ctx.data?.p2o3s, 0));
        if (!ctx.player) return fillReply(protocol, 15371, { r2e3s: 0, m2s3g: "no player", p2o3s: pos, i2n3dex: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15371, { r2e3s: 0, m2s3g: "未加入公会", p2o3s: pos, i2n3dex: 0 });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const pool = ensureDungeonPool(ga, ctx.config, ctx);
        const brief = safePlayerBrief(ctx.player);
        if (pool.claimedBy[String(brief.id)]) {
          return fillReply(protocol, 15371, { r2e3s: 0, m2s3g: "今日已领取", p2o3s: pos, i2n3dex: 0 });
        }
        const slotIdx = pool.slots.findIndex((s) => asInt(s.pos, 0) === pos);
        if (slotIdx < 0) return fillReply(protocol, 15371, { r2e3s: 0, m2s3g: "槽位不存在", p2o3s: pos, i2n3dex: 0 });
        const slot = pool.slots[slotIdx];
        if (toNum(slot.playerId) > 0) {
          return fillReply(protocol, 15371, { r2e3s: 0, m2s3g: "该槽位已被领取", p2o3s: pos, i2n3dex: 0 });
        }
        if (Array.isArray(slot.award) && slot.award.length > 0) {
          grantItems(ctx, slot.award);
        }
        slot.playerId = brief.id;
        slot.playerName = brief.name;
        pool.claimedBy[String(brief.id)] = pos;
        persistBoth(ctx, acc);
        const socialDb = readSocialDb(ctx.store);
        const ranked = buildDungeonRankList(ga.dungeon.ranks, ctx.store, socialDb);
        const top = ranked[0] || { p2l3ayer_id: brief.id, p2l3ayer_name: brief.name, s2h3ow: playerShow(ctx.player) };
        const poolView = pool.slots.map((s) => {
          const ownerId = toNum(s.playerId);
          return {
            p2o3s: asInt(s.pos, 0),
            p2l3ayer_id: ownerId,
            n2a3me: ownerId > 0 ? snapshotBrief(ctx.store, socialDb, ownerId, { name: s.playerName }).name : "",
            a2w3ard: toAwardArray(s.award),
          };
        });
        notifyGuild(ctx, guild.id, 15370, {
          p2l3ayer_id: toNum(top.p2l3ayer_id),
          n2a3me: top.p2l3ayer_name || "",
          s2h3ow: Array.isArray(top.s2h3ow) ? top.s2h3ow : [],
          r2a3nk: 0,
          o2v3er_time: Math.max(0, asInt(pool.overTime, nowSec(ctx) + 3600)),
          p2o3ols: poolView,
          m2a3x_num: poolView.length,
          g2a3in_state: 0,
          s2h3ow_award: poolView[0] ? poolView[0].a2w3ard : [],
        }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15371, { r2e3s: 1, m2s3g: "ok", p2o3s: pos, i2n3dex: slotIdx + 1 });
      },
    },

    // 15372: Guild overview & MVP stats
    {
      id: 15372,
      status: "implemented",
      note: "查询公会副本进度、祭祀总数与 MVP 列表（兼容已移除玩家 ID）",
      fn: (ctx) => {
        if (!ctx.player) {
          return fillReply(protocol, 15372, { d2u3p_id: 1, d2u3p_rate: 0, s2a3crifice_num: 0, m2v3p_list: [] });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) {
          return fillReply(protocol, 15372, { d2u3p_id: 1, d2u3p_rate: 0, s2a3crifice_num: 0, m2v3p_list: [] });
        }
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const dgn = ga.dungeon;
        const hpRate = dgn.maxHp > 0 ? Math.floor(((dgn.maxHp - dgn.hp) / dgn.maxHp) * 10000) : 0;
        const members = readGuildMembers(ctx.store, guild, socialDb);
        const mvpList = [];
        const topHurtEntry = Object.values(dgn.ranks || {})
          .filter((r) => r && toNum(r.playerId) > 0)
          .sort((a, b) => toNum(b.hurt) - toNum(a.hurt))[0];
        if (topHurtEntry) {
          const b = snapshotBrief(ctx.store, socialDb, toNum(topHurtEntry.playerId), {
            name: topHurtEntry.name,
            level: topHurtEntry.level,
          });
          mvpList.push({
            t2y3pe: 1,
            i2d: b.id,
            n2a3me: b.name,
            s2e3x: b.sex,
            l2e3vel: clampInt(b.level, 1, 32767),
            f2c: clampInt(b.fc, 0, 2147483647),
            s2h3ow: playerShow(b.player || { id: b.id, sex: b.sex, level: b.level }),
            p2r3ogress: clampInt(Math.floor(toNum(topHurtEntry.hurt) / 1000), 0, 32767),
          });
        }
        const topActive = [...members].sort((a, b) => b.weekVal - a.weekVal || b.donateTimes - a.donateTimes)[0];
        if (topActive) {
          mvpList.push({
            t2y3pe: 2,
            i2d: topActive.playerId,
            n2a3me: topActive.name,
            s2e3x: topActive.sex,
            l2e3vel: clampInt(topActive.level, 1, 32767),
            f2c: clampInt(topActive.fc, 0, 2147483647),
            s2h3ow: playerShow(topActive.player || { id: topActive.playerId, sex: topActive.sex, level: topActive.level }),
            p2r3ogress: clampInt(topActive.weekVal, 0, 32767),
          });
        }
        return fillReply(protocol, 15372, {
          d2u3p_id: clampInt(dgn.curId, 1, 32767),
          d2u3p_rate: clampInt(hpRate, 0, 10000),
          s2a3crifice_num: clampInt(guild.donateCount, 0, 32767),
          m2v3p_list: mvpList,
        });
      },
    },

    // ==================== Guild Boss / Snatch Season (10 IDs) ====================
    // 15380: Boss season status
    {
      id: 15380,
      status: "implemented",
      note: "读取军团战灵/抢夺赛季信息（按 g4u5ild_boss_cfg[1/3/8]）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15380, {});
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const bp = ensureBossPlayer(bs, ctx.player, guild, pa);
        const bg = guild ? ensureBossGuild(bs, guild, 0) : null;
        const base = dayStartSec(ctx);
        const freeSnatch = Math.max(1, asInt(bossConst(ctx.config, "snatch_count", 3), 3));
        const remainSnatch = Math.max(0, freeSnatch + asInt(pa.bossSeason.snatchBuy, 0) - asInt(pa.bossSeason.snatchUsed, 0));
        const wkDay = new Date(nowMs(ctx) + 8 * 3600 * 1000).getUTCDay() || 7;
        const bossStart = base + asInt(bossConst(ctx.config, "boss_start_time", 8), 8) * 3600;
        const bossEnd = base + asInt(bossConst(ctx.config, "boss_end_time", 16), 16) * 3600;
        const snatchStart = base + asInt(bossConst(ctx.config, "snatch_start_time", 16), 16) * 3600;
        const snatchEnd = base + asInt(bossConst(ctx.config, "snatch_end_time", 22), 22) * 3600;
        persistBoth(ctx, acc);
        return fillReply(protocol, 15380, {
          s2e3ason_id: clampInt(bs.seasonId, 1, 32767),
          b2o3ss_list: activeBossList(ctx.config, ctx, bs),
          w2e3ek_day: clampInt(wkDay, 1, 7),
          b2o3ss_start_time: bossStart,
          b2o3ss_end_time: bossEnd,
          s2n3atch_start_time: snatchStart,
          s2n3atch_end_time: snatchEnd,
          s2n3atch_count: clampInt(remainSnatch, 0, 32767),
          s2n3atch_count_buy: clampInt(pa.bossSeason.snatchBuy, 0, 32767),
          b2o3ss_next_time: bossStart + 86400,
          s2n3atch_next_time: snatchStart + 86400,
          p2e3rson_score: Math.max(0, asInt(bp.score, 0)),
          g2u3ild_score: bg ? Math.max(0, asInt(bg.score, 0)) : 0,
          n2e3xt_start_time: base + 86400,
          i2s3_cross: 0,
          s2t3age_over_time: base + 7 * 86400,
        });
      },
    },

    // 15381: Boss season guild ranking
    {
      id: 15381,
      status: "implemented",
      note: "读取军团战灵赛季公会积分排行榜",
      fn: (ctx) => {
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const { db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const maxRank = Math.max(1, asInt(bossConst(ctx.config, "local_guild_rank", 50), 50));
        const list = guildBossScoreList(bs, socialDb).slice(0, maxRank);
        const mine = guild ? list.find((r) => toNum(r.g2u3ild_id) === toNum(guild.id)) : null;
        return fillReply(protocol, 15381, {
          r2a3nk: mine ? mine.r2a3nk : 0,
          g2u3ild_id: guild ? toNum(guild.id) : 0,
          n2a3me: mine ? mine.n2a3me : guild?.name || "",
          l2e3ader_name: mine ? mine.l2e3ader_name : guild?.leaderName || "",
          f2l3ag_id: mine ? mine.f2l3ag_id : Math.max(0, asInt(guild?.flagId, 0)),
          s2c3ore: mine ? mine.s2c3ore : 0,
          r2a3nk_list: list,
        });
      },
    },

    // 15382: Boss season player ranking
    {
      id: 15382,
      status: "implemented",
      note: "读取军团战灵赛季个人积分排行榜（兼容已移除玩家 ID）",
      fn: (ctx) => {
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const { db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const maxRank = Math.max(1, asInt(bossConst(ctx.config, "local_person_rank", 100), 100));
        const list = playerBossScoreList(bs, ctx.store, socialDb).slice(0, maxRank);
        const brief = safePlayerBrief(ctx.player);
        const mine = list.find((r) => toNum(r.p2l3ayer_id) === brief.id);
        return fillReply(protocol, 15382, {
          r2a3nk: mine ? mine.r2a3nk : 0,
          g2u3ild_id: guild ? toNum(guild.id) : 0,
          g2u3ild_name: guild?.name || "",
          s2c3ore: mine ? mine.s2c3ore : 0,
          r2a3nk_list: list,
        });
      },
    },

    // 15383: Challenge guild boss
    {
      id: 15383,
      status: "implemented",
      note: "挑战军团战灵 Boss（校验 g4u5ild_boss_cfg[8]、结算伤害与积分并持久化战报）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15383, { r2e3s: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15383, { r2e3s: 0, m2s3g: "未加入公会" });
        const bossId = Math.max(1, clampInt(ctx.data?.b2o3ss_id, 1, 32767));
        const bossRow = bossCfg(ctx.config)?.[8]?.[String(bossId)] || null;
        if (!bossRow) return fillReply(protocol, 15383, { r2e3s: 0, m2s3g: "Boss不存在" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const maxDaily = Math.max(1, asInt(bossConst(ctx.config, "boss_free_times", 3), 3));
        if (asInt(pa.bossSeason.dailyChallenge, 0) >= maxDaily) {
          return fillReply(protocol, 15383, { r2e3s: 0, m2s3g: "今日挑战次数已用完" });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const brief = safePlayerBrief(ctx.player);
        const now = nowSec(ctx);
        const replayId = bs.nextReplayId++;
        const recordId = bs.nextRecordId++;
        const maxRounds = Math.max(1, asInt(bossConst(ctx.config, "boss_round", 6), 6));
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: buildScaledEngineHeroes(ctx.player, brief.fc, ctx.config),
          atkFc: brief.fc,
          enemyId: bossId,
          enemyFc: Math.max(5000, Math.round(brief.fc * 1.1)),
          monId: asInt(bossRow.m2o3n_id, 300010 + bossId),
          enemyName: bossRow.s2h3ow_name || `战灵${bossId}`,
          isBoss: true,
          maxRounds,
          seed: replayId * 31 + brief.id + bossId * 17,
          playId: replayId,
          battleType: 3,
        });
        const hurt = Math.max(10000, Math.round(sim.totalDamageDealt > 0 ? sim.totalDamageDealt * 15 : brief.fc * 2.2 + brief.level * 600));
        const rate = Math.max(100, asInt(bossConst(ctx.config, "rate", 1000), 1000));
        const gainScore = Math.max(10, Math.floor((hurt * rate) / 100000));
        const reward = [{ id: 10, num: Math.max(100, Math.floor(gainScore * 2)) }];
        grantItems(ctx, reward);

        pa.bossSeason.dailyChallenge += 1;
        pa.bossSeason.stageChallenge += 1;
        pa.bossSeason.dailyHurt = toNum(pa.bossSeason.dailyHurt) + hurt;
        pa.bossSeason.stageHurt = toNum(pa.bossSeason.stageHurt) + hurt;
        pa.bossSeason.maxHurt = Math.max(toNum(pa.bossSeason.maxHurt), hurt);
        pa.bossSeason.score = toNum(pa.bossSeason.score) + gainScore;
        pa.bossSeason.lastBossSec = now;

        const bp = ensureBossPlayer(bs, ctx.player, guild, pa);
        bp.score = Math.max(bp.score, pa.bossSeason.score);
        ensureBossGuild(bs, guild, gainScore);

        const lastBattle = {
          r2e3sult: sim.resultCode,
          s2c3ore: gainScore,
          m2a3x_score: Math.max(asInt(pa.bossSeason.lastBossBattle?.m2a3x_score, 0), gainScore),
          r2e3play_id: sim.playId,
          o2b3jects: sim.o2b3jects,
          p2_3stat: sim.p2_3stat,
          r2e3ward: toAwardArray(reward),
        };
        pa.bossSeason.lastBossBattle = lastBattle;
        pa.bossSeason.challengeLogs.unshift({
          r2e3cord_id: recordId,
          m2a3x_hurt: clampInt(hurt, 0, 2147483647),
          t2i3me: now,
          c2a3mp_list: playerHeroSnapshots(ctx.player).map((h) => ({
            i2d: h.i2d,
            b2a3se_id: h.b2a3se_id,
            s2t3ar: clampInt(h.s2t3ar, 0, 127),
            s2t3age: clampInt(h.s2t3age, 0, 127),
            l2e3vel: clampInt(h.l2e3v, 1, 127),
          })),
        });
        if (pa.bossSeason.challengeLogs.length > 30) pa.bossSeason.challengeLogs.length = 30;
        bumpSalaryTask(pa, 7, 1);
        persistBoth(ctx, acc);
        if (typeof ctx.send === "function") ctx.send(15386, fillReply(protocol, 15386, lastBattle));
        const socialDb = readSocialDb(ctx.store);
        const maxRank = Math.max(1, asInt(bossConst(ctx.config, "local_guild_rank", 50), 50));
        const rankList = guildBossScoreList(bs, socialDb).slice(0, maxRank);
        const mine = rankList.find((r) => toNum(r.g2u3ild_id) === toNum(guild.id));
        notifyGuild(ctx, guild.id, 15381, {
          r2a3nk: mine ? mine.r2a3nk : 0,
          g2u3ild_id: toNum(guild.id),
          n2a3me: mine ? mine.n2a3me : guild.name || "",
          l2e3ader_name: mine ? mine.l2e3ader_name : guild.leaderName || "",
          f2l3ag_id: mine ? mine.f2l3ag_id : Math.max(0, asInt(guild.flagId, 0)),
          s2c3ore: mine ? mine.s2c3ore : 0,
          r2a3nk_list: rankList,
        }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15383, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15384: Boss season snatch candidate list
    {
      id: 15384,
      status: "implemented",
      note: "读取军团战灵可抢夺目标列表（排除本人，兼容已移除玩家 ID）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15384, { s2n3atch_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const { db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const ranked = playerBossScoreList(bs, ctx.store, socialDb);
        const brief = safePlayerBrief(ctx.player);
        const mine = ranked.find((r) => toNum(r.p2l3ayer_id) === brief.id);
        const candidates = [];
        const seen = new Set([brief.id]);
        for (const r of ranked) {
          const pid = toNum(r.p2l3ayer_id);
          if (!pid || seen.has(pid)) continue;
          seen.add(pid);
          const b = snapshotBrief(ctx.store, socialDb, pid, { level: r.l2e3vel, name: r.n2a3me });
          candidates.push({
            p2l3ayer_id: pid,
            n2a3me: r.n2a3me,
            l2e3vel: r.l2e3vel,
            g2u3ild_id: r.g2u3ild_id,
            g2u3ild_name: r.g2u3ild_name,
            s2c3ore: r.s2c3ore,
            f2c: clampInt(b.fc, 0, 2147483647),
            s2h3ow: r.s2h3ow,
            o2f3ficer: r.o2f3ficer,
            r2a3nk: r.r2a3nk,
          });
        }
        return fillReply(protocol, 15384, {
          g2u3ild_id: guild ? toNum(guild.id) : 0,
          g2u3ild_name: guild?.name || "",
          s2c3ore: mine ? mine.s2c3ore : Math.max(0, asInt(pa.bossSeason.score, 0)),
          f2c: clampInt(brief.fc, 0, 2147483647),
          r2a3nk: mine ? mine.r2a3nk : 0,
          s2n3atch_list: candidates.slice(0, 20),
        });
      },
    },

    // 15385: Snatch score from target player
    {
      id: 15385,
      status: "implemented",
      note: "发起军团战灵积分抢夺（扣次数、按战力结算胜负与积分转移并持久化）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15385, { r2e3s: 0, m2s3g: "no player" });
        const targetId = toNum(ctx.data?.p2l3ayer_id);
        const brief = safePlayerBrief(ctx.player);
        if (targetId <= 0 || targetId === brief.id) {
          return fillReply(protocol, 15385, { r2e3s: 0, m2s3g: "目标无效" });
        }
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const freeSnatch = Math.max(1, asInt(bossConst(ctx.config, "snatch_count", 3), 3));
        const maxSnatch = freeSnatch + asInt(pa.bossSeason.snatchBuy, 0);
        if (pa.bossSeason.snatchUsed >= maxSnatch) {
          return fillReply(protocol, 15385, { r2e3s: 0, m2s3g: "今日抢夺次数不足" });
        }
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const targetRecord = bs.players[String(targetId)] || null;
        if (!targetRecord) {
          return fillReply(protocol, 15385, { r2e3s: 0, m2s3g: "目标不在本赛季" });
        }
        const enemyBrief = snapshotBrief(ctx.store, socialDb, targetId, {
          name: targetRecord.name,
          sex: targetRecord.sex,
          level: targetRecord.level,
          fc: targetRecord.fc,
        });
        const now = nowSec(ctx);
        const replayId = bs.nextReplayId++;
        const recordId = bs.nextRecordId++;
        const maxRounds = Math.max(1, asInt(bossConst(ctx.config, "snatch_round", 20), 20));
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: buildScaledEngineHeroes(ctx.player, brief.fc, ctx.config),
          atkFc: brief.fc,
          defHeroes: buildScaledEngineHeroes(enemyBrief.player || { level: enemyBrief.level }, enemyBrief.fc, ctx.config),
          enemyId: enemyBrief.id,
          enemyName: enemyBrief.name,
          enemyFc: enemyBrief.fc,
          isBoss: false,
          maxRounds,
          seed: replayId * 41 + brief.id + targetId * 19,
          playId: replayId,
          battleType: 4,
        });
        const win = sim.win;
        const ratio = Math.max(100, asInt(bossConst(ctx.config, "snatch_rate", 2500), 2500));
        const snatchAmt = win
          ? Math.max(1, Math.floor((Math.max(10, asInt(targetRecord.score, 0)) * ratio) / 10000))
          : 0;

        pa.bossSeason.snatchUsed += 1;
        pa.bossSeason.dailySnatch += 1;
        pa.bossSeason.stageSnatch += 1;
        pa.bossSeason.lastSnatchSec = now;
        const bp = ensureBossPlayer(bs, ctx.player, guild, pa);
        if (win) {
          targetRecord.score = Math.max(0, asInt(targetRecord.score, 0) - snatchAmt);
          bp.score = toNum(bp.score) + snatchAmt;
          pa.bossSeason.score = bp.score;
          if (guild) ensureBossGuild(bs, guild, snatchAmt);
        }

        const lastSnatch = {
          r2e3sult: sim.resultCode,
          s2e3lf_score: bp.score,
          e2n3emy_id: enemyBrief.id,
          e2n3emy_name: enemyBrief.name,
          e2n3emy_show: playerShow(enemyBrief.player || { id: enemyBrief.id, sex: enemyBrief.sex, level: enemyBrief.level }),
          e2n3emy_score: targetRecord.score,
          s2n3atch_score: snatchAmt,
          k2i3ll_count: win ? 1 : 0,
          s2n3atch_ratio: clampInt(ratio, 0, 32767),
          r2e3play_id: sim.playId,
          o2b3jects: sim.o2b3jects,
          p2_3stat: sim.p2_3stat,
        };
        pa.bossSeason.lastSnatchBattle = lastSnatch;
        const snatchLogEntry = {
          r2e3cord_id: recordId,
          r2e3sult: sim.resultCode,
          t2i3me: now,
          a2t3k_id: brief.id,
          a2t3k_server: 1,
          a2t3k_name: brief.name,
          a2t3k_rank: 1,
          a2t3k_level: clampInt(brief.level, 1, 32767),
          a2t3k_show: playerShow(ctx.player),
          a2t3k_officer: 0,
          a2t3k_score: clampInt(bp.score, 0, 32767),
          a2t3k_score_change: clampInt(snatchAmt, -32768, 32767),
          e2n3emy_id: enemyBrief.id,
          e2n3emy_server: 1,
          e2n3emy_name: enemyBrief.name,
          e2n3emy_rank: 1,
          e2n3emy_level: clampInt(enemyBrief.level, 1, 32767),
          e2n3emy_show: playerShow(enemyBrief.player || { id: enemyBrief.id, sex: enemyBrief.sex, level: enemyBrief.level }),
          d2e3f_officer: 0,
          d2e3f_score: clampInt(targetRecord.score, 0, 32767),
          d2e3f_score_change: clampInt(-snatchAmt, -32768, 32767),
        };
        pa.bossSeason.snatchLogs.unshift(snatchLogEntry);
        if (pa.bossSeason.snatchLogs.length > 30) pa.bossSeason.snatchLogs.length = 30;
        if (enemyBrief.player) {
          const defPa = ensurePlayerArmy(enemyBrief.player, ctx);
          defPa.bossSeason.score = targetRecord.score;
          defPa.bossSeason.snatchLogs.unshift(snatchLogEntry);
          if (defPa.bossSeason.snatchLogs.length > 30) defPa.bossSeason.snatchLogs.length = 30;
          ctx.store.savePlayer(enemyBrief.player);
          notifyPlayer(ctx, enemyBrief.id, 15388, {
            s2n3atch_list: defPa.bossSeason.snatchLogs.slice(0, 30),
            c2h3allenge_list: defPa.bossSeason.challengeLogs.slice(0, 30),
          });
        }
        persistBoth(ctx, acc);
        if (typeof ctx.send === "function") ctx.send(15387, fillReply(protocol, 15387, lastSnatch));
        if (win && guild) {
          const maxRank = Math.max(1, asInt(bossConst(ctx.config, "local_guild_rank", 50), 50));
          const rankList = guildBossScoreList(bs, socialDb).slice(0, maxRank);
          const mine = rankList.find((r) => toNum(r.g2u3ild_id) === toNum(guild.id));
          notifyGuild(ctx, guild.id, 15381, {
            r2a3nk: mine ? mine.r2a3nk : 0,
            g2u3ild_id: toNum(guild.id),
            n2a3me: mine ? mine.n2a3me : guild.name || "",
            l2e3ader_name: mine ? mine.l2e3ader_name : guild.leaderName || "",
            f2l3ag_id: mine ? mine.f2l3ag_id : Math.max(0, asInt(guild.flagId, 0)),
            s2c3ore: mine ? mine.s2c3ore : 0,
            r2a3nk_list: rankList,
          }, { excludePlayerId: brief.id });
        }
        return fillReply(protocol, 15385, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15386: Last boss battle result
    {
      id: 15386,
      status: "implemented",
      note: "查询最近一次军团战灵 Boss 战斗结果",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15386, {});
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15386, pa.bossSeason.lastBossBattle || {});
      },
    },

    // 15387: Last snatch battle result
    {
      id: 15387,
      status: "implemented",
      note: "查询最近一次军团战灵积分抢夺战斗结果",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15387, {});
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15387, pa.bossSeason.lastSnatchBattle || {});
      },
    },

    // 15388: Boss & snatch logs
    {
      id: 15388,
      status: "implemented",
      note: "查询军团战灵挑战与抢夺记录日志",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15388, { s2n3atch_list: [], c2h3allenge_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15388, {
          s2n3atch_list: pa.bossSeason.snatchLogs.slice(0, 30),
          c2h3allenge_list: pa.bossSeason.challengeLogs.slice(0, 30),
        });
      },
    },

    // 15389: Buy snatch count
    {
      id: 15389,
      status: "implemented",
      note: "购买军团战灵抢夺次数（按 g4u5ild_boss_cfg[1] snatch_pay_count/cost 扣费并限购）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15389, { r2e3s: 0, m2s3g: "no player" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const maxBuy = Math.max(1, asInt(bossConst(ctx.config, "snatch_pay_count", 1), 1));
        const costGold = Math.max(0, asInt(bossConst(ctx.config, "snatch_pay_cost", 50), 50));
        if (pa.bossSeason.snatchBuy >= maxBuy) {
          return fillReply(protocol, 15389, { r2e3s: 0, m2s3g: "今日购买次数已达上限" });
        }
        if (costGold > 0 && !spendItems(ctx, [{ id: 1, num: costGold }])) {
          return fillReply(protocol, 15389, { r2e3s: 0, m2s3g: "星钻不足" });
        }
        pa.bossSeason.snatchBuy += 1;
        savePlayer(ctx);
        return fillReply(protocol, 15389, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // ==================== Boss Tasks & New Boss Hurt Targets (5 IDs) ====================
    // 15394: Daily boss tasks progress
    {
      id: 15394,
      status: "implemented",
      note: "查询军团战灵每日任务进度（g4u5ild_boss_cfg[6], reset=1）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15394, { p2r3ogress_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15394, {
          p2r3ogress_list: buildBossTaskProgressList(ctx.config, pa, 1),
        });
      },
    },

    // 15395: Claim boss task reward
    {
      id: 15395,
      status: "implemented",
      note: "领取军团战灵任务奖励（校验 g4u5ild_boss_cfg[6] 进度与幂等发奖）",
      fn: (ctx) => {
        const taskId = clampInt(ctx.data?.i2d, 1, 32767);
        if (!ctx.player) return fillReply(protocol, 15395, { i2d: taskId, c2o3de: 0, m2s3g: "no player" });
        const row = bossCfg(ctx.config)?.[6]?.[String(taskId)] || null;
        if (!row) return fillReply(protocol, 15395, { i2d: taskId, c2o3de: 0, m2s3g: "任务不存在" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const resetType = asInt(row.r2e3set, 1);
        const claimed = resetType === 1 ? pa.bossSeason.claimedDailyTasks : pa.bossSeason.claimedStageTasks;
        if (claimed.includes(taskId)) {
          return fillReply(protocol, 15395, { i2d: taskId, c2o3de: 0, m2s3g: "已领取" });
        }
        const progress = bossTaskProgressForGroup(pa, asInt(row.g2r3oup, 0));
        if (progress < asInt(row.c2o3unt, 1)) {
          return fillReply(protocol, 15395, { i2d: taskId, c2o3de: 0, m2s3g: "任务未达成" });
        }
        const reward = parseGoodsStr(row.a2w3ard);
        if (reward.length) grantItems(ctx, reward);
        claimed.push(taskId);
        savePlayer(ctx);
        return fillReply(protocol, 15395, { i2d: taskId, c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15396: Stage cumulative boss tasks progress
    {
      id: 15396,
      status: "implemented",
      note: "查询军团战灵赛季累计任务进度（g4u5ild_boss_cfg[6], reset=2）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15396, { p2r3ogress_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15396, {
          p2r3ogress_list: buildBossTaskProgressList(ctx.config, pa, 2),
        });
      },
    },

    // 15397: New boss hurt targets list
    {
      id: 15397,
      status: "implemented",
      note: "查询新版军团战灵伤害档位目标（g4u5ild_boss_new_cfg[2]）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15397, { n2o3w_hurt: 0, t2a3rget_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { db } = loadArmyDb(ctx.store);
        const bs = ensureBossSeason(db, ctx);
        const openDay = clampInt(((asInt(bs.seasonId, 1) - 1) % 7) + 1, 1, 7);
        const nowHurt = Math.max(0, toNum(pa.bossSeason.maxHurt, 0));
        const rows = Object.values(bossNewCfg(ctx.config)?.[2] || {})
          .filter((r) => asInt(r?.m2i3n_day, 1) <= openDay && asInt(r?.m2a3x_day, 999999) >= openDay)
          .sort((a, b) => asInt(a.i2d, 0) - asInt(b.i2d, 0))
          .slice(0, 30);
        const claimed = new Set(pa.bossSeason.claimedHurtTargets);
        const list = rows.map((r) => {
          const id = clampInt(r.i2d, 1, 32767);
          const need = Math.max(0, toNum(r.m2i3n_hurt, 0));
          const state = claimed.has(id) ? 2 : nowHurt >= need ? 1 : 0;
          return {
            i2d: id,
            v2a3lue: clampInt(need, 0, 2147483647),
            s2t3ate: state,
            r2e3ward: toAwardArray(parseGoodsStr(r.a2w3ard)),
          };
        });
        return fillReply(protocol, 15397, {
          n2o3w_hurt: clampInt(nowHurt, 0, 2147483647),
          t2a3rget_list: list,
        });
      },
    },

    // 15398: Batch claim new boss hurt target rewards
    {
      id: 15398,
      status: "implemented",
      note: "批量领取新版军团战灵伤害档位奖励（去重、校验与幂等发奖）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15398, { i2d3s: [], c2o3de: 0, m2s3g: "no player" });
        const rawIds = Array.isArray(ctx.data?.i2d3s) ? ctx.data.i2d3s : [];
        const uniqueIds = [...new Set(rawIds.map((x) => asInt(x?.i2d ?? x, 0)).filter((n) => n > 0))];
        if (uniqueIds.length === 0) {
          return fillReply(protocol, 15398, { i2d3s: [], c2o3de: 0, m2s3g: "未选择目标" });
        }
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const tbl = bossNewCfg(ctx.config)?.[2] || {};
        const nowHurt = Math.max(0, toNum(pa.bossSeason.maxHurt, 0));
        const claimed = pa.bossSeason.claimedHurtTargets;
        const okIds = [];
        const rewards = [];
        for (const id of uniqueIds) {
          const row = tbl[String(id)] || null;
          if (!row) continue;
          if (claimed.includes(id)) continue;
          if (nowHurt < toNum(row.m2i3n_hurt, 0)) continue;
          rewards.push(...parseGoodsStr(row.a2w3ard));
          claimed.push(id);
          okIds.push({ i2d: id });
        }
        if (okIds.length === 0) {
          return fillReply(protocol, 15398, { i2d3s: [], c2o3de: 0, m2s3g: "没有可领取的目标" });
        }
        if (rewards.length) grantItems(ctx, rewards);
        savePlayer(ctx);
        return fillReply(protocol, 15398, { i2d3s: okIds, c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
}

export function runArmyDailyReset(tickCtx = {}) {
  const { store, config, hub, nowMs: ms = Date.now(), nowSec: sec = Math.floor(ms / 1000) } = tickCtx;
  if (!store) return { ok: false };
  const fakeCtx = { store, config, hub, now: ms, serverNow: sec };
  const { acc, db } = loadArmyDb(store);
  const day = todayKey(ms);
  for (const gid of Object.keys(db.guilds)) {
    ensureGuildArmy(db, gid, fakeCtx);
  }
  db.escort.day = day;
  db.escort.stage = 2;
  db.escort.guilds = {};
  db.escort.events = [];
  db.escort.lastTickSec = sec;
  db.gwarCity.day = day;
  db.gwarCity.points = {};
  db.gwarCity.players = {};
  db.gwarCity.atkLogs = [];
  db.gwarCity.defLogs = [];
  db.gwarCity.cities = {};
  db.bossSeason.day = day;
  saveGlobalDb(store, acc);
  const onlineIds = hub && typeof hub.onlinePlayerIds === "function" ? hub.onlinePlayerIds() : [];
  for (const pid of onlineIds) {
    const p = store.getPlayer?.(pid);
    if (!p) continue;
    ensurePlayerArmy(p, fakeCtx);
    store.savePlayer(p);
  }
  const shopId = pickBargainShopId(config, 0);
  notifyAll(hub, 13204, { shop_id: shopId });
  return { ok: true, day, shopId, onlineCount: onlineIds.length };
}

export function runArmyWeeklySettlement(tickCtx = {}) {
  const { store, config, hub, nowMs: ms = Date.now(), nowSec: sec = Math.floor(ms / 1000), weekKey: wkArg } = tickCtx;
  if (!store) return { ok: false };
  const fakeCtx = { store, config, hub, now: ms, serverNow: sec };
  const { acc, db } = loadArmyDb(store);
  const bs = db.bossSeason;
  const wk = wkArg || weekKey(ms);
  if (bs.lastSettledWeek === wk) {
    return { ok: true, skipped: true, week: wk };
  }
  const stage = clampInt(((asInt(bs.seasonId, 1) - 1) % 46) + 1, 1, 46);
  const socialDb = readSocialDb(store);
  const guildRanks = guildBossScoreList(bs, socialDb);
  const playerRanks = playerBossScoreList(bs, store, socialDb);
  const gRankRewards = Object.values(bossCfg(config)?.[4] || {}).filter((r) => asInt(r?.s2t3age, 1) === Math.min(4, stage));
  const pRankRewards = Object.values(bossCfg(config)?.[5] || {}).filter((r) => asInt(r?.s2t3age, 1) === Math.min(4, stage));

  let settledPlayers = 0;
  for (const pr of playerRanks) {
    const pid = toNum(pr.p2l3ayer_id);
    const p = pid > 0 ? store.getPlayer?.(pid) : null;
    if (!p) continue;
    const pRow = pRankRewards.find((r) => pr.r2a3nk >= asInt(r.r2a3nk_min, 1) && pr.r2a3nk <= asInt(r.r2a3nk_max, 999999));
    const gEntry = guildRanks.find((g) => toNum(g.g2u3ild_id) === toNum(pr.g2u3ild_id));
    const gRow = gEntry ? gRankRewards.find((r) => gEntry.r2a3nk >= asInt(r.r2a3nk_min, 1) && gEntry.r2a3nk <= asInt(r.r2a3nk_max, 999999)) : null;
    const awards = [
      ...parseGoodsStr(pRow?.a2w3ard),
      ...parseGoodsStr(gRow?.a2w3ard),
    ];
    if (awards.length > 0) {
      grantItems({ player: p, store, config }, awards);
      store.savePlayer(p);
      settledPlayers++;
    }
  }

  bs.lastSettlement = {
    week: bs.week || wk,
    settledAt: sec,
    seasonId: bs.seasonId,
    topGuilds: guildRanks.slice(0, 10),
    topPlayers: playerRanks.slice(0, 10),
    settledPlayers,
  };
  bs.lastSettledWeek = wk;
  bs.week = wk;
  bs.seasonId = Math.max(1, asInt(bs.seasonId, 1) + 1);
  bs.guilds = {};
  bs.players = {};
  for (const gid of Object.keys(db.guilds)) {
    ensureGuildArmy(db, gid, fakeCtx);
  }
  saveGlobalDb(store, acc);
  const onlineIds = hub && typeof hub.onlinePlayerIds === "function" ? hub.onlinePlayerIds() : [];
  for (const pid of onlineIds) {
    const p = store.getPlayer?.(pid);
    if (!p) continue;
    ensurePlayerArmy(p, fakeCtx);
    store.savePlayer(p);
  }
  notifyAll(hub, 15381, { r2a3nk: 0, g2u3ild_id: 0, n2a3me: "", l2e3ader_name: "", f2l3ag_id: 0, s2c3ore: 0, r2a3nk_list: [] });
  return { ok: true, week: wk, seasonId: bs.seasonId, settledPlayers };
}
