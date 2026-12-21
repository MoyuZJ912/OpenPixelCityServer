// SLG War Batch A (60 protocols)
//   - realmwarctrl.ts (25): 21500..21509, 21511, 21521..21533, 21535
//   - fworldctrl.ts   (15): 30201..30215
//   - kingwarctrl.ts  (20): 31400..31402, 31404..31410, 31412..31413, 31415..31419, 31421..31423
//
// Client success conventions (verified in index.71f58.js):
//   - c2o3de: 1 = success, 0 = failure
//   - Dispatch convention (src/systems/dispatch.js): handler(ctx), request body is ctx.data.
import {
  toNum,
  clampInt,
  toInt64Str,
  fillReply,
  nowMs,
  todayKey,
  savePlayer,
  saveGlobalDb,
  grantItems,
  spendItems,
  registerHandlers,
} from "../ext-helpers.js";
import {
  WAR_A_PATH,
  SERVER_ID,
  DAY_SEC,
  MAX_FWORLD_LOGS,
  MAX_FWORLD_RECORDS,
  MAX_REALM_RECORDS,
  MAX_KING_GUESS_HISTORY,
  isNpcId,
  parsePosInt64,
  safeStorePlayer,
  isEntryAlive,
  pruneDeletedEntries,
  sanitizeOfficer,
  parseBracketGoods,
  getRealmConst,
  getRealmGuessReward,
  getRealmFinalReward,
  getFworldConst,
  getFworldTaskCfg,
  getKingConst,
  getKingRankAwards,
  getKingRedBagAwards,
  resolveEntityHeroes,
  buildDefaultBeast,
  buildDefaultLovers,
  getPlayerBriefEx,
  makeNpcEntry,
  loadWarADb,
  ensurePlayerWarA,
  syncFworldFromDb,
  syncFworldPlayerRecord,
  getSortedFworldRanks,
  getFworldRankOf,
  rollFworldEnemies,
  pruneFworldReplays,
  buildFworldBattlePack,
  buildSortedRealmStandings,
  syncRealmPlayerRecord,
  nowTs,
} from "./war-a-state.js";
import { simulateBattle } from "../battle/engine.js";

function formatRewardPair(items) {
  return (Array.isArray(items) ? items : []).map((g) => ({
    i2t3em_id: toNum(g.id, 0),
    i2t3em_num: toNum(g.num, 0),
  }));
}

function resolveRealmEntity(realmDb, store, id, fallbackIdx = 0) {
  const numId = parsePosInt64(id);
  if (numId > 0 && realmDb?.standings?.[String(numId)]) {
    const entry = realmDb.standings[String(numId)];
    if (isEntryAlive(entry, store)) return entry;
  }
  if (numId > 0) {
    for (let i = 0; i < 16; i++) {
      const npc = makeNpcEntry(i);
      if (npc.id === numId) return npc;
    }
  }
  return makeNpcEntry(fallbackIdx);
}

function resolveKingFighter(kingDb, store, id, fallbackIdx = 0) {
  const numId = parsePosInt64(id);
  if (numId > 0 && Array.isArray(kingDb?.fighters)) {
    const found = kingDb.fighters.find((f) => parsePosInt64(f?.id) === numId);
    if (found && isEntryAlive(found, store)) return found;
  }
  if (numId > 0) {
    for (let i = 0; i < 16; i++) {
      const npc = makeNpcEntry(i);
      if (npc.id === numId) return npc;
    }
  }
  return makeNpcEntry(fallbackIdx);
}

function getPeakCandidates(realmDb, store) {
  const list = [];
  const seen = new Set();
  for (let i = 0; i < 4; i++) {
    const npc = makeNpcEntry(i);
    list.push(npc);
    seen.add(npc.id);
  }
  // Ensure existing standings champions don't duplicate
  if (realmDb?.standings) {
    for (const row of buildSortedRealmStandings(realmDb, store)) {
      if (list.length >= 4) break;
      if (!seen.has(row.id)) {
        list.push(row);
        seen.add(row.id);
      }
    }
  }
  return list.slice(0, 4);
}

function getActiveGuessMatch(realmDb, ts) {
  const gm = realmDb.guessMatch;
  if (gm && typeof gm === "object") return gm;
  const left = makeNpcEntry(0);
  const right = makeNpcEntry(1);
  return {
    stage: 2,
    pos: 1,
    battleStatus: 1,
    startTime: ts - 120,
    leftId: left.id,
    rightId: right.id,
    winId: left.fc >= right.fc ? left.id : right.id,
    recordId: toNum(realmDb.nextRecordId, 2151000),
  };
}

function getKingActivePair(kingDb) {
  const fighters = Array.isArray(kingDb.fighters) ? kingDb.fighters : [];
  const f0 = fighters[0] || makeNpcEntry(0);
  const f1 = fighters[1] || makeNpcEntry(1);
  if (!kingDb.activePair || typeof kingDb.activePair !== "object") {
    kingDb.activePair = {};
  }
  const pair = kingDb.activePair;
  if (!parsePosInt64(pair.leftId)) pair.leftId = f0.id;
  if (!parsePosInt64(pair.rightId)) pair.rightId = f1.id;
  if (!parsePosInt64(pair.recordId)) pair.recordId = 3140001;
  pair.stage = clampInt(toNum(pair.stage, 3), 1, 8);
  return pair;
}

function buildPeakRoomSnapshot(realmDb, roomNum, player, store, config, rState, ts) {
  const clampedRoom = clampInt(roomNum, 1, 4);
  const roomKey = String(clampedRoom);
  const room = realmDb.peakRooms?.[roomKey] || {
    room: clampedRoom,
    stage: 2,
    battleStatus: 1,
    startTime: ts - 300,
    leftId: makeNpcEntry((clampedRoom - 1) * 2).id,
    rightId: makeNpcEntry((clampedRoom - 1) * 2 + 1).id,
    winId: makeNpcEntry((clampedRoom - 1) * 2).id,
    recordId: 2150000 + clampedRoom,
  };
  const left = resolveRealmEntity(realmDb, store, room.leftId, (clampedRoom - 1) * 2);
  const right = resolveRealmEntity(realmDb, store, room.rightId, (clampedRoom - 1) * 2 + 1);
  const reward = getRealmGuessReward(config, 1);
  const guessId = parsePosInt64(rState?.peakRoomGuesses?.[roomKey]);
  const makeSide = (e, seed) => ({
    i2d: toInt64Str(e.id),
    n2a3me: e.name,
    l2e3vel: clampInt(e.level, 1, 500),
    f2c: toInt64Str(e.fc),
    s2h3ow: e.show || [{ k2e3y: 1, v2a3l: "101010" }],
    s2r3v_id: clampInt(e.srvId, 1, 32767),
    h2e3ro: resolveEntityHeroes(e, player, store, config, true, seed),
    b2e3ast: buildDefaultBeast(seed, 10),
    w2i3n: parsePosInt64(room.winId) === parsePosInt64(e.id) ? 2 : 0,
    l2o3vers: buildDefaultLovers(seed, 10),
  });
  return {
    room,
    left,
    right,
    guessId,
    reward,
    battle: [makeSide(left, clampedRoom * 2), makeSide(right, clampedRoom * 2 + 1)],
  };
}

function buildKingFightUnit(fighter, player, store, config, seed) {
  const heroes = resolveEntityHeroes(fighter, player, store, config, false, seed);
  return {
    p2l3ayer_id: toInt64Str(fighter.id),
    n2a3me: fighter.name,
    server_id: toNum(fighter.srvId, SERVER_ID),
    l2e3v: clampInt(toNum(fighter.level, 50), 1, 500),
    f2c: toInt64Str(toNum(fighter.fc, 50000)),
    s2h3ow: fighter.show || [{ k2e3y: 1, v2a3l: "101010" }],
    h2e3ro: heroes.map((h) => ({
      i2d: h.i2d,
      b2a3se_id: h.b2a3se_id,
      s2t3age: h.s2t3age,
      l2e3v: h.l2e3v,
      s2t3ar: h.s2t3ar,
      p2o3s: h.p2o3s,
      e2x3tra_attr: [],
      h2n3_base_id: 0,
    })),
    b2e3ast: buildDefaultBeast(seed, 10),
    l2o3vers: buildDefaultLovers(seed, 10),
  };
}

function buildKingStageList(kingDb, store, ts) {
  const f = Array.isArray(kingDb.fighters) ? kingDb.fighters : [];
  const activePair = getKingActivePair(kingDb);
  const pairs = [
    { stage: 3, zone: 1, zoneS: 1, room: 1, a: 0, b: 1, recordId: activePair.recordId },
    { stage: 3, zone: 1, zoneS: 2, room: 2, a: 2, b: 3, recordId: 3140002 },
    { stage: 2, zone: 1, zoneS: 1, room: 1, a: 4, b: 5, recordId: 3140003 },
    { stage: 2, zone: 1, zoneS: 2, room: 2, a: 6, b: 7, recordId: 3140004 },
  ];
  return pairs.map((p) => {
    const rawL = f[p.a];
    const rawR = f[p.b];
    const left = rawL && isEntryAlive(rawL, store) ? rawL : makeNpcEntry(p.a);
    const right = rawR && isEntryAlive(rawR, store) ? rawR : makeNpcEntry(p.b);
    const leftWin = toNum(left.fc, 0) >= toNum(right.fc, 0);
    return {
      s2t3age: p.stage,
      z2o3ne: p.zone,
      z2o3ne_s: p.zoneS,
      r2o3om: p.room,
      r2e3cord_id: toInt64Str(p.recordId),
      p2l3ayer_list: [
        {
          p2o3s: 1,
          p2l3ayer_id: toInt64Str(left.id),
          n2a3me: left.name,
          l2e3v: clampInt(left.level, 1, 500),
          s2e3rver_id: toNum(left.srvId, SERVER_ID),
          f2c: toInt64Str(left.fc),
          s2h3ow: left.show,
          r2e3sult: ts >= toNum(kingDb.startTime, 0) ? (leftWin ? 1 : 0) : 2,
        },
        {
          p2o3s: 2,
          p2l3ayer_id: toInt64Str(right.id),
          n2a3me: right.name,
          l2e3v: clampInt(right.level, 1, 500),
          s2e3rver_id: toNum(right.srvId, SERVER_ID),
          f2c: toInt64Str(right.fc),
          s2h3ow: right.show,
          r2e3sult: ts >= toNum(kingDb.startTime, 0) ? (leftWin ? 0 : 1) : 2,
        },
      ],
    };
  });
}

function buildFworldSettlementPayload(fw) {
  const b = fw.lastBattle;
  if (!b) {
    return {
      i2s3_skip: fw.isSkip ? 1 : 0,
      r2e3sult: 0,
      p2a3ck_list: [],
    };
  }
  return {
    i2s3_skip: b.isSkip ? 1 : 0,
    r2e3sult: b.result,
    s2e3lf_old_rank: clampInt(b.selfOldRank, 0, 32767),
    s2e3lf_old_score: toNum(b.selfOldScore, 0),
    s2e3lf_now_rank: clampInt(b.selfNowRank, 0, 32767),
    s2e3lf_now_score: toNum(b.selfNowScore, 0),
    e2n3emy_old_rank: clampInt(b.enemyOldRank, 0, 32767),
    e2n3emy_old_score: toNum(b.enemyOldScore, 0),
    e2n3emy_now_rank: clampInt(b.enemyNowRank, 0, 32767),
    e2n3emy_now_score: toNum(b.enemyNowScore, 0),
    e2n3emy_name: b.enemyName || "",
    e2n3emy_show: b.enemyShow || [],
    p2a3ck_list: b.packList || [],
  };
}

function buildFworldRecordsPayload(fw) {
  return {
    r2e3cord_list: (fw.records || []).map((r) => ({
      c2a3mp_type: clampInt(r.campType, 1, 32767),
      r2e3cord_id: toInt64Str(r.recordId),
    })),
  };
}

function buildHandlers(deps) {
  const { protocol } = deps;
  const reply = (id, obj = {}) => fillReply(protocol, id, obj);

  const loadAll = (ctx) => {
    const ms = nowMs(ctx);
    const ts = nowTs(ctx);
    const req = ctx?.data && typeof ctx.data === "object" ? ctx.data : {};
    const { acc, db } = loadWarADb(ctx.store, ms);
    const state = ensurePlayerWarA(ctx.player, ctx.config, ms);
    return { ms, ts, req, acc, db, state };
  };

  const realmHandlers = [
    {
      id: 21500,
      status: "implemented",
      note: "realmwar previous champions list",
      fn: async (ctx) => {
        const { db, req } = loadAll(ctx);
        const list = [1, 2, 3, 4].map((realm) => {
          const raw = db.realm.champions?.[String(realm)];
          const champ = raw && isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(realm - 1);
          return {
            r2e3alm: realm,
            i2d: toInt64Str(champ.id),
            n2a3me: champ.name,
            l2e3vel: clampInt(champ.level, 1, 500),
            f2c: toInt64Str(champ.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, champ.officer),
            s2h3ow: champ.show,
            s2r3v_id: clampInt(champ.srvId, 1, 32767),
          };
        });
        return reply(21500, {
          l2i3st: list,
          n2e3xt_ts: toNum(db.realm.nextTs, 0),
          c2l3ient_flag: clampInt(toNum(req.c2l3ient_flag, 0), 0, 127),
        });
      },
    },
    {
      id: 21501,
      status: "implemented",
      note: "realmwar status (automated multi-stage tournament scheduler + hub live broadcast)",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const baseStage = clampInt(toNum(db.realm.stage, 0), 0, 6);
        return reply(21501, {
          i2s3_sign: state.realm.isSign ? 1 : 0,
          r2e3alm: clampInt(state.realm.realm, 1, 4),
          s2t3atus: clampInt(toNum(db.realm.status, 1), 0, 1),
          s2t3age: state.realm.isSign ? Math.max(1, baseStage) : baseStage,
          b2a3ttle_status: clampInt(toNum(db.realm.battleStatus, 1), 1, 2),
          e2n3d_time: Math.max(ts + 3600, toNum(db.realm.endTs, ts + DAY_SEC)),
          s2h3ow_time: toNum(db.realm.nextTs, ts + DAY_SEC * 7),
        });
      },
    },
    {
      id: 21502,
      status: "implemented",
      note: "realmwar prelim standings",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const pruned = pruneDeletedEntries(db.realm.standings, ctx.store);
        if (state.realm.isSign) syncRealmPlayerRecord(db.realm, ctx.player, state.realm, ctx.config);
        if (pruned) saveGlobalDb(ctx.store, acc);
        const standings = buildSortedRealmStandings(db.realm, ctx.store);
        const selfId = parsePosInt64(ctx.player?.id);
        const selfRow = standings.find((r) => parsePosInt64(r.id) === selfId);
        return reply(21502, {
          l2i3st: standings.slice(0, 50).map((r) => ({
            i2d: toInt64Str(r.id),
            n2a3me: r.name,
            l2e3vel: clampInt(r.level, 1, 500),
            f2c: toInt64Str(r.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, r.officer),
            s2h3ow: r.show,
            s2r3v_id: clampInt(r.srvId, 1, 32767),
            p2o3int: toNum(r.point, 1000),
            r2a3nk: clampInt(r.rank, 1, 32767),
          })),
          p2o3int: toNum(state.realm.point, 1000),
          r2a3nk: clampInt(selfRow?.rank || standings.length + 1, 1, 32767),
          w2i3n: clampInt(state.realm.win, 0, 127),
          f2a3il: clampInt(state.realm.fail, 0, 127),
        });
      },
    },
    {
      id: 21503,
      status: "implemented",
      note: "realmwar prelim current match (persisted standings opponent & match state)",
      fn: async (ctx) => {
        const { acc, db, state, ts } = loadAll(ctx);
        const brief = getPlayerBriefEx(ctx.player, ctx.config);
        const maxLoop = Math.max(1, getRealmConst(ctx.config, "p2r3e_loop", 20));
        let pm = state.realm.prelimMatch;
        const standings = buildSortedRealmStandings(db.realm, ctx.store);
        const selfRank = Math.max(1, standings.find((r) => parsePosInt64(r.id) === brief.id)?.rank || standings.length + 1);
        const pickOpp = () => {
          const candidates = standings.filter((r) => parsePosInt64(r.id) !== brief.id);
          if (candidates.length > 0) {
            return candidates[Math.max(0, (toNum(state.realm.lastLoop, 1) - 1) % candidates.length)];
          }
          return makeNpcEntry(Math.max(0, toNum(state.realm.lastLoop, 1) % 8));
        };

        let opp;
        let dirtyPlayer = false;
        let dirtyDb = false;
        if (pm && typeof pm === "object" && parsePosInt64(pm.oppId) > 0) {
          opp = resolveRealmEntity(db.realm, ctx.store, pm.oppId, 0);
          if (parsePosInt64(opp.id) === brief.id) opp = pickOpp();
        } else {
          opp = pickOpp();
          const oppPlayer = safeStorePlayer(ctx.store, opp.id);
          const loop = clampInt(toNum(state.realm.lastLoop, 1), 1, maxLoop);
          const sim = simulateBattle({
            player: ctx.player,
            config: ctx.config,
            defPlayer: oppPlayer && oppPlayer.state?.core?.heroes?.list?.length ? oppPlayer : undefined,
            atkFc: brief.fc,
            enemyFc: Math.max(1000, toNum(opp.fc, 50000)),
            enemyName: opp.name,
            enemyId: opp.id,
            battleType: 21503,
            maxRounds: 15,
            seed: (brief.id * 97 + loop * 13 + toNum(opp.id, 1)) >>> 0,
          });
          const isWin = sim.win ? 1 : 0;
          pm = { loop, startTime: ts - 60, oppId: opp.id, isWin, playId: sim.playId };
          if (state.realm.isSign) {
            state.realm.prelimMatch = pm;
            if (!state.realm.prelimRecords.some((r) => r.loop === loop)) {
              const winPts = Math.max(1, getRealmConst(ctx.config, "w2i3n_add_point", 15));
              const failPts = Math.max(0, getRealmConst(ctx.config, "f2a3il_del_point", 5));
              if (isWin) {
                state.realm.win = clampInt(toNum(state.realm.win, 0) + 1, 0, 127);
                state.realm.point = toNum(state.realm.point, 1000) + winPts;
              } else {
                state.realm.fail = clampInt(toNum(state.realm.fail, 0) + 1, 0, 127);
                state.realm.point = Math.max(0, toNum(state.realm.point, 1000) - failPts);
              }
              state.realm.prelimRecords.unshift({
                id: opp.id,
                name: opp.name,
                level: clampInt(opp.level, 1, 500),
                fc: toNum(opp.fc, 0),
                officer: sanitizeOfficer(ctx.config, opp.officer),
                show: opp.show,
                srv_id: clampInt(opp.srvId, 1, 32767),
                is_win: isWin,
                loop,
              });
              if (state.realm.prelimRecords.length > MAX_REALM_RECORDS) {
                state.realm.prelimRecords.length = MAX_REALM_RECORDS;
              }
              syncRealmPlayerRecord(db.realm, ctx.player, state.realm, ctx.config);
              dirtyDb = true;
            }
            dirtyPlayer = true;
          }
        }
        if (dirtyPlayer) savePlayer(ctx);
        if (dirtyDb) saveGlobalDb(ctx.store, acc);

        const oppRank = Math.max(1, standings.find((r) => parsePosInt64(r.id) === parsePosInt64(opp.id))?.rank || 2);
        const loop = clampInt(toNum(pm.loop, state.realm.lastLoop), 1, maxLoop);
        const isWin = pm.isWin ? 1 : 0;
        return reply(21503, {
          l2o3op: loop,
          s2t3art_time: toNum(pm.startTime, ts - 60),
          l2a3st_loop: clampInt(Math.max(0, maxLoop - loop), 0, maxLoop),
          i2s3_win: isWin,
          b2a3ttle: [
            {
              i2d: toInt64Str(brief.id),
              n2a3me: brief.name,
              f2c: toInt64Str(brief.fc),
              r2a3nk: clampInt(selfRank, 1, 32767),
              s2r3v_id: SERVER_ID,
              h2e3ro: resolveEntityHeroes(brief, ctx.player, ctx.store, ctx.config, true, 1),
              b2e3ast: buildDefaultBeast(1, 10),
              l2o3vers: buildDefaultLovers(1, 10),
            },
            {
              i2d: toInt64Str(opp.id),
              n2a3me: opp.name,
              f2c: toInt64Str(opp.fc),
              r2a3nk: clampInt(oppRank, 1, 32767),
              s2r3v_id: clampInt(opp.srvId, 1, 32767),
              h2e3ro: resolveEntityHeroes(opp, ctx.player, ctx.store, ctx.config, true, opp.id),
              b2e3ast: buildDefaultBeast(2, 8),
              l2o3vers: buildDefaultLovers(2, 8),
            },
          ],
        });
      },
    },
    {
      id: 21504,
      status: "implemented",
      note: "realmwar prelim personal battle record list",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        const brief = getPlayerBriefEx(ctx.player, ctx.config);
        const records = Array.isArray(state.realm.prelimRecords) ? state.realm.prelimRecords : [];
        const list = records.map((rec) => ({
          id: toInt64Str(rec.id),
          name: rec.name || "",
          level: clampInt(rec.level, 1, 500),
          fc: toInt64Str(rec.fc),
          officer: sanitizeOfficer(ctx.config, rec.officer),
          show: Array.isArray(rec.show) ? rec.show : [{ k2e3y: 1, v2a3l: "101010" }],
          srv_id: clampInt(rec.srv_id, 1, 32767),
          is_win: rec.is_win ? 1 : 0,
          loop: clampInt(rec.loop, 1, 127),
        }));
        return reply(21504, {
          p2l3ayer_id: toInt64Str(brief.id),
          p2l3ayer_name: brief.name,
          p2l3ayer_level: clampInt(brief.level, 1, 500),
          p2l3ayer_fc: toInt64Str(brief.fc),
          p2l3ayer_officer: brief.officer,
          p2l3ayer_show: brief.show,
          p2l3ayer_srv_id: SERVER_ID,
          l2i3st: list,
        });
      },
    },
    {
      id: 21505,
      status: "implemented",
      note: "realmwar current guess match snapshot (persisted guessMatch)",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const gm = getActiveGuessMatch(db.realm, ts);
        const left = resolveRealmEntity(db.realm, ctx.store, gm.leftId, 0);
        const right = resolveRealmEntity(db.realm, ctx.store, gm.rightId, 1);
        const reward = getRealmGuessReward(ctx.config, 1);
        return reply(21505, {
          s2t3age: clampInt(toNum(gm.stage, 2), 0, 6),
          p2o3s: clampInt(toNum(gm.pos, 1), 1, 7),
          b2a3ttle_status: clampInt(toNum(gm.battleStatus, 1), 1, 2),
          s2t3art_time: toNum(gm.startTime, ts - 120),
          g2u3ess_id: toInt64Str(state.realm.guessId),
          r2e3ward: formatRewardPair(reward),
          w2i3n_id: toInt64Str(gm.winId || (left.fc >= right.fc ? left.id : right.id)),
          r2e3cord_id: toInt64Str(gm.recordId || db.realm.nextRecordId || 2151000),
          b2a3ttle: [left, right].map((e, i) => ({
            i2d: toInt64Str(e.id),
            n2a3me: e.name,
            l2e3vel: clampInt(e.level, 1, 500),
            f2c: toInt64Str(e.fc),
            s2h3ow: e.show,
            s2r3v_id: clampInt(e.srvId, 1, 32767),
            h2e3ro: resolveEntityHeroes(e, ctx.player, ctx.store, ctx.config, true, i + 1),
            b2e3ast: buildDefaultBeast(i + 1, 10),
            l2o3vers: buildDefaultLovers(i + 1, 10),
          })),
        });
      },
    },
    {
      id: 21506,
      status: "implemented",
      note: "realmwar guess history",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const gm = getActiveGuessMatch(db.realm, ts);
        const left = resolveRealmEntity(db.realm, ctx.store, gm.leftId, 0);
        const right = resolveRealmEntity(db.realm, ctx.store, gm.rightId, 1);
        const winId = parsePosInt64(gm.winId) || (left.fc >= right.fc ? left.id : right.id);
        const reward = getRealmGuessReward(ctx.config, 1);
        return reply(21506, {
          l2i3st: [
            {
              i2s3_guess: parsePosInt64(state.realm.guessId) > 0 ? 1 : 0,
              p2o3s: clampInt(toNum(gm.pos, 1), 1, 7),
              s2t3age: clampInt(toNum(gm.stage, 2), 0, 6),
              r2e3cord_id: toInt64Str(gm.recordId || db.realm.nextRecordId || 2151000),
              r2e3ward: formatRewardPair(reward),
              b2a3ttle: [left, right].map((e) => ({
                i2d: toInt64Str(e.id),
                n2a3me: e.name,
                l2e3vel: clampInt(e.level, 1, 500),
                f2c: toInt64Str(e.fc),
                o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
                s2h3ow: e.show,
                s2r3v_id: clampInt(e.srvId, 1, 32767),
                i2s3_win: parsePosInt64(e.id) === winId ? 1 : 0,
              })),
            },
          ],
        });
      },
    },
    {
      id: 21507,
      status: "implemented",
      note: "realmwar knockout bracket",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const standings = buildSortedRealmStandings(db.realm, ctx.store);
        const list = [];
        for (let pos = 1; pos <= 4; pos++) {
          const left = standings[(pos - 1) * 2] || makeNpcEntry((pos - 1) * 2);
          const right = standings[(pos - 1) * 2 + 1] || makeNpcEntry((pos - 1) * 2 + 1);
          const winId = left.fc >= right.fc ? left.id : right.id;
          list.push({
            w2i3n_id: toInt64Str(winId),
            r2e3cord_id: toInt64Str((toNum(db.realm.nextRecordId, 2151000)) + pos),
            p2o3s: pos,
            b2a3ttle: [left, right].map((e, i) => ({
              i2d: toInt64Str(e.id),
              n2a3me: e.name,
              l2e3vel: clampInt(e.level, 1, 500),
              f2c: toInt64Str(e.fc),
              o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
              s2h3ow: e.show,
              s2r3v_id: clampInt(e.srvId, 1, 32767),
              r2a3nk: pos * 2 - (1 - i),
            })),
          });
        }
        return reply(21507, { l2i3st: list });
      },
    },
    {
      id: 21508,
      status: "implemented",
      note: "realmwar sign up (idempotent)",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        if (state.realm.isSign) {
          return reply(21508, { c2o3de: 0, m2s3g: "已报名" });
        }
        state.realm.isSign = 1;
        state.realm.realm = state.realm.realm || ((toNum(ctx.player?.id, 1) % 4) + 1);
        syncRealmPlayerRecord(db.realm, ctx.player, state.realm, ctx.config);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(21508, { c2o3de: 1, m2s3g: "报名成功" });
      },
    },
    {
      id: 21509,
      status: "implemented",
      note: "realmwar guess pick (validates active match, idempotent per season)",
      fn: async (ctx) => {
        const { acc, db, state, req, ts } = loadAll(ctx);
        const targetId = parsePosInt64(req.i2d);
        if (targetId <= 0) {
          return reply(21509, { c2o3de: 0, m2s3g: "目标无效", i2d: toInt64Str(0) });
        }
        if (parsePosInt64(state.realm.guessId) > 0) {
          return reply(21509, { c2o3de: 0, m2s3g: "本轮已竞猜", i2d: toInt64Str(state.realm.guessId) });
        }
        const gm = getActiveGuessMatch(db.realm, ts);
        const leftId = parsePosInt64(gm.leftId);
        const rightId = parsePosInt64(gm.rightId);
        if (targetId !== leftId && targetId !== rightId) {
          return reply(21509, { c2o3de: 0, m2s3g: "不在当前竞猜对阵中", i2d: toInt64Str(0) });
        }
        state.realm.guessId = targetId;
        const reward = getRealmGuessReward(ctx.config, 5);
        grantItems(ctx, reward);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(21509, { c2o3de: 1, m2s3g: "竞猜成功", i2d: toInt64Str(targetId) });
      },
    },
    {
      id: 21511,
      status: "implemented",
      note: "realmwar bracket filtered by realm",
      fn: async (ctx) => {
        const { db, req } = loadAll(ctx);
        const realm = clampInt(toNum(req.r2e3alm, 1), 1, 4);
        const standings = buildSortedRealmStandings(db.realm, ctx.store).filter((r) => clampInt(r.realm, 1, 4) === realm);
        const left = standings[0] || makeNpcEntry(realm - 1);
        const right = standings[1] || makeNpcEntry(realm + 3);
        const winId = left.fc >= right.fc ? left.id : right.id;
        return reply(21511, {
          r2e3alm: realm,
          l2i3st: [
            {
              w2i3n_id: toInt64Str(winId),
              r2e3cord_id: toInt64Str((toNum(db.realm.nextRecordId, 2151000)) + realm),
              p2o3s: realm,
              b2a3ttle: [left, right].map((e, i) => ({
                i2d: toInt64Str(e.id),
                n2a3me: e.name,
                l2e3vel: clampInt(e.level, 1, 500),
                f2c: toInt64Str(e.fc),
                o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
                s2h3ow: e.show,
                s2r3v_id: clampInt(e.srvId, 1, 32767),
                r2a3nk: i + 1,
              })),
            },
          ],
        });
      },
    },
    {
      id: 21521,
      status: "implemented",
      note: "peak realmwar champions & zone leaders",
      fn: async (ctx) => {
        const { db, state, req } = loadAll(ctx);
        const rawChamp = db.realm.champions?.["1"];
        const champ = rawChamp && isEntryAlive(rawChamp, ctx.store) ? rawChamp : makeNpcEntry(0);
        const players = [1, 2, 3, 4].map((idx) => {
          const raw = db.realm.champions?.[String(idx)];
          const e = raw && isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(idx - 1);
          return {
            z2o3ne_id: toInt64Str(e.id),
            z2o3ne_name: e.name,
            z2o3ne_level: clampInt(e.level, 1, 500),
            z2o3ne_fc: toInt64Str(e.fc),
            z2o3ne_officer: sanitizeOfficer(ctx.config, e.officer),
            z2o3ne_show: e.show,
            z2o3ne_srv_id: clampInt(e.srvId, 1, 32767),
            t2o3p: idx,
          };
        });
        return reply(21521, {
          i2d: toInt64Str(champ.id),
          n2a3me: champ.name,
          l2e3vel: clampInt(champ.level, 1, 500),
          f2c: toInt64Str(champ.fc),
          o2f3ficer: sanitizeOfficer(ctx.config, champ.officer),
          s2h3ow: champ.show,
          s2r3v_id: clampInt(champ.srvId, 1, 32767),
          r2a3nk: 1,
          p2l3ayer: players,
          n2e3xt_ts: toNum(db.realm.nextTs, 0),
          d2o3ne: state.realm.worshipClaimed ? 1 : 0,
          c2l3ient_flag: clampInt(toNum(req.c2l3ient_flag, 0), 0, 127),
        });
      },
    },
    {
      id: 21522,
      status: "implemented",
      note: "peak realmwar war-zone server allocation",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        return reply(21522, {
          o2p3en_ts: toNum(db.realm.startTs, 0),
          l2i3st: [1, 2, 3, 4].map((zone) => ({
            w2a3r_zone: zone,
            s2r3v: [{ s2r3v_id: zone, o2p3en_time: toNum(db.realm.startTs, 0) }],
          })),
        });
      },
    },
    {
      id: 21523,
      status: "implemented",
      note: "peak realmwar status (automated multi-stage scheduler + simulateBattle room settlement + hub broadcast)",
      fn: async (ctx) => {
        const { db, ts } = loadAll(ctx);
        return reply(21523, {
          s2t3atus: clampInt(toNum(db.realm.peakStatus, 1), 0, 1),
          s2t3age: clampInt(toNum(db.realm.peakStage, 2), 0, 6),
          b2a3ttle_status: clampInt(toNum(db.realm.peakBattleStatus, 1), 1, 3),
          e2n3d_time: Math.max(ts + 3600, toNum(db.realm.endTs, ts + DAY_SEC)),
          s2h3ow_time: toNum(db.realm.nextTs, ts + DAY_SEC * 7),
          r2o3om: clampInt(toNum(db.realm.peakRoom, 1), 1, 4),
        });
      },
    },
    {
      id: 21524,
      status: "implemented",
      note: "peak realmwar room match details (persisted peakRooms & entity heroes)",
      fn: async (ctx) => {
        const { db, state, req, ts } = loadAll(ctx);
        const snap = buildPeakRoomSnapshot(db.realm, toNum(req.r2o3om, 1), ctx.player, ctx.store, ctx.config, state.realm, ts);
        return reply(21524, {
          r2o3om: snap.room.room,
          b2a3ttle_status: clampInt(toNum(snap.room.battleStatus, 1), 1, 3),
          s2t3art_time: toNum(snap.room.startTime, ts - 300),
          g2u3ess_id: toInt64Str(snap.guessId),
          r2e3ward: formatRewardPair(snap.reward),
          w2i3n_id: toInt64Str(snap.room.winId),
          r2e3cord_id: toInt64Str(snap.room.recordId),
          b2a3ttle: snap.battle,
        });
      },
    },
    {
      id: 21525,
      status: "implemented",
      note: "peak realmwar room guess history",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const list = [1, 2, 3, 4].map((r) => {
          const snap = buildPeakRoomSnapshot(db.realm, r, ctx.player, ctx.store, ctx.config, state.realm, ts);
          return {
            i2s3_guess: snap.guessId > 0 ? 1 : 0,
            r2o3om: r,
            s2t3age: snap.room.stage,
            r2e3cord: [{ t2i3mes: 1, r2e3cord_id: toInt64Str(snap.room.recordId) }],
            r2e3ward: formatRewardPair(snap.reward),
            b2a3ttle: [snap.left, snap.right].map((e) => ({
              i2d: toInt64Str(e.id),
              n2a3me: e.name,
              l2e3vel: clampInt(e.level, 1, 500),
              f2c: toInt64Str(e.fc),
              o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
              s2h3ow: e.show,
              s2r3v_id: clampInt(e.srvId, 1, 32767),
              i2s3_win: parsePosInt64(e.id) === parsePosInt64(snap.room.winId) ? 1 : 0,
              w2i3n: parsePosInt64(e.id) === parsePosInt64(snap.room.winId) ? 2 : 0,
            })),
          };
        });
        return reply(21525, { l2i3st: list });
      },
    },
    {
      id: 21526,
      status: "implemented",
      note: "peak realmwar zone point rankings",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const zp = db.realm.peakZonePoints || {};
        const zones = [1, 2, 3, 4].map((z) => ({ zone: z, point: toNum(zp[String(z)], 200 - z * 20) }));
        zones.sort((a, b) => b.point - a.point);
        return reply(21526, {
          l2i3st: zones.map((z, idx) => ({
            w2a3r_zone: z.zone,
            s2r3v: [{ s2r3v_id: z.zone }],
            p2o3int: clampInt(z.point, 0, 32767),
            r2a3nk: idx + 1,
          })),
        });
      },
    },
    {
      id: 21527,
      status: "implemented",
      note: "peak realmwar player point rankings",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const pruned = pruneDeletedEntries(db.realm.standings, ctx.store);
        if (state.realm.isSign) syncRealmPlayerRecord(db.realm, ctx.player, state.realm, ctx.config);
        if (pruned) saveGlobalDb(ctx.store, acc);
        const standings = buildSortedRealmStandings(db.realm, ctx.store);
        return reply(21527, {
          l2i3st: standings.slice(0, 32).map((r) => ({
            i2d: toInt64Str(r.id),
            n2a3me: r.name,
            l2e3vel: clampInt(r.level, 1, 500),
            f2c: toInt64Str(r.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, r.officer),
            s2h3ow: r.show,
            s2r3v_id: clampInt(r.srvId, 1, 32767),
            p2o3int: clampInt(toNum(db.realm.peakPoints?.[String(r.id)], r.point), 0, 32767),
            r2a3nk: clampInt(r.rank, 1, 127),
          })),
        });
      },
    },
    {
      id: 21528,
      status: "implemented",
      note: "peak realmwar knockout bracket list",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const list = [1, 2, 3, 4].map((r) => {
          const snap = buildPeakRoomSnapshot(db.realm, r, ctx.player, ctx.store, ctx.config, state.realm, ts);
          return {
            w2i3n_id: toInt64Str(snap.room.winId),
            s2t3age: snap.room.stage,
            r2o3om: r,
            b2a3ttle: [snap.left, snap.right].map((e, i) => ({
              i2d: toInt64Str(e.id),
              n2a3me: e.name,
              l2e3vel: clampInt(e.level, 1, 500),
              f2c: toInt64Str(e.fc),
              o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
              s2h3ow: e.show,
              s2r3v_id: clampInt(e.srvId, 1, 32767),
              i2s3_akt: i === 0 ? 1 : 0,
              w2i3n: parsePosInt64(e.id) === parsePosInt64(snap.room.winId) ? 2 : 0,
            })),
          };
        });
        return reply(21528, { l2i3st: list });
      },
    },
    {
      id: 21529,
      status: "implemented",
      note: "peak realmwar room battle record (persisted peakRooms & entity heroes)",
      fn: async (ctx) => {
        const { db, state, req, ts } = loadAll(ctx);
        const room = clampInt(toNum(req.r2o3om, 1), 1, 4);
        const stage = clampInt(toNum(req.s2t3age, 2), 1, 6);
        const snap = buildPeakRoomSnapshot(db.realm, room, ctx.player, ctx.store, ctx.config, state.realm, ts);
        return reply(21529, {
          s2t3age: stage,
          r2o3om: room,
          b2a3ttle: [snap.left, snap.right].map((e) => ({
            i2d: toInt64Str(e.id),
            n2a3me: e.name,
            l2e3vel: clampInt(e.level, 1, 500),
            f2c: toInt64Str(e.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
            s2h3ow: e.show,
            s2r3v_id: clampInt(e.srvId, 1, 32767),
            w2i3n: parsePosInt64(e.id) === parsePosInt64(snap.room.winId) ? 2 : 0,
          })),
          r2e3cord: [
            {
              t2i3mes: 1,
              r2e3cord_id: toInt64Str(snap.room.recordId),
              i2s3_win: parsePosInt64(snap.left.id) === parsePosInt64(snap.room.winId) ? 1 : 0,
              a2k3t_fc: toInt64Str(snap.left.fc),
              h2e3ro: resolveEntityHeroes(snap.left, ctx.player, ctx.store, ctx.config, true, room * 2),
              a2k3t_beast: buildDefaultBeast(room * 2, 10),
              a2k3t_lovers: buildDefaultLovers(room * 2, 10),
              d2e3f_fc: toInt64Str(snap.right.fc),
              d2e3f_hero: resolveEntityHeroes(snap.right, ctx.player, ctx.store, ctx.config, true, room * 2 + 1),
              d2e3f_beast: buildDefaultBeast(room * 2 + 1, 9),
              d2e3f_lovers: buildDefaultLovers(room * 2 + 1, 9),
            },
          ],
        });
      },
    },
    {
      id: 21530,
      status: "implemented",
      note: "peak realmwar pre-guess pool & player picks",
      fn: async (ctx) => {
        const { db, state } = loadAll(ctx);
        const candidates = getPeakCandidates(db.realm, ctx.store);
        const list = candidates.map((e, i) => ({
          i2d: toInt64Str(e.id),
          n2a3me: e.name,
          l2e3vel: clampInt(e.level, 1, 500),
          f2c: toInt64Str(e.fc),
          o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
          s2h3ow: e.show,
          s2r3v_id: clampInt(e.srvId, 1, 32767),
          n2u3m: clampInt(toNum(db.realm.preGuessCounts?.[String(e.id)], 10 - i * 2), 0, 32767),
        }));
        const zone = [1, 2, 3, 4].map((z) => {
          const e = candidates[z - 1] || makeNpcEntry(z - 1);
          return {
            w2a3r_zone: z,
            s2r3v: [{ s2r3v_id: z }],
            p2l3ayer: [
              {
                i2d: toInt64Str(e.id),
                n2a3me: e.name,
                l2e3vel: clampInt(e.level, 1, 500),
                f2c: toInt64Str(e.fc),
                o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
                s2h3ow: e.show,
                s2r3v_id: clampInt(e.srvId, 1, 32767),
              },
            ],
            f2c: toInt64Str(e.fc),
            f2i3rst: clampInt(toNum(db.realm.preGuessCounts?.[`z1_${z}`], 5), 0, 32767),
            l2a3st: clampInt(toNum(db.realm.preGuessCounts?.[`z2_${z}`], 3), 0, 32767),
          };
        });
        const preGuess = Object.entries(state.realm.preGuesses || {}).map(([t, target]) => ({
          t2y3pe: clampInt(toNum(t, 1), 1, 3),
          t2a3rget: toInt64Str(target),
        }));
        return reply(21530, { l2i3st: list, z2o3ne: zone, p2r3e_guess: preGuess });
      },
    },
    {
      id: 21531,
      status: "implemented",
      note: "peak realmwar place pre-guess (validates type/target, idempotent per type)",
      fn: async (ctx) => {
        const { acc, db, state, req } = loadAll(ctx);
        const type = toNum(req.t2y3pe, 0);
        const target = parsePosInt64(req.t2a3rget);
        if (type < 1 || type > 3 || target <= 0) {
          return reply(21531, { c2o3de: 0, m2s3g: "参数无效", t2y3pe: clampInt(type, -128, 127), t2a3rget: toInt64Str(target) });
        }
        if (type === 1 || type === 2) {
          if (target < 1 || target > 4) {
            return reply(21531, { c2o3de: 0, m2s3g: "战区无效", t2y3pe: type, t2a3rget: toInt64Str(target) });
          }
        } else {
          const candidates = getPeakCandidates(db.realm, ctx.store);
          if (!candidates.some((c) => parsePosInt64(c.id) === target)) {
            return reply(21531, { c2o3de: 0, m2s3g: "候选玩家无效", t2y3pe: type, t2a3rget: toInt64Str(target) });
          }
        }
        if (state.realm.preGuesses[String(type)]) {
          return reply(21531, { c2o3de: 0, m2s3g: "该项已竞猜", t2y3pe: type, t2a3rget: toInt64Str(state.realm.preGuesses[String(type)]) });
        }
        state.realm.preGuesses[String(type)] = target;
        const cKey = type === 3 ? String(target) : (type === 1 ? `z1_${target}` : `z2_${target}`);
        db.realm.preGuessCounts[cKey] = toNum(db.realm.preGuessCounts[cKey], 0) + 1;
        grantItems(ctx, getRealmGuessReward(ctx.config, 5));
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(21531, { c2o3de: 1, m2s3g: "竞猜成功", t2y3pe: type, t2a3rget: toInt64Str(target) });
      },
    },
    {
      id: 21532,
      status: "implemented",
      note: "peak realmwar room guess (validates room/target, idempotent per room)",
      fn: async (ctx) => {
        const { acc, db, state, req, ts } = loadAll(ctx);
        const room = toNum(req.r2o3om, 0);
        const targetId = parsePosInt64(req.i2d);
        if (room < 1 || room > 4 || targetId <= 0) {
          return reply(21532, { c2o3de: 0, m2s3g: "参数无效", r2o3om: clampInt(room, -128, 127), i2d: toInt64Str(targetId) });
        }
        if (state.realm.peakRoomGuesses[String(room)]) {
          return reply(21532, { c2o3de: 0, m2s3g: "该场次已竞猜", r2o3om: room, i2d: toInt64Str(state.realm.peakRoomGuesses[String(room)]) });
        }
        const snap = buildPeakRoomSnapshot(db.realm, room, ctx.player, ctx.store, ctx.config, state.realm, ts);
        if (targetId !== parsePosInt64(snap.left.id) && targetId !== parsePosInt64(snap.right.id)) {
          return reply(21532, { c2o3de: 0, m2s3g: "不在该场次对阵中", r2o3om: room, i2d: toInt64Str(0) });
        }
        state.realm.peakRoomGuesses[String(room)] = targetId;
        grantItems(ctx, getRealmGuessReward(ctx.config, 1));
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(21532, { c2o3de: 1, m2s3g: "竞猜成功", r2o3om: room, i2d: toInt64Str(targetId) });
      },
    },
    {
      id: 21533,
      status: "implemented",
      note: "peak realmwar claim champion worship reward (idempotent per season)",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        if (state.realm.worshipClaimed) {
          return reply(21533, { c2o3de: 0, m2s3g: "奖励已领取" });
        }
        state.realm.worshipClaimed = 1;
        grantItems(ctx, getRealmFinalReward(ctx.config, 17));
        savePlayer(ctx);
        return reply(21533, { c2o3de: 1, m2s3g: "领取成功" });
      },
    },
    {
      id: 21535,
      status: "implemented",
      note: "peak realmwar zone roster snapshot",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const candidates = getPeakCandidates(db.realm, ctx.store);
        const zone = [1, 2, 3, 4].map((z) => {
          const e = candidates[z - 1] || makeNpcEntry(z - 1);
          return {
            w2a3r_zone: z,
            s2r3v: [{ s2r3v_id: z }],
            p2l3ayer: [
              {
                i2d: toInt64Str(e.id),
                n2a3me: e.name,
                l2e3vel: clampInt(e.level, 1, 500),
                f2c: toInt64Str(e.fc),
                o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
                s2h3ow: e.show,
                s2r3v_id: clampInt(e.srvId, 1, 32767),
              },
            ],
            f2c: toInt64Str(e.fc),
          };
        });
        return reply(21535, { z2o3ne: zone });
      },
    },
  ];

  const fworldHandlers = [
    {
      id: 30201,
      status: "implemented",
      note: "fworld guard arena main info with daily reset & cross-player sync",
      fn: async (ctx) => {
        const { acc, db, state, ts } = loadAll(ctx);
        const fw = state.fworld;
        const pruned = pruneDeletedEntries(db.fworld.players, ctx.store);
        const { playerDirty, dbDirty } = syncFworldFromDb(db.fworld, ctx.player, fw);
        const brief = getPlayerBriefEx(ctx.player, ctx.config);
        syncFworldPlayerRecord(db.fworld, ctx.player, fw, ctx.config);
        if (playerDirty) savePlayer(ctx);
        if (pruned || dbDirty) saveGlobalDb(ctx.store, acc);
        const ranks = getSortedFworldRanks(db.fworld, ctx.store);
        const selfRank = getFworldRankOf(db.fworld, brief.id, ctx.store);
        return reply(30201, {
          g2r3ade: clampInt(fw.grade, 1, 6),
          s2t3ate: toNum(db.fworld.state, 1),
          s2t3ate_over_time: Math.max(ts + 3600, toNum(db.fworld.stateOverTime, ts + DAY_SEC * 7)),
          d2a3ily_count: clampInt(fw.dailyCount, 0, 127),
          r2a3nk_list: ranks.slice(0, 20).map((r) => ({
            r2a3nk: clampInt(r.rank, 1, 255),
            p2l3ayer_id: toInt64Str(r.id),
            n2a3me: r.name,
            s2c3ore: toNum(r.score, 1000),
            s2t3ate: clampInt(toNum(r.state, 0), 0, 255),
            l2e3vel: clampInt(r.level, 1, 500),
            s2h3ow: r.show,
            s2e3rver_id: toNum(r.srvId, SERVER_ID),
            f2c: toInt64Str(r.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, r.officer),
            f2c32: toInt64Str(r.fc2 || Math.floor(r.fc * 0.9)),
          })),
          i2s3_notice: fw.isNotice ? 1 : 0,
          o2l3d_state: clampInt(fw.oldState, 0, 10),
          f2r3ee_count: clampInt(fw.freeCount, 0, 127),
          b2u3y_times: clampInt(fw.buyTimes, 0, 32767),
          t2a3sk_list: (fw.claimedTasks || []).map((id) => ({ i2d: clampInt(id, 0, 65535) })),
          s2e3lf_rank: clampInt(selfRank, 1, 255),
          s2e3lf_score: toNum(fw.score, 1000),
          s2e3lf_state: fw.registered ? 1 : 0,
          s2e3lf_fc: toInt64Str(brief.fc),
          s2e3lf_officer: brief.officer,
          s2e3lf_fc2: toInt64Str(Math.floor(brief.fc * 0.9)),
          h2i3story_count: toNum(fw.historyCount, 0),
        });
      },
    },
    {
      id: 30202,
      status: "implemented",
      note: "fworld guard arena registration",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const fw = state.fworld;
        if (fw.registered) {
          return reply(30202, { c2o3de: 0, m2s3g: "已报名" });
        }
        pruneDeletedEntries(db.fworld.players, ctx.store);
        fw.registered = 1;
        fw.enemies = rollFworldEnemies(db.fworld, ctx.player, ctx.config, ctx.store);
        syncFworldPlayerRecord(db.fworld, ctx.player, fw, ctx.config);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(30202, { c2o3de: 1, m2s3g: "报名成功" });
      },
    },
    {
      id: 30203,
      status: "implemented",
      note: "fworld guard arena refresh enemies",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const fw = state.fworld;
        pruneDeletedEntries(db.fworld.players, ctx.store);
        fw.enemies = rollFworldEnemies(db.fworld, ctx.player, ctx.config, ctx.store);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(30203, {
          e2n3emy_list: fw.enemies.map((e) => ({
            i2n3dex: clampInt(e.index, 1, 127),
            i2d: toInt64Str(e.id),
            s2e3rver_id: toNum(e.srvId, SERVER_ID),
            n2a3me: e.name,
            l2e3v: clampInt(e.level, 1, 500),
            s2c3ore: toNum(e.score, 1000),
            f2c: toInt64Str(e.fc),
            s2h3ow: e.show,
            o2f3ficer: sanitizeOfficer(ctx.config, e.officer),
            f2c32: toInt64Str(e.fc2),
          })),
        });
      },
    },
    {
      id: 30204,
      status: "implemented",
      note: "fworld guard arena challenge enemy (free/ticket cost, pushes 30207/30205, cross-player sync)",
      fn: async (ctx) => {
        const { acc, db, state, req, ts } = loadAll(ctx);
        const fw = state.fworld;
        pruneDeletedEntries(db.fworld.players, ctx.store);
        syncFworldFromDb(db.fworld, ctx.player, fw);
        if (!Array.isArray(fw.enemies) || fw.enemies.length === 0) {
          fw.enemies = rollFworldEnemies(db.fworld, ctx.player, ctx.config, ctx.store);
        }
        const hasExplicitIdx = req.i2n3dex !== undefined && req.i2n3dex !== null;
        const idx = hasExplicitIdx ? toNum(req.i2n3dex, -1) : 1;
        const enemy = fw.enemies.find((e) => e.index === idx);
        if (!enemy) {
          return reply(30204, { c2o3de: 0, m2s3g: "目标不存在" });
        }

        if (fw.freeCount > 0) {
          fw.freeCount -= 1;
        } else {
          const lossCfg = parseBracketGoods(getFworldConst(ctx.config, "c2h3allenge_loss", "[{20120102,1}]"));
          const cost = lossCfg.length > 0 ? lossCfg : [{ id: 20120102, num: 1 }];
          if (!spendItems(ctx, cost)) {
            return reply(30204, { c2o3de: 0, m2s3g: "挑战券不足" });
          }
        }

        const brief = getPlayerBriefEx(ctx.player, ctx.config);
        syncFworldPlayerRecord(db.fworld, ctx.player, fw, ctx.config);
        const selfOldRank = getFworldRankOf(db.fworld, brief.id, ctx.store);
        const selfOldScore = toNum(fw.score, 1000);
        const enemyKey = String(enemy.id);
        const enemyDbRow = db.fworld.players[enemyKey];
        const enemyOldRank = getFworldRankOf(db.fworld, enemy.id, ctx.store);
        const enemyOldScore = toNum(enemyDbRow?.score ?? enemy.score, 1000);

        const enemyPlayer = (!enemy.isNpc && !isNpcId(enemy.id)) ? safeStorePlayer(ctx.store, enemy.id) : null;
        const replayId = toNum(db.fworld.nextReplayId, 3021000) + 1;
        db.fworld.nextReplayId = replayId;
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          defPlayer: enemyPlayer && enemyPlayer.state?.core?.heroes?.list?.length ? enemyPlayer : undefined,
          atkFc: brief.fc,
          enemyFc: Math.max(1000, toNum(enemyDbRow?.fc ?? enemy.fc, 50000)),
          enemyName: enemyDbRow?.name || enemy.name,
          enemyId: enemy.id,
          battleType: 30204,
          maxRounds: 15,
          playId: replayId,
          seed: (replayId * 7919 + brief.id) >>> 0,
        });
        const win = sim.win;
        const result = win ? 1 : 0;
        const minPt = Math.max(1, getFworldConst(ctx.config, "b2a3ttle_min_point", 6));
        const maxPt = Math.max(minPt, getFworldConst(ctx.config, "b2a3ttle_max_point", 30));
        const delta = clampInt(
          Math.round(minPt + ((maxPt - minPt) * (win ? 0.65 : 0.35))),
          minPt,
          maxPt,
        );
        const minScore = Math.max(0, getFworldConst(ctx.config, "m2i3n_battle_point", 1000) - 200);
        fw.score = win ? selfOldScore + delta : Math.max(minScore, selfOldScore - Math.floor(delta / 2));
        fw.dailyCount += 1;
        fw.historyCount += 1;
        fw.registered = 1;
        if (req.i2s3_skip !== undefined && req.i2s3_skip !== null) {
          fw.isSkip = toNum(req.i2s3_skip, 0) ? 1 : 0;
        }

        if (enemyDbRow) {
          enemyDbRow.score = win
            ? Math.max(minScore, enemyOldScore - Math.floor(delta / 2))
            : enemyOldScore + delta;
        }
        syncFworldPlayerRecord(db.fworld, ctx.player, fw, ctx.config);
        const selfNowRank = getFworldRankOf(db.fworld, brief.id, ctx.store);
        const enemyNowRank = getFworldRankOf(db.fworld, enemy.id, ctx.store);
        const enemyNowScore = toNum(enemyDbRow?.score, enemyOldScore);

        const pack = buildFworldBattlePack(ctx.player, enemyDbRow || enemy, ctx.config, 1, result, ctx.store, sim);

        fw.lastBattle = {
          isSkip: fw.isSkip,
          result,
          selfOldRank,
          selfOldScore,
          selfNowRank,
          selfNowScore: fw.score,
          enemyOldRank,
          enemyOldScore,
          enemyNowRank,
          enemyNowScore,
          enemyName: enemyDbRow?.name || enemy.name,
          enemyShow: enemyDbRow?.show || enemy.show,
          packList: [pack],
        };
        fw.records.unshift({ campType: 1, recordId: replayId, time: ts });
        if (fw.records.length > MAX_FWORLD_RECORDS) fw.records.length = MAX_FWORLD_RECORDS;

        db.fworld.replays[String(ts)] = {
          time: ts,
          replayId,
          result,
          self: { id: brief.id, name: brief.name, srvId: brief.srvId, level: brief.level, show: brief.show },
          enemy: {
            id: enemy.id,
            name: enemyDbRow?.name || enemy.name,
            srvId: enemyDbRow?.srvId || enemy.srvId,
            level: enemyDbRow?.level || enemy.level,
            show: enemyDbRow?.show || enemy.show,
          },
          unitList: pack.u2n3it_list,
        };
        pruneFworldReplays(db.fworld);

        const logEntry = {
          result,
          time: ts,
          atkId: brief.id,
          atkSrvId: brief.srvId,
          atkName: brief.name,
          atkLev: brief.level,
          atkRank: selfNowRank,
          atkScore: fw.score,
          atkDelta: fw.score - selfOldScore,
          atkShow: brief.show,
          atkOfficer: brief.officer,
          defId: enemy.id,
          defSrvId: enemyDbRow?.srvId || enemy.srvId,
          defName: enemyDbRow?.name || enemy.name,
          defLev: enemyDbRow?.level || enemy.level,
          defRank: enemyNowRank,
          defScore: enemyNowScore,
          defDelta: enemyNowScore - enemyOldScore,
          defShow: enemyDbRow?.show || enemy.show,
          defOfficer: sanitizeOfficer(ctx.config, enemyDbRow?.officer ?? enemy.officer),
        };
        fw.logs.unshift(logEntry);
        if (fw.logs.length > MAX_FWORLD_LOGS) fw.logs.length = MAX_FWORLD_LOGS;

        // Deliver cross-player defense log if target is an active real player
        if (!enemy.isNpc && !isNpcId(enemy.id) && isEntryAlive(enemyDbRow || enemy, ctx.store)) {
          if (!db.fworld.pendingLogs || typeof db.fworld.pendingLogs !== "object") {
            db.fworld.pendingLogs = {};
          }
          const pend = Array.isArray(db.fworld.pendingLogs[enemyKey])
            ? db.fworld.pendingLogs[enemyKey]
            : [];
          pend.unshift(logEntry);
          if (pend.length > MAX_FWORLD_LOGS) pend.length = MAX_FWORLD_LOGS;
          db.fworld.pendingLogs[enemyKey] = pend;
        }

        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);

        // Real client expects 30207 (settlement) and 30205 (replay IDs when not skipping) pushed after 30204
        if (typeof ctx.send === "function") {
          ctx.send(30207, buildFworldSettlementPayload(fw));
          if (!fw.isSkip) {
            ctx.send(30205, buildFworldRecordsPayload(fw));
          }
        }
        // Real-time cross-player defense log push to challenged online player via hub
        if (!enemy.isNpc && !isNpcId(enemy.id) && ctx.hub && typeof ctx.hub.sendToPlayer === "function" && enemy.id !== brief.id) {
          ctx.hub.sendToPlayer(enemy.id, 30210, reply(30210, {
            l2o3g_list: [{
              r2e3sult: logEntry.result,
              t2i3me: logEntry.time,
              a2t3k_id: toInt64Str(logEntry.atkId),
              a2t3k_server_id: toNum(logEntry.atkSrvId, SERVER_ID),
              a2t3k_name: logEntry.atkName,
              a2t3k_lev: clampInt(logEntry.atkLev, 1, 500),
              a2t3k_rank: clampInt(logEntry.atkRank, 0, 32767),
              a2t3k_score: toNum(logEntry.atkScore, 0),
              a2t3k_score_change: toNum(logEntry.atkDelta, 0),
              a2t3k_show: logEntry.atkShow,
              a2t3k_officer: sanitizeOfficer(ctx.config, logEntry.atkOfficer),
              d2e3f_id: toInt64Str(logEntry.defId),
              d2e3f_server_id: toNum(logEntry.defSrvId, SERVER_ID),
              d2e3f_name: logEntry.defName,
              d2e3f_lev: clampInt(logEntry.defLev, 1, 500),
              d2e3f_rank: clampInt(logEntry.defRank, 0, 32767),
              d2e3f_score: toNum(logEntry.defScore, 0),
              d2e3f_score_change: toNum(logEntry.defDelta, 0),
              d2e3f_show: logEntry.defShow,
              d2e3f_officer: sanitizeOfficer(ctx.config, logEntry.defOfficer),
            }],
          }));
        }

        return reply(30204, { c2o3de: 1, m2s3g: win ? "挑战胜利" : "挑战失败" });
      },
    },
    {
      id: 30205,
      status: "implemented",
      note: "fworld guard arena replay record IDs",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        return reply(30205, buildFworldRecordsPayload(state.fworld));
      },
    },
    {
      id: 30206,
      status: "implemented",
      note: "fworld select replay camp type",
      fn: async (ctx) => {
        const { state, req } = loadAll(ctx);
        const campType = req.c2a3mp_type === undefined ? 1 : toNum(req.c2a3mp_type, -1);
        if (campType < 1 || campType > 10) {
          return reply(30206, { c2a3mp_type: clampInt(campType, -32768, 32767), c2o3de: 0, m2s3g: "阵营参数无效" });
        }
        state.fworld.lastCampType = campType;
        savePlayer(ctx);
        return reply(30206, { c2a3mp_type: campType, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 30207,
      status: "implemented",
      note: "fworld latest battle settlement (simulateBattle-driven HP, rounds, and damage stats)",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        return reply(30207, buildFworldSettlementPayload(state.fworld));
      },
    },
    {
      id: 30208,
      status: "implemented",
      note: "fworld guard arena grade info",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        return reply(30208, {
          g2r3ade: clampInt(state.fworld.grade, 1, 6),
          o2l3d_grade: clampInt(state.fworld.oldGrade, 1, 6),
        });
      },
    },
    {
      id: 30209,
      status: "implemented",
      note: "fworld claim daily challenge task reward (idempotent)",
      fn: async (ctx) => {
        const { state, req } = loadAll(ctx);
        const taskId = toNum(req.i2d, 0);
        const fw = state.fworld;
        const cfg = getFworldTaskCfg(ctx.config, taskId);
        if (!cfg) {
          return reply(30209, { c2o3de: 0, m2s3g: "任务不存在", i2d: clampInt(taskId, 0, 32767) });
        }
        if (fw.claimedTasks.includes(taskId)) {
          return reply(30209, { c2o3de: 0, m2s3g: "奖励已领取", i2d: clampInt(taskId, 0, 32767) });
        }
        const needCount = toNum(cfg.c2o3unt, 1);
        if (fw.dailyCount < needCount) {
          return reply(30209, { c2o3de: 0, m2s3g: "挑战次数不足", i2d: clampInt(taskId, 0, 32767) });
        }
        fw.claimedTasks.push(taskId);
        const rewards = parseBracketGoods(cfg.a2w3ard);
        grantItems(ctx, rewards);
        savePlayer(ctx);
        return reply(30209, { c2o3de: 1, m2s3g: "领取成功", i2d: clampInt(taskId, 0, 32767) });
      },
    },
    {
      id: 30210,
      status: "implemented",
      note: "fworld battle logs (includes synced cross-player defense logs)",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const { playerDirty, dbDirty } = syncFworldFromDb(db.fworld, ctx.player, state.fworld);
        if (playerDirty) savePlayer(ctx);
        if (dbDirty) saveGlobalDb(ctx.store, acc);
        return reply(30210, {
          l2o3g_list: (state.fworld.logs || []).map((l) => ({
            r2e3sult: clampInt(l.result, 0, 127),
            t2i3me: toNum(l.time, 0),
            a2t3k_id: toInt64Str(l.atkId),
            a2t3k_server_id: toNum(l.atkSrvId, SERVER_ID),
            a2t3k_name: l.atkName || "",
            a2t3k_lev: clampInt(l.atkLev, 1, 500),
            a2t3k_rank: clampInt(l.atkRank, 0, 32767),
            a2t3k_score: toNum(l.atkScore, 0),
            a2t3k_score_change: clampInt(l.atkDelta, -32768, 32767),
            a2t3k_show: l.atkShow || [],
            a2t3k_officer: sanitizeOfficer(ctx.config, l.atkOfficer),
            d2e3f_id: toInt64Str(l.defId),
            d2e3f_server_id: toNum(l.defSrvId, SERVER_ID),
            d2e3f_name: l.defName || "",
            d2e3f_lev: clampInt(l.defLev, 1, 500),
            d2e3f_rank: clampInt(l.defRank, 0, 32767),
            d2e3f_score: toNum(l.defScore, 0),
            d2e3f_score_change: clampInt(l.defDelta, -32768, 32767),
            d2e3f_show: l.defShow || [],
            d2e3f_officer: sanitizeOfficer(ctx.config, l.defOfficer),
          })),
        });
      },
    },
    {
      id: 30211,
      status: "implemented",
      note: "fworld acknowledge notice",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        state.fworld.isNotice = 0;
        savePlayer(ctx);
        return reply(30211, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 30212,
      status: "implemented",
      note: "fworld buy challenge tickets (real currency deduction & strict daily cap)",
      fn: async (ctx) => {
        const { state, req } = loadAll(ctx);
        const fw = state.fworld;
        const maxBuy = Math.max(1, getFworldConst(ctx.config, "d2a3ily_buy_max_times", 50));
        const times = req.t2i3mes === undefined || req.t2i3mes === null ? 1 : toNum(req.t2i3mes, -1);
        if (times <= 0) {
          return reply(30212, { c2o3de: 0, m2s3g: "次数无效", b2u3y_times: clampInt(fw.buyTimes, 0, 32767) });
        }
        if (fw.buyTimes + times > maxBuy) {
          return reply(30212, { c2o3de: 0, m2s3g: "超过今日购买上限", b2u3y_times: clampInt(fw.buyTimes, 0, 32767) });
        }
        const unitCost = parseBracketGoods(getFworldConst(ctx.config, "b2u3y_challenge_cost", "[{1,20}]"));
        const baseCost = unitCost.length > 0 ? unitCost : [{ id: 1, num: 20 }];
        const totalCost = baseCost.map((c) => ({ id: c.id, num: c.num * times }));
        if (!spendItems(ctx, totalCost)) {
          return reply(30212, { c2o3de: 0, m2s3g: "货币不足", b2u3y_times: clampInt(fw.buyTimes, 0, 32767) });
        }
        const ticketId = Math.max(1, getFworldConst(ctx.config, "c2h3allenge_goods_id", 20120102));
        grantItems(ctx, [{ id: ticketId, num: times }]);
        fw.buyTimes += times;
        savePlayer(ctx);
        return reply(30212, { c2o3de: 1, m2s3g: "购买成功", b2u3y_times: clampInt(fw.buyTimes, 0, 32767) });
      },
    },
    {
      id: 30213,
      status: "implemented",
      note: "fworld toggle battle skip flag",
      fn: async (ctx) => {
        const { state, req } = loadAll(ctx);
        const skip = toNum(req.i2s3_skip, 0) ? 1 : 0;
        state.fworld.isSkip = skip;
        savePlayer(ctx);
        return reply(30213, { c2o3de: 1, m2s3g: "ok", i2s3_skip: skip });
      },
    },
    {
      id: 30214,
      status: "implemented",
      note: "fworld battle replay metadata & lineup snapshot by timestamp",
      fn: async (ctx) => {
        const { db, req } = loadAll(ctx);
        const t = toNum(req.t2i3me, 0);
        const rec = db.fworld.replays?.[String(t)];
        if (!rec) {
          return reply(30214, { t2i3me: t, o2b3ject_list: [], p2a3ck_list: [] });
        }
        return reply(30214, {
          t2i3me: toNum(rec.time, t),
          o2b3ject_list: [
            {
              g2r3oup: 1,
              p2l3ayer_id: toInt64Str(rec.self.id),
              n2a3me: rec.self.name,
              s2e3rver_id: toNum(rec.self.srvId, SERVER_ID),
              l2e3v: clampInt(rec.self.level, 1, 500),
              s2h3ow: rec.self.show || [],
            },
            {
              g2r3oup: 2,
              p2l3ayer_id: toInt64Str(rec.enemy.id),
              n2a3me: rec.enemy.name,
              s2e3rver_id: toNum(rec.enemy.srvId, SERVER_ID),
              l2e3v: clampInt(rec.enemy.level, 1, 500),
              s2h3ow: rec.enemy.show || [],
            },
          ],
          p2a3ck_list: [
            {
              r2e3play_id: toInt64Str(rec.replayId),
              r2e3sult: clampInt(rec.result, 0, 127),
              u2n3it_list: Array.isArray(rec.unitList) ? rec.unitList : [],
            },
          ],
        });
      },
    },
    {
      id: 30215,
      status: "implemented",
      note: "fworld guard arena leaderboard (schema field s2e3lf_fc2)",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        const pruned = pruneDeletedEntries(db.fworld.players, ctx.store);
        const { playerDirty, dbDirty } = syncFworldFromDb(db.fworld, ctx.player, state.fworld);
        syncFworldPlayerRecord(db.fworld, ctx.player, state.fworld, ctx.config);
        if (playerDirty) savePlayer(ctx);
        if (pruned || dbDirty) saveGlobalDb(ctx.store, acc);
        const ranks = getSortedFworldRanks(db.fworld, ctx.store);
        return reply(30215, {
          r2a3nk_list: ranks.slice(0, 50).map((r) => ({
            r2a3nk: clampInt(r.rank, 1, 255),
            p2l3ayer_id: toInt64Str(r.id),
            n2a3me: r.name,
            s2c3ore: toNum(r.score, 1000),
            s2t3ate: clampInt(toNum(r.state, 0), 0, 255),
            l2e3vel: clampInt(r.level, 1, 500),
            s2h3ow: r.show,
            s2e3rver_id: toNum(r.srvId, SERVER_ID),
            f2c: toInt64Str(r.fc),
            o2f3ficer: sanitizeOfficer(ctx.config, r.officer),
            s2e3lf_fc2: toInt64Str(r.fc2 || Math.floor(r.fc * 0.9)),
          })),
        });
      },
    },
  ];

  const kingHandlers = [
    {
      id: 31400,
      status: "implemented",
      note: "kingwar pre-tournament guess pool & player picks",
      fn: async (ctx) => {
        const { db, state } = loadAll(ctx);
        const k = state.king;
        const guessList = (db.king.fighters || []).map((raw, idx) => {
          const f = isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(idx);
          return {
            r2a3nk: idx + 1,
            p2l3ayer_id: toInt64Str(f.id),
            n2a3me: f.name,
            s2e3rver_id: toNum(f.srvId, SERVER_ID),
            l2e3vel: clampInt(f.level, 1, 500),
            f2c: toInt64Str(f.fc),
            s2h3ow: f.show,
            c2o3unt_list: Object.entries(raw?.guessCounts || {}).map(([t, c]) => ({
              t2y3pe: clampInt(toNum(t, 1), 1, 32767),
              c2o3unt: clampInt(toNum(c, 0), 0, 1000000),
            })),
          };
        });
        const selfGuess = Object.entries(k.preGuesses || {}).map(([t, pid]) => ({
          t2y3pe: clampInt(toNum(t, 1), 1, 32767),
          p2l3ayer_id: toInt64Str(pid),
        }));
        const lastSelfGuess = (k.lastSelfGuess || []).map((g) => {
          const fighter = resolveKingFighter(db.king, ctx.store, g.playerId, 0);
          return {
            t2y3pe: clampInt(toNum(g.type, 1), 1, 32767),
            p2l3ayer_id: toInt64Str(fighter.id),
            n2a3me: fighter.name,
            server_id: toNum(fighter.srvId, SERVER_ID),
            s2h3ow: fighter.show,
            i2s3_right: g.isRight ? 1 : 0,
          };
        });
        return reply(31400, { g2u3ess_list: guessList, s2e3lf_guess: selfGuess, l2a3st_self_guess: lastSelfGuess });
      },
    },
    {
      id: 31401,
      status: "implemented",
      note: "kingwar place pre-tournament guess (validates type 1..4 & fighter, idempotent per type)",
      fn: async (ctx) => {
        const { acc, db, state, req, ms } = loadAll(ctx);
        const type = toNum(req.t2y3pe, 0);
        const playerId = parsePosInt64(req.p2l3ayer_id);
        if (type < 1 || type > 4 || playerId <= 0) {
          return reply(31401, { c2o3de: 0, m2s3g: "参数无效" });
        }
        const k = state.king;
        const fighter = (db.king.fighters || []).find((f) => parsePosInt64(f?.id) === playerId && isEntryAlive(f, ctx.store));
        if (!fighter) {
          return reply(31401, { c2o3de: 0, m2s3g: "候选玩家不存在" });
        }
        if (k.preGuesses[String(type)]) {
          return reply(31401, { c2o3de: 0, m2s3g: "该项已竞猜" });
        }
        k.preGuesses[String(type)] = playerId;
        fighter.guessCounts = fighter.guessCounts || {};
        fighter.guessCounts[String(type)] = toNum(fighter.guessCounts[String(type)], 0) + 1;

        const day = todayKey(ms);
        if (k.preGuessRewardedDay !== day) {
          k.preGuessRewardedDay = day;
          const award = parseBracketGoods(getKingConst(ctx.config, "b2e3fore_guess_award", "{1,100}"));
          if (award.length > 0) grantItems(ctx, award);
        }
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(31401, { c2o3de: 1, m2s3g: "竞猜成功" });
      },
    },
    {
      id: 31402,
      status: "implemented",
      note: "kingwar status & phase timers (automated multi-stage scheduler + simulateBattle settlement + hub broadcast)",
      fn: async (ctx) => {
        const { db, ts } = loadAll(ctx);
        const activePair = getKingActivePair(db.king);
        return reply(31402, {
          is_open_kf: toNum(db.king.isOpenKf, 1),
          s2t3atus: clampInt(toNum(db.king.status, 1), 0, 2),
          s2t3age: activePair.stage,
          b2a3ttle_status: clampInt(toNum(db.king.battleStatus, 1), 0, 5),
          b2a3ttle_status_end_time: Math.max(ts + 300, toNum(db.king.battleStatusEndTime, ts + 300)),
          o2v3er_time: Math.max(ts + 3600, toNum(db.king.overTime, ts + DAY_SEC * 3)),
        });
      },
    },
    {
      id: 31404,
      status: "implemented",
      note: "kingwar stage bracket & player pre-guesses",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        return reply(31404, {
          s2t3age_list: buildKingStageList(db.king, ctx.store, ts),
          s2e3lf_guess: Object.entries(state.king.preGuesses || {}).map(([t, pid]) => ({
            t2y3pe: clampInt(toNum(t, 1), 1, 32767),
            p2l3ayer_id: toInt64Str(pid),
          })),
        });
      },
    },
    {
      id: 31405,
      status: "implemented",
      note: "kingwar ranking & likes summary",
      fn: async (ctx) => {
        const { db, state } = loadAll(ctx);
        const selfId = parsePosInt64(ctx.player?.id);
        let selfRank = 0;
        const topList = (db.king.fighters || []).map((raw, idx) => {
          const f = isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(idx);
          if (parsePosInt64(f.id) === selfId) selfRank = idx + 1;
          return {
            r2a3nk: idx + 1,
            p2l3ayer_id: toInt64Str(f.id),
            n2a3me: f.name,
            s2e3rver_id: toNum(f.srvId, SERVER_ID),
            l2e3vel: clampInt(f.level, 1, 500),
            f2c: toInt64Str(f.fc),
            s2h3ow: f.show,
            l2i3ke_count: toNum(raw?.likeCount, 0),
            i2s3_like: state.king.likedIds.includes(f.id) ? 1 : 0,
          };
        });
        const totalLikes = topList.reduce((sum, r) => sum + r.l2i3ke_count, 0);
        return reply(31405, {
          c2u3r_rank: selfRank,
          m2a3x_rank: selfRank,
          l2i3ke_count: totalLikes,
          t2o3p_list: topList,
        });
      },
    },
    {
      id: 31406,
      status: "implemented",
      note: "kingwar player current match preview (persisted activePair & entity heroes)",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const pair = getKingActivePair(db.king);
        const f0 = resolveKingFighter(db.king, ctx.store, pair.leftId, 0);
        const f1 = resolveKingFighter(db.king, ctx.store, pair.rightId, 1);
        const selfId = parsePosInt64(ctx.player?.id);
        const joined = (db.king.fighters || []).some((f) => parsePosInt64(f?.id) === selfId) ? 1 : 0;
        return reply(31406, {
          l2i3st: [
            buildKingFightUnit(f0, ctx.player, ctx.store, ctx.config, 1),
            buildKingFightUnit(f1, ctx.player, ctx.store, ctx.config, 2),
          ],
          r2e3cord_id: toInt64Str(pair.recordId),
          i2s3_join: joined,
        });
      },
    },
    {
      id: 31407,
      status: "implemented",
      note: "kingwar full stage match history",
      fn: async (ctx) => {
        const { db, ts } = loadAll(ctx);
        return reply(31407, { l2i3st: buildKingStageList(db.king, ctx.store, ts) });
      },
    },
    {
      id: 31408,
      status: "implemented",
      note: "kingwar active guess match details & wager state",
      fn: async (ctx) => {
        const { db, state } = loadAll(ctx);
        const pair = getKingActivePair(db.king);
        const f0 = resolveKingFighter(db.king, ctx.store, pair.leftId, 0);
        const f1 = resolveKingFighter(db.king, ctx.store, pair.rightId, 1);
        return reply(31408, {
          l2i3st: [
            buildKingFightUnit(f0, ctx.player, ctx.store, ctx.config, 1),
            buildKingFightUnit(f1, ctx.player, ctx.store, ctx.config, 2),
          ],
          r2e3cord_id: toInt64Str(pair.recordId),
          g2u3ess_coin: toNum(state.king.guessCoin, 100),
          g2u3ess_tar_id: toInt64Str(state.king.guessTarId),
          g2u3ess_tar_coin: toNum(state.king.guessTarCoin, 0),
          p2l3ayer_id: toInt64Str(ctx.player?.id || 0),
        });
      },
    },
    {
      id: 31409,
      status: "implemented",
      note: "kingwar place coin wager (deducts real guessCoin pool, updates pool)",
      fn: async (ctx) => {
        const { acc, db, state, req } = loadAll(ctx);
        const tarId = parsePosInt64(req.t2a3r_id);
        const coin = toNum(req.c2o3in, 0);
        const k = state.king;
        if (tarId <= 0 || coin <= 0) {
          return reply(31409, { c2o3de: 0, m2s3g: "参数无效" });
        }
        const pair = getKingActivePair(db.king);
        if (tarId !== pair.leftId && tarId !== pair.rightId) {
          return reply(31409, { c2o3de: 0, m2s3g: "不在当前对阵中" });
        }
        const curTar = parsePosInt64(k.guessTarId);
        if (curTar > 0 && curTar !== tarId) {
          return reply(31409, { c2o3de: 0, m2s3g: "不能更换竞猜目标" });
        }
        if (toNum(k.guessCoin, 0) < coin) {
          return reply(31409, { c2o3de: 0, m2s3g: "竞猜币不足" });
        }
        const isFirstWager = toNum(k.guessTarCoin, 0) === 0;
        k.guessCoin = toNum(k.guessCoin, 0) - coin;
        k.guessTarId = tarId;
        k.guessTarCoin = toNum(k.guessTarCoin, 0) + coin;

        const key = String(tarId);
        if (!db.king.guessPools[key]) {
          db.king.guessPools[key] = { totalCoin: 0, num: 0, pos: tarId === pair.leftId ? 1 : 2 };
        }
        db.king.guessPools[key].totalCoin = toNum(db.king.guessPools[key].totalCoin, 0) + coin;
        if (isFirstWager) {
          db.king.guessPools[key].num = toNum(db.king.guessPools[key].num, 0) + 1;
        }

        k.guessHistory.unshift({
          stage: pair.stage,
          recordId: pair.recordId,
          tarId,
          leftId: pair.leftId,
          rightId: pair.rightId,
          coin,
          result: 2, // pending
        });
        if (k.guessHistory.length > MAX_KING_GUESS_HISTORY) {
          k.guessHistory.length = MAX_KING_GUESS_HISTORY;
        }

        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(31409, { c2o3de: 1, m2s3g: "下注成功" });
      },
    },
    {
      id: 31410,
      status: "implemented",
      note: "kingwar open red bag (idempotent per season, grants real reward & updates count)",
      fn: async (ctx) => {
        const { acc, db, state } = loadAll(ctx);
        if (state.king.redBagClaimed) {
          return reply(31410, { c2o3de: 0, m2s3g: "红包已领取" });
        }
        state.king.redBagClaimed = 1;
        db.king.redBagCount = clampInt(toNum(db.king.redBagCount, 0) + 1, 0, 32767);
        const baseAward = parseBracketGoods(getKingConst(ctx.config, "r2e3d_bad_base_award", "[{2,8888}]"));
        const rewards = baseAward.length > 0 ? baseAward : [{ id: 2, num: 8888 }];
        grantItems(ctx, rewards);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        return reply(31410, { c2o3de: 1, m2s3g: "领取成功" });
      },
    },
    {
      id: 31412,
      status: "implemented",
      note: "kingwar participation & best fighter info",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const rawBest = db.king.fighters?.[0];
        const best = rawBest && isEntryAlive(rawBest, ctx.store) ? rawBest : makeNpcEntry(0);
        const selfId = parsePosInt64(ctx.player?.id);
        const joined = (db.king.fighters || []).some((f) => parsePosInt64(f?.id) === selfId) ? 1 : 0;
        return reply(31412, {
          i2s3_join: joined,
          s2e3lf_num: joined ? 1 : 0,
          i2s3_open: 1,
          b2e3st_id: toInt64Str(best.id),
          b2e3st_name: best.name,
          server_id: toNum(best.srvId, SERVER_ID),
          b2e3st_level: clampInt(best.level, 1, 500),
          b2e3st_show: best.show,
          b2e3st_num: clampInt((db.king.fighters || []).length, 0, 32767),
        });
      },
    },
    {
      id: 31413,
      status: "implemented",
      note: "kingwar player guess history",
      fn: async (ctx) => {
        const { db, state } = loadAll(ctx);
        const pair = getKingActivePair(db.king);
        const entries = Array.isArray(state.king.guessHistory) ? state.king.guessHistory : [];
        return reply(31413, {
          l2i3st: entries.map((g) => {
            const left = resolveKingFighter(db.king, ctx.store, g.leftId || pair.leftId, 0);
            const right = resolveKingFighter(db.king, ctx.store, g.rightId || pair.rightId, 1);
            const res = clampInt(toNum(g.result, 2), 0, 10);
            return {
              s2t3age: clampInt(toNum(g.stage, pair.stage), 1, 10),
              r2e3cord_id: toInt64Str(g.recordId || pair.recordId),
              g2u3ess_result: res,
              g2a3in_coin: toNum(res === 1 ? toNum(g.coin, 0) * 2 : 0, 0),
              o2b3ject_list: [left, right].map((f, idx) => ({
                p2o3s: idx + 1,
                p2l3ayer_id: toInt64Str(f.id),
                n2a3me: f.name,
                l2e3v: clampInt(f.level, 1, 500),
                s2e3rver_id: toNum(f.srvId, SERVER_ID),
                f2c: toInt64Str(f.fc),
                s2h3ow: f.show,
                r2e3sult: res === 2 ? 2 : (parsePosInt64(f.id) === parsePosInt64(g.tarId) ? res : (res === 1 ? 0 : 1)),
              })),
            };
          }),
        });
      },
    },
    {
      id: 31415,
      status: "implemented",
      note: "kingwar top 8 leaderboard",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        return reply(31415, {
          t2o3p_list: (db.king.fighters || []).slice(0, 8).map((raw, idx) => {
            const f = isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(idx);
            return {
              r2a3nk: idx + 1,
              p2l3ayer_id: toInt64Str(f.id),
              n2a3me: f.name,
              s2e3rver_id: toNum(f.srvId, SERVER_ID),
              l2e3vel: clampInt(f.level, 1, 500),
              f2c: toInt64Str(f.fc),
              s2h3ow: f.show,
            };
          }),
        });
      },
    },
    {
      id: 31416,
      status: "implemented",
      note: "kingwar wager pool summary",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const list = Object.entries(db.king.guessPools || {}).map(([pid, info]) => ({
          p2l3ayer_id: toInt64Str(parsePosInt64(pid)),
          t2o3tal_coin: toNum(info?.totalCoin, 0),
          n2u3m: clampInt(toNum(info?.num, 0), 0, 32767),
          p2o3s: clampInt(toNum(info?.pos, 1), 1, 10),
        }));
        return reply(31416, { o2b3ject_list: list });
      },
    },
    {
      id: 31417,
      status: "implemented",
      note: "kingwar finalist lineup preview (persisted activePair & entity heroes)",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const pair = getKingActivePair(db.king);
        const f0 = resolveKingFighter(db.king, ctx.store, pair.leftId, 0);
        const f1 = resolveKingFighter(db.king, ctx.store, pair.rightId, 1);
        return reply(31417, {
          l2i3st: [
            buildKingFightUnit(f0, ctx.player, ctx.store, ctx.config, 1),
            buildKingFightUnit(f1, ctx.player, ctx.store, ctx.config, 2),
          ],
        });
      },
    },
    {
      id: 31418,
      status: "implemented",
      note: "kingwar season start timestamp",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        return reply(31418, { s2t3art_time: toNum(db.king.startTime, 0) });
      },
    },
    {
      id: 31419,
      status: "implemented",
      note: "kingwar red bag open timestamp",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        return reply(31419, { o2p3en_red_time: toNum(db.king.openRedTime, 0) });
      },
    },
    {
      id: 31421,
      status: "implemented",
      note: "kingwar stage rank reward preview",
      fn: async (ctx) => {
        const { db } = loadAll(ctx);
        const rankAwards = getKingRankAwards(ctx.config);
        const list = (db.king.fighters || []).slice(0, 4).map((raw, idx) => {
          const f = isEntryAlive(raw, ctx.store) ? raw : makeNpcEntry(idx);
          const row = rankAwards.find((r) => idx + 1 >= toNum(r.m2i3n_rank) && idx + 1 <= toNum(r.m2a3x_rank)) || rankAwards[0];
          const goods = parseBracketGoods(row?.a2w3ard);
          return {
            p2l3ayer_id: toInt64Str(f.id),
            n2a3me: f.name,
            s2e3rver_id: toNum(f.srvId, SERVER_ID),
            l2e3vel: clampInt(f.level, 1, 500),
            f2c: toInt64Str(f.fc),
            s2h3ow: f.show,
            a2w3ard: goods.map((g) => ({ g2o3ods_id: g.id, n2u3m: g.num })),
          };
        });
        return reply(31421, { l2i3st: [{ s2t3age: 1, a2w3ard_list: list }] });
      },
    },
    {
      id: 31422,
      status: "implemented",
      note: "kingwar correct pre-guess count",
      fn: async (ctx) => {
        const { state } = loadAll(ctx);
        return reply(31422, { c2n3t: clampInt(state.king.guessRightCount, 0, 127) });
      },
    },
    {
      id: 31423,
      status: "implemented",
      note: "kingwar red bag info & award table",
      fn: async (ctx) => {
        const { db, state, ts } = loadAll(ctx);
        const rawBest = db.king.fighters?.[0];
        const best = rawBest && isEntryAlive(rawBest, ctx.store) ? rawBest : makeNpcEntry(0);
        const rbRows = getKingRedBagAwards(ctx.config);
        const awardList = rbRows.map((r) => {
          const goods = parseBracketGoods(r.a2w3ard);
          const list = goods.length > 0 ? goods : [{ id: 2, num: 8888 }];
          return {
            a2w3ard: list.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
            c2o3unt: clampInt(toNum(r.m2a3x_count, 1), 1, 1000),
          };
        });
        return reply(31423, {
          i2d: 1,
          n2a3me: best.name,
          server_id: toNum(best.srvId, SERVER_ID),
          s2h3ow: best.show,
          c2o3unt: clampInt(toNum(db.king.redBagCount, 1), 0, 32767),
          i2s3_join: state.king.redBagClaimed ? 1 : 0,
          o2p3en_sec: Math.max(0, toNum(db.king.openRedTime, ts) - ts),
          a2w3ard_list: awardList,
        });
      },
    },
  ];

  return [...realmHandlers, ...fworldHandlers, ...kingHandlers];
}

const TOURNAMENT_PHASE_SEC = 600;

function simulateEntityPair(store, config, left, right, battleType, seed) {
  const leftPlayer = safeStorePlayer(store, left?.id);
  const rightPlayer = safeStorePlayer(store, right?.id);
  const sim = simulateBattle({
    player: leftPlayer || { id: left?.id || 950001, name: left?.name || "选手A", level: left?.level || 50 },
    config,
    defPlayer: rightPlayer && rightPlayer.state?.core?.heroes?.list?.length ? rightPlayer : undefined,
    atkFc: Math.max(1000, toNum(left?.fc, 50000)),
    enemyFc: Math.max(1000, toNum(right?.fc, 50000)),
    enemyName: right?.name || "选手B",
    enemyId: right?.id || 950002,
    battleType,
    maxRounds: 15,
    seed,
    saveReplay: false,
  });
  return sim.win ? left : right;
}

export function runWarASchedulerTick(tickCtx) {
  const { store, config, protocol, hub } = tickCtx || {};
  if (!store || !protocol) return { realmAdvanced: false, peakAdvanced: false, kingAdvanced: false };
  const ms = toNum(tickCtx.nowMs, Date.now());
  const ts = toNum(tickCtx.nowSec, Math.floor(ms / 1000));
  const { acc, db } = loadWarADb(store, ms);
  let dirty = false;
  let realmAdvanced = false;
  let peakAdvanced = false;
  let kingAdvanced = false;

  // 1) Realmwar automated stage progression
  if (!db.realm.stageNextAt) {
    db.realm.stageNextAt = ts + TOURNAMENT_PHASE_SEC;
    dirty = true;
  } else if (ts >= toNum(db.realm.stageNextAt, 0)) {
    db.realm.stage = (toNum(db.realm.stage, 0) + 1) % 7;
    db.realm.battleStatus = db.realm.stage === 0 ? 1 : (db.realm.battleStatus === 1 ? 2 : 1);
    db.realm.stageNextAt = ts + TOURNAMENT_PHASE_SEC;
    db.realm.endTs = ts + TOURNAMENT_PHASE_SEC;
    if (db.realm.guessMatch && db.realm.battleStatus === 2) {
      const gm = db.realm.guessMatch;
      const left = resolveRealmEntity(db.realm, store, gm.leftId, 0);
      const right = resolveRealmEntity(db.realm, store, gm.rightId, 1);
      const winner = simulateEntityPair(store, config, left, right, 21505, (ts + toNum(gm.recordId, 1)) >>> 0);
      gm.winId = winner?.id || left.id;
      gm.battleStatus = 2;
      gm.stage = db.realm.stage;
    }
    realmAdvanced = true;
    dirty = true;
  }

  // 2) Peak Realmwar automated stage progression & simulateBattle room settlement
  if (!db.realm.peakNextAt) {
    db.realm.peakNextAt = ts + TOURNAMENT_PHASE_SEC;
    dirty = true;
  } else if (ts >= toNum(db.realm.peakNextAt, 0)) {
    const nextPeakStage = (toNum(db.realm.peakStage, 2) % 6) + 1;
    db.realm.peakStage = nextPeakStage;
    db.realm.peakBattleStatus = toNum(db.realm.peakBattleStatus, 1) === 1 ? 2 : 1;
    db.realm.peakNextAt = ts + TOURNAMENT_PHASE_SEC;
    for (const r of [1, 2, 3, 4]) {
      const room = db.realm.peakRooms?.[String(r)];
      if (!room) continue;
      const left = resolveRealmEntity(db.realm, store, room.leftId, (r - 1) * 2);
      const right = resolveRealmEntity(db.realm, store, room.rightId, (r - 1) * 2 + 1);
      const winner = simulateEntityPair(store, config, left, right, 21524, (ts + r * 31) >>> 0);
      room.winId = winner?.id || left.id;
      room.stage = nextPeakStage;
      room.battleStatus = db.realm.peakBattleStatus;
      room.startTime = ts;
      const winZone = clampInt(toNum(winner?.realm, r), 1, 4);
      db.realm.peakZonePoints[String(winZone)] = toNum(db.realm.peakZonePoints[String(winZone)], 0) + 10;
    }
    peakAdvanced = true;
    dirty = true;
  }

  // 3) Kingwar automated phase progression & simulateBattle active pair settlement
  if (ts >= toNum(db.king.battleStatusEndTime, 0)) {
    const pair = getKingActivePair(db.king);
    const left = resolveKingFighter(db.king, store, pair.leftId, 0);
    const right = resolveKingFighter(db.king, store, pair.rightId, 1);
    const winner = simulateEntityPair(store, config, left, right, 31406, (ts + toNum(pair.recordId, 1)) >>> 0);
    pair.winId = winner?.id || left.id;
    pair.stage = (toNum(pair.stage, 3) % 4) + 1;
    db.king.nextRecordId = toNum(db.king.nextRecordId, 3141000) + 1;
    pair.recordId = db.king.nextRecordId;
    db.king.battleStatus = (toNum(db.king.battleStatus, 1) % 5) + 1;
    db.king.battleStatusEndTime = ts + 300;
    db.king.overTime = Math.max(ts + 3600, toNum(db.king.overTime, ts + DAY_SEC * 3));
    kingAdvanced = true;
    dirty = true;
  }

  if (dirty) saveGlobalDb(store, acc);
  if (hub) {
    if (realmAdvanced && protocol.s1toc2.has(21501)) {
      if (typeof hub.onlinePlayerIds === "function" && typeof hub.sendToPlayer === "function" && typeof store.getPlayer === "function") {
        for (const pid of hub.onlinePlayerIds()) {
          const p = store.getPlayer(pid);
          const rSt = p?.state?.slg?.warA?.realm;
          const baseStage = clampInt(toNum(db.realm.stage, 0), 0, 6);
          hub.sendToPlayer(pid, 21501, fillReply(protocol, 21501, {
            i2s3_sign: rSt?.isSign ? 1 : 0,
            r2e3alm: clampInt(toNum(rSt?.realm, 1), 1, 4),
            s2t3atus: clampInt(toNum(db.realm.status, 1), 0, 1),
            s2t3age: rSt?.isSign ? Math.max(1, baseStage) : baseStage,
            b2a3ttle_status: clampInt(toNum(db.realm.battleStatus, 1), 1, 2),
            e2n3d_time: Math.max(ts + 3600, toNum(db.realm.endTs, ts + DAY_SEC)),
            s2h3ow_time: toNum(db.realm.nextTs, ts + DAY_SEC * 7),
          }));
        }
      } else if (typeof hub.broadcast === "function") {
        hub.broadcast(21501, fillReply(protocol, 21501, {
          s2t3atus: clampInt(toNum(db.realm.status, 1), 0, 1),
          s2t3age: clampInt(toNum(db.realm.stage, 0), 0, 6),
          b2a3ttle_status: clampInt(toNum(db.realm.battleStatus, 1), 1, 2),
          e2n3d_time: Math.max(ts + 3600, toNum(db.realm.endTs, ts + DAY_SEC)),
          s2h3ow_time: toNum(db.realm.nextTs, ts + DAY_SEC * 7),
        }));
      }
    }
    if (peakAdvanced && protocol.s1toc2.has(21523) && typeof hub.broadcast === "function") {
      hub.broadcast(21523, fillReply(protocol, 21523, {
        s2t3atus: clampInt(toNum(db.realm.peakStatus, 1), 0, 1),
        s2t3age: clampInt(toNum(db.realm.peakStage, 2), 0, 6),
        b2a3ttle_status: clampInt(toNum(db.realm.peakBattleStatus, 1), 1, 3),
        e2n3d_time: Math.max(ts + 3600, toNum(db.realm.endTs, ts + DAY_SEC)),
        s2h3ow_time: toNum(db.realm.nextTs, ts + DAY_SEC * 7),
        r2o3om: clampInt(toNum(db.realm.peakRoom, 1), 1, 4),
      }));
    }
    if (kingAdvanced && protocol.s1toc2.has(31402) && typeof hub.broadcast === "function") {
      const pair = getKingActivePair(db.king);
      hub.broadcast(31402, fillReply(protocol, 31402, {
        is_open_kf: toNum(db.king.isOpenKf, 1),
        s2t3atus: clampInt(toNum(db.king.status, 1), 0, 2),
        s2t3age: pair.stage,
        b2a3ttle_status: clampInt(toNum(db.king.battleStatus, 1), 0, 5),
        b2a3ttle_status_end_time: Math.max(ts + 300, toNum(db.king.battleStatusEndTime, ts + 300)),
        o2v3er_time: Math.max(ts + 3600, toNum(db.king.overTime, ts + DAY_SEC * 3)),
      }));
    }
  }
  return { realmAdvanced, peakAdvanced, kingAdvanced };
}

export default {
  async register(dispatch, deps) {
    const defs = buildHandlers(deps);
    registerHandlers(dispatch, deps.protocol, defs, WAR_A_PATH);
    if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("slg-war-a-tick", {
        intervalMs: 30000,
        run: (tickCtx) => runWarASchedulerTick({ ...tickCtx, protocol: deps.protocol }),
        onDay: (tickCtx) => runWarASchedulerTick({ ...tickCtx, protocol: deps.protocol }),
        onWeek: (tickCtx) => {
          loadWarADb(tickCtx.store, tickCtx.nowMs);
          return runWarASchedulerTick({ ...tickCtx, protocol: deps.protocol });
        },
      });
    }
  },
};
