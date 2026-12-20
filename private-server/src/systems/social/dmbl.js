// dmbl（战斗/布阵）团队数据：12016 是客户端进入主城后自动请求的协议
// （dmblctrl.bc1fNetConnect → bc1ToSer(12016,{t2y3pe_list:[... gameShow(99) ...]})）。
// 若服务端返回空的 l2i3st，客户端 bc1p12016r 会走 else 分支 bc1fopdmblv([])，
// 随后在 dmblview 中读取 undefined.s2c3ene_id 崩溃（真机实测 78% 卡加载）。
// 本地私服返回与请求 t2y3pe 对应的“gameShow(99)”条目：客户端置 s=true 跳过自动打开战斗视图，
// 同时把空队伍写入 xkaSignM，主城可继续加载。真实战斗数据尚未实现（partial）。
const PATH = "systems/social/index.js";
const GAME_SHOW = 99; // dmblconst: r.gameShow = 99
const ADM_MONS = 54;
const ADM_MONS_TEST = 55;

import { ensureCore } from "../core/state.js";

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

function isAdmMons(value) {
  const n = Number(value);
  return n === ADM_MONS || n === ADM_MONS_TEST;
}

/** 主城怪战斗（Dmbl 54/55）的初始队伍：用当前角色的英雄填充前 5 个位置。 */
function admMonsTeam(ctx) {
  const out = [];
  if (!ctx || !ctx.player) return out;
  let core = null;
  try {
    const r = ensureCore(ctx.player, ctx.config);
    core = r && r.core ? r.core : null;
  } catch {
    core = null;
  }
  const list = core && core.heroes && Array.isArray(core.heroes.list) ? core.heroes.list : [];
  const owner = ctx.player && ctx.player.id !== undefined ? ctx.player.id : 0;
  for (let i = 0; i < list.length && i < 5; i++) {
    const hero = list[i];
    const heroId = Number(hero && hero.i2d);
    if (!Number.isFinite(heroId) || heroId <= 0) continue;
    out.push({
      p2o3s: i + 1,
      i2d: Math.trunc(heroId),
      p2l3ayer_id: owner,
      h2n3_base_id: 0,
    });
  }
  return out;
}

export function registerDmbl(dispatch, deps) {
  const protocol = deps && deps.protocol;
  if (!protocol || !protocol.s1toc2) return;

  dispatch.register(12016, (ctx) => {
    const fields = ctx.proto.s1toc2.get(12016) || [];
    const listField = fields.find((f) => f.name === "l2i3st");
    const itemFields = (listField && listField.fields) || [];
    const req = Array.isArray(ctx.data.t2y3pe_list) ? ctx.data.t2y3pe_list : [];
    const list = req.map((t) => {
      const type = Number(t.t2y3pe) || 0;
      const sign = Number(t.s2i3gn) || 0;
      if (isAdmMons(type) || isAdmMons(sign)) {
        const team = admMonsTeam(ctx);
        return defaultFor(itemFields, {
          t2y3pe: type || sign,
          s2i3gn: isAdmMons(sign) ? sign : type,
          s2c3ene_id: 0,
          p2o3s_list: team,
          e2n3emy_hero_list: [],
          r2e3nt_list: [],
          h2p3_list: [],
          e2n3emy_show: [],
          e2n3emy_name: "",
          empty: 0,
        });
      }
      return defaultFor(itemFields, {
        t2y3pe: type,
        s2i3gn: GAME_SHOW,
        s2c3ene_id: 0,
        p2o3s_list: [],
        e2n3emy_hero_list: [],
        r2e3nt_list: [],
        h2p3_list: [],
        e2n3emy_show: [],
        e2n3emy_name: "",
        empty: 0,
      });
    });
    return { l2i3st: list };
  }, {
    status: "partial",
    path: PATH,
    note: "12016 团队/战斗数据：普通模式仍返回 gameShow(99)；主城怪 54/55 返回真实 battle 列表与当前英雄队伍，进入 Dmbl 战斗界面",
  });

  // 12015 发起战斗/布阵确认：本地尚未实现战斗，明确返回失败提示（不卡死、不让客户端按空列表打开战斗）
  dispatch.register(12015, (ctx) => {
    const fields = ctx.proto.s1toc2.get(12015) || [];
    const listField = fields.find((f) => f.name === "l2i3st");
    const itemFields = (listField && listField.fields) || [];
    const req = Array.isArray(ctx.data.l2i3st) ? ctx.data.l2i3st : [];
    const adm = req.some((t) => isAdmMons(t.t2y3pe) || isAdmMons(t.s2i3gn));
    const list = req.map((t) => defaultFor(itemFields, {
      t2y3pe: Number(t.t2y3pe) || 0,
      s2i3gn: Number(t.s2i3gn) || 0,
      p2a3ram: String(t.p2a3ram ?? ""),
    }));
    return {
      c2o3de: adm ? 1 : 0,
      m2s3g: adm ? "ok" : "本地私服：战斗/布阵尚未开放",
      l2i3st: list,
    };
  }, {
    status: "partial",
    path: PATH,
    note: "12015 发起战斗：主城怪 54/55 返回成功并回显队伍/参数，客户端随后发 13417；其它模式仍返回未开放",
  });
}

export default { register: registerDmbl };
