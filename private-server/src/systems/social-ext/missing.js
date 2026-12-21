// Additional social/arena/union/chat-share protocols (33 handlers).
// CS-only 11603 and 11607 are registered directly in chat-ext.js (returning null, no S->C schema).
//
// Groups covered here:
//   - Chat share/cache (10): 11604, 11605, 11610, 11611, 11612, 11613, 11616, 11617, 11632, 11633
//   - Friend affinity/gift box (5): 15020, 15022, 15023, 15024, 15025
//   - Maze event ack compat (1, partial): 20207
//   - Arena extensions (6): 21605, 21608, 21611, 21612, 21613, 21615
//   - KFDan ticket purchase (1): 21714
//   - Union overview (1): 22000
//   - Union dungeon (6): 22021, 22022, 22024, 22025, 22026, 22027
//   - Push gifts / SDK consult (3, partial): 22100, 22102, 23813
import {
  toNum,
  clampInt,
  toInt64Str,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  grantItems,
  spendItems,
  parseGoodsStr,
  readConfig,
  registerHandlers,
} from "../ext-helpers.js";
import { ensureCore } from "../core/state.js";
import {
  loadExtDb,
  saveExtDb,
  readSocialDb,
  resolvePlayerSnapshot,
  getPlayerUnionPost,
  resolveUnionForPlayer,
  parseCostList,
} from "./shared.js";
import { getUnionBucket, syncUnionDaily, getUnionGuilds } from "./union-ext.js";

const PATH = "systems/social-ext/missing.js";
const SRV_UID = 1;

function safeHeroList(player) {
  const raw = player?.state?.core?.heroes?.list;
  if (!Array.isArray(raw)) return [];
  return raw.filter((h) => h && typeof h === "object");
}

function findHeroById(player, heroId) {
  const id = toNum(heroId, 0);
  if (!id) return null;
  const list = safeHeroList(player);
  return list.find((h) => toNum(h.i2d ?? h.id, 0) === id) || null;
}

function mapKV(arr, kField = "k", vField = "v") {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && typeof x === "object")
    .map((x) => ({
      [kField]: toNum(x[kField] ?? x.k ?? x.k2e3y ?? x.t2y3pe, 0),
      [vField]: toNum(x[vField] ?? x.v ?? x.v2a3lue, 0),
    }));
}

function buildHeroDetailWire(hero, player) {
  const myId = toNum(player?.id, 0);
  const myName = typeof player?.name === "string" && player.name ? player.name : `玩家${myId}`;
  return {
    i2d: toNum(hero.i2d ?? hero.id, 0),
    b2a3se_id: toNum(hero.b2a3se_id ?? hero.base_id, 0),
    s2t3age: toNum(hero.s2t3age ?? hero.stage, 0),
    l2e3vel: Math.max(1, toNum(hero.l2e3vel ?? hero.level, 1)),
    c2o3lor: toNum(hero.c2o3lor ?? hero.color, 0),
    c2a3reer: toNum(hero.c2a3reer ?? hero.career, 0),
    r2e3alm: toNum(hero.r2e3alm ?? hero.realm, 0),
    s2t3ar: Math.max(1, toNum(hero.s2t3ar ?? hero.star, 1)),
    f2c: toInt64Str(hero.f2c ?? 0),
    a2t3tr_list: mapKV(hero.a2t3tr_list, "k2e3y", "v2a3lue"),
    r2a3nk: toNum(hero.r2a3nk, 0),
    r2u3ne_list: Array.isArray(hero.r2u3ne_list)
      ? hero.r2u3ne_list
          .filter((r) => r && typeof r === "object")
          .map((r) => ({
            p2o3s: toNum(r.p2o3s, 0),
            r2u3ne_base_id: toNum(r.r2u3ne_base_id ?? r.b2a3se_id, 0),
            e2x3attr: mapKV(r.e2x3attr, "k", "v"),
          }))
      : [],
    p2l3ayer_name: myName,
    p2l3ayer_id: toInt64Str(myId),
    j2x3_list: Array.isArray(hero.j2x3_list)
      ? hero.j2x3_list
          .filter((j) => j && typeof j === "object")
          .map((j) => ({
            j2x3_id: toNum(j.j2x3_id ?? j.i2d, 0),
            p2o3s: toNum(j.p2o3s, 0),
            j2x3_star: toNum(j.j2x3_star ?? j.s2t3ar, 0),
          }))
      : [],
    l2i3nk_id: toNum(hero.l2i3nk_id, 0),
    l2i3nk_weapon: clampInt(hero.l2i3nk_weapon, 0, 127),
    g2e3ar_list: Array.isArray(hero.g2e3ar_list)
      ? hero.g2e3ar_list
          .filter((g) => g && typeof g === "object")
          .map((g) => ({
            g2e3ar_id: toNum(g.g2e3ar_id ?? g.i2d, 0),
            g2e3ar_pos: toNum(g.g2e3ar_pos ?? g.p2o3s, 0),
            g2e3ar_star: toNum(g.g2e3ar_star ?? g.s2t3ar, 0),
            g2e3ar_lev: toNum(g.g2e3ar_lev ?? g.l2e3vel, 0),
          }))
      : [],
    e2x3tra_attr: mapKV(hero.e2x3tra_attr, "k", "v"),
    y2h3_active: clampInt(hero.y2h3_active, 0, 127),
    y2h3_level: toNum(hero.y2h3_level, 0),
    y2h3_star: toNum(hero.y2h3_star, 0),
  };
}

function cacheKey(srvUid, cacheId) {
  return `${toNum(srvUid, SRV_UID)}:${toNum(cacheId, 0)}`;
}

// ---------------- Friend gift / affinity helpers ----------------

function getFriendGiftBucket(player) {
  const b = getBucket(player, "socialExt", "friendGift", () => ({
    level: 1,
    exp: 0,
    claimedLevels: [],
    boxId: 1,
    spot: 0,
    gifts: [],
  }));
  if (!Array.isArray(b.claimedLevels)) b.claimedLevels = [];
  if (!Array.isArray(b.gifts)) b.gifts = [];
  return b;
}

function friendBoxThreshold(boxId) {
  return Math.max(10, toNum(boxId, 1) * 10);
}

// ---------------- Arena helpers (mirrors battle/common.js state shape) ----------------

function getArenaCfg(config) {
  const cfg = readConfig(config, "a4r5ena_cfg") || {};
  const c1 = cfg["1"] || {};
  const val = (k, def) => {
    const rec = c1[k];
    if (!rec || typeof rec !== "object") return def;
    return rec.v2a3lue !== undefined ? rec.v2a3lue : (rec.v2a3l !== undefined ? rec.v2a3l : def);
  };
  return {
    basePoint: toNum(val("b2a3se_point", 1000), 1000),
    freeCount: toNum(val("f2r3ee_count", 5), 5),
    rankMax: Math.max(1, toNum(val("r2a3nk_max", 100), 100)),
    buyCost: parseCostList(val("b2u3y_challenge_cost", "[{1,20}]")),
    dailyBuyMax: Math.max(1, toNum(val("d2a3ily_buy_max_times", 10), 10)),
    dans: cfg["2"] && typeof cfg["2"] === "object" ? cfg["2"] : {},
    seasonAwards: cfg["3"] && typeof cfg["3"] === "object" ? cfg["3"] : {},
  };
}

function ensureSharedArena(player, acfg, ms) {
  const battle = getBucket(player, "battle", "arena", () => ({
    point: acfg.basePoint,
    rank: acfg.rankMax,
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
  }));
  const day = todayKey(ms);
  if (battle.day !== day) {
    battle.day = day;
    battle.dailyTimes = 0;
    battle.dailyWin = 0;
    battle.buyTimes = 0;
    battle.refreshCount = 0;
    battle.enemies = null;
  }
  battle.point = toNum(battle.point, acfg.basePoint);
  battle.rank = Math.max(1, toNum(battle.rank, acfg.rankMax));
  battle.dailyTimes = Math.max(0, toNum(battle.dailyTimes, 0));
  battle.buyTimes = Math.max(0, toNum(battle.buyTimes, 0));
  battle.totalTimes = Math.max(0, toNum(battle.totalTimes, 0));
  battle.totalWin = Math.max(0, toNum(battle.totalWin, 0));
  if (!Array.isArray(battle.history)) battle.history = [];
  return battle;
}

function getArenaExtBucket(player) {
  const b = getBucket(player, "socialExt", "arena", () => ({
    claimedAwards: [],
    claimedDanAwards: [],
    lastReadHistoryCount: 0,
  }));
  if (!Array.isArray(b.claimedAwards)) b.claimedAwards = [];
  if (!Array.isArray(b.claimedDanAwards)) b.claimedDanAwards = [];
  return b;
}

function getKfdanExtBucket(player) {
  const b = getBucket(player, "socialExt", "kfdan", () => ({
    day: "",
    buyTimes: 0,
  }));
  return b;
}

function getKfdanCfg(config) {
  const cfg = readConfig(config, "s4t5age_race_cfg") || {};
  const c1 = cfg["1"] || {};
  const rawCost = c1.m2a3tch_cost?.v2a3l ?? "[{1,20}]";
  const cost = parseCostList(rawCost);
  return {
    buyCost: cost.length > 0 ? cost : [{ id: 1, num: 20 }],
    dailyBuyMax: 20,
  };
}

// ---------------- Union dungeon helpers (g4u5ild_dungeon_cfg) ----------------

function getUnionDungeonCfg(config) {
  const cfg = readConfig(config, "g4u5ild_dungeon_cfg") || {};
  const c1 = cfg["1"] || {};
  const val = (k, def) => (c1[k] && c1[k].v2a3l !== undefined ? c1[k].v2a3l : def);
  const c5 = cfg["5"]?.["1"] || {};
  return {
    initId: Math.max(1, toNum(val("i2n3it_id", 1), 1)),
    maxInitId: Math.max(1, toNum(val("m2a3x_init_id", 300), 300)),
    freeTimes: Math.max(1, toNum(val("f2r3ee_times", 2), 2)),
    passLogMax: Math.max(1, toNum(val("p2a3ss_log", 15), 15)),
    buyMaxTimes: Math.max(1, toNum(c5.m2a3x_times, 1)),
    buyCost: parseCostList(c5.l2o3ss || "[{1,50}]"),
    stages: cfg["2"] && typeof cfg["2"] === "object" ? cfg["2"] : {},
  };
}

function stageMaxHp(stageId) {
  return Math.max(10000, toNum(stageId, 1) * 50000);
}

function ensureUnionDungeon(extDb, unionId, cfg) {
  const uk = String(unionId);
  if (!extDb.unionDungeons || typeof extDb.unionDungeons !== "object" || Array.isArray(extDb.unionDungeons)) {
    extDb.unionDungeons = {};
  }
  let dun = extDb.unionDungeons[uk];
  if (!dun || typeof dun !== "object") {
    const curId = cfg.initId;
    const maxHp = stageMaxHp(curId);
    dun = extDb.unionDungeons[uk] = {
      curId,
      hp: maxHp,
      maxHp,
      stageRanks: {},
      passLog: [],
    };
  }
  if (!dun.stageRanks || typeof dun.stageRanks !== "object") dun.stageRanks = {};
  if (!Array.isArray(dun.passLog)) dun.passLog = [];
  dun.curId = Math.max(cfg.initId, toNum(dun.curId, cfg.initId));
  dun.maxHp = Math.max(1, toNum(dun.maxHp, stageMaxHp(dun.curId)));
  dun.hp = Math.max(0, toNum(dun.hp, dun.maxHp));
  return dun;
}

function getUnionDungeonBucket(player) {
  const b = getBucket(player, "socialExt", "unionDungeon", () => ({
    day: "",
    usedTimes: 0,
    buyTimes: 0,
    isSkip: 0,
    claimedRewards: [],
  }));
  if (!Array.isArray(b.claimedRewards)) b.claimedRewards = [];
  return b;
}

function syncUnionDungeonDaily(ub, ms) {
  const day = todayKey(ms);
  if (ub.day !== day) {
    ub.day = day;
    ub.usedTimes = 0;
    ub.buyTimes = 0;
  }
}

function formatDunRankList(store, socialDb, rankMap) {
  if (!rankMap || typeof rankMap !== "object") return [];
  return Object.values(rankMap)
    .filter((r) => r && typeof r === "object" && toNum(r.playerId, 0) > 0)
    .sort((a, b) => toNum(b.hurt, 0) - toNum(a.hurt, 0) || toNum(a.playerId, 0) - toNum(b.playerId, 0))
    .slice(0, 50)
    .map((r, idx) => {
      const snap = resolvePlayerSnapshot(store, socialDb, r.playerId);
      return {
        p2l3ayer_id: toInt64Str(r.playerId),
        p2l3ayer_name: snap ? snap.name : String(r.name || `玩家${r.playerId}`),
        r2a3nk: clampInt(idx + 1, 1, 127),
        h2u3rt: toInt64Str(r.hurt),
        p2o3s_list: [],
        c2a3mp_list: [],
        m2a3x_hurt: toInt64Str(r.maxHurt ?? r.hurt),
        l2e3vel: snap ? snap.level : clampInt(r.level, 1, 32767),
        s2h3ow: [],
      };
    });
}

function getPushGiftBucket(player) {
  const b = getBucket(player, "socialExt", "pushGifts", () => ({
    gifts: [],
    showSign: 0,
    expireSec: 0,
  }));
  if (!Array.isArray(b.gifts)) b.gifts = [];
  return b;
}

export function registerMissing(dispatch, deps) {
  const { protocol } = deps;
  const defs = [
    // ---------- Chat share / cache protocols (10) ----------
    {
      id: 11604,
      status: "implemented",
      path: PATH,
      note: "创建英雄分组/部位分享缓存，写入 socialExtDb.shareCaches",
      fn: (ctx) => {
        const heroId = toNum(ctx.data?.h2e3ro_id, 0);
        const group = clampInt(ctx.data?.g2r3oup, 0, 255);
        const itemId = toNum(ctx.data?.i2d, 0);
        const hero = findHeroById(ctx.player, heroId);
        const baseId = hero ? toNum(hero.b2a3se_id ?? hero.base_id, 0) : itemId;
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        db.shareCaches[cacheKey(SRV_UID, cacheId)] = {
          kind: "groupItem",
          srvUid: SRV_UID,
          cacheId,
          ownerId: toNum(ctx.player?.id, 0),
          group,
          id: itemId,
          baseId,
          exAttr: hero ? mapKV(hero.e2x3tra_attr, "t2y3pe", "v2a3lue") : [],
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11604, {
          r2e3s: 1,
          m2s3g: "ok",
          b2a3se_id: baseId,
          s2r3v_id: SRV_UID,
          i2d: itemId,
          c2a3che_id: cacheId,
        });
      },
    },
    {
      id: 11605,
      status: "implemented",
      path: PATH,
      note: "读取 11604 创建的分享缓存",
      fn: (ctx) => {
        const zoneId = toNum(ctx.data?.z2o3ne_id, SRV_UID);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { db } = loadExtDb(ctx.store);
        const entry = db.shareCaches[cacheKey(zoneId, cacheId)];
        if (!entry || entry.kind !== "groupItem") {
          return fillReply(protocol, 11605, { r2e3s: 0, m2s3g: "分享已失效" });
        }
        return fillReply(protocol, 11605, {
          r2e3s: 1,
          m2s3g: "ok",
          g2r3oup: toNum(entry.group, 0),
          i2d: toNum(entry.id, 0),
          b2a3se_id: toNum(entry.baseId, 0),
          e2x3attr: Array.isArray(entry.exAttr) ? entry.exAttr : [],
        });
      },
    },
    {
      id: 11610,
      status: "implemented",
      path: PATH,
      note: "分享英雄到聊天频道并创建详情缓存",
      fn: (ctx) => {
        const heroId = toNum(ctx.data?.h2e3ro_id, 0);
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const hero = findHeroById(ctx.player, heroId);
        if (!hero) {
          return fillReply(protocol, 11610, {
            r2e3s: 0,
            m2s3g: "英雄不存在",
            h2e3ro_id: heroId,
            c2h3annel: channel,
          });
        }
        const detail = buildHeroDetailWire(hero, ctx.player);
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        db.shareCaches[cacheKey(SRV_UID, cacheId)] = {
          kind: "hero",
          srvUid: SRV_UID,
          cacheId,
          ownerId: toNum(ctx.player?.id, 0),
          channel,
          heroId,
          heroDetail: detail,
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11610, {
          r2e3s: 1,
          m2s3g: "ok",
          h2e3ro_id: heroId,
          s2r3v_uid: SRV_UID,
          c2a3che_id: cacheId,
          c2h3annel: channel,
          b2a3se_id: detail.b2a3se_id,
          l2e3vel: detail.l2e3vel,
          c2o3lor: detail.c2o3lor,
          c2a3reer: detail.c2a3reer,
          r2e3alm: detail.r2e3alm,
          s2t3ar: detail.s2t3ar,
          r2a3nk: detail.r2a3nk,
        });
      },
    },
    {
      id: 11611,
      status: "implemented",
      path: PATH,
      note: "读取 11610 分享的英雄详情缓存",
      fn: (ctx) => {
        const srvUid = toNum(ctx.data?.s2r3v_uid, SRV_UID);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { db } = loadExtDb(ctx.store);
        const entry = db.shareCaches[cacheKey(srvUid, cacheId)];
        if (!entry || entry.kind !== "hero" || !entry.heroDetail) {
          return fillReply(protocol, 11611, { r2e3s: 0, m2s3g: "分享已失效" });
        }
        return fillReply(protocol, 11611, {
          r2e3s: 1,
          m2s3g: "ok",
          i2d: toNum(entry.heroId, 0),
          h2e3ro_list: [entry.heroDetail],
        });
      },
    },
    {
      id: 11612,
      status: "implemented",
      path: PATH,
      note: "分享符文/道具到聊天频道并创建详情缓存",
      fn: (ctx) => {
        const itemId = toNum(ctx.data?.i2t3em_id, 0);
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        if (!itemId) {
          return fillReply(protocol, 11612, { r2e3s: 0, m2s3g: "道具不存在", c2h3annel: channel });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        const bagItem = Array.isArray(core?.bag?.items)
          ? core.bag.items.find((it) => it && (toNum(it.i2d ?? it.id, 0) === itemId || toNum(it.b2a3se_id, 0) === itemId))
          : null;
        const runeBaseId = bagItem ? toNum(bagItem.b2a3se_id ?? itemId, itemId) : itemId;
        const exAttr = bagItem && Array.isArray(bagItem.e2x3attr) ? mapKV(bagItem.e2x3attr, "k", "v") : [];
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        const ownerId = toNum(ctx.player?.id, 0);
        db.shareCaches[cacheKey(SRV_UID, cacheId)] = {
          kind: "rune",
          srvUid: SRV_UID,
          cacheId,
          ownerId,
          ownerName: ctx.player?.name || `玩家${ownerId}`,
          channel,
          itemId,
          runeBaseId,
          exAttr,
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11612, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: SRV_UID,
          c2a3che_id: cacheId,
          r2u3ne_base_id: runeBaseId,
          c2h3annel: channel,
        });
      },
    },
    {
      id: 11613,
      status: "implemented",
      path: PATH,
      note: "读取 11612 分享的符文/道具详情缓存",
      fn: (ctx) => {
        const srvUid = toNum(ctx.data?.s2r3v_uid, SRV_UID);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const entry = db.shareCaches[cacheKey(srvUid, cacheId)];
        if (!entry || entry.kind !== "rune") {
          return fillReply(protocol, 11613, { r2e3s: 0, m2s3g: "分享已失效", s2r3v_uid: srvUid, c2a3che_id: cacheId });
        }
        const snap = resolvePlayerSnapshot(ctx.store, socialDb, entry.ownerId);
        return fillReply(protocol, 11613, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: entry.srvUid,
          c2a3che_id: entry.cacheId,
          r2u3ne_base_id: toNum(entry.runeBaseId, 0),
          e2x3attr: Array.isArray(entry.exAttr) ? entry.exAttr : [],
          s2h3ow: [],
          n2a3me: snap ? snap.name : String(entry.ownerName || ""),
          i2d: toInt64Str(entry.ownerId),
        });
      },
    },
    {
      id: 11616,
      status: "implemented",
      path: PATH,
      note: "分享神兽/阵容连胜快照到聊天频道",
      fn: (ctx) => {
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const winCount = clampInt(ctx.data?.w2i3n_count, -128, 127);
        const heroes = safeHeroList(ctx.player).slice(0, 6).map((h) => ({
          b2a3se_id: toNum(h.b2a3se_id ?? h.base_id, 0),
          s2t3ar: Math.max(1, toNum(h.s2t3ar ?? h.star, 1)),
          l2e3vel: Math.max(1, toNum(h.l2e3vel ?? h.level, 1)),
          a2t3tr_list: mapKV(h.a2t3tr_list, "k2e3y", "v2a3lue"),
          s2u3it_type: 0,
          s2u3it_attr: 0,
        }));
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        db.shareCaches[cacheKey(SRV_UID, cacheId)] = {
          kind: "beastStreak",
          srvUid: SRV_UID,
          cacheId,
          ownerId: toNum(ctx.player?.id, 0),
          channel,
          winCount,
          heroList: heroes,
          beastList: [],
          bookList: [],
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11616, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: SRV_UID,
          c2a3che_id: cacheId,
          c2h3annel: channel,
          w2i3n_count: winCount,
        });
      },
    },
    {
      id: 11617,
      status: "implemented",
      path: PATH,
      note: "读取 11616 创建的连胜阵容分享缓存",
      fn: (ctx) => {
        const srvUid = toNum(ctx.data?.s2r3v_uid, SRV_UID);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { db } = loadExtDb(ctx.store);
        const entry = db.shareCaches[cacheKey(srvUid, cacheId)];
        if (!entry || entry.kind !== "beastStreak") {
          return fillReply(protocol, 11617, { r2e3s: 0, m2s3g: "分享已失效", s2r3v_uid: srvUid, c2a3che_id: cacheId });
        }
        return fillReply(protocol, 11617, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: entry.srvUid,
          c2a3che_id: entry.cacheId,
          p2l3ayer_id: toInt64Str(entry.ownerId),
          h2e3ro_list: Array.isArray(entry.heroList) ? entry.heroList : [],
          b2e3ast_list: Array.isArray(entry.beastList) ? entry.beastList : [],
          b2o3ok_list: Array.isArray(entry.bookList) ? entry.bookList : [],
        });
      },
    },
    {
      id: 11632,
      status: "implemented",
      path: PATH,
      note: "分享觉醒/将星阵容连胜快照到聊天频道",
      fn: (ctx) => {
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const winCount = clampInt(ctx.data?.w2i3n_count, -128, 127);
        const heroes = safeHeroList(ctx.player).slice(0, 6).map((h, i) => ({
          i2d: toNum(h.i2d ?? h.id ?? i + 1, i + 1),
          b2a3se_id: toNum(h.b2a3se_id ?? h.base_id, 0),
          s2t3ar: Math.max(1, toNum(h.s2t3ar ?? h.star, 1)),
          l2e3vel: Math.max(1, toNum(h.l2e3vel ?? h.level, 1)),
          s2t3age: toNum(h.s2t3age ?? h.stage, 0),
          a2t3tr_list: mapKV(h.a2t3tr_list, "k2e3y", "v2a3lue"),
          p2o3s: i,
        }));
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        db.shareCaches[cacheKey(SRV_UID, cacheId)] = {
          kind: "jxStreak",
          srvUid: SRV_UID,
          cacheId,
          ownerId: toNum(ctx.player?.id, 0),
          channel,
          winCount,
          heroList: heroes,
          beastList: [],
          jxList: [],
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11632, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: SRV_UID,
          c2a3che_id: cacheId,
          c2h3annel: channel,
          w2i3n_count: winCount,
        });
      },
    },
    {
      id: 11633,
      status: "implemented",
      path: PATH,
      note: "读取 11632 创建的觉醒/将星连胜分享缓存",
      fn: (ctx) => {
        const srvUid = toNum(ctx.data?.s2r3v_uid, SRV_UID);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { db } = loadExtDb(ctx.store);
        const entry = db.shareCaches[cacheKey(srvUid, cacheId)];
        if (!entry || entry.kind !== "jxStreak") {
          return fillReply(protocol, 11633, { r2e3s: 0, m2s3g: "分享已失效", s2r3v_uid: srvUid, c2a3che_id: cacheId });
        }
        return fillReply(protocol, 11633, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: entry.srvUid,
          c2a3che_id: entry.cacheId,
          p2l3ayer_id: toInt64Str(entry.ownerId),
          h2e3ro_list: Array.isArray(entry.heroList) ? entry.heroList : [],
          b2e3ast_list: Array.isArray(entry.beastList) ? entry.beastList : [],
          j2x3_list: Array.isArray(entry.jxList) ? entry.jxList : [],
        });
      },
    },

    // ---------- Friend affinity / gift box protocols (5) ----------
    {
      id: 15020,
      status: "implemented",
      path: PATH,
      note: "查询好友亲密度/等级/宝箱/待领礼包信息",
      fn: (ctx) => {
        const fg = getFriendGiftBucket(ctx.player);
        const socialDb = readSocialDb(ctx.store);
        const sec = nowSec(ctx);
        const giftList = fg.gifts
          .filter((g) => g && typeof g === "object" && (!toNum(g.expireSec, 0) || toNum(g.expireSec, 0) > sec))
          .map((g) => {
            const snap = resolvePlayerSnapshot(ctx.store, socialDb, g.playerId);
            return {
              i2d: toInt64Str(g.id),
              g2i3ft_id: toNum(g.giftId, 1),
              p2l3ayer_id: toInt64Str(g.playerId),
              n2a3me: snap ? snap.name : String(g.name || `玩家${g.playerId}`),
              t2i3mes: clampInt(g.times, 0, 255),
              s2t3atus: clampInt(g.status, -128, 127),
              e2x3pire_sec: toNum(g.expireSec, 0),
            };
          });
        return fillReply(protocol, 15020, {
          f2r3iend_lev: clampInt(fg.level, 1, 255),
          f2r3iend_exp: Math.max(0, toNum(fg.exp, 0)),
          l2e3v_list: fg.claimedLevels.map((lv) => ({ f2r3iend_lev: clampInt(lv, 0, 255) })),
          b2o3x_id: clampInt(fg.boxId, 1, 255),
          f2r3iend_spot: Math.max(0, toNum(fg.spot, 0)),
          g2i3ft_list: giftList,
        });
      },
    },
    {
      id: 15022,
      status: "implemented",
      path: PATH,
      note: "领取指定好友礼包",
      fn: (ctx) => {
        const ids = new Set(
          (Array.isArray(ctx.data?.l2i3st) ? ctx.data.l2i3st : [])
            .map((x) => toNum(x?.i2d, 0))
            .filter((x) => x > 0),
        );
        if (ids.size === 0) return fillReply(protocol, 15022, { c2o3de: 0, m2s3g: "未选择礼包" });
        const fg = getFriendGiftBucket(ctx.player);
        let claimed = 0;
        for (const g of fg.gifts) {
          if (!g || typeof g !== "object") continue;
          if (!ids.has(toNum(g.id, 0)) || toNum(g.status, 0) !== 0) continue;
          g.status = 1;
          claimed++;
        }
        if (claimed === 0) return fillReply(protocol, 15022, { c2o3de: 0, m2s3g: "没有可领取的礼包" });
        grantItems(ctx, [{ id: 1, num: claimed * 10 }]);
        fg.spot = toNum(fg.spot, 0) + claimed * 5;
        fg.exp = toNum(fg.exp, 0) + claimed * 10;
        savePlayer(ctx);
        return fillReply(protocol, 15022, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 15023,
      status: "implemented",
      path: PATH,
      note: "领取好友亲密等级奖励",
      fn: (ctx) => {
        const lev = toNum(ctx.data?.f2r3iend_lev, 0);
        const fg = getFriendGiftBucket(ctx.player);
        if (lev <= 0) return fillReply(protocol, 15023, { c2o3de: 0, m2s3g: "等级无效", f2r3iend_lev: 0 });
        if (toNum(fg.level, 1) < lev) {
          return fillReply(protocol, 15023, { c2o3de: 0, m2s3g: "好友等级不足", f2r3iend_lev: clampInt(lev, 0, 255) });
        }
        if (fg.claimedLevels.includes(lev)) {
          return fillReply(protocol, 15023, { c2o3de: 0, m2s3g: "奖励已领取", f2r3iend_lev: clampInt(lev, 0, 255) });
        }
        fg.claimedLevels.push(lev);
        grantItems(ctx, [{ id: 1, num: 50 }]);
        savePlayer(ctx);
        return fillReply(protocol, 15023, { c2o3de: 1, m2s3g: "ok", f2r3iend_lev: clampInt(lev, 0, 255) });
      },
    },
    {
      id: 15024,
      status: "implemented",
      path: PATH,
      note: "开启好友友情点宝箱",
      fn: (ctx) => {
        const fg = getFriendGiftBucket(ctx.player);
        const need = friendBoxThreshold(fg.boxId);
        if (toNum(fg.spot, 0) < need) {
          return fillReply(protocol, 15024, {
            c2o3de: 0,
            m2s3g: "友情点不足",
            n2e3xt_box_id: clampInt(fg.boxId, 1, 255),
            f2r3iend_spot: Math.max(0, toNum(fg.spot, 0)),
          });
        }
        fg.spot = Math.max(0, toNum(fg.spot, 0) - need);
        fg.boxId = Math.min(255, Math.max(1, toNum(fg.boxId, 1)) + 1);
        grantItems(ctx, [{ id: 1, num: 20 }, { id: 2, num: 5000 }]);
        savePlayer(ctx);
        return fillReply(protocol, 15024, {
          c2o3de: 1,
          m2s3g: "ok",
          n2e3xt_box_id: clampInt(fg.boxId, 1, 255),
          f2r3iend_spot: fg.spot,
        });
      },
    },
    {
      id: 15025,
      status: "implemented",
      path: PATH,
      note: "一键领取全部待领好友礼包",
      fn: (ctx) => {
        const fg = getFriendGiftBucket(ctx.player);
        let claimed = 0;
        for (const g of fg.gifts) {
          if (!g || typeof g !== "object" || toNum(g.status, 0) !== 0) continue;
          g.status = 1;
          claimed++;
        }
        if (claimed === 0) return fillReply(protocol, 15025, { c2o3de: 0, m2s3g: "没有可领取的礼包" });
        grantItems(ctx, [{ id: 1, num: claimed * 10 }]);
        fg.spot = toNum(fg.spot, 0) + claimed * 5;
        fg.exp = toNum(fg.exp, 0) + claimed * 10;
        savePlayer(ctx);
        return fillReply(protocol, 15025, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // ---------- Maze event compat (1, partial) ----------
    {
      id: 20207,
      status: "partial",
      path: PATH,
      note: "迷宫事件确认/跳过兼容处理（当前客户端包未直调 20207）",
      fn: (ctx) => {
        const idx = toNum(ctx.data?.i2n3dex, 0);
        const maze = ctx.player?.state?.slg?.warB?.maze || ctx.player?.state?.slgWarB?.maze;
        if (maze && Array.isArray(maze.events)) {
          const ev = maze.events.find((e) => e && toNum(e.index, -1) === idx);
          if (ev) {
            ev.status = Math.max(toNum(ev.status, 0), 2);
            savePlayer(ctx);
          }
        }
        return fillReply(protocol, 20207, { c2o3de: 1, m2s3g: "ok", i2n3dex: clampInt(idx, -32768, 32767) });
      },
    },

    // ---------- Arena extension protocols (6) ----------
    {
      id: 21605,
      status: "implemented",
      path: PATH,
      note: "领取竞技场赛季挑战次数奖励（a4r5ena_cfg[3]，共享 player.state.battle.arena）",
      fn: (ctx) => {
        const awardId = toNum(ctx.data?.i2d, 0);
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        const ext = getArenaExtBucket(ctx.player);
        const row = acfg.seasonAwards[String(awardId)];
        if (!row) return fillReply(protocol, 21605, { c2o3de: 0, m2s3g: "奖励档位不存在", i2d: awardId });
        if (ext.claimedAwards.includes(awardId)) {
          return fillReply(protocol, 21605, { c2o3de: 0, m2s3g: "奖励已领取", i2d: awardId });
        }
        if (arena.totalTimes < toNum(row.c2o3unt, 1)) {
          return fillReply(protocol, 21605, { c2o3de: 0, m2s3g: "挑战次数不足", i2d: awardId });
        }
        ext.claimedAwards.push(awardId);
        const gain = parseGoodsStr(String(row.a2w3ard || ""));
        if (gain.length > 0) grantItems(ctx, gain);
        savePlayer(ctx);
        return fillReply(protocol, 21605, { c2o3de: 1, m2s3g: "ok", i2d: awardId });
      },
    },
    {
      id: 21608,
      status: "implemented",
      path: PATH,
      note: "查询竞技场战报未读红点状态",
      fn: (ctx) => {
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        const ext = getArenaExtBucket(ctx.player);
        const unread = arena.history.length > toNum(ext.lastReadHistoryCount, 0) ? 1 : 0;
        return fillReply(protocol, 21608, { f2l3ag: unread });
      },
    },
    {
      id: 21611,
      status: "implemented",
      path: PATH,
      note: "购买竞技场挑战次数（a4r5ena_cfg[1] b2u3y_challenge_cost & d2a3ily_buy_max_times）",
      fn: (ctx) => {
        const times = toNum(ctx.data?.t2i3mes, 0);
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        if (times <= 0) {
          return fillReply(protocol, 21611, { c2o3de: 0, m2s3g: "购买次数无效", b2u3y_times: arena.buyTimes });
        }
        if (arena.buyTimes + times > acfg.dailyBuyMax) {
          return fillReply(protocol, 21611, { c2o3de: 0, m2s3g: "今日购买次数已达上限", b2u3y_times: arena.buyTimes });
        }
        const cost = acfg.buyCost.map((c) => ({ id: c.id, num: c.num * times }));
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(protocol, 21611, { c2o3de: 0, m2s3g: "钻石不足", b2u3y_times: arena.buyTimes });
        }
        arena.buyTimes += times;
        savePlayer(ctx);
        return fillReply(protocol, 21611, { c2o3de: 1, m2s3g: "ok", b2u3y_times: arena.buyTimes });
      },
    },
    {
      id: 21612,
      status: "implemented",
      path: PATH,
      note: "查询本人竞技场排名/战力/积分摘要",
      fn: (ctx) => {
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        const fc = Math.max(0, toNum(ctx.player?.state?.core?.f2c, 0) || Math.max(1, toNum(ctx.player?.level, 1)) * 1000);
        return fillReply(protocol, 21612, {
          p2o3s: clampInt(arena.rank, 1, 32767),
          m2y3_fc: fc,
          p2o3int: clampInt(arena.point, -32768, 32767),
        });
      },
    },
    {
      id: 21613,
      status: "implemented",
      path: PATH,
      note: "查询本人竞技场当前排名",
      fn: (ctx) => {
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        return fillReply(protocol, 21613, { p2o3s: clampInt(arena.rank, 1, 32767) });
      },
    },
    {
      id: 21615,
      status: "implemented",
      path: PATH,
      note: "领取竞技场段位达成奖励（a4r5ena_cfg[2]）",
      fn: (ctx) => {
        const danId = toNum(ctx.data?.i2d, 0);
        const acfg = getArenaCfg(ctx.config);
        const arena = ensureSharedArena(ctx.player, acfg, nowMs(ctx));
        const ext = getArenaExtBucket(ctx.player);
        const row = acfg.dans[String(danId)];
        if (!row) return fillReply(protocol, 21615, { c2o3de: 0, m2s3g: "段位奖励不存在", i2d: danId });
        if (ext.claimedDanAwards.includes(danId)) {
          return fillReply(protocol, 21615, { c2o3de: 0, m2s3g: "段位奖励已领取", i2d: danId });
        }
        if (arena.point < toNum(row.s2c3ore, 0)) {
          return fillReply(protocol, 21615, { c2o3de: 0, m2s3g: "积分不足未达段位", i2d: danId });
        }
        const gain = parseGoodsStr(String(row.a2w3ard || ""));
        if (gain.length === 0) return fillReply(protocol, 21615, { c2o3de: 0, m2s3g: "该段位无奖励", i2d: danId });
        ext.claimedDanAwards.push(danId);
        grantItems(ctx, gain);
        savePlayer(ctx);
        return fillReply(protocol, 21615, { c2o3de: 1, m2s3g: "ok", i2d: danId });
      },
    },

    // ---------- KFDan ticket buy (1) ----------
    {
      id: 21714,
      status: "implemented",
      path: PATH,
      note: "购买跨服段位赛挑战次数（s4t5age_race_cfg[1] m2a3tch_cost）",
      fn: (ctx) => {
        const times = toNum(ctx.data?.t2i3mes, 0);
        const kcfg = getKfdanCfg(ctx.config);
        const st = getKfdanExtBucket(ctx.player);
        const day = todayKey(nowMs(ctx));
        if (st.day !== day) {
          st.day = day;
          st.buyTimes = 0;
        }
        if (times <= 0) {
          return fillReply(protocol, 21714, { c2o3de: 0, m2s3g: "购买次数无效", b2u3y_times: st.buyTimes });
        }
        if (st.buyTimes + times > kcfg.dailyBuyMax) {
          return fillReply(protocol, 21714, { c2o3de: 0, m2s3g: "今日购买次数已达上限", b2u3y_times: st.buyTimes });
        }
        const cost = kcfg.buyCost.map((c) => ({ id: c.id, num: c.num * times }));
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(protocol, 21714, { c2o3de: 0, m2s3g: "钻石不足", b2u3y_times: st.buyTimes });
        }
        st.buyTimes += times;
        savePlayer(ctx);
        return fillReply(protocol, 21714, { c2o3de: 1, m2s3g: "ok", b2u3y_times: st.buyTimes });
      },
    },

    // ---------- Union overview (1) ----------
    {
      id: 22000,
      status: "implemented",
      path: PATH,
      note: "查询本人所属联盟完整信息（下属公会、已领等级奖励、职务）",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) {
          return fillReply(protocol, 22000, {
            u2n3ion_id: 0,
            g2u3ild_list: [],
            l2e3v_reward: [],
            u2n3ion_post: 0,
          });
        }
        saveExtDb(ctx.store, acc);
        const ub = getUnionBucket(ctx.player);
        syncUnionDaily(ub, nowMs(ctx));
        const guilds = getUnionGuilds(socialDb, union);
        const memberSet = new Set();
        let totalFc = 0;
        const gList = guilds.map((g) => {
          const fc = Math.max(0, toNum(g.fc, 0));
          totalFc += fc;
          const mems = Array.isArray(g.members) ? g.members : [];
          for (const m of mems) {
            if (m && typeof m === "object" && toNum(m.playerId, 0) > 0) memberSet.add(toNum(m.playerId, 0));
          }
          return {
            g2u3ild_id: toInt64Str(g.id),
            g2u3ild_name: String(g.name || ""),
            g2u3ild_lev: clampInt(g.level, 1, 127),
            g2u3ild_flag: clampInt(g.flagId, 0, 127),
            g2u3ild_fc: toInt64Str(fc),
            g2u3ild_srv_id: SRV_UID,
            g2u3ild_donate: Math.max(0, toNum(g.donations, 0)),
            g2u3ild_mem_num: mems.length,
          };
        });
        const myPost = getPlayerUnionPost(union, guild, ctx.player.id);
        return fillReply(protocol, 22000, {
          u2n3ion_id: union.id,
          u2n3ion_name: union.name,
          u2n3ion_lev: clampInt(union.lev, 1, 127),
          u2n3ion_exp: Math.max(0, toNum(union.exp, 0)),
          u2n3ion_flag: clampInt(union.flag, 1, 127),
          u2n3ion_notice: union.notice,
          u2n3ion_fc: toInt64Str(totalFc),
          u2n3ion_count: clampInt(union.renameCount, 0, 127),
          u2n3ion_mail_count: clampInt(union.mailCount, 0, 127),
          u2n3ion_guild_num: clampInt(guilds.length || union.guildIds.length, 0, 127),
          u2n3ion_mem_num: clampInt(memberSet.size, 0, 32767),
          u2n3ion_leader_srv: SRV_UID,
          u2n3ion_leader_name: union.leaderName || "",
          u2n3ion_leader_officer: 1,
          g2u3ild_list: gList,
          l2e3v_reward: ub.claimedLevelRewards.map((lv) => ({ l2e3v: clampInt(lv, 0, 127) })),
          u2n3ion_post: clampInt(myPost, 0, 127),
        });
      },
    },

    // ---------- Union dungeon protocols (6) ----------
    {
      id: 22021,
      status: "implemented",
      path: PATH,
      note: "查询联盟副本当前进度、血量、伤害排行与剩余次数（g4u5ild_dungeon_cfg）",
      fn: (ctx) => {
        const cfg = getUnionDungeonCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22021, { c2u3r_id: cfg.initId, r2a3nk_list: [], d2u3n_reward: [] });
        const dun = ensureUnionDungeon(db, union.id, cfg);
        saveExtDb(ctx.store, acc);
        const ub = getUnionDungeonBucket(ctx.player);
        syncUnionDungeonDaily(ub, nowMs(ctx));
        const remaining = Math.max(0, cfg.freeTimes + ub.buyTimes - ub.usedTimes);
        return fillReply(protocol, 22021, {
          c2u3r_id: clampInt(dun.curId, 1, 32767),
          h2p: toInt64Str(dun.hp),
          m2a3x_hp: toInt64Str(dun.maxHp),
          i2s3_skip: ub.isSkip ? 1 : 0,
          r2a3nk_list: formatDunRankList(ctx.store, socialDb, dun.stageRanks[String(dun.curId)]),
          t2i3mes: clampInt(remaining, 0, 32767),
          b2u3y_times: clampInt(ub.buyTimes, 0, 32767),
          d2u3n_reward: ub.claimedRewards.map((id) => ({ i2d: clampInt(id, 0, 32767) })),
        });
      },
    },
    {
      id: 22022,
      status: "implemented",
      path: PATH,
      note: "挑战联盟副本首领（扣次数、结算伤害/首杀记录与奖励）",
      fn: (ctx) => {
        const stageId = toNum(ctx.data?.i2d, 0);
        const cfg = getUnionDungeonCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22022, { c2o3de: 0, m2s3g: "尚未加入联盟" });
        const dun = ensureUnionDungeon(db, union.id, cfg);
        const targetId = stageId > 0 ? stageId : dun.curId;
        if (targetId !== dun.curId || !cfg.stages[String(targetId)]) {
          return fillReply(protocol, 22022, { c2o3de: 0, m2s3g: "当前关卡不可挑战" });
        }
        const ub = getUnionDungeonBucket(ctx.player);
        syncUnionDungeonDaily(ub, nowMs(ctx));
        const maxTimes = cfg.freeTimes + ub.buyTimes;
        if (ub.usedTimes >= maxTimes) {
          return fillReply(protocol, 22022, { c2o3de: 0, m2s3g: "今日挑战次数已用完", t2i3mes: 0 });
        }
        ub.usedTimes += 1;
        const fc = Math.max(1000, toNum(ctx.player?.state?.core?.f2c, 0) || Math.max(1, toNum(ctx.player?.level, 1)) * 1000);
        const hurt = Math.min(dun.hp, Math.max(5000, fc));
        const sk = String(targetId);
        if (!dun.stageRanks[sk] || typeof dun.stageRanks[sk] !== "object") dun.stageRanks[sk] = {};
        const myId = toNum(ctx.player.id, 0);
        const pk = String(myId);
        const prev = dun.stageRanks[sk][pk] || { playerId: myId, name: "", level: 1, hurt: 0, maxHurt: 0 };
        dun.stageRanks[sk][pk] = {
          playerId: myId,
          name: ctx.player.name || `玩家${myId}`,
          level: clampInt(ctx.player.level, 1, 32767),
          hurt: toNum(prev.hurt, 0) + hurt,
          maxHurt: Math.max(toNum(prev.maxHurt, 0), hurt),
        };
        dun.hp = Math.max(0, dun.hp - hurt);
        const stageCfg = cfg.stages[sk] || {};
        const battleGain = parseGoodsStr(String(stageCfg.b2a3ttle_gain || ""));
        if (battleGain.length > 0) grantItems(ctx, battleGain);
        if (dun.hp === 0) {
          const rankEntries = Object.values(dun.stageRanks[sk]).filter((x) => x && typeof x === "object");
          const top = [...rankEntries].sort((a, b) => toNum(b.hurt, 0) - toNum(a.hurt, 0))[0] || prev;
          dun.passLog.unshift({
            id: targetId,
            name: String(stageCfg.n2a3me || `第${targetId}关`),
            passSec: nowSec(ctx),
            activeSec: nowSec(ctx),
            num: Math.min(127, rankEntries.length),
            firstId: toNum(top.playerId, myId),
            firstName: String(top.name || ctx.player.name || `玩家${myId}`),
            hurt: toNum(top.hurt, hurt),
            killId: myId,
            killName: ctx.player.name || `玩家${myId}`,
          });
          if (dun.passLog.length > cfg.passLogMax) dun.passLog.length = cfg.passLogMax;
          const nextId = toNum(stageCfg.n2e3xt_id, targetId + 1);
          if (nextId > 0 && nextId <= cfg.maxInitId && cfg.stages[String(nextId)]) {
            dun.curId = nextId;
            dun.maxHp = stageMaxHp(nextId);
            dun.hp = dun.maxHp;
          } else {
            dun.maxHp = stageMaxHp(targetId);
            dun.hp = dun.maxHp;
          }
        }
        const remaining = Math.max(0, maxTimes - ub.usedTimes);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22022, { c2o3de: 1, m2s3g: "ok", t2i3mes: clampInt(remaining, 0, 32767) });
      },
    },
    {
      id: 22024,
      status: "implemented",
      path: PATH,
      note: "购买联盟副本挑战次数（g4u5ild_dungeon_cfg[5]）",
      fn: (ctx) => {
        const cfg = getUnionDungeonCfg(ctx.config);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22024, { c2o3de: 0, m2s3g: "尚未加入联盟" });
        const ub = getUnionDungeonBucket(ctx.player);
        syncUnionDungeonDaily(ub, nowMs(ctx));
        if (ub.buyTimes >= cfg.buyMaxTimes) {
          return fillReply(protocol, 22024, { c2o3de: 0, m2s3g: "今日购买次数已达上限", b2u3y_times: ub.buyTimes });
        }
        if (cfg.buyCost.length > 0 && !spendItems(ctx, cfg.buyCost)) {
          return fillReply(protocol, 22024, { c2o3de: 0, m2s3g: "钻石不足", b2u3y_times: ub.buyTimes });
        }
        ub.buyTimes += 1;
        savePlayer(ctx);
        return fillReply(protocol, 22024, { c2o3de: 1, m2s3g: "ok", b2u3y_times: ub.buyTimes });
      },
    },
    {
      id: 22025,
      status: "implemented",
      path: PATH,
      note: "领取联盟副本首通奖励（g4u5ild_dungeon_cfg[2].f2i3rst_gain）",
      fn: (ctx) => {
        const stageId = toNum(ctx.data?.i2d, 0);
        const cfg = getUnionDungeonCfg(ctx.config);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22025, { c2o3de: 0, m2s3g: "尚未加入联盟", i2d: stageId });
        const stageCfg = cfg.stages[String(stageId)];
        if (!stageCfg) return fillReply(protocol, 22025, { c2o3de: 0, m2s3g: "关卡不存在", i2d: stageId });
        const dun = ensureUnionDungeon(db, union.id, cfg);
        const cleared = dun.passLog.some((p) => p && toNum(p.id, 0) === stageId) || dun.curId > stageId;
        if (!cleared) return fillReply(protocol, 22025, { c2o3de: 0, m2s3g: "关卡尚未通关", i2d: stageId });
        const ub = getUnionDungeonBucket(ctx.player);
        if (ub.claimedRewards.includes(stageId)) {
          return fillReply(protocol, 22025, { c2o3de: 0, m2s3g: "奖励已领取", i2d: stageId });
        }
        ub.claimedRewards.push(stageId);
        const gain = parseGoodsStr(String(stageCfg.f2i3rst_gain || ""));
        if (gain.length > 0) grantItems(ctx, gain);
        savePlayer(ctx);
        return fillReply(protocol, 22025, { c2o3de: 1, m2s3g: "ok", i2d: stageId });
      },
    },
    {
      id: 22026,
      status: "implemented",
      path: PATH,
      note: "查询联盟副本通关记录",
      fn: (ctx) => {
        const cfg = getUnionDungeonCfg(ctx.config);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22026, { p2a3ss_log: [] });
        const dun = ensureUnionDungeon(db, union.id, cfg);
        const logs = dun.passLog
          .filter((p) => p && typeof p === "object")
          .slice(0, cfg.passLogMax)
          .map((p) => {
            const firstSnap = resolvePlayerSnapshot(ctx.store, socialDb, p.firstId);
            const killSnap = resolvePlayerSnapshot(ctx.store, socialDb, p.killId);
            return {
              i2d: clampInt(p.id, 0, 32767),
              n2a3me: String(p.name || ""),
              p2a3ss_sec: toNum(p.passSec, 0),
              a2c3tive_sec: toNum(p.activeSec, 0),
              n2u3m: clampInt(p.num, 0, 127),
              f2i3rst_id: toInt64Str(p.firstId),
              f2i3rst_name: firstSnap ? firstSnap.name : String(p.firstName || `玩家${p.firstId}`),
              h2u3rt: toInt64Str(p.hurt),
              k2i3ll_id: toInt64Str(p.killId),
              k2i3ll_name: killSnap ? killSnap.name : String(p.killName || `玩家${p.killId}`),
            };
          });
        return fillReply(protocol, 22026, { p2a3ss_log: logs });
      },
    },
    {
      id: 22027,
      status: "implemented",
      path: PATH,
      note: "查询联盟副本指定关卡伤害排行",
      fn: (ctx) => {
        const stageId = toNum(ctx.data?.i2d, 0);
        const cfg = getUnionDungeonCfg(ctx.config);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22027, { i2d: stageId, r2a3nk_list: [] });
        const dun = ensureUnionDungeon(db, union.id, cfg);
        const targetId = stageId > 0 ? stageId : dun.curId;
        return fillReply(protocol, 22027, {
          i2d: clampInt(targetId, 0, 32767),
          r2a3nk_list: formatDunRankList(ctx.store, socialDb, dun.stageRanks[String(targetId)]),
        });
      },
    },

    // ---------- Push gifts & platform consult (3, partial) ----------
    {
      id: 22100,
      status: "partial",
      path: PATH,
      note: "查询当前生效的专属/限时推送礼包列表（持久化读取，无外部触发源）",
      fn: (ctx) => {
        const pg = getPushGiftBucket(ctx.player);
        const sec = nowSec(ctx);
        const list = pg.gifts
          .filter((g) => g && typeof g === "object" && toNum(g.expire, 0) > sec)
          .map((g) => ({
            g2i3ft_id: toNum(g.giftId, 0),
            g2i3ft_type: toNum(g.giftType, 0),
            c2h3arge_id: toNum(g.chargeId, 0),
            e2x3pire: toNum(g.expire, 0),
            v2a3lue: toNum(g.value, 0),
            o2l3d_price: toNum(g.oldPrice, 0),
            d2e3sc: String(g.desc || ""),
            a2w3ard: Array.isArray(g.award)
              ? g.award
                  .filter((a) => a && typeof a === "object")
                  .map((a) => ({ i2t3em: toNum(a.item ?? a.id, 0), n2u3m: toNum(a.num, 0) }))
              : [],
            l2i3mit: toNum(g.limit, 1),
            t2o3tal_times: toNum(g.totalTimes, 0),
          }));
        return fillReply(protocol, 22100, { g2i3ft_list: list });
      },
    },
    {
      id: 22102,
      status: "partial",
      path: PATH,
      note: "推送礼包入口开关与倒计时（离线默认关闭，无外部活动排期后端）",
      fn: (ctx) => {
        const pg = getPushGiftBucket(ctx.player);
        const sec = nowSec(ctx);
        const active = toNum(pg.expireSec, 0) > sec;
        return fillReply(protocol, 22102, {
          t2i3me: active ? toNum(pg.expireSec, 0) : 0,
          s2i3gn: active && pg.showSign ? 1 : 0,
        });
      },
    },
    {
      id: 23813,
      status: "partial",
      path: PATH,
      note: "平台咨询结果查询（离线环境无外部平台 SDK 后端，返回空结果）",
      fn: () => fillReply(protocol, 23813, { code: 1, msg: "ok", consult_result: "" }),
    },
  ];

  return registerHandlers(dispatch, protocol, defs, PATH);
}
