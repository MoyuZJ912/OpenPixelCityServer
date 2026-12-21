// Chat extended protocols (chatctrl.ts): 29 registered (incl. cs-only side-effect handlers 11603/11607).
//
// CS-only (no s1toc2 schema) protocols registered as side-effect handlers returning null:
//   - 11603: private chat mark-read notification ({r2i3d, c2h3annel}); persists readCursors.
//   - 11607: delete private chat entry ({p2l3ayer_id}); persists deletedPeers cursor respected by 11608.
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  grantItems,
  spendItems,
  readConfig,
  registerHandlers,
} from "../ext-helpers.js";
import {
  loadExtDb,
  saveExtDb,
  readSocialDb,
  resolvePlayerSnapshot,
  getGuildOfPlayer,
  getGuildPost,
  getGuildAidCfg,
  getUnionCfg,
  resolveUnionForPlayer,
  ensureAidWeekBucket,
  pushIfSchema,
} from "./shared.js";

const PATH = "systems/social-ext/chat-ext.js";

function getChatBucket(player) {
  const b = getBucket(player, "socialExt", "chat", () => ({
    vipOpen: 0,
    readCursors: {},
    deletedPeers: {},
    guildAid: {
      day: "",
      usedFree: 0,
      usedPaid: 0,
      helpCount: 0,
      lastTime: 0,
      resetTime: 0,
      awards: [],
      activeId: 0,
    },
    unionAid: {
      day: "",
      usedFree: 0,
      usedPaid: 0,
      helpCount: 0,
      lastTime: 0,
      resetTime: 0,
      awards: [],
      activeId: 0,
    },
  }));
  if (!b.readCursors || typeof b.readCursors !== "object" || Array.isArray(b.readCursors)) b.readCursors = {};
  if (!b.deletedPeers || typeof b.deletedPeers !== "object" || Array.isArray(b.deletedPeers)) b.deletedPeers = {};
  return b;
}

function buildAwardChoices(pool) {
  return (pool || []).map((a) => ({
    s2t3atue: 0,
    a2w3ard_id: a.awardId,
    r2e3ward: (a.rewards || []).map((r) => ({ b2a3se_id: r.id, n2u3m: r.num })),
  }));
}

function syncAidDaily(aidState, pool, ms) {
  const day = todayKey(ms);
  if (aidState.day !== day) {
    aidState.day = day;
    aidState.usedFree = 0;
    aidState.usedPaid = 0;
    aidState.helpCount = 0;
    aidState.awards = buildAwardChoices(pool);
  } else if (!Array.isArray(aidState.awards) || aidState.awards.length === 0) {
    aidState.awards = buildAwardChoices(pool);
  }
}

function makeAidHandlers({
  protocol,
  listId,
  requestId,
  closeId,
  helpId,
  statusId,
  rankId,
  refreshId,
  scopeKey,
  dbListKey,
  dbStatsKey,
  getScope,
  getCfg,
}) {
  function ensureScopeList(extDb, scopeId) {
    const key = String(scopeId);
    if (!Array.isArray(extDb[dbListKey][key])) extDb[dbListKey][key] = [];
    return extDb[dbListKey][key];
  }

  function findActiveForPlayer(extDb, scopeId, playerId, sec) {
    const list = ensureScopeList(extDb, scopeId);
    const id = toNum(playerId, 0);
    return list.find((e) => e && typeof e === "object" && !e.closed && toNum(e.playerId, 0) === id && toNum(e.overTime, 0) > sec) || null;
  }

  function statusReply(protocol, ctx, extDb, socialDb, scopeId, cfg) {
    const ms = nowMs(ctx);
    const sec = nowSec(ctx);
    const cb = getChatBucket(ctx.player);
    const st = cb[scopeKey];
    syncAidDaily(st, cfg.aidAwardPool, ms);
    const active = scopeId ? findActiveForPlayer(extDb, scopeId, ctx.player.id, sec) : null;
    const helpers = active && Array.isArray(active.helpers) ? active.helpers.filter((h) => h && typeof h === "object") : [];
    const aidIds = helpers.map((h) => ({ p2l3ayer_id: toNum(h.playerId, 0) }));
    const aidPlayerInfo = helpers.map((h) => {
      const snap = resolvePlayerSnapshot(ctx.store, socialDb, h.playerId);
      return {
        a2i3d_time: toNum(h.time, 0),
        p2l3ayer_id: toNum(h.playerId, 0),
        p2l3ayer_name: snap ? snap.name : String(h.name || `玩家${h.playerId}`),
      };
    });
    return fillReply(protocol, statusId, {
      c2u3r_times: helpers.length,
      n2e3ed_times: active ? toNum(active.needTimes, cfg.needTimes) : cfg.needTimes,
      s2t3art_time: active ? toNum(active.startTime, 0) : 0,
      o2v3er_time: active ? toNum(active.overTime, 0) : 0,
      l2a3st_time: toNum(st.lastTime, 0),
      r2e3set_time: toNum(st.resetTime, 0),
      h2e3lp_count: toNum(st.helpCount, 0),
      a2i3d_ids: aidIds,
      a2i3d_award_info: st.awards,
      a2i3d_player_info: aidPlayerInfo,
    });
  }

  return [
    {
      id: listId,
      status: "implemented",
      path: PATH,
      note: `${scopeKey} 祈愿/求助列表`,
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        const sec = nowSec(ctx);
        if (!scope.id) return fillReply(protocol, listId, { a2i3d_info: [] });
        const list = ensureScopeList(db, scope.id)
          .filter((e) => {
            if (!e || typeof e !== "object" || e.closed) return false;
            const helpers = Array.isArray(e.helpers) ? e.helpers : [];
            return toNum(e.overTime, 0) > sec && helpers.length < toNum(e.needTimes, 1);
          });
        const out = list.map((e) => {
          const helpers = Array.isArray(e.helpers) ? e.helpers.filter((h) => h && typeof h === "object") : [];
          const reward = Array.isArray(e.reward) ? e.reward.filter((r) => r && typeof r === "object") : [];
          const snap = resolvePlayerSnapshot(ctx.store, socialDb, e.playerId);
          return {
            c2u3r_times: helpers.length,
            n2e3ed_times: toNum(e.needTimes, 1),
            s2t3art_time: toNum(e.startTime, 0),
            o2v3er_time: toNum(e.overTime, 0),
            p2l3ayer_id: toNum(e.playerId, 0),
            p2l3ayer_level: snap ? snap.level : clampInt(e.playerLevel, 1, 65535),
            n2a3me: snap ? snap.name : String(e.playerName || `玩家${e.playerId}`),
            o2f3ficer: Math.max(1, toNum(e.officer, 1)),
            a2i3d_ids: helpers.map((h) => ({ p2l3ayer_id: toNum(h.playerId, 0) })),
            r2e3ward: reward.map((r) => ({ b2a3se_id: toNum(r.id, 0), n2u3m: toNum(r.num, 0) })),
            s2h3ow: [],
          };
        });
        return fillReply(protocol, listId, { a2i3d_info: out });
      },
    },
    {
      id: requestId,
      status: "implemented",
      path: PATH,
      note: `发起${scopeKey}求助`,
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        if (!scope.id) return fillReply(protocol, requestId, { r2e3s: 0, m2s3g: "尚未加入军团或联盟" });
        const cfg = getCfg(ctx.config);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const cb = getChatBucket(ctx.player);
        const st = cb[scopeKey];
        syncAidDaily(st, cfg.aidAwardPool, ms);
        const existing = findActiveForPlayer(db, scope.id, ctx.player.id, sec);
        if (existing) {
          return fillReply(protocol, requestId, { r2e3s: 0, m2s3g: "已有进行中的求助" });
        }
        if (st.usedFree < cfg.dailyAidCount) {
          st.usedFree += 1;
        } else if (st.usedPaid < cfg.dailyCostAidCount) {
          if (!spendItems(ctx, cfg.aidCost)) {
            return fillReply(protocol, requestId, { r2e3s: 0, m2s3g: "钻石不足" });
          }
          st.usedPaid += 1;
        } else {
          return fillReply(protocol, requestId, { r2e3s: 0, m2s3g: "今日求助次数已用完" });
        }
        const reqIds = Array.isArray(ctx.data?.a2w3ard_ids)
          ? ctx.data.a2w3ard_ids.map((x) => toNum(x?.i2d, 0)).filter((x) => x > 0)
          : [];
        const picked = [];
        for (const a of st.awards) {
          if (toNum(a.s2t3atue, 0) !== 0) continue;
          if (reqIds.length === 0 || reqIds.includes(toNum(a.a2w3ard_id, 0))) {
            a.s2t3atue = 1;
            picked.push(a);
            break;
          }
        }
        if (picked.length === 0) {
          return fillReply(protocol, requestId, { r2e3s: 0, m2s3g: "没有可求助的奖励" });
        }
        const reward = [];
        for (const a of picked) {
          for (const r of a.r2e3ward || []) {
            reward.push({ id: toNum(r.b2a3se_id, 0), num: toNum(r.n2u3m, 0) });
          }
        }
        const list = ensureScopeList(db, scope.id);
        const guildMem = socialDb?.guilds?.[String(scope.id)]?.members?.find((m) => toNum(m?.playerId, 0) === toNum(ctx.player.id, 0))
          || scope.guild?.members?.find((m) => toNum(m?.playerId, 0) === toNum(ctx.player.id, 0));
        const officerLv = guildMem
          ? Math.max(0, toNum(guildMem.post, 0))
          : Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1));
        const entry = {
          id: toNum(ctx.player.id, 0),
          playerId: toNum(ctx.player.id, 0),
          playerName: ctx.player.name || `玩家${ctx.player.id}`,
          playerLevel: clampInt(ctx.player.level, 1, 65535),
          officer: officerLv,
          startTime: sec,
          overTime: sec + Math.max(60, cfg.aidTime),
          needTimes: Math.max(1, cfg.needTimes),
          helpers: [],
          reward,
          awardIds: picked.map((p) => toNum(p.a2w3ard_id, 0)),
          closed: false,
        };
        const idx = list.findIndex((e) => e && typeof e === "object" && toNum(e.playerId, 0) === entry.playerId);
        if (idx >= 0) list[idx] = entry;
        else list.unshift(entry);
        st.lastTime = sec;
        st.activeId = entry.playerId;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, requestId, {
          r2e3s: 1,
          m2s3g: "ok",
          a2w3ard_ids: entry.awardIds.map((id) => ({ i2d: id })),
        });
      },
    },
    {
      id: closeId,
      status: "implemented",
      path: PATH,
      note: `关闭/领取${scopeKey}求助`,
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        if (!scope.id) return fillReply(protocol, closeId, { r2e3s: 0, m2s3g: "尚未加入军团或联盟" });
        const list = ensureScopeList(db, scope.id);
        const myId = toNum(ctx.player.id, 0);
        const entry = list.find((e) => e && typeof e === "object" && !e.closed && toNum(e.playerId, 0) === myId);
        if (!entry) return fillReply(protocol, closeId, { r2e3s: 0, m2s3g: "没有进行中的求助" });
        entry.closed = true;
        const helpers = Array.isArray(entry.helpers) ? entry.helpers : [];
        const reward = Array.isArray(entry.reward) ? entry.reward : [];
        if (helpers.length >= toNum(entry.needTimes, 1) && reward.length > 0) {
          grantItems(ctx, reward);
        }
        const cb = getChatBucket(ctx.player);
        cb[scopeKey].activeId = 0;
        for (const a of cb[scopeKey].awards || []) {
          if (a.s2t3atue === 1) a.s2t3atue = 2;
        }
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, closeId, { r2e3s: 1, m2s3g: "ok" });
      },
    },
    {
      id: helpId,
      status: "implemented",
      path: PATH,
      note: `助力${scopeKey}求助`,
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        if (!scope.id) return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "尚未加入军团或联盟" });
        const cfg = getCfg(ctx.config);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const cb = getChatBucket(ctx.player);
        const st = cb[scopeKey];
        syncAidDaily(st, cfg.aidAwardPool, ms);
        const targetId = toNum(ctx.data?.a2i3d_id, 0);
        const myId = toNum(ctx.player.id, 0);
        if (!targetId) return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "求助目标无效" });
        if (targetId === myId) return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "不能助力自己" });
        if (st.helpCount >= cfg.aidSomeOneLimit) {
          return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "今日助力次数已用完" });
        }
        const list = ensureScopeList(db, scope.id);
        const entry = list.find((e) => e && typeof e === "object" && !e.closed && toNum(e.playerId, 0) === targetId && toNum(e.overTime, 0) > sec);
        if (!entry) return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "求助已过期或不存在" });
        if (!Array.isArray(entry.helpers)) entry.helpers = [];
        if (entry.helpers.length >= toNum(entry.needTimes, 1)) {
          return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "该求助已满" });
        }
        if (entry.helpers.some((h) => h && toNum(h.playerId, 0) === myId)) {
          return fillReply(protocol, helpId, { r2e3s: 0, m2s3g: "已经助力过该玩家" });
        }
        entry.helpers.push({
          playerId: myId,
          name: ctx.player.name || `玩家${myId}`,
          time: sec,
        });
        st.helpCount += 1;
        const members = ensureAidWeekBucket(db[dbStatsKey], scope.id, ms);
        const mk = String(myId);
        if (!members[mk]) {
          members[mk] = {
            playerId: myId,
            name: ctx.player.name || `玩家${myId}`,
            level: clampInt(ctx.player.level, 1, 65535),
            weekVal: 0,
            val: 0,
          };
        }
        members[mk].name = ctx.player.name || members[mk].name;
        members[mk].level = clampInt(ctx.player.level, 1, 65535);
        members[mk].weekVal += 1;
        members[mk].val += 1;
        grantItems(ctx, [{ id: 2, num: 2000 }]);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, helpId, { r2e3s: 1, m2s3g: "ok" });
      },
    },
    {
      id: statusId,
      status: "implemented",
      path: PATH,
      note: `查询我的${scopeKey}求助状态`,
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        const cfg = getCfg(ctx.config);
        const reply = statusReply(protocol, ctx, db, socialDb, scope.id, cfg);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return reply;
      },
    },
    {
      id: rankId,
      status: "implemented",
      path: PATH,
      note: `${scopeKey}求助排行`,
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const scope = getScope(ctx, db, socialDb);
        if (!scope.id) return fillReply(protocol, rankId, { a2i3d_rank_list: [] });
        const members = ensureAidWeekBucket(db[dbStatsKey], scope.id, nowMs(ctx));
        const ranked = Object.values(members)
          .filter((m) => m && typeof m === "object" && toNum(m.playerId, 0) > 0)
          .sort((a, b) => toNum(b.weekVal, 0) - toNum(a.weekVal, 0) || toNum(b.val, 0) - toNum(a.val, 0) || toNum(a.playerId, 0) - toNum(b.playerId, 0))
          .slice(0, 50)
          .map((m, idx) => {
            const snap = resolvePlayerSnapshot(ctx.store, socialDb, m.playerId);
            return {
              p2l3ayer_id: toNum(m.playerId, 0),
              p2l3ayer_name: snap ? snap.name : String(m.name || `玩家${m.playerId}`),
              r2a3nk: clampInt(idx + 1, 1, 127),
              w2e3ek_val: toNum(m.weekVal, 0),
              v2a3l: toNum(m.val, 0),
              l2e3vel: snap ? snap.level : clampInt(m.level, 1, 65535),
              s2h3ow: [],
            };
          });
        return fillReply(protocol, rankId, { a2i3d_rank_list: ranked });
      },
    },
    {
      id: refreshId,
      status: "implemented",
      path: PATH,
      note: `刷新${scopeKey}求助奖励池`,
      fn: (ctx) => {
        const cfg = getCfg(ctx.config);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const cb = getChatBucket(ctx.player);
        const st = cb[scopeKey];
        syncAidDaily(st, cfg.aidAwardPool, ms);
        st.awards = buildAwardChoices(cfg.aidAwardPool);
        st.resetTime = sec;
        savePlayer(ctx);
        return fillReply(protocol, refreshId, { c2o3de: 1, m2s3g: "ok" });
      },
    },
  ];
}

function seedGuildLikeIfNeeded(store, extDb, socialDb, config, guild, player, sec) {
  const gKey = String(guild.id);
  if (!Array.isArray(extDb.guildLikes[gKey])) extDb.guildLikes[gKey] = [];
  if (extDb.guildLikes[gKey].length > 0) return extDb.guildLikes[gKey];
  const likesCfg = readConfig(config, "likes_cfg");
  const playTypes = likesCfg && likesCfg["2"] ? Object.keys(likesCfg["2"]) : ["1"];
  const playType = toNum(playTypes[0], 1);
  const rawMembers = Array.isArray(guild.members)
    ? guild.members.filter((m) => m && typeof m === "object" && toNum(m.playerId, 0) > 0)
    : [];
  const members = rawMembers.length > 0
    ? rawMembers.slice(0, 5)
    : [{ playerId: toNum(player.id, 0), post: 100, value: 100 }];
  const entry = {
    onlyId: extDb.nextLikeId++,
    guildId: toNum(guild.id, 0),
    playType,
    guildRank: 1,
    list: members.map((m, idx) => {
      const pid = toNum(m.playerId, 0);
      const snap = resolvePlayerSnapshot(store, socialDb, pid);
      return {
        id: pid,
        name: snap ? snap.name : (pid === toNum(player.id, 0) ? (player.name || `玩家${pid}`) : `玩家${pid}`),
        guildPost: clampInt(m.post, 0, 255),
        rank: idx + 1,
        val: Math.max(100, toNum(m.value, 100)),
      };
    }),
    likesList: [],
    reward: [{ item_id: 2, item_num: 1000 }],
    sec,
  };
  extDb.guildLikes[gKey].unshift(entry);
  return extDb.guildLikes[gKey];
}

function formatLikeEntry(store, socialDb, e) {
  return {
    only_id: toNum(e.onlyId, 0),
    guild_id: toNum(e.guildId, 0),
    play_type: toNum(e.playType, 0),
    guild_rank: toNum(e.guildRank, 0),
    list: (Array.isArray(e.list) ? e.list : [])
      .filter((x) => x && typeof x === "object")
      .map((x) => {
        const snap = resolvePlayerSnapshot(store, socialDb, x.id);
        return {
          id: toNum(x.id, 0),
          name: snap ? snap.name : String(x.name || `玩家${x.id}`),
          guild_post: clampInt(x.guildPost, 0, 255),
          rank: toNum(x.rank, 0),
          val: toNum(x.val, 0),
        };
      }),
    likes_list: (Array.isArray(e.likesList) ? e.likesList : [])
      .filter((x) => x && typeof x === "object")
      .map((x) => ({
        player_id: toNum(x.playerId, 0),
        rank: toNum(x.rank, 0),
      })),
    reward: (Array.isArray(e.reward) ? e.reward : [])
      .filter((r) => r && typeof r === "object")
      .map((r) => ({ item_id: toNum(r.item_id, 0), item_num: toNum(r.item_num, 0) })),
    sec: toNum(e.sec, 0),
  };
}

export function registerChatExt(dispatch, deps) {
  const { protocol } = deps;
  const defs = [
    {
      id: 11603,
      status: "implemented",
      path: PATH,
      note: "私聊已读游标上报（无 S->C schema，持久化 readCursors 并返回 null）",
      fn: (ctx) => {
        const rid = toNum(ctx.data?.r2i3d, 0);
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const cb = getChatBucket(ctx.player);
        const ck = String(channel);
        const prev = toNum(cb.readCursors[ck], 0);
        if (rid > prev) cb.readCursors[ck] = rid;
        savePlayer(ctx);
        return null;
      },
    },
    {
      id: 11607,
      status: "implemented",
      path: PATH,
      note: "删除私聊会话游标（无 S->C schema，持久化 deletedPeers 供 11608 过滤并返回 null）",
      fn: (ctx) => {
        const peerId = toNum(ctx.data?.p2l3ayer_id, 0);
        if (!peerId) return null;
        const { db } = loadExtDb(ctx.store);
        const cb = getChatBucket(ctx.player);
        cb.deletedPeers[String(peerId)] = {
          atMs: nowMs(ctx),
          msgSeq: Math.max(0, toNum(db.nextMsgSeq, 1) - 1),
        };
        savePlayer(ctx);
        return null;
      },
    },
    {
      id: 11608,
      status: "implemented",
      path: PATH,
      note: "查询私聊历史/离线消息（只读聚合 xkSocialDb.messages + socialExtDb.privateMessages，尊重 11607 删除游标）",
      fn: (ctx) => {
        const targetId = toNum(ctx.data?.t2a3r_player_id, 0);
        const myId = toNum(ctx.player?.id, 0);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const target = resolvePlayerSnapshot(ctx.store, socialDb, targetId);
        const cb = getChatBucket(ctx.player);
        const del = cb.deletedPeers[String(targetId)];
        const delMs = del && typeof del === "object" ? toNum(del.atMs, 0) : toNum(del, 0);
        const delSeq = del && typeof del === "object" ? toNum(del.msgSeq, 0) : 0;
        const msgs = [];
        for (const m of socialDb.messages) {
          if (!m || typeof m !== "object" || toNum(m.channel, 0) !== 5) continue;
          const from = toNum(m.playerId, 0);
          const to = toNum(m.targetPlayerId, 0);
          if ((from === myId && to === targetId) || (from === targetId && to === myId)) {
            const tMs = toNum(m.timeMs, 0) || toNum(m.talkTime ?? m.time, 0) * 1000;
            if (delMs > 0 && tMs > 0 && tMs <= delMs) continue;
            msgs.push({ c2h3annel: 5, m2s3g: String(m.msg || "") });
          }
        }
        for (const m of db.privateMessages) {
          if (!m || typeof m !== "object") continue;
          const from = toNum(m.fromId, 0);
          const to = toNum(m.toId, 0);
          if ((from === myId && to === targetId) || (from === targetId && to === myId)) {
            const seq = toNum(m.seq, 0);
            const tMs = toNum(m.timeMs, 0) || toNum(m.time, 0) * 1000;
            if (delSeq > 0 && seq > 0) {
              if (seq <= delSeq) continue;
            } else if (delMs > 0 && tMs > 0 && tMs <= delMs) {
              continue;
            }
            msgs.push({ c2h3annel: toNum(m.channel, 3), m2s3g: String(m.msg || "") });
          }
        }
        return fillReply(protocol, 11608, {
          r2e3s: 1,
          m2s3g: "ok",
          t2a3r_player_id: targetId,
          t2a3r_player_name: target ? target.name : "",
          t2a3lk_msg: msgs.slice(-50),
        });
      },
    },
    {
      id: 11609,
      status: "implemented",
      path: PATH,
      note: "举报玩家/聊天内容，持久化至 socialExtDb.reports",
      fn: (ctx) => {
        const targetId = toNum(ctx.data?.i2d, 0);
        const content = String(ctx.data?.c2o3ntent ?? "").trim();
        if (!targetId) return fillReply(protocol, 11609, { r2e3s: 0, m2s3g: "目标无效" });
        const { acc, db } = loadExtDb(ctx.store);
        db.reports.unshift({
          reporterId: toNum(ctx.player.id, 0),
          targetId,
          type: clampInt(ctx.data?.t2y3pe, -128, 127),
          content: content.slice(0, 300),
          evidence: String(ctx.data?.e2v3idence ?? "").slice(0, 500),
          time: nowSec(ctx),
        });
        if (db.reports.length > 200) db.reports.length = 200;
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11609, { r2e3s: 1, m2s3g: "举报已提交" });
      },
    },
    {
      id: 11615,
      status: "implemented",
      path: PATH,
      note: "聊天分享链接/消息，持久化至 socialExtDb.shares（私聊同步写入 privateMessages）",
      fn: (ctx) => {
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const targetId = toNum(ctx.data?.t2a3r_player_id, 0);
        const msg = String(ctx.data?.m2s3g ?? "").trim();
        if (!msg) return fillReply(protocol, 11615, { c2o3de: 0, m2s3g: "分享内容不能为空" });
        const socialDb = readSocialDb(ctx.store);
        if (channel === 4 && !getGuildOfPlayer(ctx.store, socialDb, ctx.player)) {
          return fillReply(protocol, 11615, { c2o3de: 0, m2s3g: "尚未加入公会" });
        }
        const { acc, db } = loadExtDb(ctx.store);
        const rec = {
          seq: db.nextMsgSeq++,
          channel,
          fromId: toNum(ctx.player.id, 0),
          fromName: ctx.player.name || `玩家${ctx.player.id}`,
          toId: targetId,
          srvId: toNum(ctx.data?.t2a3r_srv_id, 0),
          msg: msg.slice(0, 500),
          time: nowSec(ctx),
          timeMs: nowMs(ctx),
        };
        db.shares.unshift(rec);
        if (db.shares.length > 200) db.shares.length = 200;
        if (channel === 3 && targetId > 0) {
          db.privateMessages.push(rec);
          if (db.privateMessages.length > 400) db.privateMessages.splice(0, db.privateMessages.length - 400);
        }
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11615, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 11618,
      status: "implemented",
      path: PATH,
      note: "创建阵营/战报分享缓存 ID",
      fn: (ctx) => {
        const campType = toNum(ctx.data?.c2a3mp_type, 0);
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        const socialDb = readSocialDb(ctx.store);
        if (channel === 4 && !getGuildOfPlayer(ctx.store, socialDb, ctx.player)) {
          return fillReply(protocol, 11618, { r2e3s: 0, m2s3g: "尚未加入公会" });
        }
        const { acc, db } = loadExtDb(ctx.store);
        const cacheId = db.nextCacheId++;
        const srvUid = 1;
        db.shareCaches[`${srvUid}:${cacheId}`] = {
          srvUid,
          cacheId,
          campType,
          channel,
          ownerId: toNum(ctx.player.id, 0),
          ownerName: ctx.player.name || `玩家${ctx.player.id}`,
          views: 0,
          time: nowSec(ctx),
        };
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11618, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: srvUid,
          c2a3che_id: cacheId,
          c2a3mp_type: campType,
          c2h3annel: channel,
        });
      },
    },
    {
      id: 11619,
      status: "implemented",
      path: PATH,
      note: "查看分享缓存并校验存在性",
      fn: (ctx) => {
        const srvUid = toNum(ctx.data?.s2r3v_uid, 0);
        const cacheId = toNum(ctx.data?.c2a3che_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const entry = db.shareCaches[`${srvUid}:${cacheId}`];
        if (!entry) {
          return fillReply(protocol, 11619, {
            r2e3s: 0,
            m2s3g: "分享已失效",
            s2r3v_uid: srvUid,
            c2a3che_id: cacheId,
          });
        }
        entry.views = toNum(entry.views, 0) + 1;
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11619, {
          r2e3s: 1,
          m2s3g: "ok",
          s2r3v_uid: entry.srvUid,
          c2a3che_id: entry.cacheId,
        });
      },
    },
    {
      id: 11634,
      status: "partial",
      path: PATH,
      note: "VIP 客服开关状态（本地标志位，无外部客服后端）",
      fn: (ctx) => {
        const cb = getChatBucket(ctx.player);
        return fillReply(protocol, 11634, { i2s3_open: cb.vipOpen ? 1 : 0 });
      },
    },
    {
      id: 11635,
      status: "partial",
      path: PATH,
      note: "VIP 客服请求确认（本地确认，无外部客服系统）",
      fn: (ctx) => fillReply(protocol, 11635, { c2o3de: 1, m2s3g: "ok" }),
    },
    {
      id: 11640,
      status: "implemented",
      path: PATH,
      note: "公会战绩点赞列表（按公会持久化于 socialExtDb.guildLikes）",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const guild = getGuildOfPlayer(ctx.store, socialDb, ctx.player);
        if (!guild) return fillReply(protocol, 11640, { all_list: [] });
        const before = Array.isArray(db.guildLikes[String(guild.id)]) ? db.guildLikes[String(guild.id)].length : 0;
        const entries = seedGuildLikeIfNeeded(ctx.store, db, socialDb, ctx.config, guild, ctx.player, nowSec(ctx));
        if (before === 0 && entries.length > 0) saveExtDb(ctx.store, acc);
        return fillReply(protocol, 11640, { all_list: entries.map((e) => formatLikeEntry(ctx.store, socialDb, e)) });
      },
    },
    {
      id: 11641,
      status: "implemented",
      path: PATH,
      note: "单条公会点赞战报（11642 实时向公会在线成员推送 11641；直查返回最新一条）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const guild = getGuildOfPlayer(ctx.store, socialDb, ctx.player);
        const entries = guild ? db.guildLikes[String(guild.id)] : null;
        if (!Array.isArray(entries) || entries.length === 0) return fillReply(protocol, 11641, {});
        return fillReply(protocol, 11641, formatLikeEntry(ctx.store, socialDb, entries[0]));
      },
    },
    {
      id: 11642,
      status: "implemented",
      path: PATH,
      note: "公会战绩点赞，防重复并发放点赞奖励（通过 ctx.hub 向全公会实时推送 11641）",
      fn: (ctx) => {
        const onlyId = toNum(ctx.data?.only_id, 0);
        const rank = toNum(ctx.data?.rank, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const guild = getGuildOfPlayer(ctx.store, socialDb, ctx.player);
        if (!guild) return fillReply(protocol, 11642, { c2o3de: 0, m2s3g: "尚未加入公会" });
        const entries = seedGuildLikeIfNeeded(ctx.store, db, socialDb, ctx.config, guild, ctx.player, nowSec(ctx));
        const entry = entries.find((e) => e && toNum(e.onlyId, 0) === onlyId);
        if (!entry) return fillReply(protocol, 11642, { c2o3de: 0, m2s3g: "点赞目标不存在" });
        if (!Array.isArray(entry.likesList)) entry.likesList = [];
        const myId = toNum(ctx.player.id, 0);
        if (entry.likesList.some((x) => x && toNum(x.playerId, 0) === myId && toNum(x.rank, 0) === rank)) {
          return fillReply(protocol, 11642, { c2o3de: 0, m2s3g: "已经点过赞了" });
        }
        entry.likesList.push({ playerId: myId, rank });
        const reward = (Array.isArray(entry.reward) ? entry.reward : [])
          .filter((r) => r && typeof r === "object")
          .map((r) => ({ id: toNum(r.item_id, 0), num: toNum(r.item_num, 0) }))
          .filter((r) => r.id > 0 && r.num > 0);
        grantItems(ctx, reward.length > 0 ? reward : [{ id: 2, num: 1000 }]);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        const likePayload = fillReply(protocol, 11641, formatLikeEntry(ctx.store, socialDb, entry));
        const hub = ctx?.hub;
        if (hub && typeof hub.sendToGuild === "function") {
          try { hub.sendToGuild(guild.id, 11641, likePayload, { excludePlayerId: myId }); } catch {}
        }
        let selfSent = 0;
        if (hub && typeof hub.sendToPlayer === "function") {
          try { selfSent = Number(hub.sendToPlayer(myId, 11641, likePayload)) || 0; } catch {}
        }
        if (!selfSent) pushIfSchema(ctx, protocol, 11641, likePayload);
        return fillReply(protocol, 11642, { c2o3de: 1, m2s3g: "点赞成功" });
      },
    },
    {
      id: 12044,
      status: "implemented",
      path: PATH,
      note: "聊天展示阵容快照（读取 core.heroes 完整字段含 link_id/link_weapon/extra_attr）",
      fn: (ctx) => {
        const rawList = Array.isArray(ctx.player?.state?.core?.heroes?.list)
          ? ctx.player.state.core.heroes.list.filter((h) => h && typeof h === "object")
          : [];
        const heroes = rawList.slice(0, 6);
        if (heroes.length === 0) return fillReply(protocol, 12044, { l2i3st: [] });
        const myId = toNum(ctx.player.id, 0);
        const posList = heroes.map((h, i) => ({
          p2o3s: i,
          i2d: toNum(h.i2d ?? h.id ?? i + 1, i + 1),
          p2l3ayer_id: myId,
          h2n3_base_id: toNum(h.b2a3se_id ?? h.base_id, 0),
        }));
        const list = heroes.map((h, i) => ({
          i2d: toNum(h.i2d ?? h.id ?? i + 1, i + 1),
          b2a3se_id: toNum(h.b2a3se_id ?? h.base_id, 0),
          s2t3age: toNum(h.s2t3age ?? h.stage, 0),
          l2e3vel: Math.max(1, toNum(h.l2e3vel ?? h.level, 1)),
          s2t3ar: Math.max(1, toNum(h.s2t3ar ?? h.star, 1)),
          l2i3nk_id: toNum(h.l2i3nk_id, 0),
          l2i3nk_weapon: clampInt(h.l2i3nk_weapon, 0, 127),
          e2x3tra_attr: Array.isArray(h.e2x3tra_attr)
            ? h.e2x3tra_attr
                .filter((a) => a && typeof a === "object")
                .map((a) => ({ k: toNum(a.k ?? a.k2e3y ?? a.t2y3pe, 0), v: Math.max(0, toNum(a.v ?? a.v2a3lue, 0)) }))
            : [],
        }));
        return fillReply(protocol, 12044, {
          l2i3st: [{ t2y3pe: 1, p2o3s_list: posList, l2i3st: list }],
        });
      },
    },
    {
      id: 15445,
      status: "implemented",
      path: PATH,
      note: "聊天英雄支援/展示历史消息列表",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const myId = toNum(ctx.player.id, 0);
        const msgList = db.supportMsgs
          .filter((m) => m && typeof m === "object" && (toNum(m.playerId, 0) === myId || toNum(m.targetId, 0) === myId))
          .slice(0, 50)
          .map((m) => {
            const snap = resolvePlayerSnapshot(ctx.store, socialDb, m.playerId);
            return {
              p_type: toNum(m.pType, 0),
              pos: toNum(m.pos, 0),
              t2a3lk_time: toNum(m.talkTime, 0),
              t2a3r_player_id: toNum(m.targetId, 0),
              t2a3r_srv_id: 0,
              p2l3ayer_id: toNum(m.playerId, 0),
              s2r3v_id: 0,
              n2a3me: snap ? snap.name : String(m.name || `玩家${m.playerId}`),
              s2e3x: snap ? snap.sex : toNum(m.sex, 0),
              l2e3v: snap ? snap.level : toNum(m.level, 1),
              s2h3ow: [],
              o2f3ficer: 1,
              hero_id: toNum(m.heroId, 0),
              hero_bid: toNum(m.heroBid, 0),
              star: toNum(m.star, 1),
              level: toNum(m.heroLevel, 1),
              stage: toNum(m.stage, 0),
              link_weapon: toNum(m.linkWeapon, 0),
              color: toNum(m.color, 0),
              career: toNum(m.career, 0),
              realm: toNum(m.realm, 0),
              fashion_id: toNum(m.fashionId, 0),
              red_status: toNum(m.redStatus, 0),
            };
          });
        return fillReply(protocol, 15445, { msg_list: msgList });
      },
    },
    {
      id: 15446,
      status: "partial",
      path: PATH,
      note: "聊天英雄支援状态更新（通常为推送，直查时返回最新一条）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const myId = toNum(ctx.player.id, 0);
        const m = db.supportMsgs.find((x) => x && typeof x === "object" && (toNum(x.playerId, 0) === myId || toNum(x.targetId, 0) === myId));
        if (!m) return fillReply(protocol, 15446, {});
        const snap = resolvePlayerSnapshot(ctx.store, socialDb, m.playerId);
        return fillReply(protocol, 15446, {
          p_type: toNum(m.pType, 0),
          pos: toNum(m.pos, 0),
          t2a3lk_time: toNum(m.talkTime, 0),
          t2a3r_player_id: toNum(m.targetId, 0),
          t2a3r_srv_id: 0,
          p2l3ayer_id: toNum(m.playerId, 0),
          s2r3v_id: 0,
          n2a3me: snap ? snap.name : String(m.name || `玩家${m.playerId}`),
          s2e3x: snap ? snap.sex : toNum(m.sex, 0),
          l2e3v: snap ? snap.level : toNum(m.level, 1),
          s2h3ow: [],
          o2f3ficer: 1,
          hero_id: toNum(m.heroId, 0),
          hero_bid: toNum(m.heroBid, 0),
          star: toNum(m.star, 1),
          level: toNum(m.heroLevel, 1),
          stage: toNum(m.stage, 0),
          link_weapon: toNum(m.linkWeapon, 0),
          color: toNum(m.color, 0),
          career: toNum(m.career, 0),
          realm: toNum(m.realm, 0),
          fashion_id: toNum(m.fashionId, 0),
          red_status: toNum(m.redStatus, 0),
          status: toNum(m.status, 0),
        });
      },
    },
    ...makeAidHandlers({
      protocol,
      listId: 15327,
      requestId: 15328,
      closeId: 15330,
      helpId: 15331,
      statusId: 15332,
      rankId: 15333,
      refreshId: 15399,
      scopeKey: "guildAid",
      dbListKey: "guildAids",
      dbStatsKey: "guildAidStats",
      getScope: (ctx, _extDb, socialDb) => {
        const g = getGuildOfPlayer(ctx.store, socialDb, ctx.player);
        return { id: g ? g.id : 0, post: g ? getGuildPost(g, ctx.player.id) : 0 };
      },
      getCfg: getGuildAidCfg,
    }),
    ...makeAidHandlers({
      protocol,
      listId: 22035,
      requestId: 22036,
      closeId: 22038,
      helpId: 22039,
      statusId: 22040,
      rankId: 22041,
      refreshId: 22042,
      scopeKey: "unionAid",
      dbListKey: "unionAids",
      dbStatsKey: "unionAidStats",
      getScope: (ctx, extDb, socialDb) => {
        const { union } = resolveUnionForPlayer(ctx, extDb, socialDb);
        return { id: union ? union.id : 0 };
      },
      getCfg: (config) => {
        const ucfg = getUnionCfg(config);
        return {
          needTimes: ucfg.needTimes,
          aidTime: ucfg.aidTime,
          dailyAidCount: ucfg.dailyAidCount,
          dailyCostAidCount: ucfg.dailyCostAidCount,
          aidSomeOneLimit: ucfg.aidSomeOneLimit,
          aidCost: ucfg.aidCost,
          aidAwardPool: ucfg.aidAwardPool,
        };
      },
    }),
  ];

  return registerHandlers(dispatch, protocol, defs, PATH);
}
