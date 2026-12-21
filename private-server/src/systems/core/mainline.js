// 主线冒险（group-assignment: core）。
// 16003/16006 关卡奖励领取（幂等），16004 城市交互，16020 分支列表，
// 16401/16402 挂机领取/快速挂机。核心状态在 battle/mainline.js。
import {
  mainlineClaimGuardReward,
  mainlineClaimGuardRewards,
  mainlineCity,
  mainlineBranchView,
  mainlineHangupClaim,
  mainlineHangupQuick,
} from "../battle/mainline.js";

const PATH = "systems/core/mainline.js";

export const MAINLINE_HANDLERS = [
  {
    id: 16003,
    fn: (ctx) => mainlineClaimGuardReward(ctx),
    status: "implemented",
    path: PATH,
    note: "16003 单个关卡点奖励领取：校验已通关/未领取，幂等发奖并刷新主线/引导",
  },
  {
    id: 16004,
    fn: (ctx) => mainlineCity(ctx),
    status: "implemented",
    path: PATH,
    note: "16004 城市交互：满足当前城市全部关卡与下一城市条件时推进城市，回当前城市和任务列表",
  },
  {
    id: 16006,
    fn: (ctx) => mainlineClaimGuardRewards(ctx),
    status: "implemented",
    path: PATH,
    note: "16006 批量关卡点奖励领取：逐个校验、幂等发奖，返回本次实际领取列表",
  },
  {
    id: 16020,
    fn: (ctx) => mainlineBranchView(ctx),
    status: "partial",
    path: PATH,
    note: "16020 主线分支任务列表：读取 m4a5in_guard_cfg[10] 与 player.state.battle.mainline.branches；当前内容无分支配置，返回空列表",
  },
  {
    id: 16401,
    fn: (ctx) => mainlineHangupClaim(ctx),
    status: "implemented",
    path: PATH,
    note: "16401 领取挂机收益：发放累计 goods（叠加主城建筑/繁荣度加成）、结算玩家经验并重置 gain_time",
  },
  {
    id: 16402,
    fn: (ctx) => mainlineHangupQuick(ctx),
    status: "implemented",
    path: PATH,
    note: "16402 快速挂机：免费 3 次 + 付费 3 次（按 h4a5ng_up_cfg[3] 阶梯扣星钻 50/100/200）",
  },
];

export default { MAINLINE_HANDLERS };
