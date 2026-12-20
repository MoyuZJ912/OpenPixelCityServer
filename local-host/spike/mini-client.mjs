#!/usr/bin/env node
// 指尖像素城 · 最小客户端（登录链路可执行证据）
//
// 走完整链路：本地静态/宿主检查 → ver.json → ip/addr → serversV15 → notices
//            → WS 10006/10002/10000 → 10004/11716 创建角色 → 10005 进入角色 → 10003 进入主城
//
// 用法：
//   node local-host/spike/mini-client.mjs [--http 8088] [--ws 9001] [--host 127.0.0.1]
//        [--uid 100001] [--static 8090] [--wait-ms 60000] [--verbose]
//
// 依赖：Node 24 内置 WebSocket / fetch；复用 private-server/src/codec 的共享协议编解码器
//       （与真实客户端 cc.1f122.js 一致：字段与帧头全部小端；C→S 带 seq、S→C 无内层 id；
//        首包 10006 用初始 key=1，后续 key=22/seq=39）。
//       需要 private-server 已启动（未启动时轮询等待/重试）。无任何外网访问；
//       如 private-server 未启动会在等待超时后如实失败并输出缺口。

import crypto from "node:crypto";
import fs from "node:fs";
import {
  loadProtocol, encodeFields, decodeFields, buildCSFrame, parseSCFrame,
} from "../../private-server/src/codec/index.js";

const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../.."));
const PROTO = loadProtocol(path.join(GAME_ROOT, "_meta/xkpro.decoded.json"));

class MiniClient {
  constructor({ host, port, log }) {
    this.url = `ws://${host}:${port}`; this.log = log || (() => {});
    this.key = 1; this.seq = 0; this.seen = []; this.waiters = new Map(); this.ws = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url); ws.binaryType = "arraybuffer"; this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = (e) => reject(new Error("ws error " + (e && e.message || "")));
      ws.onclose = () => this.log("ws closed");
      ws.onmessage = (ev) => {
        try {
          const raw = new Uint8Array(ev.data);
          let fr = parseSCFrame(raw, this.key);
          if (!fr) {
            // 首包 10006 用初始 key=1；兼容其它初始 key 的实现，尝试 22 兜底
            for (const k of [1, 22]) {
              const cand = parseSCFrame(raw, k);
              if (cand && cand.id === 10006) { fr = cand; this.key = 22; break; }
            }
          }
          if (!fr) throw new Error("cannot parse frame len=" + raw.length + " key=" + this.key);
          const fields = PROTO.s1toc2.get(fr.id) || [];
          const msg = decodeFields(fields, fr.codec);
          if (fr.id === 10006) {
            if (msg.s2e3q == null || msg.k2e3y == null) throw new Error("bad handshake " + JSON.stringify(msg));
            this.key = msg.k2e3y; this.seq = msg.s2e3q;
            this.log("handshake key=" + this.key + " seq=" + this.seq);
          }
          this.seen.push({ id: fr.id, msg });
          this.log("S2C", fr.id, JSON.stringify(msg).slice(0, 300));
          const list = this.waiters.get(fr.id); if (list && list.length) { const w = list.shift(); w(msg); }
        } catch (e) {
          this.log("decode error " + e.message);
          this.lastError = e.message;
        }
      };
    });
  }
  waitFor(id, timeout = 5000) {
    const hit = this.seen.find((x) => x.id === id);
    if (hit) { this.seen.splice(this.seen.indexOf(hit), 1); return Promise.resolve(hit.msg); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting ${id}`)), timeout);
      const wrap = (m) => { clearTimeout(t); resolve(m); };
      if (!this.waiters.has(id)) this.waiters.set(id, []);
      this.waiters.get(id).push(wrap);
    });
  }
  send(id, obj = {}) {
    const fields = PROTO.c1tos2.get(id);
    if (!fields) throw new Error("unknown C->S id " + id);
    const codec = encodeFields(fields, fields.length ? obj : {});
    const frame = buildCSFrame(id, codec, this.key, this.seq);
    this.ws.send(frame);
    this.log("C2S", id, "seq=" + this.seq, "len=" + frame.length);
    this.seq = this.seq >= 127 ? 0 : this.seq + 1;
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}


const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const HOST = arg("host", "127.0.0.1");
const HTTP_PORT = Number(arg("http", "8088"));
const WS_PORT = arg("ws", "");
const STATIC_PORT = Number(arg("static", "8090"));
const UID = arg("uid", "100001");
const CHANNEL = arg("channel", "1023513_823");
const VER = arg("ver", "1.3.46");
const WAIT_MS = Number(arg("wait-ms", "60000"));
const VERBOSE = argv.includes("--verbose");
const SERI_KEY = "t63m28VK1kypccnnD43qwYb2m";
const BASE = `http://${HOST}:${HTTP_PORT}`;
const STATIC = `http://${HOST}:${STATIC_PORT}`;

const results = [];
let stepNo = 0;
function step(name) {
  stepNo++;
  console.log(`\n[${stepNo}] ${name}`);
}
function pass(name, detail = "") {
  results.push({ name, ok: true });
  console.log(`  PASS ${name}${detail ? " → " + detail : ""}`);
}
function fail(name, detail = "") {
  results.push({ name, ok: false });
  console.log(`  FAIL ${name}${detail ? " → " + detail : ""}`);
}
function md5(s) { return crypto.createHash("md5").update(s, "utf8").digest("hex"); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForBackend() {
  const deadline = Date.now() + WAIT_MS;
  let last = "";
  for (;;) {
    try {
      const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        const info = await r.json().catch(() => ({}));
        return { ok: true, info };
      }
      last = "health status " + r.status;
    } catch (e) { last = e.message; }
    if (Date.now() > deadline) return { ok: false, error: last };
    process.stdout.write(".");
    await sleep(2000);
  }
}

async function postJson(path, body) {
  const r = await fetch(BASE + path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: r.status, json, text };
}

async function main() {
  console.log("指尖像素城 mini-client");
  console.log(`  private-server: ${BASE}`);
  console.log(`  local-host    : ${STATIC}`);
  console.log(`  uid=${UID} channel=${CHANNEL} ver=${VER}`);

  // 1. 等待私服
  step("等待 private-server 就绪");
  const backend = await waitForBackend();
  if (!backend.ok) {
    fail("private-server /health", backend.error);
    console.log("\n[ABORT] private-server 未启动或 /health 不可用；请先执行 `cd private-server && node src/main.js`");
    return finish();
  }
  console.log("");
  pass("private-server /health", JSON.stringify(backend.info).slice(0, 200));

  // 2. 本地启动壳静态资源
  step("本地静态服务（local-host）与 ver.json");
  if (STATIC_PORT > 0) {
    try {
      const r = await fetch(`${STATIC}/formal/bilibili/ver.json`, { signal: AbortSignal.timeout(4000) });
      const text = await r.text();
      const ver = JSON.parse(text);
      if (r.status === 200 && ver && ver.chkVer === "") pass("GET /formal/bilibili/ver.json chkVer=\"\"", text);
      else fail("GET /formal/bilibili/ver.json", `status=${r.status} body=${text.slice(0, 120)}`);
      const h = await fetch(`${STATIC}/health`).then((x) => x.json()).catch(() => null);
      if (h && h.ok) pass("local-host /health", `backendHealth=${h.backendHealth} app=${h.app}`);
      else fail("local-host /health", "不可用");
    } catch (e) {
      fail("local-host 静态服务", e.message + "（可用 --static 0 跳过，或用 node server.js 启动）");
    }
  } else {
    console.log("  SKIP local-host 静态检查 (--static 0)");
  }

  // 3. ip/addr
  step("HTTP 游戏接口 · ip/addr");
  const tAddr = String(Date.now());
  try {
    const r = await fetch(`${BASE}/ip/addr?date_time=${tAddr}&sign=${md5(tAddr + SERI_KEY)}`, { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    if (r.status === 200 && j && j.data) pass("GET /ip/addr", JSON.stringify(j.data));
    else fail("GET /ip/addr", `status=${r.status} ${JSON.stringify(j).slice(0, 150)}`);
  } catch (e) { fail("GET /ip/addr", e.message); }

  // 4. serversV15
  step("HTTP 游戏接口 · serversV15（md5 签名）");
  const dateTime = String(Date.now());
  const sign = md5(CHANNEL + dateTime + UID + SERI_KEY);
  let serverEntry = null;
  try {
    const r = await postJson("/serversV15", {
      channel: CHANNEL, account: UID, ext: "", date_time: dateTime, sign, tdchannel: "",
    });
    const ds = r.json && r.json.data && r.json.data.ds;
    if (r.status === 200 && Array.isArray(ds) && ds.length) {
      serverEntry = ds[0];
      pass("POST /serversV15", JSON.stringify({ ds: ds.slice(0, 1), wss: r.json.data.wss, wh: r.json.data.wh, ms: r.json.data.ms }));
      if (serverEntry.h && Number(serverEntry.port) > 0 && serverEntry.isWss === false) pass("服务器条目可用", `h=${serverEntry.h} port=${serverEntry.port} isWss=${serverEntry.isWss} state=${serverEntry.state}`);
      else fail("服务器条目字段", JSON.stringify(serverEntry));
    } else {
      fail("POST /serversV15", `status=${r.status} ${r.text.slice(0, 200)}`);
    }
  } catch (e) { fail("POST /serversV15", e.message); }

  // 5. notices
  step("HTTP 游戏接口 · notices");
  try {
    const dt = String(Date.now());
    const r = await postJson("/notices", { date_time: dt, channel: CHANNEL, lang: "cn", account: UID, sid: serverEntry ? serverEntry.sid : 1, pf: serverEntry ? serverEntry.pf : "1023513_823", sign: md5(CHANNEL + dt + UID + SERI_KEY) });
    if (r.status === 200 && r.json && Array.isArray(r.json.data)) pass("POST /notices", `data.length=${r.json.data.length}`);
    else fail("POST /notices", `status=${r.status} ${r.text.slice(0, 150)}`);
  } catch (e) { fail("POST /notices", e.message); }

  // 6. WebSocket 握手与登录
  step("WebSocket · 10006 密钥交换 / 10002 心跳 / 10000 登录");
  const wsHost = arg("ws-host", serverEntry && serverEntry.h && serverEntry.h !== "0.0.0.0" ? serverEntry.h : HOST);
  const wsPort = Number(WS_PORT || (serverEntry && serverEntry.port) || 9001);
  const c = new MiniClient({ host: wsHost === "127.0.0.1" ? HOST : wsHost, port: wsPort, log: (...a) => { if (VERBOSE) console.log("   ", ...a); } });
  let roleId = null;
  try {
    await c.connect();
    pass("WS 已连接", `ws://${wsHost}:${wsPort}`);

    const m06 = await c.waitFor(10006, 5000).catch(() => null);
    if (m06 && m06.s2e3q === 39 && m06.k2e3y === 22) pass("首包 10006", JSON.stringify(m06));
    else fail("首包 10006", JSON.stringify(m06));

    c.send(10002);
    const m02 = await c.waitFor(10002, 5000).catch(() => null);
    if (m02 && typeof m02.t2i3me === "number" && m02.t2i3me > 0) pass("10002 心跳回包", `t2i3me=${m02.t2i3me}`);
    else fail("10002 心跳回包", JSON.stringify(m02));

    const j2s3on = {
      os: "android", client_ori_version: VER,
      evtInfo: { share_id: 0, share_time: 0, is_new: 0 },
      client_id: "823", pid: "823", gid: "1023513", goodShow: 0, location: "local",
      username: "local-" + UID, timestamp: Date.now(),
    };
    c.send(10000, {
      p2l3atform: serverEntry ? serverEntry.pf : "1023513_823",
      s2e3rver_id: serverEntry ? serverEntry.sid : 1,
      a2c3count: UID,
      c2h3annel: CHANNEL,
      t2i3mestamp: Date.now(),
      t2o3ken: "local-token-" + UID,
      c2l3ient_ver: VER,
      j2s3on: JSON.stringify(j2s3on),
      c2o3okie: "",
    });
    if (c.lastError) fail("WS 帧解码", c.lastError);
    const m00 = await c.waitFor(10000, 6000).catch(() => null);
    if (m00 && m00.c2o3de === 1 && m00.c2l3ient_ver === "93") {
      pass("10000 登录成功", `p2l3ayer_list=${Array.isArray(m00.p2l3ayer_list) ? m00.p2l3ayer_list.length : "?"} a2c3count=${m00.a2c3count}`);
    } else {
      fail("10000 登录失败", JSON.stringify(m00).slice(0, 300));
      throw new Error("登录失败，后续步骤跳过");
    }

    // 7. 角色列表 / 创建角色
    step("角色 · 10004 创建（若空列表）+ 11716 命名 / 已有角色复用");
    const players = Array.isArray(m00.p2l3ayer_list) ? m00.p2l3ayer_list : [];
    if (players.length > 0) {
      roleId = players[0].p2l3ayer_id;
      pass("10000 返回已有角色", JSON.stringify(players[0]).slice(0, 200));
    } else {
      c.send(10004);
      const m04 = await c.waitFor(10004, 5000).catch(() => null);
      if (m04 && m04.c2o3de === 1 && m04.p2l3ayer_id != null) pass("10004 创建角色", JSON.stringify(m04).slice(0, 200));
      else fail("10004 创建角色", JSON.stringify(m04).slice(0, 200));
      roleId = m04 && m04.p2l3ayer_id;
      if (roleId != null) {
        c.send(11716, { n2a3me: "PixelTest", s2e3x: 1 });
        const m716 = await c.waitFor(11716, 5000).catch(() => null);
        if (m716 && m716.c2o3de !== 0) pass("11716 角色命名确认", JSON.stringify(m716).slice(0, 150));
        else fail("11716 角色命名确认", JSON.stringify(m716).slice(0, 150));
      }
    }

    // 8. 10005 进入角色
    step("进入角色 · 10005");
    if (roleId != null) {
      c.send(10005, { p2l3ayer_id: roleId });
      const m05 = await c.waitFor(10005, 6000).catch(() => null);
      if (m05 && m05.c2o3de !== 0) pass("10005 进入角色", JSON.stringify(m05).slice(0, 200));
      else fail("10005 进入角色", JSON.stringify(m05).slice(0, 200));

      // 9. 进入主城：10003 由服务端在 10005 成功后主动推送（真实客户端 c1tos2 无 10003 表）；
      //    若服务端未推送，再尝试兼容旧实现直接发 10003（当前协议表无此 C→S 定义）。
      step("进入主城 · 10003 推送及首屏 S2C");
      let m03 = await c.waitFor(10003, 4000).catch(() => null);
      if (!m03) {
        try { c.send(10003); m03 = await c.waitFor(10003, 4000).catch(() => null); }
        catch (e) { console.log("  （无法发送 10003：" + e.message + "，等待服务端推送）"); }
      }
      if (m03 && typeof m03.t2i3me === "number") pass("10003 GAME 状态回包", JSON.stringify({ t2i3me: m03.t2i3me, o2p3en_time: m03.o2p3en_time }));
      else fail("10003 GAME 状态回包", JSON.stringify(m03).slice(0, 200));
      // 等待首屏后续 S2C 包
      await sleep(1500);
      const recent = c.seen.slice(-40);
      const ids = [...new Set(recent.map((x) => x.id))];
      console.log(`  首屏 S2C：${recent.length} 条，id=[${ids.join(",")}]`);
      if (m03) pass("进入主城（GAME 状态 10003 已应答）", `首屏 S2C ${recent.length} 条 / ${ids.length} 种协议`);
      else fail("进入主城", "10003 未应答");
    } else {
      fail("进入角色", "无可用角色 id");
    }
  } catch (e) {
    fail("WebSocket 登录链路", e.message);
  } finally {
    c.close();
  }
  return finish();
}

function finish() {
  const bad = results.filter((r) => !r.ok);
  console.log("\n===== 结果 =====");
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
  console.log(bad.length ? `FAILED ${bad.length}/${results.length}` : `ALL_OK ${results.length}`);
  process.exitCode = bad.length ? 1 : 0;
}

main().catch((e) => {
  console.error("FATAL", e && (e.stack || e));
  process.exitCode = 2;
});
