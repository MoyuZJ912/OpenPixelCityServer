// Player/City/Misc Ext 汇总注册入口。
// 覆盖 82 个 C→S handler；明确跳过 18 个纯 S→C 推送 ID：
//   10202, 11102, 11103, 11104, 11108, 11109, 11110, 11111, 11113,
//   11715, 11719, 13328, 13438, 18123, 18130, 18133, 21112, 21139
// 绝不覆盖现有 core/battle/social/economy handler，且不触碰 13302/13311/13329 推送 ID。
import { registerHandlers } from "../ext-helpers.js";
import { MISC_CITY_HANDLERS } from "./misc-ext-city.js";
import { MISC_PLAYER_HANDLERS } from "./misc-ext-player.js";
import { MISC_WELFARE_HANDLERS } from "./misc-ext-welfare.js";
import { MISC_BATTLE_HANDLERS } from "./misc-ext-battle.js";

export const SKIPPED_PUSH_IDS = Object.freeze([
  10202, 11102, 11103, 11104, 11108, 11109, 11110, 11111, 11113,
  11715, 11719, 13328, 13438, 18123, 18130, 18133, 21112, 21139,
]);

export const MISC_EXT_HANDLERS = [
  ...MISC_CITY_HANDLERS,
  ...MISC_PLAYER_HANDLERS,
  ...MISC_WELFARE_HANDLERS,
  ...MISC_BATTLE_HANDLERS,
];

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol;
    if (!protocol) throw new Error("misc-ext: deps.protocol is required");
    return registerHandlers(dispatch, protocol, MISC_EXT_HANDLERS, "systems/core-ext/misc-ext.js");
  },
};
