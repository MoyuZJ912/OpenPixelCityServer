// dmbl（战斗/布阵）团队数据：12016 是客户端进入主城后自动请求、并在打开各类战前布阵界面时请求的协议。
// - gameShow(99)：客户端登录时请求，必须保持 s2i3gn=99 跳过自动打开布阵视图。
// - 主城怪(54/55)、主线(1/1)、切磋(2/2)、竞技场(3/4)、地下城(5/3)、征战(26/15)、守卫战(34/18)：
//   返回真实我方队伍(p2o3s_list)与真实敌方预览(e2n3emy_hero_list / e2n3emy_fc / e2n3emy_name)。
import { ensureCore, toInt, fromInt64, readConfig } from "../core/state.js";
import { monsterFc, monsterRows } from "../core/monster.js";
import { buildEnemyUnitsFromFc, normalizeMonsterBaseId, getLineupSlots } from "../battle/engine.js";
import { i64 } from "../battle/common.js";

const PATH = "systems/social/index.js";
const GAME_SHOW = 99; // dmblconst: r.gameShow = 99
const ADM_MONS = 54;
const ADM_MONS_TEST = 55;
const BZ_MAIN = 1;
const BZ_FRIEND_PK = 2;
const BZ_ARENA = 3;
const SIGN_ARENA = 4;
const BZ_TOWER = 5;
const SIGN_TOWER = 3;
const BZ_GCLD = 26;
const SIGN_GCLD = 15;
const BZ_GUARD = 34;
const SIGN_GUARD = 18;
const BZ_GUARD_JZ_MIN = 8;  // bc1eBzTp.Guard3J2z1..6 (8..13)
const BZ_GUARD_JZ_MAX = 13;
const SIGN_GUARD_JZ = 5;    // bc1eBzSign.Guard3J2z
const BZ_REALM_TOWER_1 = 36; // bc1eBzTp.RealmTow3e2r1..2
const BZ_REALM_TOWER_2 = 37;
const SIGN_REALM_TOWER = 21; // bc1eBzSign.RealmTow3e2r
const SIGN_HERO_BAG = 100;    // bc1eBzSign.HrB3a2g
const SIGN_TAB_CHANGE = 101;  // bc1eBzSign.TabChan3g2e
const SIGN_CONQ = 109;        // bc1eBzSign.conq（冒险界面初始化队伍 -> saveTeam -> initMap）

function defaultFor(fields, overrides = {}) {
  const o = {};
  for (const f of fields || []) {
    if (Object.prototype.hasOwnProperty.call(overrides, f.name)) { o[f.name] = overrides[f.name]; continue; }
    if (f.type === "array") o[f.name] = [];
    else if (f.type === "string") o[f.name] = "";
    else if (f.type === "int64") o[f.name] = "0~0";
    else o[f.name] = 0;
  }
  return o;
}

function isAdmMons(value) {
  const n = Number(value);
  return n === ADM_MONS || n === ADM_MONS_TEST;
}

const EXTRA_ALLOWED_TYPES = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
  17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37,
  38, 39, 43, 44, 45, 46, 47, 48, 49, 50, 52, 54, 55, 56, 80, 81, 83, 85, 86, 87,
  91, 92, 93, 94, 95, 97, 98, 999,
]);

function isSupportedType(type) {
  return EXTRA_ALLOWED_TYPES.has(Number(type));
}

function isSupportedLineup(type, sign) {
  if (sign === GAME_SHOW) return false;
  if (isAdmMons(type) || isAdmMons(sign)) return true;
  if (isSupportedType(type)) return true;
  if (sign > 0 && EXTRA_ALLOWED_TYPES.has(sign)) return true;
  return false;
}

function parseParam(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function heroName(config, baseId, fallback = "") {
  const h2 = readConfig(config, "h4e5ro_cfg")?.["2"];
  const row = h2 && h2[String(toInt(baseId, 0))];
  return String(row?.n2a3me || fallback);
}

function toPreviewHero(unit, pos) {
  return {
    b2a3se_id: toInt(unit?.baseId ?? unit?.b2a3se_id, 202020),
    s2t3ar: Math.max(1, Math.min(255, toInt(unit?.star ?? unit?.s2t3ar, 1))),
    p2o3s: Math.max(1, Math.min(6, toInt(pos ?? unit?.stand, 1))),
    l2e3vel: Math.max(1, Math.min(32767, toInt(unit?.lev ?? unit?.l2e3vel, 1))),
    s2p3eed: Math.max(1, Math.min(32767, toInt(unit?.spd ?? unit?.s2p3eed, 20))),
    f2a3shion_id: Math.max(0, toInt(unit?.skinId ?? unit?.f2a3shion_id, 0)),
    a2n3ger: Math.max(0, Math.min(127, toInt(unit?.anger ?? unit?.a2n3ger, 0))),
    r2e3alm: Math.max(0, Math.min(255, toInt(unit?.realm ?? unit?.r2e3alm, 1))),
    e2x3tra_attr: [],
    h2n3_base_id: 0,
  };
}

function previewFromPlayer(player, config) {
  if (!player) return null;
  let core = null;
  try {
    const r = ensureCore(player, config);
    core = r && r.core ? r.core : null;
  } catch {
    core = null;
  }
  const list = Array.isArray(core?.heroes?.list) ? core.heroes.list.slice(0, 6) : [];
  if (!list.length) return null;
  const heroes = list.map((h, i) => toPreviewHero(h, i + 1));
  const totalFc = list.reduce((s, h) => s + Math.max(0, fromInt64(h?.f2c, 0)), 0) || Math.max(500, toInt(player.level, 1) * 500);
  return {
    name: String(player.name || ""),
    fc: totalFc,
    serverId: Math.max(1, toInt(core?.serverId, 1)),
    heroes,
  };
}

function previewFromFc(config, totalFc, opts = {}) {
  const safeFc = Math.max(100, Math.round(Number(totalFc) || 1000));
  const units = buildEnemyUnitsFromFc(safeFc, config, opts);
  const name = String(opts.name || (units[0] && heroName(config, units[0].baseId, units[0].name)) || "守军");
  return {
    name,
    fc: safeFc,
    serverId: Math.max(1, toInt(opts.serverId, 1)),
    heroes: units.map((u, i) => toPreviewHero(u, i + 1)),
  };
}

function resolveEnemyPreview(ctx, type, sign, rawParam) {
  const param = parseParam(rawParam);
  const config = ctx?.config;

  if (isAdmMons(type) || isAdmMons(sign)) {
    const id = toInt(param.id, 0);
    const row = monsterRows(config)[String(id)];
    const rawFc = row ? Math.max(100, monsterFc(row)) : 1000;
    const isGuideMon = id === 6 || id === 7;
    const enemyFc = isGuideMon
      ? Math.min(500, Math.max(150, Math.round(rawFc * 0.1)))
      : Math.max(300, Math.round(rawFc * 0.15));
    const baseId = row ? normalizeMonsterBaseId(config, toInt(row.mid, 0)) : 0;
    const name = id > 0 ? heroName(config, baseId, `魔兽${id}`) : "魔兽";
    return previewFromFc(config, enemyFc, { monId: baseId || undefined, name });
  }

  if (type === BZ_MAIN && sign === BZ_MAIN) {
    const guardId = toInt(param.id, 0) || 101001;
    const row = readConfig(config, "m4a5in_guard_cfg")?.["3"]?.[String(guardId)];
    const enemyFc = Math.max(200, toInt(row?.f2c, Math.max(500, (guardId % 1000) * 300)));
    return previewFromFc(config, enemyFc, { name: String(row?.n2a3me || `关卡${guardId}`) });
  }

  if (type === BZ_FRIEND_PK && sign === BZ_FRIEND_PK) {
    const tarId = toInt(fromInt64(param.id, 0), 0);
    const target = tarId > 0 && ctx?.store?.getPlayer ? ctx.store.getPlayer(tarId) : null;
    const livePreview = previewFromPlayer(target, config);
    if (livePreview) return livePreview;
    const core = ctx?.player ? ensureCore(ctx.player, config)?.core : null;
    const fallbackFc = Math.max(500, fromInt64(core?.f2c, 1000) - 100);
    return previewFromFc(config, fallbackFc, { name: String(target?.name || "切磋木桩") });
  }

  if (type === BZ_ARENA && sign === SIGN_ARENA) {
    const idx = toInt(param.index, 0);
    const enemies = ctx?.player?.state?.battle?.arena?.enemies;
    const enemy = Array.isArray(enemies) ? (enemies.find((e) => toInt(e?.i2n3dex, -1) === idx) || enemies[idx] || enemies[0]) : null;
    if (enemy) {
      const pid = fromInt64(enemy.i2d, 0);
      const defPlayer = !enemy.i2s3_robot && pid > 0 && ctx?.store?.getPlayer ? ctx.store.getPlayer(pid) : null;
      const livePreview = previewFromPlayer(defPlayer, config);
      if (livePreview) return { ...livePreview, serverId: Math.max(1, toInt(enemy.s2e3rver_id, 1)) };
      const fc = Math.max(500, fromInt64(enemy.f2c, 0) || toInt(enemy.l2e3v, 1) * 900);
      return previewFromFc(config, fc, { name: String(enemy.n2a3me || "竞技场对手"), serverId: Math.max(1, toInt(enemy.s2e3rver_id, 1)) });
    }
    return previewFromFc(config, 1000, { name: "竞技场对手" });
  }

  if (type === BZ_TOWER && sign === SIGN_TOWER) {
    const guardId = toInt(param.guard, 0);
    const row = readConfig(config, "d4a5ily_dungeon_cfg")?.["2"]?.[String(guardId)];
    const fc = Math.max(100, toInt(row?.n2e3w_fc ?? row?.f2c, 1000));
    return previewFromFc(config, fc, { name: String(row?.n2a3me || `地下城守军${guardId || ""}`) });
  }

  if (type === BZ_GCLD && sign === SIGN_GCLD) {
    const guardId = toInt(param.guard, 0);
    const row = readConfig(config, "t4e5am_tower_cfg")?.["2"]?.[String(guardId)];
    const fc = Math.max(100, toInt(row?.f2c, 1000));
    return previewFromFc(config, fc, { name: String(row?.n2a3me || `征战守军${guardId || ""}`) });
  }

  if ((type === BZ_GUARD && sign === SIGN_GUARD) || (type >= BZ_GUARD_JZ_MIN && type <= BZ_GUARD_JZ_MAX && sign === SIGN_GUARD_JZ)) {
    const exp = ctx?.player?.state?.battle?.expedition;
    const guard = Math.max(1, toInt(param.guard ?? exp?.guard, 1));
    const wave = Math.max(1, toInt(exp?.wave, 1));
    const s2 = readConfig(config, "g4u5ard_jz_cfg")?.["2"];
    let row = null;
    if (s2 && typeof s2 === "object") {
      for (const r of Object.values(s2)) {
        if (r && toInt(r.g2u3ard_id, 0) === guard && toInt(r.w2a3ve, 0) === wave) { row = r; break; }
      }
    }
    const fc = Math.max(100, toInt(row?.f2c, guard * wave * 500));
    const monId = row ? normalizeMonsterBaseId(config, toInt(row.m2o3n_id, 0), 0) : 0;
    return previewFromFc(config, fc, { monId: monId || undefined, name: `守卫波次${guard}-${wave}` });
  }

  if ((type === BZ_REALM_TOWER_1 || type === BZ_REALM_TOWER_2) && sign === SIGN_REALM_TOWER) {
    const dunId = toInt(param.id, 0) || 101;
    const guardId = toInt(param.guard, 0) || (dunId * 10000 + 1);
    const row = readConfig(config, "r4e5alm_tower_cfg")?.["2"]?.[String(dunId)]?.[String(guardId)];
    const fc = Math.max(100, toInt(row?.f2c, 1000));
    const monId = row ? normalizeMonsterBaseId(config, toInt(row.m2o3del_id, 0), 0) : 0;
    return previewFromFc(config, fc, { monId: monId || undefined, name: String(row?.n2a3me || `深境试炼${guardId}`) });
  }

  return null;
}

/** 战前布阵的我方队伍：优先读取 12015 保存的阵容，否则回落到角色前 6 名英雄。 */
function playerTeam(ctx, lineupType) {
  if (!ctx || !ctx.player) return [];
  const owner = ctx.player && ctx.player.id !== undefined ? ctx.player.id : 0;
  return getLineupSlots(ctx.player, ctx.config, lineupType).map((slot) => ({
    p2o3s: slot.p2o3s,
    i2d: slot.i2d,
    p2l3ayer_id: owner,
    h2n3_base_id: slot.h2n3_id || 0,
  }));
}

/** 持久化 12015 提交的阵容（校验英雄归属、位置与去重；竞技场 3/4 镜像同步）。 */
function saveLineup(ctx, type, posList) {
  if (!ctx || !ctx.player || !Array.isArray(posList) || posList.length === 0) return false;
  const t = toInt(type, 0);
  if (t <= 0) return false;
  let core = null;
  try {
    const r = ensureCore(ctx.player, ctx.config);
    core = r && r.core ? r.core : null;
  } catch {
    core = null;
  }
  const owned = new Set(
    (Array.isArray(core?.heroes?.list) ? core.heroes.list : [])
      .map((h) => toInt(h && h.i2d, 0))
      .filter((id) => id > 0),
  );
  const cleaned = [];
  const seenHero = new Set();
  const seenPos = new Set();
  for (const row of posList) {
    const heroId = toInt(row && row.i2d, 0);
    const pos = Math.max(1, Math.min(6, toInt(row && row.p2o3s, 0) || (cleaned.length + 1)));
    if (heroId <= 0 || !owned.has(heroId) || seenHero.has(heroId) || seenPos.has(pos)) continue;
    seenHero.add(heroId);
    seenPos.add(pos);
    cleaned.push({ p2o3s: pos, i2d: heroId, h2n3_id: toInt(row && row.h2n3_id, 0) });
    if (cleaned.length >= 6) break;
  }
  if (!cleaned.length) return false;
  cleaned.sort((a, b) => a.p2o3s - b.p2o3s);
  if (!ctx.player.state || typeof ctx.player.state !== "object") ctx.player.state = {};
  if (!ctx.player.state.battle || typeof ctx.player.state.battle !== "object") ctx.player.state.battle = {};
  if (!ctx.player.state.battle.lineups || typeof ctx.player.state.battle.lineups !== "object") {
    ctx.player.state.battle.lineups = {};
  }
  ctx.player.state.battle.lineups[String(t)] = cleaned;
  // 客户端 bc1p12015r 镜像同步竞技场进攻/防守队伍（3 <-> 4）
  if (t === 3) ctx.player.state.battle.lineups["4"] = cleaned.map((x) => ({ ...x }));
  else if (t === 4) ctx.player.state.battle.lineups["3"] = cleaned.map((x) => ({ ...x }));
  return true;
}

export function registerDmbl(dispatch, deps) {
  const protocol = deps && deps.protocol;
  if (!protocol || !protocol.s1toc2) return;

  dispatch.register(12016, (ctx) => {
    const fields = ctx.proto.s1toc2.get(12016) || [];
    const listField = fields.find((f) => f.name === "l2i3st");
    const itemFields = (listField && listField.fields) || [];
    const req = Array.isArray(ctx.data.t2y3pe_list) ? ctx.data.t2y3pe_list : [];
    const list = req.map((t) => {
      const type = Number(t.t2y3pe) || 0;
      const sign = Number(t.s2i3gn) || 0;
      if (isSupportedLineup(type, sign)) {
        const team = playerTeam(ctx, type || sign);
        const enemy = resolveEnemyPreview(ctx, type, sign, t.p2a3ram);
        return defaultFor(itemFields, {
          t2y3pe: type || sign,
          s2i3gn: sign || type,
          s2c3ene_id: 0,
          p2o3s_list: team,
          e2n3emy_server_id: enemy ? enemy.serverId : 0,
          e2n3emy_fc: i64(enemy ? enemy.fc : 0),
          e2n3emy_name: enemy ? enemy.name : "",
          e2n3emy_hero_list: enemy ? enemy.heroes : [],
          r2e3nt_list: [],
          h2p3_list: [],
          e2n3emy_show: [],
          empty: 0,
        });
      }
      // gameShow(99) 保持 s2i3gn=99 不弹布阵框，但仍回填已保存阵容，防止登录清空防守阵缓存
      const savedTeam = type > 0 ? playerTeam(ctx, type) : [];
      return defaultFor(itemFields, {
        t2y3pe: type,
        s2i3gn: GAME_SHOW,
        s2c3ene_id: 0,
        p2o3s_list: savedTeam,
        e2n3emy_hero_list: [],
        r2e3nt_list: [],
        h2p3_list: [],
        e2n3emy_show: [],
        e2n3emy_name: "",
        empty: 0,
      });
    });
    return { l2i3st: list };
  }, {
    status: "implemented",
    path: PATH,
    note: "12016 团队/战斗数据：普通模式保留 gameShow(99)；主城怪 54/55、主线 1/1、切磋 2/2、竞技场 3/4、地下城 5/3、征战 26/15、守卫战 34/18 返回真实我方与敌方阵容预览",
  });

  // 12015 发起战斗/布阵确认
  dispatch.register(12015, (ctx) => {
    const fields = ctx.proto.s1toc2.get(12015) || [];
    const listField = fields.find((f) => f.name === "l2i3st");
    const itemFields = (listField && listField.fields) || [];
    const req = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
    const ok = req.some((t) => isSupportedLineup(Number(t.t2y3pe) || 0, Number(t.s2i3gn) || 0));
    let saved = false;
    for (const t of req) {
      const type = Number(t.t2y3pe) || 0;
      const sign = Number(t.s2i3gn) || 0;
      if (isSupportedLineup(type, sign) && saveLineup(ctx, type || sign, t.p2o3s_list)) {
        saved = true;
      }
    }
    if (saved && ctx?.store?.savePlayer && ctx?.player) {
      try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
    }
    const list = req.map((t) => defaultFor(itemFields, {
      t2y3pe: Number(t.t2y3pe) || 0,
      s2i3gn: Number(t.s2i3gn) || 0,
      p2a3ram: String(t.p2a3ram ?? ""),
    }));
    return {
      c2o3de: ok ? 1 : 0,
      m2s3g: ok ? "ok" : "本地私服：该战斗模式尚未开放",
      l2i3st: list,
    };
  }, {
    status: "implemented",
    path: PATH,
    note: "12015 发起战斗：放行主城怪 54/55、主线 1/1、切磋 2/2、竞技场 3/4、地下城 5/3、征战 26/15、守卫战 34/18 并回显队伍/参数",
  });
}

export default { register: registerDmbl };
