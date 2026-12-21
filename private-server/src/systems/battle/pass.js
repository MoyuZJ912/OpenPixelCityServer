// 战令（23100）：只读 player.state.battlePass 共享对象。
// 该对象由 economy 组的 23101（领奖）写入；battle 组在 16802 通关时联动
// 推进 s2c3hedule（地下城战令 schedule 即守关 id）。
import { battlePassView, configIndex, setBattlePassPush, persist } from "./common.js";

const PATH = "systems/battle/pass.js";

export default {
  register(dispatch) {
    dispatch.register(23100, (ctx) => {
      const pushFn = typeof ctx.send === "function" ? (id, data) => ctx.send(id, data) : null;
      if (ctx.player && pushFn) {
        setBattlePassPush(ctx.player, pushFn);
      }
      const view = battlePassView(ctx.player, ctx.data.t2y3pe, configIndex(ctx.config), ctx.now || Date.now(), pushFn);
      persist(ctx);
      return view;
    }, {
      status: "implemented",
      path: PATH,
      note: "读共享 player.state.battlePass（自动按等级/官职/地下城同步进度）；23101 领奖由 economy 写入",
    });
  },
};
