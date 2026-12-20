// 主线引导（16000/16010/16011，group-assignment: battle）。
// 16010 的触发列表由 guide-engine.js 按 g4u5ide_cfg 顺序/条件计算；
// 官服抓包里的 [100080] 是已推进账号的当前节点，不是新号起点。
// 16011 完成上报会记录 player.state.battle.guides.completed，并推送下一节点。
import {
  guideTriggerView,
  markGuideCompleted,
  syncGuideTriggers,
} from "../guide-engine.js";
import { mainlineView } from "./mainline.js";
import { availableMonsterIds } from "../core/monster.js";

const PATH = "systems/battle/guide.js";

export default {
  register(dispatch) {
    dispatch.register(16000, (ctx) => mainlineView(ctx), {
      status: "implemented",
      path: "systems/battle/mainline.js",
      note: "16000 主线状态：从 player.state.battle.mainline 读取 guard/city/chapter/已领奖励；初始为空状态",
    });

    dispatch.register(16010, (ctx) => {
      return guideTriggerView(ctx);
    }, {
      status: "implemented",
      path: PATH,
      note: "16010 主线引导触发列表：按 g4u5ide_cfg 顺序/条件逐节点下发（新号从 100000 起）",
    });

    dispatch.register(16011, (ctx) => {
      const id = Number(ctx.data && ctx.data.i2d !== undefined ? ctx.data.i2d : 0);
      if (id) {
        markGuideCompleted(ctx, id);
      }
      const response = { c2o3de: 1, m2s3g: "ok", i2d: Number.isFinite(id) ? id : 0 };
      const pushMonsterAvailability = () => {
        if (typeof ctx.send !== "function") return;
        try {
          const list = availableMonsterIds(ctx).map((monsterId) => ({ id: monsterId }));
          ctx.send(13415, { sign: 1, list });
        } catch {
          // 引导刷新失败不能影响 16011 成功；下次打开主城仍会重新请求 13415。
        }
      };
      if (typeof ctx.reply === "function") {
        ctx.reply(response);
        syncGuideTriggers(ctx);
        pushMonsterAvailability();
        return null;
      }
      syncGuideTriggers(ctx);
      pushMonsterAvailability();
      return response;
    }, {
      status: "implemented",
      path: PATH,
      note: "16011 主线引导完成：记录 completed，回包后推送下一节点 16010（条件未满足则不推）",
    });
  },
};
