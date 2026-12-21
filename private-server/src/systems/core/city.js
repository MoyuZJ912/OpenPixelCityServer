// 主城建筑系统（group-assignment: core）。
// 这里注册 13301/13304/13305/13307/13309/13312/13313/13314/13315/13316/
// 13319/13323/13333/13401/13405；13300/13404 在 battle/city.js，
// 13303/13306/13310/13320/13321/13330/13332 在 social/city.js。
// 13302/13311 为服务端推送（由共享逻辑 ctx.send，不注册为请求）。
import {
  commitCity,
  opStartWork,
  opSpeedWork,
  opRepairOrMove,
  opMeta,
  opPackRead,
  opCatalog,
  opWarehouse,
  opHouseLimit,
  ensureCityState,
  tables,
  globalBuildBonus,
} from "./city-logic.js";
import {
  opProductionRead,
  opProductionPreview,
  opProductionCollect,
  opTransportTime,
  opMultiProduction,
  opHeroList,
  opHeroSet,
  opHeroRemove,
} from "./city-prod.js";

const PATH = "systems/core/city.js";

function mut(fn) {
  return (ctx) => commitCity(ctx, fn(ctx));
}

export const CITY_HANDLERS = [
  {
    id: 13301,
    status: "implemented",
    path: PATH,
    note: "开始修复/升级：ToRepair(1)->Repairing(2)，Use(8)->Upgrade(6)；校验领地等级(architecture_cfg 2 解锁/3 upgrade.city_lev/7 条件)、等级上限、队列 1、成本；写 finish_tick=now+second，并推 13311/13302/13307；耗时 0 立即完工",
    fn: mut(opStartWork),
  },
  {
    id: 13304,
    status: "implemented",
    path: PATH,
    note: "13304 建筑建造速率：根据已完工建筑 global_add_att 计算真实 build_rate（上限 9000）",
    fn: (ctx) => {
      const r = ensureCityState(ctx.player);
      const now = ctx.serverNow || Math.floor(Date.now() / 1000);
      const bonus = r && r.city ? globalBuildBonus(tables(ctx.config), r.city, now) : 0;
      return { build_rate: Math.max(0, Math.min(9000, bonus)) };
    },
  },
  {
    id: 13305,
    status: "implemented",
    path: PATH,
    note: "13305 修复/布局：state=1 立即修复（扣对应等级 c2o3st，Use(8)、level>=1、prosperity，推 13311 并推进主线/官职修复任务）；Use 且 pos 变化时按配置 is_move 做移动并校验占位；保持原最小修复被测行为",
    fn: mut(opRepairOrMove),
  },
  {
    id: 13307,
    status: "implemented",
    path: PATH,
    note: "13307 主城统计：settled_hero_count=已进驻英雄数、hero_count=英雄总数、build_arch_count=进行中的建造/修复/升级数（2/4/6，含已到 finish_tick 的按完成态不计）、arch_count=建造队列上限 1",
    fn: (ctx) => opMeta(ctx),
  },
  {
    id: 13309,
    status: "implemented",
    path: PATH,
    note: "加速：type=3 免费加速（仅剩余<=acc_free 时）；type=1/2 消耗 acc_per_item_cost/acc_per_money_cost 每单位缩短 acc_unit_second 秒；完成则立即结算，推 13311/13302/11101",
    fn: mut(opSpeedWork),
  },
  {
    id: 13312,
    status: "implemented",
    path: PATH,
    note: "建筑产出详情：按 architecture_cfg[3] 的 produce_sec/drop_show/efficiency/produce_max_sec 计算 base_output/per_output/next_per_output（千分单位）、hero_ids/hero_add_rate/add_rates、output_tick、prosperity、max_sec",
    fn: (ctx) => opProductionRead(ctx),
  },
  {
    id: 13313,
    status: "implemented",
    path: PATH,
    note: "产出预览：按 output_tick 到当前时间累计 efficiency（含英雄/建筑工坊加成与 produce_max_sec 上限），返回可收取 items[{base_id,count}]，不发放",
    fn: (ctx) => opProductionPreview(ctx),
  },
  {
    id: 13314,
    status: "implemented",
    path: PATH,
    note: "收取产出：发放累计 efficiency 物品/货币（grantRewards），output_tick 置为当前时间，推 13311/13302/11101；有产出时推进主线/官职“领取生产收益”事件(type=77)",
    fn: mut(opProductionCollect),
  },
  {
    id: 13315,
    status: "implemented",
    path: PATH,
    note: "英雄进驻列表：按全局进驻表返回全部英雄 state=1 空闲/2 本建筑/3 其他建筑(arch_uid)，含 star/skill_id/skill_lv/add_rate/skin_id",
    fn: (ctx) => opHeroList(ctx),
  },
  {
    id: 13316,
    status: "implemented",
    path: PATH,
    note: "设置英雄进驻：校验建筑 Use、max_stationed、槽位 architecture_cfg[5](build_lev/city_lev)、英雄存在且全局互斥、位置/英雄不重复；写 building.heroes 并返回 hero_add_rate/heros/prosperity；首次进驻推进 type=79",
    fn: mut(opHeroSet),
  },
  {
    id: 13319,
    status: "implemented",
    path: PATH,
    note: "建筑背包读取：按建筑 id 分组返回 city.packed 中的 uid 列表 pack_archs[{arch_id,uids:[{uid}]}]",
    fn: (ctx) => opPackRead(ctx),
  },
  {
    id: 13323,
    status: "implemented",
    path: PATH,
    note: "建筑目录：按 architecture_cfg[2] 的 t2y3pe 过滤，返回 archs[{arch_id,have_count(含背包),max_count}]；type=101 由 13319 提供",
    fn: (ctx) => opCatalog(ctx),
  },
  {
    id: 13333,
    status: "implemented",
    path: PATH,
    note: "传送阵/远古遗迹时间读取：初始化并返回 output_tick，max_sec/max_time 取该等级 produce_max_sec",
    fn: (ctx) => opTransportTime(ctx),
  },
  {
    id: 13401,
    status: "implemented",
    path: PATH,
    note: "仓库容量读取：取已建造仓库(2003)最高等级在 architecture2_cfg[1] 的 l2i3mit，返回当前货币/物品量与 limit 列表",
    fn: (ctx) => opWarehouse(ctx),
  },
  {
    id: 13405,
    status: "implemented",
    path: PATH,
    note: "住房人口上限：已建造住房(2004)按 level 在 architecture2_cfg[2] 的 n2u3m 求和",
    fn: (ctx) => opHouseLimit(ctx),
  },
];

export default { register: undefined };
