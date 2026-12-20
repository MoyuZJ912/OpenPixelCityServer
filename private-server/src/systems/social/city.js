// 主城建筑社交组协议（group-assignment: social）。
// 13303 完成结算、13306 新建、13310 取消、13320/13321 建筑背包收放、
// 13330 英雄卸下、13332 传送阵/远古遗迹多产出读取。
// 实际状态机与产出/英雄逻辑在 core/city-logic.js、core/city-prod.js 中共享；
// 这里只按真实分组注册，保证 core 不抢注 social 协议。
import {
  commitCity,
  opSettleWork,
  opCancelWork,
  opBuild,
  opPack,
  opUnpack,
} from "../core/city-logic.js";
import { opMultiProduction, opHeroRemove } from "../core/city-prod.js";

const PATH = "systems/social/city.js";

function mut(fn) {
  return (ctx) => commitCity(ctx, fn(ctx));
}

export const SOCIAL_CITY_HANDLERS = [
  {
    id: 13303,
    status: "implemented",
    path: PATH,
    note: "建筑完成结算：仅当 state 为 RepairEnd/BuildEnd/UpgradeEnd 或进行中且 finish_tick<=now；写入 level(修复>=1/新建1/升级+1)、state=Use(8)、prosperity，清计时；推 13311/13302/13307/11101；修复完成推进主线/官职修复任务；重复结算失败",
    fn: mut(opSettleWork),
  },
  {
    id: 13306,
    status: "implemented",
    path: PATH,
    note: "新建建筑：校验 architecture_cfg[2] 解锁(city_lev)、max_count(含背包建筑)、队列 1、费用与等级 1 的 second；占位校验 100x100 网格与建筑 footprint；state=Building(4)，返回 arch[view] 并推 13311/13302/13307/13329；second=0 立即完工",
    fn: mut(opBuild),
  },
  {
    id: 13310,
    status: "implemented",
    path: PATH,
    note: "取消建造：仅进行中(2/4/6)且未到 finish_tick；新建返回 state=0 并移除建筑，修复/升级回滚到原状态；返还 pending_cost；推 13311/13302/13307/11101/13329",
    fn: mut(opCancelWork),
  },
  {
    id: 13320,
    status: "implemented",
    path: PATH,
    note: "放入建筑背包：要求 Use(8)、is_pack=1、无英雄进驻；从 city.buildings 移到 city.packed，返回 c2o3de/uid/id",
    fn: mut(opPack),
  },
  {
    id: 13321,
    status: "implemented",
    path: PATH,
    note: "背包建筑摆放：从 city.packed 移到 city.buildings，校验位置占位与方向，state=Use(8)，返回 archs[view] 并推 13311/13302/13307",
    fn: mut(opUnpack),
  },
  {
    id: 13330,
    status: "implemented",
    path: PATH,
    note: "卸下英雄：按 hero_id 从所有建筑/背包建筑中移除进驻，推 13311/13302/13307",
    fn: mut(opHeroRemove),
  },
  {
    id: 13332,
    status: "implemented",
    path: PATH,
    note: "传送阵(1001)/远古遗迹(2016)多产出读取：按 efficiency 输出 output_list(每项 base/per/next_per_output 千分单位)、hero_ids/hero_add_rate/output_tick/prosperity/max_sec",
    fn: (ctx) => opMultiProduction(ctx),
  },
];

export function registerCity(dispatch, deps) {
  for (const h of SOCIAL_CITY_HANDLERS) {
    dispatch.register(h.id, h.fn, { status: h.status, path: h.path, note: h.note });
  }
  return SOCIAL_CITY_HANDLERS.length;
}

export default { registerCity };
