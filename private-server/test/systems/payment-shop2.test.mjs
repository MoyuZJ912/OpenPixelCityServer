// 充值/商店/福利 P1：月卡、VIP、特权、皮肤、终身卡、限购免费领取、
// 每日充值、战令/基金分桶与门槛校验。真实 protocol/config/临时 store。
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
import battle from "../../src/systems/battle/index.js";
import { advanceBattlePass, configIndex } from "../../src/systems/battle/common.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json");

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-payment2-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openEnv(dataDir, withBattle = false) {
  const store = createStore({ dataDir, log: () => {} });
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  economy.register(dispatch, { protocol, store, config, log: () => {} });
  if (withBattle) battle.register(dispatch, { protocol, store, config, log: () => {} });
  return { store, dispatch };
}

function addPlayer(env, uid, name = "Pay2") {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  return env.store.createPlayer(uid, { name, sex: 1 });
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
  for (const msg of raw) {
    const fields = protocol.s1toc2.get(msg.id);
    assert.ok(fields, `push/reply ${msg.id} has S→C schema`);
    let bytes;
    assert.doesNotThrow(() => { bytes = encodeFields(fields, msg.data); }, `message ${msg.id} encodable`);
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
    all: validated,
  };
}

function coreOf(env, player) {
  const p = env.store.getPlayer(player.id);
  const r = ensureCore(p, config);
  if (r.changed) env.store.savePlayer(p);
  return r.core;
}

function currency(env, player, name) {
  return Number(coreOf(env, player).currency[name] || 0);
}

function bagCount(env, player, baseId) {
  const core = coreOf(env, player);
  return (core.bag?.items || [])
    .filter((x) => Number(x.b2a3se_id) === Number(baseId))
    .reduce((n, x) => n + Number(x.n2u3m || 0), 0);
}

async function buy(env, client, chargeId) {
  const made = await call(env, client, 11117, { c2h3arge_id: chargeId });
  assert.equal(made.reply.c2o3de, 1, `11117 ${chargeId}`);
  const settled = await call(env, client, 21100, {});
  assert.equal(settled.reply.c2o3de, 1, `21100 ${chargeId}`);
  return settled;
}

test("21121 月卡：累计充值达标激活、发 30 天奖励、幂等", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "mcard");
  const client = makeClient(env.store, player);
  const core = coreOf(env, player);
  core.chargeGold = 300;
  core.charge = 300;
  env.store.savePlayer(env.store.getPlayer(player.id));

  // 先触发 economy 首次初始化（把旧 items 桥接到 core 背包/货币）
  await call(env, client, 21101, {});
  const before = currency(env, player, "g2o3ld");
  const res = await call(env, client, 21121, { i2d: 1 });
  assert.equal(res.reply.c2o3de, 1);
  assert.equal(res.reply.i2d, 1);
  assert.equal(currency(env, player, "g2o3ld"), before + 300 * 30);
  const list = await call(env, client, 21120, {});
  const card = list.reply.l2i3st.find((x) => x.i2d === 1);
  assert.ok(card);
  assert.equal(card.t2i3mes, 1);
  assert.ok(card.e2x3pire > Math.floor(Date.now() / 1000));
  assert.equal(card.g2o3ld, 300);

  const again = await call(env, client, 21121, { i2d: 1 });
  assert.equal(again.reply.c2o3de, 0);
});

test("21123/21124 VIP 礼包与每日礼包：等级/限购校验，充值天数驱动", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "vip");
  const client = makeClient(env.store, player);

  const c2o3in = currency(env, player, "c2o3in");
  const heroExp = currency(env, player, "h2e3ro_exp");
  const gift = await call(env, client, 21123, { v2i3p_lev: 0, g2i3ft_id: 7001 });
  assert.equal(gift.reply.c2o3de, 1);
  assert.equal(gift.reply.t2i3mes, 1);
  assert.equal(currency(env, player, "c2o3in"), c2o3in + 20000);
  assert.equal(currency(env, player, "h2e3ro_exp"), heroExp + 10000);
  const again = await call(env, client, 21123, { v2i3p_lev: 0, g2i3ft_id: 7001 });
  assert.equal(again.reply.c2o3de, 0);

  // 未购买付费充值 VIP 礼包不能通过 21125；等级不足也被拒绝
  const notOwned = await call(env, client, 21125, { v2i3p_lev: 0, g2i3ft_id: 7001 });
  assert.equal(notOwned.reply.c2o3de, 0);
  const lowLevel = await call(env, client, 21125, { v2i3p_lev: 20, g2i3ft_id: 7021 });
  assert.equal(lowLevel.reply.c2o3de, 0);

  // 真实充值 6 元：VIP 经验 60，触发 VIP 升级推送 21126，并累计充值天数
  const settled = await buy(env, client, 100001);
  assert.ok(settled.pushes.some((m) => m.id === 21126 && m.decoded.n2e3w_lev > 0));
  const beforeExp = Number(env.store.getPlayer(player.id).state.core.vipExp || 0);
  const vip = await call(env, client, 21122, {});
  assert.equal(vip.reply.d2a3y, 1);
  assert.equal(vip.reply.i2s3_done, 0);
  const daily = await call(env, client, 21124, {});
  assert.equal(daily.reply.c2o3de, 1);
  assert.equal(Number(env.store.getPlayer(player.id).state.core.vipExp || 0), beforeExp + 20);
  const dailyAgain = await call(env, client, 21124, {});
  assert.equal(dailyAgain.reply.c2o3de, 0);
  const vip2 = await call(env, client, 21122, {});
  assert.equal(vip2.reply.i2s3_done, 1);
});

test("特权 21129/21130/21132/21135：充值激活、每日领取、星钻直购与推送", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "priv");
  const client = makeClient(env.store, player);

  // 100202 招募周卡（18元，type=7）激活 p4r5ivilege_cfg 特权 1（7 天）
  const bought = await buy(env, client, 100202);
  assert.ok(bought.pushes.some((m) => m.id === 21131 && m.decoded.i2d === 1));
  const list = await call(env, client, 21130, {});
  const p1 = list.reply.l2i3st.find((x) => x.i2d === 1);
  assert.ok(p1);
  assert.ok(p1.e2x3pire > Math.floor(Date.now() / 1000));

  const recruits = bagCount(env, player, 20210100);
  const claimed = await call(env, client, 21129, { id: 1, day: 1 });
  assert.equal(claimed.reply.code, 1);
  assert.equal(claimed.reply.id, 1);
  assert.equal(claimed.reply.day, 1);
  assert.equal(bagCount(env, player, 20210100), recruits + 10);
  const claimedAgain = await call(env, client, 21129, { id: 1, day: 1 });
  assert.equal(claimedAgain.reply.code, 0);

  // 21132 星钻直购特权 3（980 星钻，永久）
  const gold = currency(env, player, "g2o3ld");
  const direct = await call(env, client, 21132, { i2d: 3 });
  assert.equal(direct.reply.c2o3de, 1);
  assert.equal(currency(env, player, "g2o3ld"), gold - 980);
  assert.ok(direct.pushes.some((m) => m.id === 21131 && m.decoded.i2d === 3));
  const list2 = await call(env, client, 21130, {});
  assert.ok(list2.reply.l2i3st.some((x) => x.i2d === 3 && x.e2x3pire === 0));
  const directAgain = await call(env, client, 21132, { i2d: 3 });
  assert.equal(directAgain.reply.c2o3de, 0);
  const ack = await call(env, client, 21135, {});
  assert.equal(ack.reply.c2o3de, 1);
  assert.equal(ack.reply.r2e3d, 0);
});

test("皮肤商城 21110/21111/21112：列表字段、充值皮肤入包并刷新", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "skin");
  const client = makeClient(env.store, player);

  const list = await call(env, client, 21110, {});
  assert.ok(list.reply.l2i3st.length >= 1);
  for (const row of list.reply.l2i3st) {
    assert.ok(row.i2d > 0);
    assert.ok(row.s2t3ar >= 0);
    assert.ok(row.t2i3mes >= 0);
  }
  // 当前配置全部为充值购买(type=2)，21111 必须拒绝
  const reject = await call(env, client, 21111, { i2d: 10501011 });
  assert.equal(reject.reply.c2o3de, 0);

  const before = bagCount(env, player, 61050301);
  const bought = await buy(env, client, 127022);
  assert.ok(bought.pushes.some((m) => m.id === 21112));
  assert.equal(bagCount(env, player, 61050301), before + 1);
  const list2 = await call(env, client, 21110, {});
  const row = list2.reply.l2i3st.find((x) => x.i2d === 10501011);
  assert.equal(row.s2t3ar, 1);
});

test("终身卡 21149/21150：购买激活三状态，引导/每日领取每日一次", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "forever");
  const client = makeClient(env.store, player);

  const read0 = await call(env, client, 21149, {});
  assert.equal(read0.reply.buy_status, 0);
  await buy(env, client, 261501);
  const read1 = await call(env, client, 21149, {});
  assert.equal(read1.reply.buy_status, 1);
  assert.equal(read1.reply.lead_status, 1);
  assert.equal(read1.reply.gift_status, 1);

  const diamond = currency(env, player, "g2o3ld");
  const lead = await call(env, client, 21150, { sign: 1 });
  assert.equal(lead.reply.code, 1);
  assert.equal(currency(env, player, "g2o3ld"), diamond + 100);
  const read2 = await call(env, client, 21149, {});
  assert.equal(read2.reply.lead_status, 0);
  const leadAgain = await call(env, client, 21150, { sign: 1 });
  assert.equal(leadAgain.reply.code, 0);

  const recruits = bagCount(env, player, 20210100);
  const gift = await call(env, client, 21150, { sign: 2 });
  assert.equal(gift.reply.code, 1);
  assert.equal(bagCount(env, player, 20210100), recruits + 10);
  const read3 = await call(env, client, 21149, {});
  assert.equal(read3.reply.gift_status, 2);
  const giftAgain = await call(env, client, 21150, { sign: 2 });
  assert.equal(giftAgain.reply.code, 0);
});

test("限购礼包 23121：开放日/免费校验、限购与本期次数", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "limited");
  const client = makeClient(env.store, player);
  const live = env.store.getPlayer(player.id);
  live.openTime = Math.floor(Date.now() / 1000) - 8 * 86400;
  env.store.savePlayer(live);

  const read = await call(env, client, 23120, { t2y3pe: 3 });
  assert.equal(read.reply.t2y3pe, 3);
  assert.ok(read.reply.s2h3ow_list.some((x) => x.g2i3ft_id === 2101));
  // 2101 是第 8-14 天开放的免费周礼包
  const gold = currency(env, player, "g2o3ld");
  const got = await call(env, client, 23121, { g2i3ft_id: 2101 });
  assert.equal(got.reply.c2o3de, 1);
  assert.equal(got.reply.g2i3ft_id, 2101);
  assert.equal(currency(env, player, "g2o3ld"), gold + 20);
  const again = await call(env, client, 23121, { g2i3ft_id: 2101 });
  assert.equal(again.reply.c2o3de, 0);
  const read2 = await call(env, client, 23120, { t2y3pe: 3 });
  assert.ok(read2.reply.b2u3y_list.some((x) => x.g2i3ft_id === 2101 && x.b2u3y_count === 1));

  // 付费礼包不能通过 23121 免费领取
  const paid = await call(env, client, 23121, { g2i3ft_id: 2102 });
  assert.equal(paid.reply.c2o3de, 0);
});

test("每日充值 21133/21134：真实充值驱动天数，领奖按天幂等", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "daily");
  const client = makeClient(env.store, player);

  await buy(env, client, 100001);
  const view = await call(env, client, 21133, {});
  assert.equal(view.reply.a2c3c_charge, 60);
  assert.equal(view.reply.d2a3ily_charged, 60);
  assert.equal(view.reply.a2c3c_day, 1);
  assert.equal(view.reply.m2a3x_day, 3);
  assert.ok(view.reply.l2i3st.length >= 1);
  assert.ok(view.reply.l2i3st.every((x) => Array.isArray(x.g2o3ods) && x.g2o3ods.length > 0));

  const before = bagCount(env, player, 2405020);
  const claim = await call(env, client, 21134, { d2a3y: 1 });
  assert.equal(claim.reply.c2o3de, 1);
  assert.equal(claim.reply.d2a3y, 1);
  assert.equal(bagCount(env, player, 2405020), before + 2);
  const again = await call(env, client, 21134, { d2a3y: 1 });
  assert.equal(again.reply.c2o3de, 0);
  const day2 = await call(env, client, 21134, { d2a3y: 2 });
  assert.equal(day2.reply.c2o3de, 0);
  const view2 = await call(env, client, 21133, {});
  assert.equal(view2.reply.a2c3c_day, 1);
  assert.ok(view2.reply.a2w3arded_list.some((x) => x.d2a3y === 1));
});

test("23100/23101/23104：战令分桶、付费门槛、等级/天数进度与 23102/23103 推送", async (t) => {
  const env = openEnv(makeTempDir(t), true);
  const player = addPlayer(env, "pass");
  const client = makeClient(env.store, player);

  // 购买地下城战令1（100101，type=2）：查 t4o5ken_cfg 激活分桶并推 23102
  const settle = await buy(env, client, 100101);
  assert.ok(settle.pushes.some((m) => m.id === 23102 && m.decoded.t2y3pe === 101 && m.decoded.s2u3b_type === 1));
  const read = await call(env, client, 23100, { t2y3pe: 101 });
  assert.equal(read.reply.t2y3pe, 101);
  assert.equal(read.reply.i2s3_charge, 1);
  assert.equal(read.reply.s2u3b_type, 1);

  // 23101：进度不足（140 档）不可领；已购买后付费档可领
  const live = env.store.getPlayer(player.id);
  live.state.battlePass.byType["101"].s2c3hedule = 5;
  env.store.savePlayer(live);
  const itemBefore = bagCount(env, player, 20110101);
  const claim = await call(env, client, 23101, {
    t2y3pe: 101,
    n2o3rmal: [{ i2d: 10101 }, { i2d: 10110 }],
    c2h3arge: [{ i2d: 10101 }],
  });
  assert.equal(claim.reply.c2o3de, 1);
  assert.deepEqual(claim.reply.n2o3rmal, [{ i2d: 10101 }]);
  assert.deepEqual(claim.reply.c2h3arge, [{ i2d: 10101 }]);
  assert.equal(bagCount(env, player, 20110101), itemBefore + 100 + 500);
  const dup = await call(env, client, 23101, {
    t2y3pe: 101,
    n2o3rmal: [{ i2d: 10101 }],
    c2h3arge: [{ i2d: 10101 }],
  });
  assert.deepEqual(dup.reply.n2o3rmal, []);
  assert.deepEqual(dup.reply.c2h3arge, []);

  // 23104 基金：subtype 由配置推断，成长基金进度=角色等级
  const fund = await call(env, client, 23104, { l2i3st: [{ t2y3pe: 301 }] });
  assert.equal(fund.reply.l2i3st[0].t2y3pe, 301);
  assert.equal(fund.reply.l2i3st[0].s2u3b_type, 2);
  assert.equal(fund.reply.l2i3st[0].s2c3hedule, Number(env.store.getPlayer(player.id).level || 1));

  // 购买特惠基金（401）：购买后第 1 天进度=1
  await buy(env, client, 100401);
  const fund2 = await call(env, client, 23104, { l2i3st: [{ t2y3pe: 401 }] });
  assert.equal(fund2.reply.l2i3st[0].s2u3b_type, 2);
  assert.equal(fund2.reply.l2i3st[0].i2s3_charge, 1);
  assert.ok(fund2.reply.l2i3st[0].s2c3hedule >= 1 && fund2.reply.l2i3st[0].s2c3hedule <= 30);

  // 名门战令（601, mapping=3）：进度随官职/领地等级 officer.level 同步，可正常领奖 60101
  const officerLive = env.store.getPlayer(player.id);
  officerLive.state.economy = officerLive.state.economy || {};
  officerLive.state.economy.officer = { level: 2, progress: {}, claimed: {} };
  env.store.savePlayer(officerLive);
  const fameRead = await call(env, client, 23100, { t2y3pe: 601 });
  assert.equal(fameRead.reply.t2y3pe, 601);
  assert.equal(fameRead.reply.s2c3hedule, 2, "601 进度应动态取 officer.level");
  const fameItemBefore = bagCount(env, player, 20210100);
  const fameClaim = await call(env, client, 23101, {
    t2y3pe: 601,
    n2o3rmal: [{ i2d: 60101 }],
    c2h3arge: [],
  });
  assert.equal(fameClaim.reply.c2o3de, 1);
  assert.deepEqual(fameClaim.reply.n2o3rmal, [{ i2d: 60101 }]);
  assert.equal(bagCount(env, player, 20210100), fameItemBefore + 5);

  // 23103 推送：16802 通关推进映射到该副本的战令桶
  const idx = configIndex(config);
  const pushes = [];
  const p = env.store.getPlayer(player.id);
  const changed = advanceBattlePass(p, 101, 1010002, idx, {
    send(id, data) { pushes.push({ id, data }); },
  });
  assert.equal(changed, true);
  assert.ok(pushes.some((m) => m.id === 23103 && m.data.t2y3pe === 101 && m.data.s2c3hedule === 1010002));

  // 旧单对象存档迁移到 byType
  const legacy = env.store.getPlayer(player.id);
  legacy.state.battlePass = {
    t2y3pe: 101,
    s2c3hedule: 7,
    i2s3_charge: 0,
    n2o3rmal: [10101],
    c2h3arge: [],
    e2n3d_time: 0,
    s2u3b_type: 1,
  };
  env.store.savePlayer(legacy);
  const migrated = await call(env, client, 23100, { t2y3pe: 101 });
  assert.equal(migrated.reply.s2c3hedule, 7);
  assert.ok(env.store.getPlayer(player.id).state.battlePass.byType["101"]);
});

test("22204/22205 每日首充：按开服天数与累计充值校验，领取幂等", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "dailyfirst");
  const client = makeClient(env.store, player);
  await buy(env, client, 100001);

  const view = await call(env, client, 22204, {});
  assert.equal(view.reply.c2h3arge, 60);
  const reward = view.reply.r2e3ward;
  assert.ok(Array.isArray(reward));
  const before = bagCount(env, player, 20210100);
  const claim = await call(env, client, 22205, { i2d: 1001 });
  assert.equal(claim.reply.r2e3s, 1);
  assert.equal(claim.reply.i2d, 1001);
  assert.equal(bagCount(env, player, 20210100), before + 10);
  const again = await call(env, client, 22205, { i2d: 1001 });
  assert.equal(again.reply.r2e3s, 0);
  const view2 = await call(env, client, 22204, {});
  assert.ok(view2.reply.r2e3ward.some((x) => x.i2d === 1001));
  // 未达标档位（1002 需要第 2 天/更高充值）不可领
  const wrongDay = await call(env, client, 22205, { i2d: 1002 });
  assert.equal(wrongDay.reply.r2e3s, 0);
});

test("23134/23135/23137 超值首充：购买后按天领奖，未购买/未到天数拒绝", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "superfirst");
  const client = makeClient(env.store, player);
  const live = env.store.getPlayer(player.id);
  live.openTime = Math.floor(Date.now() / 1000) - 2 * 86400;
  env.store.savePlayer(live);

  const list0 = await call(env, client, 23134, {});
  const gift0 = list0.reply.gift_list.find((x) => x.gift_id === 10001);
  assert.ok(gift0);
  assert.equal(gift0.open, 1);
  assert.equal(gift0.buy_time, 0);
  const notBought = await call(env, client, 23137, { id: 10001, day: 1 });
  assert.equal(notBought.reply.code, 0);

  await buy(env, client, 100701);
  const list1 = await call(env, client, 23134, {});
  const gift1 = list1.reply.gift_list.find((x) => x.gift_id === 10001);
  assert.ok(gift1.buy_time > 0);

  const gold = currency(env, player, "g2o3ld");
  const claimed = await call(env, client, 23137, { id: 10001, day: 1 });
  assert.equal(claimed.reply.code, 1);
  assert.equal(claimed.reply.id, 10001);
  assert.equal(claimed.reply.day, 1);
  assert.equal(currency(env, player, "g2o3ld"), gold + 120);
  const dup = await call(env, client, 23137, { id: 10001, day: 1 });
  assert.equal(dup.reply.code, 0);
  // 购买日在第 3 天，day2 需要 buyTime+1，玩家当前 openDay=3 已满足，但 day3 尚未到
  const day3 = await call(env, client, 23137, { id: 10001, day: 3 });
  assert.equal(day3.reply.code, 0);
  const all = await call(env, client, 23135, { i2d: 10001 });
  assert.equal(all.reply.c2o3de, 1);
  const list2 = await call(env, client, 23134, {});
  const gift2 = list2.reply.gift_list.find((x) => x.gift_id === 10001);
  assert.ok(gift2.day_list.length >= 1);
});

test("23800-23806/23809/23810 好友分享：周期计数、奖励门槛、组队与 DSF", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "share");
  const client = makeClient(env.store, player);

  const read0 = await call(env, client, 23800, {});
  assert.equal(read0.reply.w2e3ek_count, 0);
  assert.ok(Array.isArray(read0.reply.w2e3ek_gain));

  const share = await call(env, client, 23801, {});
  assert.equal(share.reply.r2e3s, 1);
  assert.equal(share.reply.w2e3ek_count, 1);
  const shareAgain = await call(env, client, 23801, {});
  assert.equal(shareAgain.reply.r2e3s, 0);

  const read1 = await call(env, client, 23800, {});
  assert.equal(read1.reply.w2e3ek_count, 1);

  const diamond = currency(env, player, "g2o3ld");
  const claim = await call(env, client, 23802, { i2d: 1 });
  assert.equal(claim.reply.r2e3s, 1);
  assert.equal(currency(env, player, "g2o3ld"), diamond + 100);
  const claimAgain = await call(env, client, 23802, { i2d: 1 });
  assert.equal(claimAgain.reply.r2e3s, 0);
  const tooHigh = await call(env, client, 23802, { i2d: 5 });
  assert.equal(tooHigh.reply.r2e3s, 0);
  const monthFail = await call(env, client, 23803, { i2d: 2 });
  assert.equal(monthFail.reply.r2e3s, 0);
  const friendFail = await call(env, client, 23804, { i2d: 30 });
  assert.equal(friendFail.reply.r2e3s, 0);

  const team = await call(env, client, 23806, { i2d: 1 });
  assert.equal(team.reply.r2e3s, 1);
  const teamDup = await call(env, client, 23806, { i2d: 1 });
  assert.equal(teamDup.reply.r2e3s, 0);
  const teamList = await call(env, client, 23805, {});
  assert.deepEqual(teamList.reply.l2i3st, [{ i2d: 1 }]);

  const dsf0 = await call(env, client, 23809, {});
  assert.equal(dsf0.reply.s2t3atus, 0);
  const dsf1 = await call(env, client, 23810, {});
  assert.equal(dsf1.reply.c2o3de, 1);
  const dsf2 = await call(env, client, 23809, {});
  assert.equal(dsf2.reply.s2t3atus, 1);
});

test("福利页预取 23400/23148/22209-22217/12084 与其它活动读可编解码", async (t) => {
  const env = openEnv(makeTempDir(t));
  const player = addPlayer(env, "welfare");
  const client = makeClient(env.store, player);

  const main = await call(env, client, 23400, {});
  assert.ok(main.reply.e2n3trance_list.length >= 1);
  for (const row of main.reply.e2n3trance_list) {
    assert.ok(row.i2d > 0);
    assert.equal(typeof row.n2a3me, "string");
  }
  const rewards = await call(env, client, 23148, {});
  assert.deepEqual(rewards.reply.r2e3ward_list, []);
  for (const id of [22209, 22211, 22212, 22213, 22214, 22215, 22216, 22217, 12084]) {
    const res = await call(env, client, id, {});
    assert.deepEqual(res.reply.l2i3st, [], `reply ${id}`);
  }
  const jr = await call(env, client, 23679, {});
  assert.equal(jr.reply.activity_id, 0);
  const jrList = await call(env, client, 23677, { activity_id: 0 });
  assert.deepEqual(jrList.reply.one_list, []);
  const cum = await call(env, client, 23423, { a2c3tivity_id: 10001 });
  assert.equal(cum.reply.a2c3tivity_id, 10001);
  assert.deepEqual(cum.reply.l2i3st, []);
  const stone = await call(env, client, 23535, { activity_id: 10001 });
  assert.equal(stone.reply.activity_id, 10001);
});
