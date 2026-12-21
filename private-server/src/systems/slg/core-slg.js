// SLG 核心（slglikectrl.ts）36 条协议实现：18300–18337（不含未定义的 18324/18329）。
//
// 成功码约定（核对 slglikectrl.ts）：
//   18300/18312/18314/18315/18316/18317/18318/18325/18328/18331/18336/18337:
//   code = 1 成功，0 失败。
import {
  toNum,
  clampInt,
  nowSec,
  todayKey,
  fillReply,
  grantItems,
  savePlayer,
  safePlayerBrief,
} from "../ext-helpers.js";
import {
  DEFAULT_PATH,
  hasOwn,
  isPlayerAlive,
  recordRemovedTroop,
  getActiveRemovedTroops,
  parseGoodsFlex,
  toBaseNumList,
  parseCoords,
  parseBracketInts,
  getSlgCfg,
  slgConst,
  slgMapConst,
  realmHomeCityId,
  buildShowStr,
  buildCampList,
  computePlayerFc,
  loadWorldDb,
  saveWorldDb,
  ensureSlgState,
  advanceSlgTask,
  syncPlayerIndex,
  pushReport,
  getSkillBonusVal,
  getTeamMaxShield,
  computeRealmHolys,
  maxMassTeamNum,
  sendPush,
  fanoutPush,
  realmPlayerIds,
} from "./core-shared.js";
import { simulateBattle } from "../battle/engine.js";

function computeSeasonStage(season, now) {
  const elapsed = Math.max(0, now - toNum(season?.startTime, now));
  const dayIdx = Math.floor(elapsed / 86400);
  if (dayIdx < 2) return 1;
  if (dayIdx < 5) return 2;
  if (dayIdx < 9) return 3;
  return 4;
}

function build18302Payload(worldDb) {
  const list = Object.values(worldDb.points || {})
    .sort((a, b) => a.id - b.id)
    .map((pt) => ({
      id: pt.id,
      realm: clampInt(pt.realm, 0, 255),
      status: clampInt(pt.status, 0, 255),
      unlock: clampInt(pt.unlock, 0, 255),
      no_fight_time: clampInt(pt.noFightTime, 0, 255),
      left_sheild: Math.max(0, toNum(pt.leftShield, 0)),
      total_sheild: Math.max(1, toNum(pt.totalShield, 1)),
    }));
  return { point_list: list };
}

function build18303Payload(ctx, slgState) {
  const campList = buildCampList(ctx.player, ctx.config);
  const show = buildShowStr(ctx.player);
  const list = [1, 2, 3].map((c) => {
    const t = slgState.teams[c];
    return {
      camp: c,
      realm: clampInt(slgState.realm, 1, 3),
      status: clampInt(t?.status, 0, 255),
      mass_status: clampInt(t?.massStatus, 0, 255),
      show,
      status_end_time: Math.max(0, toNum(t?.statusEndTime, 0)),
      sheild: Math.max(0, toNum(t?.sheild, 0)),
      shield_max: Math.max(1, toNum(t?.shieldMax, 1)),
      camp_list: campList,
      follow_mass_id: toNum(t?.followMassId, 0),
      follow_mass_camp: clampInt(t?.followMassCamp, 0, 255),
      unlock: clampInt(t?.unlock, 0, 1),
    };
  });
  return { list };
}

function build18304Payload(ctx, worldDb, slgState) {
  const now = nowSec(ctx);
  const brief = safePlayerBrief(ctx.player);
  const show = buildShowStr(ctx.player);
  const list = [];
  const seen = new Set();

  for (const m of worldDb.masses || []) {
    if (!m || !isPlayerAlive(ctx.store, m.playerId)) continue;
    const key = `${m.playerId}_${m.camp}`;
    seen.add(key);
    const leader = m.members?.[0];
    const fcPer = leader
      ? Math.max(1, Math.min(100, Math.round((toNum(leader.sheild, 10000) / Math.max(1, toNum(leader.shieldMax, 10000))) * 100)))
      : 100;
    list.push({
      player_id: m.playerId,
      camp: m.camp,
      realm: m.realm,
      name: m.name,
      fc_per: fcPer,
      status: m.status,
      mass_status: m.massStatus,
      show: Array.isArray(m.show) ? m.show : [],
      x: toNum(m.x, 0),
      y: toNum(m.y, 0),
      move_list: (m.moveList || []).map((mv) => ({
        t_x: toNum(mv.t_x, 0),
        t_y: toNum(mv.t_y, 0),
        left_time: Math.max(0, toNum(mv.endTime, now) - now),
      })),
      follow_mass_id: toNum(m.playerId, 0),
      follow_mass_camp: toNum(m.camp, 0),
      mass_point_id: toNum(m.pointId, 0),
    });
  }

  for (let c = 1; c <= 3; c++) {
    const key = `${brief.id}_${c}`;
    if (seen.has(key)) continue;
    const t = slgState.teams[c];
    if (!t || !t.unlock) continue;
    list.push({
      player_id: brief.id,
      camp: c,
      realm: slgState.realm,
      name: brief.name,
      fc_per: Math.max(1, Math.min(100, Math.round((t.sheild / Math.max(1, t.shieldMax)) * 100))),
      status: t.status,
      mass_status: t.massStatus,
      show,
      x: toNum(t.x, 0),
      y: toNum(t.y, 0),
      move_list: (t.moveList || []).map((mv) => ({
        t_x: toNum(mv.t_x, 0),
        t_y: toNum(mv.t_y, 0),
        left_time: Math.max(0, toNum(mv.endTime, now) - now),
      })),
      follow_mass_id: toNum(t.followMassId, 0),
      follow_mass_camp: toNum(t.followMassCamp, 0),
      mass_point_id: toNum(t.massPointId, 0),
    });
  }
  return { sign: 1, list };
}

function build18306Payload(ctx, worldDb, slgState) {
  const now = nowSec(ctx);
  const brief = ctx?.player ? safePlayerBrief(ctx.player) : { id: 0 };
  const list = [];
  const seen = new Set();
  for (const m of worldDb.masses || []) {
    if (!m || !isPlayerAlive(ctx?.store, m.playerId) || !Array.isArray(m.moveList) || m.moveList.length === 0) continue;
    const key = `${m.playerId}_${m.camp}`;
    seen.add(key);
    list.push({
      player_id: m.playerId,
      camp: m.camp,
      x: toNum(m.x, 0),
      y: toNum(m.y, 0),
      move_list: m.moveList.map((mv) => ({
        t_x: toNum(mv.t_x, 0),
        t_y: toNum(mv.t_y, 0),
        left_time: Math.max(0, toNum(mv.endTime, now) - now),
      })),
    });
  }
  const pushPlayerTeams = (pid, st) => {
    if (!pid || !st?.teams) return;
    for (let c = 1; c <= 3; c++) {
      const key = `${pid}_${c}`;
      if (seen.has(key)) continue;
      const t = st.teams[c];
      if (!t || !Array.isArray(t.moveList) || t.moveList.length === 0) continue;
      seen.add(key);
      list.push({
        player_id: pid,
        camp: c,
        x: toNum(t.x, 0),
        y: toNum(t.y, 0),
        move_list: t.moveList.map((mv) => ({
          t_x: toNum(mv.t_x, 0),
          t_y: toNum(mv.t_y, 0),
          left_time: Math.max(0, toNum(mv.endTime, now) - now),
        })),
      });
    }
  };
  if (brief.id > 0 && slgState) pushPlayerTeams(brief.id, slgState);
  if (ctx?.store && typeof ctx.store.getPlayer === "function" && typeof ctx?.hub?.onlinePlayerIds === "function") {
    for (const pid of ctx.hub.onlinePlayerIds()) {
      if (pid === brief.id) continue;
      const p = ctx.store.getPlayer(pid);
      const st = p?.state?.slg?.core?.slg;
      if (st) pushPlayerTeams(pid, st);
    }
  }
  return { list };
}

function build18323Payload(ctx, worldDb) {
  const list = (worldDb.masses || [])
    .filter((m) => m && isPlayerAlive(ctx.store, m.playerId))
    .map((m) => ({
      player_id: m.playerId,
      camp: m.camp,
      realm: m.realm,
      status: m.status,
      mass_status: m.massStatus,
      mass_point_id: m.pointId,
    }));
  return { list };
}

function build18327Payload(worldDb) {
  const list = Object.values(worldDb.points || {})
    .filter((pt) => pt && pt.remark)
    .sort((a, b) => a.id - b.id)
    .map((pt) => ({ id: pt.id, remark: String(pt.remark) }));
  return { sign: String(worldDb.remarksSign || "1"), point_list: list };
}

function calcMarchEtaSec(config, slgState, fromPos, toPos) {
  const dx = toPos.x - fromPos.x;
  const dy = toPos.y - fromPos.y;
  const dist = Math.hypot(dx, dy);
  const baseSpeed = Math.max(100, slgConst(config, "move_speed", 10000));
  const speedBoostPct = getSkillBonusVal(config, slgState, 3);
  const effectiveSpeed = baseSpeed * (1 + speedBoostPct / 100);
  // 地图坐标跨度约 1500，折算为 5..90 秒合理行军时间
  return Math.max(5, Math.min(300, Math.round((dist * 200) / Math.max(100, effectiveSpeed))));
}

function pointPos(config, pointId) {
  const row = getSlgCfg(config)["2"]?.[String(pointId)];
  return parseCoords(row?.p2o3s || "0;0");
}

function resolveCombatOnPoint(ctx, worldDb, slgState, point, camp, attackerCount = 1) {
  const now = nowSec(ctx);
  const cfgRow = getSlgCfg(ctx.config)["2"]?.[String(point.id)] || {};
  const brief = safePlayerBrief(ctx.player);
  const baseFc = computePlayerFc(ctx.player, ctx.config);
  const atkBonusPct = getSkillBonusVal(ctx.config, slgState, 5);
  const rawDmg = Math.max(5000, Math.floor((baseFc / 4) * attackerCount * (1 + atkBonusPct / 100)));

  point.lastRecoverAt = now;
  const isFriendly = point.realm === slgState.realm;

  if (isFriendly) {
    // 增援/驻防本阵营据点（应用技能 6 防守加成）
    const defBonusPct = getSkillBonusVal(ctx.config, slgState, 6);
    const shieldRestore = Math.floor(rawDmg * 0.25 * (1 + defBonusPct / 100));
    point.leftShield = Math.min(point.totalShield, point.leftShield + shieldRestore);
    point.garrison = (Array.isArray(point.garrison) ? point.garrison : [])
      .filter((g) => g && isPlayerAlive(ctx.store, g.playerId));
    const exists = point.garrison.find((g) => g.playerId === brief.id && g.camp === camp);
    const entry = {
      playerId: brief.id,
      camp,
      name: brief.name,
      isOwner: point.ownerId === brief.id ? 1 : 0,
      status: 0,
      massStatus: 0,
      campList: buildCampList(ctx.player, ctx.config),
      sheild: toNum(slgState.teams[camp]?.sheild, 10000),
      shieldMax: toNum(slgState.teams[camp]?.shieldMax, 10000),
    };
    if (exists) Object.assign(exists, entry);
    else point.garrison.push(entry);
    if (point.garrison.length > 20) point.garrison.length = 20;
    pushReport(worldDb, slgState, ctx, 2, `${brief.name}增援了${point.name}`, point.realm);
    return { captured: false, reinforced: true, rewards: [] };
  }

  // 进攻中立/敌方据点（接入 simulateBattle 执行真实回合制 PvP/PvE 战斗结算）
  const prevRealm = toNum(point.realm, 0);
  advanceSlgTask(slgState, "attack", toNum(cfgRow.t2y3pe, 1));
  const ownerPlayer = (
    point.ownerId > 0
    && point.ownerId !== brief.id
    && typeof ctx.store?.getPlayer === "function"
  ) ? ctx.store.getPlayer(point.ownerId) : null;
  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    defPlayer: ownerPlayer && ownerPlayer.state?.core?.heroes?.list?.length ? ownerPlayer : undefined,
    atkFc: Math.max(5000, Math.floor(baseFc * attackerCount * (1 + atkBonusPct / 100))),
    atkBonusPct,
    enemyFc: Math.max(1000, toNum(point.leftShield, 10000) * 2),
    enemyName: point.name,
    enemyId: point.ownerId || (980000 + toNum(point.id, 1)),
    battleType: 18312,
    maxRounds: 15,
    seed: (brief.id * 31 + toNum(point.id, 1) * 17 + now) >>> 0,
  });
  const effectiveRawDmg = sim.win ? rawDmg : Math.max(1, Math.floor(rawDmg * 0.55));
  const dmg = Math.min(point.leftShield, effectiveRawDmg);
  point.leftShield = Math.max(0, point.leftShield - dmg);
  const scoreGain = Math.max(10, Math.floor(toNum(cfgRow.s2c3ore, 10) * (sim.win ? 0.5 : 0.25)));
  const coreGain = 5;
  slgState.score += scoreGain;
  slgState.dailyScore += scoreGain;
  slgState.energyCore += coreGain;

  let captured = false;
  let rewards = [];
  if (point.leftShield <= 0) {
    captured = true;
    point.realm = slgState.realm;
    point.ownerId = brief.id;
    point.ownerCamp = camp;
    point.ownerName = brief.name;
    point.ownerShow = buildShowStr(ctx.player);
    point.leftShield = Math.floor(point.totalShield * 0.6);
    point.status = 0;
    point.capturedAt = now;
    point.ownerDuration = point.ownerDuration || {};
    point.ownerDuration[String(slgState.realm)] = toNum(point.ownerDuration[String(slgState.realm)], 0) + 1;
    point.garrison = [{
      playerId: brief.id,
      camp,
      name: brief.name,
      isOwner: 1,
      status: 0,
      massStatus: 0,
      campList: buildCampList(ctx.player, ctx.config),
      sheild: toNum(slgState.teams[camp]?.sheild, 10000),
      shieldMax: toNum(slgState.teams[camp]?.shieldMax, 10000),
    }];

    const occupyScore = Math.max(20, toNum(cfgRow.s2c3ore, 20));
    slgState.score += occupyScore;
    slgState.dailyScore += occupyScore;
    slgState.energyCore += 15;
    advanceSlgTask(slgState, "occupy", toNum(cfgRow.t2y3pe, 1));

    const parsed = parseGoodsFlex(cfgRow.g2a3in);
    if (parsed.length > 0) rewards = grantItems(ctx, parsed);
    pushReport(worldDb, slgState, ctx, 1, `${brief.name}成功占领了${point.name}`, prevRealm);
  } else {
    pushReport(worldDb, slgState, ctx, 1, `${brief.name}进攻了${point.name}，造成${dmg}护盾伤害`, prevRealm);
  }
  return { captured, reinforced: false, rewards, dmg, win: sim.win, playId: sim.playId };
}

function resetMassTeam(ctx, worldDb, slgState, brief, mass) {
  const now = nowSec(ctx);
  const affectedMembers = [];
  for (const m of mass.members || []) {
    if (!m) continue;
    if (m.playerId === brief.id && slgState.teams[m.camp]) {
      const t = slgState.teams[m.camp];
      t.massStatus = 0;
      t.followMassId = 0;
      t.followMassCamp = 0;
      t.massPointId = 0;
      t.status = 0;
      t.statusEndTime = 0;
      t.moveList = [];
      delete t.targetX;
      delete t.targetY;
      recordRemovedTroop(worldDb, m.playerId, m.camp, now);
    } else if (m.playerId !== brief.id && typeof ctx.store?.getPlayer === "function") {
      const other = ctx.store.getPlayer(m.playerId);
      const otherTeam = other?.state?.slg?.core?.slg?.teams?.[m.camp];
      if (otherTeam) {
        otherTeam.massStatus = 0;
        otherTeam.followMassId = 0;
        otherTeam.followMassCamp = 0;
        otherTeam.massPointId = 0;
        otherTeam.status = 0;
        otherTeam.statusEndTime = 0;
        otherTeam.moveList = [];
        delete otherTeam.targetX;
        delete otherTeam.targetY;
        ctx.store.savePlayer?.(other);
        recordRemovedTroop(worldDb, m.playerId, m.camp, now);
        affectedMembers.push(other);
      }
    }
  }
  return affectedMembers;
}

function notifyMembers18303(ctx, protocol, members) {
  if (!ctx?.hub || typeof ctx.hub.sendToPlayer !== "function" || !protocol?.s1toc2?.has(18303)) return;
  for (const p of members || []) {
    const st = p?.state?.slg?.core?.slg;
    if (!p?.id || !st) continue;
    ctx.hub.sendToPlayer(p.id, 18303, build18303Payload({ player: p, config: ctx.config }, st));
  }
}

export function buildSlgHandlers(protocol) {
  const defs = [
    // 18300: SLG 入口/状态校验应答
    {
      id: 18300,
      fn: async (ctx) => {
        if (!ctx?.player?.id) {
          return fillReply(protocol, 18300, { code: 0, msg: "角色无效" });
        }
        const { acc, db } = loadWorldDb(ctx);
        const { changed } = ensureSlgState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18300, { code: 1, msg: "ok" });
      },
    },

    // 18301: 赛季与个人 SLG 总览信息
    {
      id: 18301,
      fn: async (ctx) => {
        const now = nowSec(ctx);
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureSlgState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18301, {
          open: 1,
          stage: computeSeasonStage(db.season, now),
          start_time: db.season.startTime,
          end_time: db.season.endTime,
          battle_status: db.season.battleStatus,
          next_status_time: db.season.nextStatusTime,
          realm: state.realm,
          score: state.score,
          skills: state.skills,
          holys: computeRealmHolys(ctx.config, db, state.realm),
          energy_core: state.energyCore,
          auto_join_self_mass: state.autoJoinSelfMass ? 1 : 0,
          auto_join_other_mass: state.autoJoinOtherMass ? 1 : 0,
        });
      },
    },

    // 18302: 全图据点快照
    {
      id: 18302,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        return fillReply(protocol, 18302, build18302Payload(db));
      },
    },

    // 18303: 玩家队伍列表
    {
      id: 18303,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18303, build18303Payload(ctx, state));
      },
    },

    // 18304: 地图部队快照
    {
      id: 18304,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18304, build18304Payload(ctx, db, state));
      },
    },

    // 18305: 地图移除部队快照（已接入 hub 多客户端实时 WS 推送扇出）
    {
      id: 18305,
      status: "implemented",
      note: "返回近期离场/解散部队快照（TTL 300s），离场/取消/解散/结算时通过 hub 实时全服广播",
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        return fillReply(protocol, 18305, { list: getActiveRemovedTroops(db, nowSec(ctx)) });
      },
    },

    // 18306: 地图部队移动更新快照（已接入 hub 多客户端实时 WS 推送与调度器到达结算）
    {
      id: 18306,
      status: "implemented",
      note: "返回当前行军中部队与集结移动快照，行军出发与到达结算时通过 hub 实时广播",
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        return fillReply(protocol, 18306, build18306Payload(ctx, db, state));
      },
    },

    // 18307: 据点详情
    {
      id: 18307,
      fn: async (ctx) => {
        const id = toNum(ctx.data?.id, 0);
        const { db } = loadWorldDb(ctx);
        const pt = hasOwn(db.points, String(id)) ? db.points[String(id)] : null;
        if (!pt) {
          return fillReply(protocol, 18307, { id, realm: 0, status: 0, unlock: 0 });
        }
        const ownerDuration = Object.entries(pt.ownerDuration || {}).map(([r, t]) => ({
          realm: clampInt(r, 0, 255),
          time: clampInt(t, 0, 65535),
        }));
        return fillReply(protocol, 18307, {
          id: pt.id,
          realm: pt.realm,
          status: pt.status,
          unlock: pt.unlock,
          no_fight_time: pt.noFightTime,
          left_sheild: pt.leftShield,
          total_sheild: pt.totalShield,
          owner_duration: ownerDuration,
          owner_id: pt.ownerId,
          owner_camp: pt.ownerCamp,
          owner_name: pt.ownerName || "",
          owner_show: Array.isArray(pt.ownerShow) ? pt.ownerShow : [],
        });
      },
    },

    // 18308: 阵营排行
    {
      id: 18308,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const scores = { 1: 0, 2: 0, 3: 0 };
        const sheet2 = getSlgCfg(ctx.config)["2"] || {};
        for (const pt of Object.values(db.points || {})) {
          if (pt.realm >= 1 && pt.realm <= 3) {
            scores[pt.realm] += toNum(sheet2[String(pt.id)]?.s2c3ore, 10);
          }
        }
        for (const p of Object.values(db.playerIndex || {})) {
          if (!p || !isPlayerAlive(ctx.store, p.playerId)) continue;
          if (p.realm >= 1 && p.realm <= 3) scores[p.realm] += toNum(p.score, 0);
        }
        const rankList = [1, 2, 3]
          .map((realm) => ({ realm, score: Math.max(0, scores[realm]) }))
          .sort((a, b) => b.score - a.score || a.realm - b.realm);
        return fillReply(protocol, 18308, { rank_list: rankList });
      },
    },

    // 18309: 个人排行
    {
      id: 18309,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureSlgState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const brief = safePlayerBrief(ctx.player);
        const sorted = Object.values(db.playerIndex || {})
          .filter((p) => p && isPlayerAlive(ctx.store, p.playerId))
          .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0) || toNum(a.playerId, 0) - toNum(b.playerId, 0));
        const posIdx = sorted.findIndex((p) => p.playerId === brief.id);
        const rankList = sorted.slice(0, 50).map((p) => ({
          player_id: p.playerId,
          server_id: p.serverId || 1,
          name: p.name,
          lev: p.lev || 1,
          show: Array.isArray(p.show) ? p.show : [],
          score: toNum(p.score, 0),
        }));
        return fillReply(protocol, 18309, {
          rank_list: rankList,
          pos: posIdx >= 0 ? posIdx + 1 : 0,
          score: state.score,
        });
      },
    },

    // 18310: MVP / 赛季榜单摘要
    {
      id: 18310,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { changed } = ensureSlgState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const players = Object.values(db.playerIndex || {})
          .filter((p) => p && isPlayerAlive(ctx.store, p.playerId));
        const list = [];
        for (let t = 1; t <= 3; t++) {
          const metric = (p) => (t === 1 ? toNum(p.score, 0) : t === 2 ? toNum(p.dailyScore, 0) : toNum(p.fc, 0));
          const sorted = [...players].sort((a, b) => metric(b) - metric(a) || toNum(a.playerId, 0) - toNum(b.playerId, 0));
          const top = sorted[0];
          if (!top) break;
          list.push({
            type: t,
            player_id: top.playerId,
            server_id: top.serverId || 1,
            name: top.name,
            lev: top.lev || 1,
            show: Array.isArray(top.show) ? top.show : [],
            val: metric(top),
            guild_name: top.guildName || "",
          });
        }
        return fillReply(protocol, 18310, { list });
      },
    },

    // 18311: 本阵营成员列表
    {
      id: 18311,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureSlgState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const members = Object.values(db.playerIndex || {})
          .filter((p) => p && isPlayerAlive(ctx.store, p.playerId) && p.realm === state.realm)
          .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0))
          .slice(0, 100)
          .map((p) => ({
            player_id: p.playerId,
            server_id: p.serverId || 1,
            name: p.name,
            sex: p.sex || 1,
            lev: p.lev || 1,
            guild_name: p.guildName || "",
            last_logout: p.lastLogout || nowSec(ctx),
            online: p.online ? 1 : 0,
            show: Array.isArray(p.show) ? p.show : [],
            officer: p.officer || 0,
            score: toNum(p.score, 0),
            guild_post: p.guildPost || 0,
            fc: toNum(p.fc, 0),
          }));
        return fillReply(protocol, 18311, { members });
      },
    },

    // 18312: 直接出征/攻击/增援据点
    {
      id: 18312,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const pointId = toNum(ctx.data?.point_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const team = hasOwn(state.teams, String(camp)) ? state.teams[camp] : null;
        const pt = hasOwn(db.points, String(pointId)) ? db.points[String(pointId)] : null;
        if (!team || !team.unlock) {
          return fillReply(protocol, 18312, { code: 0, msg: "队伍未解锁" });
        }
        if (!pt || !pt.unlock) {
          return fillReply(protocol, 18312, { code: 0, msg: "目标据点不存在或未解锁" });
        }
        if (pt.type === 0 && pt.realm !== state.realm) {
          return fillReply(protocol, 18312, { code: 0, msg: "敌方主城不可攻占" });
        }
        if (team.massStatus !== 0) {
          return fillReply(protocol, 18312, { code: 0, msg: "队伍正在集结中" });
        }
        if (team.status !== 0) {
          return fillReply(protocol, 18312, { code: 0, msg: "队伍正在行动中" });
        }

        const dst = pointPos(ctx.config, pointId);
        const now = nowSec(ctx);
        const eta = calcMarchEtaSec(ctx.config, state, { x: team.x, y: team.y }, dst);
        team.targetPointId = pointId;
        team.targetX = dst.x;
        team.targetY = dst.y;
        team.status = 1;
        team.statusEndTime = now + eta;
        team.moveList = [{ t_x: dst.x, t_y: dst.y, endTime: now + eta }];

        const outcome = resolveCombatOnPoint(ctx, db, state, pt, camp, 1);
        syncPlayerIndex(ctx, db, state, null);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);

        fanoutPush(ctx, protocol, 18302, build18302Payload(db));
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        fanoutPush(ctx, protocol, 18306, build18306Payload(ctx, db, state));
        return fillReply(protocol, 18312, {
          code: 1,
          msg: outcome.captured ? "占领成功" : outcome.reinforced ? "增援成功" : "进攻完成",
        });
      },
    },

    // 18313: 据点驻防队伍详情
    {
      id: 18313,
      fn: async (ctx) => {
        const pointId = toNum(ctx.data?.point_id, 0);
        const { db } = loadWorldDb(ctx);
        const pt = hasOwn(db.points, String(pointId)) ? db.points[String(pointId)] : null;
        const cfgRow = getSlgCfg(ctx.config)["2"]?.[String(pointId)] || {};
        const garrison = (Array.isArray(pt?.garrison) ? pt.garrison : [])
          .filter((g) => g && isPlayerAlive(ctx.store, g.playerId));
        return fillReply(protocol, 18313, {
          point_id: pointId,
          list: garrison.map((g) => ({
            player_id: toNum(g.playerId, 0),
            name: String(g.name || ""),
            camp: clampInt(g.camp, 0, 255),
            is_owner: clampInt(g.isOwner, 0, 1),
            status: clampInt(g.status, 0, 255),
            mass_status: clampInt(g.massStatus, 0, 255),
            camp_list: Array.isArray(g.campList) ? g.campList : [],
            sheild: toNum(g.sheild, 0),
            shield_max: Math.max(1, toNum(g.shieldMax, 1)),
          })),
          enter_num: Math.max(garrison.length, toNum(cfgRow.enter_num, 20)),
        });
      },
    },

    // 18314: 发起集结
    {
      id: 18314,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const pointId = toNum(ctx.data?.point_id, 0);
        const timeType = clampInt(ctx.data?.time_type, 1, 4);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const team = hasOwn(state.teams, String(camp)) ? state.teams[camp] : null;
        const pt = hasOwn(db.points, String(pointId)) ? db.points[String(pointId)] : null;
        if (!team || !team.unlock) {
          return fillReply(protocol, 18314, { code: 0, msg: "队伍未解锁" });
        }
        if (!pt || !pt.unlock) {
          return fillReply(protocol, 18314, { code: 0, msg: "目标据点无效" });
        }
        if (pt.type === 0 && pt.realm !== state.realm) {
          return fillReply(protocol, 18314, { code: 0, msg: "敌方主城不可集结攻占" });
        }
        if (team.massStatus !== 0) {
          return fillReply(protocol, 18314, { code: 0, msg: "队伍已在集结中" });
        }

        const times = parseBracketInts(slgMapConst(ctx.config, "leavefortime", "{0,15,30,60}"));
        const waitSec = times[Math.min(times.length - 1, Math.max(0, timeType - 1))] ?? 15;
        const now = nowSec(ctx);
        const brief = safePlayerBrief(ctx.player);
        const homePos = pointPos(ctx.config, realmHomeCityId(state.realm));
        const maxNum = maxMassTeamNum(ctx.config, state);
        const show = buildShowStr(ctx.player);

        const mass = {
          massId: db.seq++,
          playerId: brief.id,
          name: brief.name,
          camp,
          realm: state.realm,
          show,
          pointId,
          type: pt.realm === state.realm ? 2 : 1,
          status: 1,
          massStatus: 1,
          startTime: now,
          endTime: now + Math.max(15, waitSec),
          massTime: Math.max(15, waitSec),
          maxTeamNum: maxNum,
          x: homePos.x,
          y: homePos.y,
          moveList: [],
          members: [{
            playerId: brief.id,
            camp,
            name: brief.name,
            status: 1,
            massStatus: 1,
            campList: buildCampList(ctx.player, ctx.config),
            sheild: team.sheild,
            shieldMax: team.shieldMax,
          }],
        };
        db.masses.push(mass);

        team.massStatus = 1; // 集结队长
        team.status = 1;
        team.followMassId = brief.id;
        team.followMassCamp = camp;
        team.massPointId = pointId;
        team.statusEndTime = mass.endTime;

        advanceSlgTask(state, "rally");
        syncPlayerIndex(ctx, db, state, null);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);

        const alertTargets = new Set(realmPlayerIds(db, state.realm));
        const guildId = toNum(ctx.player?.state?.social?.guildId, 0);
        if (guildId > 0 && typeof ctx.hub?.guildMemberIds === "function") {
          for (const mid of ctx.hub.guildMemberIds(guildId)) alertTargets.add(mid);
        }
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
        fanoutPush(ctx, protocol, 18332, {}, { playerIds: [...alertTargets] });
        return fillReply(protocol, 18314, { code: 1, msg: "ok" });
      },
    },

    // 18315: 集结立即出发并结算交战
    {
      id: 18315,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const idx = db.masses.findIndex((m) => m.playerId === brief.id && m.camp === camp);
        if (idx < 0) {
          return fillReply(protocol, 18315, { code: 0, msg: "未找到集结队伍" });
        }
        const mass = db.masses[idx];
        const pt = hasOwn(db.points, String(mass.pointId)) ? db.points[String(mass.pointId)] : null;
        if (pt && pt.type === 0 && pt.realm !== state.realm) {
          const affected = resetMassTeam(ctx, db, state, brief, mass);
          db.masses.splice(idx, 1);
          savePlayer(ctx);
          saveWorldDb(ctx, acc);
          sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
          notifyMembers18303(ctx, protocol, affected);
          fanoutPush(ctx, protocol, 18305, { list: getActiveRemovedTroops(db, nowSec(ctx)) });
          fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
          return fillReply(protocol, 18315, { code: 0, msg: "敌方主城不可攻占" });
        }
        const aliveMembers = (mass.members || []).filter((m) => m && isPlayerAlive(ctx.store, m.playerId));
        if (pt) {
          resolveCombatOnPoint(ctx, db, state, pt, camp, Math.max(1, aliveMembers.length));
        }
        const affected = resetMassTeam(ctx, db, state, brief, mass);
        db.masses.splice(idx, 1);

        syncPlayerIndex(ctx, db, state, null);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        fanoutPush(ctx, protocol, 18302, build18302Payload(db));
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        notifyMembers18303(ctx, protocol, affected);
        fanoutPush(ctx, protocol, 18305, { list: getActiveRemovedTroops(db, nowSec(ctx)) });
        fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
        return fillReply(protocol, 18315, { code: 1, msg: "ok" });
      },
    },

    // 18316: 队长取消集结
    {
      id: 18316,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const idx = db.masses.findIndex((m) => m.playerId === brief.id && m.camp === camp);
        if (idx < 0) {
          return fillReply(protocol, 18316, { code: 0, msg: "集结不存在" });
        }
        const mass = db.masses[idx];
        const affected = resetMassTeam(ctx, db, state, brief, mass);
        db.masses.splice(idx, 1);

        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        notifyMembers18303(ctx, protocol, affected);
        fanoutPush(ctx, protocol, 18305, { list: getActiveRemovedTroops(db, nowSec(ctx)) });
        fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
        return fillReply(protocol, 18316, { code: 1, msg: "ok" });
      },
    },

    // 18317: 成员退出集结
    {
      id: 18317,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const team = hasOwn(state.teams, String(camp)) ? state.teams[camp] : null;
        if (!team || team.massStatus !== 2) {
          return fillReply(protocol, 18317, { code: 0, msg: "当前队伍未加入他人集结" });
        }
        const mass = db.masses.find((m) => m.playerId === team.followMassId && m.camp === team.followMassCamp);
        if (mass) {
          mass.members = mass.members.filter((m) => !(m.playerId === brief.id && m.camp === camp));
        }
        team.massStatus = 0;
        team.status = 0;
        team.followMassId = 0;
        team.followMassCamp = 0;
        team.massPointId = 0;
        team.statusEndTime = 0;
        recordRemovedTroop(db, brief.id, camp, nowSec(ctx));

        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        fanoutPush(ctx, protocol, 18305, { list: getActiveRemovedTroops(db, nowSec(ctx)) });
        fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
        return fillReply(protocol, 18317, { code: 1, msg: "ok" });
      },
    },

    // 18318: 加入集结
    {
      id: 18318,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 0);
        const massId = toNum(ctx.data?.mass_id, 0);
        const massCamp = toNum(ctx.data?.mass_camp, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const team = hasOwn(state.teams, String(camp)) ? state.teams[camp] : null;
        if (!team || !team.unlock) {
          return fillReply(protocol, 18318, { code: 0, msg: "队伍未解锁" });
        }
        if (team.massStatus !== 0) {
          return fillReply(protocol, 18318, { code: 0, msg: "队伍已在集结中" });
        }
        const mass = db.masses.find((m) => m.playerId === massId && m.camp === massCamp && isPlayerAlive(ctx.store, m.playerId));
        if (!mass) {
          return fillReply(protocol, 18318, { code: 0, msg: "集结不存在" });
        }
        if (mass.realm !== state.realm) {
          return fillReply(protocol, 18318, { code: 0, msg: "不同阵营无法加入" });
        }
        const brief = safePlayerBrief(ctx.player);
        if ((mass.members || []).some((m) => m.playerId === brief.id && m.camp === camp)) {
          return fillReply(protocol, 18318, { code: 0, msg: "已在该集结中" });
        }
        if (mass.members.length >= mass.maxTeamNum) {
          return fillReply(protocol, 18318, { code: 0, msg: "集结人数已满" });
        }
        mass.members.push({
          playerId: brief.id,
          camp,
          name: brief.name,
          status: 1,
          massStatus: 2,
          campList: buildCampList(ctx.player, ctx.config),
          sheild: team.sheild,
          shieldMax: team.shieldMax,
        });
        team.massStatus = 2;
        team.status = 1;
        team.followMassId = massId;
        team.followMassCamp = massCamp;
        team.massPointId = mass.pointId;
        team.statusEndTime = mass.endTime;

        advanceSlgTask(state, "rally");
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18303, build18303Payload(ctx, state));
        if (mass.playerId !== brief.id && ctx.hub && typeof ctx.hub.sendToPlayer === "function" && typeof ctx.store?.getPlayer === "function") {
          const leader = ctx.store.getPlayer(mass.playerId);
          const lState = leader?.state?.slg?.core?.slg;
          if (lState) ctx.hub.sendToPlayer(mass.playerId, 18303, build18303Payload({ player: leader, config: ctx.config }, lState));
        }
        fanoutPush(ctx, protocol, 18323, build18323Payload(ctx, db));
        return fillReply(protocol, 18318, { code: 1, msg: "ok" });
      },
    },

    // 18319: 活跃集结列表
    {
      id: 18319,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const list = (db.masses || [])
          .filter((m) => m && isPlayerAlive(ctx.store, m.playerId))
          .map((m) => {
            const aliveMembers = (m.members || []).filter((mem) => mem && isPlayerAlive(ctx.store, mem.playerId));
            const leader = aliveMembers[0] || m.members?.[0] || {};
            return {
              player_id: m.playerId,
              name: m.name,
              camp: m.camp,
              realm: m.realm,
              show: Array.isArray(m.show) ? m.show : [],
              sheild: toNum(leader.sheild, 10000),
              shield_max: Math.max(1, toNum(leader.shieldMax, 10000)),
              type: m.type || 1,
              end_time: m.endTime,
              point_id: m.pointId,
              mass_time: m.massTime,
              team_num: aliveMembers.length,
              max_team_num: m.maxTeamNum,
              mass_status: m.massStatus,
            };
          });
        return fillReply(protocol, 18319, { list });
      },
    },

    // 18320: 查询行军抵达时间
    {
      id: 18320,
      fn: async (ctx) => {
        const camp = toNum(ctx.data?.camp, 1);
        const pointId = toNum(ctx.data?.point_id, 0);
        const { db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const team = hasOwn(state.teams, String(camp)) ? state.teams[camp] : null;
        if (!team || !hasOwn(db.points, String(pointId))) {
          return fillReply(protocol, 18320, { time: 0, point_id: pointId, camp, fail_msg: "目标无效" });
        }
        const eta = calcMarchEtaSec(ctx.config, state, { x: team.x, y: team.y }, pointPos(ctx.config, pointId));
        return fillReply(protocol, 18320, {
          time: nowSec(ctx) + eta,
          point_id: pointId,
          camp,
          fail_msg: "",
        });
      },
    },

    // 18321: 进入 SLG 地图场景（推送 18302/18304/18327）
    {
      id: 18321,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        state.inScene = true;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18302, build18302Payload(db));
        sendPush(ctx, protocol, 18304, build18304Payload(ctx, db, state));
        sendPush(ctx, protocol, 18327, build18327Payload(db));
        return fillReply(protocol, 18321, {});
      },
    },

    // 18322: 退出 SLG 地图场景
    {
      id: 18322,
      fn: async (ctx) => {
        const now = nowSec(ctx);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        state.inScene = false;
        for (let c = 1; c <= 3; c++) {
          const t = state.teams[c];
          if (t?.unlock && t.status === 0 && t.massStatus === 0) recordRemovedTroop(db, brief.id, c, now);
        }
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        fanoutPush(ctx, protocol, 18305, { list: getActiveRemovedTroops(db, now) });
        return fillReply(protocol, 18322, {});
      },
    },

    // 18323: 集结状态变更快照（已接入 hub 多客户端实时 WS 推送扇出）
    {
      id: 18323,
      status: "implemented",
      note: "返回当前集结状态快照，发起/加入/退出/取消/出发/定时到达结算时通过 hub 实时全服广播",
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        return fillReply(protocol, 18323, build18323Payload(ctx, db));
      },
    },

    // 18325: 升级 SLG 技能
    {
      id: 18325,
      fn: async (ctx) => {
        const skillId = toNum(ctx.data?.id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const sheet5 = getSlgCfg(ctx.config)["5"] || {};
        const sheet6 = getSlgCfg(ctx.config)["6"] || {};
        if (!hasOwn(sheet5, String(skillId))) {
          return fillReply(protocol, 18325, {
            code: 0, msg: "技能不存在", skills: state.skills, energy_core: state.energyCore,
          });
        }
        let entry = state.skills.find((s) => toNum(s.id, 0) === skillId);
        const nextLevel = toNum(entry?.level, 0) + 1;
        const lvRow = Object.values(sheet6).find(
          (r) => toNum(r?.i2d, 0) === skillId && toNum(r?.l2e3vel, 0) === nextLevel,
        );
        if (!lvRow) {
          return fillReply(protocol, 18325, {
            code: 0, msg: "技能已达满级", skills: state.skills, energy_core: state.energyCore,
          });
        }
        const cost = Math.max(0, toNum(lvRow.l2o3ss, 0));
        if (state.energyCore < cost) {
          return fillReply(protocol, 18325, {
            code: 0, msg: "能量核心不足", skills: state.skills, energy_core: state.energyCore,
          });
        }
        state.energyCore -= cost;
        if (entry) entry.level = nextLevel;
        else state.skills.push({ id: skillId, level: nextLevel });
        if (skillId === 1) {
          const baseFc = computePlayerFc(ctx.player, ctx.config);
          const nextMax = getTeamMaxShield(ctx.config, state, baseFc);
          for (let c = 1; c <= 3; c++) {
            const t = state.teams[c];
            if (!t) continue;
            const ratio = t.shieldMax > 0 ? Math.min(1, Math.max(0, toNum(t.sheild, nextMax) / t.shieldMax)) : 1;
            t.shieldMax = nextMax;
            t.sheild = Math.min(nextMax, Math.max(0, Math.round(nextMax * ratio)));
          }
        } else if (skillId === 2) {
          const brief = safePlayerBrief(ctx.player);
          const newMax = maxMassTeamNum(ctx.config, state);
          for (const m of db.masses || []) {
            if (m && m.playerId === brief.id) m.maxTeamNum = newMax;
          }
        }
        advanceSlgTask(state, "skill");
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18325, {
          code: 1,
          msg: "ok",
          skills: state.skills,
          energy_core: state.energyCore,
        });
      },
    },

    // 18326: 查询集结队伍详情
    {
      id: 18326,
      fn: async (ctx) => {
        const massId = toNum(ctx.data?.mass_id, 0);
        const massCamp = toNum(ctx.data?.mass_camp, 0);
        const { db } = loadWorldDb(ctx);
        const mass = db.masses.find((m) => m.playerId === massId && m.camp === massCamp && isPlayerAlive(ctx.store, m.playerId));
        if (!mass) {
          return fillReply(protocol, 18326, { mass_id: massId, mass_camp: massCamp, list: [], max_num: 5 });
        }
        const aliveMembers = (mass.members || []).filter((g) => g && isPlayerAlive(ctx.store, g.playerId));
        return fillReply(protocol, 18326, {
          mass_id: massId,
          mass_camp: massCamp,
          list: aliveMembers.map((g) => ({
            player_id: g.playerId,
            camp: g.camp,
            name: g.name,
            status: g.status,
            mass_status: g.massStatus,
            camp_list: Array.isArray(g.campList) ? g.campList : [],
            sheild: toNum(g.sheild, 0),
            shield_max: Math.max(1, toNum(g.shieldMax, 1)),
          })),
          max_num: mass.maxTeamNum,
        });
      },
    },

    // 18327: 据点备注列表
    {
      id: 18327,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        return fillReply(protocol, 18327, build18327Payload(db));
      },
    },

    // 18328: 设置据点备注
    {
      id: 18328,
      fn: async (ctx) => {
        const id = toNum(ctx.data?.id, 0);
        const remark = String(ctx.data?.remark ?? "").trim().slice(0, 30);
        const { acc, db } = loadWorldDb(ctx);
        const pt = hasOwn(db.points, String(id)) ? db.points[String(id)] : null;
        if (!pt) {
          return fillReply(protocol, 18328, { code: 0, msg: "据点不存在", id, remark: "" });
        }
        pt.remark = remark;
        db.remarksSign = String(toNum(db.remarksSign, 1) + 1);
        saveWorldDb(ctx, acc);
        fanoutPush(ctx, protocol, 18327, build18327Payload(db));
        return fillReply(protocol, 18328, { code: 1, msg: "ok", id, remark });
      },
    },

    // 18330: 目标任务列表
    {
      id: 18330,
      fn: async (ctx) => {
        const now = nowSec(ctx);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const stage = computeSeasonStage(db.season, now);
        const list = Object.values(state.tasks || {})
          .sort((a, b) => a.id - b.id)
          .map((t) => ({
            id: t.id,
            value: t.value,
            target_value: t.targetValue,
            status: t.status,
          }));
        return fillReply(protocol, 18330, {
          stage,
          end_time: db.season.endTime,
          task_list: list,
        });
      },
    },

    // 18331: 领取 SLG 目标任务奖励（幂等）
    {
      id: 18331,
      fn: async (ctx) => {
        const id = toNum(ctx.data?.id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const task = hasOwn(state.tasks, String(id)) ? state.tasks[String(id)] : null;
        if (!task) {
          return fillReply(protocol, 18331, { code: 0, msg: "任务不存在", id });
        }
        if (task.status === 2) {
          return fillReply(protocol, 18331, { code: 0, msg: "奖励已领取", id });
        }
        if (task.status !== 1) {
          return fillReply(protocol, 18331, { code: 0, msg: "任务未完成", id });
        }
        const cfgRow = getSlgCfg(ctx.config)["10"]?.[String(id)];
        const goods = parseGoodsFlex(cfgRow?.g2a3in || "");
        if (goods.length > 0) grantItems(ctx, goods);
        state.energyCore += 20;
        task.status = 2;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18331, { code: 1, msg: "ok", id });
      },
    },

    // 18332: 集结红点提醒应答（已接入 hub 同阵营/公会多客户端实时 WS 推送扇出）
    {
      id: 18332,
      status: "implemented",
      note: "发起集结(18314)时通过 hub 向同阵营与公会在线玩家实时推送红点提醒",
      fn: async (ctx) => {
        loadWorldDb(ctx);
        return fillReply(protocol, 18332, {});
      },
    },

    // 18333: 战报查询（from: 1=阵营战报 2=个人战报）
    {
      id: 18333,
      fn: async (ctx) => {
        const from = clampInt(ctx.data?.from, 1, 2);
        const { db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        const list = from === 2
          ? state.personalReports
          : db.reports[1].filter((r) => !r || !r.realm || r.realm === state.realm || r.targetRealm === state.realm);
        return fillReply(protocol, 18333, { from, list: list.slice(0, 50) });
      },
    },

    // 18334: 每日结算简报（每日首次自动发放参与奖励）
    {
      id: 18334,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureSlgState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const sorted = Object.values(db.playerIndex || {})
          .filter((p) => p && isPlayerAlive(ctx.store, p.playerId))
          .sort((a, b) => toNum(b.score, 0) - toNum(a.score, 0));
        const pos = Math.max(1, sorted.findIndex((p) => p.playerId === brief.id) + 1);

        let occupy = 0;
        let realmScore = 0;
        const sheet2 = getSlgCfg(ctx.config)["2"] || {};
        for (const pt of Object.values(db.points || {})) {
          if (pt.realm === state.realm) {
            occupy++;
            realmScore += toNum(sheet2[String(pt.id)]?.revenue, 10);
          }
        }
        const realmRanks = [1, 2, 3].map((r) => {
          let s = 0;
          for (const pt of Object.values(db.points || {})) {
            if (pt.realm === r) s += toNum(sheet2[String(pt.id)]?.revenue, 10);
          }
          return { r, s };
        }).sort((a, b) => b.s - a.s);
        const realmPos = Math.max(1, realmRanks.findIndex((x) => x.r === state.realm) + 1);

        const curDay = todayKey(nowSec(ctx) * 1000);
        const dailyReward = [{ id: 26, num: Math.max(50, Math.min(500, realmScore)) }];
        let dirtyPlayer = changed;
        if (state.dailyRewardClaimedDay !== curDay) {
          state.dailyRewardClaimedDay = curDay;
          grantItems(ctx, dailyReward);
          dirtyPlayer = true;
        }
        if (dirtyPlayer) savePlayer(ctx);
        saveWorldDb(ctx, acc);

        return fillReply(protocol, 18334, {
          daily_score: state.dailyScore,
          rank_pos: pos,
          realm_occupy_point: occupy,
          realm_loss_point: 0,
          realm_daily_score: realmScore,
          realm_rank_pos: realmPos,
          reward: toBaseNumList(dailyReward),
        });
      },
    },

    // 18335: 每日战报刷新应答（已接入 slg-core-tick 每日/周定时广播与 hub 推送）
    {
      id: 18335,
      status: "implemented",
      note: "已接入 slg-core-tick 每日结算重置与周赛季推进调度，通过 hub 全服广播 18335 刷新通知",
      fn: async (ctx) => {
        loadWorldDb(ctx);
        return fillReply(protocol, 18335, {});
      },
    },

    // 18336: 自动加入自身集结开关
    {
      id: 18336,
      fn: async (ctx) => {
        const status = toNum(ctx.data?.status, 0) ? 1 : 0;
        const { db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        state.autoJoinSelfMass = status;
        savePlayer(ctx);
        return fillReply(protocol, 18336, { code: 1, msg: "ok", status });
      },
    },

    // 18337: 自动加入他人集结开关
    {
      id: 18337,
      fn: async (ctx) => {
        const status = toNum(ctx.data?.status, 0) ? 1 : 0;
        const { db } = loadWorldDb(ctx);
        const { state } = ensureSlgState(ctx, db);
        state.autoJoinOtherMass = status;
        savePlayer(ctx);
        return fillReply(protocol, 18337, { code: 1, msg: "ok", status });
      },
    },
  ];

  return defs.map((d) => ({ ...d, path: DEFAULT_PATH }));
}

function saveGlobalDbSafe(store, acc) {
  if (store && typeof store.saveAccount === "function" && acc) {
    store.saveAccount(acc);
  }
}

/**
 * 周期调度任务（每 30s）：结算已到达行军队伍、已到期集结，并通过 hub 实时推送。
 */
export function runSlgCoreSchedulerTick(tickCtx) {
  const { store, config, protocol, hub } = tickCtx || {};
  if (!store || !protocol) return { arrivedMarches: 0, settledRallies: 0 };
  const tickNow = toNum(tickCtx.nowSec, Math.floor(Date.now() / 1000));
  const sysCtx = { store, config, protocol, hub, now: tickNow * 1000, serverNow: tickNow };
  const { acc, db } = loadWorldDb(sysCtx);
  let dbDirty = false;
  let arrivedMarches = 0;
  let settledRallies = 0;
  let pointsChanged = false;
  let troopsRemoved = false;

  // 1) 结算已到达的单队行军
  const candidatePids = new Set();
  for (const k of Object.keys(db.playerIndex || {})) {
    const pid = toNum(db.playerIndex[k]?.playerId ?? k, 0);
    if (pid > 0) candidatePids.add(pid);
  }
  if (hub && typeof hub.onlinePlayerIds === "function") {
    for (const pid of hub.onlinePlayerIds()) {
      if (pid > 0) candidatePids.add(pid);
    }
  }
  if (typeof store.getPlayer === "function") {
    for (const pid of candidatePids) {
      const p = store.getPlayer(pid);
      const st = p?.state?.slg?.core?.slg;
      if (!st?.teams) continue;
      let pDirty = false;
      for (let c = 1; c <= 3; c++) {
        const t = st.teams[c];
        if (!t) continue;
        if (t.status === 1 && t.massStatus === 0 && toNum(t.statusEndTime, 0) > 0 && tickNow >= toNum(t.statusEndTime, 0)) {
          if (Number.isFinite(t.targetX) && Number.isFinite(t.targetY)) {
            t.x = t.targetX;
            t.y = t.targetY;
            delete t.targetX;
            delete t.targetY;
          }
          t.status = 0;
          t.statusEndTime = 0;
          t.moveList = [];
          t.lastRecoverAt = tickNow;
          pDirty = true;
          arrivedMarches++;
        }
      }
      if (pDirty) {
        store.savePlayer?.(p);
        if (hub && typeof hub.sendToPlayer === "function" && protocol.s1toc2.has(18303)) {
          hub.sendToPlayer(pid, 18303, build18303Payload({ player: p, config }, st));
        }
      }
    }
  }

  // 2) 结算已到期集结（mass.endTime <= tickNow）
  if (Array.isArray(db.masses) && db.masses.length > 0 && typeof store.getPlayer === "function") {
    const remaining = [];
    for (const mass of db.masses) {
      if (!mass || toNum(mass.endTime, 0) > tickNow) {
        if (mass) remaining.push(mass);
        continue;
      }
      const leader = store.getPlayer(mass.playerId);
      if (!leader) {
        recordRemovedTroop(db, mass.playerId, mass.camp, tickNow);
        troopsRemoved = true;
        settledRallies++;
        dbDirty = true;
        continue;
      }
      const lCtx = { store, config, protocol, hub, player: leader, now: tickNow * 1000, serverNow: tickNow };
      const { state: lState } = ensureSlgState(lCtx, db);
      const lBrief = safePlayerBrief(leader);
      const pt = hasOwn(db.points, String(mass.pointId)) ? db.points[String(mass.pointId)] : null;
      if (pt && !(pt.type === 0 && pt.realm !== lState.realm)) {
        const aliveMembers = (mass.members || []).filter((m) => m && isPlayerAlive(store, m.playerId));
        resolveCombatOnPoint(lCtx, db, lState, pt, mass.camp, Math.max(1, aliveMembers.length));
        pointsChanged = true;
      }
      const affected = resetMassTeam(lCtx, db, lState, lBrief, mass);
      syncPlayerIndex(lCtx, db, lState, null);
      store.savePlayer?.(leader);
      if (hub && typeof hub.sendToPlayer === "function" && protocol.s1toc2.has(18303)) {
        hub.sendToPlayer(leader.id, 18303, build18303Payload(lCtx, lState));
      }
      notifyMembers18303(lCtx, protocol, affected);
      settledRallies++;
      troopsRemoved = true;
      dbDirty = true;
    }
    if (remaining.length !== db.masses.length) {
      db.masses = remaining;
      dbDirty = true;
    }
  }

  if (dbDirty) saveGlobalDbSafe(store, acc);
  if (hub && typeof hub.broadcast === "function") {
    if (pointsChanged && protocol.s1toc2.has(18302)) {
      hub.broadcast(18302, build18302Payload(db));
    }
    if (troopsRemoved && protocol.s1toc2.has(18305)) {
      hub.broadcast(18305, { list: getActiveRemovedTroops(db, tickNow) });
    }
    if ((arrivedMarches > 0 || settledRallies > 0) && protocol.s1toc2.has(18306)) {
      hub.broadcast(18306, build18306Payload(sysCtx, db, null));
    }
    if (settledRallies > 0 && protocol.s1toc2.has(18323)) {
      hub.broadcast(18323, build18323Payload(sysCtx, db));
    }
  }
  return { arrivedMarches, settledRallies };
}

/** 每日 00:00 (UTC+8) 结算任务：重置每日积分/XKHJ每日任务并全服广播 18335 与 18423。 */
export function runSlgCoreDayTick(tickCtx) {
  const { store, config, protocol, hub, dayKey } = tickCtx || {};
  if (!store || !protocol) return;
  const tickNow = toNum(tickCtx.nowSec, Math.floor(Date.now() / 1000));
  const sysCtx = { store, config, protocol, hub, now: tickNow * 1000, serverNow: tickNow };
  const { acc, db } = loadWorldDb(sysCtx);
  db.season.dayKey = dayKey || todayKey(tickNow * 1000);
  if (db.playerIndex && typeof db.playerIndex === "object") {
    for (const p of Object.values(db.playerIndex)) {
      if (p && typeof p === "object") p.dailyScore = 0;
    }
  }
  saveGlobalDbSafe(store, acc);
  if (typeof store.getPlayer === "function" && hub && typeof hub.onlinePlayerIds === "function") {
    for (const pid of hub.onlinePlayerIds()) {
      const p = store.getPlayer(pid);
      if (!p) continue;
      let dirty = false;
      const slg = p.state?.slg?.core?.slg;
      if (slg && slg.dayKey !== db.season.dayKey) {
        slg.dayKey = db.season.dayKey;
        slg.dailyScore = 0;
        dirty = true;
      }
      const xkhj = p.state?.slg?.core?.xkhj;
      if (xkhj && xkhj.dayKey !== db.season.dayKey) {
        xkhj.dayKey = db.season.dayKey;
        xkhj.dailyAidBuyCount = 0;
        xkhj.leftAidCount = 5;
        for (const t of Object.values(xkhj.tasks || {})) {
          if (t && t.reset === 1) {
            t.value = 0;
            t.status = 0;
          }
        }
        dirty = true;
      }
      if (dirty) store.savePlayer?.(p);
    }
  }
  if (hub && typeof hub.broadcast === "function") {
    if (protocol.s1toc2.has(18335)) hub.broadcast(18335, {});
    if (protocol.s1toc2.has(18423)) hub.broadcast(18423, {});
  }
}

/** 每周一 00:00 (UTC+8) 调度任务：检查赛季轮换并广播地图与战报刷新通知。 */
export function runSlgCoreWeekTick(tickCtx) {
  const { store, config, protocol, hub } = tickCtx || {};
  if (!store || !protocol) return;
  const tickNow = toNum(tickCtx.nowSec, Math.floor(Date.now() / 1000));
  const sysCtx = { store, config, protocol, hub, now: tickNow * 1000, serverNow: tickNow };
  const { db } = loadWorldDb(sysCtx);
  if (hub && typeof hub.broadcast === "function") {
    if (protocol.s1toc2.has(18302)) hub.broadcast(18302, build18302Payload(db));
    if (protocol.s1toc2.has(18335)) hub.broadcast(18335, {});
  }
}
