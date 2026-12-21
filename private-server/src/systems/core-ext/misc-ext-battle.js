// Player/City/Misc Ext — 战斗控制、回放与好友切磋（14 个 handler）
// 30003 输出严格对齐 s1toc2[30003]：r2o3unds / a2c3ts / a2t3trs / b2u3ffs / s2u3mmon_plays / s2t3ory_plays / b2e3at_orders / l2o3ok_plays。
// 注：客户端 index.71f58.js 与 xkpro.decoded.json 均不存在 s2k3ill_plays 字段，按真实 schema 字段输出。
import { ensureCore, toInt } from "../core/state.js";
import { findTargetPlayer } from "./misc-ext-player.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";
import { i64 } from "../battle/common.js";
import {
  getBucket,
  savePlayer,
  clampInt,
  toNum,
  nowSec,
} from "../ext-helpers.js";

const PATH = "systems/core-ext/misc-ext-battle.js";

function battleBucket(player) {
  return getBucket(player, "miscExt", "battle", () => ({
    speed: 1,
    lastSkip: null,
    lastAction: null,
    lastReplay: null,
    nextReplayId: 1,
    replays: {},
  }));
}

function buildReplayUnit(hero, standPos) {
  const hp = Math.max(1000, toNum(hero?.f2c, 0) * 5);
  return {
    i2d: toInt(hero?.i2d, standPos),
    b2a3seid: toInt(hero?.b2a3se_id, 202020),
    n2a3me: "",
    s2t3age: toInt(hero?.s2t3age, 0),
    l2e3v: Math.max(1, toInt(hero?.l2e3vel, 1)),
    s2t3ar: Math.max(1, toInt(hero?.s2t3ar, 1)),
    s2t3and: standPos,
    a2n3ger: 0,
    h2p: hp,
    m2a3php: hp,
    j2o3b: toInt(hero?.c2a3reer, 1),
    s2k3inid: toInt(hero?.f2a3shion_id, 0),
    b2u3ff_list: [],
    b2o3ss: 0,
    m2t3ype: 1,
    s2h3ow_type: 0,
    e2x3tra_attr: [],
    l2o3ver_units: [],
  };
}

function fallbackRoundsTo30003(rawRounds) {
  let order = 1;
  return (Array.isArray(rawRounds) ? rawRounds : []).map((r) => ({
    r2o3und: clampInt(r.round, 1, 255),
    a2c3ts: (Array.isArray(r.actions) ? r.actions : []).map((a) => {
      const isHeal = toNum(a.heal, 0) > 0;
      const targetId = toNum(a.targetId, 0);
      const actorId = toNum(a.actorId, 0);
      const targetHp = Math.max(0, toNum(a.targetHp, 0));
      const amount = Math.max(0, isHeal ? toNum(a.heal, 0) : toNum(a.damage, 0));
      const attrs = isHeal
        ? [{ s2u3border: 2, t2a3gid: targetId, t2a3rattrs: [{ k2e3y: 5, v2a3l: i64(amount) }, { k2e3y: 12, v2a3l: i64(targetHp) }] }]
        : [
            { s2u3border: 1, t2a3gid: targetId, t2a3rattrs: [{ k2e3y: a.isCrit ? 3 : 2, v2a3l: i64(-amount) }] },
            { s2u3border: 2, t2a3gid: targetId, t2a3rattrs: [{ k2e3y: 12, v2a3l: i64(targetHp) }] },
          ];
      return {
        o2r3der: order++,
        s2k3iid: i64(toNum(a.skillId, 0)),
        t2y3pe: isHeal ? 2 : 1,
        u2n3ittp: 1,
        a2t3kid: actorId,
        s2k3iorder: 1,
        a2t3trs: attrs,
        b2u3ffs: [],
        s2u3mmon_plays: [],
        s2t3ory_plays: [],
        b2e3at_orders: targetId > 0 ? [{ s2u3b_order: 1, o2r3ders: [{ i2d: targetId }] }] : [],
        l2o3ok_plays: actorId > 0 ? [{ s2u3b_order: 1, i2d: actorId, s2k3in_id: 0 }] : [],
      };
    }),
  }));
}

function battleRounds(ctx) {
  const bucket = battleBucket(ctx.player);
  const lastId = bucket.lastReplayId;
  const rec = lastId ? bucket.replays?.[String(lastId)] : null;
  let rounds = Array.isArray(rec?.r2o3unds) && rec.r2o3unds.length > 0
    ? rec.r2o3unds
    : fallbackRoundsTo30003(rec?.rounds);
  const rStart = toInt(ctx.data.r2o3und_start, 0);
  const rEnd = toInt(ctx.data.r2o3und_end, 0);
  if (rStart > 0 || rEnd > 0) {
    const lo = rStart > 0 ? rStart : 1;
    const hi = rEnd > 0 ? rEnd : 255;
    rounds = rounds.filter((r) => {
      const rn = toInt(r?.r2o3und, 0);
      return rn >= lo && rn <= hi;
    });
  }
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type ?? rec?.b2a3ttle_type, 0, 255),
    r2o3unds: rounds,
    s2k3ip: bucket.lastSkip ? 1 : 0,
  };
}

function battleTimer(ctx) {
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    c2u3r_round: clampInt(ctx.data.r2o3und || 1, 0, 255),
    l2e3ft_time: 0,
    d2i3ff: 0,
  };
}

function battleReady(ctx) {
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    r2o3und: clampInt(ctx.data.r2o3und || 1, 0, 255),
    r2e3s: 1,
    m2s3g: "ok",
  };
}

function battleRoundAck(ctx) {
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    r2e3s: 1,
    m2s3g: "ok",
  };
}

function battleSkip(ctx) {
  const bucket = battleBucket(ctx.player);
  const bt = clampInt(ctx.data.b2a3ttle_type, 0, 255);
  bucket.lastSkip = { battleType: bt, at: nowSec(ctx) };
  savePlayer(ctx);
  return { b2a3ttle_type: bt, c2o3de: 1, m2s3g: "ok" };
}

function battleUnits(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  const heroes = (coreR?.core?.heroes?.list || []).slice(0, 6);
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    g2r3oup: 1,
    u2n3its: heroes.map((h, i) => buildReplayUnit(h, i + 1)),
  };
}

// 30010 无 S2C 回包
function battleClientAction(ctx) {
  const bucket = battleBucket(ctx.player);
  bucket.lastAction = { battleType: clampInt(ctx.data.b2a3ttle_type, 0, 255), at: nowSec(ctx) };
  savePlayer(ctx);
  return null;
}

function battleOngoingList() {
  return { l2i3st: [] };
}

// 30012 设置战斗倍速（1..4 合法范围）
function battleSetSpeed(ctx) {
  const speed = toInt(ctx.data.s2p3eed, 0);
  if (speed < 1 || speed > 4) return { c2o3de: 0, m2s3g: "倍速参数非法" };
  const bucket = battleBucket(ctx.player);
  bucket.speed = speed;
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

function battleRoundCheck(ctx) {
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    c2o3de: 1,
    m2s3g: "ok",
  };
}

// 30020 读取回放（支持读回 30040 / 21601 / PVE 保存的真实回放）
function replayRead(ctx) {
  const replayId = toNum(ctx.data.r2e3play_id, 0);
  const bucket = battleBucket(ctx.player);
  const rec = bucket.replays?.[String(replayId)];
  if (!rec) {
    return {
      r2e3play_id: replayId,
      b2a3ttle_type: 0,
      r2e3sult: 0,
      r2o3und_end: 0,
      r2o3und_max: 0,
      o2b3jects: [],
      p2_3stat: [],
    };
  }
  const r2e3sult = rec.b2a3ttle_type === 2 ? (rec.r2e3sult === 1 ? 1 : 2) : rec.r2e3sult;
  return {
    r2e3play_id: rec.r2e3play_id,
    b2a3ttle_type: rec.b2a3ttle_type,
    r2e3sult,
    r2o3und_end: rec.r2o3und_end,
    r2o3und_max: rec.r2o3und_max,
    o2b3jects: rec.o2b3jects,
    p2_3stat: rec.p2_3stat,
  };
}

// 30021 打开/标记回放上下文（若命中已保存回放，主动推送 30001 回放流）
function replayOpen(ctx) {
  const replayId = toNum(ctx.data.r2e3play_id, 0);
  const cliCode = clampInt(ctx.data.c2l3i_code, -32768, 32767);
  const bucket = battleBucket(ctx.player);
  bucket.lastReplay = { replayId, cliCode, at: nowSec(ctx) };
  savePlayer(ctx);
  const rec = bucket.replays?.[String(replayId)];
  if (rec && typeof ctx.send === "function") {
    const rounds = Array.isArray(rec.r2o3unds) && rec.r2o3unds.length > 0
      ? rec.r2o3unds
      : fallbackRoundsTo30003(rec.rounds);
    ctx.send(30001, build30001Packet({
      ...rec,
      r2o3unds: rounds,
      roundEnd: rec.r2o3und_end,
      roundMax: rec.r2o3und_max,
      resultCode: rec.r2e3sult,
      battleType: rec.b2a3ttle_type,
    }, { recordType: 1 }));
  }
  return { c2o3de: 1, m2s3g: "ok", c2l3i_code: cliCode };
}

function battleQuit(ctx) {
  const bucket = battleBucket(ctx.player);
  bucket.lastAction = { quit: clampInt(ctx.data.b2a3ttle_type, 0, 255), at: nowSec(ctx) };
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 30040 好友切磋：接入共享回合制战斗引擎结算并生成可由 30003/30020 读取的回放记录
function friendlyPk(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) {
    return { c2o3de: 0, m2s3g: "未进入角色", r2e3play_id: 0, r2e3sult: 0, o2b3jects: [], p2_3stat: [], round_end: 0, round_max: 0 };
  }
  const tarId = toNum(ctx.data.t2a3r_id, 0);
  const target = tarId > 0 ? findTargetPlayer(ctx, tarId) : null;
  const bucket = battleBucket(ctx.player);
  const replayId = toInt(bucket.nextReplayId, 1);
  bucket.nextReplayId = replayId + 1;

  const sim = simulateBattle({
    player: ctx.player,
    config: ctx.config,
    defPlayer: target || undefined,
    enemyFc: target ? undefined : Math.max(500, toNum(coreR.core.f2c, 1000) - 100),
    enemyId: target ? target.id : (tarId || 999999),
    enemyName: target ? String(target.name || "") : "切磋木桩",
    playId: replayId,
    battleType: 2, // bc1eBzZdTp.Friend_3P2K
    maxRounds: 20,
    saveReplay: true,
  });
  const r2e3sult = sim.win ? 1 : 2;
  savePlayer(ctx);
  if (typeof ctx.send === "function") {
    ctx.send(30001, build30001Packet(sim, { battleType: sim.battleType }));
  }
  return {
    c2o3de: 1,
    m2s3g: "ok",
    r2e3play_id: replayId,
    r2e3sult,
    o2b3jects: sim.o2b3jects,
    p2_3stat: sim.p2_3stat,
    round_end: sim.roundEnd,
    round_max: sim.roundMax,
  };
}

export const MISC_BATTLE_HANDLERS = [
  { id: 30003, fn: battleRounds, status: "implemented", path: PATH, note: "战斗回合帧查询：按 r2o3und_start/r2o3und_end 返回真实模拟回合命令（a2t3trs/b2u3ffs/b2e3at_orders/l2o3ok_plays）" },
  { id: 30004, fn: battleTimer, status: "partial", path: PATH, note: "战斗回合计时查询（无实时锁步时钟）" },
  { id: 30005, fn: battleReady, status: "partial", path: PATH, note: "回合准备确认" },
  { id: 30006, fn: battleRoundAck, status: "partial", path: PATH, note: "回合指令确认" },
  { id: 30008, fn: battleSkip, status: "implemented", path: PATH, note: "跳过战斗记录并持久化（联动 30003.s2k3ip）" },
  { id: 30009, fn: battleUnits, status: "implemented", path: PATH, note: "战斗阵容单位快照（真实英雄列表）" },
  { id: 30010, fn: battleClientAction, status: "partial", path: PATH, note: "战斗客户端动作通知（xkpro 无 s1toc2 回包）" },
  { id: 30011, fn: battleOngoingList, status: "partial", path: PATH, note: "进行中战斗列表（当前同步结算，暂无跨帧房间）" },
  { id: 30012, fn: battleSetSpeed, status: "implemented", path: PATH, note: "设置战斗倍速（1..4）并持久化" },
  { id: 30013, fn: battleRoundCheck, status: "partial", path: PATH, note: "回合状态校验确认" },
  { id: 30020, fn: replayRead, status: "implemented", path: PATH, note: "读取回放（支持读取 30040/21601/PVE 持久化的真实回放）" },
  { id: 30021, fn: replayOpen, status: "implemented", path: PATH, note: "打开/标记回放上下文（命中已存回放时推送 30001 回放流）" },
  { id: 30031, fn: battleQuit, status: "partial", path: PATH, note: "退出战斗记录" },
  { id: 30040, fn: friendlyPk, status: "implemented", path: PATH, note: "好友切磋：按真实阵容战力结算并持久化回放供 30003/30020 读取" },
];
