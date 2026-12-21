// 极境决战 / 竞技之门系统（jxjzctrl.ts — 30 条协议：31700–31724, 31726–31730）
// 配置表：a4r5ena_door_cfg（1=常量, 2=赛季, 4=升星合成, 5=酒馆等级, 7=英雄池, 8=胜负金币,
//                        9=胜场奖励, 10=每日荣誉上限, 12=段位, 13=传奇描述, 14=排行, 19=任务, 20/21=排名奖励）
//        h4e5ro_jiangxing_cfg（2=将星/符文, 3=星级）
//        b4e5ast_cfg（2=魔宠）
// 成功码约定（由 jxjzctrl.ts 验证）：c2o3de = 1 成功，0 失败；31727 的 code = 1 成功，0 失败。
import {
  toNum,
  clampInt,
  toInt64Str,
  nowSec,
  fillReply,
  savePlayer,
  saveGlobalDb,
  readConfig,
  spendItems,
  grantItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import {
  SERVER_ID,
  NPC_PROFILES,
  loadLandDb,
  allocReplayId,
  allocHeroUid,
  getLandState,
  dayKeyOf,
  parseItems,
  buildShowStr,
  readSocialGuild,
  getHeroMeta,
  getBeastName,
  getBeastBaseIds,
  calcHeroAttrs,
  simulateBattleWin,
  cycleBounds,
  seededRand,
} from "./land-common.js";
import { simulateBattle } from "../battle/engine.js";

const STAGE_ID = 1;
const MAX_LOGS = 20;

// a4r5ena_door_cfg 不含礼包表，提供可真实扣费/限购的本地礼包目录（31726/31727 诚实标 partial）
const JXJZ_GIFTS = Object.freeze([
  {
    gift_id: 1,
    limit: 3,
    charge_id: 0,
    icon: 1,
    name: "极境报名补给",
    loss: [{ base_id: 1, num: 100 }],
    goods: [{ base_id: 20300002, num: 30 }],
    show_price: 100,
    reset_type: 1,
    is_buy: 1,
  },
  {
    gift_id: 2,
    limit: 2,
    charge_id: 0,
    icon: 2,
    name: "极境荣誉礼盒",
    loss: [{ base_id: 1, num: 200 }],
    goods: [{ base_id: 20300201, num: 1000 }],
    show_price: 200,
    reset_type: 1,
    is_buy: 1,
  },
]);

function getDoorCfg(config) {
  return readConfig(config, "a4r5ena_door_cfg") || {};
}

function getDoorConst(config, key, fallback) {
  const row = getDoorCfg(config)?.["1"]?.[String(key)];
  if (row && row.v2a3l !== undefined) return row.v2a3l;
  return fallback;
}

function getPubCfg(config, lv) {
  return getDoorCfg(config)?.["5"]?.[String(lv)] || {
    m2a3x_hero: Math.min(6, 2 + lv),
    m2a3x_beast: Math.min(6, 2 + lv),
    r2e3fresh_cost: 20,
    c2o3st_exp: 400,
  };
}

function getGoodsPool(config) {
  return getDoorCfg(config)?.["7"] || {};
}

function getDanMap(config) {
  return getDoorCfg(config)?.["12"] || {};
}

function stepForHonour(config, honour) {
  const rows = Object.values(getDanMap(config)).sort((a, b) => toNum(a.h2o3nour_min, 0) - toNum(b.h2o3nour_min, 0));
  let step = 11;
  for (const r of rows) {
    if (honour >= toNum(r.h2o3nour_min, 0)) step = toNum(r.i2d, step);
  }
  return step;
}

function getJxPool(config) {
  return readConfig(config, "h4e5ro_jiangxing_cfg")?.["2"] || {};
}

function buildHeroObject(uid, baseId, star = 8, level = 300, stage = 5, pos = 0) {
  const { attrs, fc } = calcHeroAttrs(star, level);
  return {
    i2d: uid,
    b2a3se_id: baseId,
    s2t3ar: star,
    l2e3vel: level,
    s2t3age: stage,
    a2t3tr_list: attrs,
    p2o3s: pos,
    f2c: fc,
    l2i3nk_weapon: 0,
  };
}

function starsForShopLv(lv) {
  if (lv <= 1) return [8];
  if (lv === 2) return [8, 12];
  return [12, 15];
}

function rollShopGoods(config, shopLv, prevGoods, seed) {
  const poolRows = Object.values(getGoodsPool(config));
  const allowedStars = new Set(starsForShopLv(shopLv));
  const filtered = poolRows.filter((r) => allowedStars.has(toNum(r.s2t3ar, 8)));
  const candidates = filtered.length >= 4 ? filtered : poolRows;
  const out = [];
  for (let pos = 1; pos <= 4; pos++) {
    const prev = Array.isArray(prevGoods) ? prevGoods.find((g) => g.p2o3s === pos) : null;
    if (prev && prev.i2s3_lock === 1) {
      out.push({ ...prev });
      continue;
    }
    const idx = candidates.length > 0 ? Math.floor(seededRand(`${seed}:shop`, pos) * candidates.length) : 0;
    const picked = candidates[idx] || { b2a3se_id: 105010, s2t3ar: 8, s2t3ep: 5 };
    const gid = toNum(
      Object.entries(getGoodsPool(config)).find(([, v]) => v === picked)?.[0],
      101 + pos
    );
    out.push({
      g2o3ods_id: gid,
      b2a3se_id: toNum(picked.b2a3se_id, 105010),
      p2o3s: pos,
      i2s3_lock: 0,
      i2s3_buy: 0,
      s2t3ar: toNum(picked.s2t3ar, 8),
      l2e3vel: 300,
      s2t3age: toNum(picked.s2t3ep, 5),
      l2i3nk_weapon: 0,
    });
  }
  return out;
}

function rollHeroChoices(config, turn, seed) {
  const rows = Object.values(getGoodsPool(config)).filter((r) => toNum(r.s2t3ar, 8) === 8);
  const pool = rows.length >= 3 ? rows : Object.values(getGoodsPool(config));
  const out = [];
  const used = new Set();
  for (let i = 0; i < 3 && pool.length > 0; i++) {
    let idx = Math.floor(seededRand(`${seed}:turn:${turn}`, i) * pool.length);
    for (let guard = 0; guard < pool.length && used.has(toNum(pool[idx]?.b2a3se_id, 0)); guard++) {
      idx = (idx + 1) % pool.length;
    }
    const row = pool[idx];
    const bid = toNum(row?.b2a3se_id, 105010 + i);
    used.add(bid);
    out.push({
      b2a3se_id: bid,
      s2t3ar: toNum(row?.s2t3ar, 8),
      l2e3vel: 300,
      s2t3age: toNum(row?.s2t3ep, 5),
    });
  }
  return out;
}

function addShopExp(st, config, expGain) {
  const gain = Math.max(0, toNum(expGain, 0));
  if (gain <= 0) return;
  const maxLv = Math.max(1, toNum(getDoorConst(config, 27, 4), 4));
  if (st.shopLevel >= maxLv) return;
  st.shopExp += gain;
  while (st.shopLevel < maxLv) {
    const need = Math.max(100, toNum(getPubCfg(config, st.shopLevel).c2o3st_exp, 400));
    if (st.shopExp < need) break;
    st.shopExp -= need;
    st.shopLevel += 1;
  }
}

function pickDistinct(pool, count, seed) {
  const unique = [...new Set(pool)];
  const out = [];
  for (let i = 0; i < count && unique.length > 0; i++) {
    const idx = Math.floor(seededRand(seed, i) * unique.length);
    out.push(unique.splice(idx, 1)[0]);
  }
  return out;
}

function applyMergeRules(st, config, type) {
  const rules = Object.values(getDoorCfg(config)?.["4"] || {})
    .filter((r) => toNum(r.t2y3pe, 0) === type)
    .sort((a, b) => toNum(a.n2e3ed_star, 0) - toNum(b.n2e3ed_star, 0));
  const list = type === 1 ? st.heroes : st.beasts;
  let merged = true;
  let guard = 0;
  while (merged && guard < 10) {
    merged = false;
    guard++;
    for (const rule of rules) {
      const needStar = toNum(rule.n2e3ed_star, 0);
      const needCount = Math.max(2, toNum(rule.n2e3ed_count, 2));
      const nextStar = toNum(rule.s2t3ar, needStar);
      const groups = new Map();
      for (const item of list) {
        if (toNum(item.s2t3ar, 0) !== needStar) continue;
        const k = toNum(item.b2a3se_id, 0);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(item);
      }
      for (const [, items] of groups) {
        if (items.length >= needCount) {
          const keep = items[0];
          const drops = items.slice(1, needCount);
          const dropSet = new Set(drops);
          if (!keep.p2o3s) {
            const activeDrop = drops.find((d) => toNum(d.p2o3s, 0) > 0);
            if (activeDrop) keep.p2o3s = activeDrop.p2o3s;
          }
          keep.s2t3ar = nextStar;
          if (type === 1) {
            const { attrs, fc } = calcHeroAttrs(nextStar, keep.l2e3vel || 300);
            keep.a2t3tr_list = attrs;
            keep.f2c = fc;
          }
          for (let i = list.length - 1; i >= 0; i--) {
            if (dropSet.has(list[i])) list.splice(i, 1);
          }
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }
}

function ensureJxjzState(ctx, db) {
  const land = getLandState(ctx.player);
  const day = dayKeyOf(ctx);
  if (!land.jxjz || typeof land.jxjz !== "object") {
    land.jxjz = {
      dailyKey: day,
      race: 0,
      money: 0,
      shopLevel: 1,
      shopExp: 0,
      shopGoods: [],
      dailyHonour: 0,
      stageHonour: 0,
      stageStep: 11,
      heroSelect: 0,
      heroTurn: 1,
      winCount: 0,
      failCount: 0,
      claimedSteps: [],
      heroes: [],
      beasts: [],
      jxList: [],
      pendingHeroChoices: [],
      pendingJxRand: [],
      pendingBeastRand: [],
      matchEnemy: null,
      lastBattleResult: null,
      lastBattleAward: { winCount: 0, failCount: 0, score: 0, stageId: STAGE_ID, settled: true },
      taskProgress: { 101: 1 },
      claimedTasks: [],
      giftBuy: {},
    };
  }
  const st = land.jxjz;
  if (st.dailyKey !== day) {
    st.dailyKey = day;
    st.dailyHonour = 0;
    st.giftBuy = {};
    // 每日重置 gc === 0 的任务
    const dailyTaskIds = new Set(
      Object.values(getDoorCfg(ctx.config)?.["19"] || {})
        .filter((t) => toNum(t.s2t3age_id, 0) === STAGE_ID && toNum(t.gc, 0) === 0)
        .map((t) => toNum(t.i2d, 0))
    );
    st.claimedTasks = (st.claimedTasks || []).filter((id) => !dailyTaskIds.has(toNum(id, 0)));
    st.taskProgress = { ...(st.taskProgress || {}), 101: 1 };
  }
  if (!Array.isArray(st.claimedSteps)) st.claimedSteps = [];
  if (!Array.isArray(st.heroes)) st.heroes = [];
  if (!Array.isArray(st.beasts)) st.beasts = [];
  if (!Array.isArray(st.jxList)) st.jxList = [];
  if (!Array.isArray(st.shopGoods)) st.shopGoods = [];
  if (!Array.isArray(st.pendingHeroChoices)) st.pendingHeroChoices = [];
  if (!Array.isArray(st.pendingJxRand)) st.pendingJxRand = [];
  if (!Array.isArray(st.pendingBeastRand)) st.pendingBeastRand = [];
  if (!Array.isArray(st.claimedTasks)) st.claimedTasks = [];
  if (!st.taskProgress || typeof st.taskProgress !== "object") st.taskProgress = { 101: 1 };
  if (!st.giftBuy || typeof st.giftBuy !== "object") st.giftBuy = {};
  if (!st.taskProgress[101]) st.taskProgress[101] = 1;
  syncRanking(ctx, db, st);
  return st;
}

function syncRanking(ctx, db, st) {
  const brief = safePlayerBrief(ctx.player);
  if (!brief.id) return;
  db.jxjz.rankings[String(brief.id)] = {
    playerId: brief.id,
    name: brief.name,
    serverId: SERVER_ID,
    level: brief.level,
    fc: brief.fc,
    step: st.stageStep || 11,
    honour: st.stageHonour || 0,
    guildId: brief.guildId || 0,
    guildName: brief.guildName || "",
    updatedAt: nowSec(ctx),
  };
  db.jxjz.snapshots[String(brief.id)] = {
    heroes: st.heroes,
    beasts: st.beasts,
    jxList: st.jxList,
  };
}

function computeRankPos(db, playerId) {
  const rows = Object.values(db.jxjz.rankings || {});
  rows.sort((a, b) => toNum(b.honour, 0) - toNum(a.honour, 0) || toNum(b.fc, 0) - toNum(a.fc, 0));
  const idx = rows.findIndex((r) => toNum(r.playerId, 0) === playerId);
  return idx >= 0 ? idx + 1 : 0;
}

function computeGuildRankPos(db, guildId) {
  if (!guildId) return 0;
  const gScores = new Map();
  for (const r of Object.values(db.jxjz.rankings || {})) {
    const gid = toNum(r.guildId, 0);
    if (!gid) continue;
    gScores.set(gid, (gScores.get(gid) || 0) + toNum(r.honour, 0));
  }
  const sorted = [...gScores.entries()].sort((a, b) => b[1] - a[1]);
  const idx = sorted.findIndex(([gid]) => gid === guildId);
  return idx >= 0 ? idx + 1 : 0;
}

function totalLineupFc(st, fallbackFc) {
  const active = st.heroes.filter((h) => toNum(h.p2o3s, 0) > 0);
  const src = active.length > 0 ? active : st.heroes;
  if (src.length === 0) return Math.max(1000, fallbackFc);
  return src.reduce((s, h) => s + toNum(h.f2c, 1000), 0);
}

function buildEnemyPreview(ctx, st, seed) {
  const brief = safePlayerBrief(ctx.player);
  const npc = NPC_PROFILES[Math.floor(seededRand(seed, 3) * NPC_PROFILES.length)];
  const myFc = totalLineupFc(st, brief.fc);
  const enemyFc = Math.max(1000, Math.round(myFc * (0.85 + seededRand(seed, 7) * 0.3)));
  return {
    enemyId: npc.id,
    enemyName: npc.name,
    enemyServer: SERVER_ID,
    enemyLevel: npc.level,
    enemyStep: clampInt(st.stageStep || 11, 11, 63),
    enemyOfficer: npc.officer,
    enemyFc,
    enemyShow: [],
  };
}

function settleJxjzBattle(ctx, db, st) {
  const brief = safePlayerBrief(ctx.player);
  const seed = `${nowSec(ctx)}:${brief.id}:${st.winCount}:${st.failCount}`;
  const enemy = st.matchEnemy || buildEnemyPreview(ctx, st, seed);
  const selfFc = totalLineupFc(st, brief.fc);
  const selfActiveHeroesEarly = st.heroes.filter((h) => toNum(h.p2o3s, 0) > 0);
  const selfLineupEarly = selfActiveHeroesEarly.length > 0 ? selfActiveHeroesEarly : st.heroes.slice(0, 3);
  const simSeed = Math.abs(seed.split("").reduce((acc, ch) => ((acc * 31) + ch.charCodeAt(0)) | 0, 7)) || 1;
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    atkHeroes: selfLineupEarly.length > 0 ? selfLineupEarly : undefined,
    atkFc: Math.max(1000, selfFc),
    enemyFc: Math.max(1000, enemy.enemyFc),
    enemyName: enemy.enemyName,
    enemyId: enemy.enemyId,
    battleType: 31714,
    maxRounds: 20,
    seed: simSeed,
    saveReplay: true,
  });
  const win = sim ? sim.win : simulateBattleWin(selfFc, enemy.enemyFc, seed);

  const oldStep = st.stageStep || 11;
  const oldHonour = st.stageHonour || 0;
  const oldRank = Math.min(255, computeRankPos(db, brief.id) || 1);

  if (win) st.winCount += 1;
  else st.failCount += 1;

  // 结算金币与酒馆经验（a4r5ena_door_cfg[8]）
  const resCfg = Object.values(getDoorCfg(ctx.config)?.["8"] || {}).find(
    (r) => toNum(r.r2e3sult, 0) === (win ? 1 : 2) && toNum(r.c2o3unt, 0) === (win ? st.winCount : st.failCount)
  );
  st.money += toNum(resCfg?.m2o3ney, win ? 30 : 50);
  addShopExp(st, ctx.config, toNum(resCfg?.e2x3p, 0));

  // 结算荣誉与每日上限（a4r5ena_door_cfg[9] / [10]）
  const bounds = cycleBounds(nowSec(ctx), 7);
  const dayCapRow = getDoorCfg(ctx.config)?.["10"]?.[String(1000 * STAGE_ID + bounds.openDay)];
  const dayCap = toNum(dayCapRow?.m2a3x_honour, 20000);
  const winAwardRow = Object.values(getDoorCfg(ctx.config)?.["9"] || {}).find(
    (r) => toNum(r.s2t3age_id, 0) === STAGE_ID && toNum(r.c2o3unt, 0) === st.winCount
  );
  const honourGain = win ? Math.max(10, toNum(winAwardRow?.h2o3nour, 20)) : 5;
  const allowHonour = Math.max(0, Math.min(honourGain, dayCap - st.dailyHonour));
  st.dailyHonour += allowHonour;
  st.stageHonour += allowHonour;
  st.stageStep = stepForHonour(ctx.config, st.stageHonour);

  // 更新任务进度
  st.taskProgress[301] = toNum(st.taskProgress[301], 0) + 10;
  if (win) st.taskProgress[401] = toNum(st.taskProgress[401], 0) + 1;

  syncRanking(ctx, db, st);
  const newRank = Math.min(255, computeRankPos(db, brief.id) || 1);
  const replayId = allocReplayId(db);

  // 写入战报日志
  const k = String(brief.id);
  if (!Array.isArray(db.jxjz.logs[k])) db.jxjz.logs[k] = [];
  db.jxjz.logs[k].unshift({
    recordId: replayId,
    time: nowSec(ctx),
    result: win ? 1 : 2,
    atkId: brief.id,
    atkServer: SERVER_ID,
    atkName: brief.name,
    atkRank: newRank,
    atkLevel: brief.level,
    atkStep: st.stageStep,
    atkShow: buildShowStr(ctx.player),
    enemyId: enemy.enemyId,
    enemyServer: enemy.enemyServer,
    enemyName: enemy.enemyName,
    enemyRank: oldRank,
    enemyLevel: enemy.enemyLevel,
    enemyStep: enemy.enemyStep,
    enemyShow: enemy.enemyShow,
  });
  if (db.jxjz.logs[k].length > MAX_LOGS) db.jxjz.logs[k].length = MAX_LOGS;

  // 构建与客户端 bc1fjxtjdt 一致的确定性阵容对象与单位战报统计
  const selfActiveHeroes = st.heroes.filter((h) => toNum(h.p2o3s, 0) > 0);
  const selfLineup = selfActiveHeroes.length > 0 ? selfActiveHeroes : st.heroes.slice(0, 3);
  const selfActiveBeasts = st.beasts.filter((b) => toNum(b.p2o3s, 0) > 0);
  const enemyPool = Object.values(getGoodsPool(ctx.config));
  const enemyLineup = [];
  const enemyHeroCount = Math.max(1, Math.min(3, selfLineup.length || 3));
  for (let i = 0; i < enemyHeroCount; i++) {
    const idx = enemyPool.length > 0 ? Math.floor(seededRand(`${seed}:eh`, i) * enemyPool.length) : 0;
    const picked = enemyPool[idx] || { b2a3se_id: 105010 + i * 10, s2t3ar: 8, s2t3ep: 5 };
    const star = toNum(picked.s2t3ar, 8);
    const { fc } = calcHeroAttrs(star, 300);
    enemyLineup.push({
      i2d: 8000 + i + 1,
      b2a3se_id: toNum(picked.b2a3se_id, 105010),
      s2t3ar: star,
      l2e3vel: 300,
      s2t3age: toNum(picked.s2t3ep, 5),
      p2o3s: i + 1,
      f2c: fc,
    });
  }
  const jxStatList = st.jxList.map((j, idx) => ({
    j2x3_id: toNum(j.b2a3se_id, 0),
    p2o3s: idx + 1,
    j2x3_star: clampInt(j.s2t3ar, 1, 127),
  }));
  const buildBattleUnit = (h, group, idx, alive) => {
    const meta = getHeroMeta(ctx.config, h.b2a3se_id);
    const { hp } = calcHeroAttrs(h.s2t3ar || 8, h.l2e3vel || 300);
    const finalHp = alive ? Math.max(1, Math.round(hp * (0.35 + seededRand(`${seed}:hp:${group}`, idx) * 0.6))) : 0;
    return {
      i2d: Math.max(1, toNum(h.i2d, idx + 1)),
      b2a3seid: Math.max(1, toNum(h.b2a3se_id, 105010)),
      n2a3me: meta.name,
      s2t3age: clampInt(h.s2t3age, 0, 32767),
      l2e3v: clampInt(h.l2e3vel || 300, 1, 32767),
      s2t3ar: clampInt(h.s2t3ar || 8, 1, 255),
      s2t3and: clampInt(h.p2o3s || idx + 1, 1, 6),
      a2n3ger: 50,
      h2p: toInt64Str(finalHp),
      m2a3php: toInt64Str(hp),
      j2o3b: meta.job,
      s2k3inid: 0,
      b2u3ff_list: [],
      b2o3ss: 0,
      m2t3ype: 1,
      s2h3ow_type: 0,
      e2x3tra_attr: [],
      l2o3ver_units: [],
    };
  };
  const buildBeastUnit = (b, idx) => ({
    i2d: 9000 + idx + 1,
    b2a3seid: Math.max(1, toNum(b.b2a3se_id, 4001)),
    n2a3me: getBeastName(ctx.config, b.b2a3se_id),
    s2t3age: 1,
    l2e3v: 10,
    s2t3ar: clampInt(b.s2t3ar || 3, 1, 255),
    s2t3and: clampInt(b.p2o3s || idx + 1, 1, 6),
    a2n3ger: 0,
    h2p: toInt64Str(1),
    m2a3php: toInt64Str(1),
    j2o3b: 0,
    s2k3inid: 0,
    b2u3ff_list: [],
    b2o3ss: 0,
    m2t3ype: 2,
    s2h3ow_type: 0,
    e2x3tra_attr: [],
    l2o3ver_units: [],
  });
  const buildUnitStat = (h, group, idx, alive) => {
    const meta = getHeroMeta(ctx.config, h.b2a3se_id);
    const baseFc = Math.max(500, toNum(h.f2c, 5000));
    const dmgMul = group === (win ? 1 : 2) ? 1.15 : 0.85;
    const dmg = Math.round(baseFc * (0.9 + seededRand(`${seed}:dmg:${group}`, idx) * 0.6) * dmgMul);
    const taken = Math.round(baseFc * (0.5 + seededRand(`${seed}:tkn:${group}`, idx) * 0.5) * (alive ? 0.7 : 1.1));
    const heal = meta.job === 4 ? Math.round(baseFc * 0.45) : Math.round(baseFc * 0.12);
    return {
      i2d: Math.max(1, toNum(h.i2d, idx + 1)),
      g2r3oup: group,
      t2y3pe: 1,
      b2a3se_id: Math.max(1, toNum(h.b2a3se_id, 105010)),
      n2a3me: meta.name,
      s2t3age: clampInt(h.s2t3age, 0, 32767),
      l2e3v: clampInt(h.l2e3vel || 300, 1, 32767),
      s2t3ar: clampInt(h.s2t3ar || 8, 1, 255),
      i2s3_die: alive ? 0 : 1,
      s2t3at: [
        { k: 1, v: toInt64Str(dmg) },
        { k: 2, v: toInt64Str(taken) },
        { k: 3, v: toInt64Str(heal) },
      ],
      r2e3alm: meta.realm,
      j2x3_list: group === 1 ? jxStatList : [],
      g2e3ar_list: [],
    };
  };
  const selfUnits = [
    ...selfLineup.map((h, i) => buildBattleUnit(h, 1, i, win || i === 0)),
    ...selfActiveBeasts.map((b, i) => buildBeastUnit(b, i)),
  ];
  const enemyUnits = enemyLineup.map((h, i) => buildBattleUnit(h, 2, i, !win || i === 0));
  const p2Stat = [
    ...selfLineup.map((h, i) => buildUnitStat(h, 1, i, win || i === 0)),
    ...enemyLineup.map((h, i) => buildUnitStat(h, 2, i, !win || i === 0)),
  ];

  const resultPayload = {
    r2e3sult: win ? 1 : 2,
    o2l3d_step: oldStep,
    o2l3d_honour: oldHonour,
    o2l3d_rank: oldRank,
    n2o3w_step: st.stageStep,
    n2o3w_honour: st.stageHonour,
    n2o3w_rank: newRank,
    d2a3ily_honour: st.dailyHonour,
    w2i3n_count: st.winCount,
    f2a3il_count: st.failCount,
    o2b3jects: [
      {
        i2d: toInt64Str(brief.id),
        g2r3oup: 1,
        s2e3rver_id: SERVER_ID,
        n2a3me: brief.name,
        s2e3x: brief.sex,
        h2e3ros: selfUnits,
        s2h3ow: buildShowStr(ctx.player),
        r2e3lation: 0,
      },
      {
        i2d: toInt64Str(enemy.enemyId),
        g2r3oup: 2,
        s2e3rver_id: enemy.enemyServer,
        n2a3me: enemy.enemyName,
        s2e3x: 1,
        h2e3ros: enemyUnits,
        s2h3ow: [],
        r2e3lation: 0,
      },
    ],
    p2_3stat: p2Stat,
    r2e3play_id: toInt64Str(replayId),
    emy_rank: oldRank,
    emy_score: oldHonour,
    flag: 1,
    r2o3und_max: clampInt(toNum(sim?.roundMax, 20), 1, 30),
    r2o3und_end: clampInt(toNum(sim?.roundEnd, 3), 1, 30),
    now_score: st.stageHonour,
    old_score: oldHonour,
  };

  st.lastBattleResult = resultPayload;
  st.matchEnemy = null;

  const maxWin = Math.max(1, toNum(getDoorConst(ctx.config, 6, 12), 12));
  const maxFail = Math.max(1, toNum(getDoorConst(ctx.config, 7, 4), 4));
  let runEnded = false;
  if (st.winCount >= maxWin || st.failCount >= maxFail) {
    st.lastBattleAward = {
      winCount: st.winCount,
      failCount: st.failCount,
      score: st.stageHonour,
      stageId: STAGE_ID,
      settled: false,
    };
    if (winAwardRow?.a2w3ard) grantItems(ctx, parseItems(winAwardRow.a2w3ard));
    st.race = 0;
    runEnded = true;
  }

  return { resultPayload, runEnded };
}

export function createJxjzHandlers(protocol) {
  return [
    {
      id: 31700,
      status: "implemented",
      note: "极境决战主信息（赛季时间、段位、货币、排名）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const bounds = cycleBounds(nowSec(ctx), 7);
        const pos = computeRankPos(db, brief.id);
        const guildPos = computeGuildRankPos(db, brief.guildId);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31700, {
          s2t3age_id: STAGE_ID,
          s2t3art_time: bounds.start,
          o2v3er_time: bounds.over,
          r2a3ce: st.race,
          m2o3ney: st.money,
          s2h3op_level: st.shopLevel,
          d2a3ily_honour: st.dailyHonour,
          s2t3age_honour: st.stageHonour,
          s2t3age_step: st.stageStep,
          h2e3ro_select: st.heroSelect,
          r2a3nk: clampInt(pos, 0, 255),
          w2i3n_count: st.winCount,
          f2a3il_count: st.failCount,
          s2t3ep_list: st.claimedSteps.map((s) => ({ s2t3ep: s })),
          j2x3_list: st.jxList,
          l2e3gend_hero: 0,
          l2e3gend_beast: 0,
          h2e3ro_turn: st.heroTurn,
          pos,
          guild_pos: guildPos,
          open_day: bounds.openDay,
        });
      },
    },
    {
      id: 31701,
      status: "implemented",
      note: "报名极境决战（扣除 a4r5ena_door_cfg[1][31] 门票）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race === 1) {
          return fillReply(protocol, 31701, { r2a3ce: 1, c2o3de: 0, m2s3g: "已报名" });
        }
        const cost = parseItems(getDoorConst(ctx.config, 31, "[{20300002,30}]"));
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 31701, { r2a3ce: 0, c2o3de: 0, m2s3g: "报名门票不足" });
        }
        st.race = 1;
        st.money = toNum(getDoorConst(ctx.config, 9, 100), 100);
        st.shopLevel = 1;
        st.shopExp = 0;
        st.winCount = 0;
        st.failCount = 0;
        st.heroSelect = 0;
        st.heroTurn = 1;
        st.heroes = [];
        st.beasts = [];
        st.jxList = [];
        st.matchEnemy = null;
        st.pendingJxRand = [];
        st.pendingBeastRand = [];
        if (st.lastBattleAward) st.lastBattleAward.settled = true;
        st.pendingHeroChoices = rollHeroChoices(ctx.config, 1, `${nowSec(ctx)}:${safePlayerBrief(ctx.player).id}:init`);
        st.shopGoods = rollShopGoods(ctx.config, 1, [], `${nowSec(ctx)}:${safePlayerBrief(ctx.player).id}:s0`);
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31701, { r2a3ce: 1, c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31702,
      status: "implemented",
      note: "查询自己或他人极境阵容",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const selfId = safePlayerBrief(ctx.player).id;
        const pid = toNum(ctx.data?.p2l3ayer_id, 0) || selfId;
        const snap = pid === selfId ? { heroes: st.heroes, beasts: st.beasts, jxList: st.jxList } : db.jxjz.snapshots[String(pid)];
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31702, {
          p2l3ayer_id: toInt64Str(pid),
          h2e3ro_list: snap?.heroes || [],
          b2e3ast_list: snap?.beasts || [],
          j2x3_list: snap?.jxList || [],
        });
      },
    },
    {
      id: 31703,
      status: "implemented",
      note: "获取极境开局自选英雄候选列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const maxSel = Math.max(1, toNum(getDoorConst(ctx.config, 4, 1), 1));
        if (st.race !== 1 || st.heroSelect >= maxSel) {
          return fillReply(protocol, 31703, {
            h2e3ro_select: st.heroSelect,
            h2e3ro_turn: st.heroTurn,
            l2i3st: [],
            c2o3de: 0,
            m2s3g: st.race !== 1 ? "未报名" : "已完成初始英雄选择",
          });
        }
        const turn = clampInt(toNum(ctx.data?.h2e3ro_turn, st.heroTurn) || 1, 1, 10);
        if (st.pendingHeroChoices.length === 0) {
          st.pendingHeroChoices = rollHeroChoices(ctx.config, turn, `${nowSec(ctx)}:${safePlayerBrief(ctx.player).id}`);
        }
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31703, {
          h2e3ro_select: st.heroSelect,
          h2e3ro_turn: st.heroTurn,
          l2i3st: st.pendingHeroChoices,
          c2o3de: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 31704,
      status: "implemented",
      note: "选择或跳过极境初始英雄",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const maxSel = Math.max(1, toNum(getDoorConst(ctx.config, 4, 1), 1));
        const maxRounds = Math.max(1, toNum(getDoorConst(ctx.config, 3, 3), 3));
        if (st.race !== 1 || st.heroSelect >= maxSel) {
          return fillReply(protocol, 31704, {
            c2o3de: 0,
            m2s3g: "当前不可选择英雄",
            b2a3se_id: 0,
            h2e3ro_list: st.heroes,
            h2e3ro_select: st.heroSelect,
            h2e3ro_turn: st.heroTurn,
          });
        }
        const baseId = toNum(ctx.data?.b2a3se_id, 0);
        if (baseId === 0) {
          if (st.heroTurn + (maxSel - st.heroSelect) > maxRounds) {
            return fillReply(protocol, 31704, {
              c2o3de: 0,
              m2s3g: "最后一轮不可跳过",
              b2a3se_id: 0,
              h2e3ro_list: st.heroes,
              h2e3ro_select: st.heroSelect,
              h2e3ro_turn: st.heroTurn,
            });
          }
          st.heroTurn += 1;
          st.pendingHeroChoices = rollHeroChoices(ctx.config, st.heroTurn, `${nowSec(ctx)}:${safePlayerBrief(ctx.player).id}`);
        } else {
          const picked = st.pendingHeroChoices.find((h) => h.b2a3se_id === baseId);
          if (!picked) {
            return fillReply(protocol, 31704, {
              c2o3de: 0,
              m2s3g: "不在当前候选英雄中",
              b2a3se_id: baseId,
              h2e3ro_list: st.heroes,
              h2e3ro_select: st.heroSelect,
              h2e3ro_turn: st.heroTurn,
            });
          }
          const star = toNum(picked.s2t3ar, 8);
          const stage = toNum(picked.s2t3age, 5);
          const uid = allocHeroUid(db);
          st.heroes.push(buildHeroObject(uid, baseId, star, 300, stage, st.heroes.length < 3 ? st.heroes.length + 1 : 0));
          st.heroSelect += 1;
          st.heroTurn += 1;
          st.pendingHeroChoices = [];
          if (st.shopGoods.length === 0) {
            st.shopGoods = rollShopGoods(ctx.config, st.shopLevel, [], `${nowSec(ctx)}:${uid}`);
          }
        }
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31704, {
          c2o3de: 1,
          m2s3g: "ok",
          b2a3se_id: baseId,
          h2e3ro_list: st.heroes,
          h2e3ro_select: st.heroSelect,
          h2e3ro_turn: st.heroTurn,
        });
      },
    },
    {
      id: 31705,
      status: "implemented",
      note: "极境酒馆商店信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.shopGoods.length === 0) {
          st.shopGoods = rollShopGoods(ctx.config, st.shopLevel, [], `${nowSec(ctx)}:open`);
        }
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31705, {
          m2o3ney: st.money,
          s2h3op_level: st.shopLevel,
          g2o3ods: st.shopGoods,
          e2x3p: st.shopExp,
        });
      },
    },
    {
      id: 31706,
      status: "implemented",
      note: "刷新极境酒馆（扣除局内金币，保留锁定槽位）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31706, { c2o3de: 0, m2s3g: "未报名" });
        const cost = Math.max(0, toNum(getPubCfg(ctx.config, st.shopLevel).r2e3fresh_cost, 20));
        if (st.money < cost) return fillReply(protocol, 31706, { c2o3de: 0, m2s3g: "局内金币不足" });
        st.money -= cost;
        st.shopGoods = rollShopGoods(ctx.config, st.shopLevel, st.shopGoods, `${nowSec(ctx)}:${st.money}`);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31706, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31707,
      status: "implemented",
      note: "升级极境酒馆经验/等级",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const maxLv = Math.max(1, toNum(getDoorConst(ctx.config, 27, 4), 4));
        if (st.race !== 1) return fillReply(protocol, 31707, { c2o3de: 0, m2s3g: "未报名" });
        if (st.shopLevel >= maxLv) return fillReply(protocol, 31707, { c2o3de: 0, m2s3g: "酒馆已满级" });
        const expPer = Math.max(1, toNum(getDoorConst(ctx.config, 24, 1), 1));
        const costPer = Math.max(1, toNum(getDoorConst(ctx.config, 26, 50), 50));
        const lvCost = Math.ceil(costPer / expPer);
        if (st.money < lvCost) return fillReply(protocol, 31707, { c2o3de: 0, m2s3g: "局内金币不足" });
        st.money -= lvCost;
        addShopExp(st, ctx.config, lvCost);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31707, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31708,
      status: "implemented",
      note: "购买酒馆英雄并自动触发同星升星合成",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const gid = toNum(ctx.data?.g2o3ods_id, 0);
        if (st.race !== 1) return fillReply(protocol, 31708, { c2o3de: 0, m2s3g: "未报名", g2o3ods_id: gid });
        const slot = st.shopGoods.find((g) => g.g2o3ods_id === gid && g.i2s3_buy !== 1);
        if (!slot || slot.i2s3_buy === 1) {
          return fillReply(protocol, 31708, { c2o3de: 0, m2s3g: "商品不可购买", g2o3ods_id: gid });
        }
        const cfgRow = getGoodsPool(ctx.config)[String(gid)];
        const price = Math.max(0, toNum(cfgRow?.p2r3ice, 50));
        if (st.money < price) {
          return fillReply(protocol, 31708, { c2o3de: 0, m2s3g: "局内金币不足", g2o3ods_id: gid });
        }
        st.money -= price;
        slot.i2s3_buy = 1;
        const uid = allocHeroUid(db);
        const maxHero = toNum(getPubCfg(ctx.config, st.shopLevel).m2a3x_hero, 3);
        const usedPos = new Set(st.heroes.map((h) => h.p2o3s).filter((p) => p > 0));
        let pos = 0;
        for (let p = 1; p <= maxHero; p++) {
          if (!usedPos.has(p)) { pos = p; break; }
        }
        st.heroes.push(buildHeroObject(uid, slot.b2a3se_id, slot.s2t3ar, slot.l2e3vel, slot.s2t3age, pos));
        applyMergeRules(st, ctx.config, 1);
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31708, { c2o3de: 1, m2s3g: "ok", g2o3ods_id: gid });
      },
    },
    {
      id: 31709,
      status: "implemented",
      note: "锁定或解锁酒馆商品槽位",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const pos = toNum(ctx.data?.p2o3s, 0);
        const type = toNum(ctx.data?.t2y3pe, 0) === 1 ? 1 : 0;
        const slot = st.shopGoods.find((g) => g.p2o3s === pos);
        if (!slot) return fillReply(protocol, 31709, { c2o3de: 0, m2s3g: "槽位不存在", p2o3s: pos, t2y3pe: type });
        slot.i2s3_lock = type;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31709, { c2o3de: 1, m2s3g: "ok", p2o3s: pos, t2y3pe: type });
      },
    },
    {
      id: 31710,
      status: "implemented",
      note: "保存极境英雄与魔宠布阵",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const maxHero = toNum(getPubCfg(ctx.config, st.shopLevel).m2a3x_hero, 3);
        const maxBeast = toNum(getPubCfg(ctx.config, st.shopLevel).m2a3x_beast, 3);
        const posList = Array.isArray(ctx.data?.p2o3s_list) ? ctx.data.p2o3s_list : [];
        const beastList = Array.isArray(ctx.data?.b2e3ast_list) ? ctx.data.b2e3ast_list : [];
        if (posList.length > maxHero || beastList.length > maxBeast) {
          return fillReply(protocol, 31710, { c2o3de: 0, m2s3g: "超出当前可上阵数量上限" });
        }
        const usedHeroPos = new Set();
        const usedHeroIds = new Set();
        for (const entry of posList) {
          const hid = toNum(entry.i2d, 0);
          const pos = clampInt(entry.p2o3s, 1, 6);
          if (!st.heroes.some((h) => h.i2d === hid) || usedHeroIds.has(hid) || usedHeroPos.has(pos)) {
            return fillReply(protocol, 31710, { c2o3de: 0, m2s3g: "英雄布阵参数无效" });
          }
          usedHeroIds.add(hid);
          usedHeroPos.add(pos);
        }
        const usedBeastPos = new Set();
        const usedBeastIds = new Set();
        for (const entry of beastList) {
          const bid = toNum(entry.b2a3se_id, 0);
          const pos = clampInt(entry.p2o3s, 1, 6);
          if (!st.beasts.some((b) => b.b2a3se_id === bid) || usedBeastIds.has(bid) || usedBeastPos.has(pos)) {
            return fillReply(protocol, 31710, { c2o3de: 0, m2s3g: "魔宠布阵参数无效" });
          }
          usedBeastIds.add(bid);
          usedBeastPos.add(pos);
        }
        for (const h of st.heroes) h.p2o3s = 0;
        for (const entry of posList) {
          const hero = st.heroes.find((h) => h.i2d === toNum(entry.i2d, 0));
          if (hero) hero.p2o3s = clampInt(entry.p2o3s, 1, 6);
        }
        for (const b of st.beasts) b.p2o3s = 0;
        for (const entry of beastList) {
          const beast = st.beasts.find((b) => b.b2a3se_id === toNum(entry.b2a3se_id, 0));
          if (beast) beast.p2o3s = clampInt(entry.p2o3s, 1, 6);
        }
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31710, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31711,
      status: "implemented",
      note: "发起极境匹配（返回自身预览并推送 31712 对手信息）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31711, { c2o3de: 0, m2s3g: "未报名" });
        const brief = safePlayerBrief(ctx.player);
        st.matchEnemy = buildEnemyPreview(ctx, st, `${nowSec(ctx)}:${brief.id}:${st.winCount}`);
        const selfFc = totalLineupFc(st, brief.fc);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        if (typeof ctx.send === "function" && protocol.s1toc2.has(31712)) {
          ctx.send(31712, fillReply(protocol, 31712, {
            c2o3unt_down: 0,
            e2n3emy_fc: toInt64Str(st.matchEnemy.enemyFc),
            e2n3emy_name: st.matchEnemy.enemyName,
            e2n3emy_step: st.matchEnemy.enemyStep,
            e2n3emy_officer: st.matchEnemy.enemyOfficer,
            e2n3emy_server: st.matchEnemy.enemyServer,
            e2n3emy_show: [],
            c2o3de: 1,
            m2s3g: "ok",
          }));
        }

        return fillReply(protocol, 31711, {
          s2e3lf_fc: toInt64Str(selfFc),
          s2e3lf_name: brief.name,
          s2e3lf_step: st.stageStep,
          s2e3lf_officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
          s2e3lf_show: buildShowStr(ctx.player),
          c2o3de: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 31712,
      status: "implemented",
      note: "查询当前匹配到的极境对手信息",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (!st.matchEnemy) {
          st.matchEnemy = buildEnemyPreview(ctx, st, `${nowSec(ctx)}:${safePlayerBrief(ctx.player).id}`);
        }
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31712, {
          c2o3unt_down: 0,
          e2n3emy_fc: toInt64Str(st.matchEnemy.enemyFc),
          e2n3emy_name: st.matchEnemy.enemyName,
          e2n3emy_step: st.matchEnemy.enemyStep,
          e2n3emy_officer: st.matchEnemy.enemyOfficer,
          e2n3emy_server: st.matchEnemy.enemyServer,
          e2n3emy_show: [],
          c2o3de: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 31713,
      status: "implemented",
      note: "确认极境战斗并结算胜负/金币/荣誉/战报（同时推送 31714）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31713, { c2o3de: 0, m2s3g: "未报名" });
        const { resultPayload, runEnded } = settleJxjzBattle(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        if (typeof ctx.send === "function" && protocol.s1toc2.has(31714)) {
          ctx.send(31714, fillReply(protocol, 31714, resultPayload));
        }
        if (runEnded && typeof ctx.send === "function" && protocol.s1toc2.has(31729)) {
          ctx.send(31729, fillReply(protocol, 31729, {
            w2i3n_count: st.lastBattleAward.winCount,
            f2a3il_count: st.lastBattleAward.failCount,
            score: st.lastBattleAward.score,
            stage_id: STAGE_ID,
          }));
        }
        return fillReply(protocol, 31713, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31714,
      status: "implemented",
      note: "极境战斗结果与单位战报统计快照（随 31713 推送，直调返回最近一次持久化战报）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31714, st.lastBattleResult || {
          r2e3sult: 0,
          o2l3d_step: st.stageStep,
          o2l3d_honour: st.stageHonour,
          n2o3w_step: st.stageStep,
          n2o3w_honour: st.stageHonour,
          d2a3ily_honour: st.dailyHonour,
          w2i3n_count: st.winCount,
          f2a3il_count: st.failCount,
          o2b3jects: [],
          p2_3stat: [],
        });
      },
    },
    {
      id: 31715,
      status: "implemented",
      note: "随机生成 3 个将星/符文选项",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31715, { j2x3_rand: [] });
        const keys = Object.keys(getJxPool(ctx.config)).map((k) => toNum(k, 0)).filter((n) => n > 0);
        const pick = pickDistinct(keys, 3, `${nowSec(ctx)}:${st.winCount}:${st.jxList.length}:jx`);
        st.pendingJxRand = pick;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31715, { j2x3_rand: pick.map((id) => ({ b2a3se_id: id })) });
      },
    },
    {
      id: 31716,
      status: "implemented",
      note: "选择将星/符文并加入或升星",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const jxId = toNum(ctx.data?.j2x3_id, 0);
        if (st.race !== 1) {
          return fillReply(protocol, 31716, { j2x3_id: jxId, c2o3de: 0, m2s3g: "未报名", j2x3_list: st.jxList });
        }
        if (!st.pendingJxRand.includes(jxId)) {
          return fillReply(protocol, 31716, { j2x3_id: jxId, c2o3de: 0, m2s3g: "不在当前候选将星中", j2x3_list: st.jxList });
        }
        const existing = st.jxList.find((j) => j.b2a3se_id === jxId);
        // 对齐 a4r5ena_door_cfg[4] type=3 与客户端 bc1p31715r：将星 1 -> 3 -> 5
        if (existing) existing.s2t3ar = Math.min(5, existing.s2t3ar + 2);
        else st.jxList.push({ b2a3se_id: jxId, s2t3ar: 1 });
        st.pendingJxRand = [];
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31716, { j2x3_id: jxId, c2o3de: 1, m2s3g: "ok", j2x3_list: st.jxList });
      },
    },
    {
      id: 31717,
      status: "implemented",
      note: "随机生成 3 个魔宠选项",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31717, { b2e3ast_rand: [] });
        const ids = getBeastBaseIds(ctx.config);
        const pick = pickDistinct(ids, 3, `${nowSec(ctx)}:${st.winCount}:${st.beasts.length}:bs`);
        st.pendingBeastRand = pick;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31717, { b2e3ast_rand: pick.map((id) => ({ b2a3se_id: id })) });
      },
    },
    {
      id: 31718,
      status: "implemented",
      note: "选择魔宠并自动触发同星升星合成",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const bid = toNum(ctx.data?.b2e3ast_id, 0);
        if (st.race !== 1) {
          return fillReply(protocol, 31718, { b2e3ast_id: bid, c2o3de: 0, m2s3g: "未报名", b2e3ast_list: st.beasts });
        }
        if (!st.pendingBeastRand.includes(bid)) {
          return fillReply(protocol, 31718, { b2e3ast_id: bid, c2o3de: 0, m2s3g: "不在当前候选魔宠中", b2e3ast_list: st.beasts });
        }
        const usedBeastPos = new Set(st.beasts.map((b) => toNum(b.p2o3s, 0)).filter((p) => p > 0));
        let bPos = 0;
        for (let p = 1; p <= 3; p++) {
          if (!usedBeastPos.has(p)) { bPos = p; break; }
        }
        st.beasts.push({ b2a3se_id: bid, s2t3ar: 3, p2o3s: bPos });
        applyMergeRules(st, ctx.config, 2);
        st.pendingBeastRand = [];
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31718, {
          b2e3ast_id: bid,
          c2o3de: 1,
          m2s3g: "ok",
          b2e3ast_list: st.beasts.map((b) => ({ b2a3se_id: b.b2a3se_id, s2t3ar: b.s2t3ar })),
        });
      },
    },
    {
      id: 31719,
      status: "implemented",
      note: "领取极境段位奖励（幂等校验，发放 a4r5ena_door_cfg[12] 奖励）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const step = toNum(ctx.data?.s2t3ep, 0);
        const cfg = getDanMap(ctx.config)[String(step)];
        if (!cfg || !cfg.a2w3ard) {
          return fillReply(protocol, 31719, { c2o3de: 0, m2s3g: "该段位无奖励", s2t3ep: step });
        }
        if (st.claimedSteps.includes(step)) {
          return fillReply(protocol, 31719, { c2o3de: 0, m2s3g: "已领取", s2t3ep: step });
        }
        if (st.stageHonour < toNum(cfg.h2o3nour_min, 0)) {
          return fillReply(protocol, 31719, { c2o3de: 0, m2s3g: "荣誉值不足", s2t3ep: step });
        }
        st.claimedSteps.push(step);
        grantItems(ctx, parseItems(cfg.a2w3ard));
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31719, { c2o3de: 1, m2s3g: "ok", s2t3ep: step });
      },
    },
    {
      id: 31720,
      status: "implemented",
      note: "极境战报列表",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureJxjzState(ctx, db);
        const type = toNum(ctx.data?.t2y3pe, 0);
        const logs = db.jxjz.logs[String(safePlayerBrief(ctx.player).id)] || [];
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31720, {
          t2y3pe: type,
          l2o3g_list: logs.map((l) => ({
            r2e3cord_id: toInt64Str(l.recordId),
            t2i3me: l.time,
            r2e3sult: l.result,
            a2t3k_id: toInt64Str(l.atkId),
            a2t3k_server: l.atkServer,
            a2t3k_name: l.atkName,
            a2t3k_rank: l.atkRank,
            a2t3k_level: l.atkLevel,
            a2t3k_step: l.atkStep,
            a2t3k_show: l.atkShow || [],
            e2n3emy_id: toInt64Str(l.enemyId),
            e2n3emy_server: l.enemyServer,
            e2n3emy_name: l.enemyName,
            e2n3emy_rank: l.enemyRank,
            e2n3emy_level: l.enemyLevel,
            e2n3emy_step: l.enemyStep,
            e2n3emy_show: l.enemyShow || [],
          })),
        });
      },
    },
    {
      id: 31721,
      status: "implemented",
      note: "放弃当前极境挑战并结算战报摘要",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31721, { c2o3de: 0, m2s3g: "当前未报名" });
        st.lastBattleAward = {
          winCount: st.winCount,
          failCount: st.failCount,
          score: st.stageHonour,
          stageId: STAGE_ID,
          settled: true,
        };
        st.race = 0;
        st.heroes = [];
        st.beasts = [];
        st.jxList = [];
        st.shopGoods = [];
        st.pendingHeroChoices = [];
        st.pendingJxRand = [];
        st.pendingBeastRand = [];
        st.matchEnemy = null;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31721, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 31722,
      status: "implemented",
      note: "极境任务进度列表（a4r5ena_door_cfg[19]）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const tasks = Object.values(getDoorCfg(ctx.config)?.["19"] || {}).filter(
          (t) => toNum(t.s2t3age_id, 0) === STAGE_ID
        );
        const groups = new Map();
        for (const t of tasks) {
          const g = toNum(t.g2r3oup, 0);
          if (!groups.has(g)) groups.set(g, { g2r3oup: g, p2r3ogress: toNum(st.taskProgress[g], 0), g2a3in_list: [] });
          if (st.claimedTasks.includes(toNum(t.i2d, 0))) {
            groups.get(g).g2a3in_list.push({ i2d: toNum(t.i2d, 0) });
          }
        }
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31722, { p2r3ogress_list: [...groups.values()] });
      },
    },
    {
      id: 31723,
      status: "implemented",
      note: "领取极境任务奖励（幂等防刷，真实发放道具）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const tid = toNum(ctx.data?.t2a3sk_id, 0);
        const task = getDoorCfg(ctx.config)?.["19"]?.[String(tid)];
        if (!task || toNum(task.s2t3age_id, 0) !== STAGE_ID) {
          return fillReply(protocol, 31723, { c2o3de: 0, m2s3g: "任务不存在", t2a3sk_id: tid });
        }
        if (st.claimedTasks.includes(tid)) {
          return fillReply(protocol, 31723, { c2o3de: 0, m2s3g: "已领取", t2a3sk_id: tid });
        }
        const prog = toNum(st.taskProgress[toNum(task.g2r3oup, 0)], 0);
        if (prog < toNum(task.c2o3unt, 1)) {
          return fillReply(protocol, 31723, { c2o3de: 0, m2s3g: "任务未完成", t2a3sk_id: tid });
        }
        st.claimedTasks.push(tid);
        grantItems(ctx, parseItems(task.a2w3ard));
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31723, { c2o3de: 1, m2s3g: "ok", t2a3sk_id: tid });
      },
    },
    {
      id: 31724,
      status: "implemented",
      note: "出售局内英雄换取极境金币",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        if (st.race !== 1) return fillReply(protocol, 31724, { c2o3de: 0, m2s3g: "未报名", m2o3ney: st.money });
        const list = Array.isArray(ctx.data?.h2e3ro_list) ? ctx.data.h2e3ro_list : [];
        if (list.length === 0) return fillReply(protocol, 31724, { c2o3de: 0, m2s3g: "未选择英雄", m2o3ney: st.money });
        const ratio = toNum(getDoorConst(ctx.config, 30, 6000), 6000) || 6000;
        const poolRows = Object.values(getGoodsPool(ctx.config));
        let sold = 0;
        let blockedDeployed = 0;
        for (const it of list) {
          const uid = toNum(it.i2d, 0);
          const idx = st.heroes.findIndex((h) => h.i2d === uid);
          if (idx < 0) continue;
          const h = st.heroes[idx];
          if (toNum(h.p2o3s, 0) > 0) {
            blockedDeployed++;
            continue;
          }
          const cfgRow = poolRows.find((r) => toNum(r.b2a3se_id, 0) === h.b2a3se_id && toNum(r.s2t3ar, 8) === h.s2t3ar)
            || poolRows.find((r) => toNum(r.b2a3se_id, 0) === h.b2a3se_id);
          const price = toNum(cfgRow?.p2r3ice, 50);
          st.money += Math.max(1, Math.floor((price * ratio) / 10000));
          st.heroes.splice(idx, 1);
          sold++;
        }
        if (sold === 0) {
          return fillReply(protocol, 31724, {
            c2o3de: 0,
            m2s3g: blockedDeployed > 0 ? "上阵中的英雄不可出售" : "未找到可出售英雄",
            m2o3ney: st.money,
          });
        }
        syncRanking(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31724, { c2o3de: 1, m2s3g: "ok", m2o3ney: st.money });
      },
    },
    {
      id: 31726,
      status: "partial",
      note: "极境礼包列表（配置缺礼包表，提供可扣费限购的本地礼包目录）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31726, {
          list: JXJZ_GIFTS.map((g) => ({
            ...g,
            count: clampInt(st.giftBuy[String(g.gift_id)], 0, 127),
          })),
        });
      },
    },
    {
      id: 31727,
      status: "partial",
      note: "购买极境礼包（真实扣除星钻并发放道具、校验限购）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const gid = toNum(ctx.data?.gift_id, 0);
        const g = JXJZ_GIFTS.find((x) => x.gift_id === gid);
        if (!g) return fillReply(protocol, 31727, { code: 0, msg: "礼包不存在", gift_id: gid });
        const bought = toNum(st.giftBuy[String(gid)], 0);
        if (bought >= g.limit) return fillReply(protocol, 31727, { code: 0, msg: "已达限购上限", gift_id: gid });
        const loss = g.loss.map((x) => ({ id: x.base_id, num: x.num }));
        if (!spendItems(ctx, loss)) return fillReply(protocol, 31727, { code: 0, msg: "星钻不足", gift_id: gid });
        grantItems(ctx, g.goods.map((x) => ({ id: x.base_id, num: x.num })));
        st.giftBuy[String(gid)] = bought + 1;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31727, { code: 1, msg: "ok", gift_id: gid });
      },
    },
    {
      id: 31728,
      status: "implemented",
      note: "公会成员极境战绩列表（只读查询社交公会）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        ensureJxjzState(ctx, db);
        const guild = readSocialGuild(ctx.store, ctx.player);
        saveGlobalDb(ctx.store, acc);
        if (!guild) return fillReply(protocol, 31728, { members: [] });
        const members = guild.members.map((m) => ({
          player_id: toInt64Str(m.playerId),
          name: m.name,
          sex: m.sex,
          lev: m.level,
          post: m.post,
          enter_time: m.enterTime,
          last_logout: m.lastLogout,
          status: m.status,
          value: m.value,
          daily_value: m.dailyValue,
          fc: toInt64Str(m.fc),
          active_lev: m.activeLev,
          show: m.show,
          officer: m.officer,
          score: toNum(db.jxjz.rankings[String(m.playerId)]?.honour, 0),
        }));
        return fillReply(protocol, 31728, { members });
      },
    },
    {
      id: 31729,
      status: "implemented",
      note: "最近一轮极境挑战结算摘要",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        saveGlobalDb(ctx.store, acc);
        const aw = st.lastBattleAward || { winCount: st.winCount, failCount: st.failCount, score: st.stageHonour, stageId: STAGE_ID };
        return fillReply(protocol, 31729, {
          w2i3n_count: aw.winCount,
          f2a3il_count: aw.failCount,
          score: aw.score,
          stage_id: aw.stageId || STAGE_ID,
        });
      },
    },
    {
      id: 31730,
      status: "implemented",
      note: "极境多倍结算确认（按倍数扣除门票并按胜场奖励配置发放）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureJxjzState(ctx, db);
        const mutNum = toNum(ctx.data?.mut_num, 0);
        const maxMut = Math.max(1, toNum(getDoorConst(ctx.config, 33, 5), 5));
        if (mutNum < 0 || mutNum > maxMut) {
          return fillReply(protocol, 31730, { c2o3de: 0, m2s3g: "倍数超出范围" });
        }
        const aw = st.lastBattleAward;
        if (!aw || aw.settled) {
          return fillReply(protocol, 31730, { c2o3de: 0, m2s3g: "当前无可确认的结算" });
        }
        if (mutNum > 0) {
          const unitCost = parseItems(getDoorConst(ctx.config, 31, "[{20300002,30}]"));
          const cost = unitCost.map((c) => ({ id: c.id, num: c.num * mutNum }));
          if (!spendItems(ctx, cost)) {
            return fillReply(protocol, 31730, { c2o3de: 0, m2s3g: "报名门票不足" });
          }
          const winRow = Object.values(getDoorCfg(ctx.config)?.["9"] || {}).find(
            (r) => toNum(r.s2t3age_id, 0) === STAGE_ID && toNum(r.c2o3unt, 0) === toNum(aw.winCount, 0)
          );
          const reward = parseItems(winRow?.a2w3ard || "{20300201,1000}").map((r) => ({ id: r.id, num: r.num * mutNum }));
          grantItems(ctx, reward);
        }
        aw.settled = true;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31730, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
}
