// Comprehensive tests for Growth Ext (82 active C->S handlers across 124xx..129xx).
// Uses real codec, real configs, temp dataDir store, real dispatcher, and checks zero conflict with registerAll.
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
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher, defaultForFields } from "../../src/systems/dispatch.js";
import { registerAll } from "../../src/systems/index.js";
import core from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";
import economy from "../../src/systems/economy/index.js";
import {
  ensureCore,
  addCurrency,
  getCurrency,
  addBagItem,
  bagCount,
} from "../../src/systems/core/state.js";
import growthExt from "../../src/systems/core-ext/growth-ext.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.resolve(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const EXPECTED_REGISTERED = [
  12401, 12402, 12404, 12406, 12407, 12408, 12423, 12424, 12425, 12426,
  12431, 12433, 12434, 12435, 12436, 12437,
  12440, 12441, 12443, 12444, 12445, 12446,
  12501, 12502, 12503, 12504, 12505, 12506, 12507, 12508, 12509,
  12521, 12522, 12523, 12524, 12525, 12530, 12531, 12534, 12535, 12538,
  12539, 12540, 12541, 12542, 12543, 12544, 12545, 12546, 12547, 12548,
  12570, 12571, 12572,
  12601, 12602, 12603, 12604, 12605,
  12711,
  12800, 12801, 12802, 12803, 12804, 12805, 12806, 12807, 12808, 12809,
  12822, 12823, 12824, 12825, 12826, 12828, 12829,
  12900, 12901, 12902, 12903, 12906,
];

const EXPECTED_SKIPPED = [
  12403, 12409, 12410, 12420, 12421, 12422, 12432,
  12526, 12527, 12528, 12529, 12532, 12533, 12536,
  12710, 12713, 12821,
];

const EXPECTED_PARTIAL = [12443, 12711, 12826];

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-growth-ext-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, { withAll = true } = {}) {
  const store = createStore({ dataDir, log: () => {} });
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  let existingCount = 0;
  if (withAll) {
    for (const g of [core, battle, social, economy]) {
      await g.register(dispatch, { protocol, store, config, log: () => {} });
    }
    existingCount = dispatch.handlers.size;
  }
  const growthCount = await growthExt.register(dispatch, { protocol, store, config, log: () => {} });
  return { store, dispatch, existingCount, growthCount };
}

function addPlayer(env, uid = "u1", name = "成长测试员") {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = 80;
  const { core } = ensureCore(p, config);
  addCurrency(core, "g2o3ld", 500000);
  addCurrency(core, "c2o3in", 5000000);
  addCurrency(core, "b2e3ast_soul", 2000);
  addCurrency(core, "g2e3ar_crystal", 2000);
  addCurrency(core, "l2o3ver_coin", 2000);
  env.store.savePlayer(p);
  return p;
}

function grantBag(env, player, baseId, num, opts = {}) {
  const live = env.store.getPlayer(player.id);
  const { core } = ensureCore(live, config);
  const it = addBagItem(core, baseId, num, config, { allowOverflow: true, ...opts });
  env.store.savePlayer(live);
  return it;
}

function makeSession(store, player) {
  const live = store.getPlayer(player.id);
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

async function callRaw(env, player, id, reqData = {}) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `missing c1tos2 schema for ${id}`);
  const cPayload = { ...defaultForFields(cFields, 0), ...reqData };
  const cBytes = encodeFields(cFields, cPayload);
  const csFrame = buildCSFrame(id, cBytes);
  const parsedCs = parseCSFrame(csFrame);
  assert.equal(parsedCs.id, id);
  const decodedCs = decodeFields(cFields, parsedCs.payload);

  const session = makeSession(env.store, player);
  await env.dispatch.invoke(session, id, decodedCs);
  assert.ok(session.sent.length >= 1, `expected response for ${id}`);

  const messages = [];
  for (const msg of session.sent) {
    const sFields = protocol.s1toc2.get(msg.id);
    assert.ok(sFields, `missing s1toc2 schema for ${msg.id}`);
    const sBytes = encodeFields(sFields, msg.data);
    const scFrame = buildSCFrame(msg.id, sBytes);
    const parsedSc = parseSCFrame(scFrame);
    assert.equal(parsedSc.id, msg.id);
    messages.push({ id: parsedSc.id, data: decodeFields(sFields, parsedSc.codec) });
  }
  const reply = messages.find((m) => m.id === id)?.data ?? messages[messages.length - 1].data;
  return { reply, messages };
}

async function call(env, player, id, reqData = {}) {
  const { reply } = await callRaw(env, player, id, reqData);
  return reply;
}

test("registration: 82 unique handlers, zero collision, accurate implemented/partial split", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: true });

  assert.equal(env.growthCount, 82);
  assert.equal(env.dispatch.handlers.size, env.existingCount + 82);
  for (const id of EXPECTED_REGISTERED) {
    assert.ok(env.dispatch.handlers.has(id), `expected handler ${id} to be registered`);
  }
  for (const id of EXPECTED_SKIPPED) {
    assert.ok(!env.dispatch.handlers.has(id), `expected skipped ID ${id} to be unregistered`);
  }
  let impl = 0;
  let partial = 0;
  for (const id of EXPECTED_REGISTERED) {
    const status = env.dispatch.statusOf(id);
    if (status === "partial") {
      partial++;
      assert.ok(EXPECTED_PARTIAL.includes(id), `unexpected partial handler ${id}`);
    } else {
      assert.equal(status, "implemented", `expected implemented for ${id}`);
      impl++;
    }
  }
  assert.equal(partial, 3);
  assert.equal(impl, 79);
});

test("round-trip codec check across all 82 registered handlers", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);

  for (const id of EXPECTED_REGISTERED) {
    const { reply } = await callRaw(env, player, id, {});
    assert.ok(reply && typeof reply === "object", `handler ${id} should return object`);
  }
});

test("beast / forest / seal flow (124xx) + pushes 12409 & 12432", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);

  // Give shards & soul mats for beast 4001
  grantBag(env, player, 110110101, 120);
  grantBag(env, player, 20110301, 500);
  grantBag(env, player, 20110302, 100);
  grantBag(env, player, 20110303, 50);

  // Activate 4001 (cost 30) and verify duplicate activation fails
  const act1 = await call(env, player, 12407, { b2e3ast_id: 4001 });
  assert.equal(act1.c2o3de, 1);
  assert.equal(act1.b2e3asts[0].b2e3ast_id, 4001);
  const actDup = await call(env, player, 12407, { b2e3ast_id: 4001 });
  assert.equal(actDup.c2o3de, 0);

  // Soul inject batch: fill all 3 soul mats -> auto level-up pushes 12409
  await call(env, player, 12402, { b2e3ast_id: 4001, s2o3ul_bid: 20110301, t2y3pe: 2 });
  await call(env, player, 12402, { b2e3ast_id: 4001, s2o3ul_bid: 20110302, t2y3pe: 2 });
  const lvlRes = await callRaw(env, player, 12402, { b2e3ast_id: 4001, s2o3ul_bid: 20110303, t2y3pe: 2 });
  assert.equal(lvlRes.reply.c2o3de, 1);
  const push12409 = lvlRes.messages.find((m) => m.id === 12409);
  assert.ok(push12409, "expected 12409 push on beast level-up");
  assert.equal(push12409.data.l2e3v, 1);

  // Star up, bond, deploy, undeploy
  const starUp = await call(env, player, 12404, { b2e3ast_id: 4001 });
  assert.equal(starUp.c2o3de, 1);
  assert.equal(starUp.s2t3ar_stage, 1);

  const bond = await call(env, player, 12406, { r2e3lated_id: 1, r2e3lated_star: 0 });
  assert.equal(bond.c2o3de, 1);

  const deploy = await call(env, player, 12408, { b2e3ast_id: 4001, p2o3s: 1, t2y3pe: 1 });
  assert.equal(deploy.c2o3de, 1);
  assert.equal(deploy.p2o3s, 1);

  // Recycle shard & buy from shop
  const shardItem = env.store.getPlayer(player.id).state.core.bag.items.find((it) => it.b2a3se_id === 110110101);
  const balBefore = (await call(env, player, 12424)).b2e3ast_soul;
  const rec = await call(env, player, 12423, { g2o3od_id: shardItem.i2d, n2u3m: 5 });
  assert.equal(rec.c2o3de, 1);
  const balAfter = (await call(env, player, 12424)).b2e3ast_soul;
  assert.equal(balAfter, balBefore + 5);

  const buy = await call(env, player, 12425, { i2d: 1, n2u3m: 1 });
  assert.equal(buy.c2o3de, 1);
  assert.equal(buy.b2e3ast_soul, balAfter - 60);

  // Awaken boundary (star < 15 rejected), then star=15 succeeds once
  const awkFail = await call(env, player, 12426, { b2a3se_id: 4001 });
  assert.equal(awkFail.c2o3de, 0);
  const live = env.store.getPlayer(player.id);
  live.state.growthExt.beast.beasts["4001"].s2t3ar = 15;
  env.store.savePlayer(live);
  assert.equal((await call(env, player, 12426, { b2a3se_id: 4001 })).c2o3de, 1);
  assert.equal((await call(env, player, 12426, { b2a3se_id: 4001 })).c2o3de, 0);

  // Forest hatching flow (pushes 12432)
  grantBag(env, player, 30431001, 3);
  grantBag(env, player, 20110104, 5);
  const fInfo = await call(env, player, 12431);
  assert.ok(fInfo.speed > 0);
  const place = await callRaw(env, player, 12433, { id: 1, base_id: 30431001 });
  assert.equal(place.reply.code, 1);
  assert.ok(place.messages.some((m) => m.id === 12432));

  const fill = await call(env, player, 12434);
  assert.equal(fill.code, 1);

  const accel = await call(env, player, 12435, { id: 1, item_num: 1, gold_num: 0 });
  assert.equal(accel.code, 1);
  const pick1 = await call(env, player, 12436, { id: 1 });
  assert.equal(pick1.code, 1);
  // Slot 2 & 3 still incubating, accelerate and harvest all
  await call(env, player, 12435, { id: 2, item_num: 1, gold_num: 0 });
  assert.equal((await call(env, player, 12437)).code, 1);

  // Beast Seal equip, lock, wash, decompose guard, merge, unequip
  grantBag(env, player, 250210501, 50);
  const s1 = grantBag(env, player, 310101010, 1, { forceNew: true });
  const s2 = grantBag(env, player, 310101010, 1, { forceNew: true });
  const s3 = grantBag(env, player, 310101010, 1, { forceNew: true });
  const eq = await call(env, player, 12440, { beast_id: 4001, id: s1.i2d, pos: 1, other_id: 0 });
  assert.equal(eq.code, 1);
  assert.equal((await call(env, player, 12445, { beast_id: 4001, id: s1.i2d, lock_type: 1 })).code, 1);
  const wash = await call(env, player, 12443, { id: s1.i2d });
  assert.equal(wash.code, 1);
  assert.ok(wash.attr.some((a) => a.key === 9100 && a.val === 1));
  assert.equal((await call(env, player, 12441, { beast_id: 4001, pos: 1 })).code, 1);
  // Locked seal cannot decompose
  assert.equal((await call(env, player, 12446, { id: s1.i2d })).code, 0);
  assert.equal((await call(env, player, 12445, { beast_id: 0, id: s1.i2d, lock_type: 0 })).code, 1);
  assert.equal((await call(env, player, 12446, { id: s1.i2d })).code, 1);
  // Merge s2 + s3 -> 310102010
  const merge = await call(env, player, 12444, { list: [{ base_id: 310101010, ids: [{ id: s2.i2d }, { id: s3.i2d }] }] });
  assert.equal(merge.code, 1);
  assert.equal(merge.list.length, 1);
});

test("gear pub & dice flow (12501..12509)", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);
  grantBag(env, player, 20210700, 30);

  const info = await call(env, player, 12501);
  assert.equal(info.p2o3ol_id, 1);
  // Cannot draw before selecting optional reward
  assert.equal((await call(env, player, 12502)).c2o3de, 0);
  assert.equal((await call(env, player, 12503, { o2p3tional: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12502)).c2o3de, 1);
  assert.equal((await call(env, player, 12501)).u2s3e_num, 1);

  // Free gift 13001 once, second rejected
  assert.equal((await call(env, player, 12505, { g2i3ft_id: 13001 })).c2o3de, 1);
  assert.equal((await call(env, player, 12505, { g2i3ft_id: 13001 })).c2o3de, 0);

  assert.equal((await call(env, player, 12504)).c2o3de, 1);
  assert.equal((await call(env, player, 12501)).p2o3ol_id, 2);

  // Dice board
  assert.equal((await call(env, player, 12509, { c2o3unt: 5 })).c2o3de, 1);
  assert.equal(bagCount(env.store.getPlayer(player.id).state.core, 20210800), 5);
  let passed = false;
  for (let i = 0; i < 12; i++) {
    const roll = await call(env, player, 12507);
    assert.equal(roll.c2o3de, 1);
    const st = await call(env, player, 12506);
    if (st.p2a3ss_count > 0) { passed = true; break; }
  }
  assert.ok(passed, "expected to complete a lap within 12 rolls");
  const passRw = await call(env, player, 12508);
  assert.ok(passRw.i2t3em_list.length >= 1);
});

test("gear / relic / stone flow (12521..12548)", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);
  const heroId = env.store.getPlayer(player.id).state.core.heroes.list[0].i2d;

  grantBag(env, player, 150110401, 200);
  grantBag(env, player, 20110101, 5000);
  grantBag(env, player, 20110401, 500);
  grantBag(env, player, 250210401, 500);

  assert.equal((await call(env, player, 12522, { i2d: 401 })).c2o3de, 1);
  assert.equal((await call(env, player, 12523, { i2d: 401 })).s2t3ar, 1);
  assert.equal((await call(env, player, 12524, { i2d: 401 })).l2e3v, 2);
  assert.equal((await call(env, player, 12525, { id: 401, star: 0, sign: 0 })).c2o3de, 1);
  assert.equal((await call(env, player, 12530, { i2d: 401, g2e3ar_pos: 1, h2e3ro_id: heroId, h2e3ro_pos: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12531, { i2d: 401, p2o3s: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12534, { b2a3se_id: 150110401, n2u3m: 5 })).c2o3de, 1);
  assert.equal((await call(env, player, 12535, { i2d: 1, n2u3m: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12538, { id: 401 })).code, 1);
  assert.equal((await call(env, player, 12521)).l2i3st[0].l2e3v, 1);

  // Stone equip/wash/save/lock/unequip/merge
  const st1 = grantBag(env, player, 160110301, 1, { forceNew: true });
  const eq = await call(env, player, 12539, { gear_id: 401, id: st1.i2d, pos: 1, other_id: 0 });
  assert.equal(eq.code, 1);
  const wash = await call(env, player, 12544, { id: st1.i2d, gear_id: 401, star: 1, sign: 0 });
  assert.equal(wash.code, 1);
  const preview = await call(env, player, 12543, { id: st1.i2d, gear_id: 401, pos: 1, sign: 0 });
  assert.equal(preview.after_attr.length, wash.attr.length);
  assert.equal((await call(env, player, 12545, { id: st1.i2d, gear_id: 401, sign: 0 })).code, 1);
  assert.equal((await call(env, player, 12548, { gear_id: 401, id: st1.i2d, lock_type: 1 })).lock_type, 2);
  assert.equal((await call(env, player, 12540, { gear_id: 401, pos: 1 })).code, 1);
  // Batch equip & unequip
  assert.equal((await call(env, player, 12541, { gear_id: 401 })).code, 1);
  assert.equal((await call(env, player, 12542, { gear_id: 401 })).code, 1);
  // Unlock and merge 3 stones -> 160110401
  const m1 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  const m2 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  const m3 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  assert.equal((await call(env, player, 12546, { base_id: 160110401, ids: [{ id: m1.i2d }, { id: m2.i2d }, { id: m3.i2d }] })).code, 1);
  const b1 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  const b2 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  const b3 = grantBag(env, player, 160110301, 1, { forceNew: true, bind: 0 });
  assert.equal((await call(env, player, 12547, { list: [{ base_id: 160110401, ids: [{ id: b1.i2d }, { id: b2.i2d }, { id: b3.i2d }] }] })).code, 1);
});

test("barrier, dragon soul & henshin lottery (12570..12572, 12601..12605, 12711)", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);

  // Barrier
  grantBag(env, player, 37300001, 10);
  const b0 = await call(env, player, 12570);
  assert.equal(b0.list.length, 5);
  const feed = await call(env, player, 12571, { type: 1, item_list: [{ base_id: 37300001, val: 5 }] });
  assert.equal(feed.code, 1);
  assert.equal(feed.power, 50);
  const up = await call(env, player, 12572, { type: 1 });
  assert.equal(up.code, 1);
  assert.equal(up.lv, 1);

  // Dragon Soul (12602 cost in d4r5agon_soul_cfg[1][4] is {1,2000000},{2,2000})
  grantBag(env, player, 20110101, 2000);
  const liveForWake = env.store.getPlayer(player.id);
  addCurrency(ensureCore(liveForWake, config).core, "g2o3ld", 2000000);
  env.store.savePlayer(liveForWake);
  const s0 = await call(env, player, 12601);
  assert.equal(s0.i2s3_wake, 0);
  const wake = await callRaw(env, player, 12602);
  assert.equal(wake.reply.c2o3de, 1);
  assert.ok(wake.messages.some((m) => m.id === 12601));
  assert.equal((await call(env, player, 12602)).c2o3de, 0);
  const wexp = await call(env, player, 12603, { i2t3em: [{ b2a3se_id: 20110101, n2u3m: 600 }] });
  assert.equal(wexp.c2o3de, 1);
  assert.equal(wexp.n2e3w_wake_level, 1);
  // Set hero level/star for 12604 & 12605
  const live = env.store.getPlayer(player.id);
  live.state.core.heroes.list[0].l2e3vel = 50;
  live.state.core.heroes.list[0].s2t3ar = 5;
  env.store.savePlayer(live);
  assert.equal((await call(env, player, 12604)).c2o3de, 1);
  assert.equal((await call(env, player, 12605)).c2o3de, 1);

  // Henshin lottery 12711
  grantBag(env, player, 20211204, 15);
  assert.equal((await call(env, player, 12711, { t2i3mes: 3 })).c2o3de, 0);
  const d1 = await call(env, player, 12711, { t2i3mes: 1 });
  assert.equal(d1.c2o3de, 1);
  assert.equal(d1.r2e3ward.length, 1);
  const d10 = await call(env, player, 12711, { t2i3mes: 10 });
  assert.equal(d10.c2o3de, 1);
  assert.equal(d10.r2e3ward.length, 10);
});

test("girl / park (128xx) & collection / trammels (129xx) + restart persistence", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir, { withAll: false });
  const player = addPlayer(env);
  const heroId = env.store.getPlayer(player.id).state.core.heroes.list[0].i2d;

  // Girl flow
  grantBag(env, player, 180603010, 120);
  grantBag(env, player, 20110703, 5);
  assert.equal((await call(env, player, 12801, { i2d: 603010 })).c2o3de, 1);
  assert.equal((await call(env, player, 12802, { i2d: 603010 })).s2t3ar, 1);
  const gift = await call(env, player, 12803, { i2d: 603010, i2t3em_id: 20110703 });
  assert.equal(gift.c2o3de, 1);
  assert.ok(gift.l2e3v >= 0);
  assert.equal((await call(env, player, 12804, { i2d: 1 })).c2o3de, 1);
  // Ensure level >= 1 for chapter 1
  await call(env, player, 12803, { i2d: 603010, i2t3em_id: 20110703 });
  await call(env, player, 12803, { i2d: 603010, i2t3em_id: 20110703 });
  assert.equal((await call(env, player, 12805, { i2d: 603010, c2h3apter: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12805, { i2d: 603010, c2h3apter: 1 })).c2o3de, 0);
  assert.equal((await call(env, player, 12806, { b2a3se_id: 180603010, n2u3m: 5 })).c2o3de, 1);
  assert.equal((await call(env, player, 12807, { i2d: 1, n2u3m: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12808, { l2i3st: [{ i2d: 603010, p2o3s: 1 }] })).c2o3de, 1);
  assert.equal((await call(env, player, 12809, { i2d: 603010, p2o3s: 2 })).c2o3de, 1);

  // Park flow
  assert.equal((await call(env, player, 12822, { t2r3avel_lover_list: [{ p2o3s: 1, l2o3ver_id: 603010 }] })).c2o3de, 1);
  assert.equal((await call(env, player, 12823)).c2o3de, 1);
  assert.equal((await call(env, player, 12824, { l2o3ver_id: 603010 })).c2o3de, 1);
  grantBag(env, player, 20110701, 10);
  for (let i = 0; i < 5; i++) assert.equal((await call(env, player, 12825, { l2o3ss_id: 20110701 })).c2o3de, 1);
  const fight = await callRaw(env, player, 12826);
  assert.equal(fight.reply.c2o3de, 1);
  assert.ok(fight.messages.some((m) => m.id === 12821));
  const fish = await call(env, player, 12828);
  assert.equal(fish.c2o3de, 1);
  assert.ok(fish.r2e3ward.length >= 1);
  assert.equal((await call(env, player, 12829, { n2u3m: 100 })).c2o3de, 1);
  assert.equal((await call(env, player, 12829, { n2u3m: 100 })).c2o3de, 0);

  // Collection & trammels (4001 = 400101 + 400102 + 400103)
  grantBag(env, player, 20211301, 15);
  grantBag(env, player, 200400101, 50);
  grantBag(env, player, 200400102, 50);
  grantBag(env, player, 200400103, 50);
  assert.equal((await call(env, player, 12906, { p2o3ol_id: 101, w2i3sh_id: 1 })).c2o3de, 1);
  const draw10 = await call(env, player, 12902, { p2o3ol_id: 101, n2u3m: 10 });
  assert.equal(draw10.c2o3de, 1);
  assert.equal(draw10.i2t3em_list.length, 10);
  assert.equal((await call(env, player, 12901, { i2d: 400101, i2t3em_list: [] })).c2o3de, 1);
  assert.equal((await call(env, player, 12901, { i2d: 400102, i2t3em_list: [] })).c2o3de, 1);
  const tr = await call(env, player, 12901, { i2d: 400103, i2t3em_list: [] });
  assert.equal(tr.c2o3de, 1);
  assert.ok(tr.t2r3ammels_change_list.some((x) => x.i2d === 4001));
  assert.equal((await call(env, player, 12903, { i2d: 4001, p2o3s: 1, h2e3ro_id: heroId, d2o3_type: 1 })).c2o3de, 1);
  assert.equal((await call(env, player, 12903, { i2d: 4001, p2o3s: 1, h2e3ro_id: heroId, d2o3_type: 0 })).c2o3de, 1);

  // Simulate restart by opening fresh store & dispatcher on same dataDir
  const savedPlayerId = player.id;
  env = await openEnv(dir, { withAll: false });
  const reloaded = env.store.getPlayer(savedPlayerId);
  assert.ok(reloaded, "player should persist across restart");
  assert.equal((await call(env, reloaded, 12800)).l2i3st.length, 1);
  assert.equal((await call(env, reloaded, 12900)).c2o3llection_list.length, 3);
  assert.equal((await call(env, reloaded, 12900)).t2r3ammels_list[0].i2d, 4001);
  // 2000 start + 5 recycle (12806) - 40 shop buy (12807) + 20 park fight (12826) = 1985
  assert.equal(getCurrency(reloaded.state.core, "l2o3ver_coin"), 1985);
});
