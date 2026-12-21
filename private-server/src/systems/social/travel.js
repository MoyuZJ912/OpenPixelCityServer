// 冒险者公会 / 英雄派遣 16300 读取（group-assignment: social）。
// 16301/16302/16303/16304/16306/16307/16309 写协议在 battle/travel.js；
// 共享状态/配置逻辑在 travel-logic.js。
import { travelView } from "./travel-logic.js";

const PATH = "systems/social/travel.js";

export const TRAVEL_HANDLERS = [
  {
    id: 16300,
    status: "implemented",
    path: PATH,
    note: "冒险者公会/英雄派遣读取：按 t4r5avel_cfg（group 1/4/5/6/7/9/10）生成并返回任务（id/事件/稀有度/条件/完成时间/英雄/奖励/上限）与营地等级/刷新次数/自动派遣/线索点上限；每日零点与任务到期由 scheduler 实时推送 16310/16308/16300；持久化在 social.travel",
    fn: (ctx) => travelView(ctx),
  },
];

function makeOnlineTravelCtx(deps, player, nowSec) {
  return {
    player,
    config: deps.config,
    store: deps.store,
    serverNow: nowSec,
    send: (id, payload) => {
      if (deps.hub && typeof deps.hub.sendToPlayer === "function") {
        try { return deps.hub.sendToPlayer(player.id, id, payload); } catch { return false; }
      }
      return false;
    },
  };
}

export function registerTravel(dispatch, deps) {
  for (const h of TRAVEL_HANDLERS) {
    dispatch.register(h.id, h.fn, { status: h.status, path: h.path, note: h.note });
  }
  if (deps && deps.scheduler && typeof deps.scheduler.registerJob === "function") {
    deps.scheduler.registerJob("travel-daily-refresh", {
      intervalMs: 60000,
      onDay: ({ nowSec }) => {
        if (!deps.hub || typeof deps.hub.forEachOnline !== "function") return;
        deps.hub.forEachOnline((s) => {
          if (!s || !s.player) return;
          const pCtx = makeOnlineTravelCtx(deps, s.player, nowSec);
          const view = travelView(pCtx);
          try { deps.hub.sendToPlayer(s.player.id, 16300, view); } catch { /* ignore */ }
        });
      },
      run: ({ nowSec }) => {
        if (!deps.hub || typeof deps.hub.forEachOnline !== "function") return;
        deps.hub.forEachOnline((s) => {
          const tasks = s?.player?.state?.social?.travel?.tasks;
          if (!Array.isArray(tasks)) return;
          const hasNewlyFinished = tasks.some((t) => {
            const finish = Number(t && t.f2i3nish) || 0;
            return finish > 0 && nowSec >= finish && Array.isArray(t.h2e3ro_list) && t.h2e3ro_list.length > 0;
          });
          if (!hasNewlyFinished) return;
          const pCtx = makeOnlineTravelCtx(deps, s.player, nowSec);
          const view = travelView(pCtx);
          try { deps.hub.sendToPlayer(s.player.id, 16300, view); } catch { /* ignore */ }
        });
      },
    });
  }
  return TRAVEL_HANDLERS.length;
}

export default { registerTravel };
