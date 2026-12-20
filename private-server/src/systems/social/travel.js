// 冒险者公会 / 英雄派遣 16300 读取（group-assignment: social）。
// 16301/16302/16303/16304/16306/16307/16309 写协议在 battle/travel.js；
// 共享状态/配置逻辑在 travel-logic.js。
import { travelView } from "./travel-logic.js";

const PATH = "systems/social/travel.js";

export const TRAVEL_HANDLERS = [
  {
    id: 16300,
    status: "partial",
    path: PATH,
    note: "冒险者公会/英雄派遣读取：按 t4r5avel_cfg 生成并返回 6 个任务（id/事件/稀有度/条件/完成时间/英雄/奖励/上限）与营地等级/刷新次数/自动派遣/线索点上限；每日重置免费刷新次数，完成任务释放英雄并推送 16310/16308；真实持久化在 social.travel",
    fn: (ctx) => travelView(ctx),
  },
];

export function registerTravel(dispatch, deps) {
  for (const h of TRAVEL_HANDLERS) {
    dispatch.register(h.id, h.fn, { status: h.status, path: h.path, note: h.note });
  }
  return TRAVEL_HANDLERS.length;
}

export default { registerTravel };
