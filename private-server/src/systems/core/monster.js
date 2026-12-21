// 主城 arch 怪读协议（13414/13415/13416，group-assignment: core）。
//
// 13417 击杀结算在 battle/arch-monster.js；两边共用本文件的怪物配置/引导条件/
// 已击杀状态读取，保证列表、打开与结算口径一致。区域解锁通过 core/area.js
// 接入：未解锁区域的怪不进入 13415 列表且 13416 标记锁定；guide_fin 条件与
// 已击杀仍严格过滤。
import { parseGain, toInt } from "./state.js";
import { ensureGuideState } from "../guide-engine.js";
import { areaUnlockedSet } from "./area.js";

const PATH = "systems/core/monster.js";

export function monsterRows(config) {
  let cfg;
  try {
    cfg = config && typeof config.get === "function" ? config.get("architecture2_cfg") : null;
  } catch {
    cfg = null;
  }
  const rows = cfg && cfg["6"];
  return rows && typeof rows === "object" ? rows : {};
}

export function ensureArchState(player) {
  if (!player) return { st: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.battle || typeof player.state.battle !== "object") player.state.battle = {};
  let st = player.state.battle.archMonsters;
  let changed = false;
  if (!st || typeof st !== "object") {
    st = { killed: {} };
    player.state.battle.archMonsters = st;
    changed = true;
  }
  if (!st.killed || typeof st.killed !== "object") {
    st.killed = {};
    changed = true;
  }
  return { st, changed };
}

export function guideDone(guides, id) {
  return !!(guides && guides.completed && guides.completed[String(toInt(id, 0))]);
}

export function conditionGuide(row) {
  const cond = row && row.c2o3nds && typeof row.c2o3nds === "object" ? row.c2o3nds : {};
  return toInt(cond.guide_fin, 0);
}

export function isKilled(st, id) {
  return !!(st && st.killed && st.killed[String(toInt(id, 0))]);
}

export function monsterArea(row) {
  const cond = row && row.c2o3nds && typeof row.c2o3nds === "object" ? row.c2o3nds : {};
  const raw = cond.area !== undefined && cond.area !== null && cond.area !== "" ? cond.area : row && row.area;
  if (raw === undefined || raw === null || raw === "" || raw === 0 || raw === "0") return 0;
  return Math.max(0, toInt(raw, 0));
}

export function monsterGuideSatisfied(guides, row, claimedTasks = null) {
  const need = conditionGuide(row);
  if (need <= 0 || guideDone(guides, need)) return true;
  // 兼容旧存档：若该怪归属的主线任务（如 101）已被提前领取且跳过了 guide_fin，允许继续击杀以补齐经验。
  const taskId = toInt(row && row.t2a3sk_id, 0);
  if (taskId > 0 && claimedTasks && claimedTasks[String(taskId)]) return true;
  return false;
}

export function monsterAvailable(guides, st, id, row, unlockedAreas = null, claimedTasks = null) {
  if (!row) return false;
  if (isKilled(st, id)) return false;
  const area = monsterArea(row);
  if (area > 0 && !(unlockedAreas && unlockedAreas.has(area))) return false;
  if (!monsterGuideSatisfied(guides, row, claimedTasks)) return false;
  return true;
}

export function monsterFc(row) {
  // 当前配置没有独立 monster fc 表；用奖励中的魔王经验作为展示用战力代理。
  for (const gain of parseGain(String(row && row.g2a3in ? row.g2a3in : ""))) {
    if (toInt(gain.id, 0) === 4) return Math.max(0, toInt(gain.num, 0));
  }
  return 0;
}

export function saveMonsterState(ctx) {
  if (!ctx || !ctx.player || !ctx.store) return;
  try { ctx.store.savePlayer(ctx.player); } catch { /* ignore */ }
}

export function sortedKilledIds(st) {
  return Object.keys(st && st.killed ? st.killed : {})
    .map((id) => toInt(id, 0))
    .filter((id) => id > 0)
    .sort((a, b) => b - a);
}

export function claimedGuideTasks(player) {
  const claimed = player && player.state && player.state.core && player.state.core.tasks &&
    player.state.core.tasks.guide && player.state.core.tasks.guide.claimed;
  return claimed && typeof claimed === "object" ? claimed : null;
}

export function availableMonsterIds(ctx) {
  const { guides } = ensureGuideState(ctx.player);
  const { st } = ensureArchState(ctx.player);
  const { set: areas, changed } = areaUnlockedSet(ctx.player, ctx.config);
  if (changed) saveMonsterState(ctx);
  const claimed = claimedGuideTasks(ctx.player);
  const rows = monsterRows(ctx.config);
  const ids = [];
  for (const [key, row] of Object.entries(rows)) {
    const id = toInt(key, 0);
    if (id > 0 && monsterAvailable(guides, st, id, row, areas, claimed)) ids.push(id);
  }
  return ids.sort((a, b) => b - a);
}

export const MONSTER_HANDLERS = [
  {
    id: 13414,
    status: "implemented",
    path: PATH,
    note: "主城怪 13414：返回已击杀 arch 怪 id 列表（客户端登录时读取）",
    fn: (ctx) => {
    const { st, changed } = ensureArchState(ctx.player);
    if (changed) saveMonsterState(ctx);
    return { list: sortedKilledIds(st).map((id) => ({ id })) };
    },
  },
  {
    id: 13415,
    status: "implemented",
    path: PATH,
    note: "主城怪 13415：按未击杀+guide_fin+对应区域已解锁返回可用怪（区域状态来自 13324/13325/13326 持久化）",
    fn: (ctx) => {
    const { st, changed } = ensureArchState(ctx.player);
    if (changed) saveMonsterState(ctx);
    return { sign: 1, list: availableMonsterIds(ctx).map((id) => ({ id })) };
    },
  },
  {
    id: 13416,
    status: "implemented",
    path: PATH,
    note: "主城怪 13416：返回 id/mon_fc/unlock（客户端口径：1=已解锁可挑战，0=锁定显示解锁）；接入区域解锁、guide_fin 与已击杀校验",
    fn: (ctx) => {
    const id = toInt(ctx.data && ctx.data.id, 0);
    const row = monsterRows(ctx.config)[String(id)];
    if (!row) return { id, mon_fc: 0, unlock: 0 };
    const { guides } = ensureGuideState(ctx.player);
    const { st } = ensureArchState(ctx.player);
    const { set: areas, changed } = areaUnlockedSet(ctx.player, ctx.config);
    if (changed) saveMonsterState(ctx);
    const claimed = claimedGuideTasks(ctx.player);
    return {
      id,
      mon_fc: monsterFc(row),
      unlock: monsterAvailable(guides, st, id, row, areas, claimed) ? 1 : 0,
    };
    },
  },
];

export default { MONSTER_HANDLERS };
