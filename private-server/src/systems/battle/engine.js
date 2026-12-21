// 共享回合制战斗模拟引擎（供 dungeon / stage / arena / expedition / mainline / friendlyPk / dtls / wjmj 共用）。
// 全部数值来自真实英雄属性、h4e5ro_cfg["2"]（n2o3rmal_skill / a2n3ger_skill）、b4a5ttle_skill_cfg["1"] 与关卡/对手 f2c；
// 输出严格对齐 xkpro 的 o2b3jects / p2_3stat / r2o3und_end / r2o3und_max / r2e3sult 结构，
// 并生成可由 30003 / 30020 读取的完整回合命令帧（a2t3trs / b2u3ffs / b2e3at_orders / l2o3ok_plays）。
import { ensureCore, toInt, heroPower, readConfig, fromInt64 } from "../core/state.js";
import { i64 } from "./common.js";

const DEFAULT_MAX_ROUNDS = 15;
const DEFAULT_HERO_POOL = [202020, 102010, 101010, 203010, 301010, 302010];
const DEFAULT_NORMAL_SKILL = 2020201; // 兜底普攻（避免 999999 主角等无技能条目导致 zhsgd.calPreCut(undefined) 崩溃）

// 战斗 Buff 标识（写入 b2u3ffs.b2u3ffid，对齐真实 b4a5ttle_buff_cfg["1"]）
const BUFF_IDS = Object.freeze({
  DMG_BOOST: 1001,  // 增伤 c2l3ieff=2, i2c3on=511
  DMG_REDUCE: 2001, // 伤害减免 c2l3ieff=2, i2c3on=610
  SHIELD: 3001,     // 护盾 c2l3ieff=4, i2c3on=4
  STUN: 4001,       // 眩晕 c2l3ieff=7, i2c3on=7
  DEF_DOWN: 6001,   // 破甲 c2l3ieff=13, i2c3on=603
});

const DEFAULT_BATTLE_MAP_ID = 101; // remote/xkedit/map/warmp1012

/**
 * 将配置中的怪物/模型 ID 归一化为真实 h4e5ro_cfg["2"] base_id。
 * architecture2_cfg[6][id].mid（如 900020001）为 9 位 m4o5del_cfg ID，
 * 其前 6 位（Math.floor(mid / 1000) = 900020）才是 h4e5ro_cfg["2"] / h4e5ro_cfg["11"] 键。
 */
export function normalizeMonsterBaseId(config, rawId, fallback = DEFAULT_HERO_POOL[0]) {
  const n = toInt(rawId, 0);
  if (n > 0) {
    const tbl = readConfig(config, "h4e5ro_cfg");
    const h2 = tbl && tbl["2"];
    if (h2 && h2[String(n)]) return n;
    if (n >= 100000000) {
      const derived = Math.floor(n / 1000);
      if (h2 && h2[String(derived)]) return derived;
    }
  }
  return toInt(fallback, DEFAULT_HERO_POOL[0]);
}

function heroDef(config, baseId) {
  const tbl = readConfig(config, "h4e5ro_cfg");
  return (tbl && tbl["2"] && tbl["2"][String(toInt(baseId, 0))]) || {};
}

function skillDef(config, skillId) {
  if (!skillId) return null;
  const tbl = readConfig(config, "b4a5ttle_skill_cfg");
  const s1 = tbl && tbl["1"];
  if (!s1) return null;
  return s1[String(toInt(skillId, 0))] || null;
}

function stripRichText(text) {
  return String(text || "").replace(/<[^>]+>/g, "");
}

function parseSkillMeta(config, skillId, career) {
  const row = skillDef(config, skillId);
  const desc = stripRichText(row?.d2e3sc);
  const hasDamage = /伤害/.test(desc) || desc.length === 0;
  const hasHeal = /治疗|恢复.*生命|回复.*生命/.test(desc);
  const isPureHeal = hasHeal && !hasDamage;
  const isLifeStealHeal = hasHeal && hasDamage;
  const isAoe = /全体/.test(desc);
  const isRow = /前排|后排|纵排/.test(desc);
  const hasShield = /护盾/.test(desc);
  const hasDmgReduce = /伤害减免|免伤/.test(desc);
  const hasDmgBoost = /增伤|伤害加成/.test(desc);
  const hasDefDown = /防御降低/.test(desc);
  const hasControl = /眩晕|冰冻|魅惑/.test(desc);
  const pctMatch = desc.match(/(\d+)%[^\d]*(?:物理|魔法)?伤害/);
  const dmgMult = pctMatch ? Math.max(0.6, Math.min(3.6, Number(pctMatch[1]) / 100)) : null;
  const healPctMatch = desc.match(/(?:造成伤害的?|攻击力的?)(\d+)%/);
  const healRatio = healPctMatch ? Math.max(0.15, Math.min(1.5, Number(healPctMatch[1]) / 100)) : 0.45;
  const skillType = toInt(row?.t2y3pe, 0);
  return {
    skillId: toInt(skillId, 0),
    type: skillType,
    desc,
    career: toInt(career, 1),
    isHealerSkill: hasHeal,
    isPureHeal,
    isLifeStealHeal,
    isAoe,
    isRow,
    hasShield,
    hasDmgReduce,
    hasDmgBoost,
    hasDefDown,
    hasControl,
    dmgMult,
    healRatio,
  };
}

function hashSeed(seed) {
  let x = (Number(seed) || 1) >>> 0;
  if (x === 0) x = 2463534242;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function attrMapOfHero(hero, config) {
  const map = new Map();
  for (const a of Array.isArray(hero?.a2t3tr_list) ? hero.a2t3tr_list : []) {
    const k = toInt(a?.k2e3y ?? a?.k, 0);
    const v = toInt(a?.v2a3lue ?? a?.v, 0);
    if (k > 0 && v > 0) map.set(k, v);
  }
  if (map.size === 0) {
    const def = heroDef(config, hero?.b2a3se_id ?? hero?.base_id);
    if (def.a2t3tr && typeof def.a2t3tr === "object") {
      for (const [k, v] of Object.entries(def.a2t3tr)) {
        const ki = toInt(k, 0);
        const vi = toInt(v, 0);
        if (ki > 0 && vi > 0) map.set(ki, vi);
      }
    }
  }
  return map;
}

function heroFc(hero, config) {
  const raw = fromInt64(hero?.f2c, 0);
  if (raw > 0) return raw;
  return Math.max(100, heroPower(hero || {}, config));
}

function buildCombatUnitFromHero(hero, group, stand, config, atkBonusPct = 0) {
  const baseId = toInt(hero?.b2a3se_id ?? hero?.base_id, 202020);
  const def = heroDef(config, baseId);
  const level = Math.max(1, toInt(hero?.l2e3vel ?? hero?.l2e3v, 1));
  const star = Math.max(1, toInt(hero?.s2t3ar, 1));
  const fc = heroFc(hero, config);
  const attrs = attrMapOfHero(hero, config);
  // key 2=HP, 3=ATK, 4=DEF, 5=SPD（与 core/state.js 初始属性一致）
  const baseHp = attrs.get(2) || Math.max(500, Math.round(fc * 0.85));
  const baseAtk = attrs.get(3) || Math.max(80, Math.round(fc * 0.14));
  const baseDef = attrs.get(4) || Math.max(20, Math.round(fc * 0.04));
  const baseSpd = attrs.get(5) || (20 + Math.min(200, level * 2 + star * 5));
  // 按 f2c 比例对低等级占位属性做一致缩放，确保养成/装备/星级战力真实生效
  const attrScale = fc > 0 ? Math.max(1, fc / Math.max(1, baseHp + baseAtk * 4)) : 1;
  const maxHp = Math.max(200, Math.round(baseHp * attrScale));
  const atk = Math.max(20, Math.round(baseAtk * attrScale * (1 + atkBonusPct / 100)));
  const defense = Math.max(5, Math.round(baseDef * attrScale));
  const spd = Math.max(1, Math.round(baseSpd));
  const career = toInt(hero?.c2a3reer ?? def.c2a3reer, 1);
  // h4e5ro_cfg["2"] 官方字段为 n2o3rmal_skill 与 a2n3ger_skill
  const normalSkill = toInt(def.n2o3rmal_skill, 0) || DEFAULT_NORMAL_SKILL;
  const ultSkill = toInt(def.a2n3ger_skill ?? def.u2l3t_skill ?? def.s2k3ill_id, 0) || normalSkill;
  const ultMeta = parseSkillMeta(config, ultSkill, career);

  return {
    id: Math.max(1, toInt(hero?.i2d ?? stand, stand)),
    baseId,
    name: String(hero?.n2a3me || def.n2a3me || ""),
    stage: toInt(hero?.s2t3age, 0),
    lev: level,
    star,
    stand,
    group,
    job: career,
    realm: toInt(hero?.r2e3alm ?? def.r2e3alm, 1),
    skinId: toInt(hero?.f2a3shion_id, 0),
    boss: 0,
    mtype: 0,
    hp: maxHp,
    maxHp,
    shield: 0,
    atk,
    def: defense,
    spd,
    anger: 0,
    normalSkill,
    ultSkill,
    isHealer: career === 4 && ultMeta.isHealerSkill,
    fc,
    dmgDealt: 0,
    dmgTaken: 0,
    healDone: 0,
    dead: false,
    buffs: [],
  };
}

export function buildEnemyUnitsFromFc(totalFc, config, opts = {}) {
  const safeFc = Math.max(100, Math.round(Number(totalFc) || 1000));
  const count = Math.max(1, Math.min(6, toInt(opts.count, safeFc >= 10000 ? 5 : safeFc >= 3000 ? 3 : 2)));
  const monBase = toInt(opts.monId, 0);
  const unitFc = Math.max(50, Math.round(safeFc / count));
  const units = [];
  for (let i = 0; i < count; i++) {
    const fallbackBase = DEFAULT_HERO_POOL[i % DEFAULT_HERO_POOL.length];
    const baseId = monBase > 0 ? normalizeMonsterBaseId(config, monBase, fallbackBase) : fallbackBase;
    const def = heroDef(config, baseId);
    const estLevel = Math.max(1, Math.min(300, Math.round(Math.sqrt(unitFc / 40))));
    const maxHp = Math.max(150, Math.round(unitFc * 0.85));
    const atk = Math.max(18, Math.round(unitFc * 0.14));
    const defense = Math.max(5, Math.round(unitFc * 0.04));
    const spd = 18 + Math.min(180, estLevel * 2 + (count - i) * 3);
    const career = toInt(def.c2a3reer, (i % 4) + 1);
    const normalSkill = toInt(def.n2o3rmal_skill, 0) || DEFAULT_NORMAL_SKILL;
    const ultSkill = toInt(def.a2n3ger_skill ?? def.u2l3t_skill ?? normalSkill, 0) || normalSkill;
    const ultMeta = parseSkillMeta(config, ultSkill, career);
    units.push({
      id: 9001 + i,
      baseId,
      name: String(opts.name || def.n2a3me || `守军${i + 1}`),
      stage: Math.floor(estLevel / 30),
      lev: estLevel,
      star: Math.max(1, Math.min(5, Math.ceil(estLevel / 40))),
      stand: i + 1,
      group: 2,
      job: career,
      realm: toInt(def.r2e3alm, 1),
      skinId: 0,
      boss: i === 0 && opts.isBoss ? 1 : 0,
      mtype: monBase > 0 ? 1 : 0,
      hp: maxHp,
      maxHp,
      shield: 0,
      atk,
      def: defense,
      spd,
      anger: 0,
      normalSkill,
      ultSkill,
      isHealer: career === 4 && ultMeta.isHealerSkill,
      fc: unitFc,
      dmgDealt: 0,
      dmgTaken: 0,
      healDone: 0,
      dead: false,
      buffs: [],
    });
  }
  return units;
}

function ensureUniqueUnitIds(atkUnits, defUnits) {
  const used = new Set();
  for (let i = 0; i < atkUnits.length; i++) {
    const u = atkUnits[i];
    if (!u.id || used.has(u.id)) u.id = 1001 + i;
    used.add(u.id);
  }
  for (let i = 0; i < defUnits.length; i++) {
    const u = defUnits[i];
    if (!u.id || used.has(u.id)) u.id = 200001 + i;
    used.add(u.id);
  }
}

function toReplayUnit(u) {
  return {
    i2d: u.id,
    b2a3seid: u.baseId,
    n2a3me: u.name,
    s2t3age: u.stage,
    l2e3v: u.lev,
    s2t3ar: u.star,
    s2t3and: u.stand,
    a2n3ger: Math.max(0, Math.min(255, Math.round(u.anger))),
    h2p: i64(u.maxHp),
    m2a3php: i64(u.maxHp),
    j2o3b: u.job,
    s2k3inid: u.skinId,
    b2u3ff_list: [],
    b2o3ss: u.boss,
    m2t3ype: 1, // zhsgd.initSizeHeros: 1=战斗单位（0 会被忽略，2 为神兽/主神）
    s2h3ow_type: 0,
    e2x3tra_attr: [],
    l2o3ver_units: [],
  };
}

function toStatEntry(u) {
  return {
    i2d: u.id,
    g2r3oup: u.group,
    t2y3pe: u.mtype ? 2 : 1,
    b2a3se_id: u.baseId,
    n2a3me: u.name,
    s2t3age: u.stage,
    l2e3v: u.lev,
    s2t3ar: u.star,
    i2s3_die: u.dead ? 1 : 0,
    s2t3at: [
      { k: 1, v: i64(u.dmgDealt) },
      { k: 2, v: i64(u.dmgTaken) },
      { k: 3, v: i64(u.healDone) },
    ],
    r2e3alm: u.realm,
    j2x3_list: [],
    g2e3ar_list: [],
  };
}

export function getLineupSlots(player, config, lineupType = 0) {
  const coreR = ensureCore(player, config);
  const list = Array.isArray(coreR?.core?.heroes?.list) ? coreR.core.heroes.list : [];
  const byId = new Map();
  for (const h of list) {
    const id = toInt(h && h.i2d, 0);
    if (id > 0) byId.set(id, h);
  }
  const t = toInt(lineupType, 0);
  const saved = t > 0 ? player?.state?.battle?.lineups?.[String(t)] : null;
  if (Array.isArray(saved) && saved.length > 0) {
    const out = [];
    const seen = new Set();
    for (const slot of saved) {
      const id = toInt(slot && slot.i2d, 0);
      const pos = Math.max(1, Math.min(6, toInt(slot && slot.p2o3s, 0) || (out.length + 1)));
      if (id <= 0 || seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      out.push({ p2o3s: pos, i2d: id, h2n3_id: toInt(slot && slot.h2n3_id, 0) });
      if (out.length >= 6) break;
    }
    if (out.length > 0) {
      out.sort((a, b) => a.p2o3s - b.p2o3s);
      return out;
    }
  }
  const out = [];
  for (let i = 0; i < list.length && i < 6; i++) {
    const id = toInt(list[i] && list[i].i2d, 0);
    if (id > 0) out.push({ p2o3s: i + 1, i2d: id, h2n3_id: 0 });
  }
  return out;
}

export function resolveLineupEntries(player, config, lineupType = 0) {
  const coreR = ensureCore(player, config);
  const list = Array.isArray(coreR?.core?.heroes?.list) ? coreR.core.heroes.list : [];
  const byId = new Map();
  for (const h of list) {
    const id = toInt(h && h.i2d, 0);
    if (id > 0) byId.set(id, h);
  }
  return getLineupSlots(player, config, lineupType)
    .map((slot) => ({ stand: slot.p2o3s, hero: byId.get(slot.i2d) }))
    .filter((entry) => entry.hero);
}

function getPlayerHeroes(player, config, lineupType = 0) {
  return resolveLineupEntries(player, config, lineupType).map((entry) => entry.hero);
}

function pickTargets(enemies, skillMeta, rand) {
  if (enemies.length === 0) return [];
  if (skillMeta.isAoe) return enemies.slice();
  if (skillMeta.isRow) return enemies.slice(0, Math.min(2, enemies.length));
  return [enemies[Math.floor(rand() * Math.min(2, enemies.length))]];
}

function hasBuff(unit, buffId) {
  return unit.buffs.some((b) => b.buffId === buffId && b.turns > 0);
}

/**
 * 执行一次确定的多回合战斗模拟。
 * @param {object} opts
 * @param {object} opts.player       攻击方玩家
 * @param {object} opts.config       配置表加载器
 * @param {object[]} [opts.atkHeroes] 攻击方英雄列表（默认取 player 前 6 个）
 * @param {number} [opts.atkBonusPct] 攻击方额外攻击加成百分比（如守卫战 buff）
 * @param {object} [opts.defPlayer]  防守方玩家（PvP）
 * @param {object[]} [opts.defHeroes] 防守方英雄列表
 * @param {number} [opts.enemyFc]    防守方总战力（PvE / 机器人）
 * @param {number} [opts.monId]      怪物模型/base id
 * @param {string} [opts.enemyName]  防守方名称
 * @param {boolean} [opts.isBoss]    是否 Boss 战
 * @param {number} [opts.maxRounds]  最大回合数（默认 15）
 * @param {number} [opts.seed]       确定性随机种子
 * @param {number} [opts.playId]     回放 ID
 * @param {number} [opts.battleType] 战斗类型
 */
export function simulateBattle(opts) {
  const { player, config } = opts;
  const maxRounds = Math.max(1, Math.min(30, toInt(opts.maxRounds, DEFAULT_MAX_ROUNDS)));
  const atkBonusPct = Number(opts.atkBonusPct || 0);
  const atkEntries = Array.isArray(opts.atkHeroes) && opts.atkHeroes.length
    ? opts.atkHeroes.slice(0, 6).map((hero, i) => ({ stand: i + 1, hero }))
    : resolveLineupEntries(player, config, opts.lineupType);
  const atkUnits = atkEntries.length
    ? atkEntries.map((entry) => buildCombatUnitFromHero(entry.hero, 1, entry.stand, config, atkBonusPct))
    : buildEnemyUnitsFromFc(Math.max(500, toInt(player?.level, 1) * 500), config, { count: 1, name: player?.name || "魔王" }).map((u, i) => ({ ...u, id: i + 1, group: 1, mtype: 0 }));

  const rawAtkFc = atkUnits.reduce((s, u) => s + u.fc, 0);
  const targetAtkFc = Number(opts.atkFc || 0);
  if (targetAtkFc > rawAtkFc && rawAtkFc > 0) {
    const ratio = targetAtkFc / rawAtkFc;
    for (const u of atkUnits) {
      u.fc = Math.round(u.fc * ratio);
      u.maxHp = Math.max(200, Math.round(u.maxHp * ratio));
      u.hp = u.maxHp;
      u.atk = Math.max(20, Math.round(u.atk * ratio));
      u.def = Math.max(5, Math.round(u.def * ratio));
    }
  }

  let defUnits;
  if (Array.isArray(opts.defHeroes) && opts.defHeroes.length) {
    defUnits = opts.defHeroes.slice(0, 6).map((h, i) => buildCombatUnitFromHero(h, 2, i + 1, config, 0));
  } else if (opts.defPlayer) {
    const defList = resolveLineupEntries(opts.defPlayer, config, opts.defLineupType || (opts.battleType === 3 ? 4 : 0));
    defUnits = defList.length
      ? defList.map((e, i) => buildCombatUnitFromHero(e.hero, 2, e.stand || (i + 1), config, 0))
      : buildEnemyUnitsFromFc(Math.max(500, toInt(opts.defPlayer.level, 1) * 500), config, { count: 1, name: opts.defPlayer.name });
  } else {
    defUnits = buildEnemyUnitsFromFc(opts.enemyFc ?? 1000, config, {
      monId: opts.monId,
      name: opts.enemyName,
      isBoss: opts.isBoss,
    });
  }

  ensureUniqueUnitIds(atkUnits, defUnits);

  const rand = hashSeed(opts.seed ?? (toInt(player?.id, 1) * 100003 + toInt(opts.playId, 1)));
  const rounds = [];
  const r2o3unds = [];
  let roundEnd = 1;
  let nextOrder = 1;
  let nextBuffOnlyId = 1;

  for (let round = 1; round <= maxRounds; round++) {
    roundEnd = round;
    const order = [...atkUnits, ...defUnits]
      .filter((u) => !u.dead)
      .sort((a, b) => b.spd - a.spd || a.group - b.group || a.stand - b.stand);
    const actions = [];
    const a2c3ts = [];

    for (const actor of order) {
      if (actor.dead) continue;
      const allies = actor.group === 1 ? atkUnits : defUnits;
      const enemies = (actor.group === 1 ? defUnits : atkUnits).filter((u) => !u.dead);
      if (enemies.length === 0) break;

      const expiredBuffs = [];
      for (const b of actor.buffs) {
        b.turns -= 1;
        if (b.turns <= 0) expiredBuffs.push(b);
      }
      if (expiredBuffs.length > 0) {
        actor.buffs = actor.buffs.filter((b) => b.turns > 0);
      }
      const hadStun = expiredBuffs.some((b) => b.buffId === BUFF_IDS.STUN);

      const castUlt = !hadStun && actor.anger >= 100;
      const skillId = castUlt ? actor.ultSkill : actor.normalSkill;
      const skillMeta = parseSkillMeta(config, skillId, actor.job);
      const angerBefore = actor.anger;
      if (castUlt) actor.anger = 0;
      else actor.anger = Math.min(100, actor.anger + 50);
      const angerDelta = actor.anger - angerBefore;

      const a2t3trs = [];
      const b2u3ffs = [];
      const beatTargetIds = [];
      let subOrder = 2; // s2u3border=1 绑定技能释放帧(preCut)，>1 为技能后独立属性事件(attrsEvt)

      for (const eb of expiredBuffs) {
        let buffAttrs = [{ k2e3y: 12, v2a3l: i64(actor.hp) }];
        if (eb.buffId === BUFF_IDS.SHIELD && eb.shieldAmt > 0) {
          actor.shield = Math.max(0, actor.shield - eb.shieldAmt);
          eb.shieldAmt = 0;
          buffAttrs = [{ k2e3y: 61, v2a3l: i64(actor.shield) }, { k2e3y: 12, v2a3l: i64(actor.hp) }];
        }
        b2u3ffs.push({
          s2u3border: subOrder++,
          a2c3ttp: 0, // zhsgd.buffEvt: 0=移除 buff，1=添加 buff，3=触发
          o2n3lyid: eb.onlyId,
          b2u3ffid: i64(eb.buffId),
          a2t3kid: actor.id,
          t2a3gid: actor.id,
          t2a3rattrs: buffAttrs,
        });
      }

      if (hadStun) {
        if (angerDelta !== 0) {
          a2t3trs.push({
            s2u3border: subOrder++,
            t2a3gid: actor.id,
            t2a3rattrs: [{ k2e3y: 4, v2a3l: i64(angerDelta) }],
          });
        }
        const actOrder = nextOrder++;
        a2c3ts.push({
          o2r3der: actOrder,
          s2k3iid: i64(0),
          t2y3pe: 0,
          u2n3ittp: 1,
          a2t3kid: actor.id,
          s2k3iorder: 0,
          a2t3trs,
          b2u3ffs,
          s2u3mmon_plays: [],
          s2t3ory_plays: [],
          b2e3at_orders: [],
          l2o3ok_plays: [],
        });
        continue;
      }

      if (angerDelta !== 0) {
        a2t3trs.push({
          s2u3border: subOrder,
          t2a3gid: actor.id,
          t2a3rattrs: [{ k2e3y: 4, v2a3l: i64(angerDelta) }],
        });
        subOrder++;
      }

      // 纯治疗型技能：为血量比例最低的存活友军回血
      if (skillMeta.isPureHeal) {
        const wounded = allies
          .filter((u) => !u.dead)
          .sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp))[0];
        if (wounded) {
          const heal = Math.max(1, Math.round(actor.atk * Math.max(0.7, skillMeta.healRatio)));
          wounded.hp = Math.min(wounded.maxHp, wounded.hp + heal);
          actor.healDone += heal;
          a2t3trs.push({
            s2u3border: 1,
            t2a3gid: wounded.id,
            t2a3rattrs: [
              { k2e3y: 5, v2a3l: i64(heal) },        // zhsgd.attrsEvt: 5(>0)=治疗并飘绿字
            ],
          });
          a2t3trs.push({
            s2u3border: subOrder++,
            t2a3gid: wounded.id,
            t2a3rattrs: [
              { k2e3y: 12, v2a3l: i64(wounded.hp) }, // zhsgd.attrsEvt: 12=同步当前血量
            ],
          });
          beatTargetIds.push({ i2d: wounded.id });
          actions.push({
            actorId: actor.id,
            actorGroup: actor.group,
            targetId: wounded.id,
            targetGroup: wounded.group,
            skillId,
            damage: 0,
            heal,
            targetHp: wounded.hp,
            isCrit: false,
            isDead: false,
          });
        }
      } else {
        // 伤害技能（单体/纵排/全体，兼容伤害后治疗最低血量友军）
        const targets = pickTargets(enemies, castUlt ? skillMeta : { isAoe: false, isRow: false }, rand);
        const rawMult = castUlt
          ? (skillMeta.dmgMult ? Math.min(2.2, Math.max(1.2, skillMeta.dmgMult / Math.max(1, targets.length * 0.72))) : 1.45)
          : 1.0;
        const atkBoost = hasBuff(actor, BUFF_IDS.DMG_BOOST) ? 1.1 : 1.0;
        let roundDmgForHeal = 0;

        for (const target of targets) {
          const isCrit = rand() < 0.15;
          const variance = 0.92 + rand() * 0.16;
          const effDef = target.def * (hasBuff(target, BUFF_IDS.DEF_DOWN) ? 0.9 : 1.0);
          const mit = actor.atk / (actor.atk + effDef * 0.85);
          const dr = hasBuff(target, BUFF_IDS.DMG_REDUCE) ? 0.9 : 1.0;
          let dmg = Math.max(1, Math.round(actor.atk * rawMult * atkBoost * mit * dr * (isCrit ? 1.5 : 1.0) * variance));
          let absorbed = 0;
          if (target.shield > 0) {
            absorbed = Math.min(target.shield, dmg);
            target.shield -= absorbed;
            let rem = absorbed;
            for (const b of target.buffs) {
              if (b.buffId === BUFF_IDS.SHIELD && b.shieldAmt > 0 && rem > 0) {
                const take = Math.min(b.shieldAmt, rem);
                b.shieldAmt -= take;
                rem -= take;
              }
            }
            dmg = Math.max(0, dmg - absorbed);
          }
          target.hp = Math.max(0, target.hp - dmg);
          actor.dmgDealt += dmg;
          target.dmgTaken += dmg;
          roundDmgForHeal += dmg;
          if (target.hp <= 0) target.dead = true;

          // s2u3border=1 绑定技能释放帧(preCut)：2=普通伤害(负值)，3=暴击伤害(负值)
          a2t3trs.push({
            s2u3border: 1,
            t2a3gid: target.id,
            t2a3rattrs: [
              { k2e3y: isCrit ? 3 : 2, v2a3l: i64(-dmg) },
            ],
          });
          // s2u3border>=2 在受击结束后同步精确血量与护盾值（k2e3y=61 更新盾条）
          const postAttrs = [];
          if (absorbed > 0) {
            postAttrs.push({ k2e3y: 45, v2a3l: i64(-absorbed) });
            postAttrs.push({ k2e3y: 61, v2a3l: i64(target.shield) });
          }
          postAttrs.push({ k2e3y: 12, v2a3l: i64(target.hp) });
          a2t3trs.push({
            s2u3border: subOrder++,
            t2a3gid: target.id,
            t2a3rattrs: postAttrs,
          });
          beatTargetIds.push({ i2d: target.id });
          actions.push({
            actorId: actor.id,
            actorGroup: actor.group,
            targetId: target.id,
            targetGroup: target.group,
            skillId,
            damage: dmg,
            heal: 0,
            targetHp: target.hp,
            isCrit,
            isDead: target.dead,
          });

          if (castUlt && !target.dead && skillMeta.hasDefDown) {
            const onlyId = nextBuffOnlyId++;
            target.buffs.push({ onlyId, buffId: BUFF_IDS.DEF_DOWN, turns: 2 });
            b2u3ffs.push({
              s2u3border: subOrder++,
              a2c3ttp: 1,
              o2n3lyid: onlyId,
              b2u3ffid: i64(BUFF_IDS.DEF_DOWN),
              a2t3kid: actor.id,
              t2a3gid: target.id,
              t2a3rattrs: [{ k2e3y: 12, v2a3l: i64(target.hp) }],
            });
          }
          if (castUlt && !target.dead && skillMeta.hasControl && !hasBuff(target, BUFF_IDS.STUN) && rand() < 0.25) {
            const onlyId = nextBuffOnlyId++;
            target.buffs.push({ onlyId, buffId: BUFF_IDS.STUN, turns: 1 });
            b2u3ffs.push({
              s2u3border: subOrder++,
              a2c3ttp: 1,
              o2n3lyid: onlyId,
              b2u3ffid: i64(BUFF_IDS.STUN),
              a2t3kid: actor.id,
              t2a3gid: target.id,
              t2a3rattrs: [{ k2e3y: 12, v2a3l: i64(target.hp) }],
            });
          }
        }

        // 怒气技附带吸血/队伍治疗效果（如 1020102 绵羊爆裂）
        if (castUlt && skillMeta.isLifeStealHeal && roundDmgForHeal > 0) {
          const wounded = allies
            .filter((u) => !u.dead)
            .sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp))[0];
          if (wounded) {
            const heal = Math.max(1, Math.round(roundDmgForHeal * Math.min(0.6, skillMeta.healRatio)));
            wounded.hp = Math.min(wounded.maxHp, wounded.hp + heal);
            actor.healDone += heal;
            a2t3trs.push({
              s2u3border: subOrder++,
              t2a3gid: wounded.id,
              t2a3rattrs: [
                { k2e3y: 5, v2a3l: i64(heal) },
                { k2e3y: 12, v2a3l: i64(wounded.hp) },
              ],
            });
            beatTargetIds.push({ i2d: wounded.id });
            actions.push({
              actorId: actor.id,
              actorGroup: actor.group,
              targetId: wounded.id,
              targetGroup: wounded.group,
              skillId,
              damage: 0,
              heal,
              targetHp: wounded.hp,
              isCrit: false,
              isDead: false,
            });
          }
        }

        // 自身免伤/增伤/护盾 Buff
        if (castUlt && !actor.dead && skillMeta.hasDmgReduce) {
          const onlyId = nextBuffOnlyId++;
          actor.buffs.push({ onlyId, buffId: BUFF_IDS.DMG_REDUCE, turns: 2 });
          b2u3ffs.push({
            s2u3border: subOrder++,
            a2c3ttp: 1,
            o2n3lyid: onlyId,
            b2u3ffid: i64(BUFF_IDS.DMG_REDUCE),
            a2t3kid: actor.id,
            t2a3gid: actor.id,
            t2a3rattrs: [{ k2e3y: 12, v2a3l: i64(actor.hp) }],
          });
        }
        if (castUlt && !actor.dead && skillMeta.hasDmgBoost) {
          const onlyId = nextBuffOnlyId++;
          actor.buffs.push({ onlyId, buffId: BUFF_IDS.DMG_BOOST, turns: 2 });
          b2u3ffs.push({
            s2u3border: subOrder++,
            a2c3ttp: 1,
            o2n3lyid: onlyId,
            b2u3ffid: i64(BUFF_IDS.DMG_BOOST),
            a2t3kid: actor.id,
            t2a3gid: actor.id,
            t2a3rattrs: [{ k2e3y: 12, v2a3l: i64(actor.hp) }],
          });
        }
        if (castUlt && !actor.dead && skillMeta.hasShield) {
          const shieldAmt = Math.max(1, Math.round(actor.maxHp * 0.08));
          const maxShield = Math.max(1, Math.round(actor.maxHp * 0.25));
          const added = Math.min(shieldAmt, Math.max(0, maxShield - actor.shield));
          actor.shield += added;
          const onlyId = nextBuffOnlyId++;
          actor.buffs.push({ onlyId, buffId: BUFF_IDS.SHIELD, turns: 2, shieldAmt: added });
          b2u3ffs.push({
            s2u3border: subOrder++,
            a2c3ttp: 1,
            o2n3lyid: onlyId,
            b2u3ffid: i64(BUFF_IDS.SHIELD),
            a2t3kid: actor.id,
            t2a3gid: actor.id,
            t2a3rattrs: [{ k2e3y: 61, v2a3l: i64(actor.shield) }, { k2e3y: 12, v2a3l: i64(actor.hp) }], // zhsgd.buffEvt: 61=设置当前护盾值
          });
        }
      }

      const actOrder = nextOrder++;
      const lookPlays = (castUlt || actor.skinId > 0)
        ? [{ s2u3b_order: 1, i2d: actor.id, s2k3in_id: actor.skinId }]
        : [];
      const beatOrders = beatTargetIds.length > 0
        ? [{ s2u3b_order: 1, o2r3ders: beatTargetIds }]
        : [];

      a2c3ts.push({
        o2r3der: actOrder,
        s2k3iid: i64(skillId),
        t2y3pe: 1, // zhsgd.actInfo.t2y3pe 是攻击动作类型 atkTp（1=正常释放，2/3=连击追击，4/5=反击）
        u2n3ittp: 1,
        a2t3kid: actor.id,
        s2k3iorder: 1,
        a2t3trs,
        b2u3ffs,
        s2u3mmon_plays: [],
        s2t3ory_plays: [],
        b2e3at_orders: beatOrders,
        l2o3ok_plays: lookPlays,
      });
    }

    rounds.push({ round, actions });
    r2o3unds.push({ r2o3und: Math.max(1, Math.min(255, round)), a2c3ts });
    const atkAlive = atkUnits.some((u) => !u.dead);
    const defAlive = defUnits.some((u) => !u.dead);
    if (!atkAlive || !defAlive) break;
  }

  const atkAliveCount = atkUnits.filter((u) => !u.dead).length;
  const defAliveCount = defUnits.filter((u) => !u.dead).length;
  const atkHpRatio = atkUnits.reduce((s, u) => s + u.hp, 0) / Math.max(1, atkUnits.reduce((s, u) => s + u.maxHp, 0));
  const defHpRatio = defUnits.reduce((s, u) => s + u.hp, 0) / Math.max(1, defUnits.reduce((s, u) => s + u.maxHp, 0));
  const win = defAliveCount === 0 || (atkAliveCount > 0 && atkHpRatio >= defHpRatio);

  const atkFc = atkUnits.reduce((s, u) => s + u.fc, 0);
  const defFc = defUnits.reduce((s, u) => s + u.fc, 0);
  const totalDamageDealt = atkUnits.reduce((s, u) => s + u.dmgDealt, 0);

  const o2b3jects = [
    {
      i2d: i64(player?.id ?? 0),
      g2r3oup: 1,
      s2e3rver_id: toInt(player?.state?.core?.serverId, 1),
      n2a3me: String(player?.name || ""),
      s2e3x: toInt(player?.sex, 1),
      h2e3ros: atkUnits.map(toReplayUnit),
      s2h3ow: [],
      r2e3lation: 0,
    },
    {
      i2d: i64(opts.defPlayer?.id ?? opts.enemyId ?? 999999),
      g2r3oup: 2,
      s2e3rver_id: toInt(opts.defPlayer?.state?.core?.serverId, 1),
      n2a3me: String(opts.defPlayer?.name || opts.enemyName || "守军"),
      s2e3x: toInt(opts.defPlayer?.sex, 1),
      h2e3ros: defUnits.map(toReplayUnit),
      s2h3ow: [],
      r2e3lation: 0,
    },
  ];
  const p2_3stat = [...atkUnits.map(toStatEntry), ...defUnits.map(toStatEntry)];
  const playId = toInt(opts.playId, 0) || ((toInt(player?.id, 1) * 100003 + Math.floor(Date.now() / 1000)) % 4294967296);

  const result = {
    win,
    resultCode: win ? 1 : 0, // 多数 PVE 结算 1=胜 0=负；30040 可自行映射 1/2
    playId,
    battleType: toInt(opts.battleType, 0),
    roundEnd,
    roundMax: maxRounds,
    o2b3jects,
    p2_3stat,
    rounds,
    r2o3unds,
    atkFc,
    defFc,
    totalDamageDealt,
  };

  if (opts.saveReplay !== false && player && typeof player === "object") {
    saveReplayToPlayer(player, result);
  }
  return result;
}

export function saveReplayToPlayer(player, sim) {
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.miscExt || typeof player.state.miscExt !== "object") player.state.miscExt = {};
  if (!player.state.miscExt.battle || typeof player.state.miscExt.battle !== "object") {
    player.state.miscExt.battle = { speed: 1, lastSkip: null, lastAction: null, lastReplay: null, nextReplayId: 1, replays: {}, replayOrder: [] };
  }
  const bucket = player.state.miscExt.battle;
  if (!bucket.replays || typeof bucket.replays !== "object") bucket.replays = {};
  if (!Array.isArray(bucket.replayOrder)) {
    bucket.replayOrder = Object.keys(bucket.replays);
  }
  const key = String(sim.playId);
  bucket.replays[key] = {
    r2e3play_id: sim.playId,
    b2a3ttle_type: sim.battleType,
    r2e3sult: sim.resultCode,
    r2o3und_end: sim.roundEnd,
    r2o3und_max: sim.roundMax,
    o2b3jects: sim.o2b3jects,
    p2_3stat: sim.p2_3stat,
    rounds: sim.rounds,
    r2o3unds: sim.r2o3unds || [],
  };
  bucket.replayOrder = bucket.replayOrder.filter((k) => k !== key && Object.prototype.hasOwnProperty.call(bucket.replays, k));
  bucket.replayOrder.push(key);
  bucket.lastReplayId = sim.playId;
  while (bucket.replayOrder.length > 20) {
    const oldest = bucket.replayOrder.shift();
    if (oldest !== undefined) delete bucket.replays[oldest];
  }
}

/**
 * 构造 s1toc2[30001] 战报开场包（驱动 zhsgd.6a141.js 逐回合播放动画）。
 * 对齐 _meta/xkpro.decoded.json 30001 schema 与 warctrl.bc1p30001r / zhsgd.startWar。
 */
export function build30001Packet(sim, opts = {}) {
  const rounds = Array.isArray(sim?.r2o3unds) ? sim.r2o3unds : [];
  const win = opts.win !== undefined ? Boolean(opts.win) : (sim?.win !== undefined ? Boolean(sim.win) : toInt(sim?.resultCode, 1) === 1);
  return {
    b2a3ttle_type: toInt(opts.battleType ?? sim?.battleType, 0),
    r2e3sult: win ? 1 : 2, // zhsgd.heroPlayInEnd: 1=左方胜，2=右方胜
    r2e3cord_type: toInt(opts.recordType, 0), // 0=实时战斗，1=回放
    r2d3bgn: 1,
    r2d3end: Math.max(1, Math.min(255, toInt(sim?.roundEnd, rounds.length || 1))),
    r2d3max: Math.max(1, Math.min(255, toInt(sim?.roundMax, DEFAULT_MAX_ROUNDS))),
    m2a3pid: Math.max(1, toInt(opts.mapId, DEFAULT_BATTLE_MAP_ID)),
    p2l3ayers: Array.isArray(sim?.o2b3jects) ? sim.o2b3jects : [],
    r2d3infos: rounds,
    s2k3ip: opts.skip ? 1 : 0,
    p2_3stat: Array.isArray(sim?.p2_3stat) ? sim.p2_3stat : [],
    e2n3tertype: toInt(opts.enterType, 0),
    l2e3ave: toInt(opts.leave, 0),
  };
}

export function playerLineupSnapshot(player, config) {
  return getPlayerHeroes(player, config).map((h, i) => ({
    p2o3s: i + 1,
    b2a3se_id: toInt(h?.b2a3se_id, 0),
    l2e3v: Math.max(1, toInt(h?.l2e3vel, 1)),
    s2t3ar: Math.max(1, toInt(h?.s2t3ar, 1)),
    f2c: heroFc(h, config),
  }));
}

export default {
  simulateBattle,
  buildEnemyUnitsFromFc,
  build30001Packet,
  normalizeMonsterBaseId,
  saveReplayToPlayer,
  playerLineupSnapshot,
};
