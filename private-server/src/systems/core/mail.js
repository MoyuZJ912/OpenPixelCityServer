// systems/core · 邮件列表/已读/领取附件/删除
import {
  ensureCore, toInt, grantRewards, applyPlayerLevelUp, pushPlayerLevelUp, pushRewardTip, addBagItem,
  bagItemView, bagTypeForBase, CURRENCY_NAMES,
} from "./state.js";
import { playerInfo } from "./player.js";

function need(ctx) {
  if (!ctx.player) return null;
  return ensureCore(ctx.player, ctx.config);
}

function save(ctx, changed) {
  if (changed) {
    try { ctx.store.savePlayer(ctx.player); } catch { /* 持久化异常由上层记录 */ }
  }
}

function mailView(m) {
  return {
    i2d: String(m.i2d ?? ""),
    s2t3atus: toInt(m.s2t3atus, 0),
    s2e3nd_time: toInt(m.s2e3nd_time, 0),
    e2x3pir_time: toInt(m.e2x3pir_time, 0),
    t2i3tle: String(m.t2i3tle ?? ""),
    c2o3ntent: String(m.c2o3ntent ?? ""),
    a2s3sets: (Array.isArray(m.a2s3sets) ? m.a2s3sets : []).map((a) => ({
      t2y3pe: toInt(a.t2y3pe, 0),
      v2a3l: Math.max(0, toInt(a.v2a3l, 0)),
    })),
    i2t3em: (Array.isArray(m.i2t3em) ? m.i2t3em : []).map((it) => ({
      b2a3se_id: toInt(it.b2a3se_id, 0),
      b2i3nd: toInt(it.b2i3nd, 1),
      n2u3m: toInt(it.n2u3m, 0),
      e2x3attr: (Array.isArray(it.e2x3attr) ? it.e2x3attr : []).map((x) => ({
        t2y3pe: toInt(x.t2y3pe, 0),
        v2a3lue: Math.max(0, toInt(x.v2a3lue, 0)),
      })),
    })),
    c2o3llect_status: toInt(m.c2o3llect_status, 0),
    f2r3om_player_id: typeof m.f2r3om_player_id === "string" ? m.f2r3om_player_id : "0~0",
    f2r3om_name: String(m.f2r3om_name ?? ""),
    t2y3pe: toInt(m.t2y3pe, 1),
    i2c3on: toInt(m.i2c3on, 0),
  };
}

function findMail(core, id) {
  return core.mails.list.find((m) => String(m.i2d) === String(id)) || null;
}

function hasAttachments(m) {
  const items = Array.isArray(m.i2t3em) ? m.i2t3em : [];
  const assets = Array.isArray(m.a2s3sets) ? m.a2s3sets : [];
  return items.length > 0 || assets.length > 0;
}

// 11401 邮件列表
export function mailList(ctx) {
  const r = need(ctx);
  if (!r) return null;
  if (r.changed) save(ctx, r.changed);
  return { s2i3gn: 0, m2a3ils: r.core.mails.list.map(mailView) };
}

// 11402 标记已读
export function markRead(ctx) {
  const r = need(ctx);
  if (!r) return { i2d3s: [] };
  const { core } = r;
  const requested = Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s : [];
  const out = [];
  for (const row of requested) {
    const m = findMail(core, row && row.i2d);
    if (!m) continue;
    m.s2t3atus = 1;
    out.push({ i2d: String(m.i2d) });
  }
  if (out.length) save(ctx, true);
  else if (r.changed) save(ctx, r.changed);
  return { i2d3s: out };
}

// 11403 打开单封邮件
export function openMail(ctx) {
  const r = need(ctx);
  if (!r) return { i2d: String(ctx.data.i2d ?? "") };
  const m = findMail(r.core, ctx.data.i2d);
  if (m && toInt(m.s2t3atus, 0) === 0) {
    m.s2t3atus = 1;
    save(ctx, true);
  } else if (r.changed) save(ctx, r.changed);
  return { i2d: String(ctx.data.i2d ?? "") };
}

// 11404 领取附件
export function claimMail(ctx) {
  const r = need(ctx);
  if (!r) return { i2d3s: [] };
  const { core } = r;
  const type = toInt(ctx.data.t2y3pe, 0);
  const requested = Array.isArray(ctx.data.i2d3s) ? ctx.data.i2d3s : [];
  const out = [];
  let changed = false;
  let gotPlayerExp = false;
  let currencyChanged = false;
  const addedItems = [];
  const tipRewards = [];
  for (const row of requested) {
    const m = findMail(core, row && row.i2d);
    if (!m) continue;
    if (type && toInt(m.t2y3pe, 1) !== type) continue;
    if (toInt(m.c2o3llect_status, 0) !== 0) continue;
    // 附件物品
    for (const it of Array.isArray(m.i2t3em) ? m.i2t3em : []) {
      const base = toInt(it.b2a3se_id, 0);
      const num = toInt(it.n2u3m, 0);
      if (base > 0 && num > 0) {
        const added = addBagItem(core, base, num, ctx.config, { bind: toInt(it.b2i3nd, 1), allowOverflow: true });
        if (added) {
          addedItems.push(added);
          tipRewards.push({ id: base, num });
        }
      }
    }
    // 资产（货币 type = CurrencyId）
    const assets = Array.isArray(m.a2s3sets) ? m.a2s3sets : [];
    const rewards = assets.map((a) => ({ id: toInt(a.t2y3pe, 0), num: toInt(a.v2a3l, 0) }));
    if (rewards.length) {
      grantRewards(core, rewards, ctx.config);
      for (const rw of rewards) if (rw.id > 0 && rw.num > 0) tipRewards.push(rw);
      if (rewards.some((rw) => rw.id === 4 && rw.num > 0)) gotPlayerExp = true;
      if (rewards.some((rw) => CURRENCY_NAMES[rw.id] && rw.num > 0)) currencyChanged = true;
    }
    m.c2o3llect_status = 1;
    m.s2t3atus = 1;
    out.push({ i2d: String(m.i2d) });
    changed = true;
  }
  const lvResult = gotPlayerExp ? applyPlayerLevelUp(ctx.player, core, ctx.config) : null;
  if (changed || r.changed) save(ctx, true);
  if (changed && typeof ctx.send === "function") {
    try {
      const byType = new Map();
      const seenUid = new Set();
      for (const it of addedItems) {
        if (!it || seenUid.has(it.i2d)) continue;
        seenUid.add(it.i2d);
        const bt = bagTypeForBase(toInt(it.b2a3se_id, 0), ctx.config);
        if (!byType.has(bt)) byType.set(bt, []);
        byType.get(bt).push(bagItemView(it));
      }
      for (const [bt, list] of byType) ctx.send(11303, { t2y3pe: bt, l2i3st: list });
      if (currencyChanged || gotPlayerExp) {
        const view = playerInfo(ctx);
        if (view) ctx.send(11101, view);
      }
    } catch { /* ignore */ }
    pushPlayerLevelUp(ctx, lvResult);
    pushRewardTip(ctx, tipRewards, 1);
  }
  return { i2d3s: out };
}

// 11405 删除邮件（按类型，保留仍有未领取附件的邮件）
export function deleteMail(ctx) {
  const r = need(ctx);
  if (!r) return { c2o3de: 0, m2s3g: "未进入角色", i2d3s: [] };
  const { core } = r;
  const type = toInt(ctx.data.t2y3pe, 0);
  const removed = [];
  const keep = [];
  for (const m of core.mails.list) {
    const matchType = !type || toInt(m.t2y3pe, 1) === type;
    const allowed = toInt(m.c2o3llect_status, 0) === 1 || !hasAttachments(m);
    if (matchType && allowed) removed.push({ i2d: String(m.i2d) });
    else keep.push(m);
  }
  if (removed.length === 0) {
    if (r.changed) save(ctx, r.changed);
    return { c2o3de: 0, m2s3g: "没有可删除的邮件", i2d3s: [] };
  }
  core.mails.list = keep;
  save(ctx, true);
  return { c2o3de: 1, m2s3g: "删除成功", i2d3s: removed };
}

export const MAIL_HANDLERS = [
  { id: 11401, fn: mailList, status: "implemented", path: "systems/core/mail.js", note: "邮件列表（state.core.mails，含欢迎邮件与测试邮件）" },
  { id: 11402, fn: markRead, status: "implemented", path: "systems/core/mail.js", note: "标记已读" },
  { id: 11403, fn: openMail, status: "implemented", path: "systems/core/mail.js", note: "打开单封邮件并置已读" },
  { id: 11404, fn: claimMail, status: "implemented", path: "systems/core/mail.js", note: "领取附件（物品进背包、资产进货币，不重复领取）" },
  { id: 11405, fn: deleteMail, status: "implemented", path: "systems/core/mail.js", note: "按类型删除邮件（保留有未领取附件的邮件）" },
];
