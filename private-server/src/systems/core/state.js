// systems/core · 玩家核心数据（背包/货币/英雄/任务/邮件/签到/资料）状态工具
//
// 所有数据都存在 player.state.core 下，随 store.savePlayer 持久化。
// 注意：这里的字段名必须原样使用客户端混淆后的协议字段名（如 b2a3se_id、n2u3m）。

// CurrencyId 枚举（客户端 chatexpr/bc1cplayercon.ts 中定义的数值，用于奖励/资产里的 type）
export const CURRENCY_NAMES = [
  null,
  "g2o3ld", // 1 星钻
  "c2o3in", // 2 金币
  "h2e3ro_exp", // 3 英雄经验
  "e2x3p", // 4 魔王经验
  "t2r3avel_value", // 5 旅行值
  "h2e3ro_chip", // 6 英雄碎片
  "v2i3gour", // 7 体力
  "p2u3b_score", // 8 竞技分
  "f2a3me_exp", // 9 声望
  "d2o3nate", // 10 贡献
  "j2a3de", // 11 玉石
  "gold2", // 12 绑定金币
  "v2i3p_exp", // 13 VIP 经验
  "s2t3ar_coin", // 14 星币
  "w2a3r_gain", // 15 战功
  "s2t3rategy", // 16 策略
  "s2i3lk_bag", // 17 锦囊
  "s2t3age_silver", // 18 银
  "s2t3age_gold", // 19 金
  "s2t3age_diamond", // 20 钻
  "r2e3d_cliff", // 21 赤壁
  "p2a3nacea", // 22 万能药
  "g2u3ild_race_coin", // 23 公会赛币
  "b2e3ast_soul", // 24 兽魂
  "g2e3ar_crystal", // 25 装备水晶
  "z2h3uan_book_coin", // 26 转世书币
  "a2r3ena_guard_coin", // 27 竞技守卫币
  "l2o3ver_coin", // 28 情缘币
  "c2o3llection_coin", // 29 收藏币
  "o2b3_coin", // 30 观战币
  "s2u3n_coin", // 31 太阳币
  "u2n3ion_coin", // 32 联盟币
  "yinghun_exp", // 33 英魂经验
  "wood", // 34 木材
  "prosperity", // 35 繁荣度
  "city_exp", // 36 城市经验
  "arena_guard_coin2", // 37 竞技守卫币2
  "holy_land_coin", // 38 圣地币
  "slg_top_count", // 39 SLG 顶端次数
  "dice_coin", // 40 骰子币
];

export const CURRENCY_KEY_BY_ID = {};
CURRENCY_NAMES.forEach((name, id) => {
  if (name) CURRENCY_KEY_BY_ID[id] = name;
});

// 11101 p2l3ayer_info 里的货币字段（有些不在上面的 1..40 枚举里，同样用 state.core.currency 保存）
export const PLAYER_CURRENCY_FIELDS = [
  "g2o3ld", "c2o3in", "e2x3p", "v2i3gour", "h2e3ro_exp", "p2u3b_score", "f2a3me_exp",
  "t2r3avel_value", "d2o3nate", "h2e3ro_chip", "j2a3de", "s2t3ar_coin", "w2a3r_gain",
  "s2t3rategy", "s2i3lk_bag", "s2t3age_silver", "s2t3age_gold", "s2t3age_diamond",
  "r2e3d_cliff", "p2a3nacea", "g2u3ild_race_coin", "b2e3ast_soul", "g2e3ar_crystal",
  "z2h3uan_book_coin", "a2r3ena_guard_coin", "l2o3ver_coin", "c2o3llection_coin",
  "o2b3_coin", "s2u3n_coin", "u2n3ion_coin", "wood", "prosperity", "city_exp",
  "arena_guard_coin2", "holy_land_coin", "dice_coin",
];

// 新角色的初始货币（本地私服给一个可玩的基础量，之后所有增减都走真实状态）
const START_CURRENCY = {
  g2o3ld: 1000,
  c2o3in: 100000,
  h2e3ro_exp: 500000,
  e2x3p: 0,
  v2i3gour: 100,
  // 新号初始线索点：g4u5ide_cfg 的 100080 条件为 {"5":"5"}，
  // 5 对应货币/道具 5（线索点）。官服新号可见 100080 需要该资源。
  t2r3avel_value: 5,
  wood: 1000,
  prosperity: 0,
  city_exp: 0,
};

// 新角色的基础背包（都是真实配置表里存在的道具，且都带 u2s3e 或可被正常消耗）
const START_BAG = [
  { b2a3se_id: 30110101, n2u3m: 2 }, // 蓝色一阶信念宝箱（可使用，g4i5ft_cfg 有随机奖励）
  { b2a3se_id: 33200101, n2u3m: 1 }, // [1阶]绿品头盔（装备，可穿戴）
  { b2a3se_id: 20110201, n2u3m: 50 }, // 装备强化石（装备升级消耗）
  { b2a3se_id: 20110104, n2u3m: 5 }, // 时光沙漏
  { b2a3se_id: 20130100, n2u3m: 2 }, // 委托刷新卷
];

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

const TZ_OFFSET_SEC = 8 * 3600;

export function todayKey(sec = nowSec()) {
  return new Date((Math.floor(sec) + TZ_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}

export function weekKey(sec = nowSec()) {
  const d = new Date((Math.floor(sec) + TZ_OFFSET_SEC) * 1000);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

export function toInt(v, fallback = 0) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Math.trunc(Number(v));
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }
  return fallback;
}

export function toStr(v, fallback = "") {
  if (v === undefined || v === null) return fallback;
  return String(v);
}

// 支持 "0~123" / number / bigint 的 int64 值，统一转 number（本地数值都在安全范围内）
export function fromInt64(v, fallback = 0) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : fallback;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    if (v.includes("~")) {
      const [hi, lo] = v.split("~").map((x) => Number(x));
      if (Number.isFinite(hi) && Number.isFinite(lo)) return hi * 4294967296 + lo;
      return fallback;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function readConfigTable(config, name) {
  try {
    if (!config) return undefined;
    if (typeof config.get === "function") return config.get(name);
  } catch {
    // 配置缺失不致命，调用方会走兜底
  }
  return undefined;
}

export function itemConfig(config, baseId) {
  const table = readConfigTable(config, "i4t5em_cfg");
  const goods = table && table["g2o3odsData"];
  if (!goods) return undefined;
  return goods[String(baseId)];
}

export function itemClass(config, baseId) {
  const item = itemConfig(config, baseId);
  return item ? toInt(item.c2l3ass, 0) : 0;
}

// 物品配置 class → 客户端背包页签类型（真实客户端 bc1ezSezrfBagType：
// 1=普通(含礼包/碎片/符文/神兽蛋/装扮/材料，客户端内部按 class 分流到子 Map)
// 2=装备(class 5)、10=魔石(30)、11=兽印(31/32)、12=虚空装备(33)、13=塔防装备(34)、14=塔防宝石(35)、15=塔防道具(36)）
export function bagTypeForBase(baseId, config) {
  const cls = itemClass(config, baseId);
  switch (cls) {
    case 5: return 2;
    case 30: return 10;
    case 31:
    case 32: return 11;
    case 33: return 12;
    case 34: return 13;
    case 35: return 14;
    case 36: return 15;
    default: return 1;
  }
}

function defaultCurrency() {
  const cur = {};
  for (const name of CURRENCY_NAMES) {
    if (name) cur[name] = 0;
  }
  for (const name of PLAYER_CURRENCY_FIELDS) {
    if (cur[name] === undefined) cur[name] = 0;
  }
  for (const [k, v] of Object.entries(START_CURRENCY)) {
    cur[k] = v;
  }
  return cur;
}

function newBag() {
  let uid = 1;
  const items = START_BAG.map((it) => ({
    i2d: uid++,
    b2a3se_id: it.b2a3se_id,
    b2i3nd: 1,
    p2o3s: 0,
    n2u3m: it.n2u3m,
    e2x3attr: [],
  }));
  return { capacity: 1000, nextUid: uid, items };
}

function heroStarFromConfig(config, baseId) {
  const h = readConfigTable(config, "h4e5ro_cfg");
  const def = h && h["2"] && h["2"][String(baseId)];
  return def ? toInt(def.s2t3ar_first, 1) : 1;
}

function heroMaxStarFromConfig(config, baseId) {
  const h = readConfigTable(config, "h4e5ro_cfg");
  const def = h && h["2"] && h["2"][String(baseId)];
  return def ? toInt(def.s2t3ar_max, 20) : 20;
}

function heroAttrsFromConfig(config, baseId) {
  const h = readConfigTable(config, "h4e5ro_cfg");
  const def = h && h["2"] && h["2"][String(baseId)];
  const attrs = def && def.a2t3tr;
  const out = [];
  if (attrs && typeof attrs === "object") {
    for (const [k, v] of Object.entries(attrs)) {
      out.push({ k2e3y: toInt(k, 0), v2a3lue: toInt(v, 0) });
    }
  }
  return out;
}

function heroDef(config, baseId) {
  const h = readConfigTable(config, "h4e5ro_cfg");
  return (h && h["2"] && h["2"][String(baseId)]) || {};
}

export function heroPower(hero, config) {
  let sum = 0;
  for (const a of hero.a2t3tr_list || []) sum += toInt(a.v2a3lue, 0);
  if (!sum) {
    const def = heroDef(config, hero.b2a3se_id);
    if (def.a2t3tr) for (const v of Object.values(def.a2t3tr)) sum += toInt(v, 0);
  }
  const lv = Math.max(1, toInt(hero.l2e3vel, 1));
  return Math.max(1, sum) * lv;
}

function initHeroBaseId(config, key, fallback) {
  const h = readConfigTable(config, "h4e5ro_cfg");
  const def = h && h["1"];
  if (def && typeof def === "object") {
    for (const row of Object.values(def)) {
      if (row && row.k2e3y === key) {
        const val = toInt(row.v2a3l, 0);
        if (val > 0) return val;
      }
    }
  }
  return fallback;
}

function newHero(config, core, key = "init_hero_id", fallback = 202020) {
  const baseId = initHeroBaseId(config, key, fallback);
  const cfg = heroDef(config, baseId);
  const hero = {
    i2d: core.heroes.nextId++,
    b2a3se_id: baseId,
    s2t3age: 0,
    l2e3vel: 1,
    c2o3lor: toInt(cfg.i2n3it_color, 3),
    c2a3reer: toInt(cfg.c2a3reer, 1),
    r2e3alm: toInt(cfg.r2e3alm, 1),
    s2t3ar: heroStarFromConfig(config, baseId),
    f2c: "0~0",
    l2o3ck: 0,
    f2i3eld_list: [],
    a2t3tr_list: heroAttrsFromConfig(config, baseId),
    r2a3nk: 0,
    f2a3shion_id: 0,
    r2u3ne_list: [],
    d2r3agon_soul_status: 0,
    e2q3uip_list: [],
    d2r3agon_equip_list: [],
    j2x3_list: [],
    a2w3aken: [],
    l2i3nk_id: 0,
    l2i3nk_weapon: 0,
    g2e3ar_list: [],
    e2x3tra_attr: [],
    y2h3_active: 0,
    y2h3_level: 0,
    y2h3_star: 0,
  };
  hero.f2c = heroPower(hero, config);
  return hero;
}

/**
 * Add a hero of the requested base id / star to the player's hero list.
 * Used by recruit (12701) and future reward systems; unlike newHero this can
 * grant a specific gacha star and does not fall back to the initial hero.
 */
export function addHeroByBase(config, core, baseId, star = 0) {
  if (!core || !core.heroes || !Array.isArray(core.heroes.list)) return null;
  const id = toInt(baseId, 0);
  const cfg = heroDef(config, id);
  if (id <= 0 || !cfg || toInt(cfg.b2a3se_id, 0) !== id) return null;

  if (!Number.isInteger(core.heroes.nextId) || core.heroes.nextId < 1) {
    let max = 0;
    for (const h of core.heroes.list) max = Math.max(max, toInt(h && h.i2d, 0));
    core.heroes.nextId = max + 1;
  }

  const hero = {
    i2d: core.heroes.nextId++,
    b2a3se_id: id,
    s2t3age: 0,
    l2e3vel: 1,
    c2o3lor: toInt(cfg.i2n3it_color, 3),
    c2a3reer: toInt(cfg.c2a3reer, 1),
    r2e3alm: toInt(cfg.r2e3alm, 1),
    s2t3ar: heroStarFromConfig(config, id),
    f2c: "0~0",
    l2o3ck: 0,
    f2i3eld_list: [],
    a2t3tr_list: heroAttrsFromConfig(config, id),
    r2a3nk: 0,
    f2a3shion_id: 0,
    r2u3ne_list: [],
    d2r3agon_soul_status: 0,
    e2q3uip_list: [],
    d2r3agon_equip_list: [],
    j2x3_list: [],
    a2w3aken: [],
    l2i3nk_id: 0,
    l2i3nk_weapon: 0,
    g2e3ar_list: [],
    e2x3tra_attr: [],
    y2h3_active: 0,
    y2h3_level: 0,
    y2h3_star: 0,
  };
  const wanted = toInt(star, 0);
  hero.s2t3ar = wanted > 0
    ? Math.min(wanted, heroMaxStarFromConfig(config, id))
    : heroStarFromConfig(config, id);
  hero.f2c = heroPower(hero, config);
  core.heroes.list.push(hero);
  return hero;
}

export function heroMaxStar(hero, config) {
  return heroMaxStarFromConfig(config, hero.b2a3se_id);
}

function seedMailList() {
  const now = nowSec();
  return {
    nextId: 3,
    list: [
      {
        i2d: "m1",
        s2t3atus: 0,
        s2e3nd_time: now,
        e2x3pir_time: now + 30 * 24 * 3600,
        t2i3tle: "欢迎来到指尖像素城",
        c2o3ntent: "本地私服欢迎邮件，附件可领取。",
        a2s3sets: [{ t2y3pe: 1, v2a3l: 200 }],
        i2t3em: [{ b2a3se_id: 30110101, b2i3nd: 1, n2u3m: 1, e2x3attr: [] }],
        c2o3llect_status: 0,
        f2r3om_player_id: "0~0",
        f2r3om_name: "系统",
        t2y3pe: 1,
        i2c3on: 0,
      },
      {
        i2d: "m2",
        s2t3atus: 0,
        s2e3nd_time: now,
        e2x3pir_time: now + 30 * 24 * 3600,
        t2i3tle: "本地测试公告",
        c2o3ntent: "这是一封没有附件的公告邮件，可用于测试已读/删除。",
        a2s3sets: [],
        i2t3em: [],
        c2o3llect_status: 0,
        f2r3om_player_id: "0~0",
        f2r3om_name: "系统",
        t2y3pe: 2,
        i2c3on: 0,
      },
    ],
  };
}

function newProfile() {
  return {
    iconId: "0",
    frameId: 0,
    titleId: 0,
    figureId: 1,
    bubbleId: 0,
    avatarUrl: "",
    settings: "{}",
    showSets: {},
    shows: [],
    ownedFigures: [1],
    ownedIcons: ["0"],
    ownedFrames: [{ f2r3ame_id: 0, t2i3me: 0 }],
    ownedTitles: [{ t2i3tle_id: 0, t2i3me: 0 }],
    ownedBubbles: [{ b2u3bble_id: 0, t2i3me: 0 }],
  };
}

/**
 * 确保 player.state.core 存在并补齐缺省字段。
 * @returns {{core: object, changed: boolean} | null}
 */
export function ensureCore(player, config) {
  if (!player) return null;
  if (!player.state || typeof player.state !== "object" || Array.isArray(player.state)) player.state = {};
  let changed = false;
  let core = player.state.core;
  let coreCreated = false;
  if (!core || typeof core !== "object" || Array.isArray(core)) {
    core = {};
    player.state.core = core;
    coreCreated = true;
    changed = true;
  }

  let currencyCreated = false;
  if (!core.currency || typeof core.currency !== "object") {
    core.currency = defaultCurrency();
    currencyCreated = true;
    changed = true;
  } else {
    for (const name of CURRENCY_NAMES) {
      if (name && core.currency[name] === undefined) { core.currency[name] = 0; changed = true; }
    }
    for (const name of PLAYER_CURRENCY_FIELDS) {
      if (core.currency[name] === undefined) { core.currency[name] = 0; changed = true; }
    }
  }

  // 新手引导 100080 需要 5 点线索点（t2r3avel_value）。新角色由
  // START_CURRENCY 直接获得；这里给旧存档补一次初始值，避免老角色卡在 100080。
  if (!core.migrations || typeof core.migrations !== "object" || Array.isArray(core.migrations)) {
    core.migrations = {};
    changed = true;
  }
  if (!core.migrations.startingClueV1) {
    if (!coreCreated && !currencyCreated) {
      const startClue = toInt(START_CURRENCY.t2r3avel_value, 5);
      if (toInt(core.currency.t2r3avel_value, 0) < startClue) {
        core.currency.t2r3avel_value = startClue;
        changed = true;
      }
    }
    core.migrations.startingClueV1 = true;
    changed = true;
  }

  if (!core.bag || typeof core.bag !== "object" || !Array.isArray(core.bag.items)) {
    core.bag = newBag();
    changed = true;
  } else {
    if (core.bag.capacity === undefined) { core.bag.capacity = 1000; changed = true; }
    if (!Number.isInteger(core.bag.nextUid) || core.bag.nextUid < 1) {
      let max = 0;
      for (const it of core.bag.items) max = Math.max(max, toInt(it.i2d, 0));
      core.bag.nextUid = max + 1;
      changed = true;
    }
  }

  let heroesCreated = false;
  if (!core.heroes || typeof core.heroes !== "object" || !Array.isArray(core.heroes.list)) {
    const heroes = { nextId: 1, list: [] };
    core.heroes = heroes;
    heroesCreated = true;
    heroes.list.push(newHero(config, core, "init_hero_id", 202020));
    const secondId = initHeroBaseId(config, "init_hero_id_2", 102010);
    if (secondId > 0 && !heroes.list.some((x) => toInt(x && x.b2a3se_id, 0) === secondId)) {
      heroes.list.push(newHero(config, core, "init_hero_id_2", 102010));
    }
    changed = true;
  }
  // 迁移：旧存档仅发放了 init_hero_id（202020），补发官方第二个初始英雄 init_hero_id_2（102010）。
  if (!core.migrations.initHero2V1) {
    if (!heroesCreated) {
      const secondId = initHeroBaseId(config, "init_hero_id_2", 102010);
      if (secondId > 0 && !core.heroes.list.some((x) => toInt(x && x.b2a3se_id, 0) === secondId)) {
        core.heroes.list.push(newHero(config, core, "init_hero_id_2", 102010));
        changed = true;
      }
    }
    core.migrations.initHero2V1 = true;
    changed = true;
  }

  if (!core.tasks || typeof core.tasks !== "object") {
    core.tasks = {
      guide: { progress: {}, claimed: {}, counters: { kill_arch_mon: 0 } },
      activity: { dayKey: todayKey(), progress: {}, claimed: {}, active: 0 },
    };
    changed = true;
  } else {
    if (!core.tasks.guide || typeof core.tasks.guide !== "object") {
      core.tasks.guide = { progress: {}, claimed: {}, counters: { kill_arch_mon: 0 } };
      changed = true;
    }
    if (!core.tasks.activity || typeof core.tasks.activity !== "object") {
      core.tasks.activity = { dayKey: todayKey(), progress: {}, claimed: {}, active: 0 };
      changed = true;
    }
    if (core.tasks.guide.progress === undefined) { core.tasks.guide.progress = {}; changed = true; }
    if (core.tasks.guide.claimed === undefined) { core.tasks.guide.claimed = {}; changed = true; }
    if (!core.tasks.guide.counters || typeof core.tasks.guide.counters !== "object") {
      core.tasks.guide.counters = {};
      changed = true;
    }
    if (core.tasks.guide.counters.kill_arch_mon === undefined) {
      core.tasks.guide.counters.kill_arch_mon = 0;
      changed = true;
    }
    if (core.tasks.activity.progress === undefined) { core.tasks.activity.progress = {}; changed = true; }
    if (core.tasks.activity.claimed === undefined) { core.tasks.activity.claimed = {}; changed = true; }
  }

  if (!core.mails || typeof core.mails !== "object" || !Array.isArray(core.mails.list)) {
    core.mails = seedMailList();
    changed = true;
  } else {
    if (!Number.isInteger(core.mails.nextId) || core.mails.nextId < 1) {
      core.mails.nextId = core.mails.list.length + 1;
      changed = true;
    }
  }

  if (!core.sign8 || typeof core.sign8 !== "object") {
    core.sign8 = { days: [] };
    changed = true;
  } else if (!Array.isArray(core.sign8.days)) {
    core.sign8.days = [];
    changed = true;
  }

  if (!core.profile || typeof core.profile !== "object") {
    core.profile = newProfile();
    changed = true;
  } else {
    const def = newProfile();
    for (const [k, v] of Object.entries(def)) {
      if (core.profile[k] === undefined) { core.profile[k] = v; changed = true; }
    }
  }

  if (core.world === undefined) { core.world = { level: 1, danStatus: 0, competeStatus: 0 }; changed = true; }
  if (core.charge === undefined) { core.charge = 0; changed = true; }
  if (core.renameCount === undefined) { core.renameCount = 0; changed = true; }
  if (core.reds === undefined) { core.reds = []; changed = true; }
  if (core.stats === undefined) { core.stats = {}; changed = true; }
  if (core.f2c === undefined) { core.f2c = 0; changed = true; }
  if (core.maxFc === undefined) { core.maxFc = 0; changed = true; }

  return { core, changed };
}

/**
 * 按当前英雄列表汇总角色战力并同步 core.f2c / core.maxFc（兼容 int64 "hi~lo" 战力字段）。
 */
export function syncPlayerFc(core, config) {
  if (!core || typeof core !== "object") return { f2c: 0, maxFc: 0, changed: false };
  const heroes = Array.isArray(core.heroes && core.heroes.list) ? core.heroes.list : [];
  let sum = 0;
  for (const h of heroes) {
    if (!h) continue;
    sum += Math.max(0, fromInt64(h.f2c, 0), heroPower(h, config));
  }
  const prevFc = Math.max(0, fromInt64(core.f2c, 0));
  const prevMax = Math.max(0, fromInt64(core.maxFc, 0));
  const nextFc = sum > 0 ? Math.max(prevFc, sum) : prevFc;
  const nextMax = Math.max(prevMax, nextFc);
  const changed = nextFc !== prevFc || nextMax !== prevMax;
  if (nextFc !== prevFc) core.f2c = nextFc;
  if (nextMax !== prevMax) core.maxFc = nextMax;
  return { f2c: nextFc, maxFc: nextMax, changed };
}

// ---------- 货币 ----------

export function currencyName(type) {
  return CURRENCY_KEY_BY_ID[toInt(type, 0)] || null;
}

export function addCurrency(core, nameOrId, amount) {
  const name = typeof nameOrId === "number" ? currencyName(nameOrId) : String(nameOrId);
  if (!name) return false;
  const n = toInt(amount, 0);
  if (!n) return false;
  const cur = core.currency;
  const prev = toInt(cur[name], 0);
  const next = prev + n;
  cur[name] = next < 0 ? 0 : next;
  if (name === "v2i3p_exp") {
    core.vipExp = Math.max(0, toInt(core.vipExp, 0) + n);
  }
  return true;
}

export function getCurrency(core, name) {
  return toInt(core.currency[name], 0);
}

export function consumeCurrency(core, nameOrId, amount) {
  const name = typeof nameOrId === "number" ? currencyName(nameOrId) : String(nameOrId);
  const need = toInt(amount, 0);
  if (!name || need < 0) return false;
  if (toInt(core.currency[name], 0) < need) return false;
  core.currency[name] = toInt(core.currency[name], 0) - need;
  return true;
}

// ---------- 奖励解析 / 发放 ----------

/** 解析 "{2,1000},{34,30}" 或 "{1,0.5}" 这类奖励/效率串（支持小数）。 */
export function parseGain(str) {
  const out = [];
  if (typeof str !== "string") return out;
  const re = /\{\s*(-?\d+)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}/g;
  let m;
  while ((m = re.exec(str))) out.push({ id: Number(m[1]), num: Number(m[2]) });
  return out;
}

export function addBagItem(core, baseId, num, config, opts = {}) {
  const id = toInt(baseId, 0);
  let n = toInt(num, 0);
  if (!id || n <= 0) return null;
  const cls = itemClass(config, id);
  // 装备/装备类物品不叠加；其余物品优先合并到已有堆叠
  if (!opts.forceNew && ![5, 33, 34].includes(cls)) {
    const hit = core.bag.items.find(
      (it) => toInt(it.b2a3se_id, 0) === id && toInt(it.b2i3nd, 1) === toInt(opts.bind, 1) && (it.e2x3attr || []).length === 0,
    );
    if (hit) {
      hit.n2u3m = toInt(hit.n2u3m, 0) + n;
      return hit;
    }
  }
  if (core.bag.items.length >= toInt(core.bag.capacity, 1000) && !opts.allowOverflow) {
    return null;
  }
  const item = {
    i2d: core.bag.nextUid++,
    b2a3se_id: id,
    b2i3nd: toInt(opts.bind, 1),
    p2o3s: toInt(opts.pos, 0),
    n2u3m: n,
    e2x3attr: Array.isArray(opts.exattr) ? opts.exattr : [],
  };
  core.bag.items.push(item);
  return item;
}

export function findBagItem(core, uid) {
  const id = toInt(uid, 0);
  return core.bag.items.find((it) => toInt(it.i2d, 0) === id) || null;
}

export function removeBagItem(core, uid, num) {
  const it = findBagItem(core, uid);
  if (!it) return false;
  const need = toInt(num, 0);
  if (need <= 0) return false;
  if (toInt(it.n2u3m, 0) < need) return false;
  it.n2u3m = toInt(it.n2u3m, 0) - need;
  if (it.n2u3m <= 0) {
    const idx = core.bag.items.indexOf(it);
    if (idx >= 0) core.bag.items.splice(idx, 1);
  }
  return true;
}

export function bagCount(core, baseId) {
  const id = toInt(baseId, 0);
  let total = 0;
  for (const it of core.bag.items) {
    if (toInt(it.b2a3se_id, 0) === id) total += toInt(it.n2u3m, 0);
  }
  return total;
}

export function removeBagByBase(core, baseId, num) {
  const id = toInt(baseId, 0);
  let left = toInt(num, 0);
  if (left <= 0 || bagCount(core, id) < left) return false;
  for (const it of [...core.bag.items]) {
    if (left <= 0) break;
    if (toInt(it.b2a3se_id, 0) !== id) continue;
    const take = Math.min(left, toInt(it.n2u3m, 0));
    it.n2u3m = toInt(it.n2u3m, 0) - take;
    left -= take;
    if (it.n2u3m <= 0) {
      const idx = core.bag.items.indexOf(it);
      if (idx >= 0) core.bag.items.splice(idx, 1);
    }
  }
  return true;
}

/**
 * 发放一组 {id, num} 奖励：id 1..40 是货币，其余是物品。
 * 返回实际发放的记录，便于测试与排查。
 */
export function grantRewards(core, rewards, config) {
  const granted = [];
  for (const rw of rewards || []) {
    const id = toInt(rw.id, 0);
    const num = toInt(rw.num, 0);
    if (id <= 0 || num <= 0) continue;
    if (CURRENCY_NAMES[id]) {
      addCurrency(core, id, num);
      granted.push({ type: "currency", id, name: CURRENCY_NAMES[id], num });
    } else {
      const item = addBagItem(core, id, num, config, { allowOverflow: true });
      granted.push({ type: "item", id, num, bagUid: item ? item.i2d : null });
    }
  }
  return granted;
}

/**
 * 按 e4x5p_cfg[1] 将 core.currency.e2x3p 结算为玩家等级（player.level）与剩余经验。
 * 与 battle/mainline.js grantRewardAndLevel 保持完全一致的逐级扣除口径。
 */
export function applyPlayerLevelUp(player, core, config) {
  const oldLevel = Math.max(1, toInt(player && player.level, 1));
  const oldExp = Math.max(0, toInt(core && core.currency && core.currency.e2x3p, 0));
  if (!player || !core || !core.currency) {
    return { oldLevel, oldExp, level: oldLevel, exp: oldExp, leveledUp: false };
  }
  const table = readConfigTable(config, "e4x5p_cfg");
  const rows = table && table["1"] && typeof table["1"] === "object" ? table["1"] : {};
  let level = oldLevel;
  let exp = oldExp;
  while (level < 300) {
    const row = rows[String(level)];
    if (!row) break;
    const need = Math.max(1, toInt(row.e2x3p, 0));
    if (exp < need) break;
    exp -= need;
    level += 1;
  }
  player.level = level;
  core.currency.e2x3p = exp;
  return { oldLevel, oldExp, level, exp, leveledUp: level > oldLevel };
}

/** 角色升级时推送 11112（触发客户端 zjsj 主角升级弹窗与引导 bc1ejm.zjsj）。 */
export function pushPlayerLevelUp(ctx, levelResult) {
  if (!ctx || typeof ctx.send !== "function" || !levelResult) return false;
  const oldLv = toInt(levelResult.oldLevel, 0);
  const lv = toInt(levelResult.level, 0);
  const leveledUp = levelResult.leveledUp === true || (oldLv > 0 && lv > oldLv);
  if (!leveledUp || lv <= 1) return false;
  try {
    ctx.send(11112, { l2e3v: lv });
    return true;
  } catch {
    return false;
  }
}

/** 推送 11311 通用「获得物品」动画弹窗（Bc1ecmgetrwdlx.bc1ecmtip=1 / bc1esigtip=2）。 */
export function pushRewardTip(ctx, rewards, type = 1) {
  if (!ctx || typeof ctx.send !== "function") return false;
  const list = [];
  for (const rw of rewards || []) {
    const id = toInt(rw && (rw.id ?? rw.b2a3se_id ?? rw.base_id), 0);
    const num = toInt(rw && (rw.num ?? rw.n2u3m ?? rw.count), 0);
    if (id > 0 && num > 0) {
      list.push({ i2d: 0, b2a3se_id: id, b2i3nd: 1, n2u3m: `0~${num}`, e2x3attr: [] });
    }
  }
  if (!list.length) return false;
  try {
    ctx.send(11311, { t2y3pe: toInt(type, 1), l2i3st: list });
    return true;
  } catch {
    return false;
  }
}

/** 检查并扣除一组 {id, num}（货币或物品），先按 id 聚合再校验，失败不改状态。 */
export function consumeRewards(core, rewards, config) {
  const totals = new Map();
  for (const rw of rewards || []) {
    const id = toInt(rw && (rw.id ?? rw.base_id ?? rw.b2a3se_id), 0);
    const num = toInt(rw && (rw.num ?? rw.n2u3m), 0);
    if (id <= 0 || num <= 0) continue;
    totals.set(id, (totals.get(id) || 0) + num);
  }
  if (totals.size === 0) return true;
  // 先校验聚合后的总量
  for (const [id, need] of totals) {
    if (CURRENCY_NAMES[id]) {
      if (toInt(core.currency[CURRENCY_NAMES[id]], 0) < need) return false;
    } else if (bagCount(core, id) < need) {
      return false;
    }
  }
  // 再扣除
  for (const [id, need] of totals) {
    if (CURRENCY_NAMES[id]) {
      const name = CURRENCY_NAMES[id];
      core.currency[name] = Math.max(0, toInt(core.currency[name], 0) - need);
    } else if (!removeBagByBase(core, id, need)) {
      return false;
    }
  }
  return true;
}

export function bagItemView(item) {
  return {
    i2d: toInt(item.i2d, 0),
    b2a3se_id: toInt(item.b2a3se_id, 0),
    b2i3nd: toInt(item.b2i3nd, 1),
    p2o3s: toInt(item.p2o3s, 0),
    n2u3m: toInt(item.n2u3m, 0),
    e2x3attr: Array.isArray(item.e2x3attr) ? item.e2x3attr : [],
  };
}

export function readGiftRewards(config, baseId) {
  const table = readConfigTable(config, "g4i5ft_cfg");
  const info = table && table["g2i3ftInfo"];
  if (!info) return [];
  const out = [];
  for (const row of Object.values(info)) {
    if (row && toInt(row.i2n3dex, 0) === toInt(baseId, 0)) {
      out.push({ id: toInt(row.b2a3se_id, 0), num: toInt(row.n2u3m, 0) });
    }
  }
  return out;
}

export function readConfig(config, name) {
  return readConfigTable(config, name);
}
