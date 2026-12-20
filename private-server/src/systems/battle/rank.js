// 11501 排行奖励（group-assignment: battle）。
// 11500 返回后客户端会紧接发送 11501({t2y3pe})，回包需回显 t2y3pe；
// 奖励列表为空时 bc1p11501r 可以安全走完，不会卡住登录初始化。
const PATH = "systems/battle/rank.js";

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
      return defaultFor(fields, {
        t2y3pe: Number(req.t2y3pe) || 0,
        r2a3nk_award_list: [],
        s2e3rver_award_list: [],
        l2i3mit_award_list: [],
      });
    }, {
      status: "partial",
      path: PATH,
      note: "11501 排行奖励：回显 t2y3pe，占位空奖励列表；真实奖励未实现",
    });
  },
};
