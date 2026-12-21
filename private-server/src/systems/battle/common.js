// 战斗组公共工具：state 结构、配置索引、64 位 ID、每日重置。
//
// 持久化约定（按 lead 裁决）：
//   player.state.battle      本组所有地下城/深境试炼/关卡/竞技场/守卫战/Boss 状态
//   player.state.battlePass  shared battle-pass 对象（economy 的 23101 写，battle 的 23100 读）
// 写操作后由 handler 调用 persist(ctx)。

const INDEX_CACHE = new WeakMap();
// 战令推进推送通道：由 23100 请求上下文注册，16802 推进时使用。
const BATTLE_PASS_PUSHERS = new WeakMap();
const DAY_OFFSET = 8 * 3600; // 服务器固定按 Asia/Shanghai（无 DST）算日界

export const DUNGEON_TYPES = Object.freeze([101, 102, 103, 104]);
export const REALM_TYPES = Object.freeze([101, 102, 103, 104]);

export function num(value, fallback = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }
  return fallback;
}

export function clamp(value, min, max) {
  const n = num(value, min);
  return n < min ? min : n > max ? max : n;
}

export function i8(value) { return clamp(value, -128, 127); }
export function i16(value) { return clamp(value, -32768, 32767); }
export function u8(value) { return clamp(value, 0, 255); }

/** 把非负/负整数转成协议 int64 的 "高~低" 字符串。 */
export function i64(value) {
  let n;
  try {
    n = BigInt(Math.trunc(Number(value) || 0));
  } catch {
    n = 0n;
  }
  if (n < -(1n << 63n) || n > (1n << 63n) - 1n) n = 0n;
  const lo = Number(n & 0xffffffffn);
  const hi = Number(n >> 32n);
  return `${hi}~${lo}`;
}

/** 2026-12-20（UTC+8）形式的日界 key。 */
export function dayKey(sec) {
  const shifted = Number(sec || 0) + DAY_OFFSET;
  const d = new Date(shifted * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 下一个 UTC+8 零点的秒级时间戳。 */
export function nextResetSec(sec) {
  const shifted = Number(sec || 0) + DAY_OFFSET;
  const start = Math.floor(shifted / 86400) * 86400;
  return start + 86400 - DAY_OFFSET;
}

function cfgGet(config, name) {
  try {
    return config && typeof config.get === "function" ? config.get(name) : undefined;
  } catch {
    return undefined;
  }
}

function objOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** 解析 "{1,40},{2,130400}" 一类的奖励串。 */
export function parseRewardString(text, limit = 8) {
  const out = [];
  if (typeof text !== "string") return out;
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g;
  let m;
  while ((m = re.exec(text)) && out.length < limit) {
    out.push({ b2a3se_id: num(m[1]), n2u3m: num(m[2]) });
  }
  return out;
}

/** 解析奖励串中的第一项。 */
export function firstRewardPair(text) {
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/;
  const m = typeof text === "string" ? re.exec(text) : null;
  if (!m) return null;
  return { id: num(m[1]), num: num(m[2]) };
}

export function nextGuardId(guardsMap, sortedIds, currentId) {
  if (!Array.isArray(sortedIds) || sortedIds.length === 0) return 0;
  if (!currentId) return sortedIds[0];
  const rec = guardsMap.get(currentId);
  if (rec && rec.next) return rec.next;
  const idx = sortedIds.indexOf(currentId);
  if (idx < 0) return sortedIds[0];
  return idx + 1 < sortedIds.length ? sortedIds[idx + 1] : 0;
}

export function guardIndex(sortedIds, guardId) {
  if (!Array.isArray(sortedIds)) return -1;
  return sortedIds.indexOf(guardId);
}

function buildDaily(cfg) {
  const types = new Map();
  const guards = new Map();
  const byType = new Map();
  for (const [key, raw] of Object.entries(objOf(cfg?.[1]))) {
    const v = objOf(raw);
    const id = num(v.d2u3n_id, num(key));
    types.set(id, {
      id,
      name: String(v.n2a3me ?? ""),
      free: num(v.f2r3ee_num),
      gold: num(v.g2o3ld_num),
    });
  }
  for (const [key, raw] of Object.entries(objOf(cfg?.[2]))) {
    const v = objOf(raw);
    const id = num(v.g2u3ard, num(key));
    const type = num(v.d2u3n_id);
    if (!id || !type) continue;
    guards.set(id, {
      id,
      type,
      level: num(v.l2e3vel),
      next: num(v.n2e3xt_guard),
      reward: (() => {
        const r = parseRewardString(v.r2e3ward);
        return r.length ? r : parseRewardString(v.f2i3rst_reward);
      })(),
    });
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(id);
  }
  for (const list of byType.values()) list.sort((a, b) => a - b);
  return { types, guards, byType };
}

function buildRealm(cfg) {
  const guards = new Map();
  const byType = new Map();
  const thresholds = new Map();
  const types = [];
  const reportItems = [];
  for (const [typeKey, group] of Object.entries(objOf(cfg?.[2]))) {
    const type = num(typeKey);
    if (!types.includes(type)) types.push(type);
    for (const [key, raw] of Object.entries(objOf(group))) {
      const v = objOf(raw);
      const id = num(v.g2u3ard, num(key));
      if (!id) continue;
      guards.set(id, {
        id,
        type,
        level: num(v.l2e3vel),
        next: num(v.n2e3xt_guard),
        reward: (() => {
        const r = parseRewardString(v.r2e3ward);
        return r.length ? r : parseRewardString(v.f2i3rst_reward);
      })(),
      });
      if (!byType.has(type)) byType.set(type, []);
      byType.get(type).push(id);
    }
  }
  for (const list of byType.values()) list.sort((a, b) => a - b);
  for (const type of types) {
    const group = objOf(cfg?.[3]?.[String(type)]);
    const ids = Object.values(group)
      .map((raw) => num(objOf(raw).g2u3ard_id))
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    thresholds.set(type, ids);
  }
  for (let i = 1; i <= 4; i++) {
    const pair = firstRewardPair(cfg?.[1]?.[`r2e3ward_show${i}`]?.v2a3lue);
    if (pair) reportItems.push(pair);
  }
  const fastTimes = num(cfg?.[1]?.r2e3fine_times?.v2a3lue, 3);
  const refreshFree = num(cfg?.[1]?.r2e3fine_free?.v2a3lue, 1);
  const refreshPay = num(cfg?.[1]?.r2e3fine_pay?.v2a3lue, 10);
  return {
    types,
    guards,
    byType,
    thresholds,
    fastTimes: fastTimes > 0 ? fastTimes : 3,
    refreshMax: refreshFree + refreshPay > 0 ? refreshFree + refreshPay : 11,
    reportItems,
  };
}

function buildMain(cfg) {
  // 15900-15905（征战关卡）使用 t4e5am_tower_cfg：
  //   [2] 关卡、[3] 章节星级奖励（i2d 为小整数）、[4] 星星档位奖励、[5] 关卡任务、[6] 章节。
  const guards = new Map();
  const rewards = new Map();
  const chapters = new Map();
  for (const [key, raw] of Object.entries(objOf(cfg?.[2]))) {
    const v = objOf(raw);
    const id = num(v.g2u3ard, num(key));
    if (!id) continue;
    guards.set(id, {
      id,
      level: num(v.l2e3vel),
      chapter: num(v.c2h3apter),
      next: num(v.n2e3xt_guard),
      reward: (() => {
        const r = parseRewardString(v.r2e3ward);
        return r.length ? r : parseRewardString(v.f2i3rst_reward);
      })(),
      name: String(v.n2a3me ?? ""),
    });
  }
  const order = [...guards.keys()].sort((a, b) => a - b);
  for (const [key, raw] of Object.entries(objOf(cfg?.[3]))) {
    const v = objOf(raw);
    const id = num(v.i2d, num(key));
    if (!id) continue;
    rewards.set(id, {
      id,
      chapter: num(v.c2h3apter),
      star: num(v.s2t3ar),
      reward: (() => {
        const r = parseRewardString(v.r2e3ward);
        return r.length ? r : parseRewardString(v.f2i3rst_reward);
      })(),
    });
  }
  for (const [key, raw] of Object.entries(objOf(cfg?.[6]))) {
    const v = objOf(raw);
    const id = num(v.c2h3apter, num(key));
    if (!id) continue;
    chapters.set(id, {
      id,
      maxStar: num(v.m2a3x_star, 30),
      openStar: num(v.o2p3en_star),
    });
  }
  return { guards, order, rewards, chapters, first: order[0] || 1001 };
}
function buildArena(cfg) {
  const values = objOf(cfg?.[1]);
  const get = (key, fallback) => {
    const rec = objOf(values[key]);
    return num(rec.v2a3l !== undefined ? rec.v2a3l : rec.v2a3lue, fallback);
  };
  return {
    basePoint: get("b2a3se_point", 1000),
    freeCount: get("f2r3ee_count", 5),
    maxFree: get("m2a3x_free_count", 15),
    enemyCount: get("e2n3emy_num", 5),
    maxBattle: get("m2a3x_battle_limit", 20),
    dailyBuyMax: get("d2a3ily_buy_max_times", 50),
    rankMax: get("r2a3nk_max", 100),
    logNum: get("l2o3g_num", 10),
    pointMin: get("b2a3ttle_min_point", 6),
    pointMax: get("b2a3ttle_max_point", 30),
  };
}

function buildExpedition(cfg) {
  const waveCfg = objOf(cfg?.[6]);
  const guards = new Set();
  let maxWave = 0;
  for (const raw of Object.values(waveCfg)) {
    const v = objOf(raw);
    const g = num(v.g2u3ard_id);
    if (g) guards.add(g);
    maxWave = Math.max(maxWave, num(v.w2a3ve_max));
  }
  const levelCfg = objOf(cfg?.[2]);
  for (const raw of Object.values(levelCfg)) {
    const v = objOf(raw);
    const g = num(v.g2u3ard_id);
    if (g) guards.add(g);
    maxWave = Math.max(maxWave, num(v.w2a3ve));
  }
  const buffs = Object.values(objOf(cfg?.[5]))
    .map((raw) => num(objOf(raw).b2u3ff_id))
    .filter((n) => n > 0);
  let maxGuard = guards.size ? Math.max(...guards) : 200;
  if (maxGuard <= 0) maxGuard = 200;
  return { maxGuard, maxWave: maxWave > 0 ? maxWave : 12, buffs };
}

function buildBoss(cfg) {
  const acts = new Map();
  for (const raw of Object.values(objOf(cfg?.[2]))) {
    const v = objOf(raw);
    const act = num(v.a2c3t_id);
    if (act) acts.set(act, num(v.m2o3del_id));
  }
  let maxWave = 20;
  for (const raw of Object.values(objOf(cfg?.[1]))) {
    const v = objOf(raw);
    if (v.k2e3y === "max_wave") maxWave = num(v.v2a3lue, 20);
  }
  const defaultAct = acts.size ? acts.keys().next().value : 10011250;
  return {
    acts,
    defaultAct,
    defaultBoss: acts.get(defaultAct) || 505160,
    maxWave: maxWave > 0 ? maxWave : 20,
  };
}

function buildToken(cfg) {
  const mapping = new Map();
  const types = new Map();
  for (const raw of Object.values(objOf(cfg?.[1]))) {
    const v = objOf(raw);
    const type = num(v.t2y3pe);
    if (type) {
      mapping.set(type, num(v.m2a3pping));
      types.set(type, {
        type,
        name: String(v.n2a3me ?? ""),
        subType: num(v.s2u3b_type, 1) || 1,
        mapping: num(v.m2a3pping),
        day: num(v.d2a3y, 0),
      });
    }
  }
  return { mapping, types };
}

/** 惰性建立并缓存配置索引（每个 config 对象一份）。 */
export function configIndex(config) {
  if (config && typeof config === "object") {
    const hit = INDEX_CACHE.get(config);
    if (hit) return hit;
  }
  const idx = {
    daily: buildDaily(cfgGet(config, "d4a5ily_dungeon_cfg")),
    realm: buildRealm(cfgGet(config, "r4e5alm_tower_cfg")),
    main: buildMain(cfgGet(config, "t4e5am_tower_cfg")),
    arena: buildArena(cfgGet(config, "a4r5ena_guard_cfg")),
    expedition: buildExpedition(cfgGet(config, "g4u5ard_jz_cfg")),
    boss: buildBoss(cfgGet(config, "yy_byp_boss_cfg")),
    token: buildToken(cfgGet(config, "t4o5ken_cfg")),
  };
  if (config && typeof config === "object") INDEX_CACHE.set(config, idx);
  return idx;
}

export function battleState(player) {
  if (!player.state || typeof player.state !== "object" || Array.isArray(player.state)) {
    player.state = {};
  }
  let b = player.state.battle;
  if (!b || typeof b !== "object" || Array.isArray(b)) {
    b = {};
    player.state.battle = b;
  }
  return b;
}

export function persist(ctx) {
  try {
    if (ctx && ctx.store && typeof ctx.store.savePlayer === "function" && ctx.player) {
      ctx.store.savePlayer(ctx.player);
      return true;
    }
  } catch (e) {
    try {
      if (ctx && ctx.log) ctx.log(`[battle] savePlayer failed: ${e && e.message ? e.message : e}`);
    } catch { /* ignore */ }
  }
  return false;
}

export function ensureDungeon(player, type, nowSec) {
  const b = battleState(player);
  if (!b.dungeon || typeof b.dungeon !== "object" || Array.isArray(b.dungeon)) b.dungeon = {};
  const key = String(type);
  let st = b.dungeon[key];
  if (!st || typeof st !== "object") {
    st = b.dungeon[key] = {
      guard: 0,
      freeMop: 0,
      goldMop: 0,
      reward: [],
      battleTimes: 0,
      isDaily: 0,
      dailyRate: 0,
      lastGuard: 0,
      day: "",
    };
  }
  if (!Array.isArray(st.reward)) st.reward = [];
  const day = dayKey(nowSec);
  if (st.day !== day) {
    st.day = day;
    st.battleTimes = 0;
    st.freeMop = 0;
    st.goldMop = 0;
    st.isDaily = 0;
    st.dailyRate = 0;
  }
  return st;
}

export function ensureRealm(player, idx) {
  const b = battleState(player);
  if (!b.realm || typeof b.realm !== "object" || Array.isArray(b.realm)) {
    b.realm = {
      type: REALM_TYPES[0],
      types: {},
      battleTimes: 0,
      itemId: idx.realm.reportItems[0]?.id ?? 30460013,
      itemNum: idx.realm.reportItems[0]?.num ?? 1,
      times: 0,
      refreshTimes: 0,
    };
  }
  const r = b.realm;
  if (!r.types || typeof r.types !== "object" || Array.isArray(r.types)) r.types = {};
  const types = idx.realm.types.length ? idx.realm.types : REALM_TYPES;
  for (const type of types) {
    const key = String(type);
    const firstGuard = (idx.realm.byType.get(type) || [])[0] || 0;
    if (!r.types[key] || typeof r.types[key] !== "object") {
      r.types[key] = { guard: firstGuard, reward: [] };
    }
    // guard 语义 = 当前待挑战/正在挑战的层数（与 15900 的 guard=first 一致）。
    // 初始/缺失/非法值都回落到该类型第一关，避免 16851 永远停在第一关。
    const g = num(r.types[key].guard);
    if (!g || !idx.realm.guards.has(g)) r.types[key].guard = firstGuard;
    if (!Array.isArray(r.types[key].reward)) r.types[key].reward = [];
  }
  if (!types.includes(num(r.type))) r.type = types[0] ?? REALM_TYPES[0];
  if (typeof r.battleTimes !== "number") r.battleTimes = 0;
  if (typeof r.times !== "number") r.times = 0;
  if (typeof r.refreshTimes !== "number") r.refreshTimes = 0;
  if (typeof r.itemId !== "number") r.itemId = idx.realm.reportItems[0]?.id ?? 30460013;
  if (typeof r.itemNum !== "number") r.itemNum = idx.realm.reportItems[0]?.num ?? 1;
  return r;
}

export function ensureStage(player, idx) {
  const b = battleState(player);
  if (!b.stage || typeof b.stage !== "object" || Array.isArray(b.stage)) {
    b.stage = {
      guard: idx.main.first,
      guardStars: {},
      chapterStars: {},
      clearedIds: {},
      reward: [],
      dailyStar: 0,
      lastStar: 0,
    };
  }
  const s = b.stage;
  if (!num(s.guard) || !idx.main.guards.has(num(s.guard))) s.guard = idx.main.first;
  if (!s.guardStars || typeof s.guardStars !== "object") s.guardStars = {};
  if (!s.chapterStars || typeof s.chapterStars !== "object") s.chapterStars = {};
  if (!s.clearedIds || typeof s.clearedIds !== "object") s.clearedIds = {};
  if (!Array.isArray(s.reward)) s.reward = [];
  if (typeof s.dailyStar !== "number") s.dailyStar = 0;
  if (typeof s.lastStar !== "number") s.lastStar = 0;
  return s;
}

function genArenaEnemies(player, st, idx) {
  const count = Math.max(1, Math.min(20, idx.arena.enemyCount || 5));
  const base = ((num(player.id) % 100000) * 37 + num(st.refreshCount) * 11) % 9000;
  const list = [];
  for (let i = 0; i < count; i++) {
    const level = Math.max(1, num(player.level, 1) + (i % 3) - 1);
    const point = Math.max(0, num(st.point, idx.arena.basePoint) - i * 12);
    list.push({
      i2n3dex: i,
      i2d: i64(900000 + ((base + i * 7) % 90000)),
      s2e3rver_id: 1,
      i2s3_robot: 1,
      n2a3me: `镜像${i + 1}`,
      l2e3v: i16(level),
      p2o3int: i16(point),
      f2c: i64(level * 1000),
      s2h3ow: [],
      o2f3ficer: 1, // o4f5ficer_cfg["1"] 最小键为 1（0 会导致 bc1fzsetzArenaInfof 读 i2c3on 崩溃）
    });
  }
  return list;
}

export function ensureArena(player, idx, nowSec) {
  const b = battleState(player);
  if (!b.arena || typeof b.arena !== "object" || Array.isArray(b.arena)) {
    b.arena = {
      point: idx.arena.basePoint,
      rank: Math.max(1, idx.arena.rankMax || 100),
      day: "",
      dailyTimes: 0,
      dailyWin: 0,
      buyTimes: 0,
      totalTimes: 0,
      totalWin: 0,
      isSkip: 0,
      history: [],
      refreshCount: 0,
      enemies: null,
    };
  }
  const a = b.arena;
  const day = dayKey(nowSec);
  if (a.day !== day) {
    a.day = day;
    a.dailyTimes = 0;
    a.dailyWin = 0;
    a.buyTimes = 0;
    a.refreshCount = 0;
    a.enemies = null;
  }
  if (typeof a.point !== "number") a.point = idx.arena.basePoint;
  if (typeof a.rank !== "number" || a.rank <= 0) a.rank = Math.max(1, idx.arena.rankMax || 100);
  if (typeof a.dailyTimes !== "number") a.dailyTimes = 0;
  if (typeof a.dailyWin !== "number") a.dailyWin = 0;
  if (typeof a.buyTimes !== "number") a.buyTimes = 0;
  if (typeof a.totalTimes !== "number") a.totalTimes = 0;
  if (typeof a.totalWin !== "number") a.totalWin = 0;
  if (typeof a.isSkip !== "number") a.isSkip = 0;
  if (typeof a.refreshCount !== "number") a.refreshCount = 0;
  if (!Array.isArray(a.history)) a.history = [];
  if (!Array.isArray(a.enemies) || a.enemies.length === 0) a.enemies = genArenaEnemies(player, a, idx);
  return a;
}

export function refreshArenaEnemies(player, idx, st) {
  st.refreshCount = num(st.refreshCount) + 1;
  st.enemies = genArenaEnemies(player, st, idx);
  return st.enemies;
}

export function ensureExpedition(player, idx) {
  const b = battleState(player);
  if (!b.expedition || typeof b.expedition !== "object" || Array.isArray(b.expedition)) {
    b.expedition = {
      guard: 1,
      wave: 1,
      selectBuff: [],
      refreshBuff: [],
      refreshTick: 0,
      heroStatus: [],
    };
  }
  const e = b.expedition;
  if (typeof e.guard !== "number" || e.guard < 1) e.guard = 1;
  if (typeof e.wave !== "number" || e.wave < 1) e.wave = 1;
  if (!Array.isArray(e.selectBuff)) e.selectBuff = [];
  if (!Array.isArray(e.refreshBuff)) e.refreshBuff = [];
  if (!Array.isArray(e.heroStatus)) e.heroStatus = [];
  if (typeof e.refreshTick !== "number") e.refreshTick = 0;
  if (e.refreshBuff.length === 0) e.refreshBuff = pickBuffs(idx, e.refreshTick);
  return e;
}

export function pickBuffs(idx, tick) {
  const all = idx.expedition.buffs;
  if (!all.length) return [];
  const out = [];
  const want = Math.min(3, all.length);
  let cursor = Math.abs(num(tick) * 7 + 3) % all.length;
  for (let i = 0; i < want; i++) {
    const id = all[cursor % all.length];
    if (!out.includes(id)) out.push(id);
    cursor += 5;
  }
  return out;
}

export function ensureBoss(player, actId, nowSec) {
  const b = battleState(player);
  if (!b.boss || typeof b.boss !== "object" || Array.isArray(b.boss)) b.boss = { acts: {} };
  if (!b.boss.acts || typeof b.boss.acts !== "object" || Array.isArray(b.boss.acts)) b.boss.acts = {};
  const key = String(actId);
  let st = b.boss.acts[key];
  if (!st || typeof st !== "object") {
    st = b.boss.acts[key] = {
      actId,
      day: "",
      todayHurt: 0,
      maxToday: 0,
      maxHistory: 0,
      wave: 0,
      attacks: 0,
      lastAttackSec: 0,
    };
  }
  const day = dayKey(nowSec);
  if (st.day !== day) {
    st.day = day;
    st.todayHurt = 0;
    st.maxToday = 0;
    st.wave = 0;
  }
  if (typeof st.todayHurt !== "number") st.todayHurt = 0;
  if (typeof st.maxToday !== "number") st.maxToday = st.todayHurt;
  if (typeof st.maxHistory !== "number") st.maxHistory = st.maxToday;
  if (typeof st.wave !== "number") st.wave = 0;
  if (typeof st.attacks !== "number") st.attacks = 0;
  if (typeof st.lastAttackSec !== "number") st.lastAttackSec = 0;
  return st;
}

/**
 * 迁移并读取 battlePass 根对象：新形如 { version:2, byType:{ [t2y3pe]: bucket } }。
 * 旧存档的单对象（直接带 t2y3pe）会被迁入 byType。
 */
export function ensureBattlePassRoot(player) {
  if (!player.state || typeof player.state !== "object" || Array.isArray(player.state)) player.state = {};
  let root = player.state.battlePass;
  if (!root || typeof root !== "object" || Array.isArray(root)) root = { version: 2, byType: {} };
  if (!root.byType || typeof root.byType !== "object" || Array.isArray(root.byType)) {
    const legacy = root;
    root = { version: 2, byType: {} };
    if (Number.isFinite(Number(legacy.t2y3pe)) && Number(legacy.t2y3pe) > 0) {
      const type = num(legacy.t2y3pe);
      root.byType[String(type)] = {
        t2y3pe: type,
        s2c3hedule: num(legacy.s2c3hedule),
        i2s3_charge: num(legacy.i2s3_charge),
        n2o3rmal: Array.isArray(legacy.n2o3rmal) ? legacy.n2o3rmal : [],
        c2h3arge: Array.isArray(legacy.c2h3arge) ? legacy.c2h3arge : [],
        e2n3d_time: num(legacy.e2n3d_time),
        s2u3b_type: num(legacy.s2u3b_type, 1) || 1,
        purchaseAt: 0,
      };
    }
  }
  root.version = 2;
  player.state.battlePass = root;
  return root;
}

/** 注册某个玩家战令推送回调（23100 handler 的 ctx.send）。 */
export function setBattlePassPush(player, fn) {
  if (!player || typeof player !== "object") return;
  if (typeof fn === "function") BATTLE_PASS_PUSHERS.set(player, fn);
  else BATTLE_PASS_PUSHERS.delete(player);
}

/**
 * 计算并刷新战令/基金进度 s2c3hedule（写回 bucket.s2c3hedule；变更时推送 23103）。
 * - mapping 1 (301..305 成长基金): 玩家等级 player.level
 * - mapping 2 (401/501 特惠/豪华基金): 购买后天数（1..配置天数）
 * - mapping 3 (601..605 名门/望族/世爵/君权/王统战令): 官职/领地等级 officer.level
 * - mapping 101/102 (101..108/201 地下城战令): 由 16802 的 advanceBattlePass 推进，读取时不强行覆盖
 */
export function computeBattlePassSchedule(player, type, idx, nowMs = Date.now(), current = 0) {
  const t = num(type);
  const meta = idx && idx.token && idx.token.types ? idx.token.types.get(t) : null;
  if (!meta) return num(current);
  const bp = ensureBattlePassRoot(player).byType[String(t)];
  const mapping = num(meta.mapping);
  if (mapping === 1) {
    return Math.max(1, num(player && player.level, 1));
  }
  if (mapping === 2) {
    const purchaseAt = num(bp && bp.purchaseAt, 0);
    if (purchaseAt <= 0) return 0;
    const elapsedDays = Math.floor((Number(nowMs) / 1000 - purchaseAt) / 86400) + 1;
    const maxDay = Math.max(1, num(meta.day, 30) || 30);
    return Math.max(0, Math.min(maxDay, elapsedDays));
  }
  if (mapping === 3) {
    return Math.max(1, num(player && player.state && player.state.economy && player.state.economy.officer && player.state.economy.officer.level, 1));
  }
  return num(current);
}

/**
 * 刷新指定战令 bucket 的 s2c3hedule，返回 { schedule, changed, subType }。
 * 若提供 pushFn（或玩家已注册 23100 推送），进度变化时主动推送 23103。
 */
export function refreshBattlePassBucket(player, type, idx, nowMs = Date.now(), pushFn = null) {
  const t = num(type);
  const meta = idx && idx.token && idx.token.types ? idx.token.types.get(t) : null;
  const root = ensureBattlePassRoot(player);
  const bp = root.byType[String(t)];
  const subType = num((bp && bp.s2u3b_type) ?? (meta && meta.subType), 1) || 1;
  const cur = bp ? num(bp.s2c3hedule) : 0;
  const next = computeBattlePassSchedule(player, t, idx, nowMs, cur);
  let changed = false;
  if (bp && next !== cur) {
    bp.s2c3hedule = next;
    changed = true;
    const push = typeof pushFn === "function" ? pushFn : BATTLE_PASS_PUSHERS.get(player);
    if (typeof push === "function") {
      try {
        push(23103, { t2y3pe: t, s2u3b_type: subType, s2c3hedule: next });
      } catch { /* ignore */ }
    }
  }
  return { schedule: next, changed, subType };
}

/** 等级/官职变化后，批量刷新并推送对应 mapping 的战令进度（23103）。 */
export function pushBattlePassMapping(player, mapping, idx, ctx, nowMs = Date.now()) {
  if (!player || !idx || !idx.token || !idx.token.types) return false;
  const target = num(mapping);
  const pushFn = ctx && typeof ctx.send === "function"
    ? (id, data) => ctx.send(id, data)
    : BATTLE_PASS_PUSHERS.get(player);
  let changed = false;
  for (const [t, meta] of idx.token.types.entries()) {
    if (!meta || num(meta.mapping) !== target) continue;
    const res = refreshBattlePassBucket(player, t, idx, nowMs, pushFn);
    if (res.changed) changed = true;
  }
  return changed;
}

/** battlePass 共享状态读取：按 t2y3pe 分桶；并动态同步玩家等级/官职/地下城进度。 */
export function battlePassView(player, type, idx, nowMs = Date.now(), pushFn = null) {
  const t = num(type);
  const bp = ensureBattlePassRoot(player).byType[String(t)];
  const meta = idx && idx.token && idx.token.types ? idx.token.types.get(t) : null;
  const { schedule, subType } = refreshBattlePassBucket(player, t, idx, nowMs, pushFn);
  if (!bp || typeof bp !== "object") {
    return {
      t2y3pe: t,
      s2c3hedule: schedule,
      i2s3_charge: 0,
      n2o3rmal: [],
      c2h3arge: [],
      e2n3d_time: 0,
      s2u3b_type: meta ? meta.subType : 1,
    };
  }
  const norm = (list) => {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
      if (item === null || item === undefined) continue;
      const id = num(item && typeof item === "object" ? item.i2d ?? item.id : item);
      out.push({ i2d: id });
    }
    return out;
  };
  return {
    t2y3pe: t,
    s2c3hedule: schedule,
    i2s3_charge: bp.i2s3_charge ? 1 : 0,
    n2o3rmal: norm(bp.n2o3rmal),
    c2h3arge: norm(bp.c2h3arge),
    e2n3d_time: num(bp.e2n3d_time),
    s2u3b_type: subType,
  };
}

/**
 * 16802 通关后联动共享 battlePass：仅当战令配置的 mapping 与地下城类型一致时
 * 把 s2c3hedule 推进到当前 guard id（地下城战令的 schedule 即守关 id）。
 */
export function advanceBattlePass(player, dungeonType, guardId, idx, ctx) {
  if (!player || !player.state) return false;
  const root = ensureBattlePassRoot(player);
  let changed = false;
  for (const bp of Object.values(root.byType || {})) {
    if (!bp || typeof bp !== "object") continue;
    const mapping = idx.token.mapping.get(num(bp.t2y3pe));
    if (mapping === undefined || mapping !== num(dungeonType)) continue;
    bp.s2c3hedule = num(guardId);
    if (!Array.isArray(bp.n2o3rmal)) bp.n2o3rmal = [];
    if (!Array.isArray(bp.c2h3arge)) bp.c2h3arge = [];
    changed = true;
    const push = ctx && typeof ctx.send === "function"
      ? (id, data) => ctx.send(id, data)
      : BATTLE_PASS_PUSHERS.get(player);
    if (typeof push === "function") {
      try {
        push(23103, {
          t2y3pe: num(bp.t2y3pe),
          s2u3b_type: num(bp.s2u3b_type, 1) || 1,
          s2c3hedule: num(bp.s2c3hedule),
        });
      } catch { /* 推送失败不影响战斗结算 */ }
    }
  }
  return changed;
}

export function toIdList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const id = num(item && typeof item === "object" ? item.i2d : item);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}
