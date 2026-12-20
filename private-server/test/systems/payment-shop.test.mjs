// 本地假支付链 + 右上角充值页 P0 读接口 + 212xx 总商店。
// 真实 protocol / config、临时 store、真实 dispatcher、真实 economy.register。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadProtocol,
  encodeFields,
  decodeFields,
  buildCSFrame,
  parseCSFrame,
  buildSCFrame,
  parseSCFrame,
} from "../../src/codec/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher, defaultForFields } from "../../src/systems/dispatch.js";
import { loadConfigs } from "../../src/config/index.js";
import { ensureCore } from "../../src/systems/core/state.js";
import economy from "../../src/systems/economy/index.js";
import { PENDING_TTL_MS } from "../../src/systems/economy/charge.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json");

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-payment-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openEnv(dataDir) {
  const store = createStore({ dataDir, log: () => {} });
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  economy.register(dispatch, { protocol, store, config, log: () => {} });
  return { store, dispatch };
}

function addPlayer(env, uid, name = "Pay", sex = 1) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  return env.store.createPlayer(uid, { name, sex });
}

let sessionSeq = 0;
function makeClient(store, player) {
  const live = typeof player === "number" ? store.getPlayer(player) : player;
  return {
    sid: ++sessionSeq,
    uid: live.uid,
    account: store.getAccount(live.uid),
    playerId: live.id,
    player: live,
    sent: [],
    send(id, data) { this.sent.push({ id, data }); },
    sendRaw() {},
    close() {},
    kick() {},
  };
}

function validateSent(raw) {
  const out = [];
  const fieldsFor = (id) => {
    const fields = protocol.s1toc2.get(id);
    assert.ok(fields, `reply ${id} has S→C schema`);
    return fields;
  };
  for (const msg of raw) {
    const fields = fieldsFor(msg.id);
    let bytes;
    assert.doesNotThrow(() => { bytes = encodeFields(fields, msg.data); }, `reply ${msg.id} encodable`);
    const frame = buildSCFrame(msg.id, bytes, 22);
    const parsed = parseSCFrame(frame, 22);
    assert.ok(parsed && parsed.id === msg.id, `S→C ${msg.id} parses`);
    out.push({ id: msg.id, decoded: decodeFields(fields, parsed.codec) });
  }
  return out;
}

async function call(env, client, id, input = {}) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `protocol ${id} has C→S schema`);
  const full = { ...defaultForFields(cFields, 0), ...(input || {}) };
  const bytes = encodeFields(cFields, full);
  const frame = buildCSFrame(id, bytes, 22, 39);
  const parsed = parseCSFrame(frame, 22);
  assert.ok(parsed && parsed.id === id);
  const decoded = decodeFields(cFields, parsed.payload);
  client.sent.length = 0;
  await env.dispatch.handle(client, id, decoded);
  const raw = client.sent.splice(0);
  const validated = validateSent(raw);
  const reply = validated.find((m) => m.id === id);
  return {
    reply: reply ? reply.decoded : null,
    pushes: validated.filter((m) => m.id !== id),
  };
}

function playerOf(env, player) {
  return env.store.getPlayer(player.id);
}

function ensureTestCore(env, player) {
  const p = playerOf(env, player);
  const r = ensureCore(p, config);
  if (r.changed) env.store.savePlayer(p);
  return r.core;
}

function gold(env, player) {
  return Number(ensureTestCore(env, player).currency.g2o3ld || 0);
}

function bagCount(env, player, baseId) {
  const core = ensureTestCore(env, player);
  return (core.bag?.items || [])
    .filter((x) => Number(x.b2a3se_id) === Number(baseId))
    .reduce((n, x) => n + Number(x.n2u3m || 0), 0);
}

function pushById(result, id) {
  return result.pushes.find((m) => m.id === id) || null;
}

test("11117 只建假单；21100 同会话结算、首充加赠、推 11101，重复不发货", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "pay1", "假支付一");
  const client = makeClient(env.store, player);
  const product = config.get("c4h5arge_cfg")["1"]["100001"];
  await call(env, client, 21101);
  const before = gold(env, player);

  const order = await call(env, client, 11117, { c2h3arge_id: 100001 });
  assert.equal(order.reply.c2o3de, 1);
  assert.equal(order.reply.c2h3arge_id, 100001);
  assert.ok(order.reply.o2r3der_id.length > 0);
  assert.ok(order.reply.e2x3t_info.length > 0);
  assert.equal(order.pushes.length, 0);
  assert.equal(gold(env, player), before);
  assert.equal(playerOf(env, player).state.economy.recharge.pending.chargeId, 100001);

  const settled = await call(env, client, 21100);
  assert.equal(settled.reply.c2o3de, 1);
  const expectFirst = Number(product.g2o3ld) + Number(product.f2i3rst_gift);
  assert.equal(gold(env, player), before + expectFirst);
  const p = playerOf(env, player);
  assert.equal(p.state.economy.recharge.pending, null);
  assert.equal(p.state.economy.recharge.purchased["100001"], 1);
  assert.equal(p.state.core.charge, Number(product.c2h3arge_gold));
  assert.equal(p.state.core.chargeGold, Number(product.c2h3arge_gold));
  assert.equal(p.state.core.vipExp, Number(product.v2i3p_exp));
  assert.ok(p.state.core.vipLev > 0);

  const push11101 = pushById(settled, 11101);
  assert.ok(push11101, "推送 11101 刷新玩家信息");
  assert.equal(push11101.decoded.g2o3ld, before + expectFirst);
  assert.equal(push11101.decoded.v2i3p_exp, Number(product.v2i3p_exp));
  assert.equal(push11101.decoded.v2i3p_lev, p.state.core.vipLev);
  assert.ok(pushById(settled, 21101), "推送 21101 首充/复充列表");
  assert.ok(pushById(settled, 11116), "推送 11116 累计充值");

  const duplicate = await call(env, client, 21100);
  assert.equal(duplicate.reply.c2o3de, 1);
  assert.equal(gold(env, player), before + expectFirst);
  assert.equal(playerOf(env, player).state.economy.recharge.purchased["100001"], 1);
  assert.equal(duplicate.pushes.length, 0);
});

test("取消遗留的旧会话 pending：登录 21100 不结算", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "pay2", "取消测试");
  const clientA = makeClient(env.store, player);
  await call(env, clientA, 21101);
  const before = gold(env, player);
  await call(env, clientA, 11117, { c2h3arge_id: 100001 });
  assert.ok(playerOf(env, player).state.economy.recharge.pending);

  // 新会话（重新登录）发 21100，不能把上一个会话取消弹窗遗留的 pending 结算。
  const clientB = makeClient(env.store, player);
  const login = await call(env, clientB, 21100);
  assert.equal(login.reply.c2o3de, 1);
  assert.equal(gold(env, player), before);
  assert.equal(playerOf(env, player).state.economy.recharge.pending, null);
  assert.equal(playerOf(env, player).state.economy.recharge.purchased["100001"], undefined);

  // 原会话再发 21100 也不会补发。
  const again = await call(env, clientA, 21100);
  assert.equal(again.reply.c2o3de, 1);
  assert.equal(gold(env, player), before);

  // 同一 WebSocket 会话内重进角色：登录首包 21101 后紧跟 21100，也不结算旧 pending。
  await call(env, clientA, 11117, { c2h3arge_id: 100001 });
  const loginRead = await call(env, clientA, 21101);
  assert.ok(Array.isArray(loginRead.reply.g2i3ft_list));
  const sameSessionLogin = await call(env, clientA, 21100);
  assert.equal(sameSessionLogin.reply.c2o3de, 1);
  assert.equal(gold(env, player), before);
  assert.equal(playerOf(env, player).state.economy.recharge.pending, null);
});

test("pending 超过有效期后 21100 只清理不发货", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "pay3", "过期测试");
  const client = makeClient(env.store, player);
  await call(env, client, 21101);
  const before = gold(env, player);
  await call(env, client, 11117, { c2h3arge_id: 100001 });
  const p = playerOf(env, player);
  p.state.economy.recharge.pending.createdAt = Date.now() - PENDING_TTL_MS - 1000;
  const res = await call(env, client, 21100);
  assert.equal(res.reply.c2o3de, 1);
  assert.equal(gold(env, player), before);
  assert.equal(playerOf(env, player).state.economy.recharge.pending, null);
  assert.equal(playerOf(env, player).state.economy.recharge.purchased["100001"], undefined);
});

test("11122 渠道/代金券确认直接发货，不依赖 21100", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "pay4", "代金券测试");
  const client = makeClient(env.store, player);
  const product = config.get("c4h5arge_cfg")["1"]["100001"];
  await call(env, client, 21101);
  const before = gold(env, player);
  const res = await call(env, client, 11122, {
    c2h3arge_id: 100001,
    c2o3upon_id: 7,
    m2o3ney_type: "local",
  });
  assert.equal(res.reply.c2o3de, 1);
  assert.equal(gold(env, player), before + Number(product.g2o3ld) + Number(product.f2i3rst_gift));
  const p = playerOf(env, player);
  assert.equal(p.state.economy.recharge.pending, null);
  assert.equal(p.state.economy.recharge.purchased["100001"], 1);
  assert.ok(pushById(res, 11101));
});

test("同商品第二次购买只给复充赠送；21101 返回已购 id", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "pay5", "复充测试");
  const client = makeClient(env.store, player);
  const product = config.get("c4h5arge_cfg")["1"]["100001"];
  await call(env, client, 21101);
  const before = gold(env, player);
  for (let i = 0; i < 2; i++) {
    const order = await call(env, client, 11117, { c2h3arge_id: 100001 });
    assert.equal(order.reply.c2o3de, 1);
    const settled = await call(env, client, 21100);
    assert.equal(settled.reply.c2o3de, 1);
  }
  const expected = Number(product.g2o3ld) * 2 +
    Number(product.f2i3rst_gift) + Number(product.a2g3ain_gift);
  assert.equal(gold(env, player), before + expected);
  const shop = await call(env, client, 21101);
  assert.deepEqual(shop.reply.g2i3ft_list, [{ i2d: 100001 }]);
  assert.equal(playerOf(env, player).state.economy.recharge.purchased["100001"], 2);
});

test("P0 读接口：21120/21122/23120/21149 字段可用", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "read1", "读接口");
  const client = makeClient(env.store, player);

  const monthly = await call(env, client, 21120);
  assert.ok(monthly.reply.l2i3st.length >= 2);
  for (const row of monthly.reply.l2i3st) {
    assert.equal(typeof row.i2d, "number");
    assert.equal(typeof row.g2o3ld, "number");
    assert.equal(typeof row.e2x3pire, "number");
    assert.equal(typeof row.t2i3mes, "number");
  }

  const vip = await call(env, client, 21122);
  assert.ok(Array.isArray(vip.reply.l2i3st) && vip.reply.l2i3st.length > 0);
  assert.equal(typeof vip.reply.d2a3y, "number");
  assert.equal(vip.reply.i2s3_done, 0);
  assert.equal(typeof vip.reply.l2i3st[0].g2i3ft_id, "number");
  assert.equal(typeof vip.reply.l2i3st[0].t2i3mes, "number");

  for (const type of [3, 4]) {
    const limited = await call(env, client, 23120, { t2y3pe: type });
    assert.equal(limited.reply.t2y3pe, type);
    assert.ok(limited.reply.n2e3xt_refresh_time > 0);
    assert.ok(limited.reply.s2h3ow_list.length > 0);
    assert.equal(typeof limited.reply.s2h3ow_list[0].g2i3ft_id, "number");
    assert.ok(Array.isArray(limited.reply.b2u3y_list));
  }

  const forever = await call(env, client, 21149);
  assert.deepEqual(forever.reply, { lead_status: 0, buy_status: 0, gift_status: 0 });
});

test("付费日常/周礼包/终身卡/礼品券按配置映射发货并推对应刷新", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "gift1", "礼包发货");
  const client = makeClient(env.store, player);

  // 101001 -> a4c5tivity_gift_cfg type=6 每日全民礼包
  const dailyOrder = await call(env, client, 11117, { c2h3arge_id: 101001 });
  assert.equal(dailyOrder.reply.c2o3de, 1);
  const daily = await call(env, client, 21100);
  const daily131 = pushById(daily, 23131);
  assert.ok(daily131, "每日礼包充值后推 23131");
  assert.ok(daily131.decoded.l2i3st.some((x) => x.b2u3y_times > 0));
  assert.ok(pushById(daily, 23133), "推 23133");

  // 102002 -> type=3 周礼包；首日只应发当前开服日窗口的 2002 礼包。
  const weeklyOrder = await call(env, client, 11117, { c2h3arge_id: 102002 });
  assert.equal(weeklyOrder.reply.c2o3de, 1);
  const weekly = await call(env, client, 21100);
  const weekly231 = pushById(weekly, 23120);
  assert.ok(weekly231, "周礼包充值后推 23120");
  assert.equal(weekly231.decoded.t2y3pe, 3);
  assert.ok(weekly231.decoded.b2u3y_list.some((x) => x.g2i3ft_id === 2002 && x.b2u3y_count === 1));

  // 261501 -> 终身卡
  const cardOrder = await call(env, client, 11117, { c2h3arge_id: 261501 });
  assert.equal(cardOrder.reply.c2o3de, 1);
  const card = await call(env, client, 21100);
  assert.ok(pushById(card, 21149), "终身卡充值后推 21149");
  const status = await call(env, client, 21149);
  assert.equal(status.reply.buy_status, 1);

  // 100901 -> type=21 礼品券礼包，发 9999995 x 6。
  const voucherOrder = await call(env, client, 11117, { c2h3arge_id: 100901 });
  assert.equal(voucherOrder.reply.c2o3de, 1);
  const voucherBefore = bagCount(env, player, 9999995);
  const voucher = await call(env, client, 21100);
  assert.equal(voucher.reply.c2o3de, 1);
  assert.equal(bagCount(env, player, 9999995), voucherBefore + 6);

  // 127022 -> type=5 皮肤，f4a5shion_shop_cfg 的 c2h3arge_id 映射 g2a3in_goods。
  const skinOrder = await call(env, client, 11117, { c2h3arge_id: 127022 });
  assert.equal(skinOrder.reply.c2o3de, 1);
  const skinBefore = bagCount(env, player, 61050301);
  const skin = await call(env, client, 21100);
  assert.equal(skin.reply.c2o3de, 1);
  assert.equal(bagCount(env, player, 61050301), skinBefore + 1);
});

test("212xx 总商店：列表/详情、购买扣费入包与限购、刷新、自动购买设置", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "shop1", "总商店");
  const client = makeClient(env.store, player);

  const list = await call(env, client, 21200);
  assert.ok(list.reply.s2h3ops.length >= 10);
  const shop101 = list.reply.s2h3ops.find((s) => s.s2h3op_id === 101);
  const shop102 = list.reply.s2h3ops.find((s) => s.s2h3op_id === 102);
  assert.ok(shop101 && shop102);
  for (const key of [
    "s2h3op_id", "t2i3me", "h2a3nd_time", "r2e3fresh_num", "i2d3s", "n2o3rmal",
    "b2u3y_ids", "i2s3_auto", "s2e3lect_ids", "f2r3ee_times", "m2a3x_times",
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(shop101, key), `shop entry missing ${key}`);
  }
  assert.ok(shop101.n2o3rmal.some((x) => x.i2d === 101001));
  // 102 是刷新商店，首日等级 1 应能抽到随机商品。
  assert.ok(shop102.i2d3s.length > 0);

  const detailBefore = await call(env, client, 21201, { s2h3op_id: 101 });
  assert.equal(detailBefore.reply.s2h3op_id, 101);
  assert.equal(detailBefore.reply.r2e3fresh_type, 1);
  assert.ok(detailBefore.reply.n2o3rmal.some((x) => x.i2d === 101001));

  const beforeGold = gold(env, player);
  const beforeItem = bagCount(env, player, 20210100);
  const buy = await call(env, client, 21203, {
    s2h3op_id: 101, i2d: 101001, p2o3s: 0, n2u3m: 1,
  });
  assert.equal(buy.reply.c2o3de, 1);
  assert.equal(buy.reply.n2u3m, 1);
  assert.equal(gold(env, player), beforeGold - 25);
  assert.equal(bagCount(env, player, 20210100), beforeItem + 1);
  assert.ok(pushById(buy, 21204), "购买后推 21204");

  const again = await call(env, client, 21203, {
    s2h3op_id: 101, i2d: 101001, p2o3s: 0, n2u3m: 1,
  });
  assert.equal(again.reply.c2o3de, 0);
  assert.equal(gold(env, player), beforeGold - 25);

  const detail102 = await call(env, client, 21201, { s2h3op_id: 102 });
  assert.equal(detail102.reply.r2e3fresh_num, 0);
  const refresh = await call(env, client, 21202, { s2h3op_id: 102 });
  assert.equal(refresh.reply.c2o3de, 1);
  const push21201 = pushById(refresh, 21201);
  assert.ok(push21201, "刷新后推 21201 详情");
  assert.equal(push21201.decoded.r2e3fresh_num, 1);
  const detail102After = await call(env, client, 21201, { s2h3op_id: 102 });
  assert.equal(detail102After.reply.r2e3fresh_num, 1);

  // 102 自动购买候选：使用规则 20101 的礼包 id，属于当前商店自动购买池。
  const shopCfg = config.get("s4h5op_cfg");
  const autoIds = Object.values(shopCfg["2"])
    .filter((it) => it.i2s3_auto && String(it.r2u3le_id) === "20101")
    .slice(0, 2)
    .map((it) => Number(it.i2d));
  assert.ok(autoIds.length > 0);
  const auto = await call(env, client, 21205, {
    s2h3op_id: 102, i2d3s: autoIds.map((i2d) => ({ i2d })),
  });
  assert.equal(auto.reply.c2o3de, 1);
  assert.equal(auto.reply.i2s3_auto, 1);
  assert.ok(auto.reply.i2d3s.some((x) => autoIds.includes(x.i2d) && x.i2s3_open === 1));
  const detailAuto = await call(env, client, 21201, { s2h3op_id: 102 });
  assert.deepEqual(
    detailAuto.reply.s2e3lect_ids.map((x) => x.i2d).sort((a, b) => a - b),
    autoIds.sort((a, b) => a - b),
  );
});

test("212xx 购买余额不足拒绝；重启后商店次数与购买状态保留", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  let player = addPlayer(env, "shop2", "商店重启");
  let client = makeClient(env.store, player);
  await call(env, client, 21200);
  const buy = await call(env, client, 21203, {
    s2h3op_id: 101, i2d: 101001, p2o3s: 0, n2u3m: 1,
  });
  assert.equal(buy.reply.c2o3de, 1);

  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const detail = await call(env, client, 21201, { s2h3op_id: 101 });
  assert.ok(detail.reply.b2u3y_list.some((x) => x.i2d === 101001 && x.n2u3m === 1));
  const again = await call(env, client, 21203, {
    s2h3op_id: 101, i2d: 101001, p2o3s: 0, n2u3m: 1,
  });
  assert.equal(again.reply.c2o3de, 0);

  // 把星钻清零后，购买未买过的付费商品应被余额校验拒绝。
  player = playerOf(env, player);
  player.state.core.currency.g2o3ld = 0;
  env.store.savePlayer(player);
  const poor = await call(env, client, 21203, {
    s2h3op_id: 101, i2d: 101002, p2o3s: 0, n2u3m: 1,
  });
  assert.equal(poor.reply.c2o3de, 0);
});
