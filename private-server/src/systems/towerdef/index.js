// 塔防 / 试炼塔 / 守卫战 / 副本补充系统组入口（75 协议：52 原有 + 23 missing-battle）。
import { registerTowerGuard } from "./tower-guard.js";
import { registerTdGrowth } from "./td-growth.js";
import { registerTdStage } from "./td-stage.js";
import { registerMissingBattle } from "./missing-battle.js";

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol || dispatch.proto;
    let total = 0;
    total += registerTowerGuard(dispatch, protocol);
    total += registerTdGrowth(dispatch, protocol);
    total += registerTdStage(dispatch, protocol);
    total += registerMissingBattle(dispatch, protocol);
    return total;
  },
};
