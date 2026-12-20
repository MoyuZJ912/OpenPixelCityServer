// systems-economy 测试：真实 protocol + 真实 config + 临时 store + 真实 dispatcher
// + economy.register。验证 181xx 首轮回包可编解码、字段齐全，以及商店/抽卡/
// 签到/战令领取写后读一致与重启持久化。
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
import economy from "../../src/systems/economy/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json");

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-economy-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openEnv(dataDir) {
  const store = createStore({ dataDir, log: () => {} });
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  economy.register(dispatch, { protocol, store, config, log: () => {} });
  return { store, dispatch };
}

function addPlayer(env, uid, name = "Economy", sex = 1) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  return env.store.createPlayer(uid, { name, sex });
}

function makeClient(store, player) {
  // 每次模拟客户端都绑定当前 store 中最新对象；重启后重新调用即可。
  const live = typeof player === "number" ? store.getPlayer(player) : player;
  return {
    uid: live.uid,
    account: store.getAccount(live.uid),
    playerId: live.id,
    player: live,
    sent: [],
    send(id, data) {
      this.sent.push({ id, data });
    },
    sendRaw() {},
    close() {},
    kick() {},
  };
}

function assertSchemaFields(fields, obj, where) {
  assert.ok(obj && typeof obj === "object", `${where}: value is object`);
  for (const f of fields || []) {
    assert.ok(Object.prototype.hasOwnProperty.call(obj, f.name), `${where}: missing field ${f.name}`);
    if (f.type === "array") {
      assert.ok(Array.isArray(obj[f.name]), `${where}.${f.name}: array`);
      for (let i = 0; i < obj[f.name].length; i++) {
        assertSchemaFields(f.fields || [], obj[f.name][i], `${where}.${f.name}[${i}]`);
      }
    }
  }
}

function validateSent(raw) {
  const out = [];
  for (const msg of raw) {
    const fields = protocol.s1toc2.get(msg.id);
    assert.ok(fields, `reply ${msg.id} has S→C schema`);
    let bytes;
    assert.doesNotThrow(() => {
      bytes = encodeFields(fields, msg.data);
    }, `reply ${msg.id} must encode with real protocol schema`);
    const frame = buildSCFrame(msg.id, bytes, 22);
    const parsed = parseSCFrame(frame, 22);
    assert.ok(parsed && parsed.id === msg.id, `S→C frame ${msg.id} parses`);
    const decoded = decodeFields(fields, parsed.codec);
    assertSchemaFields(fields, decoded, `S→C ${msg.id}`);
    out.push({ id: msg.id, data: msg.data, decoded });
  }
  return out;
}

async function call(env, client, id, input, { expectReply = true } = {}) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `protocol ${id} has C→S schema`);
  const full = { ...defaultForFields(cFields, 0), ...(input || {}) };
  const cBytes = encodeFields(cFields, full);
  const csFrame = buildCSFrame(id, cBytes, 22, 39);
  const parsed = parseCSFrame(csFrame, 22);
  assert.ok(parsed && parsed.id === id, `C→S frame ${id} parses`);
  assert.equal(parsed.seq, 39);
  const decoded = decodeFields(cFields, parsed.payload);
  client.sent.length = 0;
  await env.dispatch.handle(client, id, decoded);
  const raw = client.sent.splice(0);
  const validated = validateSent(raw);
  const reply = validated.find((m) => m.id === id);
  if (expectReply) assert.ok(reply, `protocol ${id} must reply`);
  return {
    reply: reply ? reply.decoded : null,
    pushes: validated.filter((m) => m.id !== id),
  };
}

const CURR_BY_ID = { 1: "g2o3ld", 2: "c2o3in", 3: "h2e3ro_exp", 4: "e2x3p", 5: "t2r3avel_value", 6: "h2e3ro_chip",
  7: "v2i3gour", 8: "p2u3b_score", 9: "f2a3me_exp", 10: "d2o3nate", 11: "j2a3de", 12: "gold2", 13: "v2i3p_exp",
  14: "s2t3ar_coin", 15: "w2a3r_gain", 16: "s2t3rategy", 17: "s2i3lk_bag", 18: "s2t3age_silver", 19: "s2t3age_gold",
  20: "s2t3age_diamond", 21: "r2e3d_cliff", 22: "p2a3nacea", 23: "g2u3ild_race_coin", 24: "b2e3ast_soul",
  25: "g2e3ar_crystal", 26: "z2h3uan_book_coin", 27: "a2r3ena_guard_coin", 28: "l2o3ver_coin", 29: "c2o3llection_coin",
  30: "o2b3_coin", 31: "s2u3n_coin", 32: "u2n3ion_coin", 33: "yinghun_exp", 34: "wood", 35: "prosperity", 36: "city_exp",
  37: "arena_guard_coin2", 38: "holy_land_coin", 39: "slg_top_count", 40: "dice_coin" };
function itemCount(store, playerId, baseId) {
  const p = store.getPlayer(playerId);
  const id = Number(baseId);
  const core = p?.state?.core;
  if (core) {
    if (CURR_BY_ID[id]) return Number(core.currency?.[CURR_BY_ID[id]] ?? 0);
    return (core.bag?.items || []).filter((x) => Number(x.b2a3se_id) === id).reduce((n, x) => n + Number(x.n2u3m || 0), 0);
  }
  return Number(p?.state?.economy?.items?.[String(baseId)] ?? 0);
}
function zeroItem(p, baseId) {
  const id = Number(baseId);
  const core = p?.state?.core;
  if (core) {
    if (CURR_BY_ID[id]) core.currency[CURR_BY_ID[id]] = 0;
    if (core.bag?.items) core.bag.items = core.bag.items.filter((x) => Number(x.b2a3se_id) !== id);
  }
  if (p?.state?.economy?.items) p.state.economy.items[String(baseId)] = 0;
}

test("economy 注册表：只注册 economy 组 id，不碰 ws-auth / 其他组", () => {
  const dir = makeTempDir({ after() {} });
  try {
    const env = openEnv(dir);
    const ids = [...env.dispatch.handlers.keys()];
    assert.ok(ids.length >= 40, `registered ${ids.length} handlers`);
    for (const forbidden of [10000, 10001, 10002, 10003, 10004, 10005, 10006, 11716]) {
      assert.ok(!ids.includes(forbidden), `must not register ${forbidden}`);
    }
    // 本组优先级协议全部已注册
    for (const id of [18101, 18102, 18117, 18121, 18128, 18134, 11801, 23454, 23455, 23101]) {
      assert.ok(ids.includes(id), `economy registers ${id}`);
      assert.equal(env.dispatch.statusOf(id), "implemented");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("181xx 首轮回包：18101/18102/18117/18121/18128/18134 可编解码、字段齐全", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir);
  const player = addPlayer(env, "prio", "优先级测试");
  const client = makeClient(env.store, player);

  const act = await call(env, client, 18101, {});
  assert.ok(act.reply.layer_list.length >= 1);
  assert.equal(act.reply.layer, 1);
  assert.equal(act.reply.period_id, 1);
  assert.ok(act.reply.status === 1 || act.reply.status === 0);
  assert.ok(act.reply.layer_list[0].event_fin.length >= 1);
  assert.ok(typeof act.reply.start_time === "number" && act.reply.end_time >= act.reply.start_time);

  const layer = await call(env, client, 18102, {});
  assert.equal(layer.reply.layer, 1);
  assert.ok(layer.reply.energy >= 1 && layer.reply.energy <= 30);
  assert.ok(Array.isArray(layer.reply.event_list) && layer.reply.event_list.length === 1);
  const ev = layer.reply.event_list[0];
  assert.ok(ev.id > 0 && ev.type >= 1 && ev.type <= 7);
  assert.ok(Array.isArray(ev.mon_events) && ev.mon_events.length === 1);
  assert.ok(ev.mon_events[0].hp && ev.mon_events[0].max_hp);
  for (const key of ["dan_list", "box_list", "shop_list"]) {
    assert.ok(Array.isArray(layer.reply[key]), `${key} array`);
  }

  const logs = await call(env, client, 18117, {});
  assert.ok(Array.isArray(logs.reply.list) && logs.reply.list.length >= 1);
  assert.ok(logs.reply.list[0].index >= 1 && typeof logs.reply.list[0].msg === "string");
  assert.ok(logs.reply.list[0].msg.length > 0);

  const tasks = await call(env, client, 18121, {});
  assert.ok(tasks.reply.task_list.length >= 10);
  for (const task of tasks.reply.task_list) {
    assert.ok(task.id > 0 && task.target_value > 0);
    assert.ok(task.value >= 0 && task.status >= 0 && task.status <= 2);
  }

  const gifts = await call(env, client, 18128, {});
  assert.ok(gifts.reply.list.length >= 200, `shop gift list ${gifts.reply.list.length}`);
  const first = gifts.reply.list[0];
  assert.ok(first.gift_id > 0 && first.loss.length === 1 && first.goods.length === 1);
  assert.ok(first.name.length > 0 && first.limit >= 1 && first.is_buy === 1);

  const rank = await call(env, client, 18134, {});
  assert.ok(Array.isArray(rank.reply.list) && rank.reply.list.length >= 1);
  const r0 = rank.reply.list[0];
  assert.ok(r0.name.length > 0 && r0.player_id.length > 0);
  assert.equal(r0.server_id, 1);
  assert.ok(Array.isArray(r0.show));

  // 额外的高价值 181xx 读取协议也验证
  for (const id of [18106, 18111, 18114, 18118, 18125, 18126, 18132]) {
    const res = await call(env, client, id, {});
    assert.ok(res.reply, `${id} replies`);
  }
});

test("商店：18129 扣货币+加物品、限购、余额不足；重启后列表 count 一致", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const player = addPlayer(env, "shop", "商店测试");
  let client = makeClient(env.store, player);

  const before = await call(env, client, 18128, {});
  const gift = before.reply.list.find((g) => g.is_buy === 1 && g.loss.every((c) => itemCount(env.store, player.id, c.base_id) >= c.num));
  assert.ok(gift, "有可购买的礼包");
  const cost = gift.loss[0];
  const goods = gift.goods[0];
  const coinBefore = itemCount(env.store, player.id, cost.base_id);
  const goodBefore = itemCount(env.store, player.id, goods.base_id);

  const bought = await call(env, client, 18129, { gift_id: gift.gift_id });
  assert.equal(bought.reply.code, 1);
  assert.equal(bought.reply.msg, "ok");
  assert.equal(itemCount(env.store, player.id, cost.base_id), coinBefore - cost.num);
  assert.equal(itemCount(env.store, player.id, goods.base_id), goodBefore + goods.num);

  // 同一礼包再买：当日限购
  const again = await call(env, client, 18129, { gift_id: gift.gift_id });
  assert.equal(again.reply.code, 0);
  assert.ok(again.reply.msg.length > 0);

  // 余额不足：清空货币后购买另一件
  const list2 = await call(env, client, 18128, {});
  const gift2 = list2.reply.list.find((g) => g.gift_id !== gift.gift_id && g.is_buy === 1);
  assert.ok(gift2);
  const p0 = env.store.getPlayer(player.id);
  zeroItem(p0, cost.base_id);
  env.store.savePlayer(p0);
  const poor = await call(env, client, 18129, { gift_id: gift2.gift_id });
  assert.equal(poor.reply.code, 0);
  assert.ok(poor.reply.msg.includes("不足"));

  // 重启后从磁盘读，列表 count 仍为 1
  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const afterRestart = await call(env, client, 18128, {});
  const afterGift = afterRestart.reply.list.find((g) => g.gift_id === gift.gift_id);
  assert.equal(afterGift.count, 1);
  assert.equal(afterGift.is_buy, 0);
});

test("抽卡：23454 卡池 → 23456 自选 → 23455 单抽；扣道具、结果持久化、余额不足报错", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const player = addPlayer(env, "gacha", "抽卡测试");
  let client = makeClient(env.store, player);

  const info = await call(env, client, 23454, { a2c3tivity_id: 10010170 });
  assert.equal(info.reply.a2c3tivity_id, 10010170);
  assert.equal(info.reply.o2n3e_loss[0].b2a3se_id, 20210600);
  assert.equal(info.reply.o2n3e_loss[0].n2u3m, 1);
  assert.equal(info.reply.t2e3n_loss[0].n2u3m, 10);
  assert.ok(info.reply.l2i3st.length === 7);
  assert.ok(info.reply.h2e3ro_list.length > 0);
  const heroId = info.reply.h2e3ro_list[0].b2a3se_id;

  const selected = await call(env, client, 23456, { a2c3tivity_id: 10010170, b2a3se_id: heroId });
  assert.equal(selected.reply.c2o3de, 1);
  assert.equal(selected.reply.b2a3se_id, heroId);

  const ticketBefore = itemCount(env.store, player.id, 20210600);
  const drawn = await call(env, client, 23455, { a2c3tivity_id: 10010170, t2i3mes: 1 });
  assert.equal(drawn.reply.c2o3de, 1);
  assert.equal(drawn.reply.t2i3mes, 1);
  assert.equal(drawn.reply.t2o3day_times, 1);
  assert.equal(itemCount(env.store, player.id, 20210600), ticketBefore - 1);

  const stateAfter = env.store.getPlayer(player.id).state.economy.wish.byAct["10010170"];
  assert.equal(stateAfter.results.length, 1);
  assert.equal(stateAfter.results[0].times, 1);
  assert.equal(stateAfter.results[0].rewards.length, 1);
  assert.ok(stateAfter.results[0].rolls[0].roll >= 0 && stateAfter.results[0].rolls[0].roll <= 1);

  // 重启持久化
  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const info2 = await call(env, client, 23454, { a2c3tivity_id: 10010170 });
  assert.equal(info2.reply.t2o3day_times, 1);
  assert.equal(info2.reply.s2e3lect_id, heroId);
  const stateReloaded = env.store.getPlayer(player.id).state.economy.wish.byAct["10010170"];
  assert.equal(stateReloaded.results.length, 1);

  // 余额不足：招募卷与星钻都清零
  const p = env.store.getPlayer(player.id);
  zeroItem(p, "20210600");
  zeroItem(p, "1");
  env.store.savePlayer(p);
  const poor = await call(env, client, 23455, { a2c3tivity_id: 10010170, t2i3mes: 10 });
  assert.equal(poor.reply.c2o3de, 0);
  assert.ok(poor.reply.m2s3g.includes("不足"));
});

test("签到：11801 领取 → 11800 读一致；11804 八日签到；重启保留", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const player = addPlayer(env, "sign", "签到测试");
  let client = makeClient(env.store, player);

  const initial = await call(env, client, 11800, {});
  assert.equal(initial.reply.t2o3tal_day, 0);
  assert.equal(initial.reply.s2t3age, 1);
  const sign101 = config.get("s4i5gn_cfg")["2"]["1"]["0"];
  assert.equal(sign101.i2d, "101");

  const reward = sign101.s2i3gn;
  const itemId = Number(reward.match(/\{(\d+)/)[1]);
  const num = Number(reward.match(/,(\d+)\}/)[1]);
  const before = itemCount(env.store, player.id, itemId);
  const claimed = await call(env, client, 11801, { i2d: 101, t2y3pe: 0 });
  assert.equal(claimed.reply.c2o3de, 1);
  assert.equal(itemCount(env.store, player.id, itemId), before + num);

  const read = await call(env, client, 11800, {});
  assert.equal(read.reply.t2o3tal_day, 1);
  assert.equal(read.reply.s2t3age, 1);
  assert.ok(read.reply.r2e3ward.some((x) => x.i2d === 101));

  // 同日重复签到
  const dup = await call(env, client, 11801, { i2d: 101, t2y3pe: 0 });
  assert.equal(dup.reply.c2o3de, 0);
  assert.ok(dup.reply.m2s3g.length > 0);

  // 八日签到：列表 → 领取第1天 → 再读奖励列表
  const eight = await call(env, client, 11803, {});
  assert.ok(eight.reply.l2i3st.length === 8);
  assert.equal(eight.reply.l2i3st[0].d2a3y, 1);
  assert.ok(eight.reply.l2i3st[0].i2t3em_list.length >= 1);
  const claimedEight = await call(env, client, 11804, { d2a3y: 1 });
  assert.equal(claimedEight.reply.c2o3de, 1);
  assert.equal(claimedEight.reply.d2a3y, 1);
  const eight2 = await call(env, client, 11803, {});
  assert.ok(eight2.reply.r2e3ward.some((x) => x.d2a3y === 1));

  // 重启
  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const readRestart = await call(env, client, 11800, {});
  assert.equal(readRestart.reply.t2o3tal_day, 1);
  assert.ok(readRestart.reply.r2e3ward.some((x) => x.i2d === 101));
  const eightRestart = await call(env, client, 11803, {});
  assert.ok(eightRestart.reply.r2e3ward.some((x) => x.d2a3y === 1));
});

test("活动签到 23472/23473：328 之外的 23472 活动签到写后读一致", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const player = addPlayer(env, "actsign", "活动签到");
  let client = makeClient(env.store, player);
  const cfg = config.get("y4y5_national_single_cfg")["1"];
  const actId = Number(Object.values(cfg)[0].a2c3tivity_id);
  const first = await call(env, client, 23472, { a2c3tivity_id: actId });
  assert.equal(first.reply.a2c3tivity_id, actId);
  assert.equal(first.reply.a2c3c_day, 1);
  assert.deepEqual(first.reply.d2a3y_reward_list, []);
  const claim = await call(env, client, 23473, { a2c3tivity_id: actId, d2a3y: 1 });
  assert.equal(claim.reply.c2o3de, 1);
  const read = await call(env, client, 23472, { a2c3tivity_id: actId });
  assert.equal(read.reply.a2c3c_day, 2);
  assert.ok(read.reply.d2a3y_reward_list.some((x) => x.d2a3y === 1));
  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const read2 = await call(env, client, 23472, { a2c3tivity_id: actId });
  assert.ok(read2.reply.d2a3y_reward_list.some((x) => x.d2a3y === 1));
});

test("战令 23101：按请求写入共享 state.battlePass，发奖+重启持久化", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const player = addPlayer(env, "bp", "战令测试");
  let client = makeClient(env.store, player);

  const before = await call(env, client, 23101, {
    t2y3pe: 101,
    n2o3rmal: [],
    c2h3arge: [],
  });
  assert.equal(before.reply.c2o3de, 1);
  const bpRoot = env.store.getPlayer(player.id).state.battlePass;
  assert.ok(bpRoot && typeof bpRoot === "object");
  assert.ok(bpRoot.byType && typeof bpRoot.byType === "object");
  const bpState = bpRoot.byType["101"];
  assert.ok(bpState && typeof bpState === "object");
  for (const key of ["t2y3pe", "s2c3hedule", "i2s3_charge", "n2o3rmal", "c2h3arge", "e2n3d_time", "s2u3b_type"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(bpState, key), `battlePass has ${key}`);
  }
  assert.equal(bpState.t2y3pe, 101);
  assert.ok(Array.isArray(bpState.n2o3rmal) && Array.isArray(bpState.c2h3arge));

  // t4o5ken_cfg[2] 里 t2y3pe=101 的第一档奖励
  const section = config.get("t4o5ken_cfg")["2"];
  const sectionEntries = Object.values(section).flatMap((g) =>
    g && typeof g === "object" ? Object.values(g) : [g],
  );
  const confEntry = sectionEntries.find((v) => Number(v.t2y3pe) === 101 && Number(v.i2d) === 10101)
    || sectionEntries.find((v) => Number(v.t2y3pe) === 101);
  assert.ok(confEntry, "t4o5ken_cfg has 101 reward");
  const rewardId = Number(confEntry.i2d);
  const reward = confEntry.n2o3rmal_award;
  const rewardItem = Number(reward.match(/\{(\d+)/)[1]);
  const rewardNum = Number(reward.match(/,(\d+)\}/)[1]);
  const itemBefore = itemCount(env.store, player.id, rewardItem);
  // 战令进度由 16802 推进；这里模拟已通关到该档所需 schedule。
  const livePlayer = env.store.getPlayer(player.id);
  livePlayer.state.battlePass.byType["101"].s2c3hedule = Number(confEntry.s2c3hedule);
  env.store.savePlayer(livePlayer);

  const got = await call(env, client, 23101, {
    t2y3pe: 101,
    n2o3rmal: [{ i2d: rewardId }],
    c2h3arge: [],
  });
  assert.equal(got.reply.c2o3de, 1);
  assert.equal(got.reply.t2y3pe, 101);
  assert.deepEqual(got.reply.n2o3rmal, [{ i2d: rewardId }]);
  assert.deepEqual(got.reply.c2h3arge, []);
  assert.equal(itemCount(env.store, player.id, rewardItem), itemBefore + rewardNum);
  const p = env.store.getPlayer(player.id);
  assert.ok(p.state.battlePass.byType["101"].n2o3rmal.includes(rewardId));

  // 重复领取：不重复发奖、不重复写入
  const itemAfter = itemCount(env.store, player.id, rewardItem);
  const dup = await call(env, client, 23101, {
    t2y3pe: 101,
    n2o3rmal: [{ i2d: rewardId }],
    c2h3arge: [],
  });
  assert.equal(dup.reply.c2o3de, 1);
  assert.deepEqual(dup.reply.n2o3rmal, []);
  assert.equal(itemCount(env.store, player.id, rewardItem), itemAfter);
  assert.equal(env.store.getPlayer(player.id).state.battlePass.byType["101"].n2o3rmal.filter((x) => x === rewardId).length, 1);

  // 23104 读同一共享对象
  const list = await call(env, client, 23104, { l2i3st: [{ t2y3pe: 101 }] });
  assert.ok(Array.isArray(list.reply.l2i3st) && list.reply.l2i3st.length === 1);
  assert.equal(list.reply.l2i3st[0].t2y3pe, 101);
  assert.ok(list.reply.l2i3st[0].n2o3rmal.some((x) => x.i2d === rewardId));

  // 重启持久化
  env = openEnv(dir);
  client = makeClient(env.store, player.id);
  const p2 = env.store.getPlayer(player.id);
  assert.ok(p2.state.battlePass.byType["101"].n2o3rmal.includes(rewardId));
  const list2 = await call(env, client, 23104, { l2i3st: [{ t2y3pe: 101 }] });
  assert.ok(list2.reply.l2i3st[0].n2o3rmal.some((x) => x.i2d === rewardId));
});

test("本地假支付：11117 建单、21100 同会话结算发货且幂等", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir);
  const player = addPlayer(env, "pay", "充值测试");
  const client = makeClient(env.store, player);
  const product = config.get("c4h5arge_cfg")["1"]["100001"];
  await call(env, client, 21101);
  const before = Number(env.store.getPlayer(player.id).state.core.currency.g2o3ld || 0);
  const res = await call(env, client, 11117, { c2h3arge_id: 100001 });
  assert.equal(res.reply.c2o3de, 1);
  assert.ok(res.reply.o2r3der_id.length > 0);
  assert.equal(res.reply.c2h3arge_id, 100001);
  assert.ok(env.store.getPlayer(player.id).state.economy.recharge.attempts.length === 1);
  assert.equal(Number(env.store.getPlayer(player.id).state.core.currency.g2o3ld || 0), before);

  const settled = await call(env, client, 21100);
  assert.equal(settled.reply.c2o3de, 1);
  const expect = before + Number(product.g2o3ld) + Number(product.f2i3rst_gift);
  assert.equal(Number(env.store.getPlayer(player.id).state.core.currency.g2o3ld || 0), expect);
  assert.ok(settled.pushes.some((m) => m.id === 11101));

  const duplicate = await call(env, client, 21100);
  assert.equal(duplicate.reply.c2o3de, 1);
  assert.equal(Number(env.store.getPlayer(player.id).state.core.currency.g2o3ld || 0), expect);
});
