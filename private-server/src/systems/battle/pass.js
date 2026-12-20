// 战令（23100）：只读 player.state.battlePass 共享对象。
// 该对象由 economy 组的 23101（领奖）写入；battle 组在 16802 通关时联动
// 推进 s2c3hedule（地下城战令 schedule 即守关 id）。
import { battlePassView, configIndex, setBattlePassPush } from "./common.js";

const PATH = "systems/battle/pass.js";

export default {
  register(dispatch) {
    dispatch.register(23100, (ctx) => {
      if (ctx.player && typeof ctx.send === "function") {
        setBattlePassPush(ctx.player, (id, data) => ctx.send(id, data));
      }
      return battlePassView(ctx.player, ctx.data.t2y3pe, configIndex(ctx.config));
    }, {
      status: "implemented",
      path: PATH,
      note: "读共享 player.state.battlePass；23101 领奖由 economy 写入",
    });
  },
};
