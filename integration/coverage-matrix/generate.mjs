#!/usr/bin/env node
// 生成协议覆盖矩阵与语义参考：
//   node integration/coverage-matrix/generate.mjs
// 产物（同目录）：
//   coverage-matrix.json      1502 个 c1tos2 id 的完整矩阵（含 usageSnippet 摘要）
//   coverage-matrix.md        统计 + 未实现清单（按组）
//   group-guide.md            四组高价值协议语义参考（源码片段/字段/模块依据）
//   registration-export.json  服务端实际注册表的原始导出（B2 证据）
//
// 数据源（只读）：_meta/xkpro.decoded.json、integration/protocol-usage.json、
// integration/protocol-usage/group-assignment.json、客户端主 bundle、private-server 注册表。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectCoverage } from "../../private-server/src/tools/coverage-export.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, ".."));
const SERVER_ROOT = path.join(ROOT, "private-server");
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json");
const USAGE_PATH = path.join(ROOT, "integration", "protocol-usage.json");
const GROUP_PATH = path.join(ROOT, "integration", "protocol-usage", "group-assignment.json");
const BUNDLE_PATH = path.join(PROJECT_ROOT, "app", "src", "bundle-scripts", "main", "index.71f58.js");
const OUT_DIR = __dirname;
const TOP_N = 12;
const STATUS_ORDER = ["implemented", "partial", "stub", "unhandled"];
const GROUPS = ["core", "battle", "social", "economy"];

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const normName = (n) => String(n).replace(/\d+/g, "");
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tableCell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const protoRaw = readJson(PROTO_PATH);
const usageRaw = readJson(USAGE_PATH);
const groupRaw = readJson(GROUP_PATH);
const bundle = fs.readFileSync(BUNDLE_PATH, "utf8");

// ---------------------------------------------------------------------------
// 1. 真实注册表（coverage-export.js 负责容错执行 registerAll）
// ---------------------------------------------------------------------------
const exportData = await collectCoverage({
  projectRoot: PROJECT_ROOT,
  serverRoot: SERVER_ROOT,
  protocolPath: PROTO_PATH,
  usagePath: USAGE_PATH,
  groupPath: GROUP_PATH,
  log: (...a) => process.stderr.write(a.join(" ") + "\n"),
});
fs.writeFileSync(path.join(OUT_DIR, "registration-export.json"), JSON.stringify(exportData, null, 2) + "\n");

// ---------------------------------------------------------------------------
// 2. 基础映射：分组 / 字段 / 控制器 / 模块
// ---------------------------------------------------------------------------
const groupOf = new Map();
for (const [g, ids] of Object.entries(groupRaw.groups || {})) {
  for (const id of ids || []) groupOf.set(Number(id), g);
}
for (const id of groupRaw.ws_auth || []) groupOf.set(Number(id), "ws_auth");

const normFields = new Map();
const rawFieldSummary = (fields) =>
  (fields || []).map((f) =>
    f.type === "array" ? `${f.name}:array<${(f.fields || []).map((x) => x.name).join(",")}>` : `${f.name}:${f.type}`,
  );
function getNormFields(id) {
  if (normFields.has(id)) return normFields.get(id);
  const set = new Set();
  const walk = (fsx) => {
    for (const f of fsx || []) {
      set.add(normName(f.name));
      if (f.fields) walk(f.fields);
    }
  };
  walk(protoRaw.c1tos2[String(id)]);
  walk(protoRaw.s1toc2[String(id)]);
  normFields.set(id, set);
  return set;
}

// 从客户端 bundle 的 bc1ToSer / bc1ZcNet / bc1zcMes(id) 出现位置反推所属模块。
const moduleOf = new Map();
{
  const markers = [];
  const reM = /System\.register\("chunks:\/\/\/_virtual\/([^"]+)"/g;
  let m;
  while ((m = reM.exec(bundle))) markers.push({ pos: m.index, name: m[1] });
  const reId = /\bbc1(?:ToSer|ZcNet|zcMes)\(\s*(\d+)/g;
  while ((m = reId.exec(bundle))) {
    const id = Number(m[1]);
    if (!protoRaw.c1tos2[String(id)]) continue;
    let lo = 0;
    let hi = markers.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (markers[mid].pos <= m.index) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const mod = idx >= 0 ? markers[idx].name : "?";
    if (!moduleOf.has(id)) moduleOf.set(id, new Map());
    const mm = moduleOf.get(id);
    mm.set(mod, (mm.get(mod) || 0) + 1);
  }
}
function getModules(id) {
  return [...(moduleOf.get(id) || new Map()).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const controllerCache = new Map();
function getControllers(id) {
  if (controllerCache.has(id)) return controllerCache.get(id);
  const counts = new Map();
  const re = /\b([A-Z][A-Za-z0-9_]{2,40})\b/g;
  for (const entry of usageRaw[String(id)] || []) {
    if (!Array.isArray(entry)) continue;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(String(entry[1] || "")))) {
      if (/(Ctrl|Mdl|View|Const|Item|Mgr|Sys|Com|UI)$/.test(m[1])) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
    }
  }
  const out = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  controllerCache.set(id, out);
  return out;
}

const usageKindCache = new Map();
function getUsageKinds(id) {
  if (usageKindCache.has(id)) return usageKindCache.get(id);
  const counts = {};
  for (const entry of usageRaw[String(id)] || []) {
    if (!Array.isArray(entry)) continue;
    const k = String(entry[0] || "unknown");
    counts[k] = (counts[k] || 0) + 1;
  }
  usageKindCache.set(id, counts);
  return counts;
}

// ---------------------------------------------------------------------------
// 3. 语义主题字典（字段名已去掉混淆数字；模块名来自 bundle）
// ---------------------------------------------------------------------------
const TOPICS = {
  core: [
    {
      key: "player", label: "玩家/角色/主城",
      strong: ["player_name", "player_level", "player_lev", "player_sex", "career", "realm", "skinid", "skin_id", "fashion_id", "fashion_list", "vip_lev", "title_id", "player_show", "player_officer", "player_fc", "player_list", "player_ids", "open_time"],
      common: ["player_id", "uid", "level", "exp", "name", "sex", "title", "power"],
      controllers: ["MainCityCtrl", "Bc1cPlayerC", "PlayerCtrl"],
      modules: [/player|maincity|cmctrl|bc1cplayer|cityctrl|guide/i],
      snip: ["player"],
    },
    {
      key: "bag", label: "背包/物品",
      strong: ["bag", "item_num", "item_list", "item_base_id", "item_bid", "item_gain", "items", "item_had", "old_items", "item_loss", "silk_bag"],
      common: ["item_id", "item"],
      controllers: ["BagCtrl"],
      modules: [/bag/i],
      snip: ["bag"],
    },
    {
      key: "currency", label: "货币/资源",
      strong: ["gold_num", "total_gold", "gold_loss", "gold_mop_num", "dmoney", "stage_gold", "stage_diamond", "cost_coin", "gain_coin", "charge_gold", "gold", "coin", "money", "diamond", "silver", "gold_times", "is_use_gold"],
      common: ["exp"],
      controllers: [],
      modules: [/money|currency|resource/i],
      snip: ["gold", "coin", "diamond"],
    },
    {
      key: "task", label: "任务",
      strong: ["task_id", "task_list", "task_info", "task_type", "task_val", "task_status", "task_gain", "all_task_list", "main_task"],
      common: ["task"],
      controllers: ["TaskCtrl", "MainTaskCtrl"],
      modules: [/task/i],
      snip: ["task"],
    },
    {
      key: "mail", label: "邮件",
      strong: ["mail_id", "mail_list", "mails", "mail_count"],
      common: ["mail"],
      controllers: ["MailCtrl"],
      modules: [/mail/i],
      snip: ["mail"],
    },
    {
      key: "hero", label: "英雄",
      strong: ["hero_id", "hero_list", "hero_base_id", "hero_bid", "hero_lev", "hero_realm", "hero_status", "hero_select", "hero_turn", "hero_chip", "hero_num", "hero_total", "hero_pos", "hero_count", "hero_ids", "hero_exp", "hero_fc", "heros"],
      common: ["hero"],
      controllers: ["HeroCtrl"],
      modules: [/hero/i],
      snip: ["hero"],
    },
    {
      key: "equip", label: "装备",
      strong: ["gear_id", "gear_list", "gear_pos", "gear_star", "gear_lev", "gear_fc", "gear_tj", "gear_crystal", "equip_list", "equip_id", "equip_pos", "equip_ids", "equip_events", "equip_fc", "dragon_equip_list", "jx_id", "jx_list", "jx_star"],
      common: ["gear", "equip"],
      controllers: ["GearCtrl", "EquipCtrl"],
      modules: [/gear|equip/i],
      snip: ["gear", "equip"],
    },
  ],
  battle: [
    {
      key: "battle", label: "战斗/结算",
      strong: ["battle_type", "battle_status", "battle_times", "battle_sec", "battle_cd", "round_max", "round_end", "hurt", "anger", "maphp", "is_die", "camp", "stand", "replay_id", "skill_id", "buff_id", "buff_list", "lover_units", "target_value", "is_skip", "is_battle_skip", "battle_status_end_time"],
      common: ["battle", "result", "heros"],
      controllers: ["BattleCtrl", "FightCtrl"],
      modules: [/battle|fight/i],
      snip: ["battle", "fight", "round"],
    },
    {
      key: "stage", label: "关卡/副本",
      strong: ["stage_id", "stage_list", "stage_step", "stage_end", "stage_honour", "star_stage", "dun_id", "dun_type", "dun_layer", "dun_stage_id", "dun_stage_list", "dun_reward", "boss_id", "boss_list", "boss_base", "boss_reward", "boss_start_time", "boss_end_time", "boss_next_time", "my_stage_id", "now_stage", "last_max_stage", "record_id"],
      common: ["stage", "boss", "star", "step", "limit", "dun"],
      controllers: ["BdgnCtrl", "FieldCtrl", "PeakCtrl", "GuardCtrl", "GuardJzCtrl", "DmblCtrl"],
      modules: [/stage|dun|bdgn|field|guard|dmbl|expedition|kingwar|holyland|peak/i],
      snip: ["stage", "boss", "dun"],
    },
    {
      key: "arena", label: "竞技场",
      strong: ["arena_rank", "arena_max_rank", "arena_guard_coin", "tar_player_id", "tar_player_name", "buy_challenge_times", "fight_times"],
      common: ["arena", "rank", "enemy_rank", "self_rank", "rank_list"],
      controllers: ["ArenaCtrl"],
      modules: [/arena/i],
      snip: ["arena", "challenge"],
    },
    {
      key: "bossbeast", label: "Boss/异兽/爬塔",
      strong: ["beast_id", "beast_star", "beast_lev", "beast_pos", "beast_list", "beast_fc", "godbeast_id", "godbeast_fc", "tower_id", "boss_list", "boss_reward"],
      common: ["beast", "tower", "boss"],
      controllers: ["BeastCtrl", "TowerCtrl"],
      modules: [/beast|tower|boss|godbeast/i],
      snip: ["beast", "tower"],
    },
  ],
  social: [
    {
      key: "guild", label: "公会/联盟",
      strong: ["guild_id", "guild_name", "guild_list", "guild_post", "guild_pos", "guild_rank", "guild_lev", "guild_flag", "guild_fc", "guild_donate", "guild_mem_num", "guild_srv_id", "guild_score", "guild_kj_list", "guild_log_list", "guild_invite_list", "guild_race_coin", "union_id", "union_name", "union_lev", "union_flag", "union_notice", "union_post", "union_mem_num", "union_donate", "union_exp", "union_fc", "union_coin", "union_count", "union_mail_count", "union_guild_num"],
      common: ["guild", "union", "officer"],
      controllers: ["UnionCtrl", "GuildCtrl"],
      modules: [/guild|union/i],
      snip: ["guild", "union"],
    },
    {
      key: "friend", label: "好友",
      strong: ["friend_lev", "friend_spot", "friend_list", "friend_exp", "friend_gain", "frd_list", "relation", "interact_list", "lover_units"],
      common: ["friend", "frd", "player_list"],
      controllers: ["FriendCtrl", "FrdCtrl"],
      modules: [/friend|frd/i],
      snip: ["friend", "frd"],
    },
    {
      key: "chat", label: "聊天",
      strong: ["chat", "chat_list", "chat_msg", "msg_list", "room", "channel"],
      common: ["msg"],
      controllers: ["ChatCtrl", "kwchat"],
      modules: [/chat/i],
      snip: ["chat", "kwchat"],
    },
    {
      key: "rank", label: "排行榜",
      strong: ["rank", "rank_list", "rank_pos", "rank_val", "rank_ratio", "rank_award_list", "self_rank", "my_rank", "cur_rank", "old_rank", "last_rank", "max_rank", "min_rank", "enemy_rank", "atk_rank", "def_rank", "arena_rank", "guild_rank", "player_rank", "rank_gain", "active_rank", "realm_rank_pos", "self_old_rank", "self_now_rank", "aid_rank_list", "team_score"],
      common: ["rank", "score"],
      controllers: ["RankCtrl"],
      modules: [/rank/i],
      snip: ["rank"],
    },
    {
      key: "team", label: "队伍/联合作战/世界",
      strong: ["team_id", "team_num", "max_team_num", "teams", "world_lev", "world_count", "aid_player_info", "aid_rank_list", "sworn_team_id", "team_score"],
      common: ["team", "world"],
      controllers: ["FworldCtrl", "TeamCtrl", "ArmyCtrl"],
      modules: [/team|fworld|world|army/i],
      snip: ["team", "world"],
    },
  ],
  economy: [
    {
      key: "shop", label: "商店/购买",
      strong: ["shop_id", "shop_list", "shop_level", "shop_pos", "shop_info", "shop_events", "shops", "goods", "buy_times", "buy_num", "buy_list", "buy_ids", "buy_state", "buy_count", "buy_statue", "buy_status", "buy_cost", "buy_exp", "buy_time", "buy_sec", "buy_lev", "buy_end_sec", "left_buy_count", "left_buy_times", "buy_auto_times", "had_buy_count", "is_buy"],
      common: ["shop", "buy", "sell", "mall", "item_id", "price"],
      controllers: ["ShopCtrl", "MallCtrl"],
      modules: [/shop|mall|buy|market|store/i],
      snip: ["shop", "buy", "mall"],
    },
    {
      key: "gacha", label: "抽卡/招募",
      strong: ["wish_id", "wish_times", "ex_wish_times", "ex_wish_times_max", "today_wish", "next_wish_final", "is_open_wish", "recruit_count", "lottery_times", "gacha", "hero_token", "gold_stone", "draw_count", "draw_times"],
      common: ["recruit", "wish", "lottery", "draw", "gacha"],
      controllers: ["GachaCtrl", "WishCtrl", "RecruitCtrl"],
      modules: [/wish|recruit|gacha|lottery|draw/i],
      snip: ["wish", "recruit", "lottery", "gacha"],
    },
    {
      key: "activity", label: "活动",
      strong: ["activity_id", "activity_list", "act_id", "act_list", "act_time", "acttp", "active_lev", "active_sec", "active_tj", "active_rank", "event_id", "yh_active", "yh_level", "yh_level_status"],
      common: ["activity", "act", "active", "event"],
      controllers: ["ActivityCtrl", "ActCtrl"],
      modules: [/^act|act(ctrl|mdl|const|view|order|item|mn|sys|rew|rank|wel)|activity/i],
      snip: ["activity", "act"],
    },
    {
      key: "sign", label: "签到",
      strong: ["is_sign", "week_sign", "final_sign", "join_sign", "auto_sign", "sign_list", "sign_day", "sign_count", "sign"],
      common: [],
      controllers: ["SignCtrl"],
      modules: [/sign/i],
      snip: ["sign"],
    },
    {
      key: "charge", label: "充值/订单/支付",
      strong: ["charge_id", "charge_exp", "charge_val", "charge_gold", "is_charge", "acc_charge", "today_charge", "daily_charged", "pay_count", "paymax", "pay_award", "pay_fast_use_times", "use_pay_count", "usepaycount", "is_get_charge", "order_id", "charge_times", "vip_exp"],
      common: ["charge", "order", "pay", "gold", "vip"],
      controllers: ["ChargeCtrl", "OrderCtrl", "FChargeCtrl"],
      modules: [/charge|pay|order/i],
      snip: ["charge", "order", "pay"],
    },
    {
      key: "gift", label: "礼包/福利/奖励",
      strong: ["gift_id", "gift", "award", "reward", "pay_award", "activity_gift", "online_award"],
      common: ["gift", "award", "reward"],
      controllers: ["GiftCtrl"],
      modules: [/gift|welfare|award/i],
      snip: ["gift", "award", "reward"],
    },
  ],
};
// 预编译片段关键词正则。
for (const topics of Object.values(TOPICS)) {
  for (const t of topics) t.snipRes = t.snip.map((k) => new RegExp("\\b" + esc(k), "i"));
}

function classifyWith(id, topics) {
  const fields = getNormFields(id);
  const modules = getModules(id);
  const controllers = getControllers(id);
  const snippetText = (usageRaw[String(id)] || []).map((e) => (Array.isArray(e) ? e[1] || "" : "")).join(" ").toLowerCase();
  const out = [];
  for (const t of topics) {
    let score = 0;
    const evidence = [];
    const modHits = modules.map(([n]) => n).filter((n) => t.modules.some((r) => r.test(n)));
    if (modHits.length) {
      score += Math.min(8, 4 * modHits.length);
      evidence.push("模块 " + modHits.slice(0, 2).join(","));
    }
    const strongHits = t.strong.filter((x) => fields.has(x));
    if (strongHits.length) {
      score += Math.min(12, 4 * strongHits.length);
      evidence.push("字段 " + strongHits.slice(0, 4).join(","));
    }
    const commonHits = t.common.filter((x) => fields.has(x));
    if (commonHits.length) {
      score += Math.min(2, commonHits.length);
      if (!strongHits.length) evidence.push("字段 " + commonHits.slice(0, 4).join(","));
    }
    const ctrlHits = t.controllers.filter((x) => controllers.includes(x));
    if (ctrlHits.length) {
      score += Math.min(10, 5 * ctrlHits.length);
      evidence.push("控制器 " + ctrlHits.slice(0, 2).join(","));
    }
    const snipHits = t.snip.filter((_, i) => t.snipRes[i].test(snippetText));
    if (snipHits.length) {
      score += Math.min(3, snipHits.length);
      evidence.push("片段 " + snipHits.slice(0, 3).join(","));
    }
    if (score >= 4) out.push({ key: t.key, label: t.label, score, evidence });
  }
  return { tags: out, fields, modules, controllers, snippetText, usageKinds: getUsageKinds(id) };
}
function classify(id, group) {
  return classifyWith(id, TOPICS[group] || []);
}

// 所有 id 的语义分析（供矩阵 tags + group-guide 共用）。
const semantics = new Map();
for (const id of Object.keys(protoRaw.c1tos2).map(Number)) {
  semantics.set(id, classify(id, groupOf.get(id) || "unassigned"));
}
// 跨组语义：评估所有组的主题，用于发现“分组规则把某主题散到别的组”的情况。
const globalTags = new Map();
for (const id of Object.keys(protoRaw.c1tos2).map(Number)) {
  const tags = [];
  for (const g of GROUPS) {
    const r = classifyWith(id, TOPICS[g]);
    for (const tag of r.tags) tags.push({ group: g, key: tag.key, label: tag.label, score: tag.score });
  }
  globalTags.set(id, tags);
}

// ---------------------------------------------------------------------------
// 4. usageSnippet 摘要（围绕协议 id 截取片段）
// ---------------------------------------------------------------------------
function centerSnippet(text, id, max = 180) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const i = s.indexOf(String(id));
  if (i < 0) return s.length > max ? s.slice(0, max) + "…" : s;
  const half = Math.floor(max / 2);
  const start = Math.max(0, i - half);
  const end = Math.min(s.length, start + max);
  return (start > 0 ? "…" : "") + s.slice(start, end) + (end < s.length ? "…" : "");
}
function usageSnippetSummary(id) {
  const entries = (usageRaw[String(id)] || []).filter(Array.isArray);
  const picked = [];
  const order = ["call", "recv", "sendfn"];
  for (const kind of order) {
    const e = entries.find((x) => x[0] === kind);
    if (e) picked.push(`${kind}: ${centerSnippet(e[1], id)}`);
    if (picked.length >= 2) break;
  }
  if (!picked.length && entries.length) picked.push(`${entries[0][0]}: ${centerSnippet(entries[0][1], id)}`);
  return picked.join(" | ");
}

// ---------------------------------------------------------------------------
// 5. 写 JSON 矩阵
// ---------------------------------------------------------------------------
const idList = Object.keys(protoRaw.c1tos2).map(Number).sort((a, b) => a - b);
if (idList.length !== 1502) {
  throw new Error(`c1tos2 数量不是 1502: ${idList.length}`);
}
if (idList.includes(10003) || idList.includes(10001)) {
  throw new Error("异常：10001/10003 不应出现在 c1tos2");
}
const exportById = new Map(exportData.protocols.map((p) => [p.id, p]));

const rows = idList.map((id) => {
  const exp = exportById.get(id);
  const sem = semantics.get(id);
  const sFields = protoRaw.s1toc2[String(id)] || [];
  const responseSchema = {
    present: !!sFields.length || (protoRaw.s1toc2[String(id)] !== undefined),
    fieldCount: sFields.length,
    fields: rawFieldSummary(sFields),
  };
  return {
    id,
    group: groupOf.get(id) || "unassigned",
    status: exp.status,
    handlerPath: exp.path,
    note: exp.note,
    responseSchema,
    usageSnippet: usageSnippetSummary(id),
    csFields: rawFieldSummary(protoRaw.c1tos2[String(id)] || []),
    tags: sem.tags.map((t) => t.label),
    crossGroupTags: (globalTags.get(id) || []).filter((t) => t.group !== (groupOf.get(id) || "unassigned")).map((t) => ({ group: t.group, label: t.label })),
    controllers: sem.controllers.slice(0, 8),
    modules: sem.modules.slice(0, 4).map(([n]) => n),
    usageKinds: Object.keys(sem.usageKinds),
    registered: exp.registered,
  };
});

const counts = exportData.counts;
const matrix = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  note:
    "严格以 _meta/xkpro.decoded.json 的 c1tos2 为准（1502 条）。10003/10001 仅存在于 s1toc2，不在本矩阵；10003 由服务端在 10005 成功后主动推送。",
  source: {
    protocol: "<game-root>/_meta/xkpro.decoded.json",
    usage: "integration/protocol-usage.json",
    groupAssignment: "integration/protocol-usage/group-assignment.json",
    clientBundle: "<game-root>/app/src/bundle-scripts/main/index.71f58.js",
    registry: "private-server/src/tools/coverage-export.js (实际执行 codec/config/storage/dispatch + registerAll)",
  },
  modules: exportData.modules,
  registration: exportData.registration,
  counts: {
    total: rows.length,
    byStatus: counts.byStatus,
    byGroup: counts.byGroup,
    byGroupStatus: counts.byGroupStatus,
    csOnly: counts.hasResponseSchema.csOnly,
    implementedOrPartial: counts.implementedOrPartial,
    registered: counts.registered,
  },
  statusDefinitions: {
    implemented: "dispatch 注册了真实 handler，有业务状态/持久化逻辑",
    partial: "dispatch 注册了 handler，但只实现部分读写或仍有限制",
    stub: "未在 dispatch 注册；s1toc2 有同 id schema，由 dispatch 通用占位回默认包",
    unhandled: "未在 dispatch 注册且 s1toc2 无同 id schema，dispatch 忽略（不崩）",
  },
  rows,
};
fs.writeFileSync(path.join(OUT_DIR, "coverage-matrix.json"), JSON.stringify(matrix, null, 2) + "\n");

// ---------------------------------------------------------------------------
// 6. 写 coverage-matrix.md
// ---------------------------------------------------------------------------
const pct = (n, total) => (total ? ((n / total) * 100).toFixed(2) + "%" : "0%");
const statusCounts = counts.byStatus || {};
const groupOrder = [...GROUPS, "ws_auth", "unassigned"].filter((g) => counts.byGroup && counts.byGroup[g]);

let md = "";
md += `# 指尖像素城协议覆盖矩阵\n\n`;
md += `- 生成时间：${matrix.generatedAt}\n`;
md += `- 协议表：\`<game-root>/_meta/xkpro.decoded.json\`（c1tos2 ${idList.length} 条，s1toc2 ${exportData.counts.totalS1toc2} 条）\n`;
md += `- 注册表：\`private-server/src/systems/index.js\` → \`registerAll\`；导出脚本 \`private-server/src/tools/coverage-export.js\`\n`;
md += `- 严格以 **c1tos2 的 ${idList.length} 个 id** 为准；**10003 / 10001 不在 c1tos2，不在本矩阵**。10003 由服务端在 10005 成功后主动推送。\n`;
md += `- 注册方式：\`${exportData.registration.mode}\`，已注册 handler 总数 **${exportData.registration.handlerCount}**，其中 c1tos2 内 **${exportData.registration.handlersInCs}**。\n`;
if (exportData.registration.errors.length) {
  md += `- **注册警告**：\n`;
  for (const e of exportData.registration.errors) md += `  - ${tableCell(e.split("\n")[0])}\n`;
} else {
  md += `- 注册警告：无\n`;
}
if (exportData.registration.warnings.length) {
  md += `- 依赖降级提示：\n`;
  for (const w of exportData.registration.warnings) md += `  - ${tableCell(w.split("\n")[0])}\n`;
}
md += `\n## 按状态统计\n\n`;
md += `| 状态 | 数量 | 占比 | 说明 |\n|---|---:|---:|---|\n`;
for (const st of STATUS_ORDER) {
  md += `| ${st} | ${statusCounts[st] || 0} | ${pct(statusCounts[st] || 0, rows.length)} | ${tableCell(matrix.statusDefinitions[st])} |\n`;
}
for (const [st, n] of Object.entries(statusCounts)) {
  if (!STATUS_ORDER.includes(st)) md += `| ${tableCell(st)} | ${n} | ${pct(n, rows.length)} | 非标准状态 |\n`;
}
md += `\n## 按组统计（组 × 状态）\n\n`;
md += `| 组 | 合计 | ${STATUS_ORDER.join(" | ")} |\n|---|---:|` + STATUS_ORDER.map(() => "---:").join("|") + `|\n`;
for (const g of groupOrder) {
  const gc = counts.byGroup[g] || {};
  md += `| ${g} | ${gc.total || 0} | ${STATUS_ORDER.map((st) => gc[st] || 0).join(" | ")} |\n`;
}
md += `\n## 无回包 schema（cs-only）\n\n`;
md += `共 ${counts.hasResponseSchema.csOnly.length} 个：\`${counts.hasResponseSchema.csOnly.join(", ")}\`。\n`;
md += `这些 id 在 s1toc2 中没有回包表，dispatch 占位策略为“忽略、不回包”，不会崩溃（B5 重点）。\n`;
md += `\n## 已实现 / 部分实现\n\n`;
const implementedRows = rows.filter((r) => r.status === "implemented");
const partialRows = rows.filter((r) => r.status === "partial");
const unimplementedRows = rows.filter((r) => r.status !== "implemented" && r.status !== "partial");
md += `- implemented：${implementedRows.length} 条\n- partial：${partialRows.length} 条\n- 未实现（stub/unhandled）：${unimplementedRows.length} 条\n`;
if (implementedRows.length || partialRows.length) {
  md += `\n| id | 组 | 状态 | handlerPath | 回包 schema |\n|---:|---|---|---|---|\n`;
  for (const r of [...implementedRows, ...partialRows].sort((a, b) => a.id - b.id)) {
    md += `| ${r.id} | ${r.group} | ${r.status} | ${tableCell(r.handlerPath)} | ${r.responseSchema.present ? r.responseSchema.fieldCount + " 字段" : "无(cs-only)"} |\n`;
  }
} else {
  md += `\n（当前注册表为空：所有业务系统组仍为占位/未完成。）\n`;
}
md += `\n## 未实现清单（stub + unhandled，${unimplementedRows.length} 条）\n\n`;
md += `按分组列出全部 ${unimplementedRows.length} 条；完整字段、usageSnippet、tags 见 \`coverage-matrix.json\`。\n`;
for (const g of [...GROUPS, "ws_auth", "unassigned"]) {
  const list = unimplementedRows.filter((r) => r.group === g);
  if (!list.length) continue;
  md += `\n### ${g}（${list.length}）\n\n`;
  md += `| id | 状态 | handlerPath | 回包 schema | note |\n|---:|---|---|---|---|\n`;
  for (const r of list) {
    md += `| ${r.id} | ${r.status} | ${tableCell(r.handlerPath)} | ${r.responseSchema.present ? r.responseSchema.fieldCount + " 字段" : "无(cs-only)"} | ${tableCell(r.note)} |\n`;
  }
}
if (exportData.registration.extraRegisteredNotInC1tos2.length) {
  md += `\n## 额外注册（不在 c1tos2）\n\n`;
  md += `| id | 状态 | handlerPath | note |\n|---:|---|---|---|\n`;
  for (const r of exportData.registration.extraRegisteredNotInC1tos2) {
    md += `| ${r.id} | ${r.status} | ${tableCell(r.path)} | ${tableCell(r.note)} |\n`;
  }
  md += `\n这些 id（例如 10003 推送）不进入 1502 行；B2 只比对 c1tos2 范围内的已注册 handler。\n`;
}
md += `\n---\n\n语义参考（每组高价值 id、字段/模块/片段依据）见 [group-guide.md](./group-guide.md)。\n`;
fs.writeFileSync(path.join(OUT_DIR, "coverage-matrix.md"), md);

// ---------------------------------------------------------------------------
// 7. 写 group-guide.md
// ---------------------------------------------------------------------------
function candidateSort(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const ua = Object.values(a.sem.usageKinds).reduce((x, y) => x + y, 0);
  const ub = Object.values(b.sem.usageKinds).reduce((x, y) => x + y, 0);
  if (ub !== ua) return ub - ua;
  const ra = a.row.responseSchema.present ? 1 : 0;
  const rb = b.row.responseSchema.present ? 1 : 0;
  if (rb !== ra) return rb - ra;
  return a.id - b.id;
}
const rowById = new Map(rows.map((r) => [r.id, r]));

let guide = "";
guide += `# 协议语义参考（按系统组）\n\n`;
guide += `> 生成时间：${matrix.generatedAt}\n>\n> 用途：给 systems worker 挑选优先实现的 C→S 协议。**分组沿用 group-assignment.json，未改动**；id 本身是混淆后的编号，语义为推测\n>\n> 依据来源（全部只读）：\n> - 字段名：去掉 \`xkpro.decoded.json\` 字段名中的数字还原（如 \`p2l3ayer_id\`→\`player_id\`、\`i2t3em_num\`→\`item_num\`），原始字段名仍以协议表为准；\n> - 客户端片段：\`integration/protocol-usage.json\` 的 \`call\`(bc1ToSer 发送)/\`recv\`(bc1ZcNet 注册回包)/\`sendfn\` 片段；\n> - 控制器/模块：从片段里的 \`XxxCtrl\`/\`XxxMdl\` 名称，以及 bundle 中 \`bc1ToSer/bc1ZcNet/bc1zcMes(id)\` 最近的上一个 \`System.register("chunks:///_virtual/<module>.ts")\` 反推。\n>\n> 评分仅用于排序（模块/控制器/强字段/片段关键词加权），**不是运行时事实**；高价值列表是要优先看的候选，不代表已经实现。\n>\n> 当前注册表：仅 ${exportData.registration.handlerCount} 个 handler；多数协议仍为 stub。各 id 的实时状态以 \`coverage-matrix.json\` 为准。\n\n`;

// 总览
guide += `## 总览\n\n`;
guide += `| 组 | c1tos2 数量 | 当前已实现+partial | 高价值候选总数（去重） | 主题 |\n|---|---:|---:|---:|---|\n`;
for (const g of GROUPS) {
  const gids = (groupRaw.groups[g] || []).map(Number);
  const hc = new Set();
  for (const id of gids) if ((semantics.get(id)?.tags || []).length) hc.add(id);
  const impl = gids.filter((id) => ["implemented", "partial"].includes(rowById.get(id)?.status)).length;
  guide += `| ${g} | ${gids.length} | ${impl} | ${hc.size} | ${TOPICS[g].map((t) => t.label).join("、")} |\n`;
}
guide += `\n> ws_auth（10000/10002/10004/10005/10006/11716）由 ws 网关处理，不在四组业务语义内，见文末。\n`;
guide += `> **跨组提示**：业务主题可能因自动分组规则散落到其它组（例如签到字段出现在 core/battle/social 的多个 id）。本指南主体仍按 group-assignment 分组；每个主题末尾的“其它组同主题候选”和跨组分布表会列出这些散落 id，实际归属不变。\n\n`;

// 主题 × 组 候选分布
{
  const labels = new Set();
  for (const g of GROUPS) for (const t of TOPICS[g]) labels.add(t.label);
  const dist = new Map(); // label -> {core:0,...}（按 id 的归属组统计，候选可为跨组命中）
  for (const id of idList) {
    const own = groupOf.get(id);
    if (!GROUPS.includes(own)) continue;
    for (const tag of globalTags.get(id) || []) {
      if (!dist.has(tag.label)) dist.set(tag.label, Object.fromEntries(GROUPS.map((x) => [x, 0])));
      dist.get(tag.label)[own]++;
    }
  }
  guide += `## 主题 × 分配组 候选分布（含跨组命中，去重计数）\n\n`;
  guide += `| 主题 | ${GROUPS.join(" | ")} | 合计 |\n|---|` + GROUPS.map(() => "---:").join("|") + `|---:|\n`;
  for (const label of labels) {
    const d = dist.get(label) || {};
    const total = GROUPS.reduce((n, g) => n + (d[g] || 0), 0);
    guide += `| ${label} | ${GROUPS.map((g) => d[g] || 0).join(" | ")} | ${total} |\n`;
  }
  guide += `\n`;
}

for (const g of GROUPS) {
  const gids = (groupRaw.groups[g] || []).map(Number).sort((a, b) => a - b);
  guide += `# ${g} 组（${gids.length} 条）\n\n`;
  guide += `组内高价值候选按主题列出，排序=语义证据强度。表格“依据”列直接给出命中字段/模块/控制器/片段关键词；\n`;
  guide += `“回包”列表示 s1toc2 是否有同 id schema（无则 dispatch 占位忽略）；“状态”列为生成时的实时注册状态。\n\n`;
  for (const t of TOPICS[g]) {
    const cands = [];
    for (const id of gids) {
      const sem = semantics.get(id);
      if (!sem) continue;
      const tag = sem.tags.find((x) => x.key === t.key);
      if (!tag) continue;
      const row = rowById.get(id);
      cands.push({ id, score: tag.score, evidence: tag.evidence, sem, row, tag });
    }
    cands.sort(candidateSort);
    const total = cands.length;
    const listed = cands.slice(0, TOP_N);
    guide += `## ${t.label}（候选 ${total}，列出 ${listed.length}）\n\n`;
    if (!total) {
      guide += `暂无命中（可能只以通用 id/msg 字段出现，或客户端未引用）。可参考同组其它主题或直接查 \`coverage-matrix.json\`。\n\n`;
      continue;
    }
    guide += `| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |\n|---:|---|---|---|---|---|\n`;
    for (const c of listed) {
      const r = c.row;
      const kinds = Object.entries(c.sem.usageKinds).map(([k, n]) => `${k}×${n}`).join(", ") || "未引用";
      const basis = c.evidence.join("；");
      guide += `| ${c.id} | ${t.label} | ${tableCell(basis)} | ${kinds} | ${r.responseSchema.present ? r.responseSchema.fieldCount + " 字段" : "无(cs-only)"} | ${r.status} |\n`;
    }
    const rest = cands.slice(TOP_N).map((c) => c.id);
    if (rest.length) guide += `\n其余候选（低置信/同主题）：${rest.join(", ")}\n`;
    const cross = [];
    for (const id of idList) {
      const own = groupOf.get(id);
      if (own === g || !GROUPS.includes(own)) continue;
      const hit = (globalTags.get(id) || []).find((tg) => tg.group === g && tg.label === t.label);
      if (hit) cross.push(`${id}(${own})`);
    }
    if (cross.length) {
      const shown = cross.slice(0, 30);
      guide += `\n其它组同主题候选（供协调者/跨组实现参考，共 ${cross.length} 个${cross.length > 30 ? "，列前 30" : ""}）：${shown.join(", ")}${cross.length > 30 ? " 等" : ""}\n`;
    }
    guide += `\n`;
  }
}

// ws_auth / 特殊说明
guide += `# ws_auth 与特殊协议\n\n`;
guide += `| id | 组 | 状态 | 说明 |\n|---:|---|---|---|\n`;
for (const id of groupRaw.ws_auth || []) {
  const r = rowById.get(Number(id));
  if (!r) continue;
  guide += `| ${id} | ws_auth | ${r.status} | ${tableCell(r.note || "登录握手/心跳/选角协议，由 ws 网关处理")} |\n`;
}
guide += `\n- **10003** 只在 s1toc2 中存在（服务端在 10005 成功后主动推送），不在 c1tos2 的 1502 行里；不要把它写进覆盖矩阵 C→S 行。\n`;
guide += `- **10001** 也不在 c1tos2（踢回登录提示的 S→C）。\n`;
guide += `- ws 网关特判的 10000/10002/10004/10005/10006/11716 计入 implemented（handlerPath=ws/gateway.js，registered=false）；其余 implemented/partial 为 systems dispatch 注册。B2 一致性校验已把两者统一口径。\n`;
guide += `- 7 个 cs-only id（${counts.hasResponseSchema.csOnly.join(", ")}）没有 s1toc2 回包 schema，dispatch 默认忽略；它们的 handler 若需要推送，必须用 \`ctx.send(otherId, obj)\`。\n`;
guide += `\n---\n\n完整字段、\`usageSnippet\` 摘要、\`tags\`、\`modules\`、\`controllers\`、\`responseSchema\` 见 \`coverage-matrix.json\`；注册表原始导出见 \`registration-export.json\`。\n`;
fs.writeFileSync(path.join(OUT_DIR, "group-guide.md"), guide);

console.log(JSON.stringify({
  ok: true,
  outputDir: OUT_DIR,
  files: ["coverage-matrix.json", "coverage-matrix.md", "group-guide.md", "registration-export.json"],
  counts: { total: rows.length, byStatus: statusCounts, byGroup: counts.byGroup, csOnly: counts.hasResponseSchema.csOnly, registered: exportData.registration.handlerCount },
  registration: { mode: exportData.registration.mode, errors: exportData.registration.errors.length, warnings: exportData.registration.warnings.length },
}, null, 2));
