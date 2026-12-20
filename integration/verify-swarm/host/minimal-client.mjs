#!/usr/bin/env node
// verifier-host 最小协议客户端（不是浏览器）：
// 用 host-shim 的本地 SQSDK.login 数据 -> local-host /api 签名请求 -> 本地 WS 网关
// 走通 10006 握手 / 10002 心跳 / 10000 登录 / 10004 建角 / 11716 改名 / 10005 进角 / 10003 进主城包。
// 目的：在无浏览器环境下，为“本地启动→登录→选角→进主城”提供协议层最小真实证据。
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import * as codec from '../../../private-server/src/codec/index.js';
import { createShim } from '../../../local-host/shim/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, '..'));
const PROTOCOL_PATH = path.join(GAME_ROOT, '_meta', 'xkpro.decoded.json');
const SERI_KEY = 't63m28VK1kypccnnD43qwYb2m';
const LOCAL_LOGIN = { uid: '100001', token: 'local-token-100001', pid: '823', gid: '1023513' };

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

function jsonHeaders() {
  return { 'content-type': 'application/json' };
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: jsonHeaders(), body: JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function getJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

export async function runMinimalClient({ httpBase, log = () => {} } = {}) {
  const evidence = {
    kind: 'minimal-protocol-client (not a browser)',
    startedAt: new Date().toISOString(),
    stages: [],
    ws: null,
    login: null,
    createPlayer: null,
    rename: null,
    enterPlayer: null,
    enterGame: null,
  };
  const stage = (name, detail) => {
    evidence.stages.push({ name, detail });
    log(`  [client] ${name}${detail ? ' :: ' + JSON.stringify(detail) : ''}`);
  };

  // 1) host-shim 的本地登录数据
  const shim = createShim({
    window: { localStorage: makeStorage(), location: { href: httpBase + '/', origin: httpBase } },
    localStorage: makeStorage(),
    location: { href: httpBase + '/', origin: httpBase },
    log: () => {},
  });
  const sdkLogin = await new Promise((resolve) => shim.SQSDK.login({ pid: LOCAL_LOGIN.pid, gid: LOCAL_LOGIN.gid }, resolve, () => {}));
  assert.equal(sdkLogin.uid, LOCAL_LOGIN.uid);
  assert.equal(sdkLogin.pid, LOCAL_LOGIN.pid);
  assert.equal(sdkLogin.gid, LOCAL_LOGIN.gid);
  const uid = String(sdkLogin.uid);
  const token = String(sdkLogin.token);
  const channel = `${sdkLogin.gid}_${sdkLogin.pid}`;
  stage('host-shim SQSDK.login', { uid, channel, pid: sdkLogin.pid, gid: sdkLogin.gid });

  // 2) HTTP：ip/addr -> serversV15 -> notices（全部走 local-host 的 /api 重写路径）
  const dateTime = String(Date.now());
  const signIp = md5(dateTime + SERI_KEY);
  const ipRes = await getJson(`${httpBase}/api/ip/addr?date_time=${encodeURIComponent(dateTime)}&sign=${signIp}`);
  assert.equal(ipRes.status, 200, 'ip/addr status');
  assert.equal(ipRes.data.data.country_name, 'CN');
  stage('local-host /api/ip/addr', ipRes.data.data);

  const sign = md5(channel + dateTime + uid + SERI_KEY);
  const serRes = await postJson(`${httpBase}/api/serversV15`, {
    channel,
    account: uid,
    ext: '',
    date_time: dateTime,
    sign,
    tdchannel: '',
  });
  assert.equal(serRes.status, 200, 'serversV15 status');
  const ds = serRes.data?.data?.ds?.[0];
  assert.ok(ds, 'serversV15 ds[0]');
  assert.equal(ds.h, '127.0.0.1');
  assert.equal(ds.isWss, false);
  assert.equal(Number(ds.wss || serRes.data.data.wss || 0), 0);
  stage('local-host /api/serversV15', { pf: ds.pf, sid: ds.sid, h: ds.h, port: ds.port, state: ds.state, isWss: ds.isWss });

  const notRes = await postJson(`${httpBase}/api/notices`, {
    date_time: dateTime,
    channel,
    lang: 'cn',
    account: uid,
    sid: ds.sid,
    pf: ds.pf,
    sign,
  });
  assert.equal(notRes.status, 200, 'notices status');
  assert.ok(Array.isArray(notRes.data?.data));
  stage('local-host /api/notices', { count: notRes.data.data.length });

  // 3) WebSocket：与真实客户端一致的最小链路
  const requireFromServer = createRequire(path.join(ROOT, 'private-server', 'package.json'));
  const WebSocket = requireFromServer('ws');
  const protocol = codec.loadProtocol(PROTOCOL_PATH);
  const url = `ws://${ds.h}:${ds.port}${ds.h.includes('/') ? '' : ''}`;
  const ws = new WebSocket(url);
  evidence.ws = url;
  const backlog = [];
  const waiters = [];
  let frameKey = 1; // 首个 10006 用 key=1
  let seq = 39;
  let closed = false;

  function send(id, obj) {
    const fields = protocol.c1tos2.get(id) || [];
    const payload = codec.encodeFields(fields, obj || {});
    const frame = codec.buildCSFrame(id, payload, frameKey, seq);
    seq = seq >= 127 ? 0 : seq + 1;
    ws.send(frame);
  }
  function waitFor(id, timeoutMs = 6000) {
    const hit = backlog.findIndex((m) => m.id === id);
    if (hit >= 0) return Promise.resolve(backlog.splice(hit, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { id, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`waiting for S->C id ${id} timed out`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }
  function decodeMsg(id, bytes) {
    const fields = protocol.s1toc2.get(id);
    if (!fields) return {};
    return codec.decodeFields(fields, bytes || new Uint8Array(0));
  }
  ws.on('message', (raw) => {
    try {
      const bytes = Buffer.isBuffer(raw)
        ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        : raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : new Uint8Array(raw);
      const parsed = codec.parseSCFrame(bytes, frameKey);
      if (!parsed) return;
      if (parsed.id === 10006) {
        // 解码握手后用 key=22，和真实客户端 bc1p10006r -> setUseParam(39,22) 一致。
        const hs = decodeMsg(parsed.id, parsed.codec);
        const waiter = waiters.find((w) => w.id === parsed.id);
        const msg = { id: parsed.id, data: hs };
        if (waiter) {
          clearTimeout(waiter.timer);
          waiters.splice(waiters.indexOf(waiter), 1);
          frameKey = 22;
          waiter.resolve(msg);
        } else {
          backlog.push(msg);
          frameKey = 22;
        }
        return;
      }
      const msg = { id: parsed.id, data: decodeMsg(parsed.id, parsed.codec) };
      const waiter = waiters.find((w) => w.id === parsed.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(msg);
      } else {
        backlog.push(msg);
      }
    } catch (e) {
      for (const w of waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(e);
      }
    }
  });
  ws.on('close', () => {
    closed = true;
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error('websocket closed while waiting'));
    }
  });
  ws.on('error', (e) => {
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(e);
    }
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  stage('ws connected', { url });

  const hsMsg = await waitFor(10006);
  assert.equal(hsMsg.data.s2e3q, 39);
  assert.equal(hsMsg.data.k2e3y, 22);
  stage('S->C 10006 handshake', hsMsg.data);

  send(10002, {});
  const hb = await waitFor(10002);
  assert.equal(typeof hb.data.t2i3me, 'number');
  stage('10002 heartbeat', hb.data);

  const j2s3on = JSON.stringify({
    os: 'android',
    client_ori_version: '1.3.46',
    client_id: String(sdkLogin.pid),
    pid: String(sdkLogin.pid),
    gid: String(sdkLogin.gid),
    goodShow: 0,
    location: ipRes.data.data,
    username: '本地验证',
    timestamp: Math.floor(Date.now() / 1000),
  });
  send(10000, {
    p2l3atform: 'bilibili',
    s2e3rver_id: Number(ds.sid) || 1,
    a2c3count: uid,
    c2h3annel: channel,
    t2i3mestamp: Math.floor(Date.now() / 1000),
    t2o3ken: token,
    c2l3ient_ver: '1.3.46',
    j2s3on,
    c2o3okie: '',
  });
  const loginMsg = await waitFor(10000);
  assert.equal(loginMsg.data.c2o3de, 1, `10000 c2o3de=${loginMsg.data.c2o3de} msg=${loginMsg.data.m2s3g}`);
  assert.equal(loginMsg.data.c2l3ient_ver, '93');
  assert.equal(loginMsg.data.a2c3count, uid);
  evidence.login = {
    c2o3de: loginMsg.data.c2o3de,
    players: loginMsg.data.p2l3ayer_list,
    c2l3ient_ver: loginMsg.data.c2l3ient_ver,
    a2c3count: loginMsg.data.a2c3count,
    open_time: loginMsg.data.open_time,
    hasCookie: Boolean(loginMsg.data.c2o3okie),
  };
  stage('10000 login', evidence.login);

  let playerId = null;
  if (!loginMsg.data.p2l3ayer_list || loginMsg.data.p2l3ayer_list.length === 0) {
    send(10004, {});
    const createMsg = await waitFor(10004);
    assert.equal(createMsg.data.c2o3de, 1, `10004 c2o3de=${createMsg.data.c2o3de} msg=${createMsg.data.m2s3g}`);
    playerId = createMsg.data.p2l3ayer_id;
    evidence.createPlayer = {
      c2o3de: createMsg.data.c2o3de,
      p2l3ayer_id: playerId,
      n2a3me: createMsg.data.n2a3me,
      s2e3x: createMsg.data.s2e3x,
      l2e3vel: createMsg.data.l2e3vel,
    };
    stage('10004 create player', evidence.createPlayer);

    // 真实客户端创建成功后会自动发 11716 改角色名/性别
    send(11716, { n2a3me: '本地验证角色', s2e3x: 1 });
    const renameMsg = await waitFor(11716);
    assert.notEqual(renameMsg.data.c2o3de, 0, `11716 c2o3de=${renameMsg.data.c2o3de}`);
    evidence.rename = {
      c2o3de: renameMsg.data.c2o3de,
      n2a3me: renameMsg.data.n2a3me,
      s2e3x: renameMsg.data.s2e3x,
    };
    stage('11716 rename', evidence.rename);
  } else {
    playerId = loginMsg.data.p2l3ayer_list[0].p2l3ayer_id;
    stage('10000 existing player list', { playerId });
  }

  send(10005, { p2l3ayer_id: playerId });
  const enterMsg = await waitFor(10005);
  assert.notEqual(enterMsg.data.c2o3de, 0, `10005 c2o3de=${enterMsg.data.c2o3de} msg=${enterMsg.data.m2s3g}`);
  evidence.enterPlayer = { c2o3de: enterMsg.data.c2o3de, m2s3g: enterMsg.data.m2s3g };
  stage('10005 enter player', evidence.enterPlayer);

  const enterGameMsg = await waitFor(10003);
  assert.equal(typeof enterGameMsg.data.t2i3me, 'number');
  assert.equal(typeof enterGameMsg.data.o2p3en_time, 'number');
  evidence.enterGame = enterGameMsg.data;
  stage('S->C 10003 enter game / 主城首轮', evidence.enterGame);

  const finalLogin = await getJson(`${httpBase}/api/health`);
  evidence.healthAfter = finalLogin.data;
  evidence.finishedAt = new Date().toISOString();
  evidence.ok = true;
  try {
    ws.close();
  } catch {}
  // 给 close 一点时间，但不影响结果
  await new Promise((r) => setTimeout(r, 30));
  evidence.closed = closed;
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf('--' + name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
  };
  const httpBase = arg('http-base', 'http://127.0.0.1:18090').replace(/\/+$/, '');
  runMinimalClient({ httpBase, log: console.log })
    .then((ev) => {
      console.log(JSON.stringify(ev, null, 2));
      process.exit(ev.ok ? 0 : 1);
    })
    .catch((e) => {
      console.error('[minimal-client] FAILED:', e && e.stack ? e.stack : e);
      process.exit(1);
    });
}
