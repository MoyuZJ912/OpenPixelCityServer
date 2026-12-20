// systems/core 注册入口
// 负责：玩家资料/主城/装扮、背包/货币、英雄/装备、主线与每日任务、邮件、八日签到。
// 不注册 ws-auth 协议（10000/10001/10002/10004/10005/10006/11716）与 10003 推送；
// 按协调裁决排除已划归 systems-social 的 15000–15015、15300–15346。
import { PLAYER_HANDLERS } from "./player.js";
import { BAG_HANDLERS } from "./bag.js";
import { HERO_HANDLERS } from "./hero.js";
import { TASK_HANDLERS } from "./task.js";
import { MAIL_HANDLERS } from "./mail.js";
import { RANK_HANDLERS } from "./rank.js";
import { CITY_HANDLERS } from "./city.js";
import { MAINLINE_HANDLERS } from "./mainline.js";
import { MONSTER_HANDLERS } from "./monster.js";
import { AREA_HANDLERS } from "./area.js";

const WS_AUTH_IDS = new Set([10000, 10001, 10002, 10004, 10005, 10006, 11716]);
const PUSH_IDS = new Set([10003]);
const SOCIAL_RANGES = [[15000, 15015], [15300, 15346]];

function excluded(id) {
  if (WS_AUTH_IDS.has(id) || PUSH_IDS.has(id)) return true;
  for (const [from, to] of SOCIAL_RANGES) {
    if (id >= from && id <= to) return true;
  }
  return false;
}

export const CORE_HANDLERS = [
  ...PLAYER_HANDLERS,
  ...BAG_HANDLERS,
  ...HERO_HANDLERS,
  ...TASK_HANDLERS,
  ...MAIL_HANDLERS,
  ...RANK_HANDLERS,
  ...CITY_HANDLERS,
  ...MAINLINE_HANDLERS,
  ...MONSTER_HANDLERS,
  ...AREA_HANDLERS,
];

export default {
  async register(dispatch, deps) {
    let n = 0;
    for (const h of CORE_HANDLERS) {
      if (excluded(h.id)) continue;
      dispatch.register(h.id, h.fn, {
        status: h.status || "implemented",
        path: h.path || "systems/core/index.js",
        note: h.note || "",
      });
      n++;
    }
    return n;
  },
};
