// Player/City/Misc Ext — 战斗控制、回放与好友切磋（14 个 handler）
import { ensureCore, toInt, heroPower } from "../core/state.js";
import { findTargetPlayer } from "./misc-ext-player.js";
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
    m2t3ype: 0,
    s2h3ow_type: 0,
    e2x3tra_attr: [],
    l2o3ver_units: [],
  };
}

function buildUnitStat(hero, group, win) {
  const dmg = Math.max(100, toNum(hero?.f2c, 0) * 2);
  return {
    i2d: toInt(hero?.i2d, 1),
    g2r3oup: group,
    t2y3pe: 1,
    b2a3se_id: toInt(hero?.b2a3se_id, 202020),
    n2a3me: "",
    s2t3age: toInt(hero?.s2t3age, 0),
    l2e3v: Math.max(1, toInt(hero?.l2e3vel, 1)),
    s2t3ar: Math.max(1, toInt(hero?.s2t3ar, 1)),
    i2s3_die: win ? 0 : 1,
    s2t3at: [{ k: 1, v: dmg }],
    r2e3alm: toInt(hero?.r2e3alm, 1),
    j2x3_list: [],
    g2e3ar_list: [],
  };
}

function battleRounds(ctx) {
  return {
    b2a3ttle_type: clampInt(ctx.data.b2a3ttle_type, 0, 255),
    r2o3unds: [],
    s2k3ip: 1,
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

// 30020 读取回放（支持读回 30040 保存的真实切磋回放）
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
  return {
    r2e3play_id: rec.r2e3play_id,
    b2a3ttle_type: rec.b2a3ttle_type,
    r2e3sult: rec.r2e3sult,
    r2o3und_end: rec.r2o3und_end,
    r2o3und_max: rec.r2o3und_max,
    o2b3jects: rec.o2b3jects,
    p2_3stat: rec.p2_3stat,
  };
}

// 30021 打开/标记回放上下文
function replayOpen(ctx) {
  const replayId = toNum(ctx.data.r2e3play_id, 0);
  const cliCode = clampInt(ctx.data.c2l3i_code, -32768, 32767);
  const bucket = battleBucket(ctx.player);
  bucket.lastReplay = { replayId, cliCode, at: nowSec(ctx) };
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok", c2l3i_code: cliCode };
}

function battleQuit(ctx) {
  const bucket = battleBucket(ctx.player);
  bucket.lastAction = { quit: clampInt(ctx.data.b2a3ttle_type, 0, 255), at: nowSec(ctx) };
  savePlayer(ctx);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 30040 好友切磋：基于真实阵容战力结算并生成可由 30020 读取的回放记录
function friendlyPk(ctx) {
  const coreR = ensureCore(ctx.player, ctx.config);
  if (!coreR) {
    return { c2o3de: 0, m2s3g: "未进入角色", r2e3play_id: 0, r2e3sult: 0, o2b3jects: [], p2_3stat: [], round_end: 0, round_max: 0 };
  }
  const tarId = toNum(ctx.data.t2a3r_id, 0);
  const target = tarId > 0 ? findTargetPlayer(ctx, tarId) : null;
  const atkHeroes = (coreR.core.heroes?.list || []).slice(0, 6);
  const defCore = target ? ensureCore(target, ctx.config)?.core : null;
  const defHeroes = defCore?.heroes?.list?.length
    ? defCore.heroes.list.slice(0, 6)
    : [{ i2d: 9001, b2a3se_id: 202020, s2t3age: 0, l2e3vel: Math.max(1, toInt(ctx.player?.level, 1)), s2t3ar: 1, c2a3reer: 1, r2e3alm: 1, f2c: Math.max(500, toNum(coreR.core.f2c, 1000) - 100) }];

  const atkPow = atkHeroes.reduce((s, h) => s + (toNum(h.f2c, 0) || heroPower(h, ctx.config)), 0);
  const defPow = defHeroes.reduce((s, h) => s + (toNum(h.f2c, 0) || heroPower(h, ctx.config)), 0);
  const atkWin = atkPow >= defPow;
  const r2e3sult = atkWin ? 1 : 2;

  const bucket = battleBucket(ctx.player);
  const replayId = toInt(bucket.nextReplayId, 1);
  bucket.nextReplayId = replayId + 1;

  const o2b3jects = [
    {
      i2d: toNum(ctx.player.id, 0),
      g2r3oup: 1,
      s2e3rver_id: toInt(coreR.core.serverId, 1),
      n2a3me: String(ctx.player.name || ""),
      s2e3x: toInt(ctx.player.sex, 1),
      h2e3ros: atkHeroes.map((h, i) => buildReplayUnit(h, i + 1)),
      s2h3ow: [],
      r2e3lation: 0,
    },
    {
      i2d: target ? toNum(target.id, 0) : (tarId || 999999),
      g2r3oup: 2,
      s2e3rver_id: toInt(defCore?.serverId, 1),
      n2a3me: target ? String(target.name || "") : "切磋木桩",
      s2e3x: target ? toInt(target.sex, 1) : 1,
      h2e3ros: defHeroes.map((h, i) => buildReplayUnit(h, i + 1)),
      s2h3ow: [],
      r2e3lation: 0,
    },
  ];
  const p2_3stat = [
    ...atkHeroes.map((h) => buildUnitStat(h, 1, atkWin)),
    ...defHeroes.map((h) => buildUnitStat(h, 2, !atkWin)),
  ];

  // 只保留最近 20 条回放，避免存档膨胀
  if (!bucket.replays || typeof bucket.replays !== "object") bucket.replays = {};
  bucket.replays[String(replayId)] = {
    r2e3play_id: replayId,
    b2a3ttle_type: 1,
    r2e3sult,
    r2o3und_end: 1,
    r2o3und_max: 20,
    o2b3jects,
    p2_3stat,
  };
  const keys = Object.keys(bucket.replays).map(Number).sort((a, b) => a - b);
  while (keys.length > 20) delete bucket.replays[String(keys.shift())];

  savePlayer(ctx);
  return {
    c2o3de: 1,
    m2s3g: "ok",
    r2e3play_id: replayId,
    r2e3sult,
    o2b3jects,
    p2_3stat,
    round_end: 1,
    round_max: 20,
  };
}

export const MISC_BATTLE_HANDLERS = [
  { id: 30003, fn: battleRounds, status: "partial", path: PATH, note: "战斗回合帧查询占位（无实时帧回放）" },
  { id: 30004, fn: battleTimer, status: "partial", path: PATH, note: "战斗回合计时查询" },
  { id: 30005, fn: battleReady, status: "partial", path: PATH, note: "回合准备确认" },
  { id: 30006, fn: battleRoundAck, status: "partial", path: PATH, note: "回合指令确认" },
  { id: 30008, fn: battleSkip, status: "partial", path: PATH, note: "跳过战斗记录" },
  { id: 30009, fn: battleUnits, status: "partial", path: PATH, note: "战斗阵容单位快照（真实英雄列表）" },
  { id: 30010, fn: battleClientAction, status: "partial", path: PATH, note: "战斗客户端动作通知（xkpro 无 s1toc2 回包）" },
  { id: 30011, fn: battleOngoingList, status: "partial", path: PATH, note: "进行中战斗列表" },
  { id: 30012, fn: battleSetSpeed, status: "implemented", path: PATH, note: "设置战斗倍速（1..4）并持久化" },
  { id: 30013, fn: battleRoundCheck, status: "partial", path: PATH, note: "回合状态校验确认" },
  { id: 30020, fn: replayRead, status: "partial", path: PATH, note: "读取回放（支持读取 30040 保存的真实切磋回放）" },
  { id: 30021, fn: replayOpen, status: "partial", path: PATH, note: "打开/标记回放上下文" },
  { id: 30031, fn: battleQuit, status: "partial", path: PATH, note: "退出战斗记录" },
  { id: 30040, fn: friendlyPk, status: "implemented", path: PATH, note: "好友切磋：按真实阵容战力结算并持久化回放供 30020 读取" },
];
