// SLG War Batch A shared state, config helpers, NPC/formation/battle builders.
// Covers: realmwarctrl.ts (215xx), fworldctrl.ts (302xx), kingwarctrl.ts (314xx).
//
// Persistence:
//   - Per-player state: player.state.slg.warA (via getBucket + savePlayer)
//   - Shared cross-player state: __xk_slg_war_a_system__ / slgWarADb (via loadGlobalDb + saveGlobalDb)
import {
  toNum,
  clampInt,
  toInt64Str,
  nowSec,
  todayKey,
  weekKey,
  getBucket,
  loadGlobalDb,
  readConfig,
  parseGoodsStr,
  safePlayerBrief,
} from "../ext-helpers.js";

export const WAR_A_SYS_UID = "__xk_slg_war_a_system__";
export const WAR_A_DB_FIELD = "slgWarADb";
export const WAR_A_PATH = "systems/slg/war-a.js";
export const SERVER_ID = 1;
export const DAY_SEC = 86400;
export const MAX_FWORLD_LOGS = 20;
export const MAX_FWORLD_RECORDS = 10;
export const MAX_FWORLD_REPLAYS = 200;
export const MAX_REALM_RECORDS = 20;
export const MAX_KING_GUESS_HISTORY = 50;

const NPC_ID_MIN = 950001;
const NPC_ID_MAX = 950099;
const DEFAULT_HERO_IDS = [101010, 102010, 102020, 103010, 103020, 104010];
const DEFAULT_BEAST_ID = 1001;
const DEFAULT_LOVER_ID = 1001;

const NPC_ROSTER = [
  { id: 950001, name: "星岚守卫", level: 68, fc: 185000, realm: 1, officer: 1, srvId: 1 },
  { id: 950002, name: "赤焰骑士", level: 65, fc: 168000, realm: 2, officer: 2, srvId: 1 },
  { id: 950003, name: "霜羽行者", level: 62, fc: 152000, realm: 3, officer: 3, srvId: 2 },
  { id: 950004, name: "苍穹圣盾", level: 60, fc: 139000, realm: 4, officer: 4, srvId: 2 },
  { id: 950005, name: "永夜剑影", level: 58, fc: 126000, realm: 1, officer: 1, srvId: 3 },
  { id: 950006, name: "晨曦法师", level: 56, fc: 114000, realm: 2, officer: 1, srvId: 3 },
  { id: 950007, name: "绯月猎手", level: 54, fc: 102000, realm: 3, officer: 1, srvId: 4 },
  { id: 950008, name: "岚风领主", level: 52, fc: 91000, realm: 4, officer: 1, srvId: 4 },
  { id: 950009, name: "曜石先锋", level: 50, fc: 82000, realm: 1, officer: 1, srvId: 5 },
  { id: 950010, name: "碧海游侠", level: 48, fc: 74000, realm: 2, officer: 1, srvId: 5 },
  { id: 950011, name: "雷霆战锤", level: 46, fc: 67000, realm: 3, officer: 1, srvId: 6 },
  { id: 950012, name: "青羽祭司", level: 44, fc: 60000, realm: 4, officer: 1, srvId: 6 },
  { id: 950013, name: "银翼枪兵", level: 42, fc: 54000, realm: 1, officer: 1, srvId: 7 },
  { id: 950014, name: "暮光刺客", level: 40, fc: 48000, realm: 2, officer: 1, srvId: 7 },
  { id: 950015, name: "熔岩铁卫", level: 38, fc: 42000, realm: 3, officer: 1, srvId: 8 },
  { id: 950016, name: "微风吟游", level: 36, fc: 36000, realm: 4, officer: 1, srvId: 8 },
];

// ---------- Safe ID / player lookup helpers ----------

export function isNpcId(id) {
  const n = toNum(id, 0);
  return n >= NPC_ID_MIN && n <= NPC_ID_MAX;
}

/** Parse a strictly positive safe-integer ID from number, bigint, decimal, or "hi~lo" int64 string. */
export function parsePosInt64(v) {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v <= 0) return 0;
    return v;
  }
  if (typeof v === "bigint") {
    if (v <= 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) return 0;
    return Number(v);
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return 0;
    if (s.includes("~")) {
      const parts = s.split("~").map((p) => p.trim());
      if (parts.length !== 2 || !/^[+-]?\d+$/.test(parts[0]) || !/^[+-]?\d+$/.test(parts[1])) {
        return 0;
      }
      const hi = BigInt(parts[0]);
      const loRaw = BigInt(parts[1]);
      if (loRaw < 0n || loRaw > 0xffffffffn) return 0;
      const val = (hi << 32n) | loRaw;
      if (val <= 0n || val > BigInt(Number.MAX_SAFE_INTEGER)) return 0;
      return Number(val);
    }
    if (!/^\d+$/.test(s)) return 0;
    const val = BigInt(s);
    if (val <= 0n || val > BigInt(Number.MAX_SAFE_INTEGER)) return 0;
    return Number(val);
  }
  return 0;
}

export function safeStorePlayer(store, id) {
  const n = parsePosInt64(id);
  if (n <= 0 || n > 0xffffffff || isNpcId(n)) return null;
  if (!store || typeof store.getPlayer !== "function") return null;
  try {
    return store.getPlayer(n) || null;
  } catch {
    return null;
  }
}

export function isEntryAlive(entry, store) {
  if (!entry || typeof entry !== "object") return false;
  const id = parsePosInt64(entry.id);
  if (id <= 0) return false;
  if (entry.isNpc || isNpcId(id)) return true;
  if (!store || typeof store.getPlayer !== "function") return true;
  return Boolean(safeStorePlayer(store, id));
}

export function pruneDeletedEntries(table, store) {
  if (!table || typeof table !== "object" || !store || typeof store.getPlayer !== "function") {
    return false;
  }
  let changed = false;
  for (const [key, entry] of Object.entries(table)) {
    if (!isEntryAlive(entry, store)) {
      delete table[key];
      changed = true;
    }
  }
  return changed;
}

export function sanitizeOfficer(config, officer) {
  const id = toNum(officer, 0);
  if (id <= 0) return 0;
  const cfg = readConfig(config, "o4f5ficer_cfg");
  const rows = cfg?.["1"];
  if (rows && typeof rows === "object") {
    return rows[String(id)] ? clampInt(id, 0, 127) : 0;
  }
  return id <= 4 ? id : 0;
}

// ---------- Generic config parsing ----------

export function parseBracketGoods(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return parseGoodsStr(raw);
  const s = String(raw).replace(/^\[|\]$/g, "");
  return parseGoodsStr(s);
}

export function getRealmCfg(config) {
  return readConfig(config, "r4e5alm_arena_cfg") || {};
}

export function getRealmConst(config, key, fallback) {
  const row = getRealmCfg(config)?.["1"]?.[key];
  if (!row || row.v2a3lue === undefined) return fallback;
  return typeof fallback === "number" ? toNum(row.v2a3lue, fallback) : String(row.v2a3lue);
}

export function getRealmGuessReward(config, type = 1) {
  const row = getRealmCfg(config)?.["2"]?.[String(type)];
  const parsed = parseBracketGoods(row?.r2e3ward);
  if (parsed.length > 0) return parsed;
  const fallback = parseBracketGoods(getRealmConst(config, "f2i3nal_first_guess", "{30140401,1}"));
  return fallback.length > 0 ? fallback : [{ id: 30140401, num: 1 }];
}

export function getRealmFinalReward(config, rank = 1) {
  const table = getRealmCfg(config)?.["6"] || {};
  for (const row of Object.values(table)) {
    const min = toNum(row?.m2i3n, 1);
    const max = toNum(row?.m2a3x, 9999);
    if (rank >= min && rank <= max) {
      const parsed = parseBracketGoods(row?.r2e3ward);
      if (parsed.length > 0) return parsed;
    }
  }
  const fallback = parseBracketGoods(getRealmConst(config, "f2i3nal_zone_first", "{30140401,1}"));
  return fallback.length > 0 ? fallback : [{ id: 30140401, num: 1 }];
}

export function getFworldCfg(config) {
  return readConfig(config, "a4r5ena_guard_cfg") || {};
}

export function getFworldConst(config, key, fallback) {
  const row = getFworldCfg(config)?.["1"]?.[key];
  if (!row || row.v2a3l === undefined) return fallback;
  return typeof fallback === "number" ? toNum(row.v2a3l, fallback) : String(row.v2a3l);
}

export function getFworldTaskCfg(config, taskId) {
  const tasks = getFworldCfg(config)?.["5"] || {};
  return tasks[String(taskId)] || tasks[taskId] || null;
}

export function getFworldAllTasks(config) {
  const tasks = getFworldCfg(config)?.["5"] || {};
  const list = Object.values(tasks).filter((t) => t && toNum(t.i2d, 0) > 0);
  if (list.length > 0) return list.sort((a, b) => toNum(a.i2d) - toNum(b.i2d));
  return [
    { i2d: 101, c2o3unt: 1, a2w3ard: "{37,20}" },
    { i2d: 102, c2o3unt: 3, a2w3ard: "{37,30}" },
    { i2d: 103, c2o3unt: 5, a2w3ard: "{37,50}" },
  ];
}

export function getFworldGradeCfg(config, grade) {
  const grades = getFworldCfg(config)?.["2"] || {};
  return grades[String(grade)] || grades["1"] || { g2r3ade: clampInt(grade, 1, 6), flag: 0, n2a3me: "侍徒" };
}

export function getKingCfg(config) {
  return readConfig(config, "k4i5ng_war_cfg") || {};
}

export function getKingConst(config, key, fallback) {
  const row = getKingCfg(config)?.["1"]?.[key];
  if (!row || row.v2a3lue === undefined) return fallback;
  return typeof fallback === "number" ? toNum(row.v2a3lue, fallback) : String(row.v2a3lue);
}

export function getKingRankAwards(config) {
  const rows = getKingCfg(config)?.["2"] || {};
  return Object.values(rows).filter(Boolean).sort((a, b) => toNum(a.m2i3n_rank) - toNum(b.m2i3n_rank));
}

export function getKingRedBagAwards(config) {
  const rows = getKingCfg(config)?.["3"] || {};
  return Object.values(rows).filter(Boolean).sort((a, b) => toNum(a.i2d) - toNum(b.i2d));
}

// ---------- Appearance / formation builders ----------

export function buildShowPairs(player, fallbackHead = 101010) {
  const head = toNum(player?.state?.core?.h2e3ad, 0) || fallbackHead;
  const frame = toNum(player?.state?.core?.h2e3ad_frame, 0);
  const pairs = [{ k2e3y: 1, v2a3l: String(head) }];
  if (frame > 0) pairs.push({ k2e3y: 2, v2a3l: String(frame) });
  return pairs;
}

export function playerFcOf(player) {
  const coreFc = toNum(player?.state?.core?.f2c, 0);
  if (coreFc > 0) return coreFc;
  const lv = Math.max(1, toNum(player?.level, 1));
  return Math.max(10000, lv * 2000);
}

function assignUniquePos(chosen) {
  const used = new Set();
  return chosen.map((h, idx) => {
    let pos = clampInt(toNum(h.p2o3s ?? h.pos, idx + 1), 1, 6);
    if (used.has(pos)) {
      for (let p = 1; p <= 6; p++) {
        if (!used.has(p)) { pos = p; break; }
      }
    }
    used.add(pos);
    return pos;
  });
}

export function buildPlayerHeroes(player, config, includeRealmColor = true) {
  const heroCfg = readConfig(config, "h4e5ro_cfg");
  const heroMap = heroCfg?.["2"] || heroCfg || {};
  const rawHeroes = player?.state?.core?.heroes;
  const coreHeroes = Array.isArray(rawHeroes) ? rawHeroes : (Array.isArray(rawHeroes?.list) ? rawHeroes.list : []);
  const chosen = coreHeroes.slice(0, 6);
  if (chosen.length === 0) {
    const lv = Math.max(1, toNum(player?.level, 30));
    return DEFAULT_HERO_IDS.slice(0, 5).map((baseId, idx) => {
      const cfg = heroMap[String(baseId)] || {};
      const out = {
        i2d: idx + 1,
        b2a3se_id: baseId,
        s2t3age: clampInt(Math.floor(lv / 10), 1, 15),
        l2e3v: clampInt(lv, 1, 500),
        s2t3ar: clampInt(3 + (idx % 3), 1, 15),
        p2o3s: idx + 1,
        e2x3tra_attr: [],
        h2n3_base_id: 0,
      };
      if (includeRealmColor) {
        out.h2e3ro_realm = clampInt(toNum(cfg.r2e3alm, (idx % 4) + 1), 1, 6);
        out.c2o3lor = clampInt(toNum(cfg.c2o3lor, 4), 1, 7);
      }
      return out;
    });
  }
  const positions = assignUniquePos(chosen);
  return chosen.map((h, idx) => {
    const baseId = toNum(h.b2a3se_id ?? h.base_id, DEFAULT_HERO_IDS[idx % DEFAULT_HERO_IDS.length]);
    const cfg = heroMap[String(baseId)] || {};
    const out = {
      i2d: toNum(h.i2d ?? h.id, idx + 1),
      b2a3se_id: baseId,
      s2t3age: clampInt(toNum(h.s2t3age ?? h.stage, 1), 0, 50),
      l2e3v: clampInt(toNum(h.l2e3v ?? h.lev, player?.level || 1), 1, 500),
      s2t3ar: clampInt(toNum(h.s2t3ar ?? h.star, 3), 1, 20),
      p2o3s: positions[idx],
      e2x3tra_attr: [],
      h2n3_base_id: toNum(h.h2n3_base_id, 0),
    };
    if (includeRealmColor) {
      out.h2e3ro_realm = clampInt(toNum(h.r2e3alm ?? cfg.r2e3alm, (idx % 4) + 1), 1, 6);
      out.c2o3lor = clampInt(toNum(h.c2o3lor ?? cfg.c2o3lor, 4), 1, 7);
    }
    return out;
  });
}

export function buildNpcHeroes(seed = 0, level = 50, includeRealmColor = true) {
  return DEFAULT_HERO_IDS.slice(0, 5).map((baseId, idx) => {
    const rotated = DEFAULT_HERO_IDS[(idx + Math.abs(seed)) % DEFAULT_HERO_IDS.length];
    const out = {
      i2d: 1000 + (Math.abs(seed) % 1000) * 10 + idx + 1,
      b2a3se_id: rotated || baseId,
      s2t3age: clampInt(Math.floor(level / 12), 1, 12),
      l2e3v: clampInt(level, 1, 500),
      s2t3ar: clampInt(3 + ((idx + seed) % 3), 1, 12),
      p2o3s: idx + 1,
      e2x3tra_attr: [],
      h2n3_base_id: 0,
    };
    if (includeRealmColor) {
      out.h2e3ro_realm = ((idx + Math.abs(seed)) % 4) + 1;
      out.c2o3lor = 4;
    }
    return out;
  });
}

export function resolveEntityHeroes(entity, selfPlayer, store, config, includeRealmColor = true, seed = 0) {
  const eid = parsePosInt64(entity?.id);
  if (eid > 0 && eid === parsePosInt64(selfPlayer?.id)) {
    return buildPlayerHeroes(selfPlayer, config, includeRealmColor);
  }
  const other = safeStorePlayer(store, eid);
  if (other) {
    return buildPlayerHeroes(other, config, includeRealmColor);
  }
  return buildNpcHeroes(seed || eid || 1, toNum(entity?.level, 50), includeRealmColor);
}

export function buildDefaultBeast(seed = 0, lev = 10) {
  return [{
    b2e3ast_id: DEFAULT_BEAST_ID + (Math.abs(seed) % 3),
    s2t3ar_stage: 1,
    b2e3ast_star: clampInt(1 + (Math.abs(seed) % 5), 1, 10),
    b2e3ast_lev: clampInt(lev, 1, 100),
    b2e3ast_pos: 1,
    a2w3ake: 0,
  }];
}

export function buildDefaultLovers(seed = 0, lev = 10) {
  return [{
    p2o3s: 1,
    b2a3se_id: DEFAULT_LOVER_ID + (Math.abs(seed) % 2),
    s2t3ar: 1,
    l2e3v: clampInt(lev, 1, 100),
    c2o3lor: 3,
  }];
}

export function getPlayerBriefEx(player, config = null) {
  const b = safePlayerBrief(player);
  const fc = playerFcOf(player);
  const realm = clampInt(toNum(player?.state?.slg?.warA?.realm?.realm, 0) || ((b.id % 4) + 1), 1, 4);
  const rawOfficer = toNum(player?.state?.core?.officer, 0);
  const officer = config ? sanitizeOfficer(config, rawOfficer) : clampInt(rawOfficer, 0, 4);
  return {
    id: b.id,
    name: b.name,
    level: b.level,
    fc,
    realm,
    officer,
    srvId: SERVER_ID,
    show: buildShowPairs(player),
  };
}

export function getNpcRoster() {
  return NPC_ROSTER;
}

export function makeNpcEntry(idx = 0) {
  const n = NPC_ROSTER[((idx % NPC_ROSTER.length) + NPC_ROSTER.length) % NPC_ROSTER.length];
  return {
    id: n.id,
    name: n.name,
    level: n.level,
    fc: n.fc,
    realm: n.realm,
    officer: n.officer,
    srvId: n.srvId,
    show: [{ k2e3y: 1, v2a3l: String(DEFAULT_HERO_IDS[Math.abs(idx) % DEFAULT_HERO_IDS.length]) }],
    isNpc: true,
  };
}

// ---------- Persistent global DB & player state ----------

function makeSeasonId(nowMs) {
  return weekKey(nowMs);
}

function makeDefaultGuessMatch(ts) {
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
    recordId: 2151000,
  };
}

function makeRealmDefaultDb(nowMs) {
  const season = makeSeasonId(nowMs);
  const ts = Math.floor(nowMs / 1000);
  const standings = {};
  for (let i = 0; i < 8; i++) {
    const npc = makeNpcEntry(i);
    standings[String(npc.id)] = {
      ...npc,
      point: 1200 - i * 40,
      win: 8 - Math.min(6, i),
      fail: i % 4,
      signed: true,
      isNpc: true,
    };
  }
  const peakRooms = {};
  for (let r = 1; r <= 4; r++) {
    const left = makeNpcEntry((r - 1) * 2);
    const right = makeNpcEntry((r - 1) * 2 + 1);
    const winId = left.fc >= right.fc ? left.id : right.id;
    peakRooms[String(r)] = {
      room: r,
      stage: 2,
      battleStatus: 1,
      startTime: ts - 600,
      leftId: left.id,
      rightId: right.id,
      winId,
      recordId: 2150000 + r,
    };
  }
  return {
    season,
    status: 1,
    stage: 0,
    battleStatus: 1,
    peakStatus: 1,
    peakStage: 2,
    peakBattleStatus: 1,
    peakRoom: 1,
    startTs: ts - 3600,
    nextTs: ts + DAY_SEC * 7,
    endTs: ts + DAY_SEC,
    nextRecordId: 2151000,
    standings,
    champions: {
      1: makeNpcEntry(0),
      2: makeNpcEntry(1),
      3: makeNpcEntry(2),
      4: makeNpcEntry(3),
    },
    guessMatch: makeDefaultGuessMatch(ts),
    peakRooms,
    peakPoints: {},
    peakZonePoints: { 1: 180, 2: 145, 3: 120, 4: 95 },
    preGuessCounts: {},
  };
}

function makeFworldDefaultDb(nowMs) {
  const season = makeSeasonId(nowMs);
  const ts = Math.floor(nowMs / 1000);
  const players = {};
  for (let i = 0; i < 12; i++) {
    const npc = makeNpcEntry(i);
    players[String(npc.id)] = {
      id: npc.id,
      name: npc.name,
      level: npc.level,
      fc: npc.fc,
      fc2: Math.floor(npc.fc * 0.9),
      officer: npc.officer,
      srvId: npc.srvId,
      show: npc.show,
      score: 1250 - i * 30,
      grade: clampInt(4 - Math.floor(i / 4), 1, 6),
      state: i < 4 ? 1 : 0,
      isNpc: true,
    };
  }
  return {
    season,
    state: 1, // 1=open
    stateOverTime: ts + DAY_SEC * 7,
    nextReplayId: 3021000,
    players,
    replays: {},
    pendingLogs: {},
  };
}

function makeKingDefaultDb(nowMs) {
  const season = makeSeasonId(nowMs);
  const ts = Math.floor(nowMs / 1000);
  const fighters = [];
  for (let i = 0; i < 8; i++) {
    const npc = makeNpcEntry(i);
    fighters.push({
      ...npc,
      likeCount: Math.max(5, 50 - i * 5),
      guessCounts: { 1: 10 - i, 2: 8 - Math.min(7, i) },
      isNpc: true,
    });
  }
  return {
    season,
    isOpenKf: 1,
    status: 1,
    battleStatus: 1,
    startTime: ts - 1800,
    openRedTime: ts + 60,
    overTime: ts + DAY_SEC * 3,
    battleStatusEndTime: ts + 300,
    nextRecordId: 3141000,
    fighters,
    likes: {},
    redBagCount: 1,
    guessPools: {
      [String(fighters[0].id)]: { totalCoin: 500, num: 5, pos: 1 },
      [String(fighters[1].id)]: { totalCoin: 350, num: 4, pos: 2 },
    },
    activePair: {
      leftId: fighters[0].id,
      rightId: fighters[1].id,
      recordId: 3140001,
      stage: 3, // top 8 / semi / final representation
    },
  };
}

export function loadWarADb(store, ctxNowMs = Date.now()) {
  const season = makeSeasonId(ctxNowMs);
  const ts = Math.floor(ctxNowMs / 1000);
  const { acc, db } = loadGlobalDb(store, WAR_A_SYS_UID, WAR_A_DB_FIELD, () => ({
    version: 1,
    realm: makeRealmDefaultDb(ctxNowMs),
    fworld: makeFworldDefaultDb(ctxNowMs),
    king: makeKingDefaultDb(ctxNowMs),
  }));

  if (!db.realm || typeof db.realm !== "object") db.realm = makeRealmDefaultDb(ctxNowMs);
  if (!db.fworld || typeof db.fworld !== "object") db.fworld = makeFworldDefaultDb(ctxNowMs);
  if (!db.king || typeof db.king !== "object") db.king = makeKingDefaultDb(ctxNowMs);

  if (db.realm.season !== season) {
    db.realm = makeRealmDefaultDb(ctxNowMs);
  }
  if (db.fworld.season !== season) {
    db.fworld = makeFworldDefaultDb(ctxNowMs);
  }
  if (db.king.season !== season) {
    db.king = makeKingDefaultDb(ctxNowMs);
  }

  // Backfill fields missing in legacy persisted store.json
  if (!db.realm.guessMatch || typeof db.realm.guessMatch !== "object") {
    db.realm.guessMatch = makeDefaultGuessMatch(ts);
  }
  if (db.realm.status === undefined) db.realm.status = 1;
  if (db.realm.stage === undefined) db.realm.stage = 0;
  if (db.realm.battleStatus === undefined) db.realm.battleStatus = 1;
  if (db.realm.peakStatus === undefined) db.realm.peakStatus = 1;
  if (db.realm.peakStage === undefined) db.realm.peakStage = 2;
  if (db.realm.peakBattleStatus === undefined) db.realm.peakBattleStatus = 1;
  if (db.realm.peakRoom === undefined) db.realm.peakRoom = 1;
  if (!db.realm.standings || typeof db.realm.standings !== "object") db.realm.standings = makeRealmDefaultDb(ctxNowMs).standings;
  if (!db.realm.champions || typeof db.realm.champions !== "object") db.realm.champions = makeRealmDefaultDb(ctxNowMs).champions;
  if (!db.realm.peakRooms || typeof db.realm.peakRooms !== "object") db.realm.peakRooms = makeRealmDefaultDb(ctxNowMs).peakRooms;
  if (!db.realm.peakPoints || typeof db.realm.peakPoints !== "object") db.realm.peakPoints = {};
  if (!db.realm.peakZonePoints || typeof db.realm.peakZonePoints !== "object") db.realm.peakZonePoints = { 1: 180, 2: 145, 3: 120, 4: 95 };
  if (!db.realm.preGuessCounts || typeof db.realm.preGuessCounts !== "object") db.realm.preGuessCounts = {};

  if (!db.fworld.players || typeof db.fworld.players !== "object") db.fworld.players = makeFworldDefaultDb(ctxNowMs).players;
  if (!db.fworld.replays || typeof db.fworld.replays !== "object") db.fworld.replays = {};
  if (!db.fworld.pendingLogs || typeof db.fworld.pendingLogs !== "object") db.fworld.pendingLogs = {};

  if (!Array.isArray(db.king.fighters) || db.king.fighters.length === 0) {
    db.king = makeKingDefaultDb(ctxNowMs);
  }
  if (db.king.isOpenKf === undefined) db.king.isOpenKf = 1;
  if (db.king.status === undefined) db.king.status = 1;
  if (db.king.battleStatus === undefined) db.king.battleStatus = 1;
  if (!db.king.guessPools || typeof db.king.guessPools !== "object") db.king.guessPools = {};
  if (!db.king.activePair || typeof db.king.activePair !== "object") {
    db.king.activePair = {
      leftId: db.king.fighters[0].id,
      rightId: (db.king.fighters[1] || makeNpcEntry(1)).id,
      recordId: 3140001,
      stage: 3,
    };
  }

  return { acc, db };
}

export function ensurePlayerWarA(player, config, ctxNowMs = Date.now()) {
  const day = todayKey(ctxNowMs);
  const season = makeSeasonId(ctxNowMs);
  const baseFree = Math.max(1, getFworldConst(config, "f2r3ee_count", 5));
  const baseGuessCoin = Math.max(100, getKingConst(config, "b2a3se_guess_coin", 100));

  const root = getBucket(player, "slg", "warA", () => ({
    realm: {
      season,
      isSign: 0,
      realm: 0,
      point: 1000,
      win: 0,
      fail: 0,
      guessId: 0,
      preGuesses: {},
      peakRoomGuesses: {},
      worshipClaimed: 0,
      lastLoop: 1,
      prelimMatch: null,
      prelimRecords: [],
    },
    fworld: {
      season,
      day,
      registered: 0,
      grade: 1,
      oldGrade: 1,
      score: Math.max(100, getFworldConst(config, "b2a3se_point", 1000)),
      freeCount: baseFree,
      buyTimes: 0,
      dailyCount: 0,
      historyCount: 0,
      isNotice: 1,
      isSkip: 0,
      oldState: 0,
      claimedTasks: [],
      enemies: [],
      logs: [],
      records: [],
      lastBattle: null,
      lastCampType: 1,
    },
    king: {
      season,
      day,
      preGuesses: {},
      lastSelfGuess: [],
      guessCoin: baseGuessCoin,
      guessTarId: 0,
      guessTarCoin: 0,
      likedIds: [],
      redBagClaimed: 0,
      guessHistory: [],
      guessRightCount: 0,
      preGuessRewardedDay: "",
    },
  }));

  if (!root.realm || typeof root.realm !== "object") root.realm = {};
  if (!root.fworld || typeof root.fworld !== "object") root.fworld = {};
  if (!root.king || typeof root.king !== "object") root.king = {};

  // Realm season reset
  if (root.realm.season !== season) {
    root.realm.season = season;
    root.realm.isSign = 0;
    root.realm.point = 1000;
    root.realm.win = 0;
    root.realm.fail = 0;
    root.realm.guessId = 0;
    root.realm.preGuesses = {};
    root.realm.peakRoomGuesses = {};
    root.realm.worshipClaimed = 0;
    root.realm.lastLoop = 1;
    root.realm.prelimMatch = null;
    root.realm.prelimRecords = [];
  }
  if (!root.realm.preGuesses || typeof root.realm.preGuesses !== "object") root.realm.preGuesses = {};
  if (!root.realm.peakRoomGuesses || typeof root.realm.peakRoomGuesses !== "object") root.realm.peakRoomGuesses = {};
  if (!Array.isArray(root.realm.prelimRecords)) root.realm.prelimRecords = [];
  if (!root.realm.realm) root.realm.realm = (toNum(player?.id, 1) % 4) + 1;

  // Fworld season + daily reset
  if (root.fworld.season !== season) {
    root.fworld.season = season;
    root.fworld.oldGrade = toNum(root.fworld.grade, 1) || 1;
    root.fworld.score = Math.max(100, getFworldConst(config, "b2a3se_point", 1000));
    root.fworld.registered = 0;
    root.fworld.enemies = [];
    root.fworld.records = [];
    root.fworld.logs = [];
    root.fworld.lastBattle = null;
    root.fworld.isNotice = 1;
  }
  if (root.fworld.day !== day) {
    root.fworld.day = day;
    root.fworld.dailyCount = 0;
    root.fworld.buyTimes = 0;
    root.fworld.freeCount = baseFree;
    root.fworld.claimedTasks = [];
  }
  if (!Array.isArray(root.fworld.claimedTasks)) root.fworld.claimedTasks = [];
  if (!Array.isArray(root.fworld.enemies)) root.fworld.enemies = [];
  if (!Array.isArray(root.fworld.logs)) root.fworld.logs = [];
  if (!Array.isArray(root.fworld.records)) root.fworld.records = [];

  // Kingwar season + daily reset
  if (root.king.season !== season) {
    root.king.season = season;
    root.king.lastSelfGuess = Object.entries(root.king.preGuesses || {}).map(([t, id]) => ({
      type: toNum(t, 1),
      playerId: toNum(id, 0),
      isRight: 0,
    }));
    root.king.preGuesses = {};
    root.king.guessCoin = baseGuessCoin;
    root.king.guessTarId = 0;
    root.king.guessTarCoin = 0;
    root.king.redBagClaimed = 0;
    root.king.guessHistory = [];
    root.king.guessRightCount = 0;
  }
  if (root.king.day !== day) {
    root.king.day = day;
    root.king.likedIds = [];
  }
  if (!root.king.preGuesses || typeof root.king.preGuesses !== "object") root.king.preGuesses = {};
  if (!Array.isArray(root.king.lastSelfGuess)) root.king.lastSelfGuess = [];
  if (!Array.isArray(root.king.likedIds)) root.king.likedIds = [];
  if (!Array.isArray(root.king.guessHistory)) root.king.guessHistory = [];

  return root;
}

// ---------- Fworld ranking & battle helpers ----------

/** Pull external score changes (e.g. defense losses) and pending defense logs into player state. */
export function syncFworldFromDb(fwDb, player, fwState) {
  let playerDirty = false;
  let dbDirty = false;
  const selfId = parsePosInt64(player?.id);
  if (selfId <= 0) return { playerDirty, dbDirty };
  const key = String(selfId);

  const row = fwDb.players?.[key];
  if (fwState.registered && row && !row.isNpc) {
    const dbScore = toNum(row.score, fwState.score);
    if (dbScore !== toNum(fwState.score, 1000)) {
      fwState.score = dbScore;
      playerDirty = true;
    }
  }

  const pending = fwDb.pendingLogs?.[key];
  if (Array.isArray(pending) && pending.length > 0) {
    for (let i = pending.length - 1; i >= 0; i--) {
      fwState.logs.unshift(pending[i]);
    }
    if (fwState.logs.length > MAX_FWORLD_LOGS) fwState.logs.length = MAX_FWORLD_LOGS;
    delete fwDb.pendingLogs[key];
    playerDirty = true;
    dbDirty = true;
  }
  return { playerDirty, dbDirty };
}

export function syncFworldPlayerRecord(fwDb, player, fwState, config = null) {
  const brief = getPlayerBriefEx(player, config);
  if (brief.id <= 0) return;
  const key = String(brief.id);
  fwDb.players[key] = {
    id: brief.id,
    name: brief.name,
    level: brief.level,
    fc: brief.fc,
    fc2: Math.floor(brief.fc * 0.9),
    officer: brief.officer,
    srvId: brief.srvId,
    show: brief.show,
    score: toNum(fwState.score, 1000),
    grade: clampInt(toNum(fwState.grade, 1), 1, 6),
    state: fwState.registered ? 1 : 0,
    isNpc: false,
  };
}

export function getSortedFworldRanks(fwDb, store = null) {
  const list = Object.values(fwDb.players || {}).filter((p) => isEntryAlive(p, store));
  list.sort((a, b) => {
    const ds = toNum(b.score, 0) - toNum(a.score, 0);
    if (ds !== 0) return ds;
    const df = toNum(b.fc, 0) - toNum(a.fc, 0);
    if (df !== 0) return df;
    return toNum(a.id, 0) - toNum(b.id, 0);
  });
  return list.map((p, idx) => ({ ...p, rank: idx + 1 }));
}

export function getFworldRankOf(fwDb, playerId, store = null) {
  const ranks = getSortedFworldRanks(fwDb, store);
  const found = ranks.find((r) => toNum(r.id, 0) === toNum(playerId, 0));
  return found ? found.rank : ranks.length + 1;
}

export function rollFworldEnemies(fwDb, player, config, store = null) {
  const enemyNum = clampInt(getFworldConst(config, "e2n3emy_num", 5), 1, 10);
  const selfId = toNum(player?.id, 0);
  const candidates = getSortedFworldRanks(fwDb, store).filter((p) => toNum(p.id, 0) !== selfId);
  const picked = candidates.slice(0, enemyNum);
  while (picked.length < enemyNum) {
    const npc = makeNpcEntry(picked.length + 3);
    picked.push({
      ...npc,
      fc2: Math.floor(npc.fc * 0.9),
      score: Math.max(850, 1050 - picked.length * 25),
      grade: 1,
      state: 0,
      isNpc: true,
    });
  }
  return picked.map((e, idx) => ({
    index: idx + 1,
    id: toNum(e.id, 0),
    srvId: toNum(e.srvId, SERVER_ID),
    name: e.name || `守卫${idx + 1}`,
    level: clampInt(toNum(e.level, 40), 1, 500),
    score: toNum(e.score, 1000),
    fc: toNum(e.fc, 50000),
    fc2: toNum(e.fc2, Math.floor(toNum(e.fc, 50000) * 0.9)),
    officer: sanitizeOfficer(config, e.officer),
    show: Array.isArray(e.show) && e.show.length > 0 ? e.show : [{ k2e3y: 1, v2a3l: String(DEFAULT_HERO_IDS[idx % DEFAULT_HERO_IDS.length]) }],
    isNpc: Boolean(e.isNpc || isNpcId(e.id)),
  }));
}

export function pruneFworldReplays(fwDb) {
  if (!fwDb?.replays || typeof fwDb.replays !== "object") return;
  const keys = Object.keys(fwDb.replays);
  if (keys.length <= MAX_FWORLD_REPLAYS) return;
  keys.sort((a, b) => toNum(fwDb.replays[a]?.replayId, 0) - toNum(fwDb.replays[b]?.replayId, 0));
  const dropCount = keys.length - MAX_FWORLD_REPLAYS;
  for (let i = 0; i < dropCount; i++) {
    delete fwDb.replays[keys[i]];
  }
}

export function buildFworldBattlePack(player, enemy, config, campType, result, store = null, simResult = null) {
  const selfBrief = getPlayerBriefEx(player, config);
  const selfHeroes = buildPlayerHeroes(player, config, false);
  const enemyHeroes = resolveEntityHeroes(enemy, player, store, config, false, toNum(enemy.id, 1));
  const atkHp = Math.max(50000, Math.floor(selfBrief.fc * 2));
  const defHp = Math.max(50000, Math.floor(toNum(enemy.fc, 50000) * 2));

  const unitList = [
    {
      g2r3oup: 1,
      f2c: toInt64Str(simResult?.atkFc || selfBrief.fc),
      h2e3ro_list: selfHeroes.map((h) => ({
        b2a3se_id: h.b2a3se_id,
        l2e3vel: h.l2e3v,
        s2t3ep: h.s2t3age,
        s2t3ar: h.s2t3ar,
        p2o3s: h.p2o3s,
        f2c: toInt64Str(Math.max(1000, Math.floor(selfBrief.fc / Math.max(1, selfHeroes.length)))),
        c2o3lor: 4,
        e2x3tra_attr: [],
      })),
      b2e3ast: buildDefaultBeast(1, 10),
      l2o3vers: buildDefaultLovers(1, 10),
    },
    {
      g2r3oup: 2,
      f2c: toInt64Str(simResult?.defFc || toNum(enemy.fc, 50000)),
      h2e3ro_list: enemyHeroes.map((h) => ({
        b2a3se_id: h.b2a3se_id,
        l2e3vel: h.l2e3v,
        s2t3ep: h.s2t3age,
        s2t3ar: h.s2t3ar,
        p2o3s: h.p2o3s,
        f2c: toInt64Str(Math.max(1000, Math.floor(toNum(enemy.fc, 50000) / Math.max(1, enemyHeroes.length)))),
        c2o3lor: 4,
        e2x3tra_attr: [],
      })),
      b2e3ast: buildDefaultBeast(2, 8),
      l2o3vers: buildDefaultLovers(2, 8),
    },
  ];

  // 优先使用战斗模拟引擎（simulateBattle）输出的真实回合、血量与伤害统计
  if (simResult && Array.isArray(simResult.o2b3jects) && simResult.o2b3jects.length >= 2) {
    const objects = simResult.o2b3jects.map((o, idx) => ({
      ...o,
      s2h3ow: idx === 0 ? selfBrief.show : (enemy.show || []),
      r2e3lation: idx === 0 ? 1 : 2,
    }));
    const pStat = Array.isArray(simResult.p2_3stat) ? simResult.p2_3stat : [];
    return {
      c2a3mpType: campType,
      r2e3sult: result,
      u2n3it_list: unitList,
      o2b3jects: objects,
      p2_3stat: pStat,
      r2o3und_end: clampInt(toNum(simResult.roundEnd, result === 1 ? 4 : 6), 1, 30),
      r2o3und_max: clampInt(toNum(simResult.roundMax, 15), 1, 30),
    };
  }

  const makeObjHero = (h, group, hpBase) => ({
    i2d: h.i2d,
    b2a3seid: h.b2a3se_id,
    n2a3me: `英雄${h.b2a3se_id}`,
    s2t3age: h.s2t3age,
    l2e3v: h.l2e3v,
    s2t3ar: h.s2t3ar,
    s2t3and: h.p2o3s,
    a2n3ger: 50,
    h2p: toInt64Str(group === 1 && result === 1 ? Math.floor(hpBase * 0.6) : (group === 2 && result === 1 ? 0 : Math.floor(hpBase * 0.5))),
    m2a3php: toInt64Str(hpBase),
    j2o3b: 1,
    s2k3inid: 0,
    b2u3ff_list: [],
    b2o3ss: 0,
    m2t3ype: 0,
    s2h3ow_type: 0,
    e2x3tra_attr: [],
    l2o3ver_units: [],
  });

  const objects = [
    {
      i2d: toInt64Str(selfBrief.id),
      g2r3oup: 1,
      s2e3rver_id: selfBrief.srvId,
      n2a3me: selfBrief.name,
      s2e3x: clampInt(toNum(player?.sex, 1), 0, 255),
      h2e3ros: selfHeroes.map((h) => makeObjHero(h, 1, Math.floor(atkHp / Math.max(1, selfHeroes.length)))),
      s2h3ow: selfBrief.show,
      r2e3lation: 1,
    },
    {
      i2d: toInt64Str(enemy.id),
      g2r3oup: 2,
      s2e3rver_id: enemy.srvId,
      n2a3me: enemy.name,
      s2e3x: 1,
      h2e3ros: enemyHeroes.map((h) => makeObjHero(h, 2, Math.floor(defHp / Math.max(1, enemyHeroes.length)))),
      s2h3ow: enemy.show,
      r2e3lation: 2,
    },
  ];

  const pStat = [
    ...selfHeroes.map((h) => ({
      i2d: h.i2d,
      g2r3oup: 1,
      t2y3pe: 1,
      b2a3se_id: h.b2a3se_id,
      n2a3me: `英雄${h.b2a3se_id}`,
      s2t3age: h.s2t3age,
      l2e3v: h.l2e3v,
      s2t3ar: h.s2t3ar,
      i2s3_die: result === 1 ? 0 : 1,
      s2t3at: [{ k: 1, v: toInt64Str(Math.floor(selfBrief.fc * (result === 1 ? 0.55 : 0.3))) }],
      r2e3alm: 1,
      j2x3_list: [],
      g2e3ar_list: [],
    })),
    ...enemyHeroes.map((h) => ({
      i2d: h.i2d,
      g2r3oup: 2,
      t2y3pe: 1,
      b2a3se_id: h.b2a3se_id,
      n2a3me: `英雄${h.b2a3se_id}`,
      s2t3age: h.s2t3age,
      l2e3v: h.l2e3v,
      s2t3ar: h.s2t3ar,
      i2s3_die: result === 1 ? 1 : 0,
      s2t3at: [{ k: 1, v: toInt64Str(Math.floor(toNum(enemy.fc, 50000) * (result === 1 ? 0.25 : 0.5))) }],
      r2e3alm: 1,
      j2x3_list: [],
      g2e3ar_list: [],
    })),
  ];

  return {
    c2a3mpType: campType,
    r2e3sult: result,
    u2n3it_list: unitList,
    o2b3jects: objects,
    p2_3stat: pStat,
    r2o3und_end: result === 1 ? 4 : 6,
    r2o3und_max: 15,
  };
}

export function buildSortedRealmStandings(realmDb, store = null) {
  const list = Object.values(realmDb.standings || {}).filter((r) => isEntryAlive(r, store));
  list.sort((a, b) => {
    const dp = toNum(b.point, 0) - toNum(a.point, 0);
    if (dp !== 0) return dp;
    const df = toNum(b.fc, 0) - toNum(a.fc, 0);
    if (df !== 0) return df;
    return toNum(a.id, 0) - toNum(b.id, 0);
  });
  return list.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

export function syncRealmPlayerRecord(realmDb, player, realmState, config = null) {
  const brief = getPlayerBriefEx(player, config);
  if (brief.id <= 0) return;
  realmDb.standings[String(brief.id)] = {
    ...brief,
    realm: realmState.realm || brief.realm,
    point: toNum(realmState.point, 1000),
    win: toNum(realmState.win, 0),
    fail: toNum(realmState.fail, 0),
    signed: Boolean(realmState.isSign),
    isNpc: false,
  };
}

export function nowTs(ctx) {
  return nowSec(ctx);
}
