// 11501 排行奖励（group-assignment: battle）。
// 读取社交库 __xk_social_system__ 中的真实玩家快照生成榜单奖励预览，避免占位空列表；
// 回包严格回显 t2y3pe 以确保客户端 bc1p11501r 正常收敛。
import { i64, num } from "./common.js";

const PATH = "systems/battle/rank.js";
const SOCIAL_SYS_UID = "__xk_social_system__";

function loadRankedPlayers(ctx, limit = 10) {
  try {
    const acc = ctx.store && typeof ctx.store.getAccount === "function"
      ? ctx.store.getAccount(SOCIAL_SYS_UID)
      : null;
    const db = acc && acc.xkSocialDb;
    const raw = db && db.players && typeof db.players === "object" ? Object.values(db.players) : [];
    const list = raw
      .filter((p) => p && num(p.id, 0) > 0)
      .sort((a, b) => num(b.fc, 0) - num(a.fc, 0) || num(b.level, 1) - num(a.level, 1) || num(a.id, 0) - num(b.id, 0))
      .slice(0, limit);
    if (list.length > 0) return list;
  } catch { /* ignore */ }
  if (ctx.player && num(ctx.player.id, 0) > 0) {
    return [{
      id: num(ctx.player.id, 0),
      name: String(ctx.player.name || ""),
      level: num(ctx.player.level, 1),
      fc: num(ctx.player?.state?.core?.f2c, 0),
      updatedAt: num(ctx.serverNow, Math.floor(Date.now() / 1000)),
    }];
  }
  return [];
}

function defaultFor(fields, overrides = {}) {
  const o = {};
  for (const f of fields || []) {
    if (Object.prototype.hasOwnProperty.call(overrides, f.name)) { o[f.name] = overrides[f.name]; continue; }
    if (f.type === "array") o[f.name] = [];
    else if (f.type === "string") o[f.name] = "";
    else if (f.type === "int64") o[f.name] = "0~0";
    else o[f.name] = 0;
  }
  return o;
}

export default {
  register(dispatch) {
    dispatch.register(11501, (ctx) => {
      const fields = ctx.proto.s1toc2.get(11501) || [];
      const req = ctx.data || {};
      const type = num(req.t2y3pe, 0);
      const top = loadRankedPlayers(ctx, 10);
      const now = num(ctx.serverNow, Math.floor(Date.now() / 1000));
      const r2a3nk_award_list = top.length > 0 ? [{
        a2w3ard_id: 1,
        t2y3pe: type,
        l2i3st: top.map((p, idx) => ({
          p2l3ayer_id: i64(p.id),
          r2a3nk: idx + 1,
          n2a3me: String(p.name || ""),
          l2e3vel: Math.max(1, num(p.level, 1)),
          s2h3ow: [],
          o2f3ficer: Math.max(1, num(p.officer, 1)),
          t2i3me: num(p.updatedAt, now),
        })),
        f2i3nish_limit: 0,
      }] : [];
      return defaultFor(fields, {
        t2y3pe: type,
        r2a3nk_award_list,
        s2e3rver_award_list: [],
        l2i3mit_award_list: [],
      });
    }, {
      status: "implemented",
      path: PATH,
      note: "11501 排行奖励：读取社交库真实玩家快照生成榜单奖励预览并回显 t2y3pe",
    });
  },
};
