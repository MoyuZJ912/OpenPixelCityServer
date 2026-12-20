// Friend extended protocols (friendctrl.ts): 26 sworn-team (13100-13125) + 15001.
// Backed by sworn_team_cfg and persisted in player.state.socialExt.sworn and socialExtDb.
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  weekKey,
  getBucket,
  savePlayer,
  grantItems,
  spendItems,
  canAffordItems,
  parseGoodsStr,
  readConfig,
  registerHandlers,
} from "../ext-helpers.js";
import {
  loadExtDb,
  saveExtDb,
  readSocialDb,
  resolvePlayerSnapshot,
  pushIfSchema,
} from "./shared.js";

const PATH = "systems/social-ext/friend-ext.js";

function getSwornCfg(config) {
  const cfg = readConfig(config, "sworn_team_cfg") || {};
  const c1 = cfg["1"] || {};
  const val = (k, def) => (c1[k] && c1[k].v2a3lue !== undefined ? c1[k].v2a3lue : def);
  return {
    createCost: [{ id: 1, num: Math.max(0, toNum(val("create_cost", 100), 100)) }],
    teamMax: Math.max(1, toNum(val("team_max", 3), 3)),
    treasureScore: Math.max(1, toNum(val("treasure_score", 30), 30)),
    treasureReward: parseGoodsStr(String(val("treasure_reward", "{7,500}"))),
    modifyNameItem: toNum(val("modify_name_cost", 26002), 26002),
    tasks: cfg["3"] && typeof cfg["3"] === "object" ? cfg["3"] : {},
  };
}

function getSwornBucket(player) {
  return getBucket(player, "socialExt", "sworn", () => ({
    teamId: 0,
    day: "",
    week: "",
    dayScore: 0,
    weekScore: 0,
    tasks: {},
  }));
}

function syncSwornDaily(sb, cfg, ms) {
  const day = todayKey(ms);
  const wk = weekKey(ms);
  if (sb.day !== day) {
    sb.day = day;
    sb.dayScore = 0;
    sb.tasks = {};
    for (const [tid, row] of Object.entries(cfg.tasks)) {
      const id = toNum(tid, 0);
      if (!id) continue;
      // Task 1 ("每日登录") starts completed so players can immediately claim it.
      sb.tasks[String(id)] = {
        taskId: id,
        num: id === 1 ? Math.max(1, toNum(row?.t2a3rget, 1)) : 0,
        isGet: 0,
      };
    }
  }
  if (sb.week !== wk) {
    sb.week = wk;
    sb.weekScore = 0;
  }
  if (!sb.tasks || typeof sb.tasks !== "object") sb.tasks = {};
}

function ensureTeamMember(team, player, sec) {
  if (!Array.isArray(team.mems)) team.mems = [];
  const id = toNum(player.id, 0);
  let m = team.mems.find((x) => x && typeof x === "object" && toNum(x.id, 0) === id);
  if (!m) {
    m = {
      id,
      name: player.name || `玩家${id}`,
      level: clampInt(player.level, 1, 65535),
      score: 0,
      weekScore: 0,
      dayScore: 0,
      joinTick: sec,
      fc: Math.max(1000, toNum(player.state?.core?.f2c, 0) || toNum(player.level, 1) * 1000),
    };
    team.mems.push(m);
  } else {
    m.name = player.name || m.name;
    m.level = clampInt(player.level, 1, 65535);
    m.fc = Math.max(toNum(m.fc, 0), toNum(player.state?.core?.f2c, 0) || m.level * 1000);
  }
  return m;
}

function findTeamOfPlayer(extDb, player) {
  const myId = toNum(player?.id, 0);
  if (!myId) return null;
  const sb = getSwornBucket(player);
  let team = sb.teamId ? extDb.swornTeams[String(sb.teamId)] : null;
  if (team && typeof team === "object" && Array.isArray(team.mems) && team.mems.some((m) => m && toNum(m.id, 0) === myId)) {
    return team;
  }
  // Recover team binding if another player accepted/invited/kicked/disbanded us while offline.
  for (const t of Object.values(extDb.swornTeams)) {
    if (t && typeof t === "object" && Array.isArray(t.mems) && t.mems.some((m) => m && toNum(m.id, 0) === myId)) {
      sb.teamId = toNum(t.id, 0);
      return t;
    }
  }
  if (sb.teamId) sb.teamId = 0;
  return null;
}

function formatMem(store, socialDb, m) {
  if (!m || typeof m !== "object") {
    return {
      i2d: 0, l2e3vel: 1, s2h3ow: [], n2a3me: "", s2c3ore: 0, join_tick: 0, f2c: 1000,
      logout_tick: 0, week_score: 0, day_score: 0, server_uid: 1,
    };
  }
  const mid = toNum(m.id, 0);
  const snap = resolvePlayerSnapshot(store, socialDb, mid);
  return {
    i2d: mid,
    l2e3vel: snap ? snap.level : clampInt(m.level, 1, 65535),
    s2h3ow: [],
    n2a3me: snap ? snap.name : (m.name || `玩家${mid}`),
    s2c3ore: Math.max(0, toNum(m.score, 0)),
    join_tick: Math.max(0, toNum(m.joinTick, 0)),
    f2c: snap ? snap.fc : Math.max(1000, toNum(m.fc, 1000)),
    logout_tick: snap ? (snap.online ? 0 : snap.lastLogoutSec) : 0,
    week_score: Math.max(0, toNum(m.weekScore, 0)),
    day_score: Math.max(0, toNum(m.dayScore, 0)),
    server_uid: 1,
  };
}

function formatCandidate(store, socialDb, playerId) {
  const snap = resolvePlayerSnapshot(store, socialDb, playerId);
  if (!snap) return null;
  return {
    i2d: snap.id,
    l2e3vel: snap.level,
    s2h3ow: [],
    n2a3me: snap.name,
    f2c: snap.fc,
    logout_tick: snap.online ? 0 : snap.lastLogoutSec,
    server_uid: 1,
    o2f3ficer_id: 1,
  };
}

function formatTeamBrief(store, socialDb, team) {
  return {
    i2d: team.id,
    s2c3ore: Math.max(0, toNum(team.score, 0)),
    n2a3me: String(team.name || ""),
    mems: (team.mems || []).map((m) => formatMem(store, socialDb, m)),
    l2e3ader_id: toNum(team.leaderId, 0),
  };
}

function clearPlayerPending(extDb, playerId) {
  const id = toNum(playerId, 0);
  delete extDb.swornInvites[String(id)];
  for (const t of Object.values(extDb.swornTeams)) {
    if (!t || typeof t !== "object") continue;
    if (Array.isArray(t.applys)) {
      t.applys = t.applys.filter((pid) => toNum(pid, 0) !== id);
    }
    if (Array.isArray(t.invitedIds)) {
      t.invitedIds = t.invitedIds.filter((pid) => toNum(pid, 0) !== id);
    }
  }
}

function memberIdsInAnyTeam(extDb) {
  const set = new Set();
  for (const t of Object.values(extDb.swornTeams)) {
    if (!t || typeof t !== "object") continue;
    for (const m of t.mems || []) {
      if (m && typeof m === "object") {
        const id = toNum(m.id, 0);
        if (id > 0) set.add(id);
      }
    }
  }
  return set;
}

function candidatePlayerIds(extDb, socialDb, player) {
  const myId = toNum(player.id, 0);
  const inTeam = memberIdsInAnyTeam(extDb);
  const friends = Array.isArray(player.state?.social?.friends) ? player.state.social.friends.map((x) => toNum(x, 0)) : [];
  const all = new Set(friends);
  for (const k of Object.keys(socialDb.players)) all.add(toNum(k, 0));
  const out = [];
  for (const id of all) {
    if (!id || id === myId || inTeam.has(id)) continue;
    out.push(id);
  }
  // Friends first
  out.sort((a, b) => (friends.includes(b) ? 1 : 0) - (friends.includes(a) ? 1 : 0) || a - b);
  return out;
}

export function registerFriendExt(dispatch, deps) {
  const { protocol } = deps;
  const defs = [
    {
      id: 13100,
      status: "implemented",
      path: PATH,
      note: "查询我的结义小队信息与每日任务",
      fn: (ctx) => {
        const cfg = getSwornCfg(ctx.config);
        const ms = nowMs(ctx);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const sb = getSwornBucket(ctx.player);
        syncSwornDaily(sb, cfg, ms);
        const team = findTeamOfPlayer(db, ctx.player);
        const tasks = Object.values(sb.tasks).map((t) => ({
          t2a3sk_id: t.taskId,
          n2u3m: t.num,
          i2s3_get: t.isGet ? 1 : 0,
        }));
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        if (!team) {
          return fillReply(protocol, 13100, {
            i2d: 0,
            s2c3ore: 0,
            n2a3me: "",
            t2a3sks: tasks,
            mems: [],
            l2e3ader_id: 0,
            treasure_score: 0,
          });
        }
        return fillReply(protocol, 13100, {
          i2d: team.id,
          s2c3ore: Math.max(0, toNum(team.score, 0)),
          n2a3me: team.name,
          t2a3sks: tasks,
          mems: team.mems.map((m) => formatMem(ctx.store, socialDb, m)),
          l2e3ader_id: team.leaderId,
          treasure_score: Math.max(0, toNum(team.treasureScore, 0)),
        });
      },
    },
    {
      id: 13101,
      status: "implemented",
      path: PATH,
      note: "领取结义每日任务奖励并累加情义值/宝箱积分",
      fn: (ctx) => {
        const taskId = toNum(ctx.data?.t2a3sk_id, 0);
        const cfg = getSwornCfg(ctx.config);
        const ms = nowMs(ctx);
        const { acc, db } = loadExtDb(ctx.store);
        const sb = getSwornBucket(ctx.player);
        syncSwornDaily(sb, cfg, ms);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13101, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        const row = cfg.tasks[String(taskId)];
        const st = sb.tasks[String(taskId)];
        if (!row || !st) return fillReply(protocol, 13101, { c2o3de: 0, m2s3g: "任务不存在" });
        if (st.isGet) return fillReply(protocol, 13101, { c2o3de: 0, m2s3g: "任务奖励已领取" });
        const target = Math.max(1, toNum(row.t2a3rget, 1));
        if (st.num < target) return fillReply(protocol, 13101, { c2o3de: 0, m2s3g: "任务未完成" });
        st.isGet = 1;
        const gain = parseGoodsStr(String(row.n2o3rmal_gain || ""));
        if (gain.length > 0) grantItems(ctx, gain);
        const contrib = Math.max(1, toNum(row.contribute, 5));
        team.score = toNum(team.score, 0) + contrib;
        team.treasureScore = toNum(team.treasureScore, 0) + contrib;
        const m = ensureTeamMember(team, ctx.player, nowSec(ctx));
        m.score = toNum(m.score, 0) + contrib;
        m.weekScore = toNum(m.weekScore, 0) + contrib;
        m.dayScore = toNum(m.dayScore, 0) + contrib;
        sb.dayScore += contrib;
        sb.weekScore += contrib;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        pushIfSchema(ctx, protocol, 13122, fillReply(protocol, 13122, {
          team_score: team.score,
          s2c3ore: m.score,
          mem_id: toNum(ctx.player.id, 0),
          week_score: m.weekScore,
          day_score: m.dayScore,
        }));
        return fillReply(protocol, 13101, {
          c2o3de: 1,
          m2s3g: "ok",
          t2a3sk_id: taskId,
          treasure_score: team.treasureScore,
        });
      },
    },
    {
      id: 13102,
      status: "partial",
      path: PATH,
      note: "结义任务进度同步（通常为推送，直查返回首个任务进度）",
      fn: (ctx) => {
        const cfg = getSwornCfg(ctx.config);
        const sb = getSwornBucket(ctx.player);
        syncSwornDaily(sb, cfg, nowMs(ctx));
        const first = Object.values(sb.tasks)[0];
        return fillReply(protocol, 13102, {
          t2a3sk_id: first ? first.taskId : 0,
          n2u3m: first ? first.num : 0,
        });
      },
    },
    {
      id: 13103,
      status: "implemented",
      path: PATH,
      note: "领取结义宝箱奖励",
      fn: (ctx) => {
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13103, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        if (toNum(team.treasureScore, 0) < cfg.treasureScore) {
          return fillReply(protocol, 13103, {
            c2o3de: 0,
            m2s3g: "宝箱积分不足",
            treasure_score: toNum(team.treasureScore, 0),
          });
        }
        team.treasureScore = Math.max(0, toNum(team.treasureScore, 0) - cfg.treasureScore);
        grantItems(ctx, cfg.treasureReward);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13103, {
          c2o3de: 1,
          m2s3g: "ok",
          treasure_score: team.treasureScore,
        });
      },
    },
    {
      id: 13104,
      status: "implemented",
      path: PATH,
      note: "创建结义小队（消耗 sworn_team_cfg create_cost）",
      fn: (ctx) => {
        const name = String(ctx.data?.n2a3me ?? "").trim();
        if (!name) return fillReply(protocol, 13104, { c2o3de: 0, m2s3g: "小队名称不能为空" });
        if ([...name].length > 16) return fillReply(protocol, 13104, { c2o3de: 0, m2s3g: "小队名称过长" });
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        if (findTeamOfPlayer(db, ctx.player)) {
          return fillReply(protocol, 13104, { c2o3de: 0, m2s3g: "已加入结义小队" });
        }
        if (Object.values(db.swornTeams).some((t) => t && t.name === name)) {
          return fillReply(protocol, 13104, { c2o3de: 0, m2s3g: "小队名称已存在" });
        }
        if (!spendItems(ctx, cfg.createCost)) {
          return fillReply(protocol, 13104, { c2o3de: 0, m2s3g: "钻石不足" });
        }
        const id = db.nextSwornId++;
        const sec = nowSec(ctx);
        const team = {
          id,
          name,
          score: 0,
          treasureScore: 0,
          leaderId: toNum(ctx.player.id, 0),
          mems: [],
          applys: [],
          invitedIds: [],
          createdAt: sec,
        };
        ensureTeamMember(team, ctx.player, sec);
        db.swornTeams[String(id)] = team;
        clearPlayerPending(db, ctx.player.id);
        const sb = getSwornBucket(ctx.player);
        syncSwornDaily(sb, cfg, nowMs(ctx));
        sb.teamId = id;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13104, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13105,
      status: "implemented",
      path: PATH,
      note: "申请加入结义小队",
      fn: (ctx) => {
        const teamId = toNum(ctx.data?.team_id, 0);
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        if (findTeamOfPlayer(db, ctx.player)) {
          return fillReply(protocol, 13105, { c2o3de: 0, m2s3g: "已加入结义小队", team_id: teamId });
        }
        const team = db.swornTeams[String(teamId)];
        if (!team) return fillReply(protocol, 13105, { c2o3de: 0, m2s3g: "小队不存在", team_id: teamId });
        if (team.mems.length >= cfg.teamMax) {
          return fillReply(protocol, 13105, { c2o3de: 0, m2s3g: "小队人数已满", team_id: teamId });
        }
        const myId = toNum(ctx.player.id, 0);
        if (!Array.isArray(team.applys)) team.applys = [];
        if (!team.applys.includes(myId)) team.applys.push(myId);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13105, { c2o3de: 1, m2s3g: "ok", team_id: teamId });
      },
    },
    {
      id: 13106,
      status: "implemented",
      path: PATH,
      note: "退出结义小队（队长退出自动顺延或解散）",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13106, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        const myId = toNum(ctx.player.id, 0);
        team.mems = (Array.isArray(team.mems) ? team.mems : []).filter((m) => m && toNum(m.id, 0) !== myId);
        if (team.mems.length === 0) {
          delete db.swornTeams[String(team.id)];
        } else if (toNum(team.leaderId, 0) === myId) {
          const socialDb = readSocialDb(ctx.store);
          const nextLeader = team.mems.find((m) => resolvePlayerSnapshot(ctx.store, socialDb, m.id)) || team.mems[0];
          team.leaderId = toNum(nextLeader.id, 0);
        }
        getSwornBucket(ctx.player).teamId = 0;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        pushIfSchema(ctx, protocol, 13110, fillReply(protocol, 13110, {
          del_id: myId,
          s2c3ore: db.swornTeams[String(team.id)] ? toNum(team.score, 0) : 0,
        }));
        return fillReply(protocol, 13106, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13107,
      status: "implemented",
      path: PATH,
      note: "浏览可加入的结义小队列表",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const teams = Object.values(db.swornTeams)
          .filter((t) => t && Array.isArray(t.mems))
          .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0) || a.id - b.id)
          .slice(0, 50)
          .map((t) => formatTeamBrief(ctx.store, socialDb, t));
        return fillReply(protocol, 13107, { c2o3de: 1, m2s3g: "ok", teams });
      },
    },
    {
      id: 13108,
      status: "implemented",
      path: PATH,
      note: "转让结义队长",
      fn: (ctx) => {
        const targetId = toNum(ctx.data?.l2e3ader_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13108, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        const myId = toNum(ctx.player.id, 0);
        if (toNum(team.leaderId, 0) !== myId) return fillReply(protocol, 13108, { c2o3de: 0, m2s3g: "只有队长可以转让" });
        if (!team.mems.some((m) => toNum(m.id, 0) === targetId)) {
          return fillReply(protocol, 13108, { c2o3de: 0, m2s3g: "目标不在小队中" });
        }
        team.leaderId = targetId;
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13108, { c2o3de: 1, m2s3g: "ok", l2e3ader_id: targetId });
      },
    },
    {
      id: 13109,
      status: "implemented",
      path: PATH,
      note: "踢出结义成员",
      fn: (ctx) => {
        const kickId = toNum(ctx.data?.kick_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13109, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        const myId = toNum(ctx.player.id, 0);
        if (toNum(team.leaderId, 0) !== myId) return fillReply(protocol, 13109, { c2o3de: 0, m2s3g: "只有队长可以踢人" });
        if (kickId === myId) return fillReply(protocol, 13109, { c2o3de: 0, m2s3g: "不能踢出自己" });
        const before = team.mems.length;
        team.mems = team.mems.filter((m) => toNum(m.id, 0) !== kickId);
        if (team.mems.length === before) return fillReply(protocol, 13109, { c2o3de: 0, m2s3g: "目标不在小队中" });
        const kicked = ctx.store.getPlayer(kickId);
        if (kicked) {
          getSwornBucket(kicked).teamId = 0;
          ctx.store.savePlayer(kicked);
        }
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13109, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13110,
      status: "partial",
      path: PATH,
      note: "结义成员变更/总分通知（通常为推送，直查返回当前小队积分）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        return fillReply(protocol, 13110, { del_id: 0, s2c3ore: team ? toNum(team.score, 0) : 0 });
      },
    },
    {
      id: 13111,
      status: "partial",
      path: PATH,
      note: "结义成员同步（通常为推送，直查返回成员列表）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        return fillReply(protocol, 13111, {
          mems: team ? team.mems.map((m) => formatMem(ctx.store, socialDb, m)) : [],
        });
      },
    },
    {
      id: 13112,
      status: "implemented",
      path: PATH,
      note: "查询结义入队申请列表",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13112, { c2o3de: 0, m2s3g: "尚未加入结义小队", applys: [] });
        const applys = (team.applys || [])
          .map((pid) => formatCandidate(ctx.store, socialDb, pid))
          .filter(Boolean);
        return fillReply(protocol, 13112, { c2o3de: 1, m2s3g: "ok", applys });
      },
    },
    {
      id: 13113,
      status: "implemented",
      path: PATH,
      note: "处理结义入队申请（t2y3pe=1 同意，否则拒绝）",
      fn: (ctx) => {
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13113, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        if (toNum(team.leaderId, 0) !== toNum(ctx.player.id, 0)) {
          return fillReply(protocol, 13113, { c2o3de: 0, m2s3g: "只有队长可以审批" });
        }
        const type = toNum(ctx.data?.t2y3pe, 0);
        const ids = Array.isArray(ctx.data?.player_ids)
          ? ctx.data.player_ids.map((x) => toNum(x?.p2l3ayer_id, 0)).filter((x) => x > 0)
          : [];
        const handled = [];
        const inTeam = memberIdsInAnyTeam(db);
        const sec = nowSec(ctx);
        for (const pid of ids) {
          team.applys = (team.applys || []).filter((x) => toNum(x, 0) !== pid);
          if (type === 1) {
            if (team.mems.length >= cfg.teamMax || inTeam.has(pid)) continue;
            const live = ctx.store.getPlayer(pid);
            const socialDb = readSocialDb(ctx.store);
            const snap = resolvePlayerSnapshot(ctx.store, socialDb, pid);
            if (!snap) continue;
            team.mems.push({
              id: pid,
              name: snap.name,
              level: snap.level,
              score: 0,
              weekScore: 0,
              dayScore: 0,
              joinTick: sec,
              fc: snap.fc,
            });
            inTeam.add(pid);
            clearPlayerPending(db, pid);
            if (live) {
              getSwornBucket(live).teamId = team.id;
              ctx.store.savePlayer(live);
            }
          }
          handled.push({ p2l3ayer_id: pid });
        }
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13113, {
          c2o3de: 1,
          m2s3g: "ok",
          player_ids: handled,
          t2y3pe: type,
        });
      },
    },
    {
      id: 13114,
      status: "implemented",
      path: PATH,
      note: "查询本队已邀请的玩家 ID 列表",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        const inviteIds = team && Array.isArray(team.invitedIds)
          ? team.invitedIds.map((id) => ({ invite_id: toNum(id, 0) }))
          : [];
        return fillReply(protocol, 13114, { invite_ids: inviteIds });
      },
    },
    {
      id: 13115,
      status: "implemented",
      path: PATH,
      note: "查询可邀请玩家列表（好友优先）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const ids = candidatePlayerIds(db, socialDb, ctx.player).slice(0, 30);
        const invites = ids.map((id) => formatCandidate(ctx.store, socialDb, id)).filter(Boolean);
        return fillReply(protocol, 13115, { c2o3de: 1, m2s3g: "ok", invites });
      },
    },
    {
      id: 13116,
      status: "implemented",
      path: PATH,
      note: "刷新推荐可邀请玩家列表",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const ids = candidatePlayerIds(db, socialDb, ctx.player).slice(0, 30);
        const mems = ids.map((id) => formatCandidate(ctx.store, socialDb, id)).filter(Boolean);
        return fillReply(protocol, 13116, { c2o3de: 1, m2s3g: "ok", mems });
      },
    },
    {
      id: 13117,
      status: "implemented",
      path: PATH,
      note: "邀请玩家加入结义小队",
      fn: (ctx) => {
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13117, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        if (team.mems.length >= cfg.teamMax) return fillReply(protocol, 13117, { c2o3de: 0, m2s3g: "小队人数已满" });
        const ids = Array.isArray(ctx.data?.player_ids)
          ? ctx.data.player_ids.map((x) => toNum(x?.p2l3ayer_id, 0)).filter((x) => x > 0)
          : [];
        const inTeam = memberIdsInAnyTeam(db);
        const socialDb = readSocialDb(ctx.store);
        const invited = [];
        if (!Array.isArray(team.invitedIds)) team.invitedIds = [];
        for (const pid of ids) {
          if (inTeam.has(pid)) continue;
          if (!resolvePlayerSnapshot(ctx.store, socialDb, pid)) continue;
          const k = String(pid);
          if (!Array.isArray(db.swornInvites[k])) db.swornInvites[k] = [];
          if (!db.swornInvites[k].includes(team.id)) db.swornInvites[k].push(team.id);
          if (!team.invitedIds.includes(pid)) team.invitedIds.push(pid);
          invited.push({ p2l3ayer_id: pid });
        }
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13117, { c2o3de: 1, m2s3g: "ok", player_ids: invited });
      },
    },
    {
      id: 13118,
      status: "implemented",
      path: PATH,
      note: "查询我收到的结义邀请",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const list = db.swornInvites[String(toNum(ctx.player.id, 0))] || [];
        const invites = list
          .map((tid) => db.swornTeams[String(tid)])
          .filter((t) => t && Array.isArray(t.mems))
          .map((t) => formatTeamBrief(ctx.store, socialDb, t));
        return fillReply(protocol, 13118, { c2o3de: 1, m2s3g: "ok", invites });
      },
    },
    {
      id: 13119,
      status: "implemented",
      path: PATH,
      note: "接受结义邀请入队",
      fn: (ctx) => {
        const teamId = toNum(ctx.data?.team_id, 0);
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        if (findTeamOfPlayer(db, ctx.player)) {
          return fillReply(protocol, 13119, { c2o3de: 0, m2s3g: "已加入结义小队" });
        }
        const team = db.swornTeams[String(teamId)];
        if (!team) {
          const myKey = String(toNum(ctx.player.id, 0));
          if (Array.isArray(db.swornInvites[myKey])) {
            db.swornInvites[myKey] = db.swornInvites[myKey].filter((tid) => toNum(tid, 0) !== teamId);
            saveExtDb(ctx.store, acc);
          }
          return fillReply(protocol, 13119, { c2o3de: 0, m2s3g: "小队不存在" });
        }
        if (team.mems.length >= cfg.teamMax) return fillReply(protocol, 13119, { c2o3de: 0, m2s3g: "小队人数已满" });
        const myId = toNum(ctx.player.id, 0);
        const myInvites = db.swornInvites[String(myId)] || [];
        if (!myInvites.includes(teamId)) {
          return fillReply(protocol, 13119, { c2o3de: 0, m2s3g: "邀请已失效" });
        }
        ensureTeamMember(team, ctx.player, nowSec(ctx));
        clearPlayerPending(db, myId);
        const sb = getSwornBucket(ctx.player);
        syncSwornDaily(sb, cfg, nowMs(ctx));
        sb.teamId = teamId;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13119, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13120,
      status: "implemented",
      path: PATH,
      note: "拒绝结义邀请",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const myKey = String(toNum(ctx.player.id, 0));
        const rejectIds = new Set(
          (Array.isArray(ctx.data?.team_ids) ? ctx.data.team_ids : [])
            .map((x) => toNum(x?.team_id, 0))
            .filter((x) => x > 0),
        );
        if (Array.isArray(db.swornInvites[myKey])) {
          db.swornInvites[myKey] = db.swornInvites[myKey].filter((tid) => !rejectIds.has(toNum(tid, 0)));
        }
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13120, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13121,
      status: "implemented",
      path: PATH,
      note: "修改结义小队名称（优先消耗改名道具，否则消耗 100 钻石）",
      fn: (ctx) => {
        const name = String(ctx.data?.n2a3me ?? "").trim();
        if (!name) return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "小队名称不能为空" });
        if ([...name].length > 16) return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "小队名称过长" });
        const cfg = getSwornCfg(ctx.config);
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        if (toNum(team.leaderId, 0) !== toNum(ctx.player.id, 0)) {
          return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "只有队长可以改名" });
        }
        if (Object.values(db.swornTeams).some((t) => t && toNum(t.id, 0) !== toNum(team.id, 0) && t.name === name)) {
          return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "小队名称已存在" });
        }
        const itemCost = [{ id: cfg.modifyNameItem, num: 1 }];
        if (canAffordItems(ctx, itemCost)) {
          spendItems(ctx, itemCost);
        } else if (!spendItems(ctx, [{ id: 1, num: 100 }])) {
          return fillReply(protocol, 13121, { c2o3de: 0, m2s3g: "钻石不足" });
        }
        team.name = name;
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13121, { c2o3de: 1, m2s3g: "ok", n2a3me: name });
      },
    },
    {
      id: 13122,
      status: "partial",
      path: PATH,
      note: "结义成员贡献同步（通常为推送，直查返回当前玩家贡献）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        const myId = toNum(ctx.player.id, 0);
        const m = team ? team.mems.find((x) => toNum(x.id, 0) === myId) : null;
        return fillReply(protocol, 13122, {
          team_score: team ? toNum(team.score, 0) : 0,
          s2c3ore: m ? toNum(m.score, 0) : 0,
          mem_id: myId,
          week_score: m ? toNum(m.weekScore, 0) : 0,
          day_score: m ? toNum(m.dayScore, 0) : 0,
        });
      },
    },
    {
      id: 13123,
      status: "implemented",
      path: PATH,
      note: "解散结义小队",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        if (!team) return fillReply(protocol, 13123, { c2o3de: 0, m2s3g: "尚未加入结义小队" });
        if (toNum(team.leaderId, 0) !== toNum(ctx.player.id, 0)) {
          return fillReply(protocol, 13123, { c2o3de: 0, m2s3g: "只有队长可以解散" });
        }
        for (const m of team.mems) {
          const p = ctx.store.getPlayer(toNum(m.id, 0));
          if (p) {
            getSwornBucket(p).teamId = 0;
            ctx.store.savePlayer(p);
          }
        }
        for (const [k, arr] of Object.entries(db.swornInvites)) {
          if (Array.isArray(arr)) {
            db.swornInvites[k] = arr.filter((tid) => toNum(tid, 0) !== team.id);
          }
        }
        delete db.swornTeams[String(team.id)];
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 13123, { c2o3de: 1, m2s3g: "ok" });
      },
    },
    {
      id: 13124,
      status: "partial",
      path: PATH,
      note: "结义入队申请红点查询（通常为推送，直查返回待审批列表）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const team = findTeamOfPlayer(db, ctx.player);
        const isLeader = team && toNum(team.leaderId, 0) === toNum(ctx.player.id, 0);
        const applys = isLeader
          ? (team.applys || []).map((pid) => formatCandidate(ctx.store, socialDb, pid)).filter(Boolean)
          : [];
        return fillReply(protocol, 13124, { applys });
      },
    },
    {
      id: 13125,
      status: "partial",
      path: PATH,
      note: "结义邀请红点查询（通常为推送，直查返回收到的邀请）",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const list = db.swornInvites[String(toNum(ctx.player.id, 0))] || [];
        const invites = list
          .map((tid) => db.swornTeams[String(tid)])
          .filter((t) => t && Array.isArray(t.mems))
          .map((t) => formatTeamBrief(ctx.store, socialDb, t));
        return fillReply(protocol, 13125, { invites });
      },
    },
    {
      id: 15001,
      status: "partial",
      path: PATH,
      note: "好友/黑名单增量同步（通常为推送，直查返回当前好友与黑名单快照及今日体力状态）",
      fn: (ctx) => {
        const socialDb = readSocialDb(ctx.store);
        const ps = ctx.player?.state?.social || {};
        const day = todayKey(nowMs(ctx));
        const gifts = ps.gifts && typeof ps.gifts === "object" && ps.gifts.day === day
          ? ps.gifts
          : { sent: {}, received: {} };
        const sent = gifts.sent && typeof gifts.sent === "object" ? gifts.sent : {};
        const received = gifts.received && typeof gifts.received === "object" ? gifts.received : {};
        const friends = Array.isArray(ps.friends) ? ps.friends : [];
        const blocked = Array.isArray(ps.blocked) ? ps.blocked : [];
        const list = [];
        for (const fid of friends) {
          const snap = resolvePlayerSnapshot(ctx.store, socialDb, fid);
          if (!snap) continue;
          const key = String(snap.id);
          list.push({
            p2l3ayer_id: snap.id,
            n2a3me: snap.name,
            g2u3ild_name: snap.guildName,
            p2l3atform: "android",
            z2o3ne_id: 1,
            t2y3pe: 0,
            s2e3x: snap.sex,
            l2e3vel: snap.level,
            t2o3tal_fc: snap.fc,
            i2s3_online: snap.online,
            l2a3st_login_sec: snap.lastLogoutSec,
            s2h3ow: [],
            o2f3ficer: 1,
            v2i3gour_give_status: sent[key] ? 1 : 0,
            v2i3gour_gain_status: received[key] ? 1 : 0,
          });
        }
        for (const bid of blocked) {
          const snap = resolvePlayerSnapshot(ctx.store, socialDb, bid);
          if (!snap) continue;
          list.push({
            p2l3ayer_id: snap.id,
            n2a3me: snap.name,
            g2u3ild_name: snap.guildName,
            p2l3atform: "android",
            z2o3ne_id: 1,
            t2y3pe: 1,
            s2e3x: snap.sex,
            l2e3vel: snap.level,
            t2o3tal_fc: snap.fc,
            i2s3_online: snap.online,
            l2a3st_login_sec: snap.lastLogoutSec,
            s2h3ow: [],
            o2f3ficer: 1,
            v2i3gour_give_status: 0,
            v2i3gour_gain_status: 0,
          });
        }
        return fillReply(protocol, 15001, { t2y3pe: 1, l2i3st: list });
      },
    },
  ];

  return registerHandlers(dispatch, protocol, defs, PATH);
}
