// systems/gm · 统一导出入口（无循环依赖）
//
// 契约导出：
//   - GM_BOT_ID = 999999
//   - GM_BOT_NAME = "OpenPixelCityServer"
//   - GM_BOT_LEVEL = 999
//   - GM_BOT_FC = 99999999
//   - isGmBot(id) -> boolean
//   - buildGmShow(config) -> Array<{ k2e3y: number, v2a3l: string }>
//   - buildGmBotInfo(nowSec, config) -> 15000/15001/15011 兼容好友对象
//   - isGmAllowedFor(account, runtimeSettings) -> boolean
//   - executeGmCommand(ctx, rawMsg, { push = true } = {}) -> { handled: true, ok, command, reply, pushes }
//     * push === true 时通过 ctx.send ?? ctx.push 主动发送 pushes；若调用方自行发送请传 { push: false }
export {
  GM_BOT_ID,
  GM_BOT_NAME,
  GM_BOT_GUILD,
  GM_BOT_PLATFORM,
  GM_BOT_ZONE_ID,
  GM_BOT_SEX,
  GM_BOT_LEVEL,
  GM_BOT_FC,
  GM_BOT_OFFICER,
  isGmBot,
  buildGmShow,
  buildGmBotInfo,
  sanitizeReply,
} from "./constants.js";

export { executeGmCommand, isGmAllowedFor } from "./commands.js";
