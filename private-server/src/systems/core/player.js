// systems/core · 玩家信息/主城/资料/装扮
import {
  ensureCore, toInt, addCurrency, getCurrency, nowSec, readConfig, CURRENCY_NAMES, syncPlayerFc,
} from "./state.js";

function effectiveProsperity(player, cur) {
  const fromCur = Math.max(0, toInt(cur.prosperity, 0));
  const list = player && player.state && player.state.battle && player.state.battle.city &&
    Array.isArray(player.state.battle.city.buildings) ? player.state.battle.city.buildings : [];
  let fromBuildings = 0;
  for (const b of list) {
    if (b && toInt(b.state, 0) >= 8) fromBuildings += Math.max(0, toInt(b.prosperity, 0));
  }
  return Math.max(fromCur, fromBuildings);
}

function coreOf(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  if (!r) return null;
  return r;
}

function needPlayer(ctx) {
  if (!ctx.player) return null;
  return coreOf(ctx);
}

function saveIf(ctx, changed) {
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化错误由上层日志记录 */ }
  }
}

function maxExpForLevel(level, config) {
  const table = readConfig(config, "e4x5p_cfg");
  const row = table && table["1"] && table["1"][String(level)];
  return row ? toInt(row.e2x3p, 0) : Math.max(100, level * 100);
}

// 11101 玩家完整信息
export function playerInfo(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  const { core, changed } = r;
  const fcSync = syncPlayerFc(core, ctx.config);
  if (changed || fcSync.changed) saveIf(ctx, true);
  const p = ctx.player;
  const cur = core.currency;
  const profile = core.profile;
  const account = ctx.account || {};
  const rawUidNum = /^\d+$/.test(String(account.uid || "")) ? Number(account.uid) : 0;
  const uidNum = rawUidNum > 2147483647 ? ((rawUidNum % 2000000000) || 1) : rawUidNum;
  const social = p.state?.social || {};
  const guildId = toInt(social.guildId, 0);
  const guildName = String(social.guildName || core.guildName || "");
  const guildPost = toInt(social.guildPost, 0);
  const swornTeamId = toInt(p.state?.socialExt?.sworn?.teamId ?? social.swornTeamId, 0);
  const out = {
    p2l3ayer_id: p.id,
    n2a3me: p.name,
    l2e3v: toInt(p.level, 1),
    s2e3x: toInt(p.sex, 1),
    s2r3v_uid: uidNum,
    s2r3v_id: toInt(core.serverId, 1),
    r2e3g_pf: String(account.channel || account.pf || ""),
    f2c: fcSync.f2c,
    m2a3x_fc: fcSync.maxFc,
    g2u3ild_id: guildId > 0 ? `0~${guildId}` : "0~0",
    g2u3ild_name: guildName,
    g2u3ild_post: guildPost,
    g2o3ld: toInt(cur.g2o3ld, 0),
    c2o3in: toInt(cur.c2o3in, 0),
    e2x3p: toInt(cur.e2x3p, 0),
    v2i3gour: toInt(cur.v2i3gour, 0),
    h2e3ro_exp: toInt(cur.h2e3ro_exp, 0),
    p2u3b_score: toInt(cur.p2u3b_score, 0),
    f2a3me_exp: toInt(cur.f2a3me_exp, 0),
    t2r3avel_value: toInt(cur.t2r3avel_value, 0),
    d2o3nate: toInt(cur.d2o3nate, 0),
    g2o3dbeast_fc: "0~0",
    t2r3ee_fc: "0~0",
    t2r3ee_lev: 0,
    l2e3v_max_exp: toInt(maxExpForLevel(toInt(p.level, 1), ctx.config), 0),
    s2h3ow: (profile.shows || []).map((s) => ({ k2e3y: toInt(s.k2e3y, 0), v2a3l: String(s.v2a3l ?? "") })),
    r2e3g_sec: 0,
    r2e3name_count: toInt(core.renameCount, 0),
    h2e3ro_chip: toInt(cur.h2e3ro_chip, 0),
    c2h3arge_gold: toInt(core.chargeGold, 0),
    j2a3de: toInt(cur.j2a3de, 0),
    v2i3p_lev: toInt(core.vipLev, 0),
    v2i3p_exp: Math.max(toInt(core.vipExp, 0), toInt(cur.v2i3p_exp, 0)),
    s2t3ar_coin: toInt(cur.s2t3ar_coin, 0),
    o2f3ficer: Math.max(1, toInt(p?.state?.economy?.officer?.level, 1)),
    w2a3r_gain: toInt(cur.w2a3r_gain, 0),
    s2t3rategy: toInt(cur.s2t3rategy, 0),
    s2i3lk_bag: toInt(cur.s2i3lk_bag, 0),
    s2t3age_silver: toInt(cur.s2t3age_silver, 0),
    s2t3age_gold: toInt(cur.s2t3age_gold, 0),
    s2t3age_diamond: toInt(cur.s2t3age_diamond, 0),
    r2e3d_cliff: toInt(cur.r2e3d_cliff, 0),
    p2a3nacea: toInt(cur.p2a3nacea, 0),
    g2u3ild_race_coin: toInt(cur.g2u3ild_race_coin, 0),
    b2e3ast_soul: toInt(cur.b2e3ast_soul, 0),
    g2e3ar_crystal: toInt(cur.g2e3ar_crystal, 0),
    z2h3uan_book_coin: toInt(cur.z2h3uan_book_coin, 0),
    a2r3ena_guard_coin: toInt(cur.a2r3ena_guard_coin, 0),
    l2o3ver_coin: toInt(cur.l2o3ver_coin, 0),
    c2o3llection_coin: toInt(cur.c2o3llection_coin, 0),
    o2b3_coin: toInt(cur.o2b3_coin, 0),
    s2u3n_coin: toInt(cur.s2u3n_coin, 0),
    u2n3ion_coin: toInt(cur.u2n3ion_coin, 0),
    sworn_team_id: swornTeamId > 0 ? `0~${swornTeamId}` : "0~0",
    wood: toInt(cur.wood, 0),
    prosperity: effectiveProsperity(p, cur),
    city_exp: toInt(cur.city_exp, 0),
    arena_guard_coin2: toInt(cur.arena_guard_coin2, 0),
    is_sp_ban: 0,
    holy_land_coin: toInt(cur.holy_land_coin, 0),
    slg_top_count: toInt(cur.slg_top_count, 0),
    dice_coin: toInt(cur.dice_coin, 0),
  };
  return out;
}

// 11112 升级界面
export function levelView(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  return { l2e3v: toInt(ctx.player.level, 1) };
}

// 11116 历史充值总额
export function chargeTotal(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  return { c2h3arge: toInt(r.core.charge, 0) };
}

// 10101 主城世界等级/状态
export function worldStatus(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const world = r.core.world || {};
  return {
    w2o3rld_lev: toInt(world.level, 1),
    c2_3dan_status: toInt(world.danStatus, 0),
    c2_3compete_status: toInt(world.competeStatus, 0),
  };
}

// 11714 自己的资料卡
export function profileInfo(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const { core } = r;
  const profile = core.profile;
  const heroes = core.heroes.list;
  const social = ctx.player.state?.social || {};
  return {
    s2r3v_id: toInt(core.serverId, 1),
    l2e3v: toInt(ctx.player.level, 1),
    t2i3tle_id: toInt(profile.titleId, 0),
    i2c3on_id: String(profile.iconId ?? "0"),
    f2r3ame_id: toInt(profile.frameId, 0),
    v2i3p: toInt(core.vipLev, 0),
    g2u3ild_name: String(social.guildName || core.guildName || ""),
    c2a3mp: Array.isArray(profile.camp) ? profile.camp.map((c) => ({ p2o3s: toInt(c.p2o3s, 0), h2e3ro_id: toInt(c.h2e3ro_id, 0) })) : [],
    r2e3name_num: toInt(core.renameCount, 0),
    m2e3rge_num: 0,
    h2e3ro_num: heroes.length,
    h2e3ro_total: heroes.length,
    f2i3gure_id: toInt(profile.figureId, 0),
    c2i3ty_id: 0,
    g2u3ard_id: 0,
    t2o3wer_id: 0,
    a2r3ena_rank: 0,
    a2r3ena_max_rank: 0,
  };
}

// 11713 改名
export function rename(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", n2a3me: "", m2e3rge_num: 0 };
  const { core } = r;
  const name = String(ctx.data.n2a3me ?? "").trim();
  if (!name) return { c2o3de: 0, m2s3g: "名字不能为空", n2a3me: "", m2e3rge_num: 0 };
  if (name.length > 16) return { c2o3de: 0, m2s3g: "名字过长", n2a3me: "", m2e3rge_num: 0 };
  ctx.player.name = name;
  core.renameCount = toInt(core.renameCount, 0) + 1;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "改名成功", n2a3me: name, m2e3rge_num: 0 };
}

// 11717 读取客户端设置
export function getSetting(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { s2e3tting: "{}" };
  if (r.changed) saveIf(ctx, r.changed);
  return { s2e3tting: String(r.core.profile.settings ?? "{}") };
}

// 11718 保存客户端设置
export function saveSetting(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色" };
  const setting = String(ctx.data.s2e3tting ?? "");
  if (setting.length > 8192) return { c2o3de: 0, m2s3g: "设置内容过长" };
  r.core.profile.settings = setting;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11705 形象列表
export function figureList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const p = r.core.profile;
  const ids = new Set((p.ownedFigures || []).map((x) => toInt(x, 0)));
  ids.add(toInt(p.figureId, 0));
  return {
    f2i3gure_id: toInt(p.figureId, 0),
    f2i3gures: [...ids].map((id) => ({ f2i3gure_id: id, c2o3nd_1: 1, c2o3nd_2: 1 })),
  };
}

function parseNonNegInt(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 0 ? raw : null;
  if (typeof raw === "bigint") return raw >= 0n ? Number(raw) : null;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

// 11706 切换形象
export function setFigure(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", f2i3gure_id: 0 };
  const id = parseNonNegInt(ctx.data.f2i3gure_id);
  if (id === null || id <= 0) return { c2o3de: 0, m2s3g: "形象不存在", f2i3gure_id: 0 };
  r.core.profile.figureId = id;
  const set = new Set((r.core.profile.ownedFigures || []).map((x) => toInt(x, 0)));
  if (!set.has(id)) r.core.profile.ownedFigures = [...set, id];
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", f2i3gure_id: id };
}

// 11707 头像列表
export function iconList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const p = r.core.profile;
  const ids = new Set((p.ownedIcons || []).map((x) => String(x)));
  ids.add(String(p.iconId ?? "0"));
  return {
    i2c3on_id: String(p.iconId ?? "0"),
    i2c3ons: [...ids].map((id) => ({ i2c3on_id: id, c2o3nd_1: 1, c2o3nd_2: 1 })),
  };
}

// 11708 切换头像
export function setIcon(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2c3on_id: "0" };
  const raw = String(ctx.data.i2c3on_id ?? "").trim();
  if (!/^\d+$/.test(raw)) return { c2o3de: 0, m2s3g: "头像不存在", i2c3on_id: "0" };
  const id = raw;
  r.core.profile.iconId = id;
  const set = new Set((r.core.profile.ownedIcons || []).map((x) => String(x)));
  if (!set.has(id)) r.core.profile.ownedIcons = [...set, id];
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", i2c3on_id: id };
}

function ownedTimeList(profile, listKey, idKey, currentId) {
  const list = Array.isArray(profile[listKey]) ? profile[listKey] : [];
  const map = new Map();
  for (const row of list) map.set(toInt(row[idKey], 0), toInt(row.t2i3me, 0));
  map.set(toInt(currentId, 0), map.get(toInt(currentId, 0)) || 0);
  return [...map.entries()].map(([id, time]) => ({ [idKey]: id, t2i3me: time }));
}

// 11709 头像框列表
export function frameList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const p = r.core.profile;
  return {
    f2r3ame_id: toInt(p.frameId, 0),
    f2r3ame: ownedTimeList(p, "ownedFrames", "f2r3ame_id", p.frameId),
  };
}

// 11710 切换头像框
export function setFrame(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", f2r3ame_id: 0 };
  const id = parseNonNegInt(ctx.data.f2r3ame_id);
  if (id === null) return { c2o3de: 0, m2s3g: "头像框不存在", f2r3ame_id: 0 };
  r.core.profile.frameId = id;
  const list = Array.isArray(r.core.profile.ownedFrames) ? r.core.profile.ownedFrames : [];
  if (!list.some((x) => toInt(x.f2r3ame_id, 0) === id)) list.push({ f2r3ame_id: id, t2i3me: nowSec() });
  r.core.profile.ownedFrames = list;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", f2r3ame_id: id };
}

// 11711 称号列表
export function titleList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const p = r.core.profile;
  return {
    t2i3tle_id: toInt(p.titleId, 0),
    t2i3tle: ownedTimeList(p, "ownedTitles", "t2i3tle_id", p.titleId),
  };
}

// 11712 切换称号
export function setTitle(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", t2i3tle_id: 0 };
  const id = parseNonNegInt(ctx.data.t2i3tle_id);
  if (id === null) return { c2o3de: 0, m2s3g: "称号不存在", t2i3tle_id: 0 };
  r.core.profile.titleId = id;
  const list = Array.isArray(r.core.profile.ownedTitles) ? r.core.profile.ownedTitles : [];
  if (!list.some((x) => toInt(x.t2i3tle_id, 0) === id)) list.push({ t2i3tle_id: id, t2i3me: nowSec() });
  r.core.profile.ownedTitles = list;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", t2i3tle_id: id };
}

// 11703 气泡列表
export function bubbleList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const p = r.core.profile;
  return {
    b2u3bble_id: toInt(p.bubbleId, 0),
    b2u3bbles: ownedTimeList(p, "ownedBubbles", "b2u3bble_id", p.bubbleId),
  };
}

// 11704 切换气泡
export function setBubble(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", b2u3bble_id: 0 };
  const id = parseNonNegInt(ctx.data.b2u3bble_id);
  if (id === null) return { c2o3de: 0, m2s3g: "气泡不存在", b2u3bble_id: 0 };
  r.core.profile.bubbleId = id;
  const list = Array.isArray(r.core.profile.ownedBubbles) ? r.core.profile.ownedBubbles : [];
  if (!list.some((x) => toInt(x.b2u3bble_id, 0) === id)) list.push({ b2u3bble_id: id, t2i3me: nowSec() });
  r.core.profile.ownedBubbles = list;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", b2u3bble_id: id };
}

// 11721 展示设置列表
export function showSettings(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  const sets = r.core.profile.showSets || {};
  return {
    s2h3ow: Object.keys(sets)
      .map((k) => ({ t2y3pe: toInt(k, 0), l2i3st: (sets[k] || []).map((id) => ({ i2d: String(id) })) }))
      .filter((x) => x.l2i3st.length > 0),
  };
}

// 11722 切换展示设置
export function setShowSetting(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", t2y3pe: 0, i2d: 0 };
  const type = toInt(ctx.data.t2y3pe, 0);
  const id = toInt(ctx.data.i2d, 0);
  if (type <= 0 || id < 0) return { c2o3de: 0, m2s3g: "参数错误", t2y3pe: type, i2d: id };
  const sets = r.core.profile.showSets || (r.core.profile.showSets = {});
  const arr = Array.isArray(sets[type]) ? sets[type] : [];
  if (!arr.includes(id)) arr.push(id);
  sets[type] = arr;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", t2y3pe: type, i2d: id };
}

// 11701 / 11702 展示数据
function showList(ctx) {
  const r = needPlayer(ctx);
  if (!r) return null;
  if (r.changed) saveIf(ctx, r.changed);
  return {
    s2h3ows: (r.core.profile.shows || []).map((s) => ({
      k2e3y: toInt(s.k2e3y, 0),
      v2a3l: String(s.v2a3l ?? ""),
    })),
  };
}

// 11723 自定义头像 URL
export function setCustomAvatar(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色" };
  const url = String(ctx.data.u2r3l ?? "").trim();
  if (!url) return { c2o3de: 0, m2s3g: "头像地址为空" };
  if (url.length > 512) return { c2o3de: 0, m2s3g: "头像地址过长" };
  r.core.profile.avatarUrl = url;
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok" };
}

// 11119 保存红点（客户端跨天/红点同步用，只做幂等记录）
export function saveRed(ctx) {
  const r = needPlayer(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", v2a3l: 0 };
  const val = toInt(ctx.data.v2a3l, 0);
  const reds = r.core.reds || (r.core.reds = []);
  if (!reds.includes(val)) reds.push(val);
  saveIf(ctx, true);
  return { c2o3de: 1, m2s3g: "ok", v2a3l: val };
}

// 给 dispatch.register 使用的元数据表
export const PLAYER_HANDLERS = [
  { id: 11101, fn: playerInfo, status: "implemented", path: "systems/core/player.js", note: "玩家全量信息（真实 state.core）" },
  { id: 11112, fn: levelView, status: "implemented", path: "systems/core/player.js", note: "升级界面读取" },
  { id: 11116, fn: chargeTotal, status: "implemented", path: "systems/core/player.js", note: "历史充值总额（state.core.charge）" },
  { id: 10101, fn: worldStatus, status: "implemented", path: "systems/core/player.js", note: "主城世界等级/状态" },
  { id: 11713, fn: rename, status: "implemented", path: "systems/core/player.js", note: "改名，写 player.name 与改名次数" },
  { id: 11717, fn: getSetting, status: "implemented", path: "systems/core/player.js", note: "读客户端设置" },
  { id: 11718, fn: saveSetting, status: "implemented", path: "systems/core/player.js", note: "写客户端设置" },
  { id: 11705, fn: figureList, status: "implemented", path: "systems/core/player.js", note: "形象列表" },
  { id: 11706, fn: setFigure, status: "partial", path: "systems/core/player.js", note: "切换形象并持久化；不校验是否已拥有该形象" },
  { id: 11708, fn: setIcon, status: "partial", path: "systems/core/player.js", note: "切换头像并持久化；不校验头像来源/拥有" },
  { id: 11710, fn: setFrame, status: "partial", path: "systems/core/player.js", note: "切换头像框并持久化；不校验来源/拥有" },
  { id: 11712, fn: setTitle, status: "partial", path: "systems/core/player.js", note: "切换称号并持久化；不校验来源/拥有" },
  { id: 11704, fn: setBubble, status: "partial", path: "systems/core/player.js", note: "切换气泡并持久化；不校验来源/拥有" },
  { id: 11721, fn: showSettings, status: "implemented", path: "systems/core/player.js", note: "展示设置列表" },
  { id: 11722, fn: setShowSetting, status: "partial", path: "systems/core/player.js", note: "写入展示项；不校验该展示项是否已拥有" },
  { id: 11701, fn: showList, status: "implemented", path: "systems/core/player.js", note: "展示数据读取" },
  { id: 11702, fn: showList, status: "implemented", path: "systems/core/player.js", note: "展示数据读取" },
  { id: 11723, fn: setCustomAvatar, status: "implemented", path: "systems/core/player.js", note: "保存自定义头像 URL" },
];
