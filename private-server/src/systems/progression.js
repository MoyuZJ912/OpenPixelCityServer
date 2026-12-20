// 统一进度事件入口：主线任务、官职任务、引导条件。
//
// 业务动作（击杀主城魔兽、修复建筑、招募、生产等）调用 recordProgressionEvent，
// 而不是直接写 task/officer 状态。这样任务/引导推送与持久化口径一致。
// 常用 type 与 main_task_cfg / o4f5ficer_cfg 的 t2a3sk_type 对齐：
//   82 击杀主城 arch 怪；14 修复住房；8 修复集市；15 修复仓库；2 修复传送阵；
//   77 领取生产收益；79 生产进驻；81 提升主城等级；1 冒险通关；88/91 地下城/爬塔。
import { recordMainTaskEvent } from "./core/task.js";
import { recordOfficerTaskEvent } from "./economy/officer.js";
import { syncGuideTriggers } from "./guide-engine.js";

export const PROGRESSION_EVENT_TYPES = Object.freeze({
  killArchMonster: 82,
  repairHousing: 14,
  repairMarket: 8,
  repairWarehouse: 15,
  repairTeleport: 2,
  claimProduction: 77,
  stationHero: 79,
  cityLevel: 81,
  adventureClear: 1,
  recruitHero: 84,
});

export function recordProgressionEvent(ctx, type, value = 1, opts = {}) {
  if (!ctx || !ctx.player) return { changed: false };
  const subOpts = { ...opts, sync: false };
  const main = recordMainTaskEvent(ctx, type, value, subOpts);
  const officer = recordOfficerTaskEvent(ctx, type, value, subOpts);
  const doSync = opts.sync !== false;
  const guide = doSync ? syncGuideTriggers(ctx) : { changed: false, id: 0 };
  return {
    changed: !!(main && main.changed) || !!(officer && officer.changed) || !!guide.changed,
    main,
    officer,
    guide,
  };
}

export default { recordProgressionEvent, PROGRESSION_EVENT_TYPES };
