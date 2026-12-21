// 公会战 / 公会竞技场 / 公会Boss 业务模块（31 条协议）
//   - 公会Boss（armybossctrl.ts）：15405, 15406, 15407, 15408, 15409, 15411, 15412
//   - 公会战（gwarctrl.ts）：15600, 15601, 15602, 15603, 15604, 15605, 15606, 15607, 15608,
//     15609, 15610, 15612, 15613, 15614
//   - 公会竞技场（gwarctrl.ts）：15631, 15632, 15633, 15635, 15636, 15637, 15638, 15639, 15640, 15641
//
// 成功码约定（由客户端 armybossctrl.ts / gwarctrl.ts 验证）：
//   - c2o3de (15409/15412): 1=成功, 0=失败
//   - r2e3s  (15606/15608/15612/15614/15633/15636): 1=成功, 0=失败
import {
  toNum,
  clampInt,
  toInt64Str,
  fillReply,
  savePlayer,
  saveGlobalDb,
  parseGoodsStr,
  grantItems,
  safePlayerBrief,
  registerHandlers,
} from "../ext-helpers.js";
import {
  SERVER_ID,
  DAY_SEC,
  RIVAL_GUILDS,
  getRaceConst,
  getRacePointCfg,
  getRaceDanCfg,
  resolveValidDanStep,
  stepForStar,
  getArenaCfg,
  getArenaConst,
  getBossCfg,
  getBossConst,
  getBossRewardCfg,
  getBossNameCfg,
  parseRaceGoods,
  buildPlayerHeroes,
  toEngineHeroes,
  playerPowerOf,
  currentSeasonBounds,
  loadGwDb,
  allocReplayId,
  getPlayerGwState,
  resolvePlayerGuild,
  ensureBossWeek,
  ensureBossGuildRecord,
  ensureWarGuildRecord,
  buildArenaGuildList,
  ensureArenaWeek,
  ensureArenaMatchRecords,
  computeOdds,
  getMemberArenaList,
} from "./gwar-state.js";
import { simulateBattle } from "../battle/engine.js";

const DEFAULT_PATH = "systems/guildwar/gwar.js";
const MAX_BOSS_LOGS = 10;
const MAX_DEF_LOGS = 20;
const MAX_ATK_LOGS = 40;

function applyWarAttackResult(ctx, db, warRec, st, pending) {
  const points = Array.isArray(warRec.enemyGuild?.points) ? warRec.enemyGuild.points : [];
  const point = points.find((p) => p && p.pointId === pending.pointId);
  const brief = safePlayerBrief(ctx.player);
  const atkHeroes = buildPlayerHeroes(ctx.player, ctx.config);

  if (point) {
    if (!Array.isArray(point.defLogs)) point.defLogs = [];
    const maxStar = Math.max(1, toNum(point.maxStar, 5));
    const prevStar = Math.min(maxStar, Math.max(0, toNum(point.destroyCount, 0)));
    const gainedStar = Math.max(0, toNum(pending.star, 0));
    if (gainedStar > 0) {
      point.destroyCount = Math.min(maxStar, Math.max(prevStar, gainedStar));
    }
    const deltaStar = Math.max(0, Math.min(maxStar, toNum(point.destroyCount, 0)) - prevStar);
    warRec.turnStar = clampInt(Math.max(0, toNum(warRec.turnStar, 0)) + (deltaStar || (pending.result === 1 ? 1 : 0)), 0, 32767);
    warRec.star = clampInt(Math.max(0, toNum(warRec.star, 0)) + gainedStar * 10, 0, 32767);
    warRec.step = stepForStar(ctx.config, warRec.star);
    warRec.curAtk = clampInt(Math.max(0, toNum(warRec.curAtk, 0)) + 1, 0, 32767);

    point.defLogs.unshift({
      result: pending.result === 1 ? 2 : 1,
      recordId: toNum(pending.replayId, 0),
      attacker: {
        id: brief.id,
        level: brief.level,
        name: brief.name,
        fc: toNum(pending.atkFc, 1000),
        serverId: SERVER_ID,
        post: 100,
        heroes: atkHeroes.slice(0, 6),
      },
      defender: {
        id: toNum(point.playerId, 0),
        level: clampInt(point.level, 1, 32767),
        name: point.name || "守军",
        fc: Math.max(1000, toNum(point.fc, 1000)),
        serverId: toNum(point.serverId, SERVER_ID),
        post: 20,
        heroes: Array.isArray(point.heroes) ? point.heroes.slice(0, 6) : [],
      },
    });
    if (point.defLogs.length > MAX_DEF_LOGS) point.defLogs.length = MAX_DEF_LOGS;
  }

  if (!warRec.memberLogs || typeof warRec.memberLogs !== "object" || Array.isArray(warRec.memberLogs)) {
    warRec.memberLogs = {};
  }
  const mKey = String(brief.id);
  const existingMl = warRec.memberLogs[mKey];
  if (!existingMl || typeof existingMl !== "object" || Array.isArray(existingMl)) {
    warRec.memberLogs[mKey] = {
      id: brief.id,
      level: brief.level,
      name: brief.name,
      fc: toNum(pending.atkFc, 1000),
      serverId: SERVER_ID,
      star: 0,
      logs: [],
    };
  }
  const ml = warRec.memberLogs[mKey];
  if (!Array.isArray(ml.logs)) ml.logs = [];
  ml.id = brief.id;
  ml.level = brief.level;
  ml.name = brief.name;
  ml.fc = toNum(pending.atkFc, 1000);
  ml.star = clampInt(Math.max(0, toNum(ml.star, 0)) + Math.max(0, toNum(pending.star, 0)), 0, 32767);
  ml.logs.unshift({
    pointId: toNum(pending.pointId, 1),
    pointName: pending.pointName || "",
    star: Math.max(0, toNum(pending.star, 0)),
    score: Math.max(0, toNum(pending.score, 0)),
  });
  if (ml.logs.length > MAX_ATK_LOGS) ml.logs.length = MAX_ATK_LOGS;

  if (!Array.isArray(warRec.atkLogs)) warRec.atkLogs = [];
  warRec.atkLogs.unshift({
    id: brief.id,
    level: brief.level,
    name: brief.name,
    fc: toNum(pending.atkFc, 1000),
    serverId: SERVER_ID,
    pointId: toNum(pending.pointId, 1),
    pointName: pending.pointName || "",
    star: Math.max(0, toNum(pending.star, 0)),
    score: Math.max(0, toNum(pending.score, 0)),
  });
  if (warRec.atkLogs.length > MAX_ATK_LOGS) warRec.atkLogs.length = MAX_ATK_LOGS;

  if (Array.isArray(pending.awards) && pending.awards.length > 0) {
    grantItems(ctx, pending.awards);
  }
  if (pending.result === 1) {
    warRec.winCount = Math.max(0, toNum(warRec.winCount, 0)) + 1;
    warRec.contine = Math.max(0, toNum(warRec.contine, 0)) + 1;
  } else {
    warRec.contine = 0;
  }
  warRec.totalCount = Math.max(0, toNum(warRec.totalCount, 0)) + 1;
  void st;
  void db;
}

function buildBossRankingList(ctx, db, myRec) {
  const map = new Map();
  for (const rec of Object.values(db.boss.guilds || {})) {
    if (!rec || typeof rec !== "object") continue;
    const id = toNum(rec.id, 0);
    if (id > 0) {
      map.set(id, {
        id,
        g2u3ild_id: toInt64Str(id),
        n2a3me: rec.name || `公会${id}`,
        s2e3rver_id: toNum(rec.serverId, SERVER_ID),
        f2l3ag_id: toNum(rec.flagId, 1),
        s2c3ore: Math.max(0, toNum(rec.score, 0)),
      });
    }
  }
  if (myRec && !map.has(myRec.id)) {
    map.set(myRec.id, {
      id: myRec.id,
      g2u3ild_id: toInt64Str(myRec.id),
      n2a3me: myRec.name,
      s2e3rver_id: myRec.serverId,
      f2l3ag_id: myRec.flagId,
      s2c3ore: Math.max(0, toNum(myRec.score, 0)),
    });
  }
  for (const r of RIVAL_GUILDS) {
    if (!map.has(r.id)) {
      map.set(r.id, {
        id: r.id,
        g2u3ild_id: toInt64Str(r.id),
        n2a3me: r.name,
        s2e3rver_id: r.serverId,
        f2l3ag_id: r.flagId,
        s2c3ore: r.baseScore,
      });
    }
  }
  const limit = Math.max(1, getBossConst(ctx?.config, "guild_rank_num", 30));
  return [...map.values()]
    .sort((a, b) => b.s2c3ore - a.s2c3ore || b.id - a.id)
    .slice(0, limit)
    .map((item, idx) => ({
      r2a3nk: idx + 1,
      g2u3ild_id: item.g2u3ild_id,
      n2a3me: item.n2a3me,
      s2e3rver_id: item.s2e3rver_id,
      f2l3ag_id: item.f2l3ag_id,
      s2c3ore: toInt64Str(item.s2c3ore),
    }));
}

function buildWarRankingList(db, myRec) {
  const map = new Map();
  for (const rec of Object.values(db.war.guilds || {})) {
    if (!rec || typeof rec !== "object") continue;
    const id = toNum(rec.id, 0);
    if (id > 0) {
      map.set(id, {
        id,
        serverId: toNum(rec.serverId, SERVER_ID),
        name: rec.name || `公会${id}`,
        star: clampInt(rec.star, 0, 32767),
        flagId: clampInt(rec.flagId, 1, 127) || 1,
        step: clampInt(rec.step, 1, 15),
        fc: Math.max(1000, toNum(rec.fc, 1000)),
      });
    }
  }
  if (myRec && !map.has(myRec.id)) {
    map.set(myRec.id, {
      id: myRec.id,
      serverId: myRec.serverId,
      name: myRec.name,
      star: clampInt(myRec.star, 0, 32767),
      flagId: clampInt(myRec.flagId, 1, 127) || 1,
      step: clampInt(myRec.step, 1, 15),
      fc: Math.max(1000, toNum(myRec.fc, 1000)),
    });
  }
  for (const r of RIVAL_GUILDS) {
    if (!map.has(r.id)) {
      map.set(r.id, {
        id: r.id,
        serverId: r.serverId,
        name: r.name,
        star: clampInt(r.star, 0, 32767),
        flagId: r.flagId,
        step: clampInt(Math.floor(r.star / 120) + 1, 1, 15),
        fc: r.baseFc,
      });
    }
  }
  return [...map.values()]
    .sort((a, b) => b.star - a.star || b.fc - a.fc || b.id - a.id)
    .map((g, idx) => ({
      g2u3ild_id: toInt64Str(g.id),
      s2e3rver_id: g.serverId,
      n2a3me: g.name,
      s2t3ar: g.star,
      f2l3ag_id: g.flagId,
      s2t3ep: g.step,
      f2c: toInt64Str(g.fc),
      r2a3nk: idx + 1,
    }));
}

function buildWarPointPayload(p) {
  return {
    p2o3int_id: clampInt(p.pointId, 1, 32767),
    n2a3me: p.name || "",
    f2c: toInt64Str(Math.max(0, toNum(p.fc, 0))),
    d2e3story_count: clampInt(p.destroyCount, 0, 127),
    s2h3ow: Array.isArray(p.show) ? p.show : [],
  };
}

function buildWarMapObject(guildRec, isSelf) {
  const rawPts = isSelf ? guildRec.selfPoints : guildRec.points;
  const pts = Array.isArray(rawPts) ? rawPts.filter((p) => p && typeof p === "object") : [];
  const maxAtk = Math.max(1, (pts.length || 30) * 3);
  return {
    g2u3ild_id: toInt64Str(guildRec.id),
    s2e3rver_id: toNum(guildRec.serverId, SERVER_ID),
    n2a3me: guildRec.name || "",
    t2u3rn_star: clampInt(guildRec.turnStar, 0, 32767),
    f2l3ag_id: clampInt(guildRec.flagId, 1, 127) || 1,
    p2o3int_list: pts.map(buildWarPointPayload),
    c2u3r_atk: clampInt(guildRec.curAtk, 0, 32767),
    m2a3x_atk: clampInt(maxAtk, 1, 32767),
    s2t3ep: clampInt(guildRec.step, 1, 15),
  };
}

function buildGuessMatchView(ctx, db, st) {
  const bounds = ensureArenaWeek(ctx, db);
  const stage = db.arena.stage;
  const stageMatches = db.arena.matches.filter(
    (m) => m && m.stage === stage && Array.isArray(m.guilds) && m.guilds.length >= 2,
  );
  const resolved = resolvePlayerGuild(ctx);
  const target = stageMatches.find((m) => m.guilds.some((g) => g && g.id === resolved.guild.id)) || stageMatches[0];
  if (!target) return { bounds, stage, room: 1, pair: [], bet: null, odds: {}, target: null };
  const [ga, gb] = target.guilds;
  const odds = computeOdds(db, stage, target.room, ga, gb);
  const betKey = `${stage}_${target.room}`;
  const betRaw = st.arena.bets[betKey];
  const bet = betRaw && typeof betRaw === "object" ? betRaw : null;
  return { bounds, stage, room: target.room, pair: [ga, gb], bet, odds, target };
}

export async function register(dispatch, deps = {}) {
  const { protocol } = deps;
  if (!protocol) throw new Error("gwar.register requires protocol");

  const defs = [
    // =========================================================
    // 公会 Boss（armybossctrl.ts — 7 条）
    // =========================================================
    {
      id: 15405,
      status: "implemented",
      note: "公会Boss主信息（周期/次数/伤害/公会成员排行/已领档位）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = ensureBossWeek(ctx, db);
        const resolved = resolvePlayerGuild(ctx);
        const guildRec = ensureBossGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const totalTimes = getBossConst(ctx.config, "daily_times", 10);
        const bossId = clampInt(db.boss.bossId, 1, 8);
        const members = Object.values(guildRec.members)
          .filter((m) => m && typeof m === "object")
          .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0) || toNum(a.id, 0) - toNum(b.id, 0))
          .map((m, idx) => ({
            r2a3nk: idx + 1,
            i2d: toInt64Str(m.id),
            n2a3me: m.name || `成员${m.id}`,
            s2e3rver_id: toNum(m.serverId, SERVER_ID),
            l2e3v: clampInt(m.level, 1, 32767),
            s2h3ow: Array.isArray(m.show) ? m.show : [],
            s2c3ore: toInt64Str(Math.max(0, toNum(m.score, 0))),
          }));
        const rival = guildRec.rival;
        const result = guildRec.score > rival.score ? 1 : (guildRec.score < rival.score && bounds.sec >= bounds.endSec ? 2 : 0);
        const isAward = bounds.sec >= bounds.endSec ? 1 : 0;
        const awardOpenDay = clampInt(((bounds.seasonNum - 1) % 7) + 1, 1, 7);
        const claimedUnique = [...new Set(st.boss.claimedAwardIds.map((v) => clampInt(v, 0, 32767)).filter((v) => v > 0))];
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15405, {
          t2y3pe: 1,
          i2s3_windows: st.boss.isWindows,
          i2s3_award: isAward,
          b2o3ss_id: bossId,
          b2o3ss_base: 300010 + bossId,
          s2t3art_sec: bounds.startSec,
          e2n3d_sec: bounds.endSec,
          n2e3xt_start_sec: bounds.nextStartSec,
          t2i3mes: clampInt(st.boss.times, 0, totalTimes),
          t2o3tal_times: totalTimes,
          m2y3_score: toInt64Str(st.boss.myScore),
          l2i3st: [
            {
              g2u3ild_id: toInt64Str(guildRec.id),
              n2a3me: guildRec.name,
              s2e3rver_id: guildRec.serverId,
              f2l3ag_id: guildRec.flagId,
              s2c3ore: toInt64Str(guildRec.score),
              m2e3mbers: members,
            },
            {
              g2u3ild_id: toInt64Str(rival.id),
              n2a3me: rival.name,
              s2e3rver_id: rival.serverId,
              f2l3ag_id: rival.flagId,
              s2c3ore: toInt64Str(rival.score),
              m2e3mbers: [],
            },
          ],
          r2e3sult: result,
          a2w3ard_open_day: awardOpenDay,
          t2o3day_change_union: 0,
          a2w3ard_ids: claimedUnique.map((id) => ({ i2d: id })),
        });
      },
    },
    {
      id: 15406,
      status: "implemented",
      note: "公会Boss全服公会伤害排行",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const guildRec = ensureBossGuildRecord(ctx, db, resolved);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15406, {
          l2i3st: buildBossRankingList(ctx, db, guildRec),
        });
      },
    },
    {
      id: 15407,
      status: "implemented",
      note: "公会Boss个人挑战记录（最多10条）",
      fn(ctx) {
        const { db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        return fillReply(protocol, 15407, {
          l2o3g_list: st.boss.logs
            .filter((lg) => lg && typeof lg === "object")
            .slice(0, MAX_BOSS_LOGS)
            .map((lg) => {
              const heroes = Array.isArray(lg.heroes)
                ? lg.heroes.filter((h) => h && typeof h === "object")
                : [];
              return {
                l2i3st: heroes.map((h) => ({
                  i2d: toNum(h.id, 0),
                  b2a3se_id: toNum(h.baseId, 0),
                  s2t3age: clampInt(h.stage, 0, 32767),
                  l2e3vel: clampInt(h.level, 1, 32767),
                  s2t3ar: clampInt(h.star, 0, 255),
                  l2i3nk_id: toNum(h.linkId, 0),
                  l2i3nk_weapon: clampInt(h.linkWeapon, 0, 127),
                  e2x3tra_attr: [],
                })),
                p2o3s_list: heroes.map((h) => ({
                  p2o3s: clampInt(h.pos, 1, 6),
                  i2d: toNum(h.id, 0),
                })),
                h2u3rt: toInt64Str(Math.max(0, toNum(lg.hurt, 0))),
                r2e3cord_id: toInt64Str(Math.max(0, toNum(lg.recordId, 0))),
                s2e3c: toNum(lg.sec, 0),
              };
            }),
        });
      },
    },
    {
      id: 15408,
      status: "implemented",
      note: "公会Boss公会匹配战报",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = ensureBossWeek(ctx, db);
        const resolved = resolvePlayerGuild(ctx);
        const guildRec = ensureBossGuildRecord(ctx, db, resolved);
        const validMatchLogs = db.boss.matchLogs.filter((it) => it && typeof it === "object");
        const list = validMatchLogs.length > 0
          ? validMatchLogs.slice(0, 20)
          : [
              {
                guildId: guildRec.id,
                name: guildRec.name,
                serverId: guildRec.serverId,
                flagId: guildRec.flagId,
                hurt: guildRec.score,
                defId: guildRec.rival.id,
                defName: guildRec.rival.name,
                defServerId: guildRec.rival.serverId,
                defFlagId: guildRec.rival.flagId,
                defHurt: guildRec.rival.score,
                result: guildRec.score >= guildRec.rival.score ? 1 : 2,
                startSec: bounds.startSec,
                stopSec: bounds.endSec,
              },
            ];
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15408, {
          l2i3st: list.map((it) => ({
            g2u3ild_id: toInt64Str(it.guildId),
            n2a3me: it.name,
            s2e3rver_id: it.serverId,
            f2l3ag_id: it.flagId,
            h2u3rt: toInt64Str(it.hurt),
            d2e3f_id: toInt64Str(it.defId),
            d2e3f_name: it.defName,
            d2e3f_server_id: it.defServerId,
            d2e3f_flag_id: it.defFlagId,
            d2e3f_hurt: toInt64Str(it.defHurt),
            r2e3sult: it.result,
            s2t3art_sec: it.startSec,
            s2t3op_sec: it.stopSec,
          })),
        });
      },
    },
    {
      id: 15409,
      status: "implemented",
      note: "挑战公会Boss（扣除每日次数/计算Top2总分/发奖/写战报并推送15410）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = ensureBossWeek(ctx, db);
        const resolved = resolvePlayerGuild(ctx);
        const guildRec = ensureBossGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const totalTimes = getBossConst(ctx.config, "daily_times", 10);
        const topCount = Math.max(1, getBossConst(ctx.config, "top_hurt", 2));
        if (st.boss.times >= totalTimes) {
          return fillReply(protocol, 15409, { c2o3de: 0, m2s3g: "今日挑战次数已用完" });
        }

        const brief = safePlayerBrief(ctx.player);
        const heroes = buildPlayerHeroes(ctx.player, ctx.config);
        const fc = playerPowerOf(ctx.player, ctx.config);
        const bossId = clampInt(db.boss.bossId, 1, 8);
        const bossName = getBossNameCfg(ctx.config, bossId)?.s2h3ow_name || "公会首领";
        const roundMax = Math.max(1, getBossConst(ctx.config, "round", 5));
        const replayId = allocReplayId(db);
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: toEngineHeroes(heroes),
          atkFc: fc,
          enemyId: 300010 + bossId,
          enemyFc: Math.max(5000, Math.round(fc * 1.15)),
          monId: 300010 + bossId,
          enemyName: bossName,
          isBoss: true,
          maxRounds: roundMax,
          seed: replayId * 31 + brief.id + st.boss.times * 97,
          playId: replayId,
          battleType: 2,
        });
        const variance = 0.92 + (((st.boss.times * 29 + bounds.sec + brief.id) % 19) / 100);
        const hurt = Math.max(120000, Math.round(sim.totalDamageDealt > 0 ? sim.totalDamageDealt * 30 : fc * 45 * variance));
        const prevTop = st.boss.hits.length > 0 ? Math.max(...st.boss.hits) : 0;
        const isTop = hurt > prevTop ? 1 : 0;

        st.boss.times += 1;
        const cleanHits = st.boss.hits.map((v) => Math.max(0, toNum(v, 0)));
        cleanHits.push(hurt);
        cleanHits.sort((a, b) => b - a);
        const maxHitsKeep = Math.max(topCount, 20);
        if (cleanHits.length > maxHitsKeep) cleanHits.length = maxHitsKeep;
        st.boss.hits = cleanHits;
        st.boss.myScore = cleanHits.slice(0, topCount).reduce((s, v) => s + v, 0);
        st.boss.logs.unshift({
          recordId: sim.playId,
          hurt,
          sec: bounds.sec,
          heroes: heroes.map((h) => ({
            id: h.id,
            baseId: h.baseId,
            stage: h.stage,
            level: h.level,
            star: h.star,
            pos: h.pos,
            linkId: h.linkId || 0,
            linkWeapon: h.linkWeapon || 0,
          })),
        });
        if (st.boss.logs.length > MAX_BOSS_LOGS) st.boss.logs.length = MAX_BOSS_LOGS;

        guildRec.members[String(brief.id)] = {
          id: brief.id,
          name: brief.name,
          serverId: SERVER_ID,
          level: brief.level,
          score: st.boss.myScore,
          show: [],
        };
        guildRec.score = Object.values(guildRec.members).reduce(
          (s, m) => s + (m && typeof m === "object" ? Math.max(0, toNum(m.score, 0)) : 0),
          0,
        );

        const maxMatchLogs = Math.max(1, getBossConst(ctx.config, "match_log_num", 10));
        db.boss.matchLogs.unshift({
          guildId: guildRec.id,
          name: guildRec.name,
          serverId: guildRec.serverId,
          flagId: guildRec.flagId,
          hurt: guildRec.score,
          defId: guildRec.rival.id,
          defName: guildRec.rival.name,
          defServerId: guildRec.rival.serverId,
          defFlagId: guildRec.rival.flagId,
          defHurt: guildRec.rival.score,
          result: guildRec.score >= guildRec.rival.score ? 1 : 2,
          startSec: bounds.startSec,
          stopSec: bounds.endSec,
        });
        if (db.boss.matchLogs.length > maxMatchLogs) db.boss.matchLogs.length = maxMatchLogs;

        const dailyAwardTimes = Math.max(1, getBossConst(ctx.config, "daily_award_times", 2));
        const hitAwards = st.boss.times <= dailyAwardTimes ? [{ id: 10, num: 100 }] : [];
        if (hitAwards.length > 0) grantItems(ctx, hitAwards);

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        if (protocol.s1toc2.has(15410) && typeof ctx.send === "function") {
          const pushPayload = fillReply(protocol, 15410, {
            r2e3sult: sim.resultCode,
            h2u3rt: toInt64Str(hurt),
            i2s3_top: isTop,
            r2e3play_id: toInt64Str(sim.playId),
            o2b3jects: sim.o2b3jects,
            p2_3stat: sim.p2_3stat,
            a2w3ards: hitAwards.map((a) => ({ g2o3ods_id: a.id, n2u3m: String(a.num) })),
            round_end: clampInt(sim.roundEnd, 1, 255),
            round_max: clampInt(sim.roundMax, 1, 255),
          });
          ctx.send(15410, pushPayload);
        }

        if (guildRec.id > 0 && ctx.hub && typeof ctx.hub.sendToGuild === "function") {
          ctx.hub.sendToGuild(guildRec.id, 15406, {
            l2i3st: buildBossRankingList(ctx, db, guildRec),
          }, { excludePlayerId: brief.id });
          ctx.hub.sendToGuild(guildRec.id, 15408, {
            l2i3st: db.boss.matchLogs.slice(0, maxMatchLogs).map((it) => ({
              g2u3ild_id: toInt64Str(it.guildId),
              n2a3me: it.name,
              s2e3rver_id: it.serverId,
              f2l3ag_id: it.flagId,
              h2u3rt: toInt64Str(it.hurt),
              d2e3f_id: toInt64Str(it.defId),
              d2e3f_name: it.defName,
              d2e3f_server_id: it.defServerId,
              d2e3f_flag_id: it.defFlagId,
              d2e3f_hurt: toInt64Str(it.defHurt),
              r2e3sult: it.result,
              s2t3art_sec: it.startSec,
              s2t3op_sec: it.stopSec,
            })),
          }, { excludePlayerId: brief.id });
        }

        return fillReply(protocol, 15409, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 15411,
      status: "implemented",
      note: "标记公会Boss结算弹窗已查看",
      fn(ctx) {
        const { db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        st.boss.isWindows = 1;
        savePlayer(ctx);
        return fillReply(protocol, 15411, { i2s3_windows: 1 });
      },
    },
    {
      id: 15412,
      status: "implemented",
      note: "领取公会Boss个人伤害档位奖励",
      fn(ctx) {
        const id = toNum(ctx.data?.i2d, 0);
        if (id <= 0 || id > 32767) return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "无效奖励ID", i2d: clampInt(id, 0, 32767) });
        const { db } = loadGwDb(ctx.store);
        const bounds = ensureBossWeek(ctx, db);
        const st = getPlayerGwState(ctx, db);
        if (st.boss.claimedAwardIds.includes(id)) {
          return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "奖励已领取", i2d: id });
        }
        const cfgRow = getBossRewardCfg(ctx.config, id);
        if (!cfgRow) {
          return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "奖励配置不存在", i2d: id });
        }
        const awardOpenDay = clampInt(((bounds.seasonNum - 1) % 7) + 1, 1, 7);
        const minDay = toNum(cfgRow.m2i3n_day, 1);
        const maxDay = toNum(cfgRow.m2a3x_day, 999999);
        if (awardOpenDay < minDay || awardOpenDay > maxDay) {
          return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "非当前周期奖励", i2d: id });
        }
        const needHurt = toNum(cfgRow.m2i3n_hurt, 0);
        if (st.boss.myScore < needHurt) {
          return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "伤害不足", i2d: id });
        }
        const rewards = parseGoodsStr(cfgRow.a2w3ard);
        if (rewards.length === 0) {
          return fillReply(protocol, 15412, { c2o3de: 0, m2s3g: "奖励配置为空", i2d: id });
        }
        grantItems(ctx, rewards);
        st.boss.claimedAwardIds.push(id);
        savePlayer(ctx);
        return fillReply(protocol, 15412, { c2o3de: 1, m2s3g: "ok", i2d: id });
      },
    },

    // =========================================================
    // 公会战（gwarctrl.ts — 14 条）
    // =========================================================
    {
      id: 15600,
      status: "implemented",
      note: "公会战赛季信息（段位/星数/轮次/MVP/首达领奖）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = currentSeasonBounds(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const ranks = buildWarRankingList(db, warRec);
        const myRank = ranks.find((r) => r.g2u3ild_id === toInt64Str(warRec.id))?.r2a3nk || ranks.length;
        const rate = warRec.totalCount > 0 ? Math.round((warRec.winCount / warRec.totalCount) * 1000) : 1000;
        const topMem = Object.values(warRec.memberLogs || {})
          .filter((m) => m && typeof m === "object")
          .sort((a, b) => toNum(b.star, 0) - toNum(a.star, 0) || toNum(b.fc, 0) - toNum(a.fc, 0))[0];
        const claimedSteps = [...new Set(st.war.claimedSteps.map((s) => clampInt(s, 0, 15)).filter((s) => s >= 2))];
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15600, {
          s2e3ason: clampInt(bounds.seasonNum, 1, 127),
          t2u3rn: clampInt(bounds.turn, 1, 127),
          s2t3ate: 2, // 进行中
          s2t3ep: resolveValidDanStep(ctx.config, warRec.step),
          s2t3ar: clampInt(warRec.star, 0, 32767),
          m2v3p_id: toInt64Str(topMem ? topMem.id : brief.id),
          m2v3p_name: topMem ? (topMem.name || brief.name) : brief.name,
          m2v3p_show: [],
          i2s3_join: 1,
          g2a3in_first: claimedSteps.map((s) => ({ s2t3ep: s })),
          r2a3te: clampInt(rate, 0, 1000),
          c2o3ntine: clampInt(warRec.contine, 0, 127),
          s2e3ason_start: bounds.startSec,
          s2e3ason_over: bounds.seasonOverSec,
          r2a3nk: clampInt(myRank, 1, 32767),
          i2s3_max_turn: bounds.turn >= 5 ? 1 : 0,
          i2s3_turn_show: 0,
          i2s3_season_show: 0,
          i2s3_cross: 0,
        });
      },
    },
    {
      id: 15601,
      status: "implemented",
      note: "公会战战场地图（双方据点/剩余攻击与演练次数/推荐据点）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = currentSeasonBounds(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const recPoint = warRec.enemyGuild.points.find((p) => p.destroyCount < p.maxStar) || warRec.enemyGuild.points[0];
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15601, {
          t2u3rn: clampInt(bounds.turn, 1, 127),
          s2t3ate: 2,
          c2o3unt_down: Math.max(0, bounds.endSec - bounds.sec),
          a2t3k_count: clampInt(st.war.atkCount, 0, 10),
          t2r3y_count: clampInt(st.war.tryCount, 0, 10),
          o2b3ject_list: [
            buildWarMapObject(warRec, true),
            buildWarMapObject(warRec.enemyGuild, false),
          ],
          i2s3_join: 1,
          j2o3in_count: clampInt(resolved.guild.members.length || 1, 1, 127),
          i2s3_max_turn: bounds.turn >= 5 ? 1 : 0,
          i2s3_turn_show: 0,
          i2s3_season_show: 0,
          r2e3commend_point: recPoint ? recPoint.pointId : 1,
          i2s3_cross: 0,
        });
      },
    },
    {
      id: 15602,
      status: "implemented",
      note: "查看公会战据点详情（阵容/战力/防守摘要）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        // 客户端约定 quirk（gwarctrl.ts bc1p15602r）：i2s3_self === 1 打开敌方据点，0 打开己方据点
        const isSelf = toNum(ctx.data?.i2s3_self, 0) === 0 ? 0 : 1;
        const pointId = toNum(ctx.data?.p2o3int_id, 1);
        const rawPts = isSelf === 1 ? warRec.enemyGuild?.points : warRec.selfPoints;
        const pts = Array.isArray(rawPts) ? rawPts.filter((p) => p && typeof p === "object") : [];
        const point = pts.find((p) => p.pointId === pointId) || pts[0];
        saveGlobalDb(ctx.store, acc);
        if (!point) {
          return fillReply(protocol, 15602, { i2s3_self: isSelf, p2o3int_id: clampInt(pointId, 1, 127) });
        }
        const heroes = Array.isArray(point.heroes) ? point.heroes.filter((h) => h && typeof h === "object").slice(0, 6) : [];
        const defLogs = Array.isArray(point.defLogs) ? point.defLogs.filter((lg) => lg && typeof lg === "object").slice(0, 5) : [];
        return fillReply(protocol, 15602, {
          i2s3_self: isSelf,
          p2o3int_id: clampInt(point.pointId, 1, 127),
          p2o3int_name: point.name || "",
          f2c: toInt64Str(Math.max(0, toNum(point.fc, 0))),
          s2e3rver_id: toNum(point.serverId, SERVER_ID),
          s2h3ow: Array.isArray(point.show) ? point.show : [],
          h2e3ro_list: heroes.map((h, i) => ({
            i2d: toNum(h.id, i + 1),
            b2a3se_id: toNum(h.baseId, 0),
            s2t3age: clampInt(h.stage, 0, 32767),
            l2e3vel: clampInt(h.level, 1, 32767),
            s2t3ar: clampInt(h.star, 0, 255),
            p2o3s: clampInt(h.pos || i + 1, 1, 6),
            e2x3tra_attr: [],
          })),
          d2e3f_log: defLogs.map((lg, idx) => ({
            r2a3nk: idx + 1,
            n2a3me: lg.attacker?.name || "未知",
          })),
          m2e3n_id: toInt64Str(point.playerId),
          d2e3story_count: clampInt(point.destroyCount, 0, 127),
          l2e3vel: clampInt(point.level, 1, 32767),
        });
      },
    },
    {
      id: 15603,
      status: "implemented",
      note: "公会战据点防守战报",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        // 与 15602 保持同一客户端约定：i2s3_self === 1 为敌方据点，0 为己方据点
        const isSelf = toNum(ctx.data?.i2s3_self, 0) === 0 ? 0 : 1;
        const pointId = toNum(ctx.data?.p2o3int_id, 1);
        const rawPts = isSelf === 1 ? warRec.enemyGuild?.points : warRec.selfPoints;
        const pts = Array.isArray(rawPts) ? rawPts.filter((p) => p && typeof p === "object") : [];
        const point = pts.find((p) => p.pointId === pointId) || pts[0];
        const mkObj = (group, rawWho) => {
          const who = rawWho && typeof rawWho === "object" ? rawWho : {};
          const heroes = Array.isArray(who.heroes) ? who.heroes.filter((h) => h && typeof h === "object").slice(0, 6) : [];
          return {
            g2r3oup: group,
            i2d: toInt64Str(who.id),
            l2e3vel: clampInt(who.level, 1, 32767),
            n2a3me: who.name || "未知",
            f2c: toInt64Str(Math.max(0, toNum(who.fc, 0))),
            s2e3rver_id: toNum(who.serverId, SERVER_ID),
            s2h3ow: [],
            h2e3ros: heroes.map((h, i) => ({
              b2a3se_id: toNum(h.baseId, 0),
              l2e3vel: clampInt(h.level, 1, 32767),
              s2t3ar: clampInt(h.star, 0, 32767),
              p2o3s: clampInt(h.pos || i + 1, 1, 6),
              f2c: toInt64Str(Math.max(0, toNum(h.fc, 0))),
              f2a3shion_id: toNum(h.fashionId, 0),
              e2x3tra_attr: [],
            })),
            p2o3st: clampInt(who.post || 20, 0, 32767),
          };
        };
        saveGlobalDb(ctx.store, acc);
        const defLogs = point && Array.isArray(point.defLogs)
          ? point.defLogs.filter((lg) => lg && typeof lg === "object")
          : [];
        return fillReply(protocol, 15603, {
          l2o3g_list: defLogs.map((lg) => ({
            r2e3sult: clampInt(lg.result, 0, 127),
            r2e3cord_id: toInt64Str(lg.recordId),
            o2b3ject_list: [mkObj(1, lg.attacker), mkObj(2, lg.defender)],
          })),
        });
      },
    },
    {
      id: 15604,
      status: "implemented",
      note: "公会战成员汇总进攻日志",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const list = Object.values(warRec.memberLogs || {})
          .filter((m) => m && typeof m === "object")
          .sort((a, b) => toNum(b.star, 0) - toNum(a.star, 0) || toNum(b.fc, 0) - toNum(a.fc, 0) || toNum(a.id, 0) - toNum(b.id, 0))
          .map((m, idx) => ({
            i2d: toInt64Str(m.id),
            l2e3vel: clampInt(m.level, 1, 32767),
            n2a3me: m.name || `成员${m.id}`,
            f2c: toInt64Str(Math.max(0, toNum(m.fc, 0))),
            r2a3nk: idx + 1,
            s2e3rver_id: toNum(m.serverId, SERVER_ID),
            s2h3ow: [],
            s2t3ar: clampInt(m.star, 0, 32767),
            m2e3m_log: (Array.isArray(m.logs) ? m.logs : [])
              .filter((lg) => lg && typeof lg === "object")
              .map((lg) => ({
                p2o3int_id: clampInt(lg.pointId, 1, 127),
                p2o3int_name: lg.pointName || "",
                s2t3ar: clampInt(lg.star, 0, 32767),
                s2c3ore: clampInt(lg.score, 0, 32767),
              })),
          }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15604, { l2o3g_list: list });
      },
    },
    {
      id: 15605,
      status: "implemented",
      note: "公会战进攻流水日志",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15605, {
          l2o3g_list: (Array.isArray(warRec.atkLogs) ? warRec.atkLogs : [])
            .filter((lg) => lg && typeof lg === "object")
            .map((lg) => ({
              i2d: toInt64Str(lg.id),
              l2e3vel: clampInt(lg.level, 1, 32767),
              n2a3me: lg.name || `成员${lg.id}`,
              f2c: toInt64Str(Math.max(0, toNum(lg.fc, 0))),
              s2e3rver_id: toNum(lg.serverId, SERVER_ID),
              s2h3ow: [],
              p2o3int_id: clampInt(lg.pointId, 1, 127),
              p2o3int_name: lg.pointName || "",
              s2t3ar: clampInt(lg.star, 0, 32767),
              s2c3ore: clampInt(lg.score, 0, 32767),
            })),
        });
      },
    },
    {
      id: 15606,
      status: "implemented",
      note: "进攻敌方据点（支持演练type=0与正式进攻type=1，推送15607）",
      fn(ctx) {
        const pointId = toNum(ctx.data?.p2o3int_id, 0);
        const campType = toNum(ctx.data?.c2a3mp_type, 0);
        const atkType = toNum(ctx.data?.a2t3k_type, 1);
        if (atkType !== 0 && atkType !== 1) {
          return fillReply(protocol, 15606, {
            p2o3int_id: clampInt(pointId, 0, 127),
            c2a3mp_type: clampInt(campType, 0, 127),
            a2t3k_type: clampInt(atkType, 0, 127),
            r2e3s: 0,
            m2s3g: "无效攻击类型",
          });
        }
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const point = warRec.enemyGuild.points.find((p) => p && p.pointId === pointId);
        if (!point) {
          return fillReply(protocol, 15606, {
            p2o3int_id: clampInt(pointId, 0, 127),
            c2a3mp_type: clampInt(campType, 0, 127),
            a2t3k_type: clampInt(atkType, 0, 127),
            r2e3s: 0,
            m2s3g: "据点不存在",
          });
        }
        const isTry = atkType === 0;
        if (isTry) {
          if (st.war.tryCount <= 0) {
            return fillReply(protocol, 15606, {
              p2o3int_id: pointId,
              c2a3mp_type: campType,
              a2t3k_type: atkType,
              r2e3s: 0,
              m2s3g: "演练次数不足",
            });
          }
          st.war.tryCount -= 1;
        } else {
          if (st.war.atkCount <= 0) {
            return fillReply(protocol, 15606, {
              p2o3int_id: pointId,
              c2a3mp_type: campType,
              a2t3k_type: atkType,
              r2e3s: 0,
              m2s3g: "进攻次数不足",
            });
          }
          st.war.atkCount -= 1;
        }

        const brief = safePlayerBrief(ctx.player);
        const atkHeroes = buildPlayerHeroes(ctx.player, ctx.config);
        const atkFc = playerPowerOf(ctx.player, ctx.config);
        const pcfg = getRacePointCfg(ctx.config, point.pointId);
        const maxStar = Math.max(1, toNum(pcfg?.s2t3ar, point.maxStar || 5));
        const baseScore = Math.max(10, toNum(pcfg?.s2c3ore, point.score || 50));
        const ratio = atkFc / Math.max(1, point.fc);
        const replayId = allocReplayId(db);
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: toEngineHeroes(atkHeroes),
          atkFc,
          defHeroes: toEngineHeroes(point.heroes),
          enemyId: point.playerId,
          enemyName: point.name,
          enemyFc: point.fc,
          isBoss: false,
          maxRounds: 15,
          seed: replayId * 37 + brief.id + point.pointId * 13,
          playId: replayId,
          battleType: 1,
        });
        const result = sim.win ? 1 : 2;
        const star = result === 1
          ? (ratio >= 1.0 ? maxStar : Math.max(1, Math.round(maxStar * Math.min(1, ratio))))
          : Math.max(0, Math.floor(maxStar * 0.25));
        const score = Math.max(0, Math.round((baseScore * star) / maxStar));
        const awards = parseRaceGoods(getRaceConst(ctx.config, "b2a3ttle_award", "[{23, 70}]"));

        const battleInfo = {
          pointId: point.pointId,
          pointName: point.name,
          star,
          score,
          awards: awards.length > 0 ? awards : [{ id: 23, num: 70 }],
          atkType,
          replayId: sim.playId,
          result,
          atkFc,
        };

        if (isTry) {
          st.war.pendingTry = battleInfo;
        } else {
          st.war.pendingTry = null;
          applyWarAttackResult(ctx, db, warRec, st, battleInfo);
        }

        const battlePacket = fillReply(protocol, 15607, {
          p2o3int_id: point.pointId,
          p2o3int_name: point.name,
          s2t3ar: star,
          s2c3ore: score,
          a2w3ard: battleInfo.awards.map((a) => ({ b2a3se_id: a.id, n2u3m: a.num })),
          a2t3k_count: st.war.atkCount,
          t2r3y_count: st.war.tryCount,
          a2t3k_type: atkType,
          r2e3play_id: toInt64Str(sim.playId),
          b2a3ttle_type: 1,
          r2e3sult: result,
          r2o3und_end: clampInt(sim.roundEnd, 1, 255),
          r2o3und_max: clampInt(sim.roundMax, 1, 255),
          o2b3jects: sim.o2b3jects,
          p2_3stat: sim.p2_3stat,
        });
        st.war.lastBattle = battlePacket;

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        if (typeof ctx.send === "function") ctx.send(15607, battlePacket);
        if (!isTry && warRec.id > 0 && ctx.hub && typeof ctx.hub.sendToGuild === "function") {
          ctx.hub.sendToGuild(warRec.id, 15605, {
            l2o3g_list: (Array.isArray(warRec.atkLogs) ? warRec.atkLogs : [])
              .filter((lg) => lg && typeof lg === "object")
              .map((lg) => ({
                i2d: toInt64Str(lg.id),
                l2e3vel: clampInt(lg.level, 1, 32767),
                n2a3me: lg.name || `成员${lg.id}`,
                f2c: toInt64Str(Math.max(0, toNum(lg.fc, 0))),
                s2e3rver_id: toNum(lg.serverId, SERVER_ID),
                s2h3ow: [],
                p2o3int_id: clampInt(lg.pointId, 1, 127),
                p2o3int_name: lg.pointName || "",
                s2t3ar: clampInt(lg.star, 0, 32767),
                s2c3ore: clampInt(lg.score, 0, 32767),
              })),
          }, { excludePlayerId: brief.id });
          ctx.hub.sendToGuild(warRec.id, 15609, {
            g2u3ild_list: buildWarRankingList(db, warRec),
          }, { excludePlayerId: brief.id });
        }
        return fillReply(protocol, 15606, {
          p2o3int_id: point.pointId,
          c2a3mp_type: clampInt(campType, 0, 127),
          a2t3k_type: clampInt(atkType, 0, 127),
          r2e3s: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 15607,
      status: "implemented",
      note: "公会战最近一次战斗回包/推送",
      fn(ctx) {
        const { db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        if (st.war.lastBattle && typeof st.war.lastBattle === "object") {
          return fillReply(protocol, 15607, {
            ...st.war.lastBattle,
            a2t3k_count: st.war.atkCount,
            t2r3y_count: st.war.tryCount,
          });
        }
        return fillReply(protocol, 15607, {
          a2t3k_count: st.war.atkCount,
          t2r3y_count: st.war.tryCount,
        });
      },
    },
    {
      id: 15608,
      status: "implemented",
      note: "保存演练战果为正式进攻记录",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        if (st.war.pendingTry && typeof st.war.pendingTry === "object") {
          if (st.war.atkCount <= 0) {
            return fillReply(protocol, 15608, { r2e3s: 0, m2s3g: "进攻次数不足" });
          }
          st.war.atkCount -= 1;
          const pending = st.war.pendingTry;
          st.war.pendingTry = null;
          applyWarAttackResult(ctx, db, warRec, st, pending);
          saveGlobalDb(ctx.store, acc);
          savePlayer(ctx);
          if (warRec.id > 0 && ctx.hub && typeof ctx.hub.sendToGuild === "function") {
            const brief = safePlayerBrief(ctx.player);
            ctx.hub.sendToGuild(warRec.id, 15605, {
              l2o3g_list: (Array.isArray(warRec.atkLogs) ? warRec.atkLogs : [])
                .filter((lg) => lg && typeof lg === "object")
                .map((lg) => ({
                  i2d: toInt64Str(lg.id),
                  l2e3vel: clampInt(lg.level, 1, 32767),
                  n2a3me: lg.name || `成员${lg.id}`,
                  f2c: toInt64Str(Math.max(0, toNum(lg.fc, 0))),
                  s2e3rver_id: toNum(lg.serverId, SERVER_ID),
                  s2h3ow: [],
                  p2o3int_id: clampInt(lg.pointId, 1, 127),
                  p2o3int_name: lg.pointName || "",
                  s2t3ar: clampInt(lg.star, 0, 32767),
                  s2c3ore: clampInt(lg.score, 0, 32767),
                })),
            }, { excludePlayerId: brief.id });
            ctx.hub.sendToGuild(warRec.id, 15609, {
              g2u3ild_list: buildWarRankingList(db, warRec),
            }, { excludePlayerId: brief.id });
          }
        }
        return fillReply(protocol, 15608, { r2e3s: 1, m2s3g: "ok" });
      },
    },
    {
      id: 15609,
      status: "implemented",
      note: "公会战赛季排行榜",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15609, {
          g2u3ild_list: buildWarRankingList(db, warRec),
        });
      },
    },
    {
      id: 15610,
      status: "implemented",
      note: "公会战赛季结算摘要",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = currentSeasonBounds(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const ranks = buildWarRankingList(db, warRec);
        const myRank = ranks.find((r) => r.g2u3ild_id === toInt64Str(warRec.id))?.r2a3nk || ranks.length;
        const rate = warRec.totalCount > 0 ? Math.round((warRec.winCount / warRec.totalCount) * 1000) : 1000;
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15610, {
          t2u3rn: clampInt(bounds.turn, 1, 127),
          r2a3nk: clampInt(myRank, 1, 32767),
          s2t3ep: clampInt(warRec.step, 1, 15),
          s2t3ar: clampInt(warRec.star, 0, 32767),
          r2a3te: clampInt(rate, 0, 1000),
        });
      },
    },
    {
      id: 15612,
      status: "implemented",
      note: "领取公会战段位首达奖励",
      fn(ctx) {
        const rawStep = toNum(ctx.data?.s2t3ep, 0);
        const maxStep = Math.max(2, toNum(getRaceConst(ctx.config, "m2a3x_step", 15), 15));
        if (rawStep < 2 || rawStep > maxStep) {
          return fillReply(protocol, 15612, { s2t3ep: clampInt(rawStep, 0, 127), r2e3s: 0, m2s3g: "无效段位奖励" });
        }
        const reqStep = rawStep;
        const { acc, db } = loadGwDb(ctx.store);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        if (st.war.claimedSteps.includes(reqStep)) {
          return fillReply(protocol, 15612, { s2t3ep: reqStep, r2e3s: 0, m2s3g: "段位奖励已领取" });
        }
        if (warRec.step < reqStep) {
          return fillReply(protocol, 15612, { s2t3ep: reqStep, r2e3s: 0, m2s3g: "尚未达成该段位" });
        }
        const danCfg = getRaceDanCfg(ctx.config, reqStep);
        const rewards = parseRaceGoods(danCfg.f2i3rst_award);
        if (rewards.length === 0) {
          return fillReply(protocol, 15612, { s2t3ep: reqStep, r2e3s: 0, m2s3g: "无首达奖励" });
        }
        grantItems(ctx, rewards);
        st.war.claimedSteps.push(reqStep);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15612, { s2t3ep: reqStep, r2e3s: 1, m2s3g: "ok" });
      },
    },
    {
      id: 15613,
      status: "implemented",
      note: "公会战单轮结算结果",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = currentSeasonBounds(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const rival = warRec.enemyGuild;
        const result = warRec.turnStar > rival.turnStar ? 1 : (warRec.turnStar === rival.turnStar ? 0 : 2);
        const ranks = buildWarRankingList(db, warRec);
        const myRank = ranks.find((r) => r.g2u3ild_id === toInt64Str(warRec.id))?.r2a3nk || 1;
        const rivalRank = ranks.find((r) => r.g2u3ild_id === toInt64Str(rival.id))?.r2a3nk || 2;
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15613, {
          t2u3rn: clampInt(bounds.turn, 1, 127),
          r2e3sult: result,
          o2b3ject: [
            {
              g2u3ild_id: toInt64Str(warRec.id),
              s2e3rver_id: warRec.serverId,
              n2a3me: warRec.name,
              s2t3ep: clampInt(warRec.step, 1, 15),
              s2t3ar: clampInt(warRec.star, 0, 32767),
              f2l3ag_id: warRec.flagId,
              f2c: toInt64Str(warRec.fc),
              o2l3d_rank: myRank,
              r2a3nk: myRank,
              a2t3k_count: warRec.curAtk,
            },
            {
              g2u3ild_id: toInt64Str(rival.id),
              s2e3rver_id: rival.serverId,
              n2a3me: rival.name,
              s2t3ep: clampInt(rival.step, 1, 15),
              s2t3ar: clampInt(rival.star, 0, 32767),
              f2l3ag_id: rival.flagId,
              f2c: toInt64Str(rival.fc),
              o2l3d_rank: rivalRank,
              r2a3nk: rivalRank,
              a2t3k_count: rival.curAtk,
            },
          ],
        });
      },
    },
    {
      id: 15614,
      status: "implemented",
      note: "领取公会战轮空/轮次奖励",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = currentSeasonBounds(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const warRec = ensureWarGuildRecord(ctx, db, resolved);
        const st = getPlayerGwState(ctx, db);
        const turnKey = `${bounds.seasonNum}_${bounds.turn}`;
        if (st.war.claimedTurnKeys.includes(turnKey)) {
          return fillReply(protocol, 15614, { r2e3s: 0, m2s3g: "本轮奖励已领取" });
        }
        const danCfg = getRaceDanCfg(ctx.config, warRec.step);
        const rival = warRec.enemyGuild;
        const field = warRec.turnStar > rival.turnStar
          ? "w2i3n_award"
          : (warRec.turnStar === rival.turnStar ? "d2r3aw_award" : "f2a3il_award");
        const rewards = parseRaceGoods(danCfg[field]);
        grantItems(ctx, rewards);
        st.war.claimedTurnKeys.push(turnKey);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15614, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // =========================================================
    // 公会竞技场 / 巅峰赛（gwarctrl.ts — 10 条）
    // =========================================================
    {
      id: 15631,
      status: "implemented",
      note: "公会竞技场晋级公会列表",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = ensureArenaWeek(ctx, db);
        const guilds = buildArenaGuildList(ctx);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15631, {
          l2i3st: guilds.map((g) => ({
            g2u3ild_id: toInt64Str(g.id),
            s2r3v_id: g.serverId,
            n2a3me: g.name,
            f2l3ag_id: clampInt(g.flagId, 1, 127),
            r2a3nk: clampInt(g.rank, 1, 127),
          })),
          s2t3art_sec: bounds.startSec,
        });
      },
    },
    {
      id: 15632,
      status: "implemented",
      note: "公会竞技场本公会成员出战阵容与顺序",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        ensureArenaWeek(ctx, db);
        const resolved = resolvePlayerGuild(ctx);
        const list = getMemberArenaList(ctx, db, resolved);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15632, { l2i3st: list });
      },
    },
    {
      id: 15633,
      status: "implemented",
      note: "调整公会竞技场成员出战顺序并持久化",
      fn(ctx) {
        const targetId = toNum(ctx.data?.t2a3r_id, 0);
        const newPos = toNum(ctx.data?.g2u3ild_pos, 0);
        const maxMem = getArenaConst(ctx.config, "b2a3ttle_member", 20);
        if (targetId <= 0 || newPos < 1 || newPos > maxMem) {
          return fillReply(protocol, 15633, { r2e3s: 0, m2s3g: "参数无效" });
        }
        const { acc, db } = loadGwDb(ctx.store);
        ensureArenaWeek(ctx, db);
        const resolved = resolvePlayerGuild(ctx);
        if (resolved.guild.id > 0) {
          const meId = safePlayerBrief(ctx.player).id;
          const meMem = (resolved.guild.members || []).find((m) => toNum(m.playerId, 0) === meId);
          if (!meMem || toNum(meMem.post, 0) < 80) {
            return fillReply(protocol, 15633, { r2e3s: 0, m2s3g: "权限不足" });
          }
        }
        const currentList = getMemberArenaList(ctx, db, resolved);
        const target = currentList.find((m) => toNum(m.p2l3ayer_id, 0) === targetId);
        if (!target) {
          return fillReply(protocol, 15633, { r2e3s: 0, m2s3g: "成员不存在" });
        }
        const posMap = {};
        for (const m of currentList) {
          posMap[String(toNum(m.p2l3ayer_id, 0))] = m.g2u3ild_pos;
        }
        const oldPos = posMap[String(targetId)];
        const occupant = currentList.find((m) => toNum(m.p2l3ayer_id, 0) !== targetId && m.g2u3ild_pos === newPos);
        posMap[String(targetId)] = newPos;
        if (occupant) {
          posMap[String(toNum(occupant.p2l3ayer_id, 0))] = oldPos;
        }
        db.arena.guildPos[resolved.key] = posMap;
        saveGlobalDb(ctx.store, acc);
        if (resolved.guild.id > 0 && ctx.hub && typeof ctx.hub.sendToGuild === "function") {
          ctx.hub.sendToGuild(resolved.guild.id, 15632, {
            l2i3st: getMemberArenaList(ctx, db, resolved),
          }, { excludePlayerId: safePlayerBrief(ctx.player).id });
        }
        return fillReply(protocol, 15633, { r2e3s: 1, m2s3g: "ok" });
      },
    },
    {
      id: 15635,
      status: "implemented",
      note: "公会竞技场竞猜面板与实时赔率",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        const view = buildGuessMatchView(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 15635, {
          c2u3r_num: clampInt(st.arena.guessCoin, 0, 32767),
          r2o3om: clampInt(view.room, 1, 127),
          g2u3ess_id: toInt64Str(view.bet ? view.bet.guildId : 0),
          n2u3m: clampInt(view.bet ? view.bet.num : 0, 0, 32767),
          l2i3st: view.pair.map((g) => {
            const o = view.odds[String(g.id)] || { rate: 180, totalNum: 0 };
            return {
              g2u3ild_id: toInt64Str(g.id),
              s2r3v_id: g.serverId,
              n2a3me: g.name,
              f2l3ag_id: clampInt(g.flagId, 1, 127),
              f2c: toInt64Str(g.fc),
              r2a3te: clampInt(o.rate, 100, 32767),
              t2o3tal_num: clampInt(o.totalNum, 0, 32767),
            };
          }),
        });
      },
    },
    {
      id: 15636,
      status: "implemented",
      note: "公会竞技场竞猜下注（校验余额/上限/更新赔率并推送15642）",
      fn(ctx) {
        const guildId = toNum(ctx.data?.g2u3ild_id, 0);
        const num = toNum(ctx.data?.n2u3m, 0);
        const maxNum = getArenaConst(ctx.config, "g2u3ess_max_num", 1000);
        if (guildId <= 0 || num <= 0) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "参数无效", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        if (num > maxNum) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "超过单次下注上限", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        const { acc, db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        const view = buildGuessMatchView(ctx, db, st);
        if (!view.target || view.pair.length < 2) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "当前无竞猜场次", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        const chosen = view.pair.find((g) => g.id === guildId);
        if (!chosen) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "目标公会不在本场竞猜中", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        const betKey = `${view.stage}_${view.room}`;
        const prevBet = st.arena.bets[betKey] && typeof st.arena.bets[betKey] === "object"
          ? st.arena.bets[betKey]
          : null;
        if (prevBet && toNum(prevBet.guildId, 0) !== guildId) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "本场已押注其他公会", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        const prevNum = Math.max(0, toNum(prevBet?.num, 0));
        if (prevNum + num > maxNum) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "超过本场下注上限", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }
        if (st.arena.guessCoin < num) {
          return fillReply(protocol, 15636, { r2e3s: 0, m2s3g: "竞猜币不足", g2u3ild_id: toInt64Str(guildId), n2u3m: 0 });
        }

        st.arena.guessCoin -= num;
        const totalBet = prevNum + num;
        const poolKey = `${view.stage}_${view.room}_${guildId}`;
        db.arena.guessPool[poolKey] = Math.max(0, toNum(db.arena.guessPool[poolKey], 0)) + num;
        const newOdds = computeOdds(db, view.stage, view.room, view.pair[0], view.pair[1]);
        const rate = newOdds[String(guildId)]?.rate || 180;

        st.arena.bets[betKey] = { stage: view.stage, room: view.room, guildId, num: totalBet, rate };
        const existingHist = st.arena.history.find((h) => h && h.stage === view.stage && h.room === view.room);
        if (existingHist) {
          existingHist.num = totalBet;
          existingHist.guildId = guildId;
          existingHist.rate = rate;
        } else {
          st.arena.history.unshift({
            stage: view.stage,
            room: view.room,
            guildId,
            num: totalBet,
            rate,
            guilds: view.pair.map((g) => ({
              id: g.id,
              serverId: g.serverId,
              name: g.name,
              flagId: g.flagId,
              fc: g.fc,
              isWin: g.id === view.target.winId ? 1 : 0,
            })),
          });
        }
        if (st.arena.history.length > 20) st.arena.history.length = 20;

        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        if (protocol.s1toc2.has(15642)) {
          const oddsPayload = fillReply(protocol, 15642, {
            l2i3st: view.pair.map((g) => {
              const o = newOdds[String(g.id)] || { rate: 180, totalNum: 0 };
              return {
                g2u3ild_id: toInt64Str(g.id),
                r2a3te: clampInt(o.rate, 100, 32767),
                t2o3tal_num: clampInt(o.totalNum, 0, 32767),
              };
            }),
          });
          if (typeof ctx.send === "function") ctx.send(15642, oddsPayload);
          if (ctx.hub && typeof ctx.hub.broadcast === "function") {
            ctx.hub.broadcast(15642, oddsPayload, { excludePlayerId: safePlayerBrief(ctx.player).id });
          }
        }

        return fillReply(protocol, 15636, {
          r2e3s: 1,
          m2s3g: "ok",
          g2u3ild_id: toInt64Str(guildId),
          n2u3m: clampInt(totalBet, 0, 32767),
        });
      },
    },
    {
      id: 15637,
      status: "implemented",
      note: "我的竞猜记录列表",
      fn(ctx) {
        const { db } = loadGwDb(ctx.store);
        const st = getPlayerGwState(ctx, db);
        return fillReply(protocol, 15637, {
          l2i3st: st.arena.history
            .filter((h) => h && typeof h === "object")
            .map((h) => ({
              s2t3age: clampInt(h.stage, 0, 127),
              r2o3om: clampInt(h.room, 1, 127),
              n2u3m: clampInt(h.num, 0, 32767),
              i2s3_guess: 1,
              r2a3te: clampInt(h.rate, 100, 32767),
              l2i3st: (Array.isArray(h.guilds) ? h.guilds : [])
                .filter((g) => g && typeof g === "object")
                .map((g) => ({
                  g2u3ild_id: toInt64Str(g.id),
                  s2r3v_id: toNum(g.serverId, SERVER_ID),
                  n2a3me: g.name || "",
                  f2l3ag_id: clampInt(g.flagId, 1, 127),
                  f2c: toInt64Str(Math.max(0, toNum(g.fc, 0))),
                  i2s3_win: g.isWin ? 1 : 0,
                })),
            })),
        });
      },
    },
    {
      id: 15638,
      status: "implemented",
      note: "对阵战报详情（按赛段/房间精确匹配并持久化多轮车轮战阵容与胜负，支持真实成员与已删角色容错）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        ensureArenaWeek(ctx, db);
        const stage = toNum(ctx.data?.s2t3age, db.arena.stage);
        const room = toNum(ctx.data?.r2o3om, 1);
        const clientTag = toNum(ctx.data?.c2l3ient, 1);
        const match = db.arena.matches.find((m) => m && m.stage === stage && m.room === room);
        if (!match || !Array.isArray(match.guilds) || match.guilds.length < 2) {
          saveGlobalDb(ctx.store, acc);
          return fillReply(protocol, 15638, {
            c2l3ient: clampInt(clientTag, 0, 127),
            s2t3age: clampInt(stage, 0, 127),
            r2o3om: clampInt(room, 0, 127),
            w2i3n_id: "0~0",
            g2u3ild: [],
            r2e3cord: [],
          });
        }
        const records = ensureArenaMatchRecords(ctx, db, match);
        const counts = Array.isArray(match.counts) ? match.counts : [1, 1];
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15638, {
          c2l3ient: clampInt(clientTag, 0, 127),
          s2t3age: clampInt(match.stage, 0, 127),
          r2o3om: clampInt(match.room, 1, 127),
          w2i3n_id: toInt64Str(match.winId),
          g2u3ild: match.guilds.map((g, idx) => ({
            i2d: toInt64Str(g.id),
            n2a3me: g.name || `公会${g.id}`,
            f2l3ag_id: clampInt(g.flagId, 1, 127) || 1,
            s2r3v_id: clampInt(g.serverId, 1, 32767) || SERVER_ID,
            n2u3m: clampInt(counts[idx] || 1, 1, 127),
            f2c: toInt64Str(Math.max(1000, toNum(g.fc, 1000))),
          })),
          r2e3cord: records
            .filter((r) => r && typeof r === "object")
            .map((r) => {
              const atk = r.atk && typeof r.atk === "object" ? r.atk : {};
              const def = r.def && typeof r.def === "object" ? r.def : {};
              return {
                l2o3op: clampInt(r.loop, 1, 127),
                r2e3cord_id: toInt64Str(r.recordId),
                w2i3n_id: toInt64Str(r.winId),
                a2k3t_id: toInt64Str(atk.id),
                a2k3t_name: atk.name || "未知",
                a2k3t_lev: clampInt(atk.lev, 1, 32767),
                a2k3t_officer: clampInt(atk.officer, 0, 127),
                a2k3t_srv_id: toNum(atk.srvId, SERVER_ID),
                a2k3t_show: Array.isArray(atk.show) ? atk.show : [],
                a2k3t_fc: toInt64Str(Math.max(0, toNum(atk.fc, 0))),
                a2k3t_hero: (Array.isArray(atk.heroes) ? atk.heroes : []).filter((h) => h && typeof h === "object"),
                a2k3t_beast: [],
                a2k3t_lover: [],
                d2e3f_id: toInt64Str(def.id),
                d2e3f_name: def.name || "未知",
                d2e3f_lev: clampInt(def.lev, 1, 32767),
                d2e3f_officer: clampInt(def.officer, 0, 127),
                d2e3f_srv_id: toNum(def.srvId, SERVER_ID),
                d2e3f_show: Array.isArray(def.show) ? def.show : [],
                d2e3f_fc: toInt64Str(Math.max(0, toNum(def.fc, 0))),
                d2e3f_hero: (Array.isArray(def.heroes) ? def.heroes : []).filter((h) => h && typeof h === "object"),
                d2e3f_beast: [],
                d2e3f_lover: [],
              };
            }),
        });
      },
    },
    {
      id: 15639,
      status: "implemented",
      note: "公会竞技场赛程对阵表（完整单服8强→半决赛→季军赛/决赛淘汰赛签表与一致性晋级结果）",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        ensureArenaWeek(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15639, {
          l2i3st: db.arena.matches
            .filter((m) => m && typeof m === "object")
            .map((m) => ({
              w2i3n_id: toInt64Str(m.winId),
              s2t3age: clampInt(m.stage, 0, 127),
              r2o3om: clampInt(m.room, 1, 127),
              b2a3ttle: (Array.isArray(m.guilds) ? m.guilds : [])
                .filter((g) => g && typeof g === "object")
                .map((g) => ({
                  i2d: toInt64Str(g.id),
                  n2a3me: g.name || `公会${g.id}`,
                  f2l3ag_id: clampInt(g.flagId, 1, 127) || 1,
                  s2r3v_id: clampInt(g.serverId, 1, 32767) || SERVER_ID,
                })),
            })),
        });
      },
    },
    {
      id: 15640,
      status: "implemented",
      note: "公会竞技场赛程阶段与状态时间戳",
      fn(ctx) {
        const { acc, db } = loadGwDb(ctx.store);
        const bounds = ensureArenaWeek(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 15640, {
          s2t3age: clampInt(db.arena.stage, 0, 8),
          s2t3atus: clampInt(db.arena.status, 0, 2),
          s2t3atus_sec: bounds.sec + getArenaConst(ctx.config, "g2u3ess_time", 180),
          s2t3art_sec: bounds.startSec,
          s2h3ow_sec: bounds.sec + DAY_SEC,
        });
      },
    },
    {
      id: 15641,
      status: "implemented",
      note: "查看公会竞技场指定公会资料与成员列表（p2o3st 保留真实职位）",
      fn(ctx) {
        const reqGuildId = toNum(ctx.data?.g2u3ild_id, 0);
        const { acc, db } = loadGwDb(ctx.store);
        ensureArenaWeek(ctx, db);
        const guilds = buildArenaGuildList(ctx);
        const resolved = resolvePlayerGuild(ctx);
        const found = guilds.find((g) => g.id === reqGuildId)
          || (reqGuildId === resolved.guild.id ? resolved.guild : guilds[0]);
        saveGlobalDb(ctx.store, acc);
        if (!found) {
          return fillReply(protocol, 15641, { g2u3ild_id: toInt64Str(reqGuildId), l2i3st: [] });
        }
        return fillReply(protocol, 15641, {
          g2u3ild_id: toInt64Str(found.id),
          f2l3ag_id: clampInt(found.flagId, 1, 127) || 1,
          s2r3v_id: clampInt(found.serverId, 1, 32767) || SERVER_ID,
          n2a3me: found.name || `公会${found.id}`,
          f2c: toInt64Str(Math.max(1000, toNum(found.fc, 1000))),
          l2i3st: (Array.isArray(found.members) ? found.members : [])
            .filter((m) => m && typeof m === "object")
            .map((m, i) => ({
              i2d: toInt64Str(m.playerId),
              n2a3me: m.name || `成员${m.playerId}`,
              s2r3v_id: clampInt(m.serverId || SERVER_ID, 1, 32767),
              l2e3v: clampInt(m.level, 1, 32767),
              f2c: toInt64Str(Math.max(1000, toNum(m.fc, 1000))),
              o2f3ficer: clampInt(m.officer, 0, 127),
              s2h3ow: Array.isArray(m.show) ? m.show : [],
              // 客户端以此字段识别会长（p2o3st === 100），不可与布阵站位混用
              p2o3st: clampInt(m.post ?? (i === 0 ? 100 : 20), 0, 127),
            })),
        });
      },
    },
  ];

  const count = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
  if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
    deps.scheduler.registerJob("gwar-daily-weekly-settlement", {
      onDay: (tickCtx) => runGwarDailyReset({
        ...tickCtx,
        store: tickCtx.store || deps.store,
        config: tickCtx.config || deps.config,
        hub: tickCtx.hub || deps.hub,
      }),
      onWeek: (tickCtx) => runGwarWeeklySettlement({
        ...tickCtx,
        store: tickCtx.store || deps.store,
        config: tickCtx.config || deps.config,
        hub: tickCtx.hub || deps.hub,
      }),
    });
  }
  return count;
}

export function runGwarDailyReset(tickCtx = {}) {
  const { store, config, hub, nowMs: ms = Date.now(), nowSec: sec = Math.floor(ms / 1000) } = tickCtx;
  if (!store) return { ok: false };
  const fakeCtx = { store, config, hub, now: ms, serverNow: sec };
  const bounds = currentSeasonBounds(fakeCtx);
  const { acc, db } = loadGwDb(store);
  db.war.turn = bounds.turn;
  db.war.week = bounds.week;
  db.war.season = bounds.seasonNum;
  for (const rec of Object.values(db.war.guilds || {})) {
    if (rec && typeof rec === "object") rec.turnInitialized = "";
  }
  saveGlobalDb(store, acc);
  const onlineIds = hub && typeof hub.onlinePlayerIds === "function" ? hub.onlinePlayerIds() : [];
  for (const pid of onlineIds) {
    const p = store.getPlayer?.(pid);
    if (!p) continue;
    getPlayerGwState({ player: p, store, config, now: ms, serverNow: sec }, db);
    store.savePlayer(p);
  }
  if (hub && typeof hub.broadcast === "function") {
    hub.broadcast(15406, { l2i3st: buildBossRankingList(fakeCtx, db, null) });
    hub.broadcast(15609, { g2u3ild_list: buildWarRankingList(db, null) });
  }
  return { ok: true, day: bounds.day, turn: bounds.turn, onlineCount: onlineIds.length };
}

export function runGwarWeeklySettlement(tickCtx = {}) {
  const { store, config, hub, nowMs: ms = Date.now(), nowSec: sec = Math.floor(ms / 1000), weekKey: wkArg } = tickCtx;
  if (!store) return { ok: false };
  const fakeCtx = { store, config, hub, now: ms, serverNow: sec };
  const bounds = currentSeasonBounds(fakeCtx);
  const wk = wkArg || bounds.week;
  const { acc, db } = loadGwDb(store);
  if (db.lastSettledWeek === wk) return { ok: true, skipped: true, week: wk };

  // 1) Guild Boss weekly match settlement (g4u5ild_boss_new_cfg[5])
  const bossAwardsTable = getBossCfg(config)?.["5"] || {};
  const awardRow = Object.values(bossAwardsTable).find((r) => bounds.seasonNum >= toNum(r?.m2i3n_day, 1) && bounds.seasonNum <= toNum(r?.m2a3x_day, 999))
    || bossAwardsTable["1"]
    || null;
  let bossSettled = 0;
  for (const rec of Object.values(db.boss.guilds || {})) {
    if (!rec || typeof rec !== "object") continue;
    const won = toNum(rec.score, 0) >= toNum(rec.rival?.score, 0);
    const awards = parseGoodsStr(won ? awardRow?.w2i3n_award : awardRow?.f2a3il_award);
    if (awards.length === 0) continue;
    for (const m of Object.values(rec.members || {})) {
      const p = m && toNum(m.id, 0) > 0 ? store.getPlayer?.(toNum(m.id, 0)) : null;
      if (!p) continue;
      grantItems({ player: p, store, config }, awards);
      store.savePlayer(p);
      bossSettled++;
    }
  }
  db.boss.lastSettlement = { week: db.boss.week || wk, settledAt: sec, bossId: db.boss.bossId, membersRewarded: bossSettled };
  db.boss.week = wk;
  db.boss.bossId = ((bounds.seasonNum - 1) % 8) + 1;
  db.boss.guilds = {};
  db.boss.matchLogs = [];

  // 2) Guild Arena weekly guess & rank settlement (g4u5ild_arena_cfg[1/2])
  const arenaMatches = Array.isArray(db.arena.matches) ? db.arena.matches : [];
  const winMap = new Map(arenaMatches.map((m) => [`${m.stage}_${m.room}`, toNum(m.winId, 0)]));
  const rankCfgMap = getArenaCfg(config)?.["2"] || {};
  const finalMatch = arenaMatches.find((m) => m && m.stage === 7 && m.room === 1);
  const arenaSettledPlayers = new Set();
  const seenCandidates = new Set(hub && typeof hub.onlinePlayerIds === "function" ? hub.onlinePlayerIds() : []);
  for (const gRec of Object.values(db.war.guilds || {})) {
    for (const mId of Object.keys(gRec?.memberLogs || {})) seenCandidates.add(toNum(mId, 0));
  }
  for (const pid of seenCandidates) {
    if (!pid) continue;
    const p = store.getPlayer?.(pid);
    if (!p) continue;
    const rawBets = p?.state?.guildwar?.gwar?.arena?.bets && typeof p.state.guildwar.gwar.arena.bets === "object"
      ? { ...p.state.guildwar.gwar.arena.bets }
      : {};
    const st = getPlayerGwState({ player: p, store, config, now: ms, serverNow: sec }, db);
    let payout = 0;
    for (const [k, bet] of Object.entries(rawBets)) {
      if (bet && toNum(bet.guildId, 0) > 0 && winMap.get(k) === toNum(bet.guildId, 0)) {
        payout += Math.max(0, Math.round((toNum(bet.num, 0) * toNum(bet.rate, 180)) / 100));
      }
    }
    if (payout > 0) {
      const rawConv = String(getArenaCfg(config)?.["1"]?.g2u3ess_to_assets?.v2a3l || "{23,0.4}");
      const m = rawConv.match(/\{\s*(\d+)\s*,\s*([0-9.]+)\s*\}/);
      const assetId = m ? toNum(m[1], 23) : 23;
      const assetRatio = m ? Number(m[2]) || 0.4 : 0.4;
      grantItems({ player: p, store, config }, [{ id: assetId, num: Math.max(1, Math.round(payout * assetRatio)) }]);
    }
    const pGuildId = toNum(p?.state?.social?.guildId, 0);
    if (pGuildId > 0 && finalMatch && toNum(finalMatch.winId, 0) === pGuildId) {
      const rankRows = Object.values(rankCfgMap["1"] || {});
      const rRow = rankRows.find((r) => toNum(r?.m2i3n_rank, 1) === 1) || rankRows[0];
      const rAwards = parseGoodsStr(rRow?.r2e3ward);
      if (rAwards.length > 0) grantItems({ player: p, store, config }, rAwards);
    }
    store.savePlayer(p);
    arenaSettledPlayers.add(pid);
  }
  db.arena.lastSettlement = { week: db.arena.week || wk, settledAt: sec, playersSettled: arenaSettledPlayers.size };
  db.arena.week = "";
  db.arena.guessPool = {};
  db.arena.matches = [];

  // 3) Guild War summary snapshot
  db.war.lastSettlement = {
    week: db.war.week || wk,
    season: db.war.season,
    settledAt: sec,
    topGuilds: buildWarRankingList(db, null).slice(0, 10),
  };
  db.war.week = wk;
  db.war.season = bounds.seasonNum;
  db.war.turn = bounds.turn;
  for (const rec of Object.values(db.war.guilds || {})) {
    if (rec && typeof rec === "object") rec.turnInitialized = "";
  }
  db.lastSettledWeek = wk;
  saveGlobalDb(store, acc);

  if (hub && typeof hub.broadcast === "function") {
    hub.broadcast(15406, { l2i3st: buildBossRankingList(fakeCtx, db, null) });
    hub.broadcast(15609, { g2u3ild_list: buildWarRankingList(db, null) });
    hub.broadcast(15640, {
      s2t3age: clampInt(db.arena.stage, 0, 8),
      s2t3atus: clampInt(db.arena.status, 0, 2),
      s2t3atus_sec: bounds.sec + getArenaConst(config, "g2u3ess_time", 180),
      s2t3art_sec: bounds.startSec,
      s2h3ow_sec: bounds.sec + DAY_SEC,
    });
  }
  return { ok: true, week: wk, bossSettled, arenaSettled: arenaSettledPlayers.size };
}

export default { register };
