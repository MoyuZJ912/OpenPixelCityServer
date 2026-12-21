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
import { MISC_CITY_HANDLERS } from "../../src/systems/core-ext/misc-ext-city.js";
import { recordProgressionEvent } from "../../src/systems/progression.js";
import { deriveMainTaskValue } from "../../src/systems/guide-engine.js";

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

async function killMonster(client, id, expectedNextGuide, expectedLevelUp = 0) {
  dropQueued(client, 11112);
  const lvCountBefore = client.messages.filter((m) => m.id === 11112).length;
  client.send(13417, { id });
  const res = await client.waitFor(13417, 6000);
  assert.equal(res.c2o3de, 1, `kill monster ${id}`);
  if (expectedNextGuide) await guideMessage(client, expectedNextGuide);
  if (expectedLevelUp > 0) {
    const lvPush = await client.waitFor(11112, 6000);
    assert.equal(lvPush.l2e3v, expectedLevelUp, `kill monster ${id} should push 11112 l2e3v=${expectedLevelUp}`);
  } else {
    assert.equal(
      client.messages.filter((m) => m.id === 11112).length,
      lvCountBefore,
      `kill monster ${id} should not push 11112`,
    );
  }
}

test("progressions: 新账号 10000→10004→10005→引导链到 100080→任务触发", async (t) => {
  const h = await startWsHarness(t);
  const { client, player } = await loginCreateEnter(h, "900001", "ProgressionTest");
  try {
    await requestGuide(client, [100000]);

    await completeGuide(client, 100000, 100010);
    await completeGuide(client, 100010);
    await requestGuide(client, []);

    await killMonster(client, 1, 100015, 2);
    assert.equal(player.level, 2);
    assert.equal(player.state.core.currency.e2x3p, 1);
    assert.equal(player.state.core.tasks.guide.progress["101"] || 0, 0, "怪1无t2a3sk_id，不应推进主线101");
    await completeGuide(client, 100015, 100020);
    await completeGuide(client, 100020);
    await requestGuide(client, []);

    await killMonster(client, 2, 100030, 3);
    assert.equal(player.level, 3);
    assert.equal(player.state.core.currency.e2x3p, 2);
    assert.equal(player.state.core.tasks.guide.progress["101"] || 0, 0, "怪2无t2a3sk_id，不应推进主线101");
    await completeGuide(client, 100030, 100040);
    await completeGuide(client, 100040, 100045);
    await completeGuide(client, 100045);
    await requestGuide(client, []);

    await killMonster(client, 3, 100050, 4);
    assert.equal(player.level, 4);
    assert.equal(player.state.core.currency.e2x3p, 3);
    assert.equal(player.state.core.tasks.guide.progress["101"] || 0, 0, "怪3无t2a3sk_id，不应推进主线101");
    await completeGuide(client, 100050);
    await requestGuide(client, []);

    await killMonster(client, 4, 100060, 0);
    assert.equal(player.level, 4);
    assert.equal(player.state.core.currency.e2x3p, 4103);
    assert.equal(player.state.core.tasks.guide.progress["101"], 1, "怪4 t2a3sk_id=101 推进 1/2");
    await completeGuide(client, 100060, 100070);
    await completeGuide(client, 100070);
    await requestGuide(client, []);

    await killMonster(client, 5, 100080, 5);
    assert.equal(player.level, 5, "击杀引导怪1..5累计14100经验，达Lv5(阈值10496)");
    assert.equal(player.state.core.currency.e2x3p, 3604);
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
  assert.equal(r.res.sign, 0, "怪6/7无t2a3sk_id，不应完成主线101");
  assert.equal(r.res.task_list[0].id, 101);
  assert.equal(r.res.task_list[0].value, 0);

  player.state.battle.guides = player.state.battle.guides || { completed: {}, current: 0 };
  player.state.battle.guides.completed["100045"] = 1;
  r = await call(13417, { id: 4 });
  assert.equal(r.res.c2o3de, 1);
  r = await call(13417, { id: 5 });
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

test("progressions: 旧存档101进度迁移、100049死锁恢复升Lv5升主城、13314经验升级", async (t) => {
  const h = await startDirectHarness(t);
  const { player, call } = h;
  await call(16030);
  await call(13300);

  // 场景1：类似 100048/100054 —— 只击杀了 1/2/3 但旧版把 101 误标为 2/2（未领取）
  player.state.battle = player.state.battle || {};
  player.state.battle.archMonsters = { killed: { "1": 1, "2": 1, "3": 1 } };
  player.state.core.tasks.guide.progress["101"] = 2;
  player.state.core.tasks.guide.counters.kill_arch_mon = 3;
  player.level = 4;
  player.state.core.currency.e2x3p = 3;
  delete player.state.core.migrations.task101ArchFixV1;
  let r = await call(16030);
  assert.equal(r.res.task_list[0].id, 101);
  assert.equal(r.res.task_list[0].value, 0, "应按 t2a3sk_id=101 重算为 0");
  assert.equal(r.res.task_list[0].status, 0);
  r = await call(16031, { id: 101 });
  assert.equal(r.res.c2o3de, 0, "不得提前领取 101");

  // 场景2：类似 100049 —— 已提前领取 101..106，卡在 107（Lv4, city_exp=3/4, guideCur=0）
  player.state.core.tasks.guide.claimed = { "101": 1, "102": 1, "103": 1, "104": 1, "105": 1, "106": 1 };
  player.state.battle.guides = {
    current: 0,
    completed: { "100000": 1, "100010": 1, "100015": 1, "100020": 1, "100030": 1 },
  };
  player.state.economy = {
    officer: { level: 1, progress: { "201": 1, "202": 1, "203": 1 }, claimed: { "201": 1, "202": 1, "203": 1 } },
  };
  player.state.core.currency.city_exp = 3;

  r = await call(16010);
  assert.ok(r.res.t2r3igger_list.length === 1 && r.res.t2r3igger_list[0].i2d >= 100100,
    `跳过已领任务引导后不应卡死为0: ${JSON.stringify(r.res)}`);
  r = await call(13415);
  const availIds = r.res.list.map((x) => x.id);
  assert.ok(availIds.includes(4) && availIds.includes(5), "101已领时应解锁补杀怪4/5");
  assert.equal((await call(13416, { id: 4 })).res.unlock, 1);
  assert.equal((await call(13416, { id: 5 })).res.unlock, 1);
  const k4 = await call(13417, { id: 4 });
  assert.equal(k4.res.c2o3de, 1);
  assert.ok(!k4.frames.some((f) => f.id === 11112), "怪4 未升级不应推送 11112");
  assert.equal(player.level, 4);
  assert.equal(player.state.core.currency.e2x3p, 4103);
  const k5 = await call(13417, { id: 5 });
  assert.equal(k5.res.c2o3de, 1);
  assert.ok(k5.frames.some((f) => f.id === 11112 && f.decoded.l2e3v === 5), "怪5 升到Lv5必须推送 11112");
  assert.equal(player.level, 5);
  assert.equal(player.state.core.currency.e2x3p, 3604);
  r = await call(16500);
  assert.equal(r.res.t2a3sk_list.find((x) => x.t2a3sk_id === 204).t2a3sk_val, 5);
  assert.equal((await call(16501, { t2a3sk_id: 204 })).res.c2o3de, 1);
  assert.equal(player.state.core.currency.city_exp, 4);
  r = await call(16502);
  assert.equal(r.res.c2o3de, 1);
  assert.equal(r.res.level, 2);

  // 场景3：13314 收取传送阵(1001)产出含 id=4 魔王经验时必须结算升级
  const now = Math.floor(Date.now() / 1000);
  const portal = player.state.battle.city.buildings.find((b) => b.id === 1001);
  assert.ok(portal, "主城应有传送阵(1001)");
  portal.state = 8;
  portal.level = 1;
  portal.output_tick = now - 10 * 3600;
  player.level = 5;
  player.state.core.currency.e2x3p = 0;
  const collect = await call(13314, { uid: portal.uid });
  assert.equal(collect.res.c2o3de, 1);
  assert.ok(player.level >= 7, `传送阵累计产出经验应触发升级，实际 lv=${player.level}, exp=${player.state.core.currency.e2x3p}`);
  assert.ok(collect.frames.some((f) => f.id === 11112 && f.decoded.l2e3v === player.level), "13314 升级应推送 11112");
  const maxExp = Number(h.config.get("e4x5p_cfg")["1"][String(player.level)].e2x3p);
  assert.ok(player.state.core.currency.e2x3p < maxExp, "经验不得停留在当前等级上限之上");
});

test("progressions: 繁荣度同步、11101战力、建筑升级/提前完成派生、邮件/背包经验同步、13317/13410联动", async (t) => {
  const h = await startDirectHarness(t);
  for (const spec of MISC_CITY_HANDLERS) {
    if (!h.dispatch.has || !h.dispatch.has(spec.id)) {
      h.dispatch.register(spec.id, spec.fn, { status: spec.status, path: spec.path, note: spec.note });
    }
  }
  const { player, call } = h;
  await call(13300);
  await call(13324);
  await call(16030);

  // 1) 11101 战力 f2c / m2a3x_fc 不再卡在 0~0
  let info = await call(11101);
  assert.ok(parseRoleId(info.res.f2c) > 0, `11101 f2c 应 > 0，实际 ${info.res.f2c}`);
  assert.ok(parseRoleId(info.res.m2a3x_fc) >= parseRoleId(info.res.f2c));

  // 2) 邮件 11404 发放 id=4 魔王经验触发升级并推送 11101/11303
  player.state.core.mails.list.push({
    i2d: "exp_mail_test",
    s2t3atus: 0,
    s2e3nd_time: 100,
    e2x3pir_time: 9999999999,
    t2i3tle: "经验测试",
    c2o3ntent: "测试",
    a2s3sets: [{ t2y3pe: 4, v2a3l: 1600 }],
    i2t3em: [{ b2a3se_id: 20300002, b2i3nd: 1, n2u3m: 2, e2x3attr: [] }],
    c2o3llect_status: 0,
    f2r3om_player_id: "0~0",
    f2r3om_name: "系统",
    t2y3pe: 1,
    i2c3on: 0,
  });
  const mClaim = await call(11404, { t2y3pe: 1, i2d3s: [{ i2d: "exp_mail_test" }] });
  assert.equal(mClaim.res.i2d3s.length, 1);
  assert.equal(player.level, 2);
  assert.equal(player.state.core.currency.e2x3p, 101);
  assert.ok(mClaim.frames.some((f) => f.id === 11101 && f.decoded.l2e3v === 2));
  assert.ok(mClaim.frames.some((f) => f.id === 11112 && f.decoded.l2e3v === 2), "11404 升级应推送 11112");
  assert.ok(mClaim.frames.some((f) => f.id === 11303));

  // 3) 背包 11305 使用体力秘药推送 11101
  const vigBefore = player.state.core.currency.v2i3gour;
  const pot = player.state.core.bag.items.find((it) => it.b2a3se_id === 20300002);
  assert.ok(pot);
  const useRes = await call(11305, { i2d: pot.i2d, n2u3m: 1, a2r3gs: [] });
  assert.equal(useRes.res.c2o3de, 1);
  assert.equal(player.state.core.currency.v2i3gour, vigBefore + 1);
  assert.ok(useRes.frames.some((f) => f.id === 11101 && f.decoded.v2i3gour === vigBefore + 1));

  // 4) 修复建筑同步 core.currency.prosperity 并推送 11101；升到 Lv2 主城后 1001(传送阵) 繁荣度达 120
  player.state.core.currency.wood = 50000;
  player.state.economy = { officer: { level: 2, progress: {}, claimed: {} } };
  await call(13305, { uid: 113, pos_x: 65, pos_y: 74, direction: 1 }); // 住房 +20
  await call(13305, { uid: 107, pos_x: 69, pos_y: 74, direction: 1 }); // 集市 +10
  await call(13305, { uid: 117, pos_x: 73, pos_y: 78, direction: 1 }); // 仓库 +10
  const portal = player.state.battle.city.buildings.find((b) => b.id === 1001);
  const repPortal = await call(13305, { uid: portal.uid }); // 传送阵 +80 => total 120
  assert.equal(repPortal.res.c2o3de, 1);
  assert.equal(player.state.core.currency.prosperity, 120);
  assert.ok(repPortal.frames.some((f) => f.id === 11101 && f.decoded.prosperity === 120));

  // 5) 官职 301(修传送阵)/303(繁荣100) 与主线派生（含 202/204/205/206/213/214/403/407）
  const off = await call(16500);
  assert.equal(off.res.t2a3sk_list.find((x) => x.t2a3sk_id === 301).t2a3sk_val, 1);
  assert.equal(off.res.t2a3sk_list.find((x) => x.t2a3sk_id === 303).t2a3sk_val, 100);

  // 6) 13317 繁荣度等级提升推进主线 type=102；13410 快速产出传送阵推进 type=78 并结算经验升级
  const pUp = await call(13317);
  assert.equal(pUp.res.c2o3de, 1);
  assert.equal(pUp.res.prosperity_lv, 1);
  player.level = 2;
  player.state.core.currency.e2x3p = 0;
  const fp = await call(13410, { uid: portal.uid, id: 0, times: 1 });
  assert.equal(fp.res.c2o3de, 1);
  assert.ok(player.level > 2, `13410 快速产出传送阵(id=4)应触发升级，实际 lv=${player.level}`);
  assert.ok(fp.frames.some((f) => f.id === 11112 && f.decoded.l2e3v === player.level), "13410 升级应推送 11112");

  // 升级集市 107 到 2 级 -> 主线 213(type=50) 派生完成
  const market = player.state.battle.city.buildings.find((b) => b.uid === 107);
  market.level = 2;
  market.state = 8;
  player.state.battle.mainline = { guard: 101005, city: 1, chapter: 1, rewarded: [101002], branches: {}, hangUp: {} };
  player.state.economy.recruit = { day: "2026-12-21", types: { "1": { sum_count: 10, daily_count: 1, pity: 0 } }, rng: 1, results: [] };
  const mt = h.config.get("main_task_cfg")["2"];
  assert.equal(deriveMainTaskValue(player, h.config, mt["202"], player.state.core), 1);
  assert.equal(deriveMainTaskValue(player, h.config, mt["204"], player.state.core), 101005);
  assert.equal(deriveMainTaskValue(player, h.config, mt["205"], player.state.core), 1);
  assert.equal(deriveMainTaskValue(player, h.config, mt["206"], player.state.core), 10);
  assert.equal(deriveMainTaskValue(player, h.config, mt["213"], player.state.core), 1);
  assert.equal(deriveMainTaskValue(player, h.config, mt["214"], player.state.core), 1);
  assert.equal(deriveMainTaskValue(player, h.config, mt["407"], player.state.core), 1);
  player.state.core.heroes.list[0].e2q3uip_list = [{ p2o3s: 1, b2a3se_id: 33200101 }];
  assert.equal(deriveMainTaskValue(player, h.config, mt["403"], player.state.core), 1);
});
