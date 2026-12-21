// 主城建筑读（13300, group-assignment: battle）与建筑工坊(2010)进驻读（13404）。
// 客户端 maincityctrl 进入主城请求 13300，期望 architectures 数组；
// 字段按协议 uid/id/level/state/direction/pos_x/pos_y/... 由 city-data 初始快照提供
// （官方 38 个建筑位 uid 101-138、state=1、uid112 level=1，不改为 Use 绕过）。
// 其他建筑写协议在 core/city.js（13301/13305/13309/...）与 social/city.js
// （13303/13306/13310/13320/13321/13330/13332）。
import { ensureCity } from "./city-data.js";
import {
  ensureCityState,
  buildingView,
  tables as cityTables,
  opWorkBuilding,
  savePlayer,
} from "../core/city-logic.js";

const PATH = "systems/battle/city.js";

export default {
  register(dispatch) {
    dispatch.register(13300, (ctx) => {
      const { city, changed } = ensureCityState(ctx.player);
      if (changed) savePlayer(ctx);
      const now = ctx.serverNow || Math.floor(Date.now() / 1000);
      const t = cityTables(ctx.config);
      return {
        architectures: city ? city.buildings.map((b) => buildingView(b, now, t, ctx.player)) : [],
      };
    }, {
      status: "implemented",
      path: PATH,
      note: "13300 主城建筑：按官方初始快照返回 38 个建筑位（uid 101-138、state=1、uid112 level=1）；进行中建筑到 finish_tick 后按完成态(3/5/7)返回，供客户端发 13303 结算；修复/升级/新建/背包/产出/进驻由 core+social 建筑系统处理",
    });

    dispatch.register(13404, (ctx) => {
      return opWorkBuilding(ctx);
    }, {
      status: "implemented",
      path: PATH,
      note: "13404 建筑工坊(2010)进驻读：limit=architecture_cfg[1].work_base + architecture2_cfg[4] 该等级 n2u3m，rate=驻留英雄加成(0.01%单位)，hero_ids 为槽位英雄",
    });
  },
};
