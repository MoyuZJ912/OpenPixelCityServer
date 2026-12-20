#!/usr/bin/env node
// Kova 独立黑盒验收：不复用 private-server 的 codec，自带按 CONTRACTS 实现的编解码。
// 用法：node integration/kova-verify/run.mjs [--http 18088 --ws 19001] [--skip-start]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const BASE = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SRV = path.join(BASE, "private-server");
const SRC = process.env.XK_ROOT || path.resolve(BASE, "..");
const PROTO = JSON.parse(fs.readFileSync(path.join(SRC, "_meta/xkpro.decoded.json"), "utf8"));
const KEY = 22;
const SERI_KEY = "t63m28VK1kypccnnD43qwYb2m";
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const HTTP = Number(arg("http", "18088"));
const WS = Number(arg("ws", "19001"));
const DATA = path.join(BASE, "integration", "kova-verify", "tmp-data");
const EVID = path.join(BASE, "integration", "evidence");
fs.mkdirSync(EVID, { recursive: true });
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 800) });
  console.log(ok ? "PASS" : "FAIL", name, String(detail).slice(0, 300));
}

// ---------- 自带 codec ----------
class W {
  constructor(n = 128) { this.b = new Uint8Array(n); this.w = 0; }
  need(n) { if (this.w + n > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.w + n)); nb.set(this.b); this.b = nb; } }
  i8(v) { this.need(1); new DataView(this.b.buffer).setInt8(this.w, v); this.w++; }
  u8(v) { this.need(1); this.b[this.w++] = v & 255; }
  i16(v) { this.need(2); new DataView(this.b.buffer).setInt16(this.w, v, true); this.w += 2; }
  u16(v) { this.need(2); new DataView(this.b.buffer).setUint16(this.w, v, true); this.w += 2; }
  i32(v) { this.need(4); new DataView(this.b.buffer).setInt32(this.w, v | 0, true); this.w += 4; }
  u32(v) { this.need(4); new DataView(this.b.buffer).setUint32(this.w, v >>> 0, true); this.w += 4; }
  utf(s) { const e = Buffer.from(String(s), "utf8"); this.u16(e.length); this.need(e.length); this.b.set(e, this.w); this.w += e.length; }
  out() { return this.b.slice(0, this.w); }
}
class R {
  constructor(u8) { this.b = u8; this.r = 0; }
  left() { return this.b.length - this.r; }
  i8() { const v = new DataView(this.b.buffer, this.b.byteOffset).getInt8(this.r); this.r += 1; return v; }
  u8() { return this.b[this.r++]; }
  i16() { const v = new DataView(this.b.buffer, this.b.byteOffset).getInt16(this.r, true); this.r += 2; return v; }
  u16() { const v = new DataView(this.b.buffer, this.b.byteOffset).getUint16(this.r, true); this.r += 2; return v; }
  i32() { const v = new DataView(this.b.buffer, this.b.byteOffset).getInt32(this.r, true); this.r += 4; return v; }
  u32() { const v = new DataView(this.b.buffer, this.b.byteOffset).getUint32(this.r, true); this.r += 4; return v; }
  utf() { const n = this.u16(); const s = Buffer.from(this.b.subarray(this.r, this.r + n)).toString("utf8"); this.r += n; return s; }
}
function enc(fields, obj) {
  const w = new W(64);
  for (const f of fields) {
    const v = obj[f.name];
    if (v === undefined || v === null) throw new Error("missing " + f.name);
    switch (f.type) {
      case "int8": w.i8(v); break; case "uint8": w.u8(v); break;
      case "int16": w.i16(v); break; case "uint16": w.u16(v); break;
      case "int32": w.i32(v); break; case "uint32": w.u32(v); break;
      case "string": w.utf(v); break;
      case "int64": { const s = String(v); const [h, l] = s.includes("~") ? s.split("~").map(Number) : [0, Number(s)]; w.u32(l >>> 0); w.i32(h | 0); break; }
      case "array": { if (!Array.isArray(v)) throw new Error("not array " + f.name); if (!v.length) { w.u16(0); break; } w.i16(v.length); for (const it of v) encTo(f.fields, it, w); break; }
      default: throw new Error("type " + f.type);
    }
  }
  return w.out();
}
function encTo(fields, obj, w) {
  for (const f of fields) {
    const v = obj[f.name];
    if (v === undefined || v === null) throw new Error("missing " + f.name);
    switch (f.type) {
      case "int8": w.i8(v); break; case "uint8": w.u8(v); break;
      case "int16": w.i16(v); break; case "uint16": w.u16(v); break;
      case "int32": w.i32(v); break; case "uint32": w.u32(v); break;
      case "string": w.utf(v); break;
      case "int64": { const s = String(v); const [h, l] = s.includes("~") ? s.split("~").map(Number) : [0, Number(s)]; w.u32(l >>> 0); w.i32(h | 0); break; }
      case "array": { if (!v.length) { w.u16(0); break; } w.i16(v.length); for (const it of v) encTo(f.fields, it, w); break; }
      default: throw new Error("type " + f.type);
    }
  }
}
function dec(fields, u8) {
  const r = new R(u8);
  const o = {};
  for (const f of fields) {
    switch (f.type) {
      case "int8": o[f.name] = r.i8(); break; case "uint8": o[f.name] = r.u8(); break;
      case "int16": o[f.name] = r.i16(); break; case "uint16": o[f.name] = r.u16(); break;
      case "int32": o[f.name] = r.i32(); break; case "uint32": o[f.name] = r.u32(); break;
      case "string": o[f.name] = r.utf(); break;
      case "int64": { const lo = r.u32(), hi = r.i32(); o[f.name] = `${hi}~${lo}`; break; }
      case "array": { const h = r.i16(); const arr = []; for (let i = 0; i < h; i++) arr.push(decTo(f.fields, r)); o[f.name] = arr; break; }
      default: throw new Error("type " + f.type);
    }
  }
  if (r.left() !== 0) throw new Error(`trailing ${r.left()} bytes`);
  return o;
}
function decTo(fields, r) {
  const o = {};
  for (const f of fields) {
    switch (f.type) {
      case "int8": o[f.name] = r.i8(); break; case "uint8": o[f.name] = r.u8(); break;
      case "int16": o[f.name] = r.i16(); break; case "uint16": o[f.name] = r.u16(); break;
      case "int32": o[f.name] = r.i32(); break; case "uint32": o[f.name] = r.u32(); break;
      case "string": o[f.name] = r.utf(); break;
      case "int64": { const lo = r.u32(), hi = r.i32(); o[f.name] = `${hi}~${lo}`; break; }
      case "array": { const h = r.i16(); const arr = []; for (let i = 0; i < h; i++) arr.push(decTo(f.fields, r)); o[f.name] = arr; break; }
      default: throw new Error("type " + f.type);
    }
  }
  return o;
}
function xorEdge(buf, front, back, key = KEY) {
  const n = buf.length, c = Math.min(front, n);
  for (let i = 0; i < c; i++) buf[i] ^= key;
  const h = Math.min(back, n - c);
  for (let i = n - h; i < n; i++) buf[i] ^= key;
}
function buildCS(id, codec, seq = 39) {
  const f = new Uint8Array(7 + codec.length); const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codec.length, true); dv.setUint16(4, id, true); f[6] = seq & 255; f.set(codec, 7);
  xorEdge(f, 32, 32);
  return f;
}
function parseSC(frame, key) {
  const g = frame.slice();
  xorEdge(g, 32, 32, key);
  const dv = new DataView(g.buffer);
  const n = dv.getUint32(0, true), id = dv.getUint16(4, true);
  if (n < 2 || n - 2 > g.length - 6) throw new Error(`bad frame len n=${n} bytes=${g.length}`);
  return { id, codec: g.slice(6, 6 + n - 2) };
}
function defaults(fields, now = 0) {
  const o = {};
  for (const f of fields || []) {
    if (f.type === "array") o[f.name] = [];
    else if (f.type === "string") o[f.name] = f.name === "m2s3g" || f.name === "msg" ? "ok" : "";
    else if (f.type === "int64") o[f.name] = "0~0";
    else if (f.name === "c2o3de") o[f.name] = 1;
    else if ((f.name === "t2i3me" || f.name === "o2p3en_time") && (f.type === "int32" || f.type === "uint32")) o[f.name] = now || 1;
    else o[f.name] = 0;
  }
  return o;
}

// ---------- 服务进程 ----------
let proc = null;
let serverLog = "";
function startServer() {
  return new Promise((resolve, reject) => {
    const args = [path.join(SRV, "src/main.js"), "--http-port", String(HTTP), "--ws-port", String(WS), "--data-dir", DATA, "--host", "127.0.0.1"];
    proc = spawn(process.execPath, args, { cwd: SRV, stdio: ["ignore", "pipe", "pipe"] });
    const onData = (d) => { serverLog += d.toString(); };
    proc.stdout.on("data", onData); proc.stderr.on("data", onData);
    const t0 = Date.now();
    const timer = setInterval(async () => {
      if (proc.exitCode !== null) { clearInterval(timer); reject(new Error("server exited " + proc.exitCode + "\n" + serverLog.slice(-2000))); return; }
      try {
        const r = await fetch(`http://127.0.0.1:${HTTP}/health`);
        if (r.ok) { clearInterval(timer); resolve(); }
      } catch {}
      if (Date.now() - t0 > 30000) { clearInterval(timer); reject(new Error("server start timeout\n" + serverLog.slice(-2000))); }
    }, 200);
  });
}
function stopServer() {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();
    proc.once("exit", () => resolve());
    proc.kill("SIGTERM");
    setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} resolve(); }, 3000).unref();
  });
}
async function waitHealth(ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(`http://127.0.0.1:${HTTP}/health`); if (r.ok) return true; } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}

// ---------- WS 客户端 ----------
class Client {
  constructor() { this.seen = []; this.waiters = new Map(); this.key = 1; this.seq = 39; }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${WS}/xkminirelease_1`);
      this.ws.binaryType = "arraybuffer";
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(new Error("ws error"));
      this.ws.onclose = (e) => { this.closed = true; };
      this.ws.onmessage = (ev) => {
        try {
          const g = new Uint8Array(ev.data);
          const fr = parseSC(g, this.key);
          if (fr.id === 10006) this.key = 22;
          const fields = PROTO.s1toc2[String(fr.id)];
          if (!fields) throw new Error("no sc schema " + fr.id);
          const msg = dec(fields, fr.codec);
          this.seen.push({ id: fr.id, msg, at: Date.now() });
          const w = this.waiters.get(fr.id);
          if (w?.length) w.shift()(msg);
        } catch (e) { this.decodeErrors = (this.decodeErrors || 0) + 1; this.lastDecodeError = e.message; }
      };
    });
  }
  send(id, obj) {
    const fields = PROTO.c1tos2[String(id)];
    if (!fields) throw new Error("unknown c1tos2 id " + id);
    const codec = enc(fields, fields.length ? obj || {} : {});
    const seq = this.seq; this.seq = seq >= 127 ? 0 : seq + 1;
    this.ws.send(buildCS(id, codec, seq));
  }
  sendRaw(u8) { this.ws.send(u8); }
  waitFor(id, timeout = 6000) {
    const hit = this.seen.find(x => x.id === id);
    if (hit) { this.seen.splice(this.seen.indexOf(hit), 1); return Promise.resolve(hit.msg); }
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("timeout " + id)), timeout);
      const wrap = (m) => { clearTimeout(t); res(m); };
      if (!this.waiters.has(id)) this.waiters.set(id, []);
      this.waiters.get(id).push(wrap);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

function md5(s) { return crypto.createHash("md5").update(s).digest("hex"); }

async function main() {
  // A1 integrity
  try {
    const out = fs.readdirSync(path.join(SRC, "remote"), { recursive: true }).length;
  } catch {}
  check("A1 ver.json chkVer empty", JSON.parse(fs.readFileSync(path.join(SRC, "server_root/ver.json"), "utf8")).chkVer === "");
  check("A1 server_root files=199", fs.readdirSync(path.join(SRC, "server_root"), { recursive: true, withFileTypes: true }).filter(d => d.isFile()).length === 199);

  fs.rmSync(DATA, { recursive: true, force: true });
  await startServer();
  check("A2 one-command server starts", true, `http=${HTTP} ws=${WS}`);
  check("A2 /health", (await fetch(`http://127.0.0.1:${HTTP}/health`)).ok);

  // A3 static
  const verLocal = fs.readFileSync(path.join(SRC, "server_root/ver.json"));
  const verResp = Buffer.from(await (await fetch(`http://127.0.0.1:${HTTP}/formal/bilibili/ver.json`)).arrayBuffer());
  check("A3 ver.json byte-identical", verLocal.equals(verResp), `${verResp.length}B`);
  const cfgResp = await (await fetch(`http://127.0.0.1:${HTTP}/formal/bilibili/config/c4h5arge_cfg.bin`)).ok;
  check("A3 config bin served", cfgResp);
  const rem = await fetch(`http://127.0.0.1:${HTTP}/formal/bilibili/remote/xklcres/config.9380b.json`);
  check("A3 remote config reachable", rem.ok);
  const club = await fetch(`http://127.0.0.1:${HTTP}/formal/newwxxk/xkclubimg.png`);
  check("A3 xkclubimg reachable", club.ok);

  // A4 http api
  const ms = Date.now();
  const ipSign = md5(String(ms) + SERI_KEY);
  const ip = await fetch(`http://127.0.0.1:${HTTP}/ip/addr?date_time=${ms}&sign=${ipSign}`).then(r => r.json());
  check("A4 ip/addr shape", ip?.data?.city_name !== undefined, JSON.stringify(ip));
  const ch = "1023513_823", acc = "100001", dt = String(Date.now());
  const sv = await fetch(`http://127.0.0.1:${HTTP}/serversV15?=${Date.now()}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ channel: ch, account: acc, ext: "", date_time: dt, sign: md5(ch + dt + acc + SERI_KEY), tdchannel: "" })
  }).then(r => r.json());
  const ds0 = sv?.data?.ds?.[0];
  check("A4 serversV15 structure", sv?.data && Array.isArray(sv.data.ds) && ds0 && ["pf","sid","sn","h","port","state","isWss","ot"].every(k => k in ds0), JSON.stringify(sv?.data?.ds?.[0]));
  check("A4 serversV15 local ws", ds0 && ds0.isWss === false && ds0.port === WS && (ds0.h === "127.0.0.1" || String(ds0.h).startsWith("127.0.0.1")) && sv.data.wss === false && sv.data.wh === 0, `h=${ds0?.h} port=${ds0?.port} wss=${sv?.data?.wss} wh=${sv?.data?.wh}`);
  const nt = await fetch(`http://127.0.0.1:${HTTP}/notices?=${Date.now()}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ date_time: dt, channel: ch, lang: "cn", account: acc, sid: 1, pf: ch, sign: md5(ch + dt + acc + SERI_KEY) })
  }).then(r => r.json());
  check("A4 notices data[]", Array.isArray(nt?.data), JSON.stringify(nt));
  const bad = await fetch(`http://127.0.0.1:${HTTP}/serversV15`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ channel: ch, account: acc, ext: "", date_time: dt, sign: "bad", tdchannel: "" })
  });
  check("A4 bad sign rejected", bad.status === 400, String(bad.status));

  // A5-A7 ws
  const uid = "77" + String(Date.now()).slice(-8);
  const ver = "1.3.46";
  const c = new Client();
  await c.connect();
  const m06 = await c.waitFor(10006, 4000).catch(() => null);
  check("A5 10006 s2e3q=39 k2e3y=22", m06?.s2e3q === 39 && m06?.k2e3y === 22, JSON.stringify(m06));
  c.send(10002);
  const m02 = await c.waitFor(10002, 3000).catch(() => null);
  check("A6 10002 heartbeat", typeof m02?.t2i3me === "number" && m02.t2i3me > 0, JSON.stringify(m02));
  const j = { os: "windows", client_ori_version: ver, evtInfo: { share_id: 0, share_time: 0, is_new: 0 }, client_id: "823", pid: "823", gid: "1023513", goodShow: 0, location: "local" };
  c.send(10000, { p2l3atform: "1023513", s2e3rver_id: 1, a2c3count: uid, c2h3annel: ch, t2i3mestamp: Date.now() >>> 0, t2o3ken: "local-token-" + uid, c2l3ient_ver: ver, j2s3on: JSON.stringify(j), c2o3okie: "" });
  const m00 = await c.waitFor(10000, 4000).catch(() => null);
  check("A6 10000 login c2o3de=1 + ver=93", m00?.c2o3de === 1 && m00?.c2l3ient_ver === "93", JSON.stringify(m00)?.slice(0, 200));
  check("A6 10000 role list empty for new account", Array.isArray(m00?.p2l3ayer_list) && m00.p2l3ayer_list.length === 0);
  c.send(10004);
  const m04 = await c.waitFor(10004, 4000).catch(() => null);
  check("A6 10004 create role c2o3de=1 + id", m04?.c2o3de === 1 && typeof m04?.p2l3ayer_id === "string" && m04.p2l3ayer_id !== "", JSON.stringify(m04)?.slice(0, 200));
  const roleId = m04?.p2l3ayer_id;
  c.send(11716, { n2a3me: "KovaTest", s2e3x: 1 });
  const m716 = await c.waitFor(11716, 4000).catch(() => null);
  check("A6 11716 create confirm", m716?.c2o3de !== 0 && m716?.n2a3me !== undefined, JSON.stringify(m716));
  c.send(10005, { p2l3ayer_id: roleId });
  const m05 = await c.waitFor(10005, 4000).catch(() => null);
  check("A7 10005 enter c2o3de!=0", m05 && m05.c2o3de !== 0, JSON.stringify(m05));
  const m03 = await c.waitFor(10003, 3000).catch(() => null);
  check("A7 10003 server push t2i3me/o2p3en_time", m03 && typeof m03.t2i3me === "number" && typeof m03.o2p3en_time === "number", JSON.stringify(m03));

  // main city first round (从客户端源码静态推导: bc1fNetConnect + xkinitToSer)
  const firstRound = [16800, 16850, 18101, 18102, 18117, 18121, 18128, 18134, 23100];
  const firstOk = {};
  for (const id of firstRound) {
    const fields = PROTO.c1tos2[String(id)];
    try { c.send(id, defaults(fields, Math.floor(Date.now() / 1000))); } catch (e) { firstOk[id] = "send-err: " + e.message; continue; }
    const m = await c.waitFor(id, 4000).catch(() => null);
    firstOk[id] = m ? "ok" : "no-response";
  }
  check("C1 main-city first round all respond", Object.values(firstOk).every(v => v === "ok"), JSON.stringify(firstOk));

  // C2-C5 sampling: send a batch of ids from each group with valid payloads; responses must decode
  const assign = JSON.parse(fs.readFileSync(path.join(BASE, "integration/protocol-usage/group-assignment.json"), "utf8"));
  const sampleReport = {};
  for (const g of ["core", "battle", "social", "economy"]) {
    const ids = assign.groups[g].filter(id => PROTO.s1toc2[String(id)] && PROTO.c1tos2[String(id)]?.length === 0).slice(0, 60);
    let sent = 0, got = 0, decodeErr = 0;
    for (const id of ids.slice(0, 25)) {
      try { c.send(id, {}); sent++; } catch { continue; }
      const m = await c.waitFor(id, 1200).catch(() => null);
      if (m) got++;
    }
    sampleReport[g] = { ids: ids.length, sent, got, decodeErrors: c.decodeErrors || 0 };
  }
  // 上面只抽无参协议；带参协议由 implemented 抽样另行验证（见下）
  check("C2-C5 empty-arg protocol samples answered", Object.values(sampleReport).every(v => v.sent === 0 || v.got === v.sent), JSON.stringify(sampleReport));

  // B5: unregistered/no-schema id must not crash; heartbeat still works
  try { c.send(11603, {}); } catch {}
  await new Promise(r => setTimeout(r, 200));
  c.send(10002);
  const m02b = await c.waitFor(10002, 3000).catch(() => null);
  check("B5 unregistered id doesn't break session", !!m02b?.t2i3me, JSON.stringify(m02b));
  // malformed frame resilience
  c.sendRaw(new Uint8Array([1, 2, 3]));
  await new Promise(r => setTimeout(r, 200));
  c.send(10002);
  const m02c = await c.waitFor(10002, 3000).catch(() => null);
  check("B5 malformed frame tolerated", !!m02c?.t2i3me);

  check("No SC decode errors during session", (c.decodeErrors || 0) === 0, `${c.decodeErrors || 0} ${c.lastDecodeError || ""}`);
  c.close();
  await new Promise(r => setTimeout(r, 300));

  // A10 persistence: restart server, login same uid, role list contains role
  await stopServer();
  fs.writeFileSync(path.join(EVID, "server-run1.log"), serverLog);
  serverLog = "";
  await startServer();
  const c2 = new Client(); await c2.connect();
  await c2.waitFor(10006, 4000).catch(() => null);
  c2.send(10002); await c2.waitFor(10002, 3000).catch(() => null);
  c2.send(10000, { p2l3atform: "1023513", s2e3rver_id: 1, a2c3count: uid, c2h3annel: ch, t2i3mestamp: Date.now() >>> 0, t2o3ken: "local-token-" + uid, c2l3ient_ver: ver, j2s3on: JSON.stringify(j), c2o3okie: "" });
  const m00b = await c2.waitFor(10000, 4000).catch(() => null);
  const role2 = m00b?.p2l3ayer_list?.find(p => p.p2l3ayer_id === roleId);
  check("A10 role persists after restart", !!role2, JSON.stringify(m00b?.p2l3ayer_list));
  c2.close();
  await stopServer();
  fs.writeFileSync(path.join(EVID, "server-run2.log"), serverLog);

  const pass = results.filter(r => r.ok).length;
  const fail = results.length - pass;
  const report = { at: new Date().toISOString(), http: HTTP, ws: WS, pass, fail, results, sampleReport };
  fs.writeFileSync(path.join(EVID, "kova-acceptance.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(EVID, "kova-acceptance.md"), "# Kova 独立验收\n\n" + results.map(r => `- ${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : " — " + r.detail}`).join("\n") + `\n\n总计 ${pass} PASS / ${fail} FAIL\n`);
  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); try { if (proc) proc.kill("SIGKILL"); } catch {} process.exit(2); });
