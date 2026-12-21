// systems/gm · GrassCutter 风格 GM 指令引擎
//
// 所有指令均校验真实配置表（i4t5em_cfg / h4e5ro_cfg / e4x5p_cfg / m4a5in_guard_cfg / architecture_cfg），
// 绝不发放不存在的道具或英雄 ID，避免客户端崩表。
//
// 推送约定：
// executeGmCommand(ctx, rawMsg, { push = true } = {})
//   - 返回 { handled: true, ok: boolean, command: string, reply: string, pushes: Array<{id, data}> }
//   - 当 push === true 时，优先通过 ctx.send（dispatch.js 标准接口），否则退回 ctx.push 逐条发送 pushes；
//   - 调用方若希望自行统一发送 pushes，应传 { push: false } 以避免重复推送。
//
// 有意省略的指令：
//   - taskdone / finishguide：main_task_cfg 与 g4u5ide_cfg 为严格顺序依赖链，强行跳过会漏发
//     g2a3in 奖励及建筑/功能解锁条件，导致后续引导卡死；因此暂不提供跳过指令以保护存档完整性。
import {
  ensureCore,
  toInt,
  nowSec,
  todayKey,
  itemConfig,
  itemClass,
  bagTypeForBase,
  bagItemView,
  addBagItem,
  bagCount,
  removeBagByBase,
  addHeroByBase,
  heroPower,
  readConfig,
  CURRENCY_NAMES,
} from "../core/state.js";
import { playerInfo } from "../core/player.js";
import { heroList } from "../core/hero.js";
import { mailList } from "../core/mail.js";
import { activityTaskList, guideTaskList, refreshMainTaskDerived } from "../core/task.js";
import {
  ARCH_STATE,
  ensureCityState,
  effectiveState,
  isWorkingState,
  finishWork,
  levelRow,
  cityView,
  cityMeta,
  tables as cityTables,
  initArchPrevOutput,
} from "../core/city-logic.js";
import { ensureMainlineState, mainlineView } from "../battle/mainline.js";
import { syncGuideTriggers } from "../guide-engine.js";
import { GM_BOT_NAME, sanitizeReply } from "./constants.js";

const MAX_CURRENCY_TOTAL = 2099999999; // 对齐 i4t5em_cfg 货币 o2v3erlap 及 int32 安全上限
const MAX_CURRENCY_ADD = 2000000000;
const MAX_ITEM_ADD = 999999;
const MAX_EQUIP_ADD = 20;
const MAX_HERO_LV = 1000;
const MAX_MAIL_TITLE = 40;
const MAX_MAIL_CONTENT = 300;
const MAX_MAIL_ATTACHMENTS = 10;
const UTC8_OFFSET_SEC = 8 * 3600;

function serverNowOf(ctx) {
  return toInt(ctx?.serverNow, 0) || nowSec();
}

function savePlayer(ctx) {
  if (!ctx?.player || !ctx?.store || typeof ctx.store.savePlayer !== "function") return;
  try {
    ctx.store.savePlayer(ctx.player);
  } catch {
    // 持久化异常由上层记录，保持指令引擎稳健
  }
}

function emitPushes(ctx, pushes) {
  const emitter = typeof ctx?.send === "function"
    ? (id, data) => ctx.send(id, data)
    : typeof ctx?.push === "function"
      ? (id, data) => ctx.push(id, data)
      : null;
  if (!emitter) return;
  for (const p of pushes) {
    try {
      emitter(p.id, p.data);
    } catch {
      // 推送失败不影响返回结果
    }
  }
}

function result(command, ok, reply, pushes = []) {
  return {
    handled: true,
    ok: Boolean(ok),
    command: String(command || ""),
    reply: sanitizeReply(reply),
    pushes,
  };
}

function parseStrictPositiveInt(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

function parseArgs(rawMsg) {
  const trimmed = String(rawMsg ?? "").trim();
  if (!trimmed) return { command: "", args: [], raw: "" };
  const stripped = (trimmed.startsWith("/") || trimmed.startsWith("!"))
    ? trimmed.slice(1).trim()
    : trimmed;
  if (!stripped) return { command: "", args: [], raw: trimmed };

  const tokens = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (quote) {
      if (ch === "\\" && i + 1 < stripped.length && stripped[i + 1] === quote) {
        cur += quote;
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  if (tokens.length === 0) return { command: "", args: [], raw: trimmed };
  return {
    command: tokens[0].toLowerCase(),
    args: tokens.slice(1),
    raw: trimmed,
  };
}

function itemName(config, id) {
  const cfg = itemConfig(config, id);
  return cfg?.n2a3me ? String(cfg.n2a3me) : `道具${id}`;
}

function heroTable(config) {
  const tbl = readConfig(config, "h4e5ro_cfg");
  return tbl && tbl["2"] && typeof tbl["2"] === "object" ? tbl["2"] : {};
}

function heroGridCap(ctx) {
  const tbl = readConfig(ctx.config, "h4e5ro_cfg")?.["1"];
  let initGrid = 300;
  if (tbl && typeof tbl === "object") {
    for (const row of Object.values(tbl)) {
      if (row && row.k2e3y === "init_gird_count") {
        const val = toInt(row.v2a3l, 0);
        if (val > 0) initGrid = val;
        break;
      }
    }
  }
  const stored = toInt(ctx.player?.state?.heroExt?.heroGridCount, 0);
  return Math.max(initGrid, stored);
}

function expTableInfo(config) {
  const tbl = readConfig(config, "e4x5p_cfg")?.["1"] || {};
  const levels = Object.keys(tbl).map((k) => toInt(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  return {
    rows: tbl,
    minLevel: levels.length ? levels[0] : 1,
    maxLevel: levels.length ? levels[levels.length - 1] : 300,
  };
}

function guardRows(config) {
  const tbl = readConfig(config, "m4a5in_guard_cfg")?.["3"];
  return tbl && typeof tbl === "object" ? tbl : {};
}

function lastGuardOfChapter(guards, chapterId) {
  let maxId = 0;
  for (const row of Object.values(guards)) {
    if (row && toInt(row.c2h3apter_id, 0) === chapterId) {
      maxId = Math.max(maxId, toInt(row.g2u3ard_id, 0));
    }
  }
  return maxId;
}

function safePlayerInfoPush(ctx) {
  const view = playerInfo(ctx);
  return view ? { id: 11101, data: view } : null;
}

function safeBagPush(bagType, items) {
  return {
    id: 11303,
    data: {
      t2y3pe: bagType,
      l2i3st: items.map(bagItemView),
    },
  };
}

function safeBagRemovePush(bagType, entries) {
  return {
    id: 11304,
    data: {
      t2y3pe: bagType,
      l2i3st: entries.map((e) => ({ i2d: toInt(e.i2d, 0), b2a3se_id: toInt(e.b2a3se_id, 0) })),
    },
  };
}

function addCurrencyClamped(core, currencyId, amount) {
  const key = CURRENCY_NAMES[currencyId];
  if (!key) return { added: 0, total: 0 };
  const prev = Math.max(0, toInt(core.currency[key], 0));
  const target = Math.min(MAX_CURRENCY_TOTAL, prev + amount);
  core.currency[key] = target;
  return { added: target - prev, total: target, key };
}

function formatUtc8(sec) {
  const d = new Date((sec + UTC8_OFFSET_SEC) * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC+8`;
}

function formatCountdown(deltaSec) {
  const s = Math.max(0, Math.trunc(deltaSec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const parts = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0 || d > 0) parts.push(`${h}时`);
  parts.push(`${m}分${rem}秒`);
  return parts.join("");
}

function buildCitySummary(ctx, now) {
  const r = ensureCityState(ctx.player);
  const city = r && r.city;
  const officerLv = Math.max(1, toInt(ctx.player?.state?.economy?.officer?.level, 1));
  if (!city || !Array.isArray(city.buildings)) {
    return { officerLv, total: 0, working: 0, toRepair: 0, prosperity: 0 };
  }
  let working = 0;
  let toRepair = 0;
  let prosperity = 0;
  for (const b of city.buildings) {
    const st = effectiveState(b, now);
    if (isWorkingState(st)) working++;
    else if (st === ARCH_STATE.TO_REPAIR) toRepair++;
    prosperity += Math.max(0, toInt(b.prosperity, 0));
  }
  return { officerLv, total: city.buildings.length, working, toRepair, prosperity };
}

// ---------- 各指令实现 ----------

function cmdHelp(args) {
  const cat = (args[0] || "").toLowerCase();
  if (cat === "res" || cat === "资源") {
    return result("help", true,
      "【资源指令】\n" +
      "gold [数量] / diamond [数量] - 增加星钻(ID:1)\n" +
      "coin [数量] - 增加金币(ID:2)\n" +
      "item [ID] [数量=1] / give [ID] [数量=1] - 发放真实货币或道具\n" +
      "delitem [ID] [数量|all] - 移除指定背包道具\n" +
      "bag - 查看背包概览\n" +
      "clearbag - 清空背包道具\n" +
      "search [关键词或ID] - 搜索道具/英雄 ID");
  }
  if (cat === "hero" || cat === "英雄") {
    return result("help", true,
      "【英雄与养成指令】\n" +
      "hero [ID] [等级=1] [星级] - 添加指定英雄(排除屏蔽/主角)\n" +
      "heroall - 添加全部未拥有的可玩英雄(受格子上限约束)\n" +
      "lv [等级] / level [等级] - 设置玩家等级(1~300)\n" +
      "exp [数量] - 增加魔王经验并自动升级\n" +
      "stage [关卡ID] - 设置主线关卡进度");
  }
  if (cat === "sys" || cat === "系统") {
    return result("help", true,
      "【系统与主城指令】\n" +
      "status / info - 查看角色状态总览\n" +
      "mail [标题] [内容] [ID:数量,...] - 发送系统邮件\n" +
      "prosperity - 查看主城繁荣度与建筑概要\n" +
      "finishbuild - 立即完成所有建造/修复/升级中的建筑\n" +
      "resetdaily - 重置本人每日任务与快速挂机次数\n" +
      "time - 查看服务器 UTC+8 时间与重置倒计时");
  }
  return result("help", true,
    `${GM_BOT_NAME} 指令列表（前缀 / 或 ! 可选，不区分大小写）\n` +
    "status / info - 角色总览\n" +
    "gold|diamond|coin [数量] - 星钻/金币\n" +
    "item|give [ID] [数量] - 发道具/货币\n" +
    "delitem [ID] [数量|all] / clearbag / bag - 背包管理\n" +
    "search [关键词] - 查道具/英雄ID\n" +
    "hero [ID] [等级] [星级] / heroall - 英雄\n" +
    "lv [等级] / exp [数量] / stage [关卡ID] - 等级与主线\n" +
    "mail [标题] [内容] [ID:数量,...] - 发邮件\n" +
    "prosperity / finishbuild - 主城\n" +
    "resetdaily / time - 每日重置与时间\n" +
    "输入 help res|hero|sys 查看分类说明（taskdone/finishguide 为防卡引导已省略）");
}

function cmdStatus(ctx) {
  const r = ensureCore(ctx.player, ctx.config);
  const { core } = r;
  const p = ctx.player;
  const now = serverNowOf(ctx);
  const { rows } = expTableInfo(ctx.config);
  const lv = Math.max(1, toInt(p.level, 1));
  const maxExp = toInt(rows[String(lv)]?.e2x3p, Math.max(100, lv * 100));
  const cur = core.currency;
  const ml = ensureMainlineState(p).st;
  const city = buildCitySummary(ctx, now);
  const heroCap = heroGridCap(ctx);
  const text =
    `【角色状态】ID:${p.id} 名称:${p.name}\n` +
    `等级:${lv} 经验:${toInt(cur.e2x3p, 0)}/${maxExp} VIP:${toInt(core.vipLev, 0)}\n` +
    `星钻:${toInt(cur.g2o3ld, 0)} 金币:${toInt(cur.c2o3in, 0)} 英雄经验:${toInt(cur.h2e3ro_exp, 0)}\n` +
    `魔王币:${toInt(cur.wood, 0)} 线索点:${toInt(cur.t2r3avel_value, 0)} 繁荣度:${Math.max(city.prosperity, toInt(cur.prosperity, 0))}\n` +
    `英雄:${core.heroes.list.length}/${heroCap} 背包:${core.bag.items.length}/${toInt(core.bag.capacity, 1000)}\n` +
    `主线:关卡${toInt(ml?.guard, 0)} (城${toInt(ml?.city, 1)} 章${toInt(ml?.chapter, 0)})\n` +
    `主城:领地Lv.${city.officerLv} 建筑${city.total}座 (施工${city.working}/待修${city.toRepair})`;
  return result("status", true, text);
}

function cmdCurrency(ctx, command, currencyId, label, args) {
  if (args.length < 1) {
    return result(command, false, `用法：${command} [数量]（范围 1~${MAX_CURRENCY_ADD}）`);
  }
  const rawAmt = parseStrictPositiveInt(args[0]);
  if (rawAmt === null) {
    return result(command, false, `数量必须是正整数。用法：${command} [数量]`);
  }
  const amount = Math.min(rawAmt, MAX_CURRENCY_ADD);
  const { core } = ensureCore(ctx.player, ctx.config);
  const { added, total } = addCurrencyClamped(core, currencyId, amount);
  savePlayer(ctx);
  const pushes = [];
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  const clampedNote = rawAmt > MAX_CURRENCY_ADD ? `（已按上限 ${MAX_CURRENCY_ADD} 处理）` : "";
  const capNote = added < amount ? `（已达上限 ${MAX_CURRENCY_TOTAL}）` : "";
  return result(command, true, `已发放 ${label}(ID:${currencyId}) +${added}${clampedNote}${capNote}，当前：${total}`, pushes);
}

function cmdItem(ctx, command, args) {
  if (args.length < 1) {
    return result(command, false, `用法：${command} [ID] [数量=1]（可用 search [名称] 查询真实 ID）`);
  }
  const id = parseStrictPositiveInt(args[0]);
  if (id === null) {
    return result(command, false, `道具 ID 必须是正整数。用法：${command} [ID] [数量=1]`);
  }
  let count = 1;
  let clampedMsg = "";
  if (args[1] !== undefined) {
    const parsed = parseStrictPositiveInt(args[1]);
    if (parsed === null) {
      return result(command, false, `数量必须是正整数。用法：${command} [ID] [数量=1]`);
    }
    count = parsed;
  }
  const cfg = itemConfig(ctx.config, id);
  if (!cfg) {
    return result(command, false, `道具 ID ${id} 不存在于配置表 i4t5em_cfg，可用 search [关键词] 查询。`);
  }
  const name = String(cfg.n2a3me || `道具${id}`);
  const { core } = ensureCore(ctx.player, ctx.config);
  const pushes = [];

  if (CURRENCY_NAMES[id]) {
    if (count > MAX_CURRENCY_ADD) {
      count = MAX_CURRENCY_ADD;
      clampedMsg = `（已按单次上限 ${MAX_CURRENCY_ADD} 处理）`;
    }
    const { added, total } = addCurrencyClamped(core, id, count);
    savePlayer(ctx);
    const p11101 = safePlayerInfoPush(ctx);
    if (p11101) pushes.push(p11101);
    const capNote = added < count ? `（已达上限 ${MAX_CURRENCY_TOTAL}）` : "";
    return result(command, true, `已发放货币 ${name}(ID:${id}) +${added}${clampedMsg}${capNote}，当前：${total}`, pushes);
  }

  const cls = itemClass(ctx.config, id);
  const isEquip = cls === 5 || cls === 33 || cls === 34;
  const maxAdd = isEquip ? MAX_EQUIP_ADD : MAX_ITEM_ADD;
  if (count > maxAdd) {
    count = maxAdd;
    clampedMsg = `（已按单次上限 ${maxAdd} 处理）`;
  }

  const cap = toInt(core.bag.capacity, 1000);
  if (isEquip) {
    if (core.bag.items.length + count > cap) {
      return result(command, false, `背包空间不足（当前 ${core.bag.items.length}/${cap}，需 ${count} 格）。`);
    }
    const addedItems = [];
    for (let i = 0; i < count; i++) {
      const it = addBagItem(core, id, 1, ctx.config, { forceNew: true, allowOverflow: false });
      if (it) addedItems.push(it);
    }
    savePlayer(ctx);
    pushes.push(safeBagPush(bagTypeForBase(id, ctx.config), addedItems));
    return result(command, true, `已发放装备 ${name}(ID:${id}) x${addedItems.length}${clampedMsg}`, pushes);
  }

  const existing = core.bag.items.find(
    (it) => toInt(it.b2a3se_id, 0) === id && toInt(it.b2i3nd, 1) === 1 && (it.e2x3attr || []).length === 0,
  );
  if (!existing && core.bag.items.length >= cap) {
    return result(command, false, `背包已满（${core.bag.items.length}/${cap}），请先清理背包。`);
  }
  const maxOverlap = Math.max(1, toInt(cfg.o2v3erlap, MAX_ITEM_ADD));
  const have = existing ? Math.max(0, toInt(existing.n2u3m, 0)) : 0;
  const canAdd = Math.max(0, Math.min(count, maxOverlap - have));
  if (canAdd <= 0) {
    return result(command, false, `${name}(ID:${id}) 已达叠加上限 ${maxOverlap}。`);
  }
  const item = addBagItem(core, id, canAdd, ctx.config, { allowOverflow: false });
  if (!item) {
    return result(command, false, `发放失败：背包空间不足。`);
  }
  savePlayer(ctx);
  pushes.push(safeBagPush(bagTypeForBase(id, ctx.config), [item]));
  const overlapNote = canAdd < count ? `（受叠加/上限限制实际+${canAdd}）` : "";
  return result(command, true, `已发放 ${name}(ID:${id}) +${canAdd}${clampedMsg}${overlapNote}，当前持有：${bagCount(core, id)}`, pushes);
}

function cmdHero(ctx, args) {
  if (args.length < 1) {
    return result("hero", false, "用法：hero [英雄ID] [等级=1] [星级]（可用 search [名称] 查询）");
  }
  const id = parseStrictPositiveInt(args[0]);
  if (id === null) {
    return result("hero", false, "英雄 ID 必须是正整数。用法：hero [英雄ID] [等级=1] [星级]");
  }
  const heroes = heroTable(ctx.config);
  const cfg = heroes[String(id)];
  if (!cfg || toInt(cfg.b2a3se_id, 0) !== id) {
    return result("hero", false, `英雄 ID ${id} 不存在于配置表 h4e5ro_cfg，可用 search [名称] 查询。`);
  }
  if (toInt(cfg.shield, 0) === 1) {
    return result("hero", false, `英雄 ${cfg.n2a3me || id}(ID:${id}) 为系统屏蔽/素材角色，不可直接发放。`);
  }

  let lv = 1;
  if (args[1] !== undefined) {
    const parsedLv = parseStrictPositiveInt(args[1]);
    if (parsedLv === null || parsedLv > MAX_HERO_LV) {
      return result("hero", false, `等级必须是 1~${MAX_HERO_LV} 的整数。`);
    }
    lv = parsedLv;
  }

  const firstStar = Math.max(1, toInt(cfg.s2t3ar_first, 1));
  const maxStar = Math.max(firstStar, toInt(cfg.s2t3ar_max, firstStar));
  let star = firstStar;
  let starNote = "";
  if (args[2] !== undefined) {
    const parsedStar = parseStrictPositiveInt(args[2]);
    if (parsedStar === null || parsedStar > maxStar) {
      return result("hero", false, `${cfg.n2a3me || id} 星级范围需在 ${firstStar}~${maxStar} 之间。`);
    }
    if (parsedStar < firstStar) {
      star = firstStar;
      starNote = `（初始最低 ${firstStar} 星，已自动调整）`;
    } else {
      star = parsedStar;
    }
  }

  const { core } = ensureCore(ctx.player, ctx.config);
  const cap = heroGridCap(ctx);
  if (core.heroes.list.length >= cap) {
    return result("hero", false, `英雄背包已满（${core.heroes.list.length}/${cap}），无法继续添加。`);
  }

  const hero = addHeroByBase(ctx.config, core, id, star);
  if (!hero) {
    return result("hero", false, `添加英雄 ${id} 失败。`);
  }
  hero.l2e3vel = lv;
  hero.f2c = heroPower(hero, ctx.config);
  savePlayer(ctx);

  const pushes = [];
  const hView = heroList(ctx);
  if (hView) pushes.push({ id: 12000, data: hView });
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  return result(
    "hero",
    true,
    `已添加英雄 ${cfg.n2a3me || id}(ID:${id}) Lv.${lv} ${star}星${starNote}，当前共 ${core.heroes.list.length}/${cap} 名`,
    pushes,
  );
}

function cmdHeroAll(ctx) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const cap = heroGridCap(ctx);
  const owned = new Set(core.heroes.list.map((h) => toInt(h.b2a3se_id, 0)));
  const playable = Object.values(heroTable(ctx.config))
    .filter((cfg) => cfg && toInt(cfg.b2a3se_id, 0) > 0 && toInt(cfg.shield, 0) !== 1)
    .sort((a, b) => toInt(a.b2a3se_id, 0) - toInt(b.b2a3se_id, 0));

  let added = 0;
  let skipped = 0;
  let hitCap = false;
  for (const cfg of playable) {
    const id = toInt(cfg.b2a3se_id, 0);
    if (owned.has(id)) {
      skipped++;
      continue;
    }
    if (core.heroes.list.length >= cap) {
      hitCap = true;
      break;
    }
    const hero = addHeroByBase(ctx.config, core, id, 0);
    if (hero) {
      owned.add(id);
      added++;
    }
  }

  const pushes = [];
  if (added > 0) {
    savePlayer(ctx);
    const hView = heroList(ctx);
    if (hView) pushes.push({ id: 12000, data: hView });
    const p11101 = safePlayerInfoPush(ctx);
    if (p11101) pushes.push(p11101);
  }
  const capNote = hitCap ? `（已达格子上限 ${cap}）` : "";
  return result(
    "heroall",
    true,
    `全英雄发放完成：新增 ${added} 名，跳过已拥有 ${skipped} 名${capNote}，当前共 ${core.heroes.list.length}/${cap} 名（已排除系统屏蔽/素材角色）`,
    pushes,
  );
}

function cmdLevel(ctx, command, args) {
  const { minLevel, maxLevel } = expTableInfo(ctx.config);
  if (args.length < 1) {
    return result(command, false, `用法：${command} [等级]（范围 ${minLevel}~${maxLevel}）`);
  }
  const lv = parseStrictPositiveInt(args[0]);
  if (lv === null || lv < minLevel || lv > maxLevel) {
    return result(command, false, `等级必须是 ${minLevel}~${maxLevel} 之间的整数。`);
  }
  const { core } = ensureCore(ctx.player, ctx.config);
  const oldLv = Math.max(1, toInt(ctx.player.level, 1));
  ctx.player.level = lv;
  core.currency.e2x3p = 0;
  const taskChanged = refreshMainTaskDerived(ctx, { save: false });
  savePlayer(ctx);

  const pushes = [];
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  if (taskChanged) {
    const gView = guideTaskList(ctx);
    if (gView) pushes.push({ id: 16030, data: gView });
  }
  return result(command, true, `玩家等级已从 Lv.${oldLv} 设为 Lv.${lv}（当前经验已归零）`, pushes);
}

function cmdExp(ctx, args) {
  if (args.length < 1) {
    return result("exp", false, `用法：exp [数量]（范围 1~${MAX_CURRENCY_ADD}）`);
  }
  const rawAmt = parseStrictPositiveInt(args[0]);
  if (rawAmt === null) {
    return result("exp", false, "经验数量必须是正整数。用法：exp [数量]");
  }
  const amount = Math.min(rawAmt, MAX_CURRENCY_ADD);
  const { core } = ensureCore(ctx.player, ctx.config);
  const { rows, maxLevel } = expTableInfo(ctx.config);
  const oldLv = Math.max(1, toInt(ctx.player.level, 1));
  let level = oldLv;
  let exp = Math.min(MAX_CURRENCY_TOTAL, Math.max(0, toInt(core.currency.e2x3p, 0)) + amount);
  while (level < maxLevel) {
    const row = rows[String(level)];
    if (!row) break;
    const need = Math.max(1, toInt(row.e2x3p, 0));
    if (exp < need) break;
    exp -= need;
    level += 1;
  }
  ctx.player.level = level;
  core.currency.e2x3p = exp;
  const taskChanged = refreshMainTaskDerived(ctx, { save: false });
  savePlayer(ctx);

  const pushes = [];
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  if (taskChanged) {
    const gView = guideTaskList(ctx);
    if (gView) pushes.push({ id: 16030, data: gView });
  }
  const lvNote = level > oldLv ? `，升级 Lv.${oldLv}→Lv.${level}` : "";
  return result("exp", true, `已增加魔王经验 +${amount}${lvNote}，当前 Lv.${level} 经验:${exp}`, pushes);
}

function cmdStage(ctx, args) {
  if (args.length < 1) {
    return result("stage", false, "用法：stage [关卡ID]（例：stage 101001，可在 m4a5in_guard_cfg 查询）");
  }
  const id = parseStrictPositiveInt(args[0]);
  if (id === null) {
    return result("stage", false, "关卡 ID 必须是正整数。用法：stage [关卡ID]");
  }
  const guards = guardRows(ctx.config);
  const row = guards[String(id)];
  if (!row) {
    return result("stage", false, `主线关卡 ${id} 不存在于配置表 m4a5in_guard_cfg。`);
  }
  const { st } = ensureMainlineState(ctx.player);
  const oldGuard = toInt(st.guard, 0);
  const cityId = Math.max(1, toInt(row.c2i3ty_id, 1));
  const chapterId = Math.max(1, toInt(row.c2h3apter_id, 1));
  const lastOfCh = lastGuardOfChapter(guards, chapterId);
  st.guard = id;
  st.city = cityId;
  st.chapter = id >= lastOfCh ? chapterId : Math.max(0, chapterId - 1);

  const taskChanged = refreshMainTaskDerived(ctx, { save: false });
  syncGuideTriggers(ctx, { send: false });
  savePlayer(ctx);

  const pushes = [];
  pushes.push({ id: 16000, data: mainlineView(ctx) });
  if (taskChanged) {
    const gView = guideTaskList(ctx);
    if (gView) pushes.push({ id: 16030, data: gView });
  }
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  return result(
    "stage",
    true,
    `主线进度已从 ${oldGuard} 设为 ${id}（${row.n2a3me || `第${chapterId}章`}，城市${cityId}，已完成章节${st.chapter}）`,
    pushes,
  );
}

function cmdMail(ctx, args) {
  if (args.length < 2) {
    return result("mail", false, "用法：mail [标题] [内容] [ID:数量,...]（含空格请加引号）");
  }
  const title = String(args[0]).trim().slice(0, MAX_MAIL_TITLE);
  const content = String(args[1]).trim().slice(0, MAX_MAIL_CONTENT);
  if (!title || !content) {
    return result("mail", false, "邮件标题与内容均不能为空。");
  }

  const assets = [];
  const items = [];
  const summary = [];
  if (args[2] !== undefined && String(args[2]).trim() !== "") {
    const parts = String(args[2]).split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > MAX_MAIL_ATTACHMENTS) {
      return result("mail", false, `单封邮件附件最多 ${MAX_MAIL_ATTACHMENTS} 项。`);
    }
    for (const part of parts) {
      const seg = part.split(":");
      if (seg.length !== 2) {
        return result("mail", false, `附件格式错误「${part}」，应为 ID:数量（逗号分隔）。`);
      }
      const id = parseStrictPositiveInt(seg[0]);
      const count = parseStrictPositiveInt(seg[1]);
      if (id === null || count === null) {
        return result("mail", false, `附件数值非法「${part}」，ID 与数量须为正整数。`);
      }
      const cfg = itemConfig(ctx.config, id);
      if (!cfg) {
        return result("mail", false, `附件 ID ${id} 不存在于配置表 i4t5em_cfg。`);
      }
      if (CURRENCY_NAMES[id]) {
        const clamped = Math.min(count, MAX_CURRENCY_ADD);
        assets.push({ t2y3pe: id, v2a3l: clamped });
        summary.push(`${cfg.n2a3me || id}x${clamped}`);
      } else {
        const clamped = Math.min(count, MAX_ITEM_ADD);
        items.push({ b2a3se_id: id, b2i3nd: 1, n2u3m: clamped, e2x3attr: [] });
        summary.push(`${cfg.n2a3me || id}x${clamped}`);
      }
    }
  }

  const { core } = ensureCore(ctx.player, ctx.config);
  const now = serverNowOf(ctx);
  if (!Number.isInteger(core.mails.nextId) || core.mails.nextId < 1) {
    core.mails.nextId = core.mails.list.length + 1;
  }
  const mailId = `m${core.mails.nextId++}`;
  core.mails.list.push({
    i2d: mailId,
    s2t3atus: 0,
    s2e3nd_time: now,
    e2x3pir_time: now + 30 * 24 * 3600,
    t2i3tle: title,
    c2o3ntent: content,
    a2s3sets: assets,
    i2t3em: items,
    c2o3llect_status: 0,
    f2r3om_player_id: "0~0",
    f2r3om_name: GM_BOT_NAME,
    t2y3pe: 1,
    i2c3on: 0,
  });
  savePlayer(ctx);

  const pushes = [];
  const mView = mailList(ctx);
  if (mView) pushes.push({ id: 11401, data: mView });
  pushes.push({ id: 11499, data: { m2s3g: "收到新邮件" } });
  const attText = summary.length ? `，附件：${summary.join("、")}` : "";
  return result("mail", true, `已发送邮件「${title}」(ID:${mailId})${attText}`, pushes);
}

function cmdBag(ctx) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const items = core.bag.items;
  const cap = toInt(core.bag.capacity, 1000);
  if (items.length === 0) {
    return result("bag", true, `背包为空（0/${cap}）`);
  }
  const limit = 20;
  const lines = items.slice(0, limit).map(
    (it) => `${it.b2a3se_id} ${itemName(ctx.config, it.b2a3se_id)} x${it.n2u3m}`,
  );
  const more = items.length > limit ? `\n...其余 ${items.length - limit} 格未展开` : "";
  return result("bag", true, `【背包 ${items.length}/${cap}】\n${lines.join("\n")}${more}`);
}

function cmdSearch(ctx, args) {
  const kw = args.join(" ").trim();
  if (!kw) {
    return result("search", false, "用法：search [关键词或ID]（可同时搜索英雄与道具）");
  }
  const kwLower = kw.toLowerCase();
  const isNum = /^\d+$/.test(kw);

  const heroHits = [];
  for (const cfg of Object.values(heroTable(ctx.config))) {
    if (!cfg || toInt(cfg.b2a3se_id, 0) <= 0 || toInt(cfg.shield, 0) === 1) continue;
    const idStr = String(cfg.b2a3se_id);
    const name = String(cfg.n2a3me || "");
    if ((isNum && idStr === kw) || name.toLowerCase().includes(kwLower)) {
      heroHits.push(`${idStr} ${name}`);
      if (heroHits.length >= 10) break;
    }
  }

  const itemHits = [];
  const goods = readConfig(ctx.config, "i4t5em_cfg")?.g2o3odsData || {};
  for (const cfg of Object.values(goods)) {
    if (!cfg || toInt(cfg.b2a3se_id, 0) <= 0) continue;
    const idStr = String(cfg.b2a3se_id);
    const name = String(cfg.n2a3me || "");
    if ((isNum && idStr === kw) || name.toLowerCase().includes(kwLower)) {
      const tag = CURRENCY_NAMES[toInt(cfg.b2a3se_id, 0)] ? "[货币]" : "";
      itemHits.push(`${idStr} ${name}${tag}`);
      if (itemHits.length >= 15) break;
    }
  }

  if (heroHits.length === 0 && itemHits.length === 0) {
    return result("search", true, `未找到包含「${kw}」的英雄或道具。`);
  }
  const parts = [];
  if (heroHits.length > 0) parts.push(`【英雄】\n${heroHits.join("\n")}`);
  if (itemHits.length > 0) parts.push(`【道具】\n${itemHits.join("\n")}`);
  return result("search", true, parts.join("\n"));
}

function cmdDelItem(ctx, args) {
  if (args.length < 1) {
    return result("delitem", false, "用法：delitem [道具ID] [数量=1|all]");
  }
  const id = parseStrictPositiveInt(args[0]);
  if (id === null) {
    return result("delitem", false, "道具 ID 必须是正整数。用法：delitem [道具ID] [数量=1|all]");
  }
  const { core } = ensureCore(ctx.player, ctx.config);
  const held = bagCount(core, id);
  if (held <= 0) {
    return result("delitem", false, `背包中没有道具 ${id}（${itemName(ctx.config, id)}）。`);
  }

  let removeNum = 1;
  if (args[1] !== undefined) {
    if (args[1].toLowerCase() === "all") {
      removeNum = held;
    } else {
      const parsed = parseStrictPositiveInt(args[1]);
      if (parsed === null) {
        return result("delitem", false, "数量必须是正整数或 all。用法：delitem [道具ID] [数量=1|all]");
      }
      if (parsed > held) {
        return result("delitem", false, `${itemName(ctx.config, id)}(ID:${id}) 数量不足：当前仅持有 ${held}。`);
      }
      removeNum = parsed;
    }
  }

  const before = core.bag.items
    .filter((it) => toInt(it.b2a3se_id, 0) === id)
    .map((it) => ({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) }));
  if (!removeBagByBase(core, id, removeNum)) {
    return result("delitem", false, `移除道具 ${id} 失败。`);
  }
  savePlayer(ctx);

  const afterSet = new Set(core.bag.items.map((it) => toInt(it.i2d, 0)));
  const removed = before.filter((e) => !afterSet.has(e.i2d));
  const changed = core.bag.items.filter((it) => toInt(it.b2a3se_id, 0) === id);
  const bType = bagTypeForBase(id, ctx.config);
  const pushes = [];
  if (removed.length > 0) pushes.push(safeBagRemovePush(bType, removed));
  if (changed.length > 0) pushes.push(safeBagPush(bType, changed));
  return result("delitem", true, `已移除 ${itemName(ctx.config, id)}(ID:${id}) -${removeNum}，剩余：${bagCount(core, id)}`, pushes);
}

function cmdClearBag(ctx) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const removedByType = new Map();
  const count = core.bag.items.length;
  if (count === 0) {
    return result("clearbag", true, "背包本就为空。");
  }
  for (const it of core.bag.items) {
    const t = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
    if (!removedByType.has(t)) removedByType.set(t, []);
    removedByType.get(t).push({ i2d: toInt(it.i2d, 0), b2a3se_id: toInt(it.b2a3se_id, 0) });
  }
  core.bag.items = [];
  savePlayer(ctx);

  const pushes = [];
  for (const [t, list] of removedByType) {
    pushes.push(safeBagRemovePush(t, list));
  }
  return result("clearbag", true, `已清空背包（共移除 ${count} 格道具）。`, pushes);
}

function cmdResetDaily(ctx) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const act = core.tasks.activity;
  act.dayKey = todayKey(serverNowOf(ctx));
  act.progress = {};
  act.claimed = {};
  act.active = 0;

  const { st } = ensureMainlineState(ctx.player);
  if (st && st.hangUp) {
    st.hangUp.freeUsed = 0;
    st.hangUp.paidUsed = 0;
    st.hangUp.doneCount = 0;
    st.hangUp.fastCount = 0;
  }

  if (core.rank && typeof core.rank === "object") {
    core.rank.likedByType = {};
  }

  // 重新生成当日任务视图（会自动完成登录任务并保存）
  const actView = activityTaskList(ctx);
  savePlayer(ctx);
  const pushes = [];
  if (actView) pushes.push({ id: 16100, data: actView });
  return result("resetdaily", true, "已重置你的每日活跃任务、快速挂机次数与每日点赞计数（不影响其他玩家）。", pushes);
}

function cmdTime(ctx) {
  const now = serverNowOf(ctx);
  const shifted = now + UTC8_OFFSET_SEC;
  const dayIdx = Math.floor(shifted / 86400);
  const nextDailySec = (dayIdx + 1) * 86400 - UTC8_OFFSET_SEC;
  const dow = (dayIdx + 3) % 7; // 0=Mon..6=Sun
  const nextMondayIdx = dayIdx + (7 - dow);
  const nextWeeklySec = nextMondayIdx * 86400 - UTC8_OFFSET_SEC;
  return result(
    "time",
    true,
    `服务器时间：${formatUtc8(now)}\n` +
    `下次日重置：${formatUtc8(nextDailySec)}（${formatCountdown(nextDailySec - now)}后）\n` +
    `下次周重置：${formatUtc8(nextWeeklySec)}（${formatCountdown(nextWeeklySec - now)}后）`,
  );
}

function cmdProsperity(ctx) {
  const { core } = ensureCore(ctx.player, ctx.config);
  const now = serverNowOf(ctx);
  const s = buildCitySummary(ctx, now);
  return result(
    "prosperity",
    true,
    `【主城繁荣度】建筑汇总：${s.prosperity} | 货币字段：${toInt(core.currency.prosperity, 0)}\n` +
    `领地等级：Lv.${s.officerLv} | 已放置建筑：${s.total}座 | 施工中：${s.working} | 待修复：${s.toRepair}`,
  );
}

function cmdFinishBuild(ctx) {
  const r = ensureCityState(ctx.player);
  const city = r && r.city;
  if (!city || !Array.isArray(city.buildings)) {
    return result("finishbuild", false, "当前尚未初始化主城建筑数据。");
  }
  const now = serverNowOf(ctx);
  const t = cityTables(ctx.config);
  const initPrev = initArchPrevOutput(t);
  let finished = 0;
  for (const b of city.buildings) {
    const raw = toInt(b.state, 0);
    const eff = effectiveState(b, now);
    const needsFinish = isWorkingState(eff)
      || eff === ARCH_STATE.REPAIR_END
      || eff === ARCH_STATE.BUILD_END
      || eff === ARCH_STATE.UPGRADE_END;
    if (!needsFinish) continue;
    const from = b.pending_from !== undefined
      ? toInt(b.pending_from, 0)
      : (raw === ARCH_STATE.REPAIRING || raw === ARCH_STATE.REPAIR_END
        ? ARCH_STATE.TO_REPAIR
        : raw === ARCH_STATE.BUILDING || raw === ARCH_STATE.BUILD_END
          ? ARCH_STATE.BUILDING
          : ARCH_STATE.USE);
    const target = b.pending_target !== undefined
      ? toInt(b.pending_target, 0)
      : (from === ARCH_STATE.BUILDING
        ? 1
        : from === ARCH_STATE.USE
          ? toInt(b.level, 0) + 1
          : Math.max(1, toInt(b.level, 0)));
    const row = levelRow(t, b.id, target) || {};
    finishWork(b, row, target, now, initPrev);
    finished++;
  }
  if (finished === 0) {
    return result("finishbuild", true, "当前没有建造/修复/升级中的建筑。");
  }
  savePlayer(ctx);
  const pushes = [
    { id: 13311, data: { archs: cityView(city, now) } },
    { id: 13307, data: cityMeta(ctx, city, now) },
  ];
  const p11101 = safePlayerInfoPush(ctx);
  if (p11101) pushes.push(p11101);
  return result("finishbuild", true, `已立即完成 ${finished} 座建筑的建造/修复/升级。`, pushes);
}

/**
 * 判断指定账号在当前 runtimeSettings 下是否允许使用 GM 指令。
 */
export function isGmAllowedFor(account, runtimeSettings) {
  if (runtimeSettings?.gmEnabled === false) return false;
  const allowForUser = typeof account?.allowGm === "boolean"
    ? account.allowGm
    : (runtimeSettings?.defaultAllowNewUsers ?? true);
  return allowForUser !== false;
}

/**
 * 执行一条 GM 指令。
 * @param {object} ctx - 派发上下文（需包含 player、store、config，可选 send/push/serverNow/account/runtimeSettings）
 * @param {string} rawMsg - 玩家输入文本（支持可选 / 或 ! 前缀，大小写不敏感）
 * @param {{ push?: boolean }} [opts] - push=true 时通过 ctx.send ?? ctx.push 主动发送 pushes
 * @returns {{ handled: true, ok: boolean, command: string, reply: string, pushes: Array<{id: number, data: object}> }}
 */
export function executeGmCommand(ctx, rawMsg, { push = true } = {}) {
  const { command, args } = parseArgs(rawMsg);
  if (ctx?.runtimeSettings?.gmEnabled === false) {
    return result(command, false, "管理员已关闭服务端指令功能");
  }
  const allowForUser = typeof ctx?.account?.allowGm === "boolean"
    ? ctx.account.allowGm
    : (ctx?.runtimeSettings?.defaultAllowNewUsers ?? true);
  if (allowForUser === false) {
    return result(command, false, "管理员已禁止你使用指令");
  }
  if (!command) {
    return result("", false, "请输入指令，发送 help 查看全部可用指令。");
  }

  // 不依赖 player 的查询指令
  if (command === "help" || command === "h" || command === "?") {
    return cmdHelp(args);
  }
  if (command === "time") {
    return cmdTime(ctx);
  }
  if (command === "search") {
    return cmdSearch(ctx, args);
  }

  if (!ctx || !ctx.player) {
    return result(command, false, "未进入角色，无法执行指令。");
  }

  let res;
  switch (command) {
    case "status":
    case "info":
      res = cmdStatus(ctx);
      break;
    case "gold":
    case "diamond":
      res = cmdCurrency(ctx, command, 1, "星钻", args);
      break;
    case "coin":
      res = cmdCurrency(ctx, command, 2, "金币", args);
      break;
    case "item":
    case "give":
      res = cmdItem(ctx, command, args);
      break;
    case "hero":
      res = cmdHero(ctx, args);
      break;
    case "heroall":
      res = cmdHeroAll(ctx);
      break;
    case "lv":
    case "level":
      res = cmdLevel(ctx, command, args);
      break;
    case "exp":
      res = cmdExp(ctx, args);
      break;
    case "stage":
      res = cmdStage(ctx, args);
      break;
    case "mail":
      res = cmdMail(ctx, args);
      break;
    case "bag":
      res = cmdBag(ctx);
      break;
    case "delitem":
      res = cmdDelItem(ctx, args);
      break;
    case "clearbag":
      res = cmdClearBag(ctx);
      break;
    case "resetdaily":
      res = cmdResetDaily(ctx);
      break;
    case "prosperity":
      res = cmdProsperity(ctx);
      break;
    case "finishbuild":
      res = cmdFinishBuild(ctx);
      break;
    default:
      res = result(command, false, `未知指令「${command}」，发送 help 查看可用指令。`);
      break;
  }

  if (push && res.pushes.length > 0) {
    emitPushes(ctx, res.pushes);
  }
  return res;
}
