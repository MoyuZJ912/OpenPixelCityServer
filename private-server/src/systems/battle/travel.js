// 冒险者公会 / 英雄派遣写协议（group-assignment: battle）：
// 16301 选择英雄派出、16302 领取完成奖励、16303 加速完成、16304 刷新任务、
// 16306 红点查询、16307 自动派遣开关、16309 自动派遣。
import {
  setTravelHeroes,
  claimTravelTasks,
  autoDispatchTravelTask,
  speedUpTravelTask,
  refreshTravelTasks,
  travelView,
  travelRedDotView,
  toggleTravelAuto,
} from "../social/travel-logic.js";

const PATH = "systems/battle/travel.js";

export default {
  register(dispatch) {
    dispatch.register(16301, (ctx) => {
      const id = Number(ctx.data && (ctx.data.i2d ?? ctx.data.id)) || 0;
      return setTravelHeroes(ctx, id, ctx.data && (ctx.data.h2e3ro_list || ctx.data.hero_list));
    }, {
      status: "partial",
      path: PATH,
      note: "派出英雄：校验任务存在/未派出/英雄存在且未派遣/星级与阵营条件/栏位上限/线索点消耗，写完成时间+英雄列表",
    });

    dispatch.register(16302, (ctx) => {
      return claimTravelTasks(ctx, ctx.data && (ctx.data.l2i3st || ctx.data.list));
    }, {
      status: "partial",
      path: PATH,
      note: "领取任务完成奖励：仅领取 finish>0 且已到期的任务，发 r2e3ward 并移除任务释放英雄；重复领取失败",
    });

    dispatch.register(16303, (ctx) => {
      const id = Number(ctx.data && (ctx.data.i2d ?? ctx.data.id)) || 0;
      return speedUpTravelTask(ctx, id);
    }, {
      status: "partial",
      path: PATH,
      note: "加速完成：校验任务进行中，按剩余时间取 t4r5avel_cfg[5] 星钻消耗，立即发奖并移除任务释放英雄；可重复请求会因任务不存在失败",
    });

    dispatch.register(16304, (ctx) => {
      const res = refreshTravelTasks(ctx);
      if (res && res.c2o3de && typeof ctx.send === "function") {
        try { ctx.send(16300, travelView(ctx)); } catch { /* ignore */ }
      }
      return res;
    }, {
      status: "partial",
      path: PATH,
      note: "刷新任务：替换未派出任务；免费次数(2/日) -> 刷新卷 20130100 -> 星钻(30/次)，保留在途任务，成功后推送 16300 新列表",
    });

    dispatch.register(16306, (ctx) => {
      return travelRedDotView(ctx);
    }, {
      status: "partial",
      path: PATH,
      note: "红点查询：有到期可领取任务/线索点>=2000/溢出>0 返回 r2e3d_dot=1",
    });

    dispatch.register(16307, (ctx) => {
      return toggleTravelAuto(ctx);
    }, {
      status: "partial",
      path: PATH,
      note: "自动派遣开关：切换并持久化 i2s_auto 0/1，回显新值；实际自动派遣由客户端按规则调用 16309",
    });

    dispatch.register(16309, (ctx) => {
      const id = Number(ctx.data && (ctx.data.i2d ?? ctx.data.id)) || 0;
      const sign = Number(ctx.data && ctx.data.sign) || 0;
      return autoDispatchTravelTask(ctx, id, sign);
    }, {
      status: "partial",
      path: PATH,
      note: "自动派遣：按任务条件自动选满足条件的空闲英雄并扣线索点、写完成时间；sign 原样回显（客户端 sign=0/1 都用于自动派遣）",
    });
  },
};
