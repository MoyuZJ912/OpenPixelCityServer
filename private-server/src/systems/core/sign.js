// systems/core · 八日签到领取（11804，S4I5GN_CFG）
import { ensureCore, toInt, parseGain, grantRewards, readConfig } from "./state.js";

function need(ctx) {
  if (!ctx.player) return null;
  return ensureCore(ctx.player, ctx.config);
}

// 11804 领取八日签到某一档
export function claimDaySign(ctx) {
  if (!ctx.player) return { c2o3de: 0, m2s3g: "未进入角色", d2a3y: 0 };
  const r = need(ctx);
  const { core } = r;
  const day = toInt(ctx.data.d2a3y, 0);
  if (day < 1 || day > 8) return { c2o3de: 0, m2s3g: "签到天数错误", d2a3y: day };
  if (core.sign8.days.includes(day)) return { c2o3de: 0, m2s3g: "该天已领取", d2a3y: day };
  const cfg = readConfig(ctx.config, "s4i5gn_cfg");
  const stage = cfg && cfg["2"] && cfg["2"]["1"];
  let row = null;
  if (stage && typeof stage === "object") {
    for (const v of Object.values(stage)) {
      if (v && toInt(v.d2a3y, -1) === day) { row = v; break; }
    }
  }
  if (!row) return { c2o3de: 0, m2s3g: "签到配置缺失", d2a3y: day };
  const rewards = parseGain(String(row.s2i3gn || ""));
  if (rewards.length) grantRewards(core, rewards, ctx.config);
  core.sign8.days.push(day);
  core.sign8.days.sort((a, b) => a - b);
  try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  return { c2o3de: 1, m2s3g: "领取成功", d2a3y: day };
}

export const SIGN_HANDLERS = [
  { id: 11804, fn: claimDaySign, status: "partial", path: "systems/core/sign.js", note: "八日签到领取（s4i5gn_cfg[2][1] 奖励真实入货币/背包，按天去重；不校验活动开放期与领取顺序）" },
];
