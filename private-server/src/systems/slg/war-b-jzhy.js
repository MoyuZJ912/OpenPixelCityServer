// SLG War Batch B · 九州寰域与剑阵（jzhyctrl.ts — 13 条 C->S 协议）
// 协议范围：21900-21903, 21911-21913, 21915-21916, 21918-21919, 21921-21922
// 成功约定：r2e3s = 1 成功，r2e3s = 0 失败（并附 m2s3g）。
import {
  asInt,
  clampInt,
  fillReply,
  getBucket,
  grantItems,
  loadGlobalDb,
  nowMs,
  nowSec,
  parseGoodsStr,
  readConfig,
  safePlayerBrief,
  saveGlobalDb,
  savePlayer,
  spendItems,
  todayKey,
  toInt64Str,
  toNum,
} from "../ext-helpers.js";

const DEFAULT_PATH = "systems/slg/war-b.js";
const GLOBAL_SYS_UID = "__xk_slg_war_b_system__";
const GLOBAL_DB_FIELD = "slgWarBDb";
const DAY_SEC = 24 * 60 * 60;

function pushIfExists(ctx, protocol, id, payload) {
  if (!protocol?.s1toc2?.has(id) || typeof ctx?.send !== "function") return;
  const filled = fillReply(protocol, id, payload);
  if (filled) ctx.send(id, filled);
}

function getCfg(config) {
  const raw = readConfig(config, "s4w5ord_cfg") || {};
  return {
    consts: raw[1] || {},
    swordLevels: raw[2] || {},
    skillLevels: raw[3] || {},
    guards: raw[4] || {},
    rates: raw[6] || {},
    rankAwards: raw[7] || {},
    tasks: raw[10] || {},
    skills: raw[11] || {},
    bosses: raw[12] || {},
    bossRankAwards: raw[13] || {},
  };
}

function cfgVal(consts, key, fallback) {
  const entry = consts && consts[key];
  if (entry && entry.v2a3l !== undefined) return entry.v2a3l;
  return fallback;
}

function parseCondPairs(str) {
  if (typeof str !== "string" || !str) return [];
  const out = [];
  const re = /\{\s*(\d+)\s*,\s*(\d+)\s*\}/g;
  let m;
  while ((m = re.exec(str))) out.push([toNum(m[1]), toNum(m[2])]);
  return out;
}

function loadWarBDb(store) {
  return loadGlobalDb(store, GLOBAL_SYS_UID, GLOBAL_DB_FIELD, () => ({
    version: 1,
    kfdan: { seasonKey: "", players: {}, logs: [], replays: {}, nextReplayId: 1 },
    jzhy: { seasonId: 1, bossScores: {}, bossRecords: [], nextReplayId: 1 },
  }));
}

function getShows(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows.map((s) => ({ k2e3y: toNum(s?.k2e3y, 0), v2a3l: String(s?.v2a3l ?? "") }));
}

function computeSwordFc(st, cfg) {
  let totalLv = 0;
  for (const id of [1, 2, 3, 4]) {
    totalLv += toNum(st.swordLevels[String(id)], 0);
  }
  const skillBonus = (st.swordSkills || []).length * 1200;
  const maxLvBonus = totalLv * 250;
  let attrBonus = 0;
  for (const id of [1, 2, 3, 4]) {
    const lv = toNum(st.swordLevels[String(id)], 0);
    const def = cfg.swordLevels[String(id * 1000 + lv)];
    if (def?.a2t3tr && typeof def.a2t3tr === "object") {
      for (const v of Object.values(def.a2t3tr)) attrBonus += toNum(v, 0);
    }
  }
  return maxLvBonus + skillBonus + attrBonus;
}

function getClearedGuardCount(st, cfg) {
  if (!st.guardId) return 0;
  const def = cfg.guards[String(st.guardId)];
  if (!def) return 0;
  return toNum(def.i2d, 0);
}

function getTotalSwordLevel(st) {
  return [1, 2, 3, 4].reduce((sum, id) => sum + toNum(st.swordLevels[String(id)], 0), 0);
}

function getHangUpRate(clearedCount, cfg) {
  let best = 0;
  for (const r of Object.values(cfg.rates)) {
    if (clearedCount >= toNum(r?.g2u3ard, 0)) {
      best = Math.max(best, toNum(r?.r2a3te, 0));
    }
  }
  return best;
}

function calcHangUpProgress(st, cfg, sec) {
  const outputSec = Math.max(10, toNum(cfgVal(cfg.consts, "o2u3tput_time", 60), 60));
  const maxSec = Math.max(outputSec, toNum(cfgVal(cfg.consts, "m2a3x_time", 4320), 4320) * 60);
  const elapsed = Math.min(maxSec, Math.max(0, sec - toNum(st.gainSec, sec)));
  const ticks = Math.floor(elapsed / outputSec);
  if (ticks <= 0) return { items: [], ticks: 0, outputSec, maxSec, elapsed };
  const initGuardKey = toNum(cfgVal(cfg.consts, "i2n3it_guard", 1001), 1001);
  const guardDef = cfg.guards[String(st.guardId || initGuardKey)] || {};
  const basePairs = parseGoodsStr(guardDef.h2a3ng_up || "{30,10}");
  const cleared = getClearedGuardCount(st, cfg);
  const rate = getHangUpRate(cleared, cfg);
  const mult = 1 + rate / 10000;
  const items = basePairs
    .map((p) => ({ i2t3em_id: p.id, i2t3em_num: Math.max(1, Math.floor(p.num * ticks * mult)) }))
    .filter((x) => x.i2t3em_id > 0 && x.i2t3em_num > 0);
  return { items, ticks, outputSec, maxSec, elapsed };
}

function calcHangUpItems(st, cfg, sec) {
  return calcHangUpProgress(st, cfg, sec).items;
}

function ensureJzhyState(ctx) {
  const sec = nowSec(ctx);
  const dKey = todayKey(nowMs(ctx));
  const cfg = getCfg(ctx.config);
  const { acc, db } = loadWarBDb(ctx.store);
  if (!db.jzhy || typeof db.jzhy !== "object") {
    db.jzhy = { seasonId: 1, bossScores: {}, bossRecords: [], nextReplayId: 1 };
  }
  if (!db.jzhy.bossScores || typeof db.jzhy.bossScores !== "object" || Array.isArray(db.jzhy.bossScores)) {
    db.jzhy.bossScores = {};
  }
  if (!Array.isArray(db.jzhy.bossRecords)) db.jzhy.bossRecords = [];
  if (!Number.isFinite(Number(db.jzhy.nextReplayId)) || toNum(db.jzhy.nextReplayId, 0) < 1) {
    db.jzhy.nextReplayId = 1;
  }
  const bucket = getBucket(ctx.player, "slg", "warB", () => ({}));
  if (!bucket.jzhy || typeof bucket.jzhy !== "object") {
    bucket.jzhy = {};
  }
  const st = bucket.jzhy;
  let dirty = false;
  if (!st.seasonId) {
    st.seasonId = 1;
    st.stageEnd = sec + toNum(cfgVal(cfg.consts, "d2i3vine_land_day", 28), 28) * DAY_SEC;
    st.guardId = 0;
    st.status = 1;
    st.gainSec = sec;
    st.claimedTasks = [];
    st.swordLevels = { "1": 0, "2": 0, "3": 0, "4": 0 };
    st.swordSkills = [];
    st.swordResetCd = 0;
    st.bossMaxHurt = 0;
    st.bossTimesUsed = 0;
    st.dailyKey = dKey;
    dirty = true;
  }
  if (st.dailyKey !== dKey) {
    st.dailyKey = dKey;
    st.bossTimesUsed = 0;
    dirty = true;
  }
  if (!Array.isArray(st.claimedTasks)) {
    st.claimedTasks = [];
    dirty = true;
  }
  if (!st.swordLevels || typeof st.swordLevels !== "object" || Array.isArray(st.swordLevels)) {
    st.swordLevels = { "1": 0, "2": 0, "3": 0, "4": 0 };
    dirty = true;
  }
  if (!Array.isArray(st.swordSkills)) {
    st.swordSkills = [];
    dirty = true;
  }
  if (toNum(st.stageEnd, 0) <= sec) {
    st.stageEnd = sec + toNum(cfgVal(cfg.consts, "d2i3vine_land_day", 28), 28) * DAY_SEC;
    dirty = true;
  }
  const bossDays = Object.keys(cfg.bosses).map((k) => toNum(k, 0)).filter((k) => k > 0).sort((a, b) => a - b);
  const bossDay = bossDays[0] || 8;
  return { acc, db, jdb: db.jzhy, st, cfg, sec, bossDay, dirty };
}

function getBossRankList(jdb) {
  const list = Object.values(jdb.bossScores || {}).filter(
    (it) => it && typeof it === "object" && toNum(it.id, 0) > 0,
  );
  list.sort((a, b) => toNum(b.val, 0) - toNum(a.val, 0) || toNum(a.id, 0) - toNum(b.id, 0));
  return list.map((it, idx) => ({
    ...it,
    id: toNum(it.id, 0),
    name: typeof it.name === "string" ? it.name : `玩家${toNum(it.id, 0)}`,
    level: toNum(it.level, 1),
    fc: toNum(it.fc, 0),
    val: toNum(it.val, 0),
    shows: Array.isArray(it.shows) ? it.shows : [],
    rank: idx + 1,
  }));
}

function findBossRank(jdb, playerId) {
  const list = getBossRankList(jdb);
  const hit = list.find((it) => it.id === playerId);
  return hit ? hit.rank : 0;
}

export function buildJzhyHandlers({ protocol }) {
  return [
    {
      id: 21900,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询剑阵等级、冷却与天赋技能信息",
      fn: (ctx) => {
        const { st, cfg } = ensureJzhyState(ctx);
        const list = [1, 2, 3, 4].map((id) => ({ i2d: id, l2e3v: toNum(st.swordLevels[String(id)], 0) }));
        const fc = computeSwordFc(st, cfg);
        savePlayer(ctx);
        return fillReply(protocol, 21900, {
          l2i3st: list,
          c2d: toNum(st.swordResetCd, 0),
          s2k3ill_list: st.swordSkills.map((s) => ({ l2e3v: s.lev, s2k3ill_id: s.skillId })),
          f2c: toInt64Str(fc),
        });
      },
    },
    {
      id: 21901,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "升级剑阵槽位（校验前置条件并扣真实道具/货币）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { st, cfg } = ensureJzhyState(ctx);
        const id = asInt(req?.i2d, 0);
        if (![1, 2, 3, 4].includes(id)) {
          return fillReply(protocol, 21901, { r2e3s: 0, m2s3g: "invalid sword id", i2d: id, l2e3v: 0 });
        }
        const curLv = toNum(st.swordLevels[String(id)], 0);
        const curDef = cfg.swordLevels[String(id * 1000 + curLv)];
        const nextDef = cfg.swordLevels[String(id * 1000 + curLv + 1)];
        if (!curDef || !nextDef) {
          return fillReply(protocol, 21901, { r2e3s: 0, m2s3g: "max level", i2d: id, l2e3v: curLv });
        }
        for (const [needId, needLv] of parseCondPairs(curDef.c2o3nd)) {
          if (toNum(st.swordLevels[String(needId)], 0) < needLv) {
            return fillReply(protocol, 21901, { r2e3s: 0, m2s3g: "cond not met", i2d: id, l2e3v: curLv });
          }
        }
        const cost = parseGoodsStr(curDef.l2o3ss);
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 21901, { r2e3s: 0, m2s3g: "not enough material", i2d: id, l2e3v: curLv });
        }
        const newLv = curLv + 1;
        st.swordLevels[String(id)] = newLv;
        const fc = computeSwordFc(st, cfg);
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 21904, { f2c: toInt64Str(fc) });
        return fillReply(protocol, 21901, { r2e3s: 1, m2s3g: "ok", i2d: id, l2e3v: newLv });
      },
    },
    {
      id: 21902,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "重置剑阵（校验冷却、返还配置 b2a3ck 材料）",
      fn: (ctx) => {
        const { st, cfg, sec } = ensureJzhyState(ctx);
        if (toNum(st.swordResetCd, 0) > sec) {
          return fillReply(protocol, 21902, {
            r2e3s: 0,
            m2s3g: "cooldown",
            l2i3st: [1, 2, 3, 4].map((id) => ({ i2d: id, l2e3v: toNum(st.swordLevels[String(id)], 0) })),
            c2d: st.swordResetCd,
          });
        }
        if (getTotalSwordLevel(st) <= 0) {
          return fillReply(protocol, 21902, { r2e3s: 0, m2s3g: "nothing to reset", l2i3st: [], c2d: 0 });
        }
        const resetCost = parseGoodsStr(cfgVal(cfg.consts, "r2e3set_loss", "[{1,0}]"));
        if (!spendItems(ctx, resetCost)) {
          return fillReply(protocol, 21902, { r2e3s: 0, m2s3g: "not enough gold", l2i3st: [], c2d: 0 });
        }
        const refund = [];
        for (const id of [1, 2, 3, 4]) {
          const lv = toNum(st.swordLevels[String(id)], 0);
          if (lv <= 0) continue;
          const def = cfg.swordLevels[String(id * 1000 + lv)];
          refund.push(...parseGoodsStr(def?.b2a3ck || ""));
        }
        if (refund.length > 0) grantItems(ctx, refund);
        st.swordLevels = { "1": 0, "2": 0, "3": 0, "4": 0 };
        st.swordSkills = [];
        st.swordResetCd = sec + toNum(cfgVal(cfg.consts, "c2d", DAY_SEC), DAY_SEC);
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 21904, { f2c: toInt64Str(0) });
        return fillReply(protocol, 21902, {
          r2e3s: 1,
          m2s3g: "ok",
          l2i3st: [],
          c2d: st.swordResetCd,
        });
      },
    },
    {
      id: 21903,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "选择剑阵天赋技能（校验总等级与技能配置）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { st, cfg } = ensureJzhyState(ctx);
        const lev = asInt(req?.l2e3v, 0);
        const skillId = asInt(req?.s2k3ill_id, 0);
        const lvDef = cfg.skillLevels[String(lev)];
        if (!lvDef) {
          return fillReply(protocol, 21903, { r2e3s: 0, m2s3g: "invalid tier", l2e3v: lev, s2k3ill_id: skillId });
        }
        if (getTotalSwordLevel(st) < lev) {
          return fillReply(protocol, 21903, { r2e3s: 0, m2s3g: "sword level too low", l2e3v: lev, s2k3ill_id: skillId });
        }
        const allowed = String(lvDef.s2k3ills || "").split(",").map((s) => toNum(s, 0)).filter(Boolean);
        if (!allowed.includes(skillId) || !cfg.skills[String(skillId)]) {
          return fillReply(protocol, 21903, { r2e3s: 0, m2s3g: "invalid skill", l2e3v: lev, s2k3ill_id: skillId });
        }
        const hit = st.swordSkills.find((s) => s.lev === lev);
        if (hit) hit.skillId = skillId;
        else st.swordSkills.push({ lev, skillId });
        const fc = computeSwordFc(st, cfg);
        savePlayer(ctx);
        pushIfExists(ctx, protocol, 21904, { f2c: toInt64Str(fc) });
        return fillReply(protocol, 21903, { r2e3s: 1, m2s3g: "ok", l2e3v: lev, s2k3ill_id: skillId });
      },
    },
    {
      id: 21911,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询九州寰域关卡进度与挂机收益",
      fn: (ctx) => {
        const { jdb, st, cfg, sec } = ensureJzhyState(ctx);
        const cleared = getClearedGuardCount(st, cfg);
        const items = calcHangUpItems(st, cfg, sec);
        const rate = getHangUpRate(cleared, cfg);
        const rank = findBossRank(jdb, safePlayerBrief(ctx.player).id);
        savePlayer(ctx);
        return fillReply(protocol, 21911, {
          s2e3ason_id: st.seasonId,
          s2t3age_end: st.stageEnd,
          s2t3atus: st.status,
          g2u3ard_id: st.guardId,
          g2a3in_sec: st.gainSec,
          i2t3ems: items,
          r2a3nk: rank,
          r2a3te: rate,
        });
      },
    },
    {
      id: 21912,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询九州寰域任务进度与已领清单",
      fn: (ctx) => {
        const { st, cfg, dirty } = ensureJzhyState(ctx);
        if (dirty) savePlayer(ctx);
        const cleared = getClearedGuardCount(st, cfg);
        const totalSwordLv = getTotalSwordLevel(st);
        return fillReply(protocol, 21912, {
          t2a3sk_list: st.claimedTasks.map((id) => ({ t2a3sk_id: id })),
          l2i3st: [
            { t2y3pe: 1, v2a3l: clampInt(cleared, 0, 32767) },
            { t2y3pe: 2, v2a3l: clampInt(totalSwordLv, 0, 32767) },
          ],
        });
      },
    },
    {
      id: 21913,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "挑战九州寰域当前关卡（发放首通奖励并推进关卡）",
      fn: (ctx) => {
        const { acc, jdb, st, cfg } = ensureJzhyState(ctx);
        const initGuardKey = toNum(cfgVal(cfg.consts, "i2n3it_guard", 1001), 1001);
        let nextKey = initGuardKey;
        if (st.guardId > 0) {
          const curDef = cfg.guards[String(st.guardId)];
          nextKey = toNum(curDef?.n2e3xt_guard, 0);
        }
        const nextDef = nextKey ? cfg.guards[String(nextKey)] : null;
        if (!nextDef) {
          st.status = 2;
          savePlayer(ctx);
          return fillReply(protocol, 21913, { r2e3s: 0, m2s3g: "all guards cleared", g2u3ard_id: st.guardId });
        }
        const rewards = parseGoodsStr(nextDef.r2e3ward || "{30,50},{31,3}");
        grantItems(ctx, rewards);
        st.guardId = nextKey;
        st.status = toNum(nextDef.n2e3xt_guard, 0) > 0 ? 1 : 2;
        const replayId = toNum(jdb.nextReplayId, 1);
        jdb.nextReplayId = replayId + 1;
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        pushIfExists(ctx, protocol, 21914, {
          g2u3ard_id: st.guardId,
          r2e3sult: 1,
          i2d: clampInt(nextDef.s2t3ar ?? 3, 1, 3),
          s2t3atus: st.status,
          r2e3play_id: toInt64Str(replayId),
          r2e3ward: rewards.map((g) => ({ b2a3se_id: g.id, n2u3m: g.num })),
          i2s3_next: st.status === 1 ? 1 : 0,
          r2o3und_end: 3,
          r2o3und_max: 15,
        });
        pushIfExists(ctx, protocol, 21917, { t2y3pe: 1, v2a3l: getClearedGuardCount(st, cfg) });
        return fillReply(protocol, 21913, { r2e3s: 1, m2s3g: "ok", g2u3ard_id: st.guardId });
      },
    },
    {
      id: 21915,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "领取九州寰域挂机累计收益并重置计时",
      fn: (ctx) => {
        const { st, cfg, sec } = ensureJzhyState(ctx);
        const { items, ticks, outputSec, maxSec, elapsed } = calcHangUpProgress(st, cfg, sec);
        if (ticks > 0) {
          if (items.length > 0) {
            grantItems(ctx, items.map((x) => ({ id: x.i2t3em_id, num: x.i2t3em_num })));
          }
          st.gainSec = elapsed >= maxSec ? sec : toNum(st.gainSec, sec) + ticks * outputSec;
          savePlayer(ctx);
        }
        return fillReply(protocol, 21915, { r2e3s: 1, m2s3g: "ok", g2a3in_sec: st.gainSec });
      },
    },
    {
      id: 21916,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "领取九州寰域任务奖励（幂等）",
      fn: (ctx, reqArg) => {
        const req = reqArg ?? ctx?.data ?? {};
        const { st, cfg } = ensureJzhyState(ctx);
        const taskId = asInt(req?.t2a3sk_id, 0);
        const def = taskId > 0 ? cfg.tasks[String(taskId)] : null;
        if (!def) return fillReply(protocol, 21916, { r2e3s: 0, m2s3g: "task not found", t2a3sk_id: taskId });
        if (st.claimedTasks.includes(taskId)) {
          return fillReply(protocol, 21916, { r2e3s: 0, m2s3g: "already claimed", t2a3sk_id: taskId });
        }
        const progress = toNum(def.t2y3pe, 1) === 1 ? getClearedGuardCount(st, cfg) : getTotalSwordLevel(st);
        if (progress < toNum(def.v2a3l, 0)) {
          return fillReply(protocol, 21916, { r2e3s: 0, m2s3g: "not finished", t2a3sk_id: taskId });
        }
        grantItems(ctx, parseGoodsStr(def.g2a3in));
        st.claimedTasks.push(taskId);
        savePlayer(ctx);
        return fillReply(protocol, 21916, { r2e3s: 1, m2s3g: "ok", t2a3sk_id: taskId });
      },
    },
    {
      id: 21918,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询九州寰域首领信息与当前排名",
      fn: (ctx) => {
        const { jdb, st, sec, bossDay, dirty } = ensureJzhyState(ctx);
        if (dirty) savePlayer(ctx);
        const rank = findBossRank(jdb, safePlayerBrief(ctx.player).id);
        return fillReply(protocol, 21918, {
          d2a3y: bossDay,
          t2i3mes: clampInt(st.bossTimesUsed, 0, 127),
          r2a3nk: rank,
          v2a3l: toInt64Str(st.bossMaxHurt),
          b2a3ttle_sec: sec + 12 * 3600,
          s2h3ow_sec: sec + 24 * 3600,
        });
      },
    },
    {
      id: 21919,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "挑战九州寰域首领（计算伤害、更新排行与最高伤害记录）",
      fn: (ctx) => {
        const { acc, jdb, st, cfg } = ensureJzhyState(ctx);
        const maxTimes = toNum(cfgVal(cfg.consts, "b2o3ss_times", 9999999), 9999999);
        if (st.bossTimesUsed >= maxTimes) {
          return fillReply(protocol, 21919, { r2e3s: 0, m2s3g: "no times left", t2i3mes: clampInt(st.bossTimesUsed, 0, 127) });
        }
        const brief = safePlayerBrief(ctx.player);
        const swordFc = computeSwordFc(st, cfg);
        const hurt = Math.max(1000, Math.round((brief.fc + swordFc) * 8 + getClearedGuardCount(st, cfg) * 500));
        st.bossTimesUsed = toNum(st.bossTimesUsed, 0) + 1;
        const improved = hurt > toNum(st.bossMaxHurt, 0);
        if (improved) st.bossMaxHurt = hurt;
        grantItems(ctx, [{ id: 30, num: 20 }]);

        const recordId = toNum(jdb.nextReplayId, 1);
        jdb.nextReplayId = recordId + 1;
        if (brief.id > 0) {
          const prevVal = toNum(jdb.bossScores[String(brief.id)]?.val, 0);
          jdb.bossScores[String(brief.id)] = {
            id: brief.id,
            name: brief.name,
            level: brief.level,
            fc: brief.fc + swordFc,
            serverId: 1,
            officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
            shows: getShows(ctx.player),
            val: Math.max(prevVal, hurt),
          };
          if (improved || !jdb.bossRecords.some((r) => r && toNum(r.id, 0) === brief.id)) {
            const idx = jdb.bossRecords.findIndex((r) => r && toNum(r.id, 0) === brief.id);
            const rec = {
              id: brief.id,
              name: brief.name,
              level: brief.level,
              fc: brief.fc + swordFc,
              val: st.bossMaxHurt,
              serverId: 1,
              officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
              shows: getShows(ctx.player),
              heroes: [],
              recordId,
            };
            if (idx >= 0) jdb.bossRecords[idx] = rec;
            else jdb.bossRecords.push(rec);
            jdb.bossRecords = jdb.bossRecords.filter((r) => r && typeof r === "object" && toNum(r.id, 0) > 0);
            jdb.bossRecords.sort((a, b) => toNum(b.val, 0) - toNum(a.val, 0) || toNum(a.id, 0) - toNum(b.id, 0));
            if (jdb.bossRecords.length > 20) jdb.bossRecords.length = 20;
          }
        }
        const rank = findBossRank(jdb, brief.id);
        savePlayer(ctx);
        saveGlobalDb(ctx.store, acc);
        pushIfExists(ctx, protocol, 21920, {
          r2e3sult: 1,
          r2a3nk: rank,
          r2e3play_id: toInt64Str(recordId),
          m2a3x_hurt: toInt64Str(st.bossMaxHurt),
          c2u3r_hurt: toInt64Str(hurt),
          r2e3ward: [{ b2a3se_id: 30, n2u3m: 20 }],
          r2o3und_end: 3,
          r2o3und_max: 15,
        });
        return fillReply(protocol, 21919, {
          r2e3s: 1,
          m2s3g: "ok",
          t2i3mes: clampInt(st.bossTimesUsed, 0, 127),
        });
      },
    },
    {
      id: 21921,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询九州寰域首领高伤阵容记录",
      fn: (ctx) => {
        const { jdb } = ensureJzhyState(ctx);
        const list = (jdb.bossRecords || [])
          .filter((r) => r && typeof r === "object" && toNum(r.id, 0) > 0)
          .map((r, idx) => ({
            p2l3ayer_id: toInt64Str(r.id),
            n2a3me: typeof r.name === "string" ? r.name : `玩家${toNum(r.id, 0)}`,
            l2e3v: toNum(r.level, 1),
            f2c: toInt64Str(r.fc),
            r2a3nk: idx + 1,
            r2a3nk_val: toInt64Str(r.val),
            s2r3v_id: toNum(r.serverId, 1),
            o2f3ficer: toNum(r.officer, 0),
            s2h3ow: Array.isArray(r.shows) ? r.shows : [],
            h2e3ro: Array.isArray(r.heroes) ? r.heroes : [],
            r2e3cord_id: toInt64Str(r.recordId || 0),
          }));
        return fillReply(protocol, 21921, { l2i3st: list });
      },
    },
    {
      id: 21922,
      status: "implemented",
      path: DEFAULT_PATH,
      note: "查询九州寰域首领伤害排行榜",
      fn: (ctx) => {
        const { jdb, st } = ensureJzhyState(ctx);
        const brief = safePlayerBrief(ctx.player);
        const ranked = getBossRankList(jdb).slice(0, 100);
        const myRank = findBossRank(jdb, brief.id);
        return fillReply(protocol, 21922, {
          l2i3st: ranked.map((r) => ({
            i2d: toInt64Str(r.id),
            n2a3me: r.name,
            s2e3rver_id: r.serverId || 1,
            l2e3vel: r.level,
            s2h3ow: r.shows || [],
            o2f3ficer: r.officer || 0,
            f2c: toInt64Str(r.fc),
            r2a3nk: clampInt(r.rank, 1, 65535),
            s2o3rt_val_1: toInt64Str(r.val),
          })),
          s2e3lf_rank: clampInt(myRank, 0, 65535),
          s2e3lf_val: toInt64Str(st.bossMaxHurt),
        });
      },
    },
  ];
}
