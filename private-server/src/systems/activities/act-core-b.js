// Activities Core Batch B (actctrl.ts IDs 23530..23644 — 63 protocol IDs).
//
// Persistent state:
//   - Per-player state under `player.state.activities.coreB`
//   - Cross-player rankings/scores under global system UID `__xk_activities_b_system__` (`actCoreBDb`)
//   - Read-only guild/member lookups from `__xk_social_system__` (`xkSocialDb`) — never mutates it.
//
// Status policy:
//   - `implemented`: fully driven by `server_root/config/*.bin` tables + persistent mutations.
//   - `partial`: real stateful mutations/limits/persistence, but reward pools/gift tables/rank tiers
//     are server-side in production and use deterministic server fallback tables here.
import {
  toNum,
  clampInt,
  fillReply,
  nowSec,
  nowMs,
  todayKey,
  dayNumber,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  grantItems,
  canAffordItems,
  spendItems,
  safePlayerBrief,
  registerHandlers,
  toInt64Str,
} from "../ext-helpers.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";

const DEFAULT_PATH = "systems/activities/act-core-b.js";
const SYS_UID = "__xk_activities_b_system__";
const DB_FIELD = "actCoreBDb";
const SOCIAL_SYS_UID = "__xk_social_system__";
const SOCIAL_DB_FIELD = "xkSocialDb";
const DIAMOND_ID = 1;
const DAY_SEC = 86400;

// ---------------------------------------------------------------------------
// Generic config / reward / state helpers
// ---------------------------------------------------------------------------

function freshGlobalDb() {
  return {
    version: 1,
    nextRecordId: 1,
    rechargeRanks: {},
    trialRanks: {},
    trialGuildScores: {},
    guildActiveScores: {},
  };
}

function loadDb(store) {
  const { acc, db } = loadGlobalDb(store, SYS_UID, DB_FIELD, freshGlobalDb);
  if (!Number.isFinite(db.nextRecordId) || db.nextRecordId < 1) db.nextRecordId = 1;
  for (const k of ["rechargeRanks", "trialRanks", "trialGuildScores", "guildActiveScores"]) {
    if (!db[k] || typeof db[k] !== "object" || Array.isArray(db[k])) db[k] = {};
  }
  return { acc, db };
}

function readSocialDb(store) {
  try {
    const acc = store?.getAccount?.(SOCIAL_SYS_UID);
    const db = acc && acc[SOCIAL_DB_FIELD];
    if (db && typeof db === "object") {
      return {
        guilds: db.guilds && typeof db.guilds === "object" ? db.guilds : {},
        players: db.players && typeof db.players === "object" ? db.players : {},
      };
    }
  } catch {
    // ignore read-only lookup failure
  }
  return { guilds: {}, players: {} };
}

function ensureObj(parent, key, factory = () => ({})) {
  if (!parent[key] || typeof parent[key] !== "object" || Array.isArray(parent[key])) {
    parent[key] = factory();
  }
  return parent[key];
}

function stateBucket(player) {
  const b = getBucket(player, "activities", "coreB", () => ({
    rechargeVal: 0,
    rechargeHide: 0,
    limitedStar: {},
    trial: {},
    heroTrial: {},
    fantasyOrder: {},
    heroOrder: {},
    multiTaskOrder: {},
    multiHeroOrder: {},
    targetSign: {},
    targetConsume: {},
    targetTask: {},
    limitedExchange: {},
    limitGift: {},
    withoutTurn: {},
    pyramid: {},
    repeatLottery: {},
    starTurn: {},
    smallPurchase: {},
    badgeActivity: {},
  }));
  for (const k of [
    "limitedStar", "trial", "heroTrial", "fantasyOrder", "heroOrder",
    "multiTaskOrder", "multiHeroOrder", "targetSign", "targetConsume",
    "targetTask", "limitedExchange", "limitGift", "withoutTurn",
    "pyramid", "repeatLottery", "starTurn", "smallPurchase", "badgeActivity",
  ]) {
    ensureObj(b, k);
  }
  return b;
}

// Parse `{id,num}` and `{id,num,extra}` tuples as well as arrays.
function parseAwardsAny(raw) {
  if (Array.isArray(raw)) {
    const out = [];
    for (const g of raw) {
      if (!g || typeof g !== "object") continue;
      const id = toNum(g.base_id ?? g.b2a3se_id ?? g.item_id ?? g.id ?? 0);
      const num = toNum(g.num ?? g.n2u3m ?? g.item_num ?? g.count ?? 0);
      if (id > 0 && num > 0) out.push({ id, num });
    }
    return out;
  }
  if (typeof raw !== "string") return [];
  const out = [];
  const re = /\{\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*\d+)*\s*\}/g;
  let m;
  while ((m = re.exec(raw))) {
    const id = toNum(m[1]);
    const num = toNum(m[2]);
    if (id > 0 && num > 0) out.push({ id, num });
  }
  return out;
}

function parseSingleCost(raw, fallback = { id: DIAMOND_ID, num: 100 }) {
  if (typeof raw === "number" && raw > 0) return { id: Math.trunc(raw), num: 1 };
  const parsed = parseAwardsAny(raw);
  if (parsed.length > 0) return parsed[0];
  return fallback;
}

function scaleItems(items, times) {
  const mult = Math.max(1, toNum(times, 1));
  const out = [];
  for (const x of items) {
    const prod = x.num * mult;
    if (!Number.isSafeInteger(prod) || prod > 2147483647) return null;
    out.push({ id: x.id, num: prod });
  }
  return out;
}

function mergeAwards(list) {
  const map = new Map();
  for (const it of list) {
    const id = toNum(it?.id ?? it?.base_id ?? 0);
    const num = toNum(it?.num ?? 0);
    if (id <= 0 || num <= 0) continue;
    map.set(id, (map.get(id) || 0) + num);
  }
  return [...map.entries()].map(([id, num]) => ({ id, num }));
}

function toBaseNumList(items) {
  return items.map((x) => ({ base_id: x.id, num: x.num }));
}

function toObfBaseNumList(items) {
  return items.map((x) => ({ b2a3se_id: x.id, n2u3m: x.num }));
}

function playerHeroes(player) {
  const h = player?.state?.core?.heroes;
  if (Array.isArray(h)) return h;
  if (Array.isArray(h?.list)) return h.list;
  return [];
}

function playerOfficer(player) {
  return clampInt(player?.state?.economy?.officer?.level ?? player?.state?.core?.o2f3ficer ?? 0, -128, 127);
}

function playerServerId(player) {
  return toNum(
    player?.server_id ?? player?.state?.core?.serverId ?? player?.state?.core?.s2r3v_id ?? 1,
    1,
  );
}

function playerShowStr(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .filter((s) => s && typeof s === "object")
    .map((s) => ({ key: toNum(s.k2e3y ?? s.key, 0), val: String(s.v2a3l ?? s.val ?? "") }));
}

function playerShowNum(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .filter((s) => s && typeof s === "object")
    .map((s) => ({ key: toNum(s.k2e3y ?? s.key, 0), val: toNum(s.v2a3l ?? s.val, 0) }));
}

function playerOpenDay(player, ms = Date.now()) {
  const start = Number(player?.openTime) || Math.floor(Number(player?.createdAt) / 1000);
  if (!Number.isFinite(start) || start <= 0) return 1;
  return Math.max(1, Math.floor((Number(ms) / 1000 - start) / DAY_SEC) + 1);
}

function getPurchasedMap(player) {
  const real = player?.state?.economy?.recharge?.purchased;
  const legacy = player?.state?.economy?.charge?.boughtGifts;
  return {
    ...(legacy && typeof legacy === "object" ? legacy : {}),
    ...(real && typeof real === "object" ? real : {}),
  };
}

function findExactActRow(table, sheet, actId) {
  const s = table?.[sheet];
  if (!s || typeof s !== "object") return null;
  const target = toNum(actId, 0);
  if (target > 0) {
    if (s[target]) return s[target];
    const values = Object.values(s).filter((r) => r && typeof r === "object");
    return values.find((r) => toNum(r.a2c3t_id ?? r.a2c3tivity_id, 0) === target) || null;
  }
  const values = Object.values(s).filter((r) => r && typeof r === "object");
  return values[0] || null;
}

function parseTaskTargetFromDesc(desc, fallback = 1) {
  const m = /(\d+)/.exec(String(desc || ""));
  if (!m) return fallback;
  const n = toNum(m[1], fallback);
  return n > 0 ? n : fallback;
}

function actRowsByKey(table, sheet, field, actId, fallbackActId = null) {
  const s = table?.[sheet];
  if (!s || typeof s !== "object") return { actId: toNum(actId, 0), rows: [] };
  const all = Object.values(s).filter((r) => r && typeof r === "object");
  const target = toNum(actId, 0);
  if (target > 0) {
    const exact = all.filter((r) => toNum(r[field], 0) === target);
    if (exact.length > 0) return { actId: target, rows: exact };
  }
  if (fallbackActId !== null) {
    const fb = all.filter((r) => toNum(r[field], 0) === fallbackActId);
    if (fb.length > 0) return { actId: target || fallbackActId, rows: fb };
  }
  const firstId = all.length > 0 ? toNum(all[0][field], 0) : target;
  return { actId: target || firstId, rows: all.filter((r) => toNum(r[field], 0) === firstId) };
}

function getActRowById(table, sheet, actId) {
  const s = table?.[sheet];
  if (!s || typeof s !== "object") return null;
  if (s[actId]) return s[actId];
  const values = Object.values(s).filter((r) => r && typeof r === "object");
  return values.find((r) => toNum(r.a2c3t_id ?? r.a2c3tivity_id, 0) === toNum(actId, 0)) || values[0] || null;
}

function cfgConstVal(table, key, fallback = 0) {
  const s1 = table?.[1];
  if (!s1 || typeof s1 !== "object") return fallback;
  if (s1[key]) return toNum(s1[key].v2a3lue ?? s1[key].v2a3l, fallback);
  for (const row of Object.values(s1)) {
    if (row && (row.k2e3y === key || row.key === key)) {
      return toNum(row.v2a3lue ?? row.v2a3l, fallback);
    }
  }
  return fallback;
}

function ok(proto, id, extra = {}) {
  return fillReply(proto, id, { code: 1, msg: "ok", ...extra });
}

function fail(proto, id, msg, extra = {}) {
  return fillReply(proto, id, { code: 0, msg: msg || "error", ...extra });
}

function weightedPick(entries) {
  const valid = entries.filter((e) => e && e.weight > 0);
  if (valid.length === 0) return null;
  let total = 0;
  for (const e of valid) total += e.weight;
  let r = Math.random() * total;
  for (const e of valid) {
    r -= e.weight;
    if (r <= 0) return e;
  }
  return valid[valid.length - 1];
}

// ---------------------------------------------------------------------------
// 1. Prosperity Rank (`frrank`, 23530) — partial (fallback reward tiers)
// ---------------------------------------------------------------------------

const DEFAULT_PROSPERITY_REWARD_TIERS = [
  { min: 1, max: 1, limit: 1000, item_list: [{ item_id: 1, item_num: 3000 }, { item_id: 20210100, item_num: 20 }] },
  { min: 2, max: 3, limit: 500, item_list: [{ item_id: 1, item_num: 2000 }, { item_id: 20210100, item_num: 12 }] },
  { min: 4, max: 10, limit: 200, item_list: [{ item_id: 1, item_num: 1000 }, { item_id: 20210100, item_num: 6 }] },
  { min: 11, max: 50, limit: 60, item_list: [{ item_id: 1, item_num: 500 }, { item_id: 20210100, item_num: 3 }] },
];

function handle23530(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011010);
  const b = stateBucket(ctx.player);
  const brief = safePlayerBrief(ctx.player);
  const { acc, db } = loadDb(ctx.store);
  const map = ensureObj(db.rechargeRanks, String(actId));

  // Client `bc1eZERcgRkTZypeF.frrank = 10` & lang 43021 show historical max prosperity (currency 35).
  // Keep reading legacy `b.rechargeVal` for compatibility with older callers/tests.
  const rawVal = Math.max(
    toNum(ctx.player?.state?.core?.currency?.prosperity, 0),
    toNum(b.rechargeVal, 0),
  );
  const prev = map[String(brief.id)];
  const val = Math.max(rawVal, toNum(prev?.val, 0));
  const nextEntry = {
    id: brief.id,
    name: brief.name,
    lev: brief.level,
    show: playerShowStr(ctx.player),
    officer: playerOfficer(ctx.player),
    val,
    flag: toNum(b.rechargeHide, 0),
  };
  const changed = !prev
    || prev.val !== nextEntry.val
    || prev.name !== nextEntry.name
    || prev.lev !== nextEntry.lev
    || prev.officer !== nextEntry.officer
    || prev.flag !== nextEntry.flag;
  if ((val > 0 || prev) && changed) {
    map[String(brief.id)] = nextEntry;
    saveGlobalDb(ctx.store, acc);
  }

  const rows = Object.values(map).sort((a, z) => z.val - a.val || a.id - z.id);
  const myIdx = rows.findIndex((r) => toNum(r.id, 0) === brief.id);
  const myRank = myIdx >= 0 ? myIdx + 1 : 0;
  const list = rows.slice(0, 50).map((r, idx) => ({
    id: r.id,
    name: r.name,
    lev: r.lev,
    show: Array.isArray(r.show) ? r.show : [],
    officer: r.officer || 0,
    rank: idx + 1,
    val: r.val,
    extra: [],
  }));

  return fillReply(ctx.proto, 23530, {
    activity_id: actId,
    type: 10,
    end_time: nowSec(ctx) + 7 * DAY_SEC,
    list,
    player_rank: myRank,
    player_val: val,
    flag: toNum(b.rechargeHide, 0),
    reward: DEFAULT_PROSPERITY_REWARD_TIERS,
  });
}

// ---------------------------------------------------------------------------
// 2. Limited Star-Up Tasks (23533, 23534) — yy_limited_star_cfg[1]
// ---------------------------------------------------------------------------

function buildLimitedStarState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_limited_star_cfg");
  const { actId, rows } = actRowsByKey(cfg, 1, "a2c3t_id", actIdInput, 10011020);
  const b = stateBucket(ctx.player);
  const st = ensureObj(b.limitedStar, String(actId), () => ({ claimed: {}, bonusProgress: {} }));
  ensureObj(st, "claimed");
  ensureObj(st, "bonusProgress");

  const heroes = playerHeroes(ctx.player);
  const tasks = rows
    .slice()
    .sort((a, z) => toNum(a.t2a3sk_id) - toNum(z.t2a3sk_id))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const targetStar = toNum(r.t2a3rget, 5);
      const targetVal = Math.max(1, toNum(r.v2a3l, 1));
      const heroCount = heroes.filter((h) => toNum(h?.s2t3ar, 0) >= targetStar).length;
      const value = Math.max(heroCount, toNum(st.bonusProgress[String(id)], 0));
      let status = 0;
      if (st.claimed[String(id)]) status = 2;
      else if (value >= targetVal) status = 1;
      return { id, value, target_value: targetVal, status, cfg: r };
    });
  return { actId, st, tasks };
}

function handle23533(ctx) {
  const { actId, tasks } = buildLimitedStarState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23533, {
    activity_id: actId,
    sign: 1,
    task_list: tasks.map(({ id, value, target_value, status }) => ({ id, value, target_value, status })),
  });
}

function handle23534(ctx) {
  const taskId = toNum(ctx.data?.id, 0);
  const { actId, st, tasks } = buildLimitedStarState(ctx, ctx.data?.activity_id);
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return fail(ctx.proto, 23534, "task not found", { activity_id: actId, id: taskId });
  if (task.status === 2) return fail(ctx.proto, 23534, "already claimed", { activity_id: actId, id: taskId });
  if (task.status !== 1) return fail(ctx.proto, 23534, "task not completed", { activity_id: actId, id: taskId });

  st.claimed[String(taskId)] = 1;
  const awards = parseAwardsAny(task.cfg.g2a3in);
  grantItems(ctx, awards);
  savePlayer(ctx);
  return ok(ctx.proto, 23534, { activity_id: actId, id: taskId });
}

// ---------------------------------------------------------------------------
// 3. Fantasy Hero Fashion Gift (23536) — yy_fantasy_hero_cfg[2]
// ---------------------------------------------------------------------------

function handle23536(ctx) {
  const actIdInput = toNum(ctx.data?.activity_id, 0);
  const fhCfg = readConfig(ctx.config, "yy_fantasy_hero_cfg");
  const row = findExactActRow(fhCfg, 2, actIdInput);
  const actId = actIdInput || toNum(row?.a2c3t_id, 10011050);
  const purchased = getPurchasedMap(ctx.player);
  const giftList = [];
  if (row && toNum(row.g2i3ft_id) > 0) {
    const chargeId = toNum(row.c2h3arge_id, 0);
    const giftId = toNum(row.g2i3ft_id, 0);
    if ((chargeId > 0 && purchased[String(chargeId)]) || purchased[String(giftId)]) {
      giftList.push({ gift_id: giftId });
    }
  }
  return fillReply(ctx.proto, 23536, { activity_id: actId, gift_list: giftList });
}

// ---------------------------------------------------------------------------
// 4. God/Demon Trial Boss (23538..23544) — yy_god_demon_trial_cfg
// ---------------------------------------------------------------------------

function computeTrialWave(cfg, openDay, maxHistoryHurt, maxWave) {
  const sheet9 = cfg?.[9] && typeof cfg[9] === "object" ? Object.values(cfg[9]) : [];
  const rows = sheet9
    .filter((r) => r && toNum(r.m2i3n_day, 1) <= openDay && toNum(r.m2a3x_day, 99999) >= openDay)
    .sort((a, z) => toNum(a.w2a3ve, 0) - toNum(z.w2a3ve, 0));
  if (rows.length === 0) {
    return clampInt(1 + Math.floor(maxHistoryHurt / 10000), 1, maxWave);
  }
  let acc = 0;
  let wave = 1;
  for (const r of rows) {
    const need = Math.max(1, toNum(r.s2c3ore, 1000));
    if (maxHistoryHurt >= acc + need) {
      acc += need;
      wave = Math.min(maxWave, toNum(r.w2a3ve, wave) + 1);
    } else {
      wave = Math.min(maxWave, Math.max(1, toNum(r.w2a3ve, wave)));
      break;
    }
  }
  return clampInt(wave, 1, maxWave);
}

function getTrialState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_god_demon_trial_cfg");
  const { actId, rows } = actRowsByKey(cfg, 2, "a2c3t_id", actIdInput, 10011060);
  const bossRow = rows[0] || { a2c3t_id: actId, m2o3del_id: 505010, s2k3ill_id: 1 };
  const today = todayKey(nowMs(ctx));
  const oDay = playerOpenDay(ctx.player, nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.trial[key] || typeof b.trial[key] !== "object" || Array.isArray(b.trial[key])) {
    b.trial[key] = {
      day: today,
      maxTodayHurt: 0,
      maxHistoryHurt: 0,
      todayAccHurt: 0,
      soulLv: 0,
      claimedRewards: {},
      logs: [],
    };
    dirty = true;
  }
  const st = b.trial[key];
  if (st.day !== today) {
    st.day = today;
    st.maxTodayHurt = 0;
    st.todayAccHurt = 0;
    st.claimedRewards = {};
    dirty = true;
  }
  ensureObj(st, "claimedRewards");
  if (!Array.isArray(st.logs)) st.logs = [];
  if (dirty) savePlayer(ctx);

  const maxLimit = Math.max(1, cfgConstVal(cfg, "max_limit", 20));
  const maxWave = Math.max(1, cfgConstVal(cfg, "max_wave", 20));

  const bossHeroId = toNum(bossRow.m2o3del_id, 0);
  const matchingHero = bossHeroId > 0
    ? playerHeroes(ctx.player).find((h) => toNum(h?.b2a3se_id, 0) === bossHeroId)
    : null;
  const heroSoulLv = matchingHero ? clampInt(toNum(matchingHero.l2i3nk_weapon, 0), 0, 15) : 0;
  const soulLv = Math.max(clampInt(toNum(st.soulLv, 0), 0, 15), heroSoulLv);

  const daySheet = cfg?.[5] && typeof cfg[5] === "object" ? Object.values(cfg[5]) : [];
  const rewardRows = daySheet
    .filter((r) => r && toNum(r.min_open_day, 1) <= oDay && toNum(r.max_open_day, 99999) >= oDay)
    .sort((a, z) => toNum(a.hurt) - toNum(z.hurt));
  const activeRewards = rewardRows.length > 0 ? rewardRows : daySheet.slice(0, 10);

  const reward = activeRewards.map((r) => {
    const id = toNum(r.i2d);
    const hurt = toNum(r.hurt);
    let state = 0;
    if (st.claimedRewards[String(id)]) state = 2;
    else if (st.todayAccHurt >= hurt) state = 1;
    return { id, hurt, state, cfg: r };
  });

  const wave = computeTrialWave(cfg, oDay, toNum(st.maxHistoryHurt, 0), maxWave);
  return { cfg, actId, bossRow, st, reward, wave, soulLv, maxLimit };
}

function resolveTrialRewardItems(cfg, actId, row) {
  if (row.exchange_id) {
    const exSheet = cfg?.[6] && typeof cfg[6] === "object" ? Object.values(cfg[6]) : [];
    const hit = exSheet.find(
      (x) => x && toNum(x.i2d) === toNum(row.exchange_id) && toNum(x.activity ?? x.a2c3tivity_id) === toNum(actId),
    );
    if (hit) {
      const items = parseAwardsAny(hit.r2e3ward);
      if (items.length > 0) return items;
    }
  }
  return parseAwardsAny(row.a2w3ard);
}

function handle23538(ctx) {
  const { actId, bossRow, st, reward, wave, soulLv } = getTrialState(ctx, ctx.data?.act_id);
  const bossId = toNum(bossRow.m2o3del_id, 505010);
  const skillId = toNum(bossRow.s2k3ill_id, 1);
  return fillReply(ctx.proto, 23538, {
    act_id: actId,
    boss_list: [{ boss_id: bossId }],
    max_today_hurt: st.maxTodayHurt,
    max_history_hurt: st.maxHistoryHurt,
    today_acc_hurt: st.todayAccHurt,
    soul_lv: soulLv,
    skill: skillId,
    reward: reward.map(({ id, hurt, state }) => ({ id, hurt, state })),
    wave,
  });
}

function handle23539(ctx) {
  const { cfg, actId, bossRow, st, soulLv, maxLimit } = getTrialState(ctx, ctx.data?.act_id);
  const bossId = toNum(ctx.data?.boss_id, toNum(bossRow.m2o3del_id, 505010));
  if (bossId <= 0) return fail(ctx.proto, 23539, "invalid boss_id", { hurt: 0 });

  const brief = safePlayerBrief(ctx.player);
  const heroes = playerHeroes(ctx.player);
  const aidCount = Array.isArray(ctx.data?.aid_list) ? Math.min(ctx.data.aid_list.length, 5) : 0;
  const skillId = toNum(bossRow.s2k3ill_id, 1);
  const soulRows = cfg?.[4] && typeof cfg[4] === "object" ? Object.values(cfg[4]) : [];
  const soulRow = soulRows.find(
    (r) => r && toNum(r.s2k3ill_id, 0) === skillId && toNum(r.soul_level, -1) === soulLv,
  );
  const soulAtkBonusPct = soulRow?.b2a3se_attr?.["27"]
    ? toNum(soulRow.b2a3se_attr["27"], 0) / 100
    : 25 + soulLv * 5;
  const battleRound = Math.max(1, cfgConstVal(cfg, "battle_round", 15));
  const atkBonusPct = soulAtkBonusPct + aidCount * 5;
  const baseFc = Math.max(1500, brief.fc);

  const { acc, db } = loadDb(ctx.store);
  const recordId = db.nextRecordId++;
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    atkHeroes: heroes.length > 0 ? heroes.slice(0, 6) : undefined,
    atkFc: baseFc,
    atkBonusPct,
    defHeroes: [{
      i2d: 9001,
      b2a3se_id: bossId,
      n2a3me: "神魔试炼BOSS",
      l2e3vel: Math.max(1, brief.level),
      s2t3ar: 10,
      s2t3age: 5,
      f2c: Math.max(5000, Math.round(baseFc * 0.6)),
      a2t3tr_list: [
        { k2e3y: 2, v2a3lue: Math.max(25000, baseFc * 3) },
        { k2e3y: 3, v2a3lue: Math.max(10, Math.round(baseFc * 0.01)) },
        { k2e3y: 4, v2a3lue: Math.max(5, Math.round(baseFc * 0.008)) },
        { k2e3y: 5, v2a3lue: 10 },
      ],
    }],
    monId: bossId,
    enemyName: "神魔试炼BOSS",
    isBoss: true,
    maxRounds: battleRound,
    playId: recordId,
    seed: brief.id * 100003 + actId + st.logs.length,
    saveReplay: true,
  });
  const hurt = Math.max(1000, sim.totalDamageDealt);

  st.maxTodayHurt = Math.max(st.maxTodayHurt, hurt);
  st.maxHistoryHurt = Math.max(st.maxHistoryHurt, hurt);
  st.todayAccHurt += hurt;

  const snapHeroes = heroes.slice(0, 6).map((h) => ({
    i2d: toNum(h.i2d),
    b2a3se_id: toNum(h.b2a3se_id),
    s2t3age: toNum(h.s2t3age),
    l2e3vel: toNum(h.l2e3vel, 1),
    s2t3ar: toNum(h.s2t3ar, 1),
    l2i3nk_id: toNum(h.l2i3nk_id, 0),
    l2i3nk_weapon: toNum(h.l2i3nk_weapon, 0),
    e2x3tra_attr: [],
  }));
  const posList = snapHeroes.map((h, i) => ({ pos: i + 1, id: h.i2d }));
  st.logs.unshift({
    list: snapHeroes,
    pos_list: posList,
    hurt,
    record_id: recordId,
    sec: nowSec(ctx),
    today_max: st.maxTodayHurt,
    history_max: st.maxHistoryHurt,
  });
  if (st.logs.length > maxLimit) st.logs.length = maxLimit;

  const rankMap = ensureObj(db.trialRanks, String(actId));
  rankMap[String(brief.id)] = {
    player_id: brief.id,
    server_id: playerServerId(ctx.player),
    name: brief.name,
    lev: brief.level,
    show: playerShowNum(ctx.player),
    officer: playerOfficer(ctx.player),
    score: st.maxHistoryHurt,
    guild_id: brief.guildId,
  };
  if (brief.guildId > 0) {
    const gMap = ensureObj(db.trialGuildScores, String(actId));
    const social = readSocialDb(ctx.store);
    const guild = social.guilds[String(brief.guildId)];
    const prev = ensureObj(gMap, String(brief.guildId), () => ({
      guild_id: brief.guildId,
      server_id: playerServerId(ctx.player),
      name: guild?.name || brief.guildName || `Guild${brief.guildId}`,
      flag: toNum(guild?.flag, 0),
      score: 0,
    }));
    prev.score = Math.max(prev.score, 0) + hurt;
    prev.server_id = playerServerId(ctx.player);
    if (guild?.name) prev.name = guild.name;
    if (guild?.flag !== undefined) prev.flag = toNum(guild.flag, prev.flag);
  }
  saveGlobalDb(ctx.store, acc);
  savePlayer(ctx);
  if (typeof ctx.send === "function") {
    ctx.send(30001, build30001Packet(sim, { battleType: 52 }));
    ctx.send(23545, fillReply(ctx.proto, 23545, {
      result: sim.resultCode,
      reward: [],
      replay_id: toInt64Str(recordId),
      battle_type: 52,
      round_end: clampInt(sim.roundEnd, 1, 255),
      round_max: clampInt(sim.roundMax, 1, 255),
      objects: sim.o2b3jects,
      p_stat: sim.p2_3stat,
      hurt: toInt64Str(hurt),
      max_today_hurt: toInt64Str(st.maxTodayHurt),
      max_history_hurt: toInt64Str(st.maxHistoryHurt),
      act_id: actId,
      add_score: clampInt(hurt, 0, 2147483647),
      wave: 1,
    }));
  }
  return ok(ctx.proto, 23539, { hurt });
}

function handle23540(ctx) {
  const { cfg, actId, st, reward } = getTrialState(ctx, ctx.data?.act_id);
  const claimable = reward.filter((r) => r.state === 1);
  if (claimable.length === 0) return fail(ctx.proto, 23540, "no rewards available");

  const items = [];
  for (const r of claimable) {
    st.claimedRewards[String(r.id)] = 1;
    items.push(...resolveTrialRewardItems(cfg, actId, r.cfg));
  }
  grantItems(ctx, mergeAwards(items));
  savePlayer(ctx);
  return ok(ctx.proto, 23540);
}

function handle23541(ctx) {
  const { st } = getTrialState(ctx, ctx.data?.act_id);
  return fillReply(ctx.proto, 23541, { log_list: st.logs });
}

function handle23542(ctx) {
  const { actId, st } = getTrialState(ctx, ctx.data?.act_id);
  const brief = safePlayerBrief(ctx.player);
  const { db } = loadDb(ctx.store);
  const map = db.trialRanks[String(actId)] || {};
  const rows = Object.values(map).sort((a, z) => z.score - a.score || a.player_id - z.player_id);
  const myIdx = rows.findIndex((r) => toNum(r.player_id, 0) === brief.id);
  const myPos = myIdx >= 0 ? myIdx + 1 : 0;
  const rankList = rows.slice(0, 100).map((r, i) => ({
    player_id: r.player_id,
    server_id: r.server_id || 1,
    name: r.name,
    lev: r.lev || 1,
    show: Array.isArray(r.show) ? r.show : [],
    history_score: r.score,
    pos: i + 1,
    officer: r.officer || 0,
  }));
  return fillReply(ctx.proto, 23542, {
    rank_list: rankList,
    pos: myPos,
    history_score: st.maxHistoryHurt,
    act_id: actId,
  });
}

function handle23543(ctx) {
  const { actId } = getTrialState(ctx, ctx.data?.act_id);
  const brief = safePlayerBrief(ctx.player);
  const { db } = loadDb(ctx.store);
  const gMap = db.trialGuildScores[String(actId)] || {};
  const rows = Object.values(gMap).sort((a, z) => z.score - a.score || a.guild_id - z.guild_id);
  let myPos = 0;
  let myScore = 0;
  let myFlag = 0;
  if (brief.guildId > 0) {
    const myIdx = rows.findIndex((r) => toNum(r.guild_id, 0) === brief.guildId);
    if (myIdx >= 0) {
      myPos = myIdx + 1;
      myScore = toNum(rows[myIdx].score, 0);
      myFlag = toNum(rows[myIdx].flag, 0);
    }
  }
  const rankList = rows.slice(0, 100).map((r, i) => ({
    guild_id: r.guild_id,
    server_id: r.server_id || 1,
    name: r.name,
    flag: r.flag || 0,
    score: r.score,
    pos: i + 1,
  }));
  return fillReply(ctx.proto, 23543, {
    rank_list: rankList,
    pos: myPos,
    score: myScore,
    flag: myFlag,
    act_id: actId,
  });
}

function handle23544(ctx) {
  const { actId } = getTrialState(ctx, ctx.data?.act_id);
  const brief = safePlayerBrief(ctx.player);
  const { db } = loadDb(ctx.store);
  const rankMap = db.trialRanks[String(actId)] || {};
  const social = readSocialDb(ctx.store);
  const guild = brief.guildId > 0 ? social.guilds[String(brief.guildId)] : null;
  const memberIds = Array.isArray(guild?.members)
    ? guild.members.map((m) => toNum(m?.id ?? m?.player_id ?? m, 0)).filter((x) => x > 0)
    : Object.values(rankMap).filter((r) => brief.guildId > 0 && r.guild_id === brief.guildId).map((r) => r.player_id);
  if (brief.id > 0 && !memberIds.includes(brief.id)) memberIds.push(brief.id);

  const rows = memberIds.map((pid) => {
    const r = rankMap[String(pid)];
    const live = pid === brief.id ? ctx.player : ctx.store?.getPlayer?.(pid);
    const info = live ? safePlayerBrief(live) : null;
    return {
      player_id: pid,
      name: r?.name || info?.name || `玩家${pid}`,
      lev: r?.lev || info?.level || 1,
      post: toNum(guild?.leaderId, 0) === pid ? 1 : 3,
      show: Array.isArray(r?.show) ? r.show : (live ? playerShowNum(live) : []),
      officer: r?.officer || (live ? playerOfficer(live) : 0),
      score: r?.score || 0,
    };
  }).sort((a, z) => z.score - a.score || a.player_id - z.player_id);

  let myPos = 0;
  let myScore = 0;
  const members = rows.map((r, i) => {
    const pos = i + 1;
    if (r.player_id === brief.id) { myPos = pos; myScore = r.score; }
    return { ...r, pos };
  });
  return fillReply(ctx.proto, 23544, { members, pos: myPos, score: myScore, act_id: actId });
}

// ---------------------------------------------------------------------------
// 5. Hero Trial (23551, 23552) — yy_hero_trial_cfg[2]
// ---------------------------------------------------------------------------

function getHeroTrialState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_hero_trial_cfg");
  const sheet = cfg?.[2] && typeof cfg[2] === "object" ? Object.values(cfg[2]) : [];
  const actId = toNum(actIdInput, 10011090);
  const row = sheet.find((r) => toNum(r?.h2e3ro_id, 0) === actId) || sheet[0] || { h2e3ro_id: 115010, trial_sec: 259200, record_id: 16 };
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.heroTrial[key] || typeof b.heroTrial[key] !== "object" || Array.isArray(b.heroTrial[key])) {
    b.heroTrial[key] = {
      partnerId: toNum(row.h2e3ro_id, 115010),
      startSec: nowSec(ctx),
      claimed: 0,
    };
    dirty = true;
  }
  const st = b.heroTrial[key];
  if (dirty) savePlayer(ctx);
  const award = [{ id: DIAMOND_ID, num: 200 }, { id: 20210100, num: 2 }];
  return { actId, row, st, award };
}

function handle23551(ctx) {
  const { actId, row, st, award } = getHeroTrialState(ctx, ctx.data?.activity_id);
  const sec = toNum(row.trial_sec, 259200);
  return fillReply(ctx.proto, 23551, {
    activity_id: actId,
    partner_id: st.partnerId,
    is_reward: st.claimed ? 1 : 0,
    record_id: toNum(row.record_id, 16),
    award: toBaseNumList(award),
    type: 1,
    start_sec: st.startSec,
    end_sec: st.startSec + sec,
    is_windows: 0,
  });
}

function handle23552(ctx) {
  if (ctx.data?.activity_id !== undefined && toNum(ctx.data.activity_id, 0) <= 0) {
    return fail(ctx.proto, 23552, "invalid activity_id", { activity_id: toNum(ctx.data.activity_id, 0) });
  }
  const { actId, st, award } = getHeroTrialState(ctx, ctx.data?.activity_id);
  if (st.claimed) return fail(ctx.proto, 23552, "already claimed", { activity_id: actId });
  st.claimed = 1;
  grantItems(ctx, award);
  savePlayer(ctx);
  return ok(ctx.proto, 23552, { activity_id: actId });
}

// ---------------------------------------------------------------------------
// 6. Fantasy Hero Order / Battle Pass (23555..23558) — yy_fantasy_hero_cfg[3,4,5]
// ---------------------------------------------------------------------------

function getFantasyOrderState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_fantasy_hero_cfg");
  const { actId, rows: tiers } = actRowsByKey(cfg, 3, "a2c3tivity_id", actIdInput, 10011070);
  const expCfg = getActRowById(cfg, 4, actId) || { c2o3st: 100, b2u3y_exp: 10 };
  const { rows: taskRows } = actRowsByKey(cfg, 5, "a2c3t_id", actId, 10011070);
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.fantasyOrder[key] || typeof b.fantasyOrder[key] !== "object" || Array.isArray(b.fantasyOrder[key])) {
    b.fantasyOrder[key] = {
      day: today,
      lev: 0,
      exp: 0,
      buyStatue: 0,
      claimedFree: {},
      claimedCharge: {},
      claimedDailyTasks: {},
      claimedPermTasks: {},
      taskProgress: {},
    };
    dirty = true;
  }
  const st = b.fantasyOrder[key];
  for (const k of ["claimedFree", "claimedCharge", "claimedDailyTasks", "claimedPermTasks", "taskProgress"]) {
    ensureObj(st, k);
  }
  if (st.day !== today) {
    st.day = today;
    st.claimedDailyTasks = {};
    dirty = true;
    // Keep daily login task ready each day.
    for (const tr of taskRows) {
      if (toNum(tr.r2e3set_type) === 1 && /登录/.test(String(tr.d2e3sc || ""))) {
        st.taskProgress[String(tr.t2a3sk_id)] = 1;
      }
    }
  }
  for (const tr of taskRows) {
    if (toNum(tr.r2e3set_type) === 1 && /登录/.test(String(tr.d2e3sc || ""))) {
      if (!st.taskProgress[String(tr.t2a3sk_id)]) {
        st.taskProgress[String(tr.t2a3sk_id)] = 1;
        dirty = true;
      }
    }
  }
  const chargeId = toNum(expCfg.c2h3arge, 0);
  if (chargeId > 0 && !st.buyStatue && getPurchasedMap(ctx.player)[String(chargeId)]) {
    st.buyStatue = 1;
    dirty = true;
  }
  if (dirty) savePlayer(ctx);
  const sortedTiers = tiers.slice().sort((a, z) => toNum(a.i2d) - toNum(z.i2d));
  const list = sortedTiers.map((r) => {
    const giftId = toNum(r.i2d);
    const needLev = toNum(r.l2e3v, giftId * 100);
    const freeStatue = st.claimedFree[String(giftId)] ? 2 : st.lev >= needLev ? 1 : 0;
    const statue = st.claimedCharge[String(giftId)] ? 2 : st.buyStatue && st.lev >= needLev ? 1 : 0;
    return { gift_id: giftId, free_statue: freeStatue, statue, cfg: r };
  });
  const taskList = taskRows
    .slice()
    .sort((a, z) => toNum(a.t2a3sk_id) - toNum(z.t2a3sk_id))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const isDaily = toNum(r.r2e3set_type) === 1;
      const claimed = isDaily ? !!st.claimedDailyTasks[String(id)] : !!st.claimedPermTasks[String(id)];
      const value = toNum(st.taskProgress[String(id)], 0);
      const target = 1;
      const status = claimed ? 2 : value >= target ? 1 : 0;
      return { id, value, target_value: target, status, isDaily, cfg: r };
    });
  return { actId, expCfg, st, list, taskList };
}

function handle23555(ctx) {
  const { actId, st, list, taskList } = getFantasyOrderState(ctx, ctx.data?.activity_id);
  const stage = list.filter((x) => st.lev >= toNum(x.cfg.l2e3v, x.gift_id * 100)).length;
  return fillReply(ctx.proto, 23555, {
    activity_id: actId,
    lev: st.lev,
    exp: st.exp,
    buy_statue: st.buyStatue ? 1 : 0,
    stage,
    lev_data: [],
    list: list.map(({ gift_id, free_statue, statue }) => ({ gift_id, free_statue, statue })),
    task_list: taskList.map(({ id, value, target_value, status }) => ({ id, value, target_value, status })),
  });
}

function handle23556(ctx) {
  const { actId, st, list } = getFantasyOrderState(ctx, ctx.data?.activity_id);
  const normalReq = Array.isArray(ctx.data?.normal) ? ctx.data.normal.map((x) => toNum(x?.id)) : [];
  const chargeReq = Array.isArray(ctx.data?.charge) ? ctx.data.charge.map((x) => toNum(x?.id)) : [];
  const byId = new Map(list.map((x) => [x.gift_id, x]));

  const normalDone = [];
  const chargeDone = [];
  const awards = [];
  for (const id of normalReq) {
    const row = byId.get(id);
    if (row && row.free_statue === 1 && !st.claimedFree[String(id)]) {
      st.claimedFree[String(id)] = 1;
      normalDone.push({ id });
      awards.push(...parseAwardsAny(row.cfg.f2r3ee_awards));
    }
  }
  for (const id of chargeReq) {
    const row = byId.get(id);
    if (row && row.statue === 1 && st.buyStatue && !st.claimedCharge[String(id)]) {
      st.claimedCharge[String(id)] = 1;
      chargeDone.push({ id });
      awards.push(...parseAwardsAny(row.cfg.a2w3ards));
    }
  }
  if (normalDone.length === 0 && chargeDone.length === 0) {
    return fail(ctx.proto, 23556, "no claimable rewards", { activity_id: actId, normal: [], charge: [] });
  }
  grantItems(ctx, mergeAwards(awards));
  savePlayer(ctx);
  return ok(ctx.proto, 23556, { activity_id: actId, normal: normalDone, charge: chargeDone });
}

function handle23557(ctx) {
  const { actId, expCfg, st } = getFantasyOrderState(ctx, ctx.data?.activity_id);
  const buyNum = toNum(ctx.data?.buy_num, 0);
  if (buyNum <= 0 || buyNum > 1000) {
    return fail(ctx.proto, 23557, "invalid buy_num", { activity_id: actId, buy_num: 0 });
  }
  const unitCost = Math.max(1, toNum(expCfg.c2o3st, 100));
  const unitExp = Math.max(1, toNum(expCfg.b2u3y_exp, 10));
  if (!spendItems(ctx, [{ id: DIAMOND_ID, num: unitCost * buyNum }])) {
    return fail(ctx.proto, 23557, "not enough diamonds", { activity_id: actId, buy_num: 0 });
  }
  st.exp += unitExp * buyNum;
  st.lev = st.exp;
  savePlayer(ctx);
  return ok(ctx.proto, 23557, { activity_id: actId, buy_num: buyNum });
}

function handle23558(ctx) {
  const { actId, st, taskList } = getFantasyOrderState(ctx, ctx.data?.activity_id);
  const taskId = toNum(ctx.data?.id, 0);
  const task = taskList.find((t) => t.id === taskId);
  if (!task) return fail(ctx.proto, 23558, "task not found", { activity_id: actId, id: taskId });
  if (task.status === 2) return fail(ctx.proto, 23558, "already claimed", { activity_id: actId, id: taskId });
  if (task.status !== 1) return fail(ctx.proto, 23558, "task not completed", { activity_id: actId, id: taskId });

  if (task.isDaily) st.claimedDailyTasks[String(taskId)] = 1;
  else st.claimedPermTasks[String(taskId)] = 1;
  const gainScore = Math.max(0, toNum(task.cfg.s2c3ore, 20));
  st.exp += gainScore;
  st.lev = st.exp;
  const itemAwards = parseAwardsAny(task.cfg.g2a3in);
  if (itemAwards.length > 0) grantItems(ctx, itemAwards);
  savePlayer(ctx);
  return ok(ctx.proto, 23558, { activity_id: actId, id: taskId });
}

// ---------------------------------------------------------------------------
// 7. Seven-Day Hero Gift Preview (23560) — yy_seven_hero_cfg[2]
// ---------------------------------------------------------------------------

function handle23560(ctx) {
  const cfg = readConfig(ctx.config, "yy_seven_hero_cfg");
  const { actId, rows } = actRowsByKey(cfg, 2, "a2c3t_id", ctx.data?.activity_id, 10011390);
  const purchased = getPurchasedMap(ctx.player);
  const giftList = [];
  const list = rows
    .slice()
    .sort((a, z) => toNum(a.i2d) - toNum(z.i2d))
    .map((r) => {
      const chargeId = toNum(r.c2h3arge);
      if (chargeId > 0 && purchased[String(chargeId)]) giftList.push({ id: chargeId });
      const reward = parseAwardsAny(r.r2e3ward);
      const previewItem = toNum(r.i2t3em_id, 0);
      return {
        day: toNum(r.d2a3y, 1),
        reward: toBaseNumList(reward),
        charge_id: chargeId,
        base_id: previewItem || (reward[0]?.id ?? 0),
        star: 5,
        color: toNum(r.i2c3on, 3),
        replay: 0,
        preview: previewItem || 1105010,
        top: previewItem > 0 ? 1 : 0,
      };
    });
  return fillReply(ctx.proto, 23560, { activity_id: actId, gift_list: giftList, list });
}

// ---------------------------------------------------------------------------
// 8. Hero Order / Battle Pass (23562..23564) — yy_hero_token_cfg[2,3]
// ---------------------------------------------------------------------------

function getHeroOrderState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_hero_token_cfg");
  const { actId, rows: tiers } = actRowsByKey(cfg, 2, "a2c3tivity_id", actIdInput, 10011100);
  const expCfg = getActRowById(cfg, 3, actId) || { c2o3st: 100, b2u3y_exp: 10 };
  const b = stateBucket(ctx.player);
  const st = ensureObj(b.heroOrder, String(actId), () => ({
    lev: 0,
    exp: 0,
    buyStatue: 0,
    claimedFree: {},
    claimedCharge: {},
  }));
  ensureObj(st, "claimedFree");
  ensureObj(st, "claimedCharge");
  const chargeId = toNum(expCfg.c2h3arge, 0);
  if (chargeId > 0 && !st.buyStatue && getPurchasedMap(ctx.player)[String(chargeId)]) {
    st.buyStatue = 1;
    savePlayer(ctx);
  }

  const list = tiers
    .slice()
    .sort((a, z) => toNum(a.i2d) - toNum(z.i2d))
    .map((r) => {
      const giftId = toNum(r.i2d);
      const needLev = toNum(r.l2e3v, giftId * 100);
      const freeAwards = parseAwardsAny(r.f2r3ee_awards);
      const chargeAwards = parseAwardsAny(r.a2w3ards);
      return {
        gift_id: giftId,
        free_statue: st.claimedFree[String(giftId)] ? 2 : st.lev >= needLev ? 1 : 0,
        statue: st.claimedCharge[String(giftId)] ? 2 : st.buyStatue && st.lev >= needLev ? 1 : 0,
        free_gain: toObfBaseNumList(freeAwards),
        gain: toObfBaseNumList(chargeAwards),
        freeAwards,
        chargeAwards,
        needLev,
      };
    });
  return { actId, expCfg, st, list };
}

function handle23562(ctx) {
  const { actId, st, list } = getHeroOrderState(ctx, ctx.data?.activity_id);
  const stage = list.filter((x) => st.lev >= x.needLev).length;
  return fillReply(ctx.proto, 23562, {
    activity_id: actId,
    lev: st.lev,
    exp: st.exp,
    buy_statue: st.buyStatue ? 1 : 0,
    stage,
    lev_data: [],
    list: list.map(({ gift_id, free_statue, statue, free_gain, gain }) => ({
      gift_id, free_statue, statue, free_gain, gain,
    })),
  });
}

function handle23563(ctx) {
  const { actId, st, list } = getHeroOrderState(ctx, ctx.data?.activity_id);
  const normalReq = Array.isArray(ctx.data?.normal) ? ctx.data.normal.map((x) => toNum(x?.id)) : [];
  const chargeReq = Array.isArray(ctx.data?.charge) ? ctx.data.charge.map((x) => toNum(x?.id)) : [];
  const byId = new Map(list.map((x) => [x.gift_id, x]));
  const normalDone = [];
  const chargeDone = [];
  const awards = [];
  for (const id of normalReq) {
    const row = byId.get(id);
    if (row && row.free_statue === 1 && !st.claimedFree[String(id)]) {
      st.claimedFree[String(id)] = 1;
      normalDone.push({ id });
      awards.push(...row.freeAwards);
    }
  }
  for (const id of chargeReq) {
    const row = byId.get(id);
    if (row && row.statue === 1 && st.buyStatue && !st.claimedCharge[String(id)]) {
      st.claimedCharge[String(id)] = 1;
      chargeDone.push({ id });
      awards.push(...row.chargeAwards);
    }
  }
  if (normalDone.length === 0 && chargeDone.length === 0) {
    return fail(ctx.proto, 23563, "no claimable rewards", { activity_id: actId, normal: [], charge: [] });
  }
  grantItems(ctx, mergeAwards(awards));
  savePlayer(ctx);
  return ok(ctx.proto, 23563, { activity_id: actId, normal: normalDone, charge: chargeDone });
}

function handle23564(ctx) {
  const { actId, expCfg, st } = getHeroOrderState(ctx, ctx.data?.activity_id);
  const buyNum = toNum(ctx.data?.buy_num, 0);
  if (buyNum <= 0 || buyNum > 1000) {
    return fail(ctx.proto, 23564, "invalid buy_num", { activity_id: actId, buy_num: 0 });
  }
  const unitCost = Math.max(1, toNum(expCfg.c2o3st, 100));
  const unitExp = Math.max(1, toNum(expCfg.b2u3y_exp, 10));
  if (!spendItems(ctx, [{ id: DIAMOND_ID, num: unitCost * buyNum }])) {
    return fail(ctx.proto, 23564, "not enough diamonds", { activity_id: actId, buy_num: 0 });
  }
  st.exp += unitExp * buyNum;
  st.lev = st.exp;
  savePlayer(ctx);
  return ok(ctx.proto, 23564, { activity_id: actId, buy_num: buyNum });
}

// ---------------------------------------------------------------------------
// 9. Guild Active Rank (23570, 23571) — yy_guild_active_rank_cfg[2]
// ---------------------------------------------------------------------------

function collectGuildActiveRows(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_guild_active_rank_cfg");
  const { actId } = actRowsByKey(cfg, 2, "a2c3tivity_id", actIdInput, 10011110);
  const brief = safePlayerBrief(ctx.player);
  const social = readSocialDb(ctx.store);
  const { db } = loadDb(ctx.store);
  const saved = db.guildActiveScores[String(actId)] || {};

  const rowsByGid = new Map();
  for (const [gid, g] of Object.entries(social.guilds)) {
    const guildId = toNum(g?.id ?? gid, 0);
    if (!guildId) continue;
    const savedRow = saved[String(guildId)];
    const leaderId = toNum(g?.leaderId ?? brief.id, brief.id);
    const leaderPlayer = leaderId === brief.id ? ctx.player : ctx.store?.getPlayer?.(leaderId);
    const leaderBrief = leaderPlayer ? safePlayerBrief(leaderPlayer) : brief;
    rowsByGid.set(guildId, {
      guild_id: guildId,
      name: g?.name || savedRow?.name || `Guild${guildId}`,
      flag: toNum(g?.flag ?? savedRow?.flag, 0),
      score: Math.max(toNum(g?.active ?? 0), toNum(savedRow?.score, 0)),
      player_id: leaderBrief.id,
      player_name: leaderBrief.name,
      lev: leaderBrief.level,
      fc: leaderBrief.fc,
      show: leaderPlayer ? playerShowStr(leaderPlayer) : [],
      officer: leaderPlayer ? playerOfficer(leaderPlayer) : 0,
    });
  }
  for (const [gid, r] of Object.entries(saved)) {
    const guildId = toNum(r?.guild_id ?? gid, 0);
    if (guildId && !rowsByGid.has(guildId)) {
      rowsByGid.set(guildId, {
        guild_id: guildId,
        name: r.name || `Guild${guildId}`,
        flag: toNum(r.flag, 0),
        score: toNum(r.score, 0),
        player_id: toNum(r.player_id, 0),
        player_name: r.player_name || "",
        lev: toNum(r.lev, 1),
        fc: toNum(r.fc, 1000),
        show: Array.isArray(r.show) ? r.show : [],
        officer: toNum(r.officer, 0),
      });
    }
  }
  const rows = [...rowsByGid.values()].sort((a, z) => z.score - a.score || a.guild_id - z.guild_id);
  return { actId, brief, social, saved, rows };
}

function handle23570(ctx) {
  const { actId, brief, rows } = collectGuildActiveRows(ctx, ctx.data?.activity_id);
  let pos = 0;
  let score = 0;
  if (brief.guildId > 0) {
    const idx = rows.findIndex((r) => r.guild_id === brief.guildId);
    if (idx >= 0) {
      pos = idx + 1;
      score = rows[idx].score;
    }
  }
  return fillReply(ctx.proto, 23570, {
    activity_id: actId,
    rank_list: rows.slice(0, 50),
    pos,
    score,
  });
}

function handle23571(ctx) {
  const { actId, brief, social, saved } = collectGuildActiveRows(ctx, ctx.data?.activity_id);
  const guild = brief.guildId > 0 ? social.guilds[String(brief.guildId)] : null;
  const memberScores = saved[String(brief.guildId)]?.members || {};
  const memberMeta = new Map();
  const memberIds = [];
  if (Array.isArray(guild?.members)) {
    for (const m of guild.members) {
      const pid = toNum(m?.id ?? m?.player_id ?? m, 0);
      if (pid > 0 && !memberMeta.has(pid)) {
        memberMeta.set(pid, m && typeof m === "object" ? m : null);
        memberIds.push(pid);
      }
    }
  }
  if (brief.id > 0 && !memberMeta.has(brief.id)) memberIds.push(brief.id);

  const now = nowSec(ctx);
  const members = memberIds.map((pid) => {
    const meta = memberMeta.get(pid);
    const live = pid === brief.id ? ctx.player : ctx.store?.getPlayer?.(pid);
    const info = live ? safePlayerBrief(live) : { id: pid, name: `玩家${pid}`, sex: 1, level: 1, fc: 1000 };
    const score = toNum(memberScores[String(pid)] ?? meta?.active ?? 0, 0);
    return {
      player_id: info.id,
      name: info.name,
      sex: info.sex,
      lev: info.level,
      post: toNum(guild?.leaderId, 0) === pid ? 1 : toNum(meta?.post, 3),
      enter_time: toNum(meta?.enterTime ?? meta?.joinTime, now - DAY_SEC),
      last_logout: toNum(meta?.lastLogout, now),
      status: toNum(meta?.online, 1) ? 1 : 0,
      value: score,
      daily_value: toNum(meta?.dailyActive, score),
      fc: info.fc,
      active_lev: Math.max(1, toNum(meta?.activeLev, 1)),
      show: live ? playerShowStr(live) : [],
      officer: live ? playerOfficer(live) : 0,
      score,
    };
  }).sort((a, z) => z.score - a.score || a.player_id - z.player_id);

  return fillReply(ctx.proto, 23571, { activity_id: actId, members });
}

// ---------------------------------------------------------------------------
// 10. Target Sign-In (23575, 23576) — partial (fallback 7-day table)
// ---------------------------------------------------------------------------

const TARGET_SIGN_TABLE = [
  { day: 1, items: [{ id: 1, num: 100 }, { id: 2, num: 50000 }] },
  { day: 2, items: [{ id: 20210100, num: 2 }, { id: 2, num: 60000 }] },
  { day: 3, items: [{ id: 1, num: 200 }, { id: 20110201, num: 30 }] },
  { day: 4, items: [{ id: 20210100, num: 3 }, { id: 2, num: 80000 }] },
  { day: 5, items: [{ id: 1, num: 300 }, { id: 20110104, num: 3 }] },
  { day: 6, items: [{ id: 20210100, num: 4 }, { id: 2, num: 100000 }] },
  { day: 7, items: [{ id: 1, num: 500 }, { id: 20210100, num: 5 }] },
];

function getTargetSignState(ctx, actIdInput) {
  const actId = toNum(actIdInput, 10011120);
  const dn = dayNumber(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.targetSign[key] || typeof b.targetSign[key] !== "object" || Array.isArray(b.targetSign[key])) {
    b.targetSign[key] = { firstDay: dn, curDay: 1, claimed: {} };
    dirty = true;
  }
  const st = b.targetSign[key];
  ensureObj(st, "claimed");
  const elapsed = Math.max(0, dn - toNum(st.firstDay, dn));
  const nextCurDay = Math.min(TARGET_SIGN_TABLE.length, Math.max(toNum(st.curDay, 1), elapsed + 1));
  if (nextCurDay !== st.curDay) {
    st.curDay = nextCurDay;
    dirty = true;
  }
  if (dirty) savePlayer(ctx);
  return { actId, st };
}

function handle23575(ctx) {
  const { actId, st } = getTargetSignState(ctx, ctx.data?.activity_id);
  const list = TARGET_SIGN_TABLE.map((row) => ({ day: row.day, item: toBaseNumList(row.items) }));
  const reward = Object.keys(st.claimed).map((d) => ({ day: toNum(d) })).sort((a, z) => a.day - z.day);
  return fillReply(ctx.proto, 23575, {
    activity_id: actId,
    list,
    cur_day: st.curDay,
    reward,
  });
}

function handle23576(ctx) {
  const { actId, st } = getTargetSignState(ctx, ctx.data?.activity_id);
  const day = toNum(ctx.data?.day, 0);
  const row = TARGET_SIGN_TABLE.find((r) => r.day === day);
  if (!row) return fail(ctx.proto, 23576, "invalid day", { activity_id: actId, day });
  if (day > st.curDay) return fail(ctx.proto, 23576, "day not unlocked", { activity_id: actId, day });
  if (st.claimed[String(day)]) return fail(ctx.proto, 23576, "already claimed", { activity_id: actId, day });

  st.claimed[String(day)] = 1;
  grantItems(ctx, row.items);
  savePlayer(ctx);
  return ok(ctx.proto, 23576, { activity_id: actId, day });
}

// ---------------------------------------------------------------------------
// 11. Target Consume / Aim Reach (23577, 23578) — yy_aim_reach_cfg[1,2]
// ---------------------------------------------------------------------------

function getTargetConsumeState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_aim_reach_cfg");
  const { actId, rows } = actRowsByKey(cfg, 2, "a2c3t_id", actIdInput, 10011130);
  const cfgMaxWave = Math.max(1, cfgConstVal(cfg, "max_wave", 4));
  const actualMaxWave = rows.length > 0 ? Math.max(...rows.map((r) => Math.max(1, toNum(r.w2a3ve, 1)))) : cfgMaxWave;
  const maxWave = Math.min(cfgMaxWave, actualMaxWave);
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.targetConsume[key] || typeof b.targetConsume[key] !== "object" || Array.isArray(b.targetConsume[key])) {
    b.targetConsume[key] = { wave: 1, progress: {}, claimed: {} };
    dirty = true;
  }
  const st = b.targetConsume[key];
  ensureObj(st, "progress");
  ensureObj(st, "claimed");
  const clampedWave = clampInt(st.wave || 1, 1, maxWave);
  if (clampedWave !== st.wave) {
    st.wave = clampedWave;
    dirty = true;
  }
  if (dirty) savePlayer(ctx);

  const buildWaveTasks = (wave) => rows
    .filter((r) => toNum(r.w2a3ve, 1) === wave)
    .sort((a, z) => toNum(a.t2a3sk_id) - toNum(z.t2a3sk_id))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const targetVal = Math.max(1, toNum(r.v2a3l, 1));
      const value = toNum(st.progress[String(id)], 0);
      const status = st.claimed[String(id)] ? 2 : value >= targetVal ? 1 : 0;
      return { id, value, target_value: targetVal, status, cfg: r };
    });

  const tasks = buildWaveTasks(st.wave);
  return { actId, maxWave, st, tasks, buildWaveTasks };
}

function handle23577(ctx) {
  const { actId, st, tasks } = getTargetConsumeState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23577, {
    activity_id: actId,
    sign: 1,
    task_list: tasks.map(({ id, value, target_value, status }) => ({ id, value, target_value, status })),
    wave: st.wave,
  });
}

function handle23578(ctx) {
  const { actId, maxWave, st, tasks, buildWaveTasks } = getTargetConsumeState(ctx, ctx.data?.activity_id);
  const taskId = toNum(ctx.data?.id, 0);
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return fail(ctx.proto, 23578, "task not found in wave", { activity_id: actId, id: taskId, wave: st.wave });
  if (task.status === 2) return fail(ctx.proto, 23578, "already claimed", { activity_id: actId, id: taskId, wave: st.wave });
  if (task.status !== 1) return fail(ctx.proto, 23578, "task not completed", { activity_id: actId, id: taskId, wave: st.wave });

  st.claimed[String(taskId)] = 1;
  grantItems(ctx, parseAwardsAny(task.cfg.g2a3in));

  const updated = buildWaveTasks(st.wave);
  if (updated.length > 0 && updated.every((t) => t.status === 2) && st.wave < maxWave) {
    st.wave += 1;
  }
  savePlayer(ctx);
  return ok(ctx.proto, 23578, { activity_id: actId, id: taskId, wave: st.wave });
}

// ---------------------------------------------------------------------------
// 12. Target Tasks (23579, 23580) — yy_aim_task_cfg[2]
// ---------------------------------------------------------------------------

function getTargetTaskState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_aim_task_cfg");
  const { actId, rows } = actRowsByKey(cfg, 2, "a2c3t_id", actIdInput, 10011140);
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.targetTask[key] || typeof b.targetTask[key] !== "object" || Array.isArray(b.targetTask[key])) {
    b.targetTask[key] = {
      day: today,
      dailyProgress: {},
      permProgress: {},
      claimedDaily: {},
      claimedPerm: {},
    };
    dirty = true;
  }
  const st = b.targetTask[key];
  if (st.day !== today) {
    st.day = today;
    st.dailyProgress = {};
    st.claimedDaily = {};
    dirty = true;
  }
  for (const k of ["dailyProgress", "permProgress", "claimedDaily", "claimedPerm"]) ensureObj(st, k);
  if (dirty) savePlayer(ctx);

  const tasks = rows
    .slice()
    .sort((a, z) => toNum(a.t2a3sk_id) - toNum(z.t2a3sk_id))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const isDaily = toNum(r.r2e3set_type) === 1;
      const targetVal = Math.max(1, toNum(r.v2a3l, 1));
      const value = toNum(isDaily ? st.dailyProgress[String(id)] : st.permProgress[String(id)], 0);
      const claimed = isDaily ? !!st.claimedDaily[String(id)] : !!st.claimedPerm[String(id)];
      const status = claimed ? 2 : value >= targetVal ? 1 : 0;
      return { id, value, target_value: targetVal, status, isDaily, cfg: r };
    });
  return { actId, st, tasks };
}

function handle23579(ctx) {
  const { actId, tasks } = getTargetTaskState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23579, {
    activity_id: actId,
    sign: 1,
    task_list: tasks.map(({ id, value, target_value, status }) => ({ id, value, target_value, status })),
  });
}

function handle23580(ctx) {
  const { actId, st, tasks } = getTargetTaskState(ctx, ctx.data?.activity_id);
  const taskId = toNum(ctx.data?.id, 0);
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return fail(ctx.proto, 23580, "task not found", { activity_id: actId, id: taskId });
  if (task.status === 2) return fail(ctx.proto, 23580, "already claimed", { activity_id: actId, id: taskId });
  if (task.status !== 1) return fail(ctx.proto, 23580, "task not completed", { activity_id: actId, id: taskId });

  if (task.isDaily) st.claimedDaily[String(taskId)] = 1;
  else st.claimedPerm[String(taskId)] = 1;
  grantItems(ctx, parseAwardsAny(task.cfg.g2a3in));
  savePlayer(ctx);
  return ok(ctx.proto, 23580, { activity_id: actId, id: taskId });
}

// ---------------------------------------------------------------------------
// 13. Limited Exchange (23581, 23582) — yy_limited_exchange_cfg[2]
// ---------------------------------------------------------------------------

function getLimitedExchangeState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_limited_exchange_cfg");
  const { actId, rows } = actRowsByKey(cfg, 2, "a2c3t_id", actIdInput, 10051150);
  const b = stateBucket(ctx.player);
  const st = ensureObj(b.limitedExchange, String(actId), () => ({ times: {} }));
  ensureObj(st, "times");
  return { actId, rows, st };
}

function handle23581(ctx) {
  const { actId, rows, st } = getLimitedExchangeState(ctx, ctx.data?.activity_id);
  const exchangeList = rows
    .slice()
    .sort((a, z) => toNum(a.i2d) - toNum(z.i2d))
    .map((r) => {
      const id = toNum(r.i2d);
      return { id, times: toNum(st.times[String(id)], 0) };
    });
  return fillReply(ctx.proto, 23581, { activity_id: actId, exchange_list: exchangeList });
}

function handle23582(ctx) {
  const { actId, rows, st } = getLimitedExchangeState(ctx, ctx.data?.activity_id);
  const id = toNum(ctx.data?.id, 0);
  const times = toNum(ctx.data?.times, 0);
  const row = rows.find((r) => toNum(r.i2d) === id);
  if (!row) return fail(ctx.proto, 23582, "exchange item not found", { activity_id: actId, id });
  if (times <= 0) return fail(ctx.proto, 23582, "invalid times", { activity_id: actId, id });

  const needOpenDay = row.b2u3y_cond && typeof row.b2u3y_cond === "object"
    ? toNum(row.b2u3y_cond.o2p3en_day, 0)
    : 0;
  if (needOpenDay > 0 && playerOpenDay(ctx.player, nowMs(ctx)) < needOpenDay) {
    return fail(ctx.proto, 23582, "open day condition not met", { activity_id: actId, id });
  }

  const limit = toNum(row.limited_times, 0);
  const used = toNum(st.times[String(id)], 0);
  if (limit > 0 && used + times > limit) {
    return fail(ctx.proto, 23582, "exchange limit reached", { activity_id: actId, id });
  }
  if (limit <= 0 && times > 10000) {
    return fail(ctx.proto, 23582, "invalid times", { activity_id: actId, id });
  }
  const scaledCost = scaleItems(parseAwardsAny(row.cost_item), times);
  const scaledGain = scaleItems(parseAwardsAny(row.exchange_item), times);
  if (!scaledCost || !scaledGain) {
    return fail(ctx.proto, 23582, "quantity overflow", { activity_id: actId, id });
  }
  const cost = mergeAwards(scaledCost);
  const gain = mergeAwards(scaledGain);
  if (cost.length > 0 && !spendItems(ctx, cost)) {
    return fail(ctx.proto, 23582, "insufficient items", { activity_id: actId, id });
  }
  st.times[String(id)] = used + times;
  grantItems(ctx, gain);
  savePlayer(ctx);
  return ok(ctx.proto, 23582, { activity_id: actId, id });
}

// ---------------------------------------------------------------------------
// 14. Limit Gift (23583, 23584) — a4c5tivity_gift_cfg[2] (type 6 daily limit gifts)
// ---------------------------------------------------------------------------

function getLimitGiftState(ctx, actIdInput) {
  const actId = toNum(actIdInput, 10011160);
  const cfg = readConfig(ctx.config, "a4c5tivity_gift_cfg");
  const sheet = cfg?.[2] && typeof cfg[2] === "object" ? Object.entries(cfg[2]) : [];
  const candidates = sheet
    .map(([k, r]) => ({ keyId: toNum(k, 0), r }))
    .filter(({ keyId, r }) => r && keyId > 0 && keyId <= 32767 && toNum(r.g2i3ft_type) === 6)
    .slice(0, 6);
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.limitGift[key] || typeof b.limitGift[key] !== "object" || Array.isArray(b.limitGift[key])) {
    b.limitGift[key] = { day: today, bought: {} };
    dirty = true;
  }
  const st = b.limitGift[key];
  if (st.day !== today) {
    st.day = today;
    st.bought = {};
    dirty = true;
  }
  ensureObj(st, "bought");
  if (dirty) savePlayer(ctx);
  const purchased = getPurchasedMap(ctx.player);
  const list = candidates.map(({ keyId, r }, idx) => {
    const giftId = toNum(r.g2i3ft_id ?? r.i2d ?? keyId, idx + 1);
    const chargeId = toNum(r.c2h3arge_id, 0);
    const limit = Math.max(1, toNum(r.l2i3mit_num, 1));
    const localCount = toNum(st.bought[String(giftId)], 0);
    const chargeCount = chargeId > 0 ? toNum(purchased[String(chargeId)], 0) : 0;
    const count = chargeId > 0 ? Math.max(localCount, chargeCount) : localCount;
    const goods = parseAwardsAny(r.a2w3ard);
    return {
      gift_id: clampInt(giftId, -32768, 32767),
      limit,
      charge_id: chargeId,
      show_price: toNum(r.s2e3ll_price, 0),
      icon: toNum(r.g2i3ft_icon, 1001),
      name: String(r.g2i3ft_name || `礼包${giftId}`),
      goods: toBaseNumList(goods),
      count: clampInt(count, 0, 127),
      rawGoods: goods,
    };
  });
  return { actId, st, list };
}

function handle23583(ctx) {
  const { actId, list } = getLimitGiftState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23583, {
    activity_id: actId,
    list: list.map(({ rawGoods, ...rest }) => rest),
  });
}

function handle23584(ctx) {
  const { actId, st, list } = getLimitGiftState(ctx, ctx.data?.activity_id);
  const giftId = toNum(ctx.data?.gift_id, 0);
  const gift = list.find((g) => g.gift_id === giftId);
  if (!gift) return fail(ctx.proto, 23584, "gift not found", { activity_id: actId, gift_id: giftId });
  if (gift.charge_id > 0) return fail(ctx.proto, 23584, "requires recharge", { activity_id: actId, gift_id: giftId });
  if (gift.show_price > 0) return fail(ctx.proto, 23584, "requires payment", { activity_id: actId, gift_id: giftId });
  if (gift.count >= gift.limit) return fail(ctx.proto, 23584, "limit reached", { activity_id: actId, gift_id: giftId });

  st.bought[String(giftId)] = gift.count + 1;
  grantItems(ctx, gift.rawGoods);
  savePlayer(ctx);
  return ok(ctx.proto, 23584, { activity_id: actId, gift_id: giftId });
}

// ---------------------------------------------------------------------------
// 15. Multi-Grade Battle Passes (23590-23591 & 23595-23597) — partial (fallback tiers)
// ---------------------------------------------------------------------------

function buildMultiGradeTiers() {
  const out = [];
  for (let i = 1; i <= 10; i++) {
    out.push({
      gift_id: i,
      gift_lev: i * 10,
      awardsByGrade: {
        0: [{ id: 2, num: 20000 * i }],
        1: [{ id: DIAMOND_ID, num: 100 * i }, { id: 20210100, num: 1 }],
        2: [{ id: DIAMOND_ID, num: 200 * i }, { id: 20210100, num: 2 }],
      },
    });
  }
  return out;
}

const MULTI_GRADE_TIERS = buildMultiGradeTiers();

function getMultiOrderState(ctx, bucketKey, actIdInput, defaultActId, chargeIds) {
  const actId = toNum(actIdInput, defaultActId);
  const b = stateBucket(ctx.player);
  const st = ensureObj(b[bucketKey], String(actId), () => ({
    lev: 0,
    exp: 0,
    grades: { 0: 1, 1: 0, 2: 0 },
    claimed: {},
  }));
  ensureObj(st, "grades", () => ({ 0: 1, 1: 0, 2: 0 }));
  st.grades[0] = 1;
  const purchased = getPurchasedMap(ctx.player);
  let dirty = false;
  for (const g of [1, 2]) {
    const cid = toNum(chargeIds[g - 1], 0);
    if (cid > 0 && !st.grades[g] && purchased[String(cid)]) {
      st.grades[g] = 1;
      dirty = true;
    }
  }
  if (dirty) savePlayer(ctx);
  ensureObj(st, "claimed");

  const gradeList = [0, 1, 2].map((g) => ({
    grade: g,
    charge_id: g === 0 ? 0 : toNum(chargeIds[g - 1], 0),
    buy_state: st.grades[g] ? 1 : 0,
  }));
  const list = MULTI_GRADE_TIERS.map((tier) => ({
    gift_id: tier.gift_id,
    grade_info: [0, 1, 2].map((g) => {
      const key = `${tier.gift_id}:${g}`;
      let statue = 0;
      if (st.claimed[key]) statue = 2;
      else if (st.grades[g] && st.lev >= tier.gift_lev) statue = 1;
      return {
        grade: g,
        gift_lev: tier.gift_lev,
        award: toBaseNumList(tier.awardsByGrade[g]),
        statue,
      };
    }),
  }));
  return { actId, st, gradeList, list };
}

function claimMultiOrder(ctx, replyId, bucketKey, defaultActId, chargeIds) {
  const { actId, st } = getMultiOrderState(ctx, bucketKey, ctx.data?.activity_id, defaultActId, chargeIds);
  const reqs = Array.isArray(ctx.data?.grade_rewards) ? ctx.data.grade_rewards : [];
  const done = [];
  const awards = [];
  for (const req of reqs) {
    const grade = toNum(req?.grade, -1);
    const giftId = toNum(req?.gift_id, 0);
    const tier = MULTI_GRADE_TIERS.find((t) => t.gift_id === giftId);
    if (!tier || (grade !== 0 && grade !== 1 && grade !== 2)) continue;
    const key = `${giftId}:${grade}`;
    if (st.claimed[key] || !st.grades[grade] || st.lev < tier.gift_lev) continue;
    st.claimed[key] = 1;
    done.push({ grade, gift_id: giftId });
    awards.push(...tier.awardsByGrade[grade]);
  }
  if (done.length === 0) {
    return fail(ctx.proto, replyId, "no claimable rewards", { activity_id: actId, grade_rewards: [] });
  }
  grantItems(ctx, mergeAwards(awards));
  savePlayer(ctx);
  return ok(ctx.proto, replyId, { activity_id: actId, grade_rewards: done });
}

function multiTaskTokenCfg(ctx, actId) {
  const cfg = readConfig(ctx.config, "yy_multi_task_token_cfg");
  const s4 = cfg?.[4] && typeof cfg[4] === "object" ? cfg[4] : {};
  const row = s4[String(actId)] || Object.values(s4)[0] || { c2o3st: 100, b2u3y_exp: 1 };
  return {
    cost: Math.max(1, toNum(row?.c2o3st, 100)),
    buyExp: Math.max(1, toNum(row?.b2u3y_exp, 1)),
    chargeIds: [106401, 106402],
  };
}

function handle23590(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011350);
  const { chargeIds } = multiTaskTokenCfg(ctx, actId);
  const { st, gradeList, list } = getMultiOrderState(ctx, "multiTaskOrder", actId, 10011350, chargeIds);
  const stage = MULTI_GRADE_TIERS.filter((t) => st.lev >= t.gift_lev).length;
  return fillReply(ctx.proto, 23590, { activity_id: actId, lev: st.lev, exp: st.exp, stage, grade_list: gradeList, list, lev_data: [] });
}

function handle23591(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011350);
  const { chargeIds } = multiTaskTokenCfg(ctx, actId);
  return claimMultiOrder(ctx, 23591, "multiTaskOrder", 10011350, chargeIds);
}

function heroTokenNewCharges(ctx, actId) {
  const cfg = readConfig(ctx.config, "yy_hero_token_new_cfg");
  const { rows } = actRowsByKey(cfg, 3, "a2c3tivity_id", actId, 10011180);
  const c1 = toNum(rows[0]?.c2h3arge, 106301);
  const c2 = toNum(rows[1]?.c2h3arge, 106501);
  const cost = Math.max(1, toNum(rows[0]?.c2o3st, 100));
  const buyExp = Math.max(1, toNum(rows[0]?.b2u3y_exp, 10));
  return { chargeIds: [c1, c2], cost, buyExp };
}

function handle23595(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011180);
  const { chargeIds } = heroTokenNewCharges(ctx, actId);
  const { st, gradeList, list } = getMultiOrderState(ctx, "multiHeroOrder", actId, 10011180, chargeIds);
  const stage = MULTI_GRADE_TIERS.filter((t) => st.lev >= t.gift_lev).length;
  return fillReply(ctx.proto, 23595, { activity_id: actId, lev: st.lev, exp: st.exp, stage, grade_list: gradeList, list, lev_data: [] });
}

function handle23596(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011180);
  const { chargeIds } = heroTokenNewCharges(ctx, actId);
  return claimMultiOrder(ctx, 23596, "multiHeroOrder", 10011180, chargeIds);
}

function handle23597(ctx) {
  const actId = toNum(ctx.data?.activity_id, 10011180);
  const { chargeIds, cost, buyExp } = heroTokenNewCharges(ctx, actId);
  const buyNum = toNum(ctx.data?.buy_num, 0);
  if (buyNum <= 0 || buyNum > 1000) {
    return fail(ctx.proto, 23597, "invalid buy_num", { activity_id: actId, buy_num: 0 });
  }
  if (!spendItems(ctx, [{ id: DIAMOND_ID, num: cost * buyNum }])) {
    return fail(ctx.proto, 23597, "not enough diamonds", { activity_id: actId, buy_num: 0 });
  }
  const { st } = getMultiOrderState(ctx, "multiHeroOrder", actId, 10011180, chargeIds);
  st.exp += buyExp * buyNum;
  st.lev = st.exp;
  savePlayer(ctx);
  return ok(ctx.proto, 23597, { activity_id: actId, buy_num: buyNum });
}

// ---------------------------------------------------------------------------
// Shared Lottery Gift Pack Helper (23604-05, 23613-14, 23624-25, 23634-35)
// ---------------------------------------------------------------------------

function makeLotteryGifts(costItemId) {
  // Note: client `xkfBuyLotteryGift` / `xkfBuyPryamidGift` / `xkfBuyLotteryCircleGift` /
  // `xkfBuyLotteryAutumnGift` route to request 23605/23614/23625/23635 only when `loss.length > 0`;
  // otherwise they invoke ChargeCtrl.bc1ftocharge(charge_id). Include a 0-cost diamond entry for
  // the free supply pack so the real client hits the free-claim protocol instead of charge_id=0.
  return [
    { gift_id: 1, limit: 1, charge_id: 0, icon: 1001, name: "免费补给包", loss: [{ id: DIAMOND_ID, num: 0 }], goods: [{ id: costItemId, num: 1 }], show_price: 0, reset_type: 1 },
    { gift_id: 2, limit: 5, charge_id: 0, icon: 1002, name: "星钻抽奖包", loss: [{ id: DIAMOND_ID, num: 300 }], goods: [{ id: costItemId, num: 1 }], show_price: 300, reset_type: 1 },
    { gift_id: 3, limit: 2, charge_id: 0, icon: 1003, name: "超值十连包", loss: [{ id: DIAMOND_ID, num: 2500 }], goods: [{ id: costItemId, num: 10 }], show_price: 2500, reset_type: 0 },
  ];
}

function replyLotteryGifts(ctx, replyId, actId, st, defs) {
  const today = todayKey(nowMs(ctx));
  let dirty = false;
  ensureObj(st, "giftBought");
  if (st.giftDay !== today) {
    st.giftDay = today;
    for (const d of defs) {
      if (d.reset_type === 1 && st.giftBought[String(d.gift_id)] !== undefined) {
        delete st.giftBought[String(d.gift_id)];
      }
    }
    dirty = true;
  }
  if (dirty) savePlayer(ctx);
  const list = defs.map((d) => ({
    gift_id: d.gift_id,
    limit: d.limit,
    charge_id: d.charge_id,
    icon: d.icon,
    name: d.name,
    loss: toBaseNumList(d.loss),
    goods: toBaseNumList(d.goods),
    count: toNum(st.giftBought[String(d.gift_id)], 0),
    show_price: d.show_price,
    is_buy: d.charge_id === 0 ? 1 : 0,
    reset_type: d.reset_type,
  }));
  return fillReply(ctx.proto, replyId, { activity_id: actId, list });
}

function buyLotteryGift(ctx, replyId, actId, st, defs) {
  const today = todayKey(nowMs(ctx));
  let dirty = false;
  ensureObj(st, "giftBought");
  if (st.giftDay !== today) {
    st.giftDay = today;
    for (const d of defs) {
      if (d.reset_type === 1 && st.giftBought[String(d.gift_id)] !== undefined) {
        delete st.giftBought[String(d.gift_id)];
      }
    }
    dirty = true;
  }
  if (dirty) savePlayer(ctx);
  const giftId = toNum(ctx.data?.gift_id, 0);
  const def = defs.find((d) => d.gift_id === giftId);
  if (!def) return fail(ctx.proto, replyId, "gift not found", { activity_id: actId, gift_id: giftId });
  if (def.charge_id > 0) return fail(ctx.proto, replyId, "requires recharge", { activity_id: actId, gift_id: giftId });
  const used = toNum(st.giftBought[String(giftId)], 0);
  if (used >= def.limit) return fail(ctx.proto, replyId, "limit reached", { activity_id: actId, gift_id: giftId });
  const cost = mergeAwards(def.loss);
  if (cost.length > 0 && !spendItems(ctx, cost)) {
    return fail(ctx.proto, replyId, "insufficient currency", { activity_id: actId, gift_id: giftId });
  }
  st.giftBought[String(giftId)] = used + 1;
  grantItems(ctx, def.goods);
  savePlayer(ctx);
  return ok(ctx.proto, replyId, { activity_id: actId, gift_id: giftId });
}

// ---------------------------------------------------------------------------
// 16. Without-Turn Finite Pool Lottery (23601..23605) — partial (fallback pool)
// ---------------------------------------------------------------------------

const WITHOUT_TURN_POOL = [
  { id: 1, localtion: 1, type: 1, max_count: 1, weight: 5, award: [{ id: 20210100, num: 10 }] },
  { id: 2, localtion: 2, type: 2, max_count: 3, weight: 15, award: [{ id: DIAMOND_ID, num: 300 }] },
  { id: 3, localtion: 3, type: 2, max_count: 5, weight: 20, award: [{ id: 20210100, num: 2 }] },
  { id: 4, localtion: 4, type: 3, max_count: 10, weight: 30, award: [{ id: 20110201, num: 50 }] },
  { id: 5, localtion: 5, type: 3, max_count: 10, weight: 30, award: [{ id: 2, num: 100000 }] },
];

const WITHOUT_TURN_OPTIONS = [
  { id: 1, optional: 1, max_count: 1, award: [{ id: 20210100, num: 10 }] },
  { id: 1, optional: 2, max_count: 1, award: [{ id: DIAMOND_ID, num: 1200 }] },
  { id: 1, optional: 3, max_count: 1, award: [{ id: 20110104, num: 10 }] },
];

function getWithoutTurnState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_without_turn_cfg");
  const row = getActRowById(cfg, 2, actIdInput);
  const actId = toNum(actIdInput, toNum(row?.a2c3t_id, 10011190));
  const dailyMax = Math.max(1, cfgConstVal(cfg, "daily_limit_count", 9999));
  const oneCost = parseSingleCost(row?.c2o3st, { id: 20210800, num: 1 });
  const tenCost = parseSingleCost(row?.m2a3ny_cost, { id: oneCost.id, num: oneCost.num * 10 });
  const oneRep = parseSingleCost(row?.r2e3place_cost, { id: 20300001, num: 10000 });
  const tenRep = parseSingleCost(row?.m2a3ny_replace_cost, { id: oneRep.id, num: oneRep.num * 10 });

  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.withoutTurn[key] || typeof b.withoutTurn[key] !== "object" || Array.isArray(b.withoutTurn[key])) {
    b.withoutTurn[key] = {
      day: today,
      times: 0,
      useNum: 0,
      optionals: { 1: 1 },
      poolCounts: {},
      optCounts: {},
      giftBought: {},
      giftDay: today,
    };
    dirty = true;
  }
  const st = b.withoutTurn[key];
  if (st.day !== today) {
    st.day = today;
    st.useNum = 0;
    dirty = true;
  }
  for (const k of ["optionals", "poolCounts", "optCounts"]) ensureObj(st, k);
  if (!st.optionals[1]) st.optionals[1] = 1;
  for (const p of WITHOUT_TURN_POOL) {
    if (st.poolCounts[String(p.id)] === undefined) st.poolCounts[String(p.id)] = p.max_count;
  }
  for (const o of WITHOUT_TURN_OPTIONS) {
    if (st.optCounts[`${o.id}:${o.optional}`] === undefined) st.optCounts[`${o.id}:${o.optional}`] = o.max_count;
  }
  if (dirty) savePlayer(ctx);
  return { actId, dailyMax, oneCost, tenCost, oneRep, tenRep, st };
}

function handle23601(ctx) {
  const { actId, dailyMax, st } = getWithoutTurnState(ctx, ctx.data?.activity_id);
  const selOpt = toNum(st.optionals[1], 1);
  const list = WITHOUT_TURN_POOL.map((p) => {
    const opt = p.id === 1 ? WITHOUT_TURN_OPTIONS.find((o) => o.optional === selOpt) : null;
    return {
      id: p.id,
      localtion: p.localtion,
      type: p.type,
      count: toNum(st.poolCounts[String(p.id)], 0),
      max_count: p.max_count,
      award: toBaseNumList(opt ? opt.award : p.award),
    };
  });
  return fillReply(ctx.proto, 23601, {
    activity_id: actId,
    times: clampInt(st.times, 0, 127),
    list,
    optionals: [{ id: 1, optional: selOpt }],
    option_list: WITHOUT_TURN_OPTIONS.map((o) => ({
      id: o.id,
      optional: o.optional,
      count: toNum(st.optCounts[`${o.id}:${o.optional}`], 0),
      max_count: o.max_count,
      award: toBaseNumList(o.award),
    })),
    max_num: dailyMax,
    use_num: st.useNum,
  });
}

function handle23602(ctx) {
  const { actId, st } = getWithoutTurnState(ctx, ctx.data?.activity_id);
  const id = toNum(ctx.data?.id, 1);
  const optional = toNum(ctx.data?.optional, 0);
  if (!WITHOUT_TURN_OPTIONS.some((o) => o.id === id && o.optional === optional)) {
    return fail(ctx.proto, 23602, "invalid optional", { activity_id: actId, id, optional });
  }
  st.optionals[id] = optional;
  savePlayer(ctx);
  return ok(ctx.proto, 23602, { activity_id: actId, id, optional });
}

function handle23603(ctx) {
  const { actId, dailyMax, oneCost, tenCost, oneRep, tenRep, st } = getWithoutTurnState(ctx, ctx.data?.activity_id);
  const count = toNum(ctx.data?.type, 1) >= 10 ? 10 : 1;
  const costType = toNum(ctx.data?.cost_type, 1) === 2 ? 2 : 1;
  if (st.useNum + count > dailyMax) {
    return fail(ctx.proto, 23603, "daily limit reached", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  const availableTotal = WITHOUT_TURN_POOL.reduce((sum, p) => sum + Math.max(0, toNum(st.poolCounts[String(p.id)], 0)), 0);
  if (availableTotal === 0) {
    return fail(ctx.proto, 23603, "pool exhausted", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  if (availableTotal < count) {
    return fail(ctx.proto, 23603, "not enough rewards left in pool", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  const isFree = count === 1 && st.useNum === 0;
  if (!isFree) {
    const cost = count === 10
      ? (costType === 2 ? tenRep : tenCost)
      : (costType === 2 ? oneRep : oneCost);
    if (!spendItems(ctx, [cost])) {
      return fail(ctx.proto, 23603, "insufficient cost item", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
    }
  }
  const selOpt = toNum(st.optionals[1], 1);
  const locations = [];
  const rawAwards = [];
  for (let i = 0; i < count; i++) {
    const poolNow = WITHOUT_TURN_POOL.filter((p) => toNum(st.poolCounts[String(p.id)], 0) > 0);
    if (poolNow.length === 0) break;
    const picked = weightedPick(poolNow);
    st.poolCounts[String(picked.id)] = Math.max(0, toNum(st.poolCounts[String(picked.id)], 0) - 1);
    locations.push({ localtion: picked.localtion });
    if (picked.id === 1) {
      const opt = WITHOUT_TURN_OPTIONS.find((o) => o.optional === selOpt) || WITHOUT_TURN_OPTIONS[0];
      const oKey = `${opt.id}:${opt.optional}`;
      st.optCounts[oKey] = Math.max(0, toNum(st.optCounts[oKey], 1) - 1);
      rawAwards.push(...opt.award);
    } else {
      rawAwards.push(...picked.award);
    }
    st.useNum += 1;
    st.times += 1;
  }
  const merged = mergeAwards(rawAwards);
  grantItems(ctx, merged);
  savePlayer(ctx);
  return ok(ctx.proto, 23603, { activity_id: actId, localtions: locations, use_num: st.useNum, award: toBaseNumList(merged) });
}

function handle23604(ctx) {
  const { actId, oneCost, st } = getWithoutTurnState(ctx, ctx.data?.activity_id);
  return replyLotteryGifts(ctx, 23604, actId, st, makeLotteryGifts(oneCost.id));
}

function handle23605(ctx) {
  const { actId, oneCost, st } = getWithoutTurnState(ctx, ctx.data?.activity_id);
  return buyLotteryGift(ctx, 23605, actId, st, makeLotteryGifts(oneCost.id));
}

// ---------------------------------------------------------------------------
// 17. Pyramid Lottery (23611..23614) — partial (yy_holiday_lottery_cfg[2,4])
// ---------------------------------------------------------------------------

const PYRAMID_POOL = [
  { id: 1, localtion: 1, type: 1, max_count: 1, weight: 5, award: [{ id: DIAMOND_ID, num: 1000 }] },
  { id: 2, localtion: 2, type: 2, max_count: 1, weight: 10, award: [{ id: 20210100, num: 5 }] },
  { id: 3, localtion: 3, type: 2, max_count: 1, weight: 15, award: [{ id: 20110104, num: 5 }] },
  { id: 4, localtion: 4, type: 3, max_count: 2, weight: 20, award: [{ id: 20110201, num: 40 }] },
  { id: 5, localtion: 5, type: 3, max_count: 2, weight: 25, award: [{ id: DIAMOND_ID, num: 200 }] },
  { id: 6, localtion: 6, type: 3, max_count: 3, weight: 25, award: [{ id: 2, num: 100000 }] },
];

function getPyramidState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_holiday_lottery_cfg");
  const row = getActRowById(cfg, 2, actIdInput);
  const actId = toNum(actIdInput, toNum(row?.a2c3t_id, 10021200));
  const costItemId = toNum(row?.c2o3st, 20211040);
  const ladder = cfg?.[4] && typeof cfg[4] === "object" ? Object.values(cfg[4]) : [];
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.pyramid[key] || typeof b.pyramid[key] !== "object" || Array.isArray(b.pyramid[key])) {
    b.pyramid[key] = {
      day: today,
      times: 0,
      useNum: 0,
      poolCounts: {},
      giftBought: {},
      giftDay: today,
    };
    dirty = true;
  }
  const st = b.pyramid[key];
  if (st.day !== today) {
    st.day = today;
    st.useNum = 0;
    dirty = true;
  }
  ensureObj(st, "poolCounts");
  for (const p of PYRAMID_POOL) {
    if (st.poolCounts[String(p.id)] === undefined) st.poolCounts[String(p.id)] = p.max_count;
  }
  if (dirty) savePlayer(ctx);
  const hit = ladder.find((r) => r && st.times >= toNum(r.times_s) && st.times <= toNum(r.times_e));
  const nextCostNum = hit ? toNum(hit.n2u3m, 0) : (st.times === 0 ? 0 : 1);
  return { actId, costItemId, nextCostNum, st };
}

function handle23611(ctx) {
  const { actId, st } = getPyramidState(ctx, ctx.data?.activity_id);
  const list = PYRAMID_POOL.map((p) => ({
    id: p.id,
    localtion: p.localtion,
    type: p.type,
    count: toNum(st.poolCounts[String(p.id)], 0),
    max_count: p.max_count,
    award: toBaseNumList(p.award),
  }));
  return fillReply(ctx.proto, 23611, {
    activity_id: actId,
    times: clampInt(st.times, 0, 255),
    max_num: 100,
    use_num: st.useNum,
    list,
  });
}

function handle23612(ctx) {
  if (ctx.data?.activity_id !== undefined && toNum(ctx.data.activity_id, 0) <= 0) {
    return fail(ctx.proto, 23612, "invalid activity_id", { activity_id: toNum(ctx.data.activity_id, 0), localtions: [], use_num: 0, award: [] });
  }
  const { actId, costItemId, nextCostNum, st } = getPyramidState(ctx, ctx.data?.activity_id);
  const available = PYRAMID_POOL.filter((p) => toNum(st.poolCounts[String(p.id)], 0) > 0);
  if (available.length === 0) {
    return fail(ctx.proto, 23612, "pool exhausted", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  if (nextCostNum > 0 && !spendItems(ctx, [{ id: costItemId, num: nextCostNum }])) {
    return fail(ctx.proto, 23612, "insufficient cost item", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  const picked = weightedPick(available);
  st.poolCounts[String(picked.id)] = Math.max(0, toNum(st.poolCounts[String(picked.id)], 0) - 1);
  st.times += 1;
  st.useNum += 1;
  grantItems(ctx, picked.award);
  savePlayer(ctx);
  return ok(ctx.proto, 23612, {
    activity_id: actId,
    localtions: [{ localtion: picked.localtion }],
    use_num: st.useNum,
    award: toBaseNumList(picked.award),
  });
}

function handle23613(ctx) {
  const { actId, costItemId, st } = getPyramidState(ctx, ctx.data?.activity_id);
  return replyLotteryGifts(ctx, 23613, actId, st, makeLotteryGifts(costItemId));
}

function handle23614(ctx) {
  const { actId, costItemId, st } = getPyramidState(ctx, ctx.data?.activity_id);
  return buyLotteryGift(ctx, 23614, actId, st, makeLotteryGifts(costItemId));
}

// ---------------------------------------------------------------------------
// 18. Repeat / Circle Lottery (23621..23625) — partial (yy_repeat_lottery_cfg[2])
// ---------------------------------------------------------------------------

const CIRCLE_POOL = [
  { id: 1, localtion: 1, type: 1, weight: 4, award: [{ id: 20210100, num: 8 }] },
  { id: 2, localtion: 2, type: 2, weight: 16, award: [{ id: DIAMOND_ID, num: 250 }] },
  { id: 3, localtion: 3, type: 2, weight: 20, award: [{ id: 20210100, num: 2 }] },
  { id: 4, localtion: 4, type: 3, weight: 30, award: [{ id: 20110201, num: 30 }] },
  { id: 5, localtion: 5, type: 3, weight: 30, award: [{ id: 2, num: 80000 }] },
];

const CIRCLE_OPTIONS = [
  { id: 1, optional: 1, award: [{ id: 20210100, num: 8 }] },
  { id: 1, optional: 2, award: [{ id: DIAMOND_ID, num: 1000 }] },
];

const CIRCLE_MUST_LUCK = 50;
const CIRCLE_MAX_NUM = 9999;

function getRepeatLotteryState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_repeat_lottery_cfg");
  const row = getActRowById(cfg, 2, actIdInput);
  const actId = toNum(actIdInput, 10011210);
  const oneCost = parseSingleCost(row?.c2o3st, { id: 20211010, num: 1 });
  const oneRep = parseSingleCost(row?.r2e3place_cost, { id: 20300101, num: 10000 });
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.repeatLottery[key] || typeof b.repeatLottery[key] !== "object" || Array.isArray(b.repeatLottery[key])) {
    b.repeatLottery[key] = {
      day: today,
      luck: 0,
      times: 0,
      useNum: 0,
      optionals: { 1: 1 },
      giftBought: {},
      giftDay: today,
    };
    dirty = true;
  }
  const st = b.repeatLottery[key];
  if (st.day !== today) {
    st.day = today;
    st.useNum = 0;
    dirty = true;
  }
  ensureObj(st, "optionals");
  if (!st.optionals[1]) st.optionals[1] = 1;
  if (dirty) savePlayer(ctx);
  return { actId, oneCost, oneRep, st };
}

function handle23621(ctx) {
  const { actId, st } = getRepeatLotteryState(ctx, ctx.data?.activity_id);
  const selOpt = toNum(st.optionals[1], 1);
  return fillReply(ctx.proto, 23621, {
    activity_id: actId,
    luck: clampInt(st.luck, 0, 65535),
    must_luck: CIRCLE_MUST_LUCK,
    times: clampInt(st.times, 0, 255),
    list: CIRCLE_POOL.map((p) => ({
      id: p.id,
      localtion: p.localtion,
      type: p.type,
      award: toBaseNumList(p.id === 1 ? (CIRCLE_OPTIONS.find((o) => o.optional === selOpt)?.award || p.award) : p.award),
    })),
    optionals: [{ id: 1, optional: selOpt }],
    option_list: CIRCLE_OPTIONS.map((o) => ({ id: o.id, optional: o.optional, award: toBaseNumList(o.award) })),
    max_num: CIRCLE_MAX_NUM,
    use_num: st.useNum,
  });
}

function handle23622(ctx) {
  const { actId, st } = getRepeatLotteryState(ctx, ctx.data?.activity_id);
  const id = toNum(ctx.data?.id, 1);
  const optional = toNum(ctx.data?.optional, 0);
  if (!CIRCLE_OPTIONS.some((o) => o.id === id && o.optional === optional)) {
    return fail(ctx.proto, 23622, "invalid optional", { activity_id: actId, id, optional });
  }
  st.optionals[id] = optional;
  savePlayer(ctx);
  return ok(ctx.proto, 23622, { activity_id: actId, id, optional });
}

function handle23623(ctx) {
  if (ctx.data?.activity_id !== undefined && toNum(ctx.data.activity_id, 0) <= 0) {
    return fail(ctx.proto, 23623, "invalid activity_id", { activity_id: toNum(ctx.data.activity_id, 0), localtions: [], use_num: 0, award: [] });
  }
  const { actId, oneCost, oneRep, st } = getRepeatLotteryState(ctx, ctx.data?.activity_id);
  const count = toNum(ctx.data?.type, 1) >= 10 ? 10 : 1;
  const costType = toNum(ctx.data?.cost_type, 1) === 2 ? 2 : 1;
  if (st.useNum + count > CIRCLE_MAX_NUM) {
    return fail(ctx.proto, 23623, "daily limit reached", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
  }
  const isFree = count === 1 && st.useNum === 0;
  if (!isFree) {
    const base = costType === 2 ? oneRep : oneCost;
    if (!spendItems(ctx, [{ id: base.id, num: base.num * count }])) {
      return fail(ctx.proto, 23623, "insufficient cost item", { activity_id: actId, localtions: [], use_num: st.useNum, award: [] });
    }
  }
  const selOpt = toNum(st.optionals[1], 1);
  const locations = [];
  const rawAwards = [];
  for (let i = 0; i < count; i++) {
    const forceCore = st.luck + 1 >= CIRCLE_MUST_LUCK;
    const picked = forceCore ? CIRCLE_POOL[0] : weightedPick(CIRCLE_POOL);
    if (picked.id === 1) {
      st.luck = 0;
      const opt = CIRCLE_OPTIONS.find((o) => o.optional === selOpt) || CIRCLE_OPTIONS[0];
      rawAwards.push(...opt.award);
    } else {
      st.luck += 1;
      rawAwards.push(...picked.award);
    }
    locations.push({ localtion: picked.localtion });
    st.times += 1;
    st.useNum += 1;
  }
  const merged = mergeAwards(rawAwards);
  grantItems(ctx, merged);
  savePlayer(ctx);
  return ok(ctx.proto, 23623, { activity_id: actId, localtions: locations, use_num: st.useNum, award: toBaseNumList(merged) });
}

function handle23624(ctx) {
  const { actId, oneCost, st } = getRepeatLotteryState(ctx, ctx.data?.activity_id);
  return replyLotteryGifts(ctx, 23624, actId, st, makeLotteryGifts(oneCost.id));
}

function handle23625(ctx) {
  const { actId, oneCost, st } = getRepeatLotteryState(ctx, ctx.data?.activity_id);
  return buyLotteryGift(ctx, 23625, actId, st, makeLotteryGifts(oneCost.id));
}

// ---------------------------------------------------------------------------
// 19. Star-Turn / Autumn Lottery (23631..23636) — partial (yy_star_turn_cfg[2])
// ---------------------------------------------------------------------------

const STAR_TURN_POOL = [
  { id: 1, localtion: 1, type: 1, weight: 4, award: [{ id: 20210100, num: 12 }] },
  { id: 2, localtion: 2, type: 2, weight: 16, award: [{ id: DIAMOND_ID, num: 300 }] },
  { id: 3, localtion: 3, type: 2, weight: 20, award: [{ id: 20210100, num: 2 }] },
  { id: 4, localtion: 4, type: 3, weight: 30, award: [{ id: 20110201, num: 40 }] },
  { id: 5, localtion: 5, type: 3, weight: 30, award: [{ id: 2, num: 100000 }] },
];

const STAR_TURN_OPTIONS = [
  { id: 1, optional: 1, max_count: 5, award: [{ id: 20210100, num: 12 }] },
  { id: 1, optional: 2, max_count: 5, award: [{ id: DIAMOND_ID, num: 1500 }] },
];

// Note: client checks `2 === schedule.status` for claimable, `1` incomplete, `3` claimed.
const STAR_TURN_SCHEDULE = [
  { num: 10, award: [{ id: DIAMOND_ID, num: 200 }] },
  { num: 30, award: [{ id: 20210100, num: 5 }] },
  { num: 60, award: [{ id: DIAMOND_ID, num: 500 }] },
  { num: 100, award: [{ id: 20210100, num: 10 }] },
];

const STAR_TURN_MUST_LUCK = 50;
const STAR_TURN_MAX_NUM = 9999;

function getStarTurnState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_star_turn_cfg");
  const row = getActRowById(cfg, 2, actIdInput);
  const actId = toNum(actIdInput, toNum(row?.a2c3t_id, 10011220));
  const oneCost = parseSingleCost(row?.c2o3st, { id: 20211030, num: 1 });
  const tenCost = parseSingleCost(row?.m2a3ny_cost, { id: oneCost.id, num: oneCost.num * 10 });
  const oneRep = parseSingleCost(row?.r2e3place_cost, { id: 20300201, num: 10000 });
  const tenRep = parseSingleCost(row?.m2a3ny_replace_cost, { id: oneRep.id, num: oneRep.num * 10 });
  const today = todayKey(nowMs(ctx));
  const b = stateBucket(ctx.player);
  const key = String(actId);
  let dirty = false;
  if (!b.starTurn[key] || typeof b.starTurn[key] !== "object" || Array.isArray(b.starTurn[key])) {
    b.starTurn[key] = {
      day: today,
      luck: 0,
      useNum: 0,
      totalNum: 0,
      optionals: { 1: 1 },
      optCounts: {},
      scheduleClaimed: {},
      giftBought: {},
      giftDay: today,
    };
    dirty = true;
  }
  const st = b.starTurn[key];
  if (st.day !== today) {
    st.day = today;
    st.useNum = 0;
    dirty = true;
  }
  for (const k of ["optionals", "optCounts", "scheduleClaimed"]) ensureObj(st, k);
  if (!st.optionals[1]) st.optionals[1] = 1;
  for (const o of STAR_TURN_OPTIONS) {
    const oKey = `${o.id}:${o.optional}`;
    if (st.optCounts[oKey] === undefined) st.optCounts[oKey] = o.max_count;
  }
  if (dirty) savePlayer(ctx);
  return { actId, oneCost, tenCost, oneRep, tenRep, st };
}

function buildSchedule(st) {
  return STAR_TURN_SCHEDULE.map((s) => ({
    num: s.num,
    status: st.scheduleClaimed[String(s.num)] ? 3 : st.totalNum >= s.num ? 2 : 1,
    award: toBaseNumList(s.award),
    rawAward: s.award,
  }));
}

function handle23631(ctx) {
  const { actId, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  const selOpt = toNum(st.optionals[1], 1);
  return fillReply(ctx.proto, 23631, {
    activity_id: actId,
    luck: clampInt(st.luck, 0, 65535),
    must_luck: STAR_TURN_MUST_LUCK,
    list: STAR_TURN_POOL.map((p) => ({
      id: p.id,
      localtion: p.localtion,
      type: p.type,
      award: toBaseNumList(p.id === 1 ? (STAR_TURN_OPTIONS.find((o) => o.optional === selOpt)?.award || p.award) : p.award),
    })),
    optionals: [{ id: 1, optional: selOpt }],
    option_list: STAR_TURN_OPTIONS.map((o) => ({
      id: o.id,
      optional: o.optional,
      count: toNum(st.optCounts[`${o.id}:${o.optional}`], 0),
      max_count: o.max_count,
      award: toBaseNumList(o.award),
    })),
    schedule: buildSchedule(st).map(({ rawAward, ...rest }) => rest),
    max_num: STAR_TURN_MAX_NUM,
    use_num: st.useNum,
    total_num: st.totalNum,
  });
}

function handle23632(ctx) {
  const { actId, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  const id = toNum(ctx.data?.id, 1);
  const optional = toNum(ctx.data?.optional, 0);
  if (!STAR_TURN_OPTIONS.some((o) => o.id === id && o.optional === optional)) {
    return fail(ctx.proto, 23632, "invalid optional", { activity_id: actId, id, optional });
  }
  st.optionals[id] = optional;
  savePlayer(ctx);
  return ok(ctx.proto, 23632, { activity_id: actId, id, optional });
}

function handle23633(ctx) {
  const { actId, oneCost, tenCost, oneRep, tenRep, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  const count = toNum(ctx.data?.type, 1) >= 10 ? 10 : 1;
  const costType = toNum(ctx.data?.cost_type, 1) === 2 ? 2 : 1;
  if (st.useNum + count > STAR_TURN_MAX_NUM) {
    return fail(ctx.proto, 23633, "daily limit reached", { activity_id: actId, localtions: [], use_num: st.useNum, award: [], total_num: st.totalNum });
  }
  const isFree = count === 1 && st.useNum === 0;
  if (!isFree) {
    const cost = count === 10
      ? (costType === 2 ? tenRep : tenCost)
      : (costType === 2 ? oneRep : oneCost);
    if (!spendItems(ctx, [cost])) {
      return fail(ctx.proto, 23633, "insufficient cost item", { activity_id: actId, localtions: [], use_num: st.useNum, award: [], total_num: st.totalNum });
    }
  }
  const selOpt = toNum(st.optionals[1], 1);
  const locations = [];
  const rawAwards = [];
  for (let i = 0; i < count; i++) {
    const forceCore = st.luck + 1 >= STAR_TURN_MUST_LUCK;
    const picked = forceCore ? STAR_TURN_POOL[0] : weightedPick(STAR_TURN_POOL);
    if (picked.id === 1) {
      st.luck = 0;
      const preferred = STAR_TURN_OPTIONS.find((o) => o.optional === selOpt);
      const opt = (preferred && toNum(st.optCounts[`${preferred.id}:${preferred.optional}`], 0) > 0)
        ? preferred
        : STAR_TURN_OPTIONS.find((o) => toNum(st.optCounts[`${o.id}:${o.optional}`], 0) > 0) || preferred || STAR_TURN_OPTIONS[0];
      const oKey = `${opt.id}:${opt.optional}`;
      st.optCounts[oKey] = Math.max(0, toNum(st.optCounts[oKey], 1) - 1);
      rawAwards.push(...opt.award);
    } else {
      st.luck += 1;
      rawAwards.push(...picked.award);
    }
    locations.push({ localtion: picked.localtion });
    st.useNum += 1;
    st.totalNum += 1;
  }
  const merged = mergeAwards(rawAwards);
  grantItems(ctx, merged);
  savePlayer(ctx);
  return ok(ctx.proto, 23633, {
    activity_id: actId,
    localtions: locations,
    use_num: st.useNum,
    award: toBaseNumList(merged),
    total_num: st.totalNum,
  });
}

function handle23634(ctx) {
  const { actId, oneCost, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  return replyLotteryGifts(ctx, 23634, actId, st, makeLotteryGifts(oneCost.id));
}

function handle23635(ctx) {
  const { actId, oneCost, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  return buyLotteryGift(ctx, 23635, actId, st, makeLotteryGifts(oneCost.id));
}

function handle23636(ctx) {
  const { actId, st } = getStarTurnState(ctx, ctx.data?.activity_id);
  const schedule = buildSchedule(st);
  const claimable = schedule.filter((s) => s.status === 2);
  if (claimable.length === 0) {
    return fail(ctx.proto, 23636, "no schedule rewards", {
      activity_id: actId,
      schedule: schedule.map(({ rawAward, ...rest }) => rest),
    });
  }
  const awards = [];
  for (const s of claimable) {
    st.scheduleClaimed[String(s.num)] = 1;
    awards.push(...s.rawAward);
  }
  grantItems(ctx, mergeAwards(awards));
  savePlayer(ctx);
  return ok(ctx.proto, 23636, {
    activity_id: actId,
    schedule: buildSchedule(st).map(({ rawAward, ...rest }) => rest),
  });
}

// ---------------------------------------------------------------------------
// 20. Small Purchase / Direct Buy (23640, 23641) — partial (yy_direct_buy_cfg[1])
// ---------------------------------------------------------------------------

function getSmallPurchaseState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_direct_buy_cfg");
  const { actId, rows } = actRowsByKey(cfg, 1, "a2c3tivity_id", actIdInput, 10011230);
  const b = stateBucket(ctx.player);
  const st = ensureObj(b.smallPurchase, String(actId), () => ({ claimed: {} }));
  ensureObj(st, "claimed");
  const purchased = getPurchasedMap(ctx.player);
  const list = rows
    .slice()
    .sort((a, z) => toNum(a.i2d) - toNum(z.i2d))
    .slice(0, 14)
    .map((r, idx) => {
      const giftId = toNum(r.i2d, idx + 1);
      const isFree = idx === 0;
      const chargeId = isFree ? 0 : 264100 + giftId;
      const boughtPaid = !isFree && toNum(purchased[String(chargeId)], 0) > 0;
      const status = st.claimed[String(giftId)] || boughtPaid ? 2 : isFree ? 1 : 0;
      const gain = isFree ? [{ id: DIAMOND_ID, num: 60 }] : [{ id: DIAMOND_ID, num: 120 * Math.min(giftId, 10) }];
      // Client `xkcsmallpurchaseitem.ts`: `type === 1` renders paid price/VIP tag, `type === 2` is free.
      return {
        gift_id: giftId,
        type: isFree ? 2 : 1,
        charge_id: chargeId,
        status,
        gain: toBaseNumList(gain),
        rawGain: gain,
      };
    });
  return { actId, st, list };
}

function handle23640(ctx) {
  const { actId, list } = getSmallPurchaseState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23640, {
    activity_id: actId,
    list: list.map(({ rawGain, ...rest }) => rest),
  });
}

function handle23641(ctx) {
  const { actId, st, list } = getSmallPurchaseState(ctx, ctx.data?.activity_id);
  const giftId = toNum(ctx.data?.gift_id, 0);
  const row = list.find((g) => g.gift_id === giftId);
  if (!row) return fail(ctx.proto, 23641, "gift not found", { activity_id: actId, gift_id: giftId });
  if (row.charge_id > 0) return fail(ctx.proto, 23641, "requires recharge", { activity_id: actId, gift_id: giftId });
  if (row.status === 2) return fail(ctx.proto, 23641, "already claimed", { activity_id: actId, gift_id: giftId });

  st.claimed[String(giftId)] = 1;
  grantItems(ctx, row.rawGain);
  savePlayer(ctx);
  return ok(ctx.proto, 23641, { activity_id: actId, gift_id: giftId });
}

// ---------------------------------------------------------------------------
// 21. Badge Activity (23642..23644) — yy_christmas_recharge_cfg[1,2,3]
// ---------------------------------------------------------------------------

function getBadgeState(ctx, actIdInput) {
  const cfg = readConfig(ctx.config, "yy_christmas_recharge_cfg");
  const { actId, rows: taskRows } = actRowsByKey(cfg, 2, "a2c3t_id", actIdInput, 10011240);
  const { rows: progRows } = actRowsByKey(cfg, 3, "a2c3t_id", actId, 10011240);
  const maxBuyTimes = Math.max(1, cfgConstVal(cfg, "max_buy_times", 4));
  const unitCost = Math.max(1, cfgConstVal(cfg, "cost", 5000));
  const maxScore = Math.max(1, cfgConstVal(cfg, "max_score", 12));

  const b = stateBucket(ctx.player);
  const st = ensureObj(b.badgeActivity, String(actId), () => ({
    progress: 0,
    buyCount: 0,
    taskProgress: {},
    claimedTasks: {},
    claimedProgress: {},
  }));
  for (const k of ["taskProgress", "claimedTasks", "claimedProgress"]) ensureObj(st, k);

  const chargeGold = toNum(ctx.player?.state?.core?.chargeGold, 0);
  const taskList = taskRows
    .slice()
    .sort((a, z) => toNum(a.t2a3sk_id) - toNum(z.t2a3sk_id))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const storedVal = toNum(st.taskProgress[String(id)], 0);
      const value = toNum(r.t2y3pe, 0) === 3 ? Math.max(storedVal, chargeGold) : storedVal;
      const targetVal = parseTaskTargetFromDesc(r.d2e3sc, 1);
      const status = st.claimedTasks[String(id)] ? 2 : value >= targetVal ? 1 : 0;
      return { id, value, target_value: targetVal, status, cfg: r };
    });

  const progressList = progRows
    .slice()
    .sort((a, z) => toNum(a.v2a3l) - toNum(z.v2a3l))
    .map((r) => {
      const id = toNum(r.t2a3sk_id);
      const targetVal = toNum(r.v2a3l, 1);
      const status = st.claimedProgress[String(id)] ? 2 : st.progress >= targetVal ? 1 : 0;
      return { id, target_value: targetVal, status, cfg: r };
    });

  return { actId, maxBuyTimes, unitCost, maxScore, st, taskList, progressList };
}

function handle23642(ctx) {
  const { actId, st, taskList, progressList } = getBadgeState(ctx, ctx.data?.activity_id);
  return fillReply(ctx.proto, 23642, {
    activity_id: actId,
    task_list: taskList.map(({ id, value, target_value, status }) => ({ id, value, target_value, status })),
    progress_list: progressList.map(({ id, target_value, status }) => ({ id, target_value, status })),
    progress: st.progress,
    max_count: st.buyCount,
  });
}

function handle23643(ctx) {
  const { actId, maxScore, st, taskList, progressList } = getBadgeState(ctx, ctx.data?.activity_id);
  const sign = toNum(ctx.data?.sign, 1);
  const id = toNum(ctx.data?.id, 0);

  if (sign === 2) {
    let claimable;
    if (id > 0) {
      const target = progressList.find((p) => p.id === id);
      if (!target) return fail(ctx.proto, 23643, "progress reward not found", { activity_id: actId, id });
      if (target.status === 2) return fail(ctx.proto, 23643, "already claimed", { activity_id: actId, id });
      if (target.status !== 1) return fail(ctx.proto, 23643, "progress not reached", { activity_id: actId, id });
      claimable = [target];
    } else {
      claimable = progressList.filter((p) => p.status === 1);
    }
    if (claimable.length === 0) {
      return fail(ctx.proto, 23643, "no progress rewards", { activity_id: actId, id });
    }
    const awards = [];
    for (const p of claimable) {
      st.claimedProgress[String(p.id)] = 1;
      awards.push(...parseAwardsAny(p.cfg.g2a3in));
    }
    grantItems(ctx, mergeAwards(awards));
    savePlayer(ctx);
    return ok(ctx.proto, 23643, { activity_id: actId, id: claimable[0].id });
  }

  const task = taskList.find((t) => t.id === id);
  if (!task) return fail(ctx.proto, 23643, "task not found", { activity_id: actId, id });
  if (task.status === 2) return fail(ctx.proto, 23643, "already claimed", { activity_id: actId, id });
  if (task.status !== 1) return fail(ctx.proto, 23643, "task not completed", { activity_id: actId, id });

  st.claimedTasks[String(id)] = 1;
  st.progress = Math.min(maxScore, st.progress + Math.max(0, toNum(task.cfg.s2c3ore, 1)));
  grantItems(ctx, parseAwardsAny(task.cfg.g2a3in));
  savePlayer(ctx);
  return ok(ctx.proto, 23643, { activity_id: actId, id });
}

function handle23644(ctx) {
  const { actId, maxBuyTimes, unitCost, maxScore, st } = getBadgeState(ctx, ctx.data?.activity_id);
  const buyNum = toNum(ctx.data?.buy_num, 0);
  if (buyNum <= 0) return fail(ctx.proto, 23644, "invalid buy_num", { activity_id: actId, buy_num: 0 });
  if (st.buyCount + buyNum > maxBuyTimes) {
    return fail(ctx.proto, 23644, "max buy times exceeded", { activity_id: actId, buy_num: 0 });
  }
  if (st.progress + buyNum > maxScore) {
    return fail(ctx.proto, 23644, "max score exceeded", { activity_id: actId, buy_num: 0 });
  }
  if (!spendItems(ctx, [{ id: DIAMOND_ID, num: unitCost * buyNum }])) {
    return fail(ctx.proto, 23644, "not enough diamonds", { activity_id: actId, buy_num: 0 });
  }
  st.buyCount += buyNum;
  st.progress = Math.min(maxScore, st.progress + buyNum);
  savePlayer(ctx);
  return ok(ctx.proto, 23644, { activity_id: actId, buy_num: buyNum });
}

// ---------------------------------------------------------------------------
// Module registration (63 protocol IDs)
// ---------------------------------------------------------------------------

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol;
    if (!protocol) throw new Error("act-core-b requires deps.protocol");

    const defs = [
      { id: 23530, status: "partial", fn: handle23530, note: "prosperity rank frrank type=10 (global DB, no reward tier table in config)" },
      { id: 23533, status: "implemented", fn: handle23533, note: "limited star-up task info (yy_limited_star_cfg)" },
      { id: 23534, status: "implemented", fn: handle23534, note: "limited star-up task claim" },
      { id: 23536, status: "implemented", fn: handle23536, note: "fantasy hero fashion gift info (yy_fantasy_hero_cfg[2])" },
      { id: 23538, status: "implemented", fn: handle23538, note: "god/demon trial info (yy_god_demon_trial_cfg)" },
      { id: 23539, status: "implemented", fn: handle23539, note: "god/demon trial simulateBattle (yy_god_demon_trial_cfg[1,4]) & hurt log" },
      { id: 23540, status: "implemented", fn: handle23540, note: "god/demon trial daily hurt reward claim" },
      { id: 23541, status: "implemented", fn: handle23541, note: "god/demon trial battle logs" },
      { id: 23542, status: "implemented", fn: handle23542, note: "god/demon trial personal rank" },
      { id: 23543, status: "implemented", fn: handle23543, note: "god/demon trial guild rank" },
      { id: 23544, status: "implemented", fn: handle23544, note: "god/demon trial guild member rank" },
      { id: 23551, status: "implemented", fn: handle23551, note: "hero trial info (yy_hero_trial_cfg[2]; award column absent from client cfg)" },
      { id: 23552, status: "implemented", fn: handle23552, note: "hero trial reward claim (yy_hero_trial_cfg[2]; fallback award tuple)" },
      { id: 23555, status: "implemented", fn: handle23555, note: "fantasy hero order info (yy_fantasy_hero_cfg[3,4,5])" },
      { id: 23556, status: "implemented", fn: handle23556, note: "fantasy hero order reward claim" },
      { id: 23557, status: "implemented", fn: handle23557, note: "fantasy hero order buy exp" },
      { id: 23558, status: "implemented", fn: handle23558, note: "fantasy hero order task claim" },
      { id: 23560, status: "implemented", fn: handle23560, note: "seven-day hero gift preview (yy_seven_hero_cfg[2])" },
      { id: 23562, status: "implemented", fn: handle23562, note: "hero order info (yy_hero_token_cfg[2,3])" },
      { id: 23563, status: "implemented", fn: handle23563, note: "hero order reward claim" },
      { id: 23564, status: "implemented", fn: handle23564, note: "hero order buy exp" },
      { id: 23570, status: "implemented", fn: handle23570, note: "guild active rank (yy_guild_active_rank_cfg[2])" },
      { id: 23571, status: "implemented", fn: handle23571, note: "guild active rank member list" },
      { id: 23575, status: "partial", fn: handle23575, note: "target sign-in info (fallback 7-day table)" },
      { id: 23576, status: "partial", fn: handle23576, note: "target sign-in claim" },
      { id: 23577, status: "implemented", fn: handle23577, note: "target consume/aim reach info (yy_aim_reach_cfg)" },
      { id: 23578, status: "implemented", fn: handle23578, note: "target consume/aim reach claim & wave advance" },
      { id: 23579, status: "implemented", fn: handle23579, note: "target task info (yy_aim_task_cfg)" },
      { id: 23580, status: "implemented", fn: handle23580, note: "target task claim" },
      { id: 23581, status: "implemented", fn: handle23581, note: "limited exchange info (yy_limited_exchange_cfg)" },
      { id: 23582, status: "implemented", fn: handle23582, note: "limited exchange buy" },
      { id: 23583, status: "implemented", fn: handle23583, note: "limit gift list (a4c5tivity_gift_cfg type=6)" },
      { id: 23584, status: "implemented", fn: handle23584, note: "limit gift claim" },
      { id: 23590, status: "partial", fn: handle23590, note: "multi-task order info (yy_multi_task_token_cfg[4]; tier rewards absent from client cfg)" },
      { id: 23591, status: "partial", fn: handle23591, note: "multi-task order claim (tier rewards absent from client cfg)" },
      { id: 23595, status: "partial", fn: handle23595, note: "multi-hero order info (yy_hero_token_new_cfg[3]; tier rewards absent from client cfg)" },
      { id: 23596, status: "partial", fn: handle23596, note: "multi-hero order claim (tier rewards absent from client cfg)" },
      { id: 23597, status: "implemented", fn: handle23597, note: "multi-hero order buy exp (yy_hero_token_new_cfg[3])" },
      { id: 23601, status: "partial", fn: handle23601, note: "without-turn lottery info (yy_without_turn_cfg + fallback pool)" },
      { id: 23602, status: "partial", fn: handle23602, note: "without-turn select optional" },
      { id: 23603, status: "partial", fn: handle23603, note: "without-turn draw" },
      { id: 23604, status: "partial", fn: handle23604, note: "without-turn gift list" },
      { id: 23605, status: "partial", fn: handle23605, note: "without-turn gift buy" },
      { id: 23611, status: "partial", fn: handle23611, note: "pyramid lottery info (yy_holiday_lottery_cfg + fallback pool)" },
      { id: 23612, status: "partial", fn: handle23612, note: "pyramid lottery draw" },
      { id: 23613, status: "partial", fn: handle23613, note: "pyramid gift list" },
      { id: 23614, status: "partial", fn: handle23614, note: "pyramid gift buy" },
      { id: 23621, status: "partial", fn: handle23621, note: "repeat lottery info (yy_repeat_lottery_cfg + fallback pool)" },
      { id: 23622, status: "partial", fn: handle23622, note: "repeat lottery select optional" },
      { id: 23623, status: "partial", fn: handle23623, note: "repeat lottery draw" },
      { id: 23624, status: "partial", fn: handle23624, note: "repeat lottery gift list" },
      { id: 23625, status: "partial", fn: handle23625, note: "repeat lottery gift buy" },
      { id: 23631, status: "partial", fn: handle23631, note: "star-turn lottery info (yy_star_turn_cfg + fallback pool)" },
      { id: 23632, status: "partial", fn: handle23632, note: "star-turn select optional" },
      { id: 23633, status: "partial", fn: handle23633, note: "star-turn draw" },
      { id: 23634, status: "partial", fn: handle23634, note: "star-turn gift list" },
      { id: 23635, status: "partial", fn: handle23635, note: "star-turn gift buy" },
      { id: 23636, status: "partial", fn: handle23636, note: "star-turn claim schedule milestones" },
      { id: 23640, status: "partial", fn: handle23640, note: "small purchase list (yy_direct_buy_cfg[1] + fallback gifts)" },
      { id: 23641, status: "partial", fn: handle23641, note: "small purchase claim free gift" },
      { id: 23642, status: "implemented", fn: handle23642, note: "badge activity info (yy_christmas_recharge_cfg)" },
      { id: 23643, status: "implemented", fn: handle23643, note: "badge activity claim task/progress" },
      { id: 23644, status: "implemented", fn: handle23644, note: "badge activity buy progress" },
    ];

    const count = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    const scheduler = deps?.scheduler || dispatch?.scheduler;
    if (scheduler && typeof scheduler.registerJob === "function") {
      scheduler.registerJob("act-core-b:daily-reset", {
        onDay(tickCtx) {
          const hub = tickCtx?.hub || deps?.hub || dispatch?.hub;
          if (!hub || typeof hub.forEachOnline !== "function") return;
          hub.forEachOnline((onlineSession) => {
            const op = onlineSession?.player;
            if (!op?.state?.activities?.coreB) return;
            const fakeCtx = {
              player: op,
              config: deps?.config,
              store: deps?.store,
              proto: protocol,
              now: tickCtx?.nowMs ?? Date.now(),
              serverNow: Math.floor((tickCtx?.nowMs ?? Date.now()) / 1000),
              data: {},
            };
            const cb = op.state.activities.coreB;
            for (const actId of Object.keys(cb.trial || {})) {
              fakeCtx.data = { act_id: toNum(actId, 0) };
              hub.sendToPlayer(op.id, 23538, handle23538(fakeCtx));
            }
            for (const actId of Object.keys(cb.targetSign || {})) {
              fakeCtx.data = { activity_id: toNum(actId, 0) };
              hub.sendToPlayer(op.id, 23575, handle23575(fakeCtx));
            }
            for (const actId of Object.keys(cb.targetTask || {})) {
              fakeCtx.data = { activity_id: toNum(actId, 0) };
              hub.sendToPlayer(op.id, 23579, handle23579(fakeCtx));
            }
            for (const actId of Object.keys(cb.limitGift || {})) {
              fakeCtx.data = { activity_id: toNum(actId, 0) };
              hub.sendToPlayer(op.id, 23583, handle23583(fakeCtx));
            }
          });
        },
      });
    }
    return count;
  },
};
