// 新账号引导 / 主线任务进度 / 领地升级 测试。
// 全部使用临时 dataDir；Test A 用临时 HTTP+WebSocket 网关模拟 10000→10004→10005，
// Test B 用真实 config/store/dispatcher 直接跑任务与领地读写。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadProtocol,
  encodeFields,
  decodeFields,
} from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { attachWebSocket } from "../../src/ws/gateway.js";
import { WireClient, PROTO_PATH } from "../ws/wire_client.mjs";
import core from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import economy from "../../src/systems/economy/index.js";
import { recordProgressionEvent } from "../../src/systems/progression.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GAME_ROOT = path.resolve(path.dirname(PROTO_PATH), "..");
const VER = "1.3.46";

function parseRoleId(value) {
  if (!String(value).includes("~")) return Number(value);
  const [hi, lo] = String(value).split("~").map(Number);
  return hi * 4294967296 + (lo >>> 0);
}

function dropQueued(client, id) {
  client.seen = client.seen.filter((x) => x.id !== id);
}

async function startWsHarness(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-progression-ws-"));
  const store = createStore({ dataDir: tmpDir, log: () => {} });
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(GAME_ROOT);
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  await core.register(dispatch, { store, config, protocol });
  await battle.register(dispatch, { store, config, protocol });
  await economy.register(dispatch, { store, config, protocol });
  const server = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end("not found");
  });
  const ws = attachWebSocket({ server, protocol, store, config, dispatch, log: () => {}, key: 22 });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  t.after(async () => {
    try { await ws.close(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 300);
      if (typeof timer.unref === "function") timer.unref();
      try {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      } catch {
        resolve();
      }
    });
    try { store.flush(); } catch { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  return { tmpDir, store, protocol, config, dispatch, port };
}

async function loginCreateEnter(h, uid, username) {
  const client = new WireClient({ port: h.port });
  await client.connect();
  await client.waitFor(10006, 5000);
  const json = {
    os: "windows",
    client_ori_version: VER,
    evtInfo: { share_id: 0, share_time: 0, is_new: 0 },
    client_id: "823",
    pid: "823",
    gid: "1023513",
    goodShow: 0,
    location: "local",
    timestamp: Date.now(),
  };
  client.send(10000, {
    p2l3atform: "1023513",
    s2e3rver_id: 1,
    a2c3count: uid,
    c2h3annel: "1023513_823",
    t2i3mestamp: Date.now(),
    t2o3ken: `local-token-${uid}`,
    c2l3ient_ver: VER,
    j2s3on: JSON.stringify(json),
    c2o3okie: "",
  });
  const m00 = await client.waitFor(10000, 5000);
  assert.equal(m00.c2o3de, 1, "10000 must succeed");
  client.send(10004);
  const m04 = await client.waitFor(10004, 5000);
  assert.equal(m04.c2o3de, 1, "10004 must create role");
  client.send(10005, { p2l3ayer_id: m04.p2l3ayer_id });
  const m05 = await client.waitFor(10005, 5000);
  assert.notEqual(m05.c2o3de, 0, "10005 must enter role");
  const id = parseRoleId(m04.p2l3ayer_id);
  const player = h.store.getPlayer(id);
  assert.ok(player, "new role must exist in temp store");
  return { client, roleId: m04.p2l3ayer_id, player };
}

async function guideMessage(client, expectedId, timeout = 6000) {
  const msg = await client.waitFor(16010, timeout);
  assert.deepEqual(msg.t2r3igger_list, [{ i2d: expectedId }]);
}

async function completeGuide(client, id, nextId) {
  client.send(16011, { i2d: id });
  const res = await client.waitFor(16011, 6000);
  assert.equal(res.c2o3de, 1);
  if (nextId) await guideMessage(client, nextId);
}

async function requestGuide(client, expectedIds) {
  dropQueued(client, 16010);
  client.send(16010);
  const msg = await client.waitFor(16010, 6000);
  assert.deepEqual(msg.t2r3igger_list, expectedIds.map((id) => ({ i2d: id })));
}

async function killMonster(client, id, expectedNextGuide) {
  client.send(13417, { id });
  const res = await client.waitFor(13417, 6000);
  assert.equal(res.c2o3de, 1, `kill monster ${id}`);
  if (expectedNextGuide) await guideMessage(client, expectedNextGuide);
}

test("progressions: 新账号 10000→10004→10005→引导链到 100080→任务触发", async (t) => {
  const h = await startWsHarness(t);
  const { client, player } = await loginCreateEnter(h, "900001", "ProgressionTest");
  try {
    await requestGuide(client, [100000]);

    await completeGuide(client, 100000, 100010);
    await completeGuide(client, 100010);
    await requestGuide(client, []);

    await killMonster(client, 1, 100015);
    await completeGuide(client, 100015, 100020);
    await completeGuide(client, 100020);
    await requestGuide(client, []);

    await killMonster(client, 2, 100030);
    await completeGuide(client, 100030, 100040);
    await completeGuide(client, 100040, 100045);
    await completeGuide(client, 100045);
    await requestGuide(client, []);

    await killMonster(client, 3, 100050);
    await completeGuide(client, 100050);
    await requestGuide(client, []);

    await killMonster(client, 4, 100060);
    await completeGuide(client, 100060, 100070);
    await completeGuide(client, 100070, 100080);
    await completeGuide(client, 100080);
    // 100080 完成后不能再次触发；此时主任务 101 尚未领取，下一节点 100090 条件不满足。
    await requestGuide(client, []);

    dropQueued(client, 16030);
    client.send(16030);
    const tracker = await client.waitFor(16030, 6000);
    assert.equal(tracker.sign, 1);
    assert.equal(tracker.task_list.length, 1);
    assert.equal(tracker.task_list[0].id, 101);
    assert.equal(tracker.task_list[0].value, 2);
    assert.equal(tracker.task_list[0].status, 1);

    client.send(16031, { id: 101 });
    const claim = await client.waitFor(16031, 6000);
    assert.equal(claim.c2o3de, 1);
    const taskPush = await client.waitFor(16030, 6000);
    assert.equal(taskPush.task_list[0].id, 102);
    assert.equal(taskPush.task_list[0].status, 0);
    const guidePush = await client.waitFor(16010, 6000);
    assert.deepEqual(guidePush.t2r3igger_list, [{ i2d: 100090 }]);
    assert.equal(player.state.core.tasks.guide.claimed["101"], 1);
    assert.equal(player.state.battle.guides.completed["100080"], 1);
    assert.deepEqual(client.decodeErrors, []);
  } finally {
    client.close();
  }
});

async function startDirectHarness(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-progression-state-"));
  const store = createStore({ dataDir: tmpDir, log: () => {} });
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(GAME_ROOT);
  store.getOrCreateAccount("progression-state", { channel: "local" });
  const player = store.createPlayer("progression-state", { name: "进度测试", sex: 1 });
  const account = store.getAccount("progression-state");
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  await core.register(dispatch, { store, config, protocol });
  await battle.register(dispatch, { store, config, protocol });
  await economy.register(dispatch, { store, config, protocol });
  t.after(() => {
    try { store.flush(); } catch { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  let frames = [];
  const session = {
    uid: String(account.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `no s1toc2 schema for ${id}`);
      const decoded = decodeFields(fields, encodeFields(fields, obj));
      frames.push({ id, decoded });
    },
  };
  async function call(id, data = {}) {
    frames = [];
    await dispatch.handle(session, id, data);
    const matched = frames.filter((f) => f.id === id);
    return { res: matched.length ? matched[matched.length - 1].decoded : null, frames: [...frames] };
  }
  return { tmpDir, store, protocol, config, dispatch, player, session, call, getFrames: () => frames };
}

test("progressions: 主线 16030/16031、13305 建设、13417 击杀、16500/16501/16502 领地", async (t) => {
  const h = await startDirectHarness(t);
  const { player, call } = h;
  let r = await call(16500);
  assert.equal(r.res.i2d, 1, "new role starts at officer/city level 1");
  assert.deepEqual(r.res.t2a3sk_list, [
    { t2a3sk_id: 204, t2a3sk_val: 1 },
    { t2a3sk_id: 203, t2a3sk_val: 0 },
    { t2a3sk_id: 202, t2a3sk_val: 0 },
    { t2a3sk_id: 201, t2a3sk_val: 0 },
  ]);

  r = await call(16030);
  assert.deepEqual(r.res, { sign: 0, task_list: [{ id: 101, value: 0, target_value: 2, status: 0 }] });

  r = await call(13417, { id: 1 });
  assert.equal(r.res.c2o3de, 0, "guide_fin=100000 未完成时 tutorial 怪不可击杀");
  r = await call(13417, { id: 6 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(13417, { id: 6 });
  assert.equal(r.res.c2o3de, 0, "同一只怪不能重复击杀");
  r = await call(13417, { id: 7 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(16030);
  assert.equal(r.res.sign, 1);
  assert.equal(r.res.task_list[0].id, 101);
  assert.equal(r.res.task_list[0].status, 1);

  r = await call(16031, { id: 101 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 102);

  let woodBefore = player.state.core.currency.wood;
  r = await call(13305, { uid: 113, pos_x: 65, pos_y: 74, direction: 1 });
  assert.equal(r.res.c2o3de, 1);
  assert.ok(r.frames.some((f) => f.id === 13311 && f.decoded.archs.some((a) => a.uid === 113 && a.state === 8 && a.level === 1)));
  assert.ok(player.state.core.currency.wood < woodBefore, "13305 修复扣除木材");
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 102);
  assert.equal(r.res.task_list[0].status, 1);
  r = await call(13305, { uid: 113, pos_x: 65, pos_y: 74, direction: 1 });
  assert.equal(r.res.c2o3de, 0, "已修复建筑不能重复推进");

  await call(16031, { id: 102 });
  r = await call(13305, { uid: 107, pos_x: 69, pos_y: 74, direction: 1 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 103);
  assert.equal(r.res.task_list[0].status, 1);
  await call(16031, { id: 103 });

  // 生产/进驻协议系统尚未实现；用统一进度事件入口验证 104/105 与官职 202/201 的联动。
  const ctx = {
    player,
    config: h.config,
    store: h.store,
    send: h.session.send,
    now: Date.now(),
    serverNow: Math.floor(Date.now() / 1000),
  };
  h.getFrames().length = 0;
  recordProgressionEvent(ctx, 77, 1);
  assert.ok(h.getFrames().some((f) => f.id === 16030));
  assert.ok(h.getFrames().some((f) => f.id === 16500));
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 104);
  assert.equal(r.res.task_list[0].status, 1);
  await call(16031, { id: 104 });

  recordProgressionEvent(ctx, 79, 1);
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 105);
  assert.equal(r.res.task_list[0].status, 1);
  await call(16031, { id: 105 });

  r = await call(13305, { uid: 117, pos_x: 73, pos_y: 78, direction: 1 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 106);
  assert.equal(r.res.task_list[0].status, 1);

  player.level = 5;
  h.store.savePlayer(player);
  r = await call(16500);
  assert.equal(r.res.i2d, 1);
  assert.deepEqual(r.res.t2a3sk_list, [
    { t2a3sk_id: 204, t2a3sk_val: 5 },
    { t2a3sk_id: 203, t2a3sk_val: 1 },
    { t2a3sk_id: 202, t2a3sk_val: 1 },
    { t2a3sk_id: 201, t2a3sk_val: 1 },
  ]);
  await call(16031, { id: 106 });

  r = await call(16501, { t2a3sk_id: 204 });
  assert.equal(r.res.c2o3de, 1);
  assert.equal(player.state.core.currency.city_exp, 1);
  r = await call(16501, { t2a3sk_id: 203 });
  assert.equal(r.res.c2o3de, 1);
  assert.equal(player.state.core.currency.city_exp, 2);
  r = await call(16502);
  assert.equal(r.res.c2o3de, 0, "city_exp 不足时不能领地升级");

  await call(16501, { t2a3sk_id: 202 });
  await call(16501, { t2a3sk_id: 201 });
  assert.equal(player.state.core.currency.city_exp, 4);
  r = await call(16502);
  assert.equal(r.res.c2o3de, 1);
  assert.equal(r.res.level, 2);
  assert.equal(player.state.core.currency.city_exp, 4, "升级门槛是累计经验，不扣除 city_exp");
  assert.equal(player.state.economy.officer.level, 2);

  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 107);
  assert.equal(r.res.task_list[0].status, 1);
  await call(16031, { id: 107 });
  r = await call(16030);
  assert.equal(r.res.task_list[0].id, 201);
  assert.equal(r.res.task_list[0].status, 1);

  r = await call(16500);
  assert.equal(r.res.i2d, 2);
  assert.deepEqual(r.res.t2a3sk_list.map((x) => x.t2a3sk_id), [304, 303, 302, 301]);
  assert.deepEqual(r.res.t2a3sk_gain.map((x) => x.t2a3sk_id), [201, 202, 203, 204]);

  h.store.flush();
  const store2 = createStore({ dataDir: h.tmpDir, log: () => {} });
  const p2 = store2.getPlayer(player.id);
  assert.equal(p2.state.economy.officer.level, 2);
  assert.equal(p2.state.core.currency.city_exp, 4);
  assert.equal(p2.state.core.tasks.guide.claimed["107"], 1);
  assert.equal(p2.state.battle.city.buildings.find((b) => b.uid === 113).state, 8);
});
