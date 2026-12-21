// Guild Escort (15420-15430), Hero Aid (15435-15444), and Guild City War (15652-15660, 15662-15664, 15674, 15677, 15679).
// Total: 36 protocol IDs.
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
  toNum,
  todayKey,
} from "./army-common.js";

function escortCfg(config) {
  return readConfig(config, "e4s5cort_cfg") || {};
}

function escortConst(config, id, fallback = 0) {
  const row = escortCfg(config)?.[1]?.[String(id)];
  return row && row.v2a3l !== undefined ? row.v2a3l : fallback;
}

function ensureEscortState(db, ctx) {
  const day = todayKey(nowMs(ctx));
  const e = db.escort;
  if (e.day !== day) {
    e.day = day;
    e.stage = 2; // ready/running so players can sign up and interact locally
    e.startSec = nowSec(ctx);
    e.lastTickSec = nowSec(ctx);
    e.guilds = {};
    e.events = [];
  }
  if (!e.stage) e.stage = 2;
  if (!asInt(e.lastTickSec, 0)) e.lastTickSec = nowSec(ctx);
  return e;
}

function advanceEscortProgress(e, config, ctx) {
  const now = nowSec(ctx);
  const last = Math.max(0, asInt(e.lastTickSec, now));
  const elapsed = Math.min(300, Math.max(0, now - last));
  if (elapsed <= 0) return;
  const maxDist = Math.max(1000, asInt(escortConst(config, 6, 13000), 13000));
  for (const eg of Object.values(e.guilds || {})) {
    if (!eg || typeof eg !== "object") continue;
    if (asInt(eg.distance, 0) >= maxDist) continue;
    if (asInt(eg.stunUntil, 0) > now) continue;
    const activeSec = Math.max(0, elapsed);
    const speed = Math.max(10, asInt(eg.velocity, 100));
    const delta = Math.floor((speed * activeSec) / 10);
    if (delta > 0 && eg.members && eg.members.length > 0) {
      eg.distance = Math.min(maxDist, asInt(eg.distance, 0) + delta);
      eg.useTime = Math.max(1, now - asInt(eg.startSec, now));
    }
  }
  e.lastTickSec = now;
}

function ensureEscortGuild(e, guild, ctx) {
  const key = String(toNum(guild.id));
  if (!e.guilds[key]) {
    e.guilds[key] = {
      guildId: toNum(guild.id),
      name: guild.name || `军团${guild.id}`,
      srvId: 1,
      velocity: 100,
      distance: 0,
      startSec: nowSec(ctx),
      useTime: 0,
      arrows: 0,
      horseFood: 0,
      shieldUntil: 0,
      stunUntil: 0,
      members: [],
      muster: [],
      robberDmg: 0,
      resultClaimed: [],
    };
  }
  const eg = e.guilds[key];
  eg.name = guild.name || eg.name;
  if (!Array.isArray(eg.members)) eg.members = [];
  if (!Array.isArray(eg.muster)) eg.muster = [];
  if (!Array.isArray(eg.resultClaimed)) eg.resultClaimed = [];
  return eg;
}

function escortRankings(e, config) {
  const maxDist = Math.max(1000, asInt(escortConst(config, 6, 13000), 13000));
  return Object.values(e.guilds)
    .sort((a, b) => asInt(b.distance, 0) - asInt(a.distance, 0) || asInt(a.useTime, 0) - asInt(b.useTime, 0) || a.guildId - b.guildId)
    .map((g, idx) => ({
      ...g,
      distance: Math.min(maxDist, Math.max(0, asInt(g.distance, 0))),
      rank: idx + 1,
    }));
}

function ensurePlayerEscortItems(pa, config) {
  const types = escortCfg(config)?.[4] || {};
  for (const k of Object.keys(types)) {
    const id = asInt(k, 0);
    if (id > 0 && pa.escort.items[k] === undefined) {
      pa.escort.items[k] = id <= 2 ? 10 : 3;
    }
  }
  if (Object.keys(pa.escort.items).length === 0) {
    pa.escort.items = { 1: 10, 2: 10, 3: 3, 4: 3 };
  }
  return Object.entries(pa.escort.items).map(([k, v]) => ({
    g2o3ods_type: asInt(k, 0),
    n2u3m: Math.max(0, asInt(v, 0)),
  }));
}

function aidCfg(config) {
  return readConfig(config, "guild_hero_aid_cfg") || {};
}

function findPlayerHero(player, heroId) {
  const list = Array.isArray(player?.state?.core?.heroes?.list) ? player.state.core.heroes.list : [];
  return list.find((h) => asInt(h?.i2d, 0) === heroId) || null;
}

function gwarCfg(config) {
  return readConfig(config, "guild_war_cfg") || {};
}

function parseRefreshPosSet(config) {
  const raw = gwarCfg(config)?.[1]?.refresh_pos?.v2a3l;
  if (typeof raw === "string") {
    const nums = raw.replace(/^\[|\]$/g, "").split(",").map((s) => asInt(s.trim(), 0)).filter((n) => n > 0);
    if (nums.length > 0) return new Set(nums);
  }
  return new Set([9, 10, 11, 12]);
}

function buildEscortTrackPayload(e, config, socialDb, now) {
  const robberCfg = escortCfg(config)?.[2] || {};
  const robbers = Object.values(robberCfg).map((r) => ({ rb_location: asInt(r.a2p3pear_distance, 1000) }));
  const ranked = escortRankings(e, config);
  return {
    s2t3age: e.stage,
    c2u3r_time: now,
    r2o3bber_list: robbers,
    e2s3cort_list: ranked.map((g) => {
      const liveGuild = socialDb?.guilds?.[String(g.guildId)];
      const st = [];
      if (asInt(g.shieldUntil, 0) > now) st.push({ s2t3atus: 4, e2n3d_var: g.shieldUntil });
      if (asInt(g.stunUntil, 0) > now) st.push({ s2t3atus: 3, e2n3d_var: g.stunUntil });
      return {
        i2d: g.guildId,
        n2a3me: liveGuild?.name || g.name,
        s2r3v_id: g.srvId,
        r2a3nk: g.rank,
        v2e3locity: g.velocity,
        d2i3stance: g.distance,
        u2s3e_time: Math.max(0, now - asInt(g.startSec, now)),
        a2r3row: g.arrows,
        h2o3rse_food: g.horseFood,
        m2e3mber_num: clampInt(g.members.length, 0, 127),
        s2t3atus_list: st,
      };
    }),
  };
}

function buildBattlefieldPlayersPayload(gc, config, now) {
  const initHp = Math.max(1, asInt(gwarCfg(config)?.[1]?.init_hp?.v2a3l, 10));
  return {
    l2i3st: Object.values(gc.players).map((p) => {
      if (asInt(p.hp, 0) <= 0 && asInt(p.reviveUntil, 0) > 0 && now >= asInt(p.reviveUntil, 0)) {
        p.hp = initHp;
        p.reviveUntil = 0;
      }
      const remainCd = Math.max(0, asInt(p.cdUntil, 0) > 0 ? asInt(p.cdUntil, 0) - now : asInt(p.cd, 0));
      return {
        i2d: toNum(p.id),
        n2a3me: p.name || `玩家${toNum(p.id)}`,
        s2r3v_id: clampInt(p.srvId, 1, 32767),
        f2c: toNum(p.fc),
        s2h3ow: playerShow({ id: p.id, level: p.level }),
        g2u3ild_id: toNum(p.guildId),
        g2u3ild_name: p.guildName || "",
        h2p: clampInt(p.hp, 0, 127),
        c2d: remainCd,
        i2n3it_pos: clampInt(p.initPos, 0, 127),
        p2o3s: clampInt(p.pos, 0, 127),
        x: clampInt(p.x, -32768, 32767),
        y: clampInt(p.y, -32768, 32767),
        s2t3art_sec: Math.max(0, asInt(p.startSec, 0)),
        t2a3r_pos: clampInt(p.tarPos, 0, 127),
        s2t3atus: clampInt(p.status, 0, 127),
      };
    }),
  };
}

function buildAidPanelPayload(owner, ga) {
  const pa = ensurePlayerArmy(owner, {});
  const brief = safePlayerBrief(owner);
  const likes = Math.max(0, asInt(ga.aid.likes[String(brief.id)], 0));
  const applyList = ga.aid.requests.filter((r) => toNum(r.ownerId) === brief.id).map((r) => ({
    p_id: toNum(r.borrowerId),
    pos: clampInt(r.pos, 1, 127),
    p_name: r.borrowerName || "",
    guild_post: clampInt(r.borrowerPost, 0, 127),
    hero_id: asInt(r.heroId, 0),
    hero_bid: asInt(r.heroBid, 0),
    star: clampInt(r.star, 0, 32767),
    level: clampInt(r.level, 1, 32767),
    stage: clampInt(r.stage, 0, 32767),
    link_weapon: 0,
    color: clampInt(r.color, 0, 255),
    career: clampInt(r.career, 0, 255),
    realm: clampInt(r.realm, 0, 255),
    fashion_id: 0,
    fc: clampInt(r.fc, 0, 2147483647),
    p_type: clampInt(r.pType, 1, 127),
    times: clampInt(r.times, 0, 127),
    status: clampInt(r.status, 0, 127),
    sec: asInt(r.sec, 0),
  }));
  return { aid_list: pa.aid.slots, likes, apply_list: applyList };
}

function ensureGwarCityState(db, ctx) {
  const day = todayKey(nowMs(ctx));
  const gc = db.gwarCity;
  const pointsCfg = gwarCfg(ctx.config)?.[3] || {};
  const citiesCfg = gwarCfg(ctx.config)?.[2] || {};
  const specialSet = parseRefreshPosSet(ctx.config);
  const specialStart = Math.max(10, asInt(gwarCfg(ctx.config)?.[1]?.special_start_time?.v2a3l, 180));
  if (gc.day !== day) {
    gc.day = day;
    gc.points = {};
    gc.players = {};
    gc.atkLogs = [];
    gc.defLogs = [];
    gc.cities = {};
  }
  for (const [k, row] of Object.entries(pointsCfg)) {
    const pos = asInt(row?.i2d ?? k, 0);
    if (pos <= 0) continue;
    if (!gc.points[String(pos)]) {
      gc.points[String(pos)] = {
        pos,
        guildId: 0,
        endSec: 0,
        protectSec: 0,
        special: specialSet.has(pos) ? 1 : 0,
        specialSec: nowSec(ctx) + specialStart,
      };
    }
  }
  for (const [k, row] of Object.entries(citiesCfg)) {
    const cid = asInt(row?.i2d ?? k, 0);
    if (cid > 0 && !gc.cities[String(cid)]) {
      gc.cities[String(cid)] = { cityId: cid, guilds: {} };
    }
  }
  return gc;
}

function ensureGwarPlayer(gc, player, guild, ctx) {
  const brief = safePlayerBrief(player);
  const key = String(brief.id);
  const initHp = Math.max(1, asInt(gwarCfg(ctx.config)?.[1]?.init_hp?.v2a3l, 10));
  if (!gc.players[key]) {
    const spawnCoord = gwarPointCoord(ctx.config, 101);
    gc.players[key] = {
      id: brief.id,
      name: brief.name,
      srvId: 1,
      fc: brief.fc,
      level: brief.level,
      guildId: guild ? toNum(guild.id) : 0,
      guildName: guild ? guild.name || "" : "",
      hp: initHp,
      cd: 0,
      reviveUntil: 0,
      initPos: 101,
      pos: 101,
      x: spawnCoord.x,
      y: spawnCoord.y,
      startSec: 0,
      tarPos: 101,
      status: 0,
      score: 0,
    };
  }
  const gp = gc.players[key];
  gp.name = brief.name;
  gp.fc = brief.fc;
  gp.level = brief.level;
  if (guild) {
    gp.guildId = toNum(guild.id);
    gp.guildName = guild.name || gp.guildName;
  }
  return gp;
}

function gwarPointCoord(config, pos) {
  const tbl = gwarCfg(config);
  const row = tbl?.[3]?.[String(pos)] || tbl?.[4]?.[String(pos)];
  const raw = row?.client_pos || "0,0";
  const [x, y] = String(raw).split(",").map((s) => asInt(s.trim(), 0));
  return { x: clampInt(x, -32768, 32767), y: clampInt(y, -32768, 32767) };
}

export function tickEscortProgress(tickCtx = {}) {
  const { store, config, hub, nowMs: ms = Date.now(), nowSec: sec = Math.floor(ms / 1000) } = tickCtx;
  if (!store || !hub || typeof hub.onlineCount !== "function" || hub.onlineCount() <= 0) return 0;
  const fakeCtx = { store, config, hub, now: ms, serverNow: sec };
  const { acc, db } = loadArmyDb(store);
  const e = ensureEscortState(db, fakeCtx);
  const activeGuilds = Object.values(e.guilds || {}).filter((g) => g && Array.isArray(g.members) && g.members.length > 0);
  if (activeGuilds.length === 0) return 0;
  const before = activeGuilds.map((g) => asInt(g.distance, 0)).join(",");
  advanceEscortProgress(e, config, fakeCtx);
  const after = activeGuilds.map((g) => asInt(g.distance, 0)).join(",");
  if (before === after) return 0;
  saveGlobalDb(store, acc);
  const socialDb = readSocialDb(store);
  return notifyAll(hub, 15422, buildEscortTrackPayload(e, config, socialDb, sec));
}

function gwarTaskRows(config) {
  const tbl = gwarCfg(config)?.[7] || {};
  const out = [];
  for (const group of Object.values(tbl)) {
    if (!group || typeof group !== "object") continue;
    for (const row of Object.values(group)) {
      if (row && row.t2a3sk_id !== undefined) out.push(row);
    }
  }
  return out;
}

function registerGuildInCity(gc, guild, scoreDelta = 0) {
  if (!guild) return;
  const gidStr = String(toNum(guild.id));
  const c1 = gc.cities["1"] || (gc.cities["1"] = { cityId: 1, guilds: {} });
  if (!c1.guilds[gidStr]) {
    c1.guilds[gidStr] = {
      guildId: toNum(guild.id),
      guildName: guild.name || `军团${guild.id}`,
      flag: clampInt(guild.flagId, 0, 127),
      srvId: 1,
      score: 0,
    };
  }
  c1.guilds[gidStr].guildName = guild.name || c1.guilds[gidStr].guildName;
  c1.guilds[gidStr].score = Math.max(0, asInt(c1.guilds[gidStr].score, 0) + scoreDelta);
}

export function buildArmyEventHandlers(protocol) {
  return [
    // ==================== Guild Escort (15420-15430) ====================
    // 15420: Escort status
    {
      id: 15420,
      status: "implemented",
      note: "读取军团押镖活动阶段、报名状态与持有道具",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15420, {});
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const items = ensurePlayerEscortItems(pa, ctx.config);
        const brief = safePlayerBrief(ctx.player);
        const eg = guild ? ensureEscortGuild(e, guild, ctx) : null;
        const isSign = eg && eg.members.some((m) => toNum(m.playerId) === brief.id) ? 1 : 0;
        persistBoth(ctx, acc);
        return fillReply(protocol, 15420, {
          s2t3age: e.stage,
          t2i3me: nowSec(ctx) + 3600,
          i2t3em_had: items,
          i2s_s3ign: isSign,
          l2m3sj: eg ? eg.startSec : 0,
          i2s3_kf: 0,
        });
      },
    },

    // 15421: Escort own guild caravan info
    {
      id: 15421,
      status: "implemented",
      note: "读取本军团押镖马车速度、集结值、总战力及参战成员",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15421, {});
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15421, { g2u3ild_id: 0, n2a3me: "", s2r3v_id: 1, m2e3mber_list: [] });
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        const allFc = eg.members.reduce((sum, m) => sum + toNum(m.fc, 0), 0);
        persistBoth(ctx, acc);
        return fillReply(protocol, 15421, {
          g2u3ild_id: toNum(guild.id),
          n2a3me: eg.name,
          s2r3v_id: eg.srvId,
          v2e3locity: eg.velocity,
          m2u3ster: eg.muster.length,
          a2l3l_fc: allFc,
          m2e3mber_list: eg.members.map((m) => ({
            p2l3ayer_id: toNum(m.playerId),
            p2l3ayer_name: m.name || "",
            l2e3v: clampInt(m.level, 1, 32767),
            o2f3ficer_id: m.post >= 100 ? 1 : 0,
            s2h3ow: playerShow({ id: m.playerId, level: m.level }, "int8", "string"),
          })),
        });
      },
    },

    // 15422: Escort live track / match info
    {
      id: 15422,
      status: "implemented",
      note: "单服押镖赛道实时快照（按时间推进马车距离、读取 e4s5cort_cfg[2] 盗贼距离与状态效果）",
      fn: (ctx) => {
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (guild) ensureEscortGuild(e, guild, ctx);
        advanceEscortProgress(e, ctx.config, ctx);
        const robberCfg = escortCfg(ctx.config)?.[2] || {};
        const robbers = Object.values(robberCfg).map((r) => ({ rb_location: asInt(r.a2p3pear_distance, 1000) }));
        const ranked = escortRankings(e, ctx.config);
        const now = nowSec(ctx);
        persistBoth(ctx, acc);
        return fillReply(protocol, 15422, {
          s2t3age: e.stage,
          c2u3r_time: now,
          r2o3bber_list: robbers,
          e2s3cort_list: ranked.map((g) => {
            const liveGuild = socialDb?.guilds?.[String(g.guildId)];
            const st = [];
            if (asInt(g.shieldUntil, 0) > now) st.push({ s2t3atus: 4, e2n3d_var: g.shieldUntil });
            if (asInt(g.stunUntil, 0) > now) st.push({ s2t3atus: 3, e2n3d_var: g.stunUntil });
            return {
              i2d: g.guildId,
              n2a3me: liveGuild?.name || g.name,
              s2r3v_id: g.srvId,
              r2a3nk: g.rank,
              v2e3locity: g.velocity,
              d2i3stance: g.distance,
              u2s3e_time: Math.max(0, now - asInt(g.startSec, now)),
              a2r3row: g.arrows,
              h2o3rse_food: g.horseFood,
              m2e3mber_num: clampInt(g.members.length, 0, 127),
              s2t3atus_list: st,
            };
          }),
        });
      },
    },

    // 15423: Escort ranking
    {
      id: 15423,
      status: "implemented",
      note: "读取军团押镖排行与本军团排名",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const ranked = escortRankings(e, ctx.config);
        const mine = guild ? ranked.find((g) => g.guildId === toNum(guild.id)) : null;
        return fillReply(protocol, 15423, {
          e2s3cort_list: ranked.map((g) => ({
            i2d: g.guildId,
            n2a3me: g.name,
            s2r3v_id: g.srvId,
            r2a3nk: g.rank,
            d2i3stance: g.distance,
            u2s3e_time: g.useTime,
            j2o3in_num: clampInt(g.members.length, 0, 255),
          })),
          m2y3_id: mine ? mine.guildId : 0,
          m2y3_guild_name: mine ? mine.name : "",
          m2y3_srv_id: mine ? mine.srvId : 1,
          m2y3_rank: mine ? mine.rank : 0,
          m2y3_distance: mine ? mine.distance : 0,
          m2y3_use_time: mine ? mine.useTime : 0,
          m2y3_join_num: mine ? clampInt(mine.members.length, 0, 255) : 0,
        });
      },
    },

    // 15424: Escort sign up
    {
      id: 15424,
      status: "implemented",
      note: "报名加入本军团押镖（幂等）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15424, { c2o3de: 0, m2s3g: "no player" });
        const { guild, member } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15424, { c2o3de: 0, m2s3g: "未加入公会" });
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        const brief = safePlayerBrief(ctx.player);
        if (eg.members.some((m) => toNum(m.playerId) === brief.id)) {
          return fillReply(protocol, 15424, { c2o3de: 0, m2s3g: "已报名" });
        }
        eg.members.push({
          playerId: brief.id,
          name: brief.name,
          level: brief.level,
          fc: brief.fc,
          post: clampInt(member?.post, 0, 255),
        });
        eg.velocity = Math.min(300, 100 + eg.members.length * 5);
        bumpSalaryTask(ensurePlayerArmy(ctx.player, ctx), 6, 1);
        persistBoth(ctx, acc);
        notifyGuild(ctx, guild.id, 15421, {
          g2u3ild_id: toNum(guild.id),
          n2a3me: eg.name,
          s2r3v_id: eg.srvId,
          v2e3locity: eg.velocity,
          m2u3ster: eg.muster.length,
          a2l3l_fc: eg.members.reduce((sum, m) => sum + toNum(m.fc, 0), 0),
          m2e3mber_list: eg.members.map((m) => ({
            p2l3ayer_id: toNum(m.playerId),
            p2l3ayer_name: m.name || "",
            l2e3v: clampInt(m.level, 1, 32767),
            o2f3ficer_id: m.post >= 100 ? 1 : 0,
            s2h3ow: playerShow({ id: m.playerId, level: m.level }, "int8", "string"),
          })),
        }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15424, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15425: Escort muster / rally join
    {
      id: 15425,
      status: "implemented",
      note: "加入押镖集结并发放集结激励",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15425, { c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15425, { c2o3de: 0, m2s3g: "未加入公会" });
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        const brief = safePlayerBrief(ctx.player);
        if (eg.muster.some((m) => toNum(m.playerId) === brief.id)) {
          return fillReply(protocol, 15425, { c2o3de: 0, m2s3g: "已参与集结" });
        }
        const cost = parseGoodsStr(escortConst(ctx.config, 1, "{1,50}"));
        if (cost.length && !spendItems(ctx, cost)) {
          return fillReply(protocol, 15425, { c2o3de: 0, m2s3g: "货币不足" });
        }
        const award = parseGoodsStr(escortConst(ctx.config, 2, "{10,1000}"));
        if (award.length) grantItems(ctx, award);
        eg.muster.push({ playerId: brief.id, name: brief.name });
        eg.velocity += 2;
        persistBoth(ctx, acc);
        notifyGuild(ctx, guild.id, 15426, {
          g2u3ild_id: eg.guildId,
          n2a3me: eg.name,
          s2r3v_id: eg.srvId,
          m2e3mber_list: eg.muster.map((m) => ({ p2l3ayer_id: toNum(m.playerId), p2l3ayer_name: m.name || "" })),
        }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15425, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15426: Escort muster list
    {
      id: 15426,
      status: "implemented",
      note: "查询本军团押镖集结成员名单",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15426, {});
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15426, { g2u3ild_id: 0, n2a3me: "", s2r3v_id: 1, m2e3mber_list: [] });
        const { db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        return fillReply(protocol, 15426, {
          g2u3ild_id: eg.guildId,
          n2a3me: eg.name,
          s2r3v_id: eg.srvId,
          m2e3mber_list: eg.muster.map((m) => ({ p2l3ayer_id: toNum(m.playerId), p2l3ayer_name: m.name || "" })),
        });
      },
    },

    // 15427: Use escort item (1=arrow, 2=horse food, 3=rock, 4=shield)
    {
      id: 15427,
      status: "implemented",
      note: "使用押镖道具（真实扣持有数量、更新速度/距离/护盾/事件）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15427, { c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15427, { c2o3de: 0, m2s3g: "未加入公会" });
        const type = asInt(ctx.data?.g2o3ods_type, 0);
        const rawNum = asInt(ctx.data?.n2u3m, 1);
        if (type < 1 || type > 4) return fillReply(protocol, 15427, { c2o3de: 0, m2s3g: "道具类型无效" });
        if (rawNum <= 0) return fillReply(protocol, 15427, { c2o3de: 0, m2s3g: "数量无效" });
        const num = rawNum;
        const tarId = toNum(ctx.data?.t2a3r_id) || toNum(guild.id);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        ensurePlayerEscortItems(pa, ctx.config);
        const have = asInt(pa.escort.items[String(type)], 0);
        if (have < num) return fillReply(protocol, 15427, { c2o3de: 0, m2s3g: "道具不足" });
        pa.escort.items[String(type)] = have - num;
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const myG = ensureEscortGuild(e, guild, ctx);
        const tarG = e.guilds[String(tarId)] || myG;
        const now = nowSec(ctx);
        const maxDist = Math.max(1000, asInt(escortConst(ctx.config, 6, 13000), 13000));
        if (type === 2) {
          myG.horseFood += num;
          myG.velocity += num;
          myG.distance = Math.min(maxDist, myG.distance + 500 * num);
          myG.useTime = Math.max(1, now - asInt(myG.startSec, now));
        } else if (type === 4) {
          myG.shieldUntil = Math.max(now, asInt(myG.shieldUntil, 0)) + 10 * num;
        } else if (type === 1 && asInt(tarG.shieldUntil, 0) <= now) {
          tarG.arrows += num;
        } else if (type === 3 && asInt(tarG.shieldUntil, 0) <= now) {
          tarG.stunUntil = Math.max(now, asInt(tarG.stunUntil, 0)) + 10 * num;
        }
        e.events.unshift({
          e2v3ent_id: clampInt(e.nextEventId++, 1, 32767),
          e2v3ent_type: clampInt(type, 1, 127),
          f2r3om_id: toNum(guild.id),
          t2o3_id: tarG.guildId,
          s2t3art_var: now,
          e2n3d_var: now + 10,
          a2r3gv: num,
        });
        if (e.events.length > 50) e.events.length = 50;
        persistBoth(ctx, acc);
        const evPayload = { e2v3ent_list: e.events.slice(0, 30) };
        const brief = safePlayerBrief(ctx.player);
        notifyGuild(ctx, guild.id, 15429, evPayload, { excludePlayerId: brief.id });
        if (tarG.guildId !== toNum(guild.id)) notifyGuild(ctx, tarG.guildId, 15429, evPayload);
        notifyAll(ctx, 15422, buildEscortTrackPayload(e, ctx.config, readSocialDb(ctx.store), now), { excludePlayerId: brief.id });
        return fillReply(protocol, 15427, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15428: Attack escort robber
    {
      id: 15428,
      status: "implemented",
      note: "攻击押镖盗贼并累计个人与军团伤害",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15428, { c2o3de: 0, m2s3g: "no player", d2m3g: 0, d2m3g_all: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15428, { c2o3de: 0, m2s3g: "未加入公会", d2m3g: 0, d2m3g_all: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        const brief = safePlayerBrief(ctx.player);
        const now = nowSec(ctx);
        if (now - asInt(pa.escort.lastAtkSec, 0) < 3) {
          return fillReply(protocol, 15428, { c2o3de: 0, m2s3g: "操作过快", d2m3g: 0, d2m3g_all: eg.robberDmg });
        }
        pa.escort.lastAtkSec = now;
        const dmg = Math.max(1000, Math.floor(brief.fc * 1.5));
        pa.escort.dmg = toNum(pa.escort.dmg) + dmg;
        eg.robberDmg = toNum(eg.robberDmg) + dmg;
        const maxDist = Math.max(1000, asInt(escortConst(ctx.config, 6, 13000), 13000));
        eg.distance = Math.min(maxDist, eg.distance + 300);
        persistBoth(ctx, acc);
        notifyGuild(ctx, guild.id, 15422, buildEscortTrackPayload(e, ctx.config, readSocialDb(ctx.store), nowSec(ctx)), { excludePlayerId: brief.id });
        return fillReply(protocol, 15428, { c2o3de: 1, m2s3g: "ok", d2m3g: dmg, d2m3g_all: eg.robberDmg });
      },
    },

    // 15429: Escort events feed
    {
      id: 15429,
      status: "implemented",
      note: "返回本服持久化押镖道具与交互事件列表",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        return fillReply(protocol, 15429, { e2v3ent_list: e.events.slice(0, 30) });
      },
    },

    // 15430: Escort result & ranking reward claim
    {
      id: 15430,
      status: "implemented",
      note: "结算押镖结果并按排名档位幂等发放奖励",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15430, {});
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const items = ensurePlayerEscortItems(pa, ctx.config).map((it) => ({
          g2o3ods_bid: it.g2o3ods_type,
          n2u3m: it.n2u3m,
        }));
        if (!guild) {
          return fillReply(protocol, 15430, { status: 0, g2u3ild_name: "", r2a3nk: 0, d2i3stance: 0, u2s3e_time: 0, i2t3em_had: items });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const e = ensureEscortState(db, ctx);
        const eg = ensureEscortGuild(e, guild, ctx);
        const ranked = escortRankings(e, ctx.config);
        const mine = ranked.find((g) => g.guildId === eg.guildId) || { rank: 1, distance: eg.distance, useTime: eg.useTime };
        const brief = safePlayerBrief(ctx.player);
        if (!eg.resultClaimed.includes(brief.id) && eg.distance > 0) {
          const rankCfg = escortCfg(ctx.config)?.[5] || {};
          const row = Object.values(rankCfg).find((r) => mine.rank >= asInt(r.r2a3nk_min, 1) && mine.rank <= asInt(r.r2a3nk_max, 999));
          const award = parseGoodsStr(row?.a2w3ard || "{10,1000}");
          if (award.length) grantItems(ctx, award);
          eg.resultClaimed.push(brief.id);
        }
        persistBoth(ctx, acc);
        return fillReply(protocol, 15430, {
          status: 1,
          g2u3ild_name: eg.name,
          r2a3nk: mine.rank,
          d2i3stance: mine.distance,
          u2s3e_time: mine.useTime,
          i2t3em_had: items,
        });
      },
    },

    // ==================== Guild Hero Aid (15435-15444) ====================
    // 15435: Aid main panel
    {
      id: 15435,
      status: "implemented",
      note: "读取我的支援英雄槽位、获赞数与收到的借用申请",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15435, { aid_list: [], likes: 0, apply_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) {
          return fillReply(protocol, 15435, {
            aid_list: pa.aid.slots,
            likes: 0,
            apply_list: [],
          });
        }
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const brief = safePlayerBrief(ctx.player);
        const likes = Math.max(0, asInt(ga.aid.likes[String(brief.id)], 0));
        const applyList = ga.aid.requests.filter((r) => toNum(r.ownerId) === brief.id).map((r) => ({
          p_id: toNum(r.borrowerId),
          pos: clampInt(r.pos, 1, 127),
          p_name: r.borrowerName || "",
          guild_post: clampInt(r.borrowerPost, 0, 127),
          hero_id: asInt(r.heroId, 0),
          hero_bid: asInt(r.heroBid, 0),
          star: clampInt(r.star, 0, 32767),
          level: clampInt(r.level, 1, 32767),
          stage: clampInt(r.stage, 0, 32767),
          link_weapon: 0,
          color: clampInt(r.color, 0, 255),
          career: clampInt(r.career, 0, 255),
          realm: clampInt(r.realm, 0, 255),
          fashion_id: 0,
          fc: clampInt(r.fc, 0, 2147483647),
          p_type: clampInt(r.pType, 1, 127),
          times: clampInt(r.times, 0, 127),
          status: clampInt(r.status, 0, 127),
          sec: asInt(r.sec, 0),
        }));
        return fillReply(protocol, 15435, { aid_list: pa.aid.slots, likes, apply_list: applyList });
      },
    },

    // 15436: Approve / reject aid request
    {
      id: 15436,
      status: "implemented",
      note: "处理公会成员的支援英雄借用申请",
      fn: (ctx) => {
        const pid = toNum(ctx.data?.p_id);
        const pos = clampInt(ctx.data?.pos, 1, 127);
        const pType = clampInt(ctx.data?.p_type, 1, 127);
        const status = clampInt(ctx.data?.status, 0, 127);
        if (!ctx.player) return fillReply(protocol, 15436, { p_id: pid, status, pos, times: 0, c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15436, { p_id: pid, status, pos, times: 0, c2o3de: 0, m2s3g: "未加入公会" });
        const brief = safePlayerBrief(ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        if (status !== 1 && status !== 2) {
          return fillReply(protocol, 15436, { p_id: pid, status, pos, times: 0, c2o3de: 0, m2s3g: "状态参数无效" });
        }
        const req = ga.aid.requests.find((r) => toNum(r.ownerId) === brief.id && toNum(r.borrowerId) === pid && asInt(r.pos, 0) === pos && asInt(r.pType, 0) === pType);
        if (!req) return fillReply(protocol, 15436, { p_id: pid, status, pos, times: 0, c2o3de: 0, m2s3g: "申请不存在" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const slot = pa.aid.slots.find((s) => asInt(s.pos, 0) === pos);
        if (asInt(req.status, 0) === status) {
          return fillReply(protocol, 15436, { p_id: pid, status: req.status, pos, times: slot ? slot.times : asInt(req.times, 0), c2o3de: 0, m2s3g: "已处理" });
        }
        const prevStatus = asInt(req.status, 0);
        const aidTimesLimit = Math.max(1, asInt(aidCfg(ctx.config)?.[1]?.aid_times?.v2a3l, 2));
        if (slot && status === 1 && prevStatus !== 1 && asInt(slot.times, 0) >= aidTimesLimit) {
          return fillReply(protocol, 15436, { p_id: pid, status: prevStatus, pos, times: slot.times, c2o3de: 0, m2s3g: "今日支援次数已达上限" });
        }
        req.status = status;
        if (slot && status === 1 && prevStatus !== 1) {
          slot.times = asInt(slot.times, 0) + 1;
          req.times = slot.times;
          pa.aid.logs.unshift({
            p_id: pid,
            p_name: req.borrowerName || "",
            guild_post: clampInt(req.borrowerPost, 0, 127),
            hero_bid: asInt(req.heroBid, 0),
            p_type: pType,
            sec: nowSec(ctx),
            pos,
          });
          if (pa.aid.logs.length > 50) pa.aid.logs.length = 50;
        }
        persistBoth(ctx, acc);
        const out = fillReply(protocol, 15436, { p_id: pid, status: req.status, pos, times: slot ? slot.times : 0, c2o3de: 1, m2s3g: "ok" });
        notifyPlayer(ctx, pid, 15436, out);
        return out;
      },
    },

    // 15437: Set dispatched aid heroes
    {
      id: 15437,
      status: "implemented",
      note: "设置本人的支援英雄阵容（校验真实拥有英雄）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15437, { c2o3de: 0, m2s3g: "no player" });
        const raw = Array.isArray(ctx.data?.aid_list) ? ctx.data.aid_list : [];
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const now = nowSec(ctx);
        const maxSlots = Math.max(3, Object.keys(aidCfg(ctx.config)?.[3] || {}).length || 5);
        const seenPos = new Set();
        const nextSlots = [];
        for (const item of raw) {
          const heroId = asInt(item?.hero_id, 0);
          const pos = clampInt(item?.pos, 1, maxSlots);
          if (heroId <= 0 || seenPos.has(pos)) continue;
          if (!findPlayerHero(ctx.player, heroId)) {
            return fillReply(protocol, 15437, { c2o3de: 0, m2s3g: `英雄${heroId}不存在` });
          }
          seenPos.add(pos);
          const prev = (pa.aid.slots || []).find((s) => asInt(s.hero_id, 0) === heroId);
          nextSlots.push({ hero_id: heroId, pos, times: asInt(prev?.times, 0), sec: now });
        }
        pa.aid.slots = nextSlots;
        savePlayer(ctx);
        return fillReply(protocol, 15437, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15438: Query guild aid pool for gameplay p_type
    {
      id: 15438,
      status: "implemented",
      note: "查询指定玩法下公会成员可借用的支援英雄列表",
      fn: (ctx) => {
        const pType = clampInt(ctx.data?.p_type, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15438, { p_type: pType });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15438, { apply_list: [], p_type: pType });
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const brief = safePlayerBrief(ctx.player);
        const members = readGuildMembers(ctx.store, guild, socialDb);
        const pool = [];
        for (const mem of members) {
          if (!mem.player) continue;
          const mPa = ensurePlayerArmy(mem.player, ctx);
          for (const slot of mPa.aid.slots || []) {
            const hero = findPlayerHero(mem.player, asInt(slot.hero_id, 0));
            if (!hero) continue;
            const req = ga.aid.requests.find(
              (r) => toNum(r.ownerId) === mem.playerId && toNum(r.borrowerId) === brief.id && asInt(r.pos, 0) === asInt(slot.pos, 0) && asInt(r.pType, 0) === pType,
            );
            pool.push({
              p_id: mem.playerId,
              pos: clampInt(slot.pos, 1, 127),
              p_name: mem.name,
              guild_post: clampInt(mem.post, 0, 127),
              hero_id: asInt(hero.i2d, 0),
              hero_bid: asInt(hero.b2a3se_id, 0),
              star: clampInt(hero.s2t3ar, 0, 32767),
              level: clampInt(hero.l2e3vel, 1, 32767),
              stage: clampInt(hero.s2t3age, 0, 32767),
              link_weapon: 0,
              color: clampInt(hero.c2o3lor, 0, 255),
              career: clampInt(hero.c2a3reer, 0, 255),
              realm: clampInt(hero.r2e3alm, 0, 255),
              fashion_id: 0,
              fc: toNum(hero.f2c) || 1000,
              status: req ? clampInt(req.status, 0, 127) : 0,
            });
          }
        }
        const activeReq = ga.aid.requests.find((r) => toNum(r.borrowerId) === brief.id && asInt(r.pType, 0) === pType && asInt(r.status, 0) === 1);
        return fillReply(protocol, 15438, {
          apply_list: pool,
          times: clampInt(pa.aid.helpTimes, 0, 127),
          p_id: activeReq ? toNum(activeReq.ownerId) : 0,
          pos: activeReq ? clampInt(activeReq.pos, 0, 127) : 0,
          use_times: clampInt(pa.aid.usedByType[String(pType)] || 0, 0, 127),
          likes_status: clampInt(pa.aid.likesStatus, 0, 127),
          p_type: pType,
        });
      },
    },

    // 15439: Apply to borrow guildmate's aid hero
    {
      id: 15439,
      status: "implemented",
      note: "向公会成员发起支援英雄借用申请（支持自动同意名单）",
      fn: (ctx) => {
        const pType = clampInt(ctx.data?.p_type, 1, 127);
        const ownerId = toNum(ctx.data?.p_id);
        const pos = clampInt(ctx.data?.pos, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "no player" });
        const { guild, member } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "未加入公会" });
        const brief = safePlayerBrief(ctx.player);
        if (ownerId <= 0 || ownerId === brief.id) {
          return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "不可向自己借用" });
        }
        const ownerInGuild = Array.isArray(guild.members) && guild.members.some((m) => m && toNum(m.playerId) === ownerId);
        if (!ownerInGuild) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "目标不在本公会" });
        const owner = ctx.store?.getPlayer?.(ownerId);
        if (!owner) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "目标玩家不存在" });
        const oPa = ensurePlayerArmy(owner, ctx);
        const slot = oPa.aid.slots.find((s) => asInt(s.pos, 0) === pos);
        const hero = slot ? findPlayerHero(owner, asInt(slot.hero_id, 0)) : null;
        if (!slot || !hero) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "支援英雄不存在" });
        const maxApply = Math.max(1, asInt(aidCfg(ctx.config)?.[1]?.aid_apply_times?.v2a3l, 3));
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const existing = ga.aid.requests.find((r) => toNum(r.ownerId) === ownerId && toNum(r.borrowerId) === brief.id && asInt(r.pos, 0) === pos && asInt(r.pType, 0) === pType);
        if (existing) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, status: existing.status, c2o3de: 0, m2s3g: "已申请" });
        const myReqs = ga.aid.requests.filter((r) => toNum(r.borrowerId) === brief.id);
        if (myReqs.length >= maxApply) return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "申请次数已达上限" });
        const ownerAuto = ga.aid.autoList[String(ownerId)] || {};
        const autoApprove = asInt(ownerAuto[String(brief.id)], 0) === 1;
        const req = {
          ownerId,
          borrowerId: brief.id,
          borrowerName: brief.name,
          borrowerPost: clampInt(member?.post, 0, 127),
          pos,
          pType,
          heroId: asInt(hero.i2d, 0),
          heroBid: asInt(hero.b2a3se_id, 0),
          star: asInt(hero.s2t3ar, 1),
          level: asInt(hero.l2e3vel, 1),
          stage: asInt(hero.s2t3age, 0),
          color: asInt(hero.c2o3lor, 3),
          career: asInt(hero.c2a3reer, 1),
          realm: asInt(hero.r2e3alm, 1),
          fc: toNum(hero.f2c) || 1000,
          times: asInt(slot.times, 0),
          status: autoApprove ? 1 : 0,
          sec: nowSec(ctx),
        };
        ga.aid.requests.push(req);
        slot.times = asInt(slot.times, 0) + 1;
        if (ctx.store && typeof ctx.store.savePlayer === "function") ctx.store.savePlayer(owner);
        persistBoth(ctx, acc);
        notifyPlayer(ctx, ownerId, 15435, buildAidPanelPayload(owner, ga));
        return fillReply(protocol, 15439, { p_type: pType, p_id: ownerId, pos, times: req.times, status: req.status, c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15440: Cancel aid borrow request
    {
      id: 15440,
      status: "implemented",
      note: "取消支援英雄借用申请",
      fn: (ctx) => {
        const pType = clampInt(ctx.data?.p_type, 1, 127);
        const ownerId = toNum(ctx.data?.p_id);
        const pos = clampInt(ctx.data?.pos, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15440, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15440, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "未加入公会" });
        const brief = safePlayerBrief(ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const before = ga.aid.requests.length;
        ga.aid.requests = ga.aid.requests.filter(
          (r) => !(toNum(r.ownerId) === ownerId && toNum(r.borrowerId) === brief.id && asInt(r.pos, 0) === pos && asInt(r.pType, 0) === pType),
        );
        if (ga.aid.requests.length === before) {
          return fillReply(protocol, 15440, { p_type: pType, p_id: ownerId, pos, c2o3de: 0, m2s3g: "申请不存在" });
        }
        persistBoth(ctx, acc);
        const owner = ctx.store?.getPlayer?.(ownerId);
        if (owner) notifyPlayer(ctx, ownerId, 15435, buildAidPanelPayload(owner, ga));
        return fillReply(protocol, 15440, { p_type: pType, p_id: ownerId, pos, times: 0, status: 0, c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15441: Like guildmate's aid hero
    {
      id: 15441,
      status: "implemented",
      note: "给公会成员的支援英雄点赞（每日幂等）",
      fn: (ctx) => {
        const ownerId = toNum(ctx.data?.p_id);
        const pType = clampInt(ctx.data?.p_type, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15441, { p_type: pType, c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15441, { p_type: pType, c2o3de: 0, m2s3g: "未加入公会" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (pa.aid.likesStatus > 0) return fillReply(protocol, 15441, { p_type: pType, c2o3de: 0, m2s3g: "今日已点赞" });
        const inGuild = ownerId > 0 && Array.isArray(guild.members) && guild.members.some((m) => m && toNum(m.playerId) === ownerId);
        if (!inGuild) return fillReply(protocol, 15441, { p_type: pType, c2o3de: 0, m2s3g: "目标不在本公会" });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const k = String(ownerId);
        ga.aid.likes[k] = asInt(ga.aid.likes[k], 0) + 1;
        pa.aid.likesStatus = 1;
        persistBoth(ctx, acc);
        const owner = ctx.store?.getPlayer?.(ownerId);
        if (owner) notifyPlayer(ctx, ownerId, 15435, buildAidPanelPayload(owner, ga));
        return fillReply(protocol, 15441, { p_type: pType, c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15442: Get auto-approve list
    {
      id: 15442,
      status: "implemented",
      note: "读取支援英雄自动同意成员列表",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15442, { auto_list: [] });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15442, { auto_list: [] });
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const brief = safePlayerBrief(ctx.player);
        const autoMap = ga.aid.autoList[String(brief.id)] || {};
        const members = readGuildMembers(ctx.store, guild, socialDb).map((m) => ({
          p_id: m.playerId,
          p_name: m.name,
          guild_post: clampInt(m.post, 0, 127),
          value: clampInt(m.weekVal, 0, 127),
          post: clampInt(m.post, 0, 32767),
          fc: m.fc,
          level: m.level,
          show: [
            { key: 1, val: clampInt(m.sex, 0, 4294967295) },
            { key: 2, val: clampInt(m.level, 0, 4294967295) },
          ],
          status: asInt(autoMap[String(m.playerId)], 0) === 1 ? 1 : 0,
        }));
        return fillReply(protocol, 15442, { auto_list: members });
      },
    },

    // 15443: Update auto-approve list
    {
      id: 15443,
      status: "implemented",
      note: "保存支援英雄自动同意成员设置",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15443, { c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15443, { c2o3de: 0, m2s3g: "未加入公会" });
        const list = Array.isArray(ctx.data?.auto_list) ? ctx.data.auto_list : [];
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const brief = safePlayerBrief(ctx.player);
        const autoMap = ga.aid.autoList[String(brief.id)] || (ga.aid.autoList[String(brief.id)] = {});
        for (const item of list) {
          const pid = toNum(item?.p_id);
          if (!pid) continue;
          autoMap[String(pid)] = asInt(item?.status, 0) === 1 ? 1 : 0;
        }
        persistBoth(ctx, acc);
        return fillReply(protocol, 15443, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15444: Aid usage logs
    {
      id: 15444,
      status: "implemented",
      note: "读取指定槽位的支援英雄借用记录",
      fn: (ctx) => {
        const pos = clampInt(ctx.data?.pos, 0, 127);
        if (!ctx.player) return fillReply(protocol, 15444, { log_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const logs = pos > 0 ? pa.aid.logs.filter((l) => asInt(l.pos, 0) === pos) : pa.aid.logs;
        return fillReply(protocol, 15444, { log_list: logs.slice(0, 30) });
      },
    },

    // ==================== Guild City War (15652-15660, 15662-15664, 15674, 15677, 15679) ====================
    // 15652: City war player ranking
    {
      id: 15652,
      status: "implemented",
      note: "攻城战个人积分排行榜与本人名次",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const sorted = Object.values(gc.players)
          .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || asInt(b.fc, 0) - asInt(a.fc, 0))
          .slice(0, 50);
        const brief = safePlayerBrief(ctx.player);
        let selfRank = 0;
        let selfScore = 0;
        const list = sorted.map((p, idx) => {
          const rank = idx + 1;
          if (toNum(p.id) === brief.id) {
            selfRank = rank;
            selfScore = asInt(p.score, 0);
          }
          return {
            p2l3ayer_id: toNum(p.id),
            p2l3ayer_name: p.name || "",
            l2e3v: clampInt(p.level, 1, 32767),
            f2c: toNum(p.fc),
            s2r3v_id: clampInt(p.srvId, 1, 32767),
            s2h3ow: playerShow({ id: p.id, level: p.level }),
            r2a3nk: clampInt(rank, 1, 32767),
            s2c3ore: clampInt(p.score, 0, 32767),
          };
        });
        return fillReply(protocol, 15652, { l2i3st: list, s2e3lf_rank: selfRank, s2e3lf_score: selfScore });
      },
    },

    // 15653: City war battle logs
    {
      id: 15653,
      status: "implemented",
      note: "攻城战个人攻防战报记录（按本人 ID 过滤进攻/防守战报）",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const brief = safePlayerBrief(ctx.player);
        const atk = brief.id > 0
          ? gc.atkLogs.filter((l) => toNum(l.a2k3t_id) === brief.id)
          : gc.atkLogs;
        const def = brief.id > 0
          ? gc.defLogs.filter((l) => toNum(l.d2e3f_id) === brief.id)
          : gc.defLogs;
        return fillReply(protocol, 15653, {
          a2k3t_list: atk.slice(0, 30),
          d2e3f_list: def.slice(0, 30),
        });
      },
    },

    // 15654: City war battlefield players
    {
      id: 15654,
      status: "implemented",
      note: "返回单服当前已进入攻城战场的玩家实时状态快照（兼容已移除玩家快照）",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const now = nowSec(ctx);
        const list = Object.values(gc.players).map((p) => {
          const remainCd = Math.max(0, asInt(p.cdUntil, 0) > 0 ? asInt(p.cdUntil, 0) - now : asInt(p.cd, 0));
          return {
            i2d: toNum(p.id),
            n2a3me: p.name || `玩家${toNum(p.id)}`,
            s2r3v_id: clampInt(p.srvId, 1, 32767),
            f2c: toNum(p.fc),
            s2h3ow: playerShow({ id: p.id, level: p.level }),
            g2u3ild_id: toNum(p.guildId),
            g2u3ild_name: p.guildName || "",
            h2p: clampInt(p.hp, 0, 127),
            c2d: remainCd,
            i2n3it_pos: clampInt(p.initPos, 0, 127),
            p2o3s: clampInt(p.pos, 0, 127),
            x: clampInt(p.x, -32768, 32767),
            y: clampInt(p.y, -32768, 32767),
            s2t3art_sec: Math.max(0, asInt(p.startSec, 0)),
            t2a3r_pos: clampInt(p.tarPos, 0, 127),
            s2t3atus: clampInt(p.status, 0, 127),
          };
        });
        return fillReply(protocol, 15654, { l2i3st: list });
      },
    },

    // 15655: City war map points
    {
      id: 15655,
      status: "implemented",
      note: "返回 guild_war_cfg[3] 据点占领与保护时间实时快照",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const now = nowSec(ctx);
        const refreshInterval = Math.max(5, asInt(gwarCfg(ctx.config)?.[1]?.point_time?.v2a3l, 10));
        const list = Object.values(gc.points).map((pt) => {
          const playersAt = Object.values(gc.players)
            .filter((p) => asInt(p.pos, 0) === asInt(pt.pos, 0))
            .map((p) => ({ p2l3ayer_id: toNum(p.id), g2i3d: toNum(p.guildId) }));
          return {
            p2o3s: clampInt(pt.pos, 0, 127),
            p2l3ayer_list: playersAt,
            g2u3ild_id: toNum(pt.guildId),
            e2n3d_sec: Math.max(0, asInt(pt.endSec, 0)),
            p2r3otect_sec: Math.max(0, asInt(pt.protectSec, 0)),
            s2p3ecial: clampInt(pt.special, 0, 127),
            s2p3ecial_sec: Math.max(0, asInt(pt.specialSec, 0)),
          };
        });
        return fillReply(protocol, 15655, {
          l2i3st: list,
          r2e3fresh: now + refreshInterval,
          s2e3t_of: 1,
          n2u3m: clampInt(Object.keys(gc.players).length, 0, 127),
        });
      },
    },

    // 15656: Enter city war battlefield
    {
      id: 15656,
      status: "implemented",
      note: "进入攻城战场并登记玩家初始出生点与城池报名",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15656, { r2e3s: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        ensureGwarPlayer(gc, ctx.player, guild, ctx);
        registerGuildInCity(gc, guild, 0);
        persistBoth(ctx, acc);
        notifyAll(ctx, 15654, buildBattlefieldPlayersPayload(gc, ctx.config, nowSec(ctx)), { excludePlayerId: safePlayerBrief(ctx.player).id });
        return fillReply(protocol, 15656, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15657: Move between battlefield points
    {
      id: 15657,
      status: "implemented",
      note: "在攻城战据点间移动并更新坐标、时间与移动任务计数",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15657, { r2e3s: 0, m2s3g: "no player" });
        const startPos = clampInt(ctx.data?.s2t3art_pos, 1, 127);
        const tarPos = clampInt(ctx.data?.t2a3r_pos, 1, 127);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const gp = ensureGwarPlayer(gc, ctx.player, guild, ctx);
        const now = nowSec(ctx);
        const coord = gwarPointCoord(ctx.config, tarPos);
        const moveCd = Math.max(0, asInt(gwarCfg(ctx.config)?.[1]?.move_cd?.v2a3l, 10));
        const moveTime = Math.max(0, asInt(gwarCfg(ctx.config)?.[1]?.move_time?.v2a3l, 3));
        gp.pos = tarPos;
        gp.tarPos = tarPos;
        gp.startSec = now;
        gp.arriveSec = now + moveTime;
        gp.moveCdUntil = now + moveCd;
        gp.x = coord.x;
        gp.y = coord.y;
        gp.status = 1;
        pa.gwarCity.moves += 1;
        pa.gwarCity.lastMoveSec = now;
        persistBoth(ctx, acc);
        notifyAll(ctx, 15654, buildBattlefieldPlayersPayload(gc, ctx.config, now), { excludePlayerId: safePlayerBrief(ctx.player).id });
        return fillReply(protocol, 15657, {
          r2e3s: 1,
          m2s3g: "ok",
          s2t3art_sec: now,
          s2t3art_pos: startPos,
          t2a3r_pos: tarPos,
        });
      },
    },

    // 15658: Finish / confirm move arrival
    {
      id: 15658,
      status: "implemented",
      note: "确认到达目标据点并更新移动状态",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15658, { r2e3s: 0, m2s3g: "no player", t2a3r_pos: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const gp = ensureGwarPlayer(gc, ctx.player, guild, ctx);
        gp.pos = gp.tarPos || gp.pos;
        gp.status = 0;
        persistBoth(ctx, acc);
        notifyAll(ctx, 15654, buildBattlefieldPlayersPayload(gc, ctx.config, nowSec(ctx)), { excludePlayerId: safePlayerBrief(ctx.player).id });
        return fillReply(protocol, 15658, { r2e3s: 1, m2s3g: "ok", t2a3r_pos: clampInt(gp.pos, 0, 127) });
      },
    },

    // 15659: Return to base camp
    {
      id: 15659,
      status: "implemented",
      note: "返回出生据点并恢复状态",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15659, { r2e3s: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const gp = ensureGwarPlayer(gc, ctx.player, guild, ctx);
        const coord = gwarPointCoord(ctx.config, gp.initPos || 101);
        const initHp = Math.max(1, asInt(gwarCfg(ctx.config)?.[1]?.init_hp?.v2a3l, 10));
        gp.pos = gp.initPos || 101;
        gp.tarPos = gp.pos;
        gp.x = coord.x;
        gp.y = coord.y;
        gp.status = 0;
        if (asInt(gp.hp, 0) <= 0) {
          gp.hp = initHp;
          gp.reviveUntil = 0;
        }
        persistBoth(ctx, acc);
        notifyAll(ctx, 15654, buildBattlefieldPlayersPayload(gc, ctx.config, nowSec(ctx)));
        return fillReply(protocol, 15659, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15660: Attack target player in city war
    {
      id: 15660,
      status: "implemented",
      note: "向目标玩家发起攻城战战斗（按战力结算胜负、积分与战报）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "no player" });
        const tarId = toNum(ctx.data?.t2a3r_id);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const me = ensureGwarPlayer(gc, ctx.player, guild, ctx);
        const target = gc.players[String(tarId)] || null;
        if (!target || tarId === me.id) {
          return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "目标不可攻击" });
        }
        const now = nowSec(ctx);
        if (asInt(me.hp, 0) <= 0 || asInt(me.reviveUntil, 0) > now) {
          return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "复活冷却中" });
        }
        if (asInt(me.cdUntil, 0) > now) {
          return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "战斗冷却中" });
        }
        if (asInt(target.hp, 0) <= 0 || asInt(target.reviveUntil, 0) > now) {
          return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "目标正在复活中" });
        }
        if (me.guildId && target.guildId && asInt(me.guildId, 0) === asInt(target.guildId, 0)) {
          return fillReply(protocol, 15660, { r2e3s: 0, m2s3g: "不可攻击同军团成员" });
        }
        const recordId = gc.nextRecordId++;
        const defPlayer = ctx.store?.getPlayer?.(target.id) || { id: target.id, name: target.name, level: target.level, sex: 1 };
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: buildScaledEngineHeroes(ctx.player, me.fc, ctx.config),
          atkFc: toNum(me.fc),
          defHeroes: buildScaledEngineHeroes(defPlayer, target.fc, ctx.config),
          enemyId: target.id,
          enemyName: target.name,
          enemyFc: toNum(target.fc),
          isBoss: false,
          maxRounds: 15,
          seed: recordId * 43 + me.id + target.id * 11,
          playId: recordId,
          battleType: 6,
        });
        const atkWin = sim.win;
        const log = {
          a2k3t_id: me.id,
          a2k3t_name: me.name,
          a2k3t_lev: clampInt(me.level, 1, 32767),
          a2k3t_fc: toNum(me.fc),
          a2k3t_srv_id: 1,
          a2k3t_show: playerShow(ctx.player),
          d2e3f_id: target.id,
          d2e3f_name: target.name,
          d2e3f_lev: clampInt(target.level, 1, 32767),
          d2e3f_fc: toNum(target.fc),
          d2e3f_srv_id: 1,
          d2e3f_show: playerShow({ id: target.id, level: target.level }),
          i2s3_akt: atkWin ? 1 : 0,
          r2e3cord_id: recordId,
          b2a3ttle_sec: now,
        };
        gc.atkLogs.unshift(log);
        gc.defLogs.unshift(log);
        if (gc.atkLogs.length > 50) gc.atkLogs.length = 50;
        if (gc.defLogs.length > 50) gc.defLogs.length = 50;
        const winPts = asInt(gwarCfg(ctx.config)?.[1]?.battle_win_score?.v2a3l, 10);
        const losePts = asInt(gwarCfg(ctx.config)?.[1]?.battle_fail_score?.v2a3l, 5);
        const battleCd = Math.max(1, asInt(gwarCfg(ctx.config)?.[1]?.battle_cd?.v2a3l, 3));
        const reviveTime = Math.max(1, asInt(gwarCfg(ctx.config)?.[1]?.revive_time?.v2a3l, 10));
        const gain = atkWin ? Math.max(1, winPts) : Math.max(1, losePts);
        me.score = asInt(me.score, 0) + gain;
        me.cdUntil = now + battleCd;
        pa.gwarCity.score += gain;
        if (atkWin) {
          pa.gwarCity.kills += 1;
          target.hp = Math.max(0, asInt(target.hp, 1) - 1);
          if (target.hp <= 0) target.reviveUntil = now + reviveTime;
        } else {
          me.hp = Math.max(0, asInt(me.hp, 1) - 1);
          if (me.hp <= 0) me.reviveUntil = now + reviveTime;
        }
        pa.gwarCity.lastBattleSec = now;
        bumpSalaryTask(pa, 9, 1);
        registerGuildInCity(gc, guild, gain);
        persistBoth(ctx, acc);
        notifyPlayer(ctx, target.id, 15653, {
          a2k3t_list: gc.atkLogs.filter((l) => toNum(l.a2k3t_id) === toNum(target.id)).slice(0, 30),
          d2e3f_list: gc.defLogs.filter((l) => toNum(l.d2e3f_id) === toNum(target.id)).slice(0, 30),
        });
        notifyAll(ctx, 15654, buildBattlefieldPlayersPayload(gc, ctx.config, now));
        return fillReply(protocol, 15660, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15662: Occupy city war point
    {
      id: 15662,
      status: "implemented",
      note: "占领攻城战据点并记录归属公会与保护时间",
      fn: (ctx) => {
        const pos = clampInt(ctx.data?.p2o3s, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15662, { r2e3s: 0, m2s3g: "no player", p2o3s: pos });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15662, { r2e3s: 0, m2s3g: "未加入公会", p2o3s: pos });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const pt = gc.points[String(pos)];
        if (!pt) return fillReply(protocol, 15662, { r2e3s: 0, m2s3g: "据点不存在", p2o3s: pos });
        const now = nowSec(ctx);
        if (asInt(pt.guildId, 0) === toNum(guild.id)) {
          return fillReply(protocol, 15662, { r2e3s: 0, m2s3g: "已由本军团占领", p2o3s: pos });
        }
        if (asInt(pt.protectSec, 0) > now) {
          return fillReply(protocol, 15662, { r2e3s: 0, m2s3g: "据点保护中", p2o3s: pos });
        }
        const gp = ensureGwarPlayer(gc, ctx.player, guild, ctx);
        gp.pos = pos;
        const ptCfg = gwarCfg(ctx.config)?.[3]?.[String(pos)] || null;
        const holdScore = Math.max(10, asInt(ptCfg?.point_2, asInt(gwarCfg(ctx.config)?.[1]?.battle_hold_score?.v2a3l, 100)));
        pt.guildId = toNum(guild.id);
        pt.endSec = now + asInt(gwarCfg(ctx.config)?.[1]?.occupy_time?.v2a3l, 10);
        pt.protectSec = now + asInt(gwarCfg(ctx.config)?.[1]?.guard_time?.v2a3l, 10);
        gp.score = asInt(gp.score, 0) + holdScore;
        pa.gwarCity.score += holdScore;
        registerGuildInCity(gc, guild, holdScore);
        const winPoint = Math.max(100, asInt(gwarCfg(ctx.config)?.[1]?.win_point?.v2a3l, 10000));
        const c1 = gc.cities["1"];
        if (c1?.guilds?.[String(toNum(guild.id))] && c1.guilds[String(toNum(guild.id))].score >= winPoint) {
          c1.winnerGuildId = toNum(guild.id);
        }
        persistBoth(ctx, acc);
        const brief = safePlayerBrief(ctx.player);
        const playersAt = Object.values(gc.players)
          .filter((p) => asInt(p.pos, 0) === pos)
          .map((p) => ({ p2l3ayer_id: toNum(p.id), g2i3d: toNum(p.guildId) }));
        notifyAll(ctx, 15674, {
          p2o3s: pos,
          p2l3ayer_list: playersAt,
          g2u3ild_id: toNum(pt.guildId),
          e2n3d_sec: Math.max(0, asInt(pt.endSec, 0)),
          p2r3otect_sec: Math.max(0, asInt(pt.protectSec, 0)),
          s2p3ecial: clampInt(pt.special, 0, 127),
          s2p3ecial_sec: Math.max(0, asInt(pt.specialSec, 0)),
        });
        const socialDb = readSocialDb(ctx.store);
        const cityList = Object.values(gc.cities).map((c) => ({
          c2i3ty_id: clampInt(c.cityId, 1, 127),
          l2i3st: Object.values(c.guilds || {})
            .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || a.guildId - b.guildId)
            .map((g, idx) => {
              const liveGuild = socialDb?.guilds?.[String(toNum(g.guildId))];
              return {
                g2u3ild_id: toNum(g.guildId),
                g2u3ild_name: liveGuild?.name || g.guildName || `军团${toNum(g.guildId)}`,
                f2l3ag: clampInt(liveGuild?.flagId ?? g.flag, 0, 127),
                s2r3v_id: clampInt(g.srvId, 1, 32767),
                r2a3nk: clampInt(idx + 1, 1, 32767),
              };
            }),
        }));
        notifyGuild(ctx, guild.id, 15679, { c2i3ty_list: cityList }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15662, { r2e3s: 1, m2s3g: "ok", p2o3s: pos });
      },
    },

    // 15663: City war tasks query
    {
      id: 15663,
      status: "implemented",
      note: "读取攻城战任务进度与已领取任务列表",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15663, { t2a3sk: [], t2a3sk_list: [] });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        return fillReply(protocol, 15663, {
          t2a3sk: pa.gwarCity.claimedTasks.map((id) => ({ i2d: clampInt(id, 0, 127) })),
          t2a3sk_list: [
            { t2a3sk_type: 1, v2a3l: clampInt(pa.gwarCity.kills, 0, 32767) },
            { t2a3sk_type: 2, v2a3l: clampInt(pa.gwarCity.score, 0, 32767) },
          ],
        });
      },
    },

    // 15664: Claim city war task reward
    {
      id: 15664,
      status: "implemented",
      note: "领取攻城战个人任务奖励（按 guild_war_cfg[7] 校验与幂等发奖）",
      fn: (ctx) => {
        const taskId = clampInt(ctx.data?.i2d, 1, 127);
        if (!ctx.player) return fillReply(protocol, 15664, { r2e3s: 0, m2s3g: "no player", i2d: taskId });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (pa.gwarCity.claimedTasks.includes(taskId)) {
          return fillReply(protocol, 15664, { r2e3s: 0, m2s3g: "已领取", i2d: taskId });
        }
        const taskRow = gwarTaskRows(ctx.config).find((r) => asInt(r.t2a3sk_id, 0) === taskId);
        if (!taskRow) return fillReply(protocol, 15664, { r2e3s: 0, m2s3g: "任务不存在", i2d: taskId });
        const tType = asInt(taskRow.t2y3pe, 1);
        const needVal = asInt(taskRow.v2a3l, 1);
        const curVal = tType === 1 ? asInt(pa.gwarCity.kills, 0) : asInt(pa.gwarCity.score, 0);
        if (curVal < needVal) {
          return fillReply(protocol, 15664, { r2e3s: 0, m2s3g: "任务尚未达成", i2d: taskId });
        }
        const reward = parseGoodsStr(taskRow.g2a3in);
        if (reward.length) grantItems(ctx, reward);
        pa.gwarCity.claimedTasks.push(taskId);
        savePlayer(ctx);
        return fillReply(protocol, 15664, { r2e3s: 1, m2s3g: "ok", i2d: taskId });
      },
    },

    // 15674: Query single city war point
    {
      id: 15674,
      status: "implemented",
      note: "查询指定攻城战据点的占领公会与驻守玩家",
      fn: (ctx) => {
        const pos = clampInt(ctx.data?.p2o3s, 1, 127);
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const pt = gc.points[String(pos)] || { pos, guildId: 0, endSec: 0, protectSec: 0, special: 0, specialSec: 0 };
        const playersAt = Object.values(gc.players)
          .filter((p) => asInt(p.pos, 0) === pos)
          .map((p) => ({ p2l3ayer_id: toNum(p.id), g2i3d: toNum(p.guildId) }));
        return fillReply(protocol, 15674, {
          p2o3s: pos,
          p2l3ayer_list: playersAt,
          g2u3ild_id: toNum(pt.guildId),
          e2n3d_sec: Math.max(0, asInt(pt.endSec, 0)),
          p2r3otect_sec: Math.max(0, asInt(pt.protectSec, 0)),
          s2p3ecial: clampInt(pt.special, 0, 127),
          s2p3ecial_sec: Math.max(0, asInt(pt.specialSec, 0)),
        });
      },
    },

    // 15677: City war registered guilds per city
    {
      id: 15677,
      status: "implemented",
      note: "返回各城池参战军团列表（同步 xkSocialDb 公会名并兼容已移除公会快照）",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const { socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const cityList = Object.values(gc.cities).map((c) => ({
          c2i3ty_id: clampInt(c.cityId, 1, 127),
          g2u3ild_list: Object.values(c.guilds || {}).map((g) => {
            const liveGuild = socialDb?.guilds?.[String(toNum(g.guildId))];
            return {
              g2u3ild_id: toNum(g.guildId),
              g2u3ild_name: liveGuild?.name || g.guildName || `军团${toNum(g.guildId)}`,
              f2l3ag: clampInt(liveGuild?.flagId ?? g.flag, 0, 127),
              s2r3v_id: clampInt(g.srvId, 1, 32767),
            };
          }),
        }));
        return fillReply(protocol, 15677, { c2i3ty_list: cityList });
      },
    },

    // 15679: City war guild rankings per city
    {
      id: 15679,
      status: "implemented",
      note: "返回各城池军团积分排名（同步 xkSocialDb 公会名并兼容已移除公会快照）",
      fn: (ctx) => {
        const { db } = loadArmyDb(ctx.store);
        const gc = ensureGwarCityState(db, ctx);
        const { socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const cityList = Object.values(gc.cities).map((c) => {
          const ranked = Object.values(c.guilds || {})
            .sort((a, b) => asInt(b.score, 0) - asInt(a.score, 0) || a.guildId - b.guildId)
            .map((g, idx) => {
              const liveGuild = socialDb?.guilds?.[String(toNum(g.guildId))];
              return {
                g2u3ild_id: toNum(g.guildId),
                g2u3ild_name: liveGuild?.name || g.guildName || `军团${toNum(g.guildId)}`,
                f2l3ag: clampInt(liveGuild?.flagId ?? g.flag, 0, 127),
                s2r3v_id: clampInt(g.srvId, 1, 32767),
                r2a3nk: clampInt(idx + 1, 1, 32767),
              };
            });
          return { c2i3ty_id: clampInt(c.cityId, 1, 127), l2i3st: ranked };
        });
        return fillReply(protocol, 15679, { c2i3ty_list: cityList });
      },
    },
  ];
}
