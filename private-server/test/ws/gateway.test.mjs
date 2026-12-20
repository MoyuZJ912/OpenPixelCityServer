// ws-auth 网关测试：真实 codec + 真实 storage + 真实 dispatcher，临时 HTTP server 挂载网关。
// 帧格式按掌机真实 GNetWork（x-kova-verify 同款）：10006 用 key=1、C→S 含 seq 字节、S→C 无内层 id。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../src/storage/index.js";
import { loadProtocol } from "../../src/codec/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { attachWebSocket } from "../../src/ws/gateway.js";
import { WireClient, PROTO_PATH } from "./wire_client.mjs";

const VER = "1.3.46";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeout = 2000, interval = 20) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await sleep(interval);
  }
  return false;
}

async function startHarness(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-ws-test-"));
  const logs = [];
  const store = createStore({ dataDir: tmpDir, log: () => {} });
  const protocol = loadProtocol(PROTO_PATH);
  const config = { get: () => null };
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  const calls = { firstRound: [], generic: [] };

  if (opts.registerFirstRound) {
    dispatch.register(10003, async (ctx) => {
      calls.firstRound.push({
        uid: String(ctx.session.uid),
        playerId: ctx.session.playerId,
        player: ctx.session.player ? ctx.session.player.id : null,
      });
      // 若网关抑制失效，这里会额外发出一个 10003，客户端可检测到重复。
      ctx.success({ t2i3me: 77, o2p3en_time: 88 });
      return null;
    }, { status: "implemented", path: "test/ws/gateway.test.mjs#10003" });
  }
  if (opts.registerGeneric) {
    dispatch.register(10101, async (ctx) => {
      calls.generic.push({
        id: ctx.id,
        uid: String(ctx.session.uid),
        playerId: ctx.session.playerId,
        data: ctx.data,
      });
      return { w2o3rld_lev: 7, c2_3dan_status: 1, c2_3compete_status: 2 };
    }, { status: "implemented", path: "test/ws/gateway.test.mjs#10101" });
  }

  const server = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end("not found");
  });
  const ws = attachWebSocket({
    server,
    protocol,
    store,
    config,
    dispatch,
    log: (line) => logs.push(String(line)),
    key: 22,
    ...(opts.idleTimeoutMs ? { idleTimeoutMs: opts.idleTimeoutMs } : {}),
    ...(opts.sweepIntervalMs ? { sweepIntervalMs: opts.sweepIntervalMs } : {}),
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;

  async function cleanup() {
    try { await ws.close(); } catch {}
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
    try { store.flush(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  return { server, ws, store, dispatch, protocol, port, calls, logs, tmpDir, cleanup };
}

async function login(client, opts = {}) {
  const uid = opts.uid ?? "100001";
  const ver = opts.ver ?? VER;
  const j = {
    os: "windows",
    client_ori_version: ver,
    evtInfo: { share_id: 0, share_time: 0, is_new: 0 },
    client_id: "823",
    pid: "823",
    gid: "1023513",
    goodShow: 0,
    location: "local",
    timestamp: Date.now(),
  };
  if (opts.username !== undefined) j.username = opts.username;
  client.send(10000, {
    p2l3atform: opts.platform ?? "1023513",
    s2e3rver_id: opts.serverId ?? 1,
    a2c3count: uid,
    c2h3annel: opts.channel ?? "1023513_823",
    t2i3mestamp: Date.now(),
    t2o3ken: opts.token ?? `local-token-${uid}`,
    c2l3ient_ver: ver,
    j2s3on: JSON.stringify(j),
    c2o3okie: "",
  });
  return client.waitFor(10000, 4000);
}

function int64ToNumber(value) {
  const s = String(value);
  if (!s.includes("~")) return Number(s);
  const [hi, lo] = s.split("~").map(Number);
  return hi * 4294967296 + (lo >>> 0);
}

test("网关：10006/10002/10000/10004/11716/10005 + 10003 主动推送 + dispatch 转发", async () => {
  const h = await startHarness({ registerFirstRound: true, registerGeneric: true });
  const c = new WireClient({ port: h.port });
  try {
    await c.connect();

    // 1) 首包 10006（key=1，字段 39/22），客户端随后切 key=22
    const m06 = await c.waitFor(10006, 4000);
    assert.deepEqual(m06, { s2e3q: 39, k2e3y: 22 });
    assert.equal(c.key, 22);

    // 2) 心跳
    c.send(10002);
    const m02 = await c.waitFor(10002, 4000);
    assert.equal(typeof m02.t2i3me, "number");
    assert.ok(m02.t2i3me > 0);

    // 3) 登录：回声版本、账号、稳定 cookie、空角色列表
    const m00 = await login(c, { username: "kova-test" });
    assert.equal(m00.c2o3de, 1);
    assert.equal(m00.c2l3ient_ver, "93");
    assert.equal(m00.a2c3count, "100001");
    assert.equal(typeof m00.c2o3okie, "string");
    assert.ok(m00.c2o3okie.length > 0);
    assert.ok(m00.open_time > 0);
    assert.deepEqual(m00.p2l3ayer_list, []);

    // 4) 创建角色：使用首次昵称
    c.send(10004);
    const m04 = await c.waitFor(10004, 4000);
    assert.equal(m04.c2o3de, 1);
    assert.match(m04.p2l3ayer_id, /^-?\d+~\d+$/);
    assert.equal(m04.n2a3me, "kova-test");
    assert.equal(m04.l2e3vel, 1);
    assert.ok(m04.r2e3g_time > 0);
    const roleId = m04.p2l3ayer_id;
    const playerId = int64ToNumber(roleId);
    assert.ok(playerId >= 100001);

    // 5) 11716 改名/性别
    c.send(11716, { n2a3me: "KovaTest", s2e3x: 2 });
    const m716 = await c.waitFor(11716, 4000);
    assert.notEqual(m716.c2o3de, 0);
    assert.equal(m716.n2a3me, "KovaTest");
    assert.equal(m716.s2e3x, 2);
    assert.equal(h.store.getPlayer(playerId).name, "KovaTest");
    assert.equal(h.store.getPlayer(playerId).sex, 2);

    // 6) 10005 进入角色：绑定 session + 回包 + 主动推送 10003
    c.send(10005, { p2l3ayer_id: roleId });
    const m05 = await c.waitFor(10005, 4000);
    assert.notEqual(m05.c2o3de, 0);
    const m03 = await c.waitFor(10003, 4000);
    assert.ok(m03.t2i3me > 0);
    assert.ok(m03.o2p3en_time > 0);

    // 首轮 handler 只触发一次；网关抑制了它多余的 10003 回包，客户端不应收到第二个
    await sleep(150);
    assert.equal(h.calls.firstRound.length, 1);
    assert.equal(h.calls.firstRound[0].uid, "100001");
    assert.equal(h.calls.firstRound[0].playerId, playerId);
    assert.equal(h.calls.firstRound[0].player, playerId);
    assert.equal(c.seen.filter((x) => x.id === 10003).length, 0);

    // 7) 其它协议交给 dispatch.handle（返回同 id 自动回包）
    c.send(10101);
    const m101 = await c.waitFor(10101, 4000);
    assert.equal(m101.w2o3rld_lev, 7);
    assert.equal(m101.c2_3dan_status, 1);
    assert.equal(m101.c2_3compete_status, 2);
    assert.equal(h.calls.generic.length, 1);
    assert.equal(h.calls.generic[0].uid, "100001");
    assert.equal(h.calls.generic[0].playerId, playerId);

    // 8) 未注册但有 S→C schema 的 id：dispatch 通用占位回包
    c.send(10202);
    const m102 = await c.waitFor(10202, 4000);
    assert.equal(m102.id, 0);
    assert.equal(m102.type, 0);

    // 9) 客户端误发 C→S 10003：宽松接受同结构回包，但不重复触发首轮
    c.send(10003);
    const m03b = await c.waitFor(10003, 4000);
    assert.ok(m03b.t2i3me > 0);
    assert.ok(m03b.o2p3en_time > 0);
    assert.equal(h.calls.firstRound.length, 1);

    // 10) 坏帧/文本帧不断连，随后心跳仍可用
    c.sendRaw(Buffer.from([1, 2, 3]));
    c.sendText("not-a-frame");
    await sleep(100);
    c.send(10002);
    const m02b = await c.waitFor(10002, 4000);
    assert.ok(m02b.t2i3me > 0);

    // 11) stats + 进程内无异常
    const st = h.ws.stats();
    assert.equal(st.connections, 1);
    assert.equal(st.totalConnections, 1);
    assert.ok(st.packetsIn >= 10);
    assert.ok(st.packetsOut >= 8);
    assert.ok(st.frameErrors >= 2);
    assert.equal(st.errors, 0);
    assert.equal(st.logins, 1);
    assert.equal(c.decodeErrors.length, 0);
  } finally {
    try { c.close(); } catch {}
    await h.cleanup();
  }
});

test("网关：断线重连后账号/角色持久化、cookie 稳定", async () => {
  const h = await startHarness({});
  let c1;
  let c2;
  try {
    c1 = new WireClient({ port: h.port });
    await c1.connect();
    await c1.waitFor(10006);
    const m00 = await login(c1, { uid: "100001", username: "first" });
    assert.equal(m00.c2o3de, 1);
    const cookie = m00.c2o3okie;
    c1.send(10004);
    const m04 = await c1.waitFor(10004);
    const roleId = m04.p2l3ayer_id;
    c1.send(11716, { n2a3me: "ReconnectName", s2e3x: 1 });
    await c1.waitFor(11716);
    c1.send(10005, { p2l3ayer_id: roleId });
    assert.notEqual((await c1.waitFor(10005)).c2o3de, 0);
    await c1.waitFor(10003);
    c1.close();
    await c1.waitClose(2000);
    assert.ok(await waitUntil(() => h.ws.stats().connections === 0, 2000), "旧连接应从 stats 移除");

    c2 = new WireClient({ port: h.port });
    await c2.connect();
    await c2.waitFor(10006);
    const m00b = await login(c2, { uid: "100001", username: "first" });
    assert.equal(m00b.c2o3de, 1);
    assert.equal(m00b.c2o3okie, cookie);
    assert.equal(m00b.p2l3ayer_list.length, 1);
    assert.equal(m00b.p2l3ayer_list[0].p2l3ayer_id, roleId);
    assert.equal(m00b.p2l3ayer_list[0].n2a3me, "ReconnectName");
    assert.equal(m00b.p2l3ayer_list[0].s2e3x, 1);

    c2.send(10005, { p2l3ayer_id: m00b.p2l3ayer_list[0].p2l3ayer_id });
    assert.notEqual((await c2.waitFor(10005)).c2o3de, 0);
    const m03 = await c2.waitFor(10003);
    assert.ok(m03.t2i3me > 0);
    assert.ok(m03.o2p3en_time > 0);
  } finally {
    try { c1?.close(); } catch {}
    try { c2?.close(); } catch {}
    await h.cleanup();
  }
});

test("网关：角色归属校验、默认昵称、未登录保护", async () => {
  const h = await startHarness({});
  const a = new WireClient({ port: h.port });
  const b = new WireClient({ port: h.port });
  const c = new WireClient({ port: h.port });
  try {
    // A 建角色
    await a.connect();
    await a.waitFor(10006);
    assert.equal((await login(a, { uid: "100001", username: "owner" })).c2o3de, 1);
    a.send(10004);
    const roleA = (await a.waitFor(10004)).p2l3ayer_id;
    assert.match(roleA, /^-?\d+~\d+$/);

    // B 无昵称登录，默认名 旅行者<后4位>
    await b.connect();
    await b.waitFor(10006);
    const b00 = await login(b, { uid: "200002" });
    assert.equal(b00.c2o3de, 1);
    assert.deepEqual(b00.p2l3ayer_list, []);
    b.send(10004);
    const b04 = await b.waitFor(10004);
    assert.equal(b04.c2o3de, 1);
    assert.equal(b04.n2a3me, "旅行者0002");
    const roleB = b04.p2l3ayer_id;
    assert.notEqual(roleA, roleB);

    // B 抢占 A 的角色 / 不存在的角色：失败
    b.send(10005, { p2l3ayer_id: roleA });
    const bad = await b.waitFor(10005);
    assert.equal(bad.c2o3de, 0);
    assert.ok(typeof bad.m2s3g === "string" && bad.m2s3g.length > 0);
    b.send(10005, { p2l3ayer_id: "0~999999" });
    assert.equal((await b.waitFor(10005)).c2o3de, 0);

    // B 自己的角色：成功 + 10003
    b.send(10005, { p2l3ayer_id: roleB });
    assert.notEqual((await b.waitFor(10005)).c2o3de, 0);
    const m03 = await b.waitFor(10003);
    assert.ok(m03.t2i3me > 0);
    assert.ok(m03.o2p3en_time > 0);

    // C 未登录：10004/10005 都拒绝
    await c.connect();
    await c.waitFor(10006);
    c.send(10004);
    assert.equal((await c.waitFor(10004)).c2o3de, 0);
    c.send(10005, { p2l3ayer_id: roleA });
    assert.equal((await c.waitFor(10005)).c2o3de, 0);

    // C 误发 10003：仍按 schema 回包
    c.send(10003);
    const c03 = await c.waitFor(10003);
    assert.ok(c03.t2i3me > 0);
    assert.ok(c03.o2p3en_time > 0);
  } finally {
    try { a.close(); } catch {}
    try { b.close(); } catch {}
    try { c.close(); } catch {}
    await h.cleanup();
  }
});

test("网关：心跳超时踢下线（10001 + close 4001）", async () => {
  const h = await startHarness({ idleTimeoutMs: 250, sweepIntervalMs: 40 });
  const c = new WireClient({ port: h.port });
  try {
    await c.connect();
    await c.waitFor(10006);
    const m00 = await login(c, { uid: "300003" });
    assert.equal(m00.c2o3de, 1);

    const kick = await c.waitFor(10001, 4000);
    assert.equal(typeof kick.m2s3g, "string");
    assert.ok(kick.m2s3g.length > 0);
    assert.equal(kick.r2e3start, 0);

    const code = await c.waitClose(2000);
    assert.equal(code, 4001);
    assert.ok(await waitUntil(() => h.ws.stats().connections === 0, 2000));
    const st = h.ws.stats();
    assert.ok(st.timeouts >= 1);
    assert.ok(st.kicks >= 1);
  } finally {
    try { c.close(); } catch {}
    await h.cleanup();
  }
});

test("网关：无 j.username 时创角沿用 account.username，且支持 kickUid 踢线", async () => {
  const h = await startHarness();
  const c = new WireClient({ port: h.port });
  try {
    h.store.getOrCreateAccount("400004", { username: "星辰骑士" });
    await c.connect();
    await c.waitFor(10006);
    const m00 = await login(c, { uid: "400004" });
    assert.equal(m00.c2o3de, 1);
    c.send(10004);
    const m04 = await c.waitFor(10004);
    assert.equal(m04.c2o3de, 1);
    assert.equal(m04.n2a3me, "星辰骑士");

    assert.equal(h.ws.kickUid("400004", "账号已删除"), true);
    const kick = await c.waitFor(10001, 2000);
    assert.match(kick.m2s3g, /账号已删除/);
    const code = await c.waitClose(2000);
    assert.ok(code === 4001 || code === 4002 || code === 1000 || code === 1005, `unexpected close code ${code}`);
    assert.equal(h.ws.kickUid("400004", "again"), false);
  } finally {
    try { c.close(); } catch {}
    await h.cleanup();
  }
});
