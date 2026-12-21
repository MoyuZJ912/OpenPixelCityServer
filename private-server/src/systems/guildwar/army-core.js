// Guild / Army core extended handlers (21 protocol IDs):
//   13002, 13200-13205, 15309, 15322, 15326, 15334, 15339, 15352,
//   15360, 15361, 15364, 15365, 15366, 15367, 15369, 15413
import {
  fillReply,
  grantItems,
  parseGoodsStr,
  spendItems,
} from "../ext-helpers.js";
import { simulateBattle } from "../battle/engine.js";
import {
  ARMY_PATH,
  asInt,
  buildScaledEngineHeroes,
  bumpSalaryTask,
  clampInt,
  dungeonStageMaxHp,
  ensureGuildArmy,
  ensurePlayerArmy,
  guildConst,
  loadArmyDb,
  notifyGuild,
  nowMs,
  nowSec,
  persistBoth,
  playerShow,
  readConfig,
  readGuildMembers,
  readGuildOfPlayer,
  readSocialDb,
  safePlayerBrief,
  savePlayer,
  snapshotBrief,
  syncGuildMembershipSnapshot,
  toNum,
  todayKey,
} from "./army-common.js";

function bargainCfg(config) {
  return readConfig(config, "guild_bargain_cfg") || {};
}

export function pickBargainShopId(config, requested) {
  const table = bargainCfg(config)?.[2] || {};
  const id = asInt(requested, 0);
  if (id > 0 && table[String(id)]) return id;
  const keys = Object.keys(table).map((k) => asInt(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  return keys[0] || 1;
}

function ensureBargainSession(ga, config, ctx, requestedShopId = 0) {
  const day = todayKey(nowMs(ctx));
  const reqId = asInt(requestedShopId, 0);
  const table = bargainCfg(config)?.[2] || {};
  const hasActivity = ga.bargain && ga.bargain.day === day && (
    (Array.isArray(ga.bargain.players) && ga.bargain.players.length > 0) ||
    (Array.isArray(ga.bargain.buyers) && ga.bargain.buyers.length > 0)
  );
  // Keep today's bargain session locked once any member has slashed or bought,
  // preventing clients from resetting daily slash/buy limits by sending another shop_id.
  const canSwitch = !hasActivity && reqId > 0 && Boolean(table[String(reqId)]);
  const shopId = ga.bargain && ga.bargain.day === day && !canSwitch
    ? pickBargainShopId(config, ga.bargain.shopId)
    : pickBargainShopId(config, reqId || ga.bargain?.shopId);
  const row = table[String(shopId)] || null;
  const priceGoods = parseGoodsStr(row?.p2r3ice || "{1,2888}");
  const origPrice = Math.max(100, priceGoods[0]?.num || 2888);
  const priceCurrency = priceGoods[0]?.id || 1;
  if (!ga.bargain || ga.bargain.day !== day || canSwitch && ga.bargain.shopId !== shopId) {
    ga.bargain = {
      day,
      shopId,
      origPrice,
      priceCurrency,
      curPrice: origPrice,
      endTime: nowSec(ctx) + 86400,
      players: [],
      buyers: [],
      goodsStr: row?.g2o3ods || "{2,100000}",
    };
  }
  if (!Array.isArray(ga.bargain.players)) ga.bargain.players = [];
  if (!Array.isArray(ga.bargain.buyers)) ga.bargain.buyers = [];
  return ga.bargain;
}

function dungeonCfg(config) {
  return readConfig(config, "g4u5ild_dungeon_cfg") || {};
}

function dungeonFreeTimes(config) {
  return Math.max(1, asInt(dungeonCfg(config)?.[1]?.f2r3ee_times?.v2a3l, 2));
}

function dungeonMaxStageId(config) {
  return Math.max(1, asInt(dungeonCfg(config)?.[1]?.m2a3x_init_id?.v2a3l, 300));
}

function dungeonStageRow(config, stageId) {
  const map = dungeonCfg(config)?.[2] || {};
  return map[String(stageId)] || null;
}

export function buildDungeonRankList(dgnRanks, store, socialDb) {
  const entries = Object.values(dgnRanks || {})
    .filter((r) => r && toNum(r.playerId) > 0)
    .sort((a, b) => toNum(b.hurt) - toNum(a.hurt) || toNum(a.playerId) - toNum(b.playerId));
  return entries.slice(0, 50).map((r, idx) => {
    const brief = snapshotBrief(store, socialDb, toNum(r.playerId), {
      name: r.name,
      level: r.level,
    });
    return {
      p2l3ayer_id: brief.id,
      p2l3ayer_name: brief.name,
      r2a3nk: clampInt(idx + 1, 1, 127),
      h2u3rt: Math.max(0, toNum(r.hurt)),
      p2o3s_list: [],
      c2a3mp_list: [],
      m2a3x_hurt: Math.max(0, toNum(r.maxHurt ?? r.hurt)),
      l2e3vel: clampInt(brief.level, 1, 32767),
      s2h3ow: playerShow(brief.player || { id: brief.id, sex: brief.sex, level: brief.level }),
    };
  });
}

function recordDungeonHit(dgn, player, hurt, ctx, cfg) {
  const brief = safePlayerBrief(player);
  const key = String(brief.id);
  const now = nowSec(ctx);
  const stageKey = String(asInt(dgn.curId, 1));
  if (!dgn.firstHit[stageKey]) {
    dgn.firstHit[stageKey] = { id: brief.id, name: brief.name, sec: now };
  }
  const prev = dgn.ranks[key] || {
    playerId: brief.id,
    name: brief.name,
    level: brief.level,
    hurt: 0,
    maxHurt: 0,
  };
  prev.name = brief.name;
  prev.level = brief.level;
  prev.hurt = toNum(prev.hurt) + hurt;
  prev.maxHurt = Math.max(toNum(prev.maxHurt), hurt);
  dgn.ranks[key] = prev;

  if (!dgn.stageRanks || typeof dgn.stageRanks !== "object") dgn.stageRanks = {};
  if (!dgn.stageRanks[stageKey] || typeof dgn.stageRanks[stageKey] !== "object") {
    dgn.stageRanks[stageKey] = {};
  }
  const sPrev = dgn.stageRanks[stageKey][key] || {
    playerId: brief.id,
    name: brief.name,
    level: brief.level,
    hurt: 0,
    maxHurt: 0,
  };
  sPrev.name = brief.name;
  sPrev.level = brief.level;
  sPrev.hurt = toNum(sPrev.hurt) + hurt;
  sPrev.maxHurt = Math.max(toNum(sPrev.maxHurt), hurt);
  dgn.stageRanks[stageKey][key] = sPrev;

  dgn.hp = Math.max(0, toNum(dgn.hp) - hurt);
  let killed = false;
  if (dgn.hp <= 0) {
    killed = true;
    const stageId = asInt(dgn.curId, 1);
    const stageRow = dungeonStageRow(cfg, stageId);
    const fh = dgn.firstHit[stageKey] || { id: brief.id, name: brief.name };
    const top = Object.values(dgn.stageRanks[stageKey]).sort((a, b) => toNum(b.hurt) - toNum(a.hurt))[0] || sPrev;
    const maxLog = Math.max(15, asInt(dungeonCfg(cfg)?.[1]?.p2a3ss_log?.v2a3l, 15));
    dgn.passLog.unshift({
      i2d: stageId,
      n2a3me: stageRow?.n2a3me || `第${stageId}关`,
      p2a3ss_sec: now,
      a2c3tive_sec: Math.max(1, now - asInt(dgn.stageStartSec, now)),
      n2u3m: clampInt(Object.keys(dgn.stageRanks[stageKey]).length, 1, 127),
      f2i3rst_id: toNum(fh.id),
      f2i3rst_name: fh.name || brief.name,
      h2u3rt: Math.max(0, toNum(top.hurt)),
      k2i3ll_id: brief.id,
      k2i3ll_name: brief.name,
    });
    if (dgn.passLog.length > maxLog) dgn.passLog.length = maxLog;
    const maxStage = dungeonMaxStageId(cfg);
    const rawNext = asInt(stageRow?.n2e3xt_id, stageId + 1);
    const nextId = Math.min(maxStage, rawNext > stageId ? rawNext : stageId + 1);
    dgn.curId = dungeonStageRow(cfg, nextId) ? nextId : Math.min(maxStage, stageId + 1);
    dgn.maxHp = dungeonStageMaxHp(dgn.curId);
    dgn.hp = dgn.maxHp;
    dgn.stageStartSec = now;
  }
  return killed;
}

export function buildArmyCoreHandlers(protocol) {
  return [
    // 13002: Guild salary task progress query/sync
    {
      id: 13002,
      status: "implemented",
      note: "按 g4u5ild_build_cfg[3] 返回玩家当日任务累计进度（同步 social donateTimes 与军团活动计数）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13002, { t2a3sk_id: 1, n2u3m: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild, member } = readGuildOfPlayer(ctx.store, ctx.player);
        syncGuildMembershipSnapshot(pa, guild, ctx);
        const taskId = Math.max(1, asInt(ctx.data?.t2a3sk_id, 1));
        const taskCfg = readConfig(ctx.config, "g4u5ild_build_cfg")?.[3]?.[String(taskId)] || null;
        let val = Math.max(0, asInt(pa.salaryTasks[String(taskId)], taskId === 1 ? 1 : 0));
        if (taskId === 1) val = Math.max(1, val);
        if (taskId === 2 && member) val = Math.max(val, Math.max(0, asInt(member.donateTimes, 0)));
        if (taskId === 3) val = Math.max(val, Math.max(0, asInt(pa.dungeon?.usedTimes, 0)));
        if (taskId === 7) val = Math.max(val, Math.max(0, asInt(pa.bossSeason?.dailyChallenge, 0)));
        const maxVal = taskCfg ? Math.max(val, asInt(taskCfg.t2a3rget, 0)) : val;
        pa.salaryTasks[String(taskId)] = Math.min(val, maxVal || val);
        savePlayer(ctx);
        return fillReply(protocol, 13002, { t2a3sk_id: taskId, n2u3m: val });
      },
    },

    // 13200: Guild bargain info
    {
      id: 13200,
      status: "implemented",
      note: "公会砍价活动详情（按 guild_bargain_cfg）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13200, {});
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) {
          return fillReply(protocol, 13200, { shop_id: 0, price: 0, state: 0, number: 0, end_time: 0, bargain_player: [] });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx, ctx.data?.shop_id);
        const brief = safePlayerBrief(ctx.player);
        const hasBargained = b.players.some((p) => toNum(p.playerId) === brief.id);
        const hasBought = b.buyers.includes(brief.id);
        const state = hasBought ? 2 : hasBargained ? 1 : 0;
        const members = readGuildMembers(ctx.store, guild, socialDb);
        const bargainPlayer = b.players.map((p, idx) => ({
          rank: idx + 1,
          player_id: toNum(p.playerId),
          name: p.name || "",
          bargain_price: Math.max(0, asInt(p.amount, 0)),
          time: Math.max(0, asInt(p.time, 0)),
        }));
        persistBoth(ctx, acc);
        return fillReply(protocol, 13200, {
          shop_id: b.shopId,
          price: b.curPrice,
          state,
          number: members.length || 1,
          end_time: b.endTime,
          bargain_player: bargainPlayer,
        });
      },
    },

    // 13201: Guild bargain slash
    {
      id: 13201,
      status: "implemented",
      note: "帮会成员砍价一次，降低当日商品价格并记录",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13201, { code: 0, msg: "no player", bargain_price: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 13201, { code: 0, msg: "未加入公会", bargain_price: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx, ctx.data?.shop_id);
        const brief = safePlayerBrief(ctx.player);
        const maxTimes = Math.max(1, asInt(bargainCfg(ctx.config)?.[1]?.m2a3x_times?.v2a3lue, 1));
        const mySlashCount = b.players.filter((p) => toNum(p.playerId) === brief.id).length;
        const existing = b.players.find((p) => toNum(p.playerId) === brief.id);
        if (mySlashCount >= maxTimes) {
          return fillReply(protocol, 13201, {
            code: 0,
            msg: "今日已砍价",
            bargain_price: asInt(existing?.amount, 0),
          });
        }
        const minPrice = Math.max(1, Math.floor(b.origPrice * 0.2));
        const maxSlash = Math.max(1, Math.min(b.curPrice - minPrice, Math.floor(b.origPrice * 0.12)));
        const seed = (brief.id * 31 + b.shopId * 17 + b.players.length * 13) % Math.max(1, maxSlash);
        const slash = b.curPrice <= minPrice ? 0 : Math.max(1, Math.min(b.curPrice - minPrice, Math.floor(maxSlash * 0.5) + (seed % Math.max(1, Math.ceil(maxSlash * 0.5)))));
        b.curPrice = Math.max(minPrice, b.curPrice - slash);
        b.players.push({ playerId: brief.id, name: brief.name, amount: slash, time: nowSec(ctx) });
        bumpSalaryTask(pa, 5, 1);
        persistBoth(ctx, acc);
        const { socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const members = readGuildMembers(ctx.store, guild, socialDb);
        notifyGuild(ctx, guild.id, 13200, {
          shop_id: b.shopId,
          price: b.curPrice,
          state: 0,
          number: members.length || 1,
          end_time: b.endTime,
          bargain_player: b.players.map((p, idx) => ({
            rank: idx + 1,
            player_id: toNum(p.playerId),
            name: p.name || "",
            bargain_price: Math.max(0, asInt(p.amount, 0)),
            time: Math.max(0, asInt(p.time, 0)),
          })),
        }, { excludePlayerId: brief.id });
        return fillReply(protocol, 13201, { code: 1, msg: "ok", bargain_price: slash });
      },
    },

    // 13202: Guild bargain purchase
    {
      id: 13202,
      status: "implemented",
      note: "以当前砍后价格购买商品（真实扣币发奖）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13202, { code: 0, msg: "no player", state: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 13202, { code: 0, msg: "未加入公会", state: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx, ctx.data?.shop_id);
        const brief = safePlayerBrief(ctx.player);
        if (b.buyers.includes(brief.id)) {
          return fillReply(protocol, 13202, { code: 0, msg: "今日已购买", state: 2 });
        }
        const cost = [{ id: b.priceCurrency || 1, num: b.curPrice }];
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 13202, { code: 0, msg: "货币不足", state: 0 });
        }
        const goods = parseGoodsStr(b.goodsStr);
        if (goods.length) grantItems(ctx, goods);
        b.buyers.push(brief.id);
        bumpSalaryTask(pa, 5, 1);
        persistBoth(ctx, acc);
        return fillReply(protocol, 13202, { code: 1, msg: "ok", state: 2 });
      },
    },

    // 13203: List guild members who have not bargained yet
    {
      id: 13203,
      status: "implemented",
      note: "查询今日尚未砍价的公会成员列表",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13203, { no_bargain_player: [] });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 13203, { no_bargain_player: [] });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx);
        const done = new Set(b.players.map((p) => toNum(p.playerId)));
        const list = readGuildMembers(ctx.store, guild, socialDb)
          .filter((m) => !done.has(m.playerId))
          .map((m) => ({
            player_id: m.playerId,
            name: m.name,
            time: m.lastLogin,
          }));
        persistBoth(ctx, acc);
        return fillReply(protocol, 13203, { no_bargain_player: list });
      },
    },

    // 13204: Check active bargain shop_id
    {
      id: 13204,
      status: "implemented",
      note: "查询当日开启的公会砍价商品ID",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13204, { shop_id: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 13204, { shop_id: 0 });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx);
        persistBoth(ctx, acc);
        return fillReply(protocol, 13204, { shop_id: b.shopId });
      },
    },

    // 13205: Refresh / remind bargain status
    {
      id: 13205,
      status: "implemented",
      note: "提醒未砍价成员 / 刷新砍价活动状态",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 13205, { code: 0, msg: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 13205, { code: 0, msg: "未加入公会" });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const b = ensureBargainSession(ga, ctx.config, ctx);
        b.lastRemindSec = nowSec(ctx);
        persistBoth(ctx, acc);
        const brief = safePlayerBrief(ctx.player);
        const { socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const done = new Set(b.players.map((p) => toNum(p.playerId)));
        const pending = readGuildMembers(ctx.store, guild, socialDb).filter((m) => !done.has(m.playerId));
        notifyGuild(ctx, guild.id, 13205, { code: 1, msg: "remind" }, { excludePlayerId: brief.id });
        if (pending.length > 0 && ctx.hub && typeof ctx.hub.sendToPlayers === "function") {
          ctx.hub.sendToPlayers(
            pending.map((m) => m.playerId),
            13203,
            { no_bargain_player: pending.map((m) => ({ player_id: m.playerId, name: m.name, time: m.lastLogin })) },
            { excludePlayerId: brief.id },
          );
        }
        return fillReply(protocol, 13205, { code: 1, msg: "ok" });
      },
    },

    // 15309: Guild member list snapshot (read-only from xkSocialDb.guilds)
    {
      id: 15309,
      status: "implemented",
      note: "从 xkSocialDb.guilds 只读返回公会成员列表",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15309, { f2l3ag: 0, m2e3mbers: [] });
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15309, { f2l3ag: 0, m2e3mbers: [] });
        const members = readGuildMembers(ctx.store, guild, socialDb).map((m) => ({
          p2l3ayer_id: m.playerId,
          n2a3me: m.name,
          s2e3x: m.sex,
          l2e3v: m.level,
          p2o3st: m.post,
          e2n3ter_time: m.joinTime,
          l2a3st_login: m.lastLogin,
          s2t3atus: 1,
          v2a3lue: m.value,
          d2a3ily_value: m.dailyValue,
          f2c: m.fc,
          a2c3tive_lev: clampInt(Math.floor(m.weekVal / 100), 0, 255),
          s2h3ow: playerShow(m.player || { id: m.playerId, sex: m.sex, level: m.level }),
          o2f3ficer: m.post >= 100 ? 1 : 0,
        }));
        return fillReply(protocol, 15309, { f2l3ag: 1, m2e3mbers: members });
      },
    },

    // 15322: Guild mail count
    {
      id: 15322,
      status: "implemented",
      note: "统计公会邮件数量（只读 social 邮件 + armyExtDb 新邮件）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15322, { c2o3unt: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15322, { c2o3unt: 0 });
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const socialCount = Array.isArray(guild.mails) ? guild.mails.length : 0;
        const total = clampInt(socialCount + ga.mails.length, 0, 255);
        return fillReply(protocol, 15322, { c2o3unt: total });
      },
    },

    // 15326: Claim guild sacrifice progress box (g4u5ild_sacrifice_cfg[2])
    {
      id: 15326,
      status: "implemented",
      note: "领取公会祭祀宝箱（真实校验进度与幂等，发放奖励）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15326, { r2e3s: 0, m2s3g: "no player", n2u3m: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15326, { r2e3s: 0, m2s3g: "未加入公会", n2u3m: 0 });
        const num = asInt(ctx.data?.n2u3m, 0);
        const guildLev = Math.max(1, asInt(guild.level, 1));
        const boxes = Object.values(readConfig(ctx.config, "g4u5ild_sacrifice_cfg")?.[2] || {});
        const matching = boxes.filter((b) => asInt(b?.c2o3unt, -1) === num || asInt(b?.i2d, -1) === num);
        const entry =
          matching.find((b) => guildLev >= asInt(b?.m2i3n_lev, 1) && guildLev <= asInt(b?.m2a3x_lev, 999)) ||
          matching[0] ||
          null;
        if (!entry) return fillReply(protocol, 15326, { r2e3s: 0, m2s3g: "宝箱不存在", n2u3m: num });
        const needCount = asInt(entry.c2o3unt, 0);
        if (asInt(guild.donateCount, 0) < needCount) {
          return fillReply(protocol, 15326, { r2e3s: 0, m2s3g: "祭祀次数不足", n2u3m: num });
        }
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const claimKey = asInt(entry.c2o3unt, num);
        if (pa.sacBoxClaimed.includes(claimKey) || pa.sacBoxClaimed.includes(num)) {
          return fillReply(protocol, 15326, { r2e3s: 0, m2s3g: "已领取", n2u3m: num });
        }
        const reward = parseGoodsStr(entry.a2w3ard || entry.a2w3ard_client);
        if (reward.length) grantItems(ctx, reward);
        pa.sacBoxClaimed.push(claimKey);
        if (num !== claimKey) pa.sacBoxClaimed.push(num);
        bumpSalaryTask(pa, 2, 1);
        savePlayer(ctx);
        return fillReply(protocol, 15326, { r2e3s: 1, m2s3g: "ok", n2u3m: num });
      },
    },

    // 15334: Send guild mail
    {
      id: 15334,
      status: "implemented",
      note: "发送公会邮件至 armyExtDb，超免费次数扣除星钻",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "未加入公会" });
        const me = guild.members.find((m) => toNum(m.playerId) === safePlayerBrief(ctx.player).id);
        if (!me || asInt(me.post, 0) < 80) {
          return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "权限不足" });
        }
        const title = String(ctx.data?.t2i3tle || "").trim().slice(0, 64);
        const content = String(ctx.data?.c2o3ntent || "").trim().slice(0, 500);
        if (!title && !content) {
          return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "内容不能为空" });
        }
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const limit = Math.max(1, asInt(guildConst(ctx.config, "guild_cfg_mail_limit", 5), 5));
        const free = Math.max(0, asInt(guildConst(ctx.config, "guild_cfg_mail_free", 1), 1));
        const costGold = Math.max(0, asInt(guildConst(ctx.config, "guild_cfg_mail_cost", 50), 50));
        if (pa.dailyMailSent >= limit) {
          return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "今日发送次数已达上限" });
        }
        if (pa.dailyMailSent >= free && costGold > 0) {
          if (!spendItems(ctx, [{ id: 1, num: costGold }])) {
            return fillReply(protocol, 15334, { r2e3s: 0, m2s3g: "星钻不足" });
          }
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const brief = safePlayerBrief(ctx.player);
        ga.mails.unshift({
          id: ga.nextMailId++,
          fromId: brief.id,
          fromName: brief.name,
          title: title || "公会邮件",
          content,
          time: nowSec(ctx),
        });
        if (ga.mails.length > 50) ga.mails.length = 50;
        pa.dailyMailSent += 1;
        persistBoth(ctx, acc);
        const socialCount = Array.isArray(guild.mails) ? guild.mails.length : 0;
        const totalMails = clampInt(socialCount + ga.mails.length, 0, 255);
        notifyGuild(ctx, guild.id, 15322, { c2o3unt: totalMails }, { excludePlayerId: brief.id });
        return fillReply(protocol, 15334, { r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15339: Claim guild level reward (g4u5ild_cfg[4])
    {
      id: 15339,
      status: "implemented",
      note: "领取公会等级达标奖励（按 g4u5ild_cfg[4] 幂等发奖）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15339, { g2u3ild_lev: 0, r2e3s: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const lev = clampInt(ctx.data?.g2u3ild_lev, 1, 127);
        if (!guild) return fillReply(protocol, 15339, { g2u3ild_lev: lev, r2e3s: 0, m2s3g: "未加入公会" });
        const row = readConfig(ctx.config, "g4u5ild_cfg")?.[4]?.[String(lev)] || null;
        if (!row) return fillReply(protocol, 15339, { g2u3ild_lev: lev, r2e3s: 0, m2s3g: "奖励档位不存在" });
        if (asInt(guild.level, 1) < lev) {
          return fillReply(protocol, 15339, { g2u3ild_lev: lev, r2e3s: 0, m2s3g: "公会等级不足" });
        }
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (pa.guildLevClaimed.includes(lev)) {
          return fillReply(protocol, 15339, { g2u3ild_lev: lev, r2e3s: 0, m2s3g: "已领取" });
        }
        const reward = parseGoodsStr(row.a2w3ard);
        if (reward.length) grantItems(ctx, reward);
        pa.guildLevClaimed.push(lev);
        savePlayer(ctx);
        return fillReply(protocol, 15339, { g2u3ild_lev: lev, r2e3s: 1, m2s3g: "ok" });
      },
    },

    // 15352: Guild list open heartbeat (no S→C schema)
    {
      id: 15352,
      status: "implemented",
      note: "协议无回包 schema（客户端打开公会列表后单向通知）；持久化玩家军团界面访问时间",
      fn: (ctx) => {
        if (ctx.player) {
          const pa = ensurePlayerArmy(ctx.player, ctx);
          const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
          syncGuildMembershipSnapshot(pa, guild, ctx);
          pa.lastTouchSec = nowSec(ctx);
          savePlayer(ctx);
        }
        return null;
      },
    },

    // 15360: Guild dungeon info
    {
      id: 15360,
      status: "implemented",
      note: "公会副本详情（Boss血量/伤害榜/挑战次数/通关奖励状态）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15360, {});
        const { guild, socialDb } = readGuildOfPlayer(ctx.store, ctx.player);
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (!guild) {
          return fillReply(protocol, 15360, {
            c2u3r_id: 1,
            h2p: dungeonStageMaxHp(1),
            m2a3x_hp: dungeonStageMaxHp(1),
            i2s3_skip: 0,
            r2a3nk_list: [],
            t2i3mes: pa.dungeon.usedTimes,
            b2u3y_times: pa.dungeon.buyTimes,
            d2u3n_reward: pa.dungeon.claimedRewards.map((id) => ({ i2d: id })),
          });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const dgn = ga.dungeon;
        const ranks = buildDungeonRankList(dgn.ranks, ctx.store, socialDb);
        persistBoth(ctx, acc);
        return fillReply(protocol, 15360, {
          c2u3r_id: dgn.curId,
          h2p: dgn.hp,
          m2a3x_hp: dgn.maxHp,
          i2s3_skip: dgn.curId > 1 ? 1 : 0,
          r2a3nk_list: ranks,
          t2i3mes: pa.dungeon.usedTimes,
          b2u3y_times: pa.dungeon.buyTimes,
          d2u3n_reward: pa.dungeon.claimedRewards.map((id) => ({ i2d: id })),
        });
      },
    },

    // 15361: Guild dungeon challenge
    {
      id: 15361,
      status: "implemented",
      note: "挑战公会副本（真实扣次数、确定性伤害、击杀推进关卡并奖励）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15361, { c2o3de: 0, m2s3g: "no player", t2i3mes: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15361, { c2o3de: 0, m2s3g: "未加入公会", t2i3mes: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const maxTimes = dungeonFreeTimes(ctx.config) + asInt(pa.dungeon.buyTimes, 0);
        if (pa.dungeon.usedTimes >= maxTimes) {
          return fillReply(protocol, 15361, { c2o3de: 0, m2s3g: "挑战次数不足", t2i3mes: pa.dungeon.usedTimes });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const dgn = ga.dungeon;
        const stageId = asInt(dgn.curId, 1);
        const reqId = asInt(ctx.data?.i2d, stageId);
        if (reqId > 0 && reqId !== stageId) {
          return fillReply(protocol, 15361, { c2o3de: 0, m2s3g: "关卡进度不匹配", t2i3mes: pa.dungeon.usedTimes });
        }
        const brief = safePlayerBrief(ctx.player);
        const stageRow = dungeonStageRow(ctx.config, stageId);
        const sim = simulateBattle({
          player: ctx.player,
          config: ctx.config,
          atkHeroes: buildScaledEngineHeroes(ctx.player, brief.fc, ctx.config),
          atkFc: brief.fc,
          enemyId: stageId,
          enemyFc: Math.max(5000, Math.round(dgn.maxHp * 0.45)),
          monId: asInt(stageRow?.m2o3n_model, 103020),
          enemyName: stageRow?.n2a3me || `第${stageId}关`,
          isBoss: true,
          maxRounds: 15,
          seed: brief.id * 1009 + stageId * 31 + (pa.dungeon.usedTimes + 1) * 17,
          battleType: 5,
        });
        const baseFloor = Math.max(15000, Math.floor(brief.fc * 1.1 + brief.level * 250));
        const hurt = Math.max(baseFloor, sim.totalDamageDealt > 0 ? Math.round(sim.totalDamageDealt * 5) : Math.floor(brief.fc * 2.5 + brief.level * 500));
        const killed = recordDungeonHit(dgn, ctx.player, hurt, ctx, ctx.config);
        const reward = parseGoodsStr(stageRow?.b2a3ttle_gain || "{20140101,5},{10,3000}");
        if (reward.length) grantItems(ctx, reward);
        pa.dungeon.usedTimes += 1;
        pa.dungeon.totalHurt = toNum(pa.dungeon.totalHurt) + hurt;
        bumpSalaryTask(pa, 3, 1);
        persistBoth(ctx, acc);
        const socialDb = readSocialDb(ctx.store);
        const ranks = buildDungeonRankList(dgn.ranks, ctx.store, socialDb);
        const guildMembers = readGuildMembers(ctx.store, guild, socialDb);
        const push15360To = (pid, mPlayer) => {
          const mPa = ensurePlayerArmy(mPlayer, ctx);
          const payload = fillReply(protocol, 15360, {
            c2u3r_id: dgn.curId,
            h2p: dgn.hp,
            m2a3x_hp: dgn.maxHp,
            i2s3_skip: dgn.curId > 1 ? 1 : 0,
            r2a3nk_list: ranks,
            t2i3mes: mPa.dungeon.usedTimes,
            b2u3y_times: mPa.dungeon.buyTimes,
            d2u3n_reward: mPa.dungeon.claimedRewards.map((id) => ({ i2d: id })),
          });
          if (pid === brief.id && typeof ctx.send === "function") ctx.send(15360, payload);
          else if (ctx.hub && typeof ctx.hub.sendToPlayer === "function") ctx.hub.sendToPlayer(pid, 15360, payload);
        };
        if (typeof ctx.send === "function") {
          ctx.send(15362, fillReply(protocol, 15362, {
            i2d: stageId,
            r2e3sult: 1,
            r2e3ward: reward.map((r) => ({ b2a3se_id: r.id, n2u3m: r.num })),
            r2e3play_id: sim.playId || 0,
            b2a3ttle_type: 5,
            r2o3und_end: sim.roundEnd || 1,
            r2o3und_max: sim.roundMax || 15,
            o2b3jects: sim.o2b3jects || [],
            p2_3stat: sim.p2_3stat || [],
            h2p: dgn.hp,
            m2a3x_hp: dgn.maxHp,
            l2a3st_hp: Math.max(0, dgn.hp + hurt),
          }));
        }
        for (const m of guildMembers) {
          if (m && m.player) push15360To(m.playerId, m.player);
        }
        if (killed) {
          notifyGuild(ctx, guild.id, 15367, { p2a3ss_log: dgn.passLog.slice(0, 15) }, { excludePlayerId: brief.id });
        }
        return fillReply(protocol, 15361, { c2o3de: 1, m2s3g: "ok", t2i3mes: pa.dungeon.usedTimes });
      },
    },

    // 15364: Guild dungeon sweep
    {
      id: 15364,
      status: "implemented",
      note: "扫荡公会副本（按当前关卡扣次数、结算伤害并奖励）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15364, { c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15364, { c2o3de: 0, m2s3g: "未加入公会" });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const maxTimes = dungeonFreeTimes(ctx.config) + asInt(pa.dungeon.buyTimes, 0);
        if (pa.dungeon.usedTimes >= maxTimes) {
          return fillReply(protocol, 15364, { c2o3de: 0, m2s3g: "挑战次数不足" });
        }
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const dgn = ga.dungeon;
        const stageId = asInt(dgn.curId, 1);
        const brief = safePlayerBrief(ctx.player);
        const hurt = Math.max(12000, Math.floor(brief.fc * 2 + brief.level * 400));
        const killed = recordDungeonHit(dgn, ctx.player, hurt, ctx, ctx.config);
        const stageRow = dungeonStageRow(ctx.config, stageId);
        const reward = parseGoodsStr(stageRow?.b2a3ttle_gain || "{20140101,5},{10,3000}");
        if (reward.length) grantItems(ctx, reward);
        pa.dungeon.usedTimes += 1;
        pa.dungeon.totalHurt = toNum(pa.dungeon.totalHurt) + hurt;
        bumpSalaryTask(pa, 3, 1);
        persistBoth(ctx, acc);
        const socialDb = readSocialDb(ctx.store);
        const ranks = buildDungeonRankList(dgn.ranks, ctx.store, socialDb);
        const guildMembers = readGuildMembers(ctx.store, guild, socialDb);
        if (typeof ctx.send === "function") {
          ctx.send(15362, fillReply(protocol, 15362, {
            i2d: stageId,
            r2e3sult: 1,
            r2e3ward: reward.map((r) => ({ b2a3se_id: r.id, n2u3m: r.num })),
            r2e3play_id: 0,
            b2a3ttle_type: 5,
            r2o3und_end: 1,
            r2o3und_max: 15,
            o2b3jects: [],
            p2_3stat: [],
            h2p: dgn.hp,
            m2a3x_hp: dgn.maxHp,
            l2a3st_hp: Math.max(0, dgn.hp + hurt),
          }));
        }
        for (const m of guildMembers) {
          if (!m || !m.player) continue;
          const mPa = ensurePlayerArmy(m.player, ctx);
          const payload = fillReply(protocol, 15360, {
            c2u3r_id: dgn.curId,
            h2p: dgn.hp,
            m2a3x_hp: dgn.maxHp,
            i2s3_skip: dgn.curId > 1 ? 1 : 0,
            r2a3nk_list: ranks,
            t2i3mes: mPa.dungeon.usedTimes,
            b2u3y_times: mPa.dungeon.buyTimes,
            d2u3n_reward: mPa.dungeon.claimedRewards.map((id) => ({ i2d: id })),
          });
          if (m.playerId === brief.id && typeof ctx.send === "function") ctx.send(15360, payload);
          else if (ctx.hub && typeof ctx.hub.sendToPlayer === "function") ctx.hub.sendToPlayer(m.playerId, 15360, payload);
        }
        if (killed) {
          notifyGuild(ctx, guild.id, 15367, { p2a3ss_log: dgn.passLog.slice(0, 15) }, { excludePlayerId: brief.id });
        }
        return fillReply(protocol, 15364, { c2o3de: 1, m2s3g: "ok" });
      },
    },

    // 15365: Buy guild dungeon attempt
    {
      id: 15365,
      status: "implemented",
      note: "购买公会副本挑战次数（读取 g4u5ild_dungeon_cfg[5] 扣费）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15365, { c2o3de: 0, m2s3g: "no player", b2u3y_times: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15365, { c2o3de: 0, m2s3g: "未加入公会", b2u3y_times: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const buyCfgMap = dungeonCfg(ctx.config)?.[5] || {};
        const nextIdx = pa.dungeon.buyTimes + 1;
        const buyRow = buyCfgMap[String(nextIdx)] || buyCfgMap["1"] || { m2a3x_times: 1, l2o3ss: "{1,50}" };
        const maxBuy = Math.max(1, asInt(buyRow.m2a3x_times, 1));
        const needVip = Math.max(0, asInt(buyRow.v2i3p_lev, 0));
        const curVip = Math.max(0, asInt(ctx.player?.state?.core?.vip, 0));
        if (needVip > 0 && curVip < needVip) {
          return fillReply(protocol, 15365, {
            c2o3de: 0,
            m2s3g: "VIP等级不足",
            b2u3y_times: pa.dungeon.buyTimes,
          });
        }
        if (pa.dungeon.buyTimes >= maxBuy) {
          return fillReply(protocol, 15365, {
            c2o3de: 0,
            m2s3g: "今日购买次数已达上限",
            b2u3y_times: pa.dungeon.buyTimes,
          });
        }
        const cost = parseGoodsStr(buyRow.l2o3ss || "{1,50}");
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 15365, { c2o3de: 0, m2s3g: "星钻不足", b2u3y_times: pa.dungeon.buyTimes });
        }
        pa.dungeon.buyTimes += 1;
        savePlayer(ctx);
        return fillReply(protocol, 15365, { c2o3de: 1, m2s3g: "ok", b2u3y_times: pa.dungeon.buyTimes });
      },
    },

    // 15366: Claim guild dungeon stage first-pass reward
    {
      id: 15366,
      status: "implemented",
      note: "领取公会副本首通奖励（幂等、真实发奖）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15366, { c2o3de: 0, m2s3g: "no player", i2d: 0 });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        const stageId = asInt(ctx.data?.i2d, 0);
        if (!guild) return fillReply(protocol, 15366, { c2o3de: 0, m2s3g: "未加入公会", i2d: stageId });
        if (stageId <= 0) return fillReply(protocol, 15366, { c2o3de: 0, m2s3g: "参数错误", i2d: stageId });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        if (pa.dungeon.claimedRewards.includes(stageId)) {
          return fillReply(protocol, 15366, { c2o3de: 0, m2s3g: "已领取", i2d: stageId });
        }
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        const maxStage = dungeonMaxStageId(ctx.config);
        const curId = asInt(ga.dungeon.curId, 1);
        const stageCleared = curId > stageId || (stageId === maxStage && curId === maxStage && asInt(ga.dungeon.hp, 1) <= 0);
        if (!stageCleared) {
          return fillReply(protocol, 15366, { c2o3de: 0, m2s3g: "关卡尚未通关", i2d: stageId });
        }
        const stageRow = dungeonStageRow(ctx.config, stageId);
        const reward = parseGoodsStr(stageRow?.f2i3rst_gain || "{20140101,40},{10,3000}");
        if (reward.length) grantItems(ctx, reward);
        pa.dungeon.claimedRewards.push(stageId);
        savePlayer(ctx);
        return fillReply(protocol, 15366, { c2o3de: 1, m2s3g: "ok", i2d: stageId });
      },
    },

    // 15367: Guild dungeon pass log
    {
      id: 15367,
      status: "implemented",
      note: "读取公会副本通关记录日志",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15367, { p2a3ss_log: [] });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15367, { p2a3ss_log: [] });
        const { db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        return fillReply(protocol, 15367, { p2a3ss_log: ga.dungeon.passLog.slice(0, 15) });
      },
    },

    // 15369: Guild leave / kick notification state + live hub push
    {
      id: 15369,
      status: "implemented",
      note: "检测公会离帮/被踢/解散状态并通过 ctx.hub.sendToPlayer 实时推送 15369（调度器周期巡检在线玩家）",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15369, { t2i3me: 0, t2y3pe: 0 });
        const pa = ensurePlayerArmy(ctx.player, ctx);
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        syncGuildMembershipSnapshot(pa, guild, ctx);
        savePlayer(ctx);
        return fillReply(protocol, 15369, {
          t2i3me: asInt(pa.lastLeaveSec, 0),
          t2y3pe: clampInt(pa.lastLeaveType, 0, 127),
        });
      },
    },

    // 15413: Guild boss open check
    {
      id: 15413,
      status: "implemented",
      note: "校验公会成员资格与军团Boss开启状态",
      fn: (ctx) => {
        if (!ctx.player) return fillReply(protocol, 15413, { c2o3de: 0, m2s3g: "no player" });
        const { guild } = readGuildOfPlayer(ctx.store, ctx.player);
        if (!guild) return fillReply(protocol, 15413, { c2o3de: 0, m2s3g: "未加入公会" });
        const { acc, db } = loadArmyDb(ctx.store);
        const ga = ensureGuildArmy(db, guild.id, ctx);
        ga.bossOpenCount = asInt(ga.bossOpenCount, 0) + 1;
        persistBoth(ctx, acc);
        return fillReply(protocol, 15413, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
}
