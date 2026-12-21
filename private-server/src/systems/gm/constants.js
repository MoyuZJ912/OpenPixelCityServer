// systems/gm · 虚拟 GM 好友常量与外观/资料构建
//
// 该好友为虚拟 ID（GM_BOT_ID = 999999），绝不写入 store.players，
// 也不会出现在排行榜（11500）或竞技场（21600）中。
import { toInt, readConfig, nowSec } from "../core/state.js";

export const GM_BOT_ID = 999999;
export const GM_BOT_NAME = "OpenPixelCityServer";
export const GM_BOT_GUILD = "系统";
export const GM_BOT_PLATFORM = "local";
export const GM_BOT_ZONE_ID = 1;
export const GM_BOT_SEX = 1;
export const GM_BOT_LEVEL = 999;
export const GM_BOT_FC = 99999999;
// 官职 ID 必须存在于 o4f5ficer_cfg["1"]（客户端多处直接访问 cfg[o2f3ficer].i2c3on）
export const GM_BOT_OFFICER = 1;

// s4h5ow_cfg 默认外观 ID（兜底值均经真实配置表核验）
const DEFAULT_BUBBLE_ID = 100000; // s4h5ow_cfg["2"]["100000"]
const DEFAULT_MODEL_ID = 9999991; // s4h5ow_cfg["3"]["9999991"]
const DEFAULT_HEAD_ID = 300550; // s4h5ow_cfg["4"]["300550"]（魔王，c2o3ndition_1_val=999999）
const FALLBACK_HEAD_ID = 300510; // 客户端 bc1fGetLook 硬编码兜底
const DEFAULT_FRAME_ID = 400000; // s4h5ow_cfg["5"]["400000"]
const DEFAULT_TITLE_ID = 0;

const INT64_HI_MULT = 4294967296;

/**
 * 判断给定 ID 是否为虚拟 GM 好友（支持 number、bigint、十进制字符串、int64 "h~l" 字符串）。
 */
export function isGmBot(id) {
  if (typeof id === "number") {
    return Number.isInteger(id) && id === GM_BOT_ID;
  }
  if (typeof id === "bigint") {
    return id === BigInt(GM_BOT_ID);
  }
  if (typeof id === "string") {
    const s = id.trim();
    if (!s) return false;
    if (s.includes("~")) {
      const parts = s.split("~");
      if (parts.length !== 2) return false;
      if (!/^-?\d+$/.test(parts[0].trim()) || !/^-?\d+$/.test(parts[1].trim())) return false;
      const hi = Number(parts[0].trim());
      const lo = Number(parts[1].trim());
      if (!Number.isSafeInteger(hi) || !Number.isSafeInteger(lo)) return false;
      return hi * INT64_HI_MULT + lo === GM_BOT_ID;
    }
    if (!/^\d+$/.test(s)) return false;
    return Number(s) === GM_BOT_ID;
  }
  return false;
}

function pickCfgId(group, candidates) {
  if (!group || typeof group !== "object") return candidates[candidates.length - 1];
  for (const id of candidates) {
    if (id !== undefined && id !== null && group[String(id)]) return toInt(id, 0);
  }
  const firstKey = Object.keys(group)[0];
  if (firstKey !== undefined) return toInt(firstKey, candidates[candidates.length - 1]);
  return candidates[candidates.length - 1];
}

/**
 * 构建 GM 好友的 s2h3ow 数组（bc1eLokTp：1=bubble, 2=model, 3=head, 4=headBg, 5=title, 6=skinStar）。
 * 客户端 bc1fGetLook 直接访问 s4h5ow_cfg["4"][head].r2e3sources，因此 key=3 必须是有效配置 ID。
 */
export function buildGmShow(config) {
  const showCfg = readConfig(config, "s4h5ow_cfg") || {};
  const defaults = showCfg["1"] && typeof showCfg["1"] === "object" ? showCfg["1"] : {};
  const bubbles = showCfg["2"];
  const models = showCfg["3"];
  const heads = showCfg["4"];
  const frames = showCfg["5"];

  const cfgBubble = toInt(defaults.b2u3bble_default_id?.v2a3l, 0) || DEFAULT_BUBBLE_ID;
  const cfgModel = toInt(defaults.f2i3gure_default_id?.v2a3l, 0) || DEFAULT_MODEL_ID;
  const cfgHead = toInt(defaults.i2c3on_default_id?.v2a3l, 0) || DEFAULT_HEAD_ID;
  const cfgFrame = toInt(defaults.i2c3on_cell_default_id?.v2a3l, 0) || DEFAULT_FRAME_ID;
  const cfgTitle = toInt(defaults.t2i3tle_default_id?.v2a3l, DEFAULT_TITLE_ID);

  const bubbleId = pickCfgId(bubbles, [cfgBubble, DEFAULT_BUBBLE_ID]);
  const modelId = pickCfgId(models, [cfgModel, DEFAULT_MODEL_ID]);
  const headId = pickCfgId(heads, [cfgHead, DEFAULT_HEAD_ID, FALLBACK_HEAD_ID]);
  const frameId = pickCfgId(frames, [cfgFrame, DEFAULT_FRAME_ID]);

  return [
    { k2e3y: 1, v2a3l: String(bubbleId) },
    { k2e3y: 2, v2a3l: String(modelId) },
    { k2e3y: 3, v2a3l: String(headId) },
    { k2e3y: 4, v2a3l: String(frameId) },
    { k2e3y: 5, v2a3l: String(cfgTitle) },
    { k2e3y: 6, v2a3l: "0" },
  ];
}

/**
 * 构建 15000/15001/15011 兼容的虚拟 GM 好友信息对象。
 */
export function buildGmBotInfo(ts = nowSec(), config = undefined) {
  const loginSec = toInt(ts, 0) || nowSec();
  return {
    p2l3ayer_id: GM_BOT_ID,
    n2a3me: GM_BOT_NAME,
    g2u3ild_name: GM_BOT_GUILD,
    p2l3atform: GM_BOT_PLATFORM,
    z2o3ne_id: GM_BOT_ZONE_ID,
    s2e3x: GM_BOT_SEX,
    l2e3vel: GM_BOT_LEVEL,
    t2o3tal_fc: GM_BOT_FC,
    i2s3_online: 1,
    l2a3st_login_sec: loginSec,
    s2h3ow: buildGmShow(config),
    o2f3ficer: GM_BOT_OFFICER,
  };
}

/**
 * 净化发往客户端聊天的回复文本：
 * - 避免 RichText 解析 <...> 吞掉内容
 * - 避免触发 bc1fjctszf（shareVs&）和 bc1fjcem（#101#-#145# 表情占位符）
 */
export function sanitizeReply(text) {
  return String(text ?? "")
    .replaceAll("<", "[")
    .replaceAll(">", "]")
    .replace(/shareVs&/gi, "shareVs &")
    .replace(/#(1[0-3]\d|14[0-5])#/g, "# $1 #");
}
