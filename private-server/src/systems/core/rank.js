// 排行/榜单数据（11500/11502/11503，group-assignment: core）。
// 客户端进入主城后 rankctrl.bc1fNetConnect -> bc1frqRkInfo 会为每个榜单类型发送 11500。
// 客户端 bc1p11500r 会用回包 t2y3pe 去查本地 config（o4f5ficer_cfg 等），所以必须回显
// 请求里的 t2y3pe；之前 dispatcher 占位返回 t2y3pe=0，导致 n[0].m2e3nu_bg 崩溃并反复重试。
const PATH = "systems/core/rank.js";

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

export const RANK_HANDLERS = [
  {
    id: 11500,
    status: "partial",
    path: PATH,
    note: "11500 排行数据：回显 t2y3pe/p2a3ge 的占位空榜，避免客户端按 t2y3pe=0 查配置崩溃；真实排行数据未实现",
    fn: (ctx) => {
      const fields = ctx.proto.s1toc2.get(11500) || [];
      const req = ctx.data || {};
      return defaultFor(fields, {
        t2y3pe: Number(req.t2y3pe) || 0,
        p2a3ge: Number(req.p2a3ge) || 0,
        n2u3m: Number(req.n2u3m) || 0,
      });
    },
  },
  {
    id: 11502,
    status: "partial",
    path: PATH,
    note: "11502 领取排行奖励：占位失败提示",
    fn: (ctx) => defaultFor(ctx.proto.s1toc2.get(11502) || [], { c2o3de: 0, m2s3g: "本地私服：排行榜奖励尚未开放" }),
  },
  {
    id: 11503,
    status: "partial",
    path: PATH,
    note: "11503 排行点赞：占位返回当前类型与目标 id",
    fn: (ctx) => {
      const req = ctx.data || {};
      return defaultFor(ctx.proto.s1toc2.get(11503) || [], {
        c2o3de: 1,
        m2s3g: "ok",
        t2y3pe: Number(req.t2y3pe) || 0,
        i2d: req.i2d !== undefined ? req.i2d : "0~0",
      });
    },
  },
];

export default { register: undefined };
