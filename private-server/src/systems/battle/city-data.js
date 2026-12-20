// 主城初始建筑（官方 13300 回包，38 个建筑位，uid 101-138）。
// 来源：本地官方 13300 回包快照（抓包原始文件不随仓库分发）
//  从 B 站官服客户端 V8 inspector 抓到的真实 13300 响应（官方账号 3451 服）。
//  - uid 101-138 连续 38 个建筑位；位置、等级、state 全部取自官方回包。
//  - 官方回包中所有建筑 state=1；uid 112(id 2006 招募) level=1，其余 level=0。
//  - 修复/升级/新建/移动/背包/产出/英雄进驻由 core/city-logic.js、core/city-prod.js、
//    core/city.js、social/city.js、battle/city.js 实现；本文件只负责官方初始快照与补齐字段。
export const CITY_VERSION = 2;

export const INITIAL_CITY_BUILDINGS = [
  { uid: 105, id: 2020, pos_x: 36, pos_y: 77, level: 0, state: 1 }, // 符文工坊
  { uid: 130, id: 4001, pos_x: 41, pos_y: 80, level: 0, state: 1 }, // 稻田
  { uid: 137, id: 5005, pos_x: 57, pos_y: 35, level: 0, state: 1 }, // 魔巨龙雕塑
  { uid: 138, id: 5006, pos_x: 22, pos_y: 51, level: 0, state: 1 }, // 圆滚滚雕塑
  { uid: 136, id: 5004, pos_x: 86, pos_y: 33, level: 0, state: 1 }, // 魔盾雕塑
  { uid: 129, id: 2016, pos_x: 50, pos_y: 32, level: 0, state: 1 }, // 远古遗迹
  { uid: 109, id: 1006, pos_x: 69, pos_y: 78, level: 0, state: 1 }, // 咖啡厅
  { uid: 111, id: 2001, pos_x: 85, pos_y: 63, level: 0, state: 1 }, // 城堡
  { uid: 122, id: 2012, pos_x: 46, pos_y: 60, level: 0, state: 1 }, // 斗技场
  { uid: 125, id: 2009, pos_x: 46, pos_y: 76, level: 0, state: 1 }, // 深境试炼
  { uid: 126, id: 2017, pos_x: 90, pos_y: 37, level: 0, state: 1 }, // 暮月神殿
  { uid: 104, id: 2019, pos_x: 74, pos_y: 59, level: 0, state: 1 }, // 装备工坊
  { uid: 119, id: 2008, pos_x: 77, pos_y: 74, level: 0, state: 1 }, // 人事处
  { uid: 106, id: 1003, pos_x: 67, pos_y: 59, level: 0, state: 1 }, // 空港
  { uid: 118, id: 2005, pos_x: 49, pos_y: 52, level: 0, state: 1 }, // 联盟
  { uid: 120, id: 2010, pos_x: 81, pos_y: 34, level: 0, state: 1 }, // 建筑工坊
  { uid: 133, id: 5001, pos_x: 45, pos_y: 48, level: 0, state: 1 }, // 生命雕塑
  { uid: 113, id: 2004, pos_x: 65, pos_y: 74, level: 0, state: 1 }, // 住房
  { uid: 132, id: 4003, pos_x: 84, pos_y: 28, level: 0, state: 1 }, // 资源建筑4003
  { uid: 123, id: 2013, pos_x: 85, pos_y: 51, level: 0, state: 1 }, // 秘境
  { uid: 121, id: 2011, pos_x: 73, pos_y: 74, level: 0, state: 1 }, // 商店
  { uid: 116, id: 2004, pos_x: 31, pos_y: 54, level: 0, state: 1 }, // 住房
  { uid: 115, id: 2004, pos_x: 46, pos_y: 80, level: 0, state: 1 }, // 住房
  { uid: 128, id: 2015, pos_x: 27, pos_y: 46, level: 0, state: 1 }, // 魔物森林
  { uid: 101, id: 1001, pos_x: 74, pos_y: 68, level: 0, state: 1 }, // 传送阵
  { uid: 103, id: 2002, pos_x: 67, pos_y: 68, level: 0, state: 1 }, // 冒险者公会
  { uid: 135, id: 5003, pos_x: 76, pos_y: 33, level: 0, state: 1 }, // 物盾雕塑
  { uid: 114, id: 2004, pos_x: 65, pos_y: 78, level: 0, state: 1 }, // 住房
  { uid: 117, id: 2003, pos_x: 73, pos_y: 78, level: 0, state: 1 }, // 仓库
  { uid: 107, id: 1004, pos_x: 69, pos_y: 74, level: 0, state: 1 }, // 集市
  { uid: 131, id: 4002, pos_x: 72, pos_y: 33, level: 0, state: 1 }, // 资源建筑4002
  { uid: 102, id: 1002, pos_x: 53, pos_y: 59, level: 0, state: 1 }, // 星辰之塔
  { uid: 108, id: 1005, pos_x: 46, pos_y: 86, level: 0, state: 1 }, // 温泉
  { uid: 124, id: 2014, pos_x: 85, pos_y: 78, level: 0, state: 1 }, // 地下城
  { uid: 134, id: 5002, pos_x: 41, pos_y: 76, level: 0, state: 1 }, // 魔剑雕塑
  { uid: 112, id: 2006, pos_x: 67, pos_y: 99, level: 1, state: 1 }, // 招募
  { uid: 127, id: 2018, pos_x: 72, pos_y: 28, level: 0, state: 1 }, // 纵横航路
  { uid: 110, id: 1007, pos_x: 79, pos_y: 28, level: 0, state: 1 }, // 魔法工坊
];

function makeBuilding(row) {
  return {
    uid: row.uid,
    id: row.id,
    level: row.level === undefined ? 0 : row.level,
    state: row.state === undefined ? 1 : row.state,
    direction: row.direction === undefined ? 1 : row.direction,
    pos_x: row.pos_x,
    pos_y: row.pos_y,
    total_sec: row.total_sec === undefined ? 0 : row.total_sec,
    finish_tick: row.finish_tick === undefined ? 0 : row.finish_tick,
    build_tick: row.build_tick === undefined ? 0 : row.build_tick,
    prosperity: row.prosperity === undefined ? 0 : row.prosperity,
    output_tick: row.output_tick === undefined ? 0 : row.output_tick,
    output_stop_tick: row.output_stop_tick === undefined ? 0 : row.output_stop_tick,
    is_free: row.is_free === undefined ? 0 : row.is_free,
  };
}

export function ensureCity(player) {
  if (!player || typeof player !== "object") return { city: null, changed: false };
  if (!player.state || typeof player.state !== "object") player.state = {};
  if (!player.state.battle || typeof player.state.battle !== "object") player.state.battle = {};
  let city = player.state.battle.city;
  if (!city || city.version !== CITY_VERSION || !Array.isArray(city.buildings)) {
    const buildings = INITIAL_CITY_BUILDINGS.map(makeBuilding);
    city = { version: CITY_VERSION, buildings, nextUid: 139 };
    player.state.battle.city = city;
    return { city, changed: true };
  }
  // 容错：补齐协议字段，避免旧存档缺字段。
  let changed = false;
  for (const b of city.buildings) {
    const ref = makeBuilding(b);
    for (const k of Object.keys(ref)) {
      if (b[k] === undefined) { b[k] = ref[k]; changed = true; }
    }
  }
  return { city, changed };
}

export default { CITY_VERSION, INITIAL_CITY_BUILDINGS, ensureCity };
