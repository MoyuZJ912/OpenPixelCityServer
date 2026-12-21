// systems/core-ext/hero-ext.js — 英雄养成、图鉴、时装、将星、绘卷星图、觉醒、链接、幻化、主角装备、试用英雄、神格殿堂、英魂扩展
//
// 协议覆盖清单（94 个目标 ID）：
//   - 已注册真实 C→S handler：88 个（65 个现行客户端活跃请求 + 23 个 xkpro 完整 schema 历史协议）
//   - 明确跳过（纯 S→C 推送，不注册 C→S handler）：6 个
//       12002（英雄数据更新推送；客户端仅 bc1ZcNet(12002)，服务端在养成操作后主动推送）
//       12006（图鉴新增/更新推送；客户端仅 bc1ZcNet(12006)）
//       12007（图鉴奖励领取结果推送；客户端发 12074 并监听 12007，服务端领取后主动推送）
//       12011（英雄简表推送；客户端仅 bc1ZcNet(12011)）
//       12093（幻化/羁绊全量推送；客户端 bc1p12093s 为空函数，仅监听 12093，重置 12097 后主动推送）
//       12200（神格殿堂全量推送；客户端 bc1p12200s 为空函数，仅监听 12200，晋升 12201 后主动推送）
import { PURE_PUSH_IDS, registerHeroExtHandlers } from "./hero-ext-common.js";
import { BASIC_HERO_EXT_HANDLERS } from "./hero-ext-basic.js";
import { GROWTH_HERO_EXT_HANDLERS } from "./hero-ext-growth.js";
import { registerDailyResetJob } from "../core/task.js";

export const ALL_HERO_EXT_HANDLERS = [
  ...BASIC_HERO_EXT_HANDLERS,
  ...GROWTH_HERO_EXT_HANDLERS,
];

export { PURE_PUSH_IDS };

export async function register(dispatch, deps) {
  if (deps && deps.scheduler) {
    registerDailyResetJob(deps.scheduler, deps);
  }
  const protocol = deps && deps.protocol;
  if (!protocol || !protocol.c1tos2) return 0;
  return registerHeroExtHandlers(dispatch, protocol, ALL_HERO_EXT_HANDLERS);
}

export default { register };
